"""Solis Studio FastAPI 应用工厂：REST API、SSE 事件流、图片托管与可选 SPA 静态托管。"""

import secrets
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.exceptions import HTTPException as StarletteHTTPException

from .api import failure
from .api import router as api_router
from .generation_tasks import GenerationTaskManager
from .media import ensure_thumbnail
from .model_downloader import apply_proxy_setting
from .paths import DATA_DIR, PROJECT_ROOT
from .vlm_service import VlmService

DESKTOP_ALLOWED_ORIGINS = [
    "tauri://localhost",
    "http://tauri.localhost",
    "https://tauri.localhost",
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    "http://localhost:8090",
    "http://127.0.0.1:8090",
]


def _extract_token(request: Request) -> str:
    auth = request.headers.get("authorization") or ""
    if auth.lower().startswith("bearer "):
        return auth[7:].strip()
    return (request.query_params.get("token") or "").strip()


def create_app(*, desktop_token: str | None = None, images_dir: Path | None = None) -> FastAPI:
    """创建 FastAPI 应用实例，便于桌面壳、Web 访问和自动化测试复用。"""
    app = FastAPI(title="Solis Studio API", version="0.2.0")
    resolved_images_dir = Path(images_dir) if images_dir else (DATA_DIR / "images")
    resolved_images_dir.mkdir(parents=True, exist_ok=True)

    app.state.images_dir = str(resolved_images_dir)
    app.state.desktop_token = desktop_token
    app.state.generation_task_manager = GenerationTaskManager(resolved_images_dir)
    app.state.vlm_service = VlmService()
    apply_proxy_setting()

    app.add_middleware(
        CORSMiddleware,
        allow_origins=DESKTOP_ALLOWED_ORIGINS,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @app.middleware("http")
    async def desktop_auth_middleware(request: Request, call_next):
        token = getattr(request.app.state, "desktop_token", None)
        if token and request.method != "OPTIONS":
            provided = _extract_token(request)
            if not secrets.compare_digest(provided, token):
                return JSONResponse({"code": 2403, "data": None, "message": "Acceso no autorizado"}, status_code=403)
        response = await call_next(request)
        if token:
            response.headers["Referrer-Policy"] = "no-referrer"
            response.headers["X-Frame-Options"] = "DENY"
        return response

    app.include_router(api_router)

    @app.get("/static/images/{filename}")
    async def serve_image(filename: str):
        if "/" in filename or "\\" in filename or ".." in filename:
            return failure("Nombre de archivo no válido", code=2400, status_code=400)
        target = (Path(app.state.images_dir) / filename).resolve()
        root = Path(app.state.images_dir).resolve()
        if root not in target.parents or not target.is_file():
            return failure("La imagen no existe", code=2404, status_code=404)
        return FileResponse(target, headers={"Cache-Control": "public, max-age=31536000, immutable"})

    @app.get("/static/thumbnails/{filename}")
    async def serve_thumbnail(filename: str):
        if "/" in filename or "\\" in filename or ".." in filename:
            return failure("Nombre de archivo no válido", code=2400, status_code=400)
        thumbs_root = (Path(app.state.images_dir).parent / "thumbnails").resolve()
        target = (thumbs_root / filename).resolve()
        if thumbs_root not in target.parents:
            return failure("Nombre de archivo no válido", code=2400, status_code=400)
        if not target.is_file():
            # 按需为旧图片生成 WebP 缩略图
            stem = Path(filename).stem
            src_png = (Path(app.state.images_dir) / f"{stem}.png").resolve()
            if src_png.is_file():
                generated = ensure_thumbnail(src_png, thumbs_root)
                if generated and generated.is_file():
                    return FileResponse(generated, media_type="image/webp", headers={"Cache-Control": "public, max-age=31536000, immutable"})
            return failure("La miniatura no existe", code=2404, status_code=404)
        return FileResponse(target, media_type="image/webp", headers={"Cache-Control": "public, max-age=31536000, immutable"})

    @app.exception_handler(StarletteHTTPException)
    async def http_exception_handler(request: Request, exc: StarletteHTTPException):
        if request.url.path.startswith("/api/"):
            code = 2404 if exc.status_code == 404 else 2400
            message = "El endpoint no existe" if exc.status_code == 404 else str(exc.detail)
            return failure(message, code=code, status_code=exc.status_code)
        return JSONResponse({"detail": exc.detail}, status_code=exc.status_code)

    # 若存在已构建的 React SPA 静态资源，直接托管用于独立 Web 访问
    frontend_dist = PROJECT_ROOT / "frontend" / "dist"
    if frontend_dist.is_dir():
        assets_dir = frontend_dist / "assets"
        if assets_dir.is_dir():
            app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="spa-assets")

        @app.get("/{full_path:path}")
        async def serve_spa(full_path: str):
            if full_path == "api" or full_path.startswith("api/"):
                return failure("El endpoint no existe", code=2404, status_code=404)
            candidate = (frontend_dist / full_path).resolve()
            if full_path and frontend_dist.resolve() in candidate.parents and candidate.is_file():
                return FileResponse(candidate)
            index_file = frontend_dist / "index.html"
            if index_file.is_file():
                return FileResponse(index_file)
            return failure("El frontend no está compilado", code=2404, status_code=404)

    return app


app = create_app()
