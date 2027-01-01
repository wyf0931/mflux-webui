"""FastAPI 前后端分离 JSON API 与 SSE 实时事件流。所有 JSON 响应遵循 code/data/message 协议。"""

import asyncio
import importlib.metadata
import json
import logging
import platform
import shutil
import sys
import time
from datetime import UTC, datetime
from pathlib import Path
from uuid import uuid4

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse, StreamingResponse

from .db import (
    add_custom_model,
    add_lora,
    clean_history,
    delete_custom_model,
    delete_history,
    delete_lora,
    get_all_history,
    get_history_by_timestamp,
    list_loras,
    update_history_entry,
)
from .disk_space import InsufficientSpaceError, check_generation_space
from .events import event_bus
from .generation_tasks import QueueFullError
from .media import read_png_metadata
from .memory_orchestrator import memory_orchestrator
from .mflux_service import MODEL_ID, MfluxService
from .model_cache import get_cached_models
from .model_downloader import (
    apply_proxy_setting,
    cache_disk_summary,
    delete_cached_model,
    detect_macos_system_proxy,
    download_manager,
    save_proxy_setting,
    test_proxy_connection,
)
from .model_registry import (
    catalog_assistants,
    catalog_models,
    configured_sources,
    get_assistant_spec,
    get_model_spec,
)
from .vlm_service import VlmService

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api")
ALLOWED_IMAGE_SUFFIXES = {".png", ".jpg", ".jpeg", ".webp"}
VALID_BACKENDS = {"qwen21", "krea2", "zimage", "flux2-4b", "flux2-9b"}


def success(data=None, message="ok", status_code=200):
    return JSONResponse({"code": 0, "data": data, "message": message}, status_code=status_code)


def failure(message, code=1, status_code=400, data=None):
    return JSONResponse({"code": code, "data": data, "message": message}, status_code=status_code)


def _images_dir(request: Request) -> Path:
    return Path(request.app.state.images_dir)


def _task_manager(request: Request):
    return request.app.state.generation_task_manager


def _vlm_service(request: Request) -> VlmService:
    service = getattr(request.app.state, "vlm_service", None)
    if service is None:
        service = VlmService()
        request.app.state.vlm_service = service
    return service


async def _read_json_dict(request: Request) -> dict:
    try:
        data = await request.json()
    except (ValueError, RuntimeError):
        return {}
    return data if isinstance(data, dict) else {}


async def _save_upload(upload_file, images_dir: Path):
    filename = getattr(upload_file, "filename", "") or ""
    suffix = Path(filename).suffix.lower()
    if suffix not in ALLOWED_IMAGE_SUFFIXES:
        return None, "Las imágenes de referencia solo pueden ser PNG, JPG, JPEG o WebP"
    uploads_dir = images_dir.parent / "uploads"
    uploads_dir.mkdir(parents=True, exist_ok=True)
    path = uploads_dir / f"{uuid4().hex}{suffix}"
    content = await upload_file.read()
    await upload_file.close()
    path.write_bytes(content)
    return path, None


@router.get("/health")
async def health(request: Request):
    mem = memory_orchestrator.status()
    return success({
        "status": "ok",
        "version": "0.2.0",
        "loadedModels": mem["loadedModels"],
        "memory": mem,
    })


@router.get("/system/memory")
async def system_memory():
    return success(memory_orchestrator.status())


@router.get("/system/proxy")
async def get_proxy():
    return success({
        "proxy": apply_proxy_setting(),
        "systemProxy": detect_macos_system_proxy(),
    })


@router.post("/system/proxy")
async def set_proxy(request: Request):
    data = await _read_json_dict(request)
    proxy_url = str(data.get("proxy") or "")
    saved = save_proxy_setting(proxy_url)
    return success({"proxy": saved}, message="Proxy guardado y aplicado al instante" if saved else "Modo directo activado")


@router.post("/system/proxy/test")
async def test_proxy(request: Request):
    data = await _read_json_dict(request)
    proxy_url = str(data.get("proxy") or "")
    try:
        result = await asyncio.to_thread(test_proxy_connection, proxy_url)
        return success(result, message="Prueba de conexión del proxy superada")
    except ValueError as exc:
        return failure(str(exc), code=2206)


@router.get("/system/engine")
async def system_engine():
    """返回当前托管运行时内各核心推理框架的真实版本信息。"""
    def _pkg_version(name: str) -> str:
        try:
            return importlib.metadata.version(name)
        except importlib.metadata.PackageNotFoundError:
            return "No instalado"

    return success({
        "appVersion": "0.2.0",
        "python": platform.python_version(),
        "platform": f"macOS {platform.mac_ver()[0]} ({platform.machine()})" if sys.platform == "darwin" else platform.platform(),
        "packages": [
            {"name": "mflux", "version": _pkg_version("mflux"), "role": "Motor de generación de imágenes"},
            {"name": "mlx", "version": _pkg_version("mlx"), "role": "Framework de tensores para Apple Silicon"},
            {"name": "mlx-metal", "version": _pkg_version("mlx-metal"), "role": "Backend de aceleración GPU Metal"},
            {"name": "mlx-vlm", "version": _pkg_version("mlx-vlm"), "role": "Modelo visual local y ampliación de prompts"},
            {"name": "transformers", "version": _pkg_version("transformers"), "role": "Tokenizadores y configuración de modelos"},
            {"name": "huggingface-hub", "version": _pkg_version("huggingface-hub"), "role": "Descarga de repositorios de modelos"},
        ],
        "pythonExecutable": sys.executable,
    })


@router.post("/system/unload")
async def unload_models():
    snapshot = memory_orchestrator.unload_all()
    return success(snapshot, message="Memoria unificada de todos los modelos liberada")


@router.get("/events")
async def stream_events(request: Request):
    """SSE 实时事件流：连接后立即推送任务、下载与内存快照，随后实时推送增量事件。"""
    subscriber = event_bus.subscribe()
    _, subscriber_queue = subscriber

    async def event_generator():
        try:
            snapshot = {
                "tasks": _task_manager(request).list_tasks(),
                "downloads": download_manager.list_tasks(),
                "memory": memory_orchestrator.status(),
            }
            yield event_bus.format_sse("snapshot", snapshot)
            while True:
                if await request.is_disconnected():
                    break
                try:
                    item = await asyncio.wait_for(subscriber_queue.get(), timeout=15.0)
                    yield event_bus.format_sse(item["event"], item["data"])
                except TimeoutError:
                    yield ": ping\n\n"
        finally:
            event_bus.unsubscribe(subscriber)

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@router.get("/models/cache")
def model_cache():
    cached = get_cached_models()
    if cached["error"]:
        return failure(cached["error"], code=2101, status_code=503, data=[])
    return success(cached["models"])


@router.delete("/models/cache")
async def remove_model_cache(request: Request):
    data = await _read_json_dict(request)
    repo_id = str(data.get("repoId") or "").strip()
    source = str(data.get("source") or "huggingface").strip()
    try:
        freed = delete_cached_model(repo_id, source=source)
        return success({"repoId": repo_id, "freedBytes": freed}, message="Caché de modelos eliminada")
    except ValueError as exc:
        return failure(str(exc), code=2203)
    except OSError as exc:
        return failure(f"No se pudo limpiar la caché: {exc}", code=2503, status_code=500)


@router.get("/models/disk")
def model_disk():
    return success(cache_disk_summary())


@router.get("/models/catalog")
def model_catalog():
    cached = get_cached_models(include_hub_metadata=False)
    if cached["error"]:
        return failure(cached["error"], code=2101, status_code=503, data=[])
    return success(catalog_models(cached["models"], sources=configured_sources()))


@router.get("/models/assistants")
def model_assistants(request: Request):
    service = _vlm_service(request)
    return success({
        "activeModelId": service.model_id,
        "totalMemoryGB": memory_orchestrator.total_memory_gb,
        "models": catalog_assistants(active_repo_id=service.model_id, total_ram_gb=memory_orchestrator.total_memory_gb),
    })


@router.post("/models/assistants/active")
async def set_active_assistant(request: Request):
    data = await _read_json_dict(request)
    repo_id = str(data.get("repoId") or "").strip()
    if not get_assistant_spec(repo_id):
        return failure("Este modelo asistente no es compatible", code=2205)
    service = _vlm_service(request)
    active = service.set_model_id(repo_id)
    return success({"activeModelId": active}, message="Asistente visual y de prompts cambiado")


@router.post("/models/custom")
async def create_custom_model(request: Request):
    data = await _read_json_dict(request)
    repo_id = str(data.get("repoId") or "").strip()
    name = str(data.get("name") or repo_id).strip()
    backend = str(data.get("backend") or "flux2-4b").strip()
    family = str(data.get("family") or backend).strip()
    source = str(data.get("source") or "huggingface").strip()
    if not repo_id or "/" not in repo_id:
        return failure("El ID del repositorio debe tener el formato owner/repo-name", code=2204)
    if backend not in VALID_BACKENDS:
        return failure(f"Backend de inferencia no compatible; opciones: {', '.join(sorted(VALID_BACKENDS))}", code=2204)
    entry = add_custom_model({
        "repo_id": repo_id,
        "source": source,
        "name": name,
        "family": family,
        "backend": backend,
        "size_gb": float(data.get("sizeGB") or 0),
        "steps": int(data.get("steps") or 4),
        "guidance": data.get("guidance"),
        "scheduler": data.get("scheduler"),
    })
    return success(entry, message="Modelo personalizado añadido", status_code=201)


@router.delete("/models/custom/{repo_id:path}")
def remove_custom_model(repo_id: str):
    delete_custom_model(repo_id)
    return success(message="Modelo personalizado eliminado")


@router.get("/models/downloads")
def model_downloads():
    return success(download_manager.list_tasks())


@router.post("/models/downloads")
async def start_model_download(request: Request):
    data = await _read_json_dict(request)
    repo_id = data.get("repoId", "")
    source = data.get("source", "huggingface")
    try:
        return success(download_manager.start(repo_id, source=source), message="Tarea de descarga creada", status_code=202)
    except InsufficientSpaceError as exc:
        return failure(str(exc), code=2601, status_code=507)
    except ValueError as exc:
        return failure(str(exc), code=2201)


@router.delete("/models/downloads")
async def cancel_model_download(request: Request):
    data = await _read_json_dict(request)
    repo_id = data.get("repoId", "")
    source = data.get("source", "huggingface")
    try:
        download_manager.cancel(repo_id, source=source)
        return success(message="Solicitud de cancelación enviada")
    except ValueError as exc:
        return failure(str(exc), code=2202)


@router.get("/loras")
def get_loras():
    return success(list_loras())


@router.post("/loras")
async def register_lora(request: Request):
    data = await _read_json_dict(request)
    raw_path = str(data.get("path") or "").strip()
    if not raw_path:
        return failure("Indica la ruta del archivo LoRA", code=2210)
    resolved = Path(raw_path).expanduser().resolve()
    if not resolved.is_file() or resolved.suffix.lower() != ".safetensors":
        return failure("El LoRA debe ser un archivo .safetensors existente en local", code=2210)
    name = str(data.get("name") or resolved.stem).strip()
    try:
        scale = float(data.get("defaultScale", 0.8))
    except (TypeError, ValueError):
        return failure("El peso por defecto debe ser un número", code=2210)
    entry = add_lora({
        "id": uuid4().hex[:12],
        "name": name,
        "path": str(resolved),
        "defaultScale": max(0.0, min(2.0, scale)),
        "createdAt": datetime.now(UTC).isoformat(),
    })
    return success(entry, message="LoRA añadido", status_code=201)


@router.delete("/loras/{lora_id}")
def remove_lora(lora_id: str):
    delete_lora(lora_id)
    return success(message="LoRA eliminado")


@router.post("/media/inspect")
async def inspect_media(request: Request):
    """解析拖入 PNG 的内嵌生成参数（solis_studio 元数据块）。"""
    form = await request.form()
    images = [item for item in form.getlist("image") if hasattr(item, "read") and getattr(item, "filename", "")]
    if not images:
        return failure("Facilita el PNG que quieres analizar", code=2307)
    raw = await images[0].read()
    await images[0].close()
    meta = read_png_metadata(raw)
    if meta is None:
        return failure("No se pudo leer la información de la imagen", code=2307)
    return success(meta)


@router.post("/generate")
async def generate_image(request: Request):
    content_type = (request.headers.get("content-type") or "").lower()
    images = []
    if "application/json" in content_type:
        data = await _read_json_dict(request)
    else:
        form = await request.form()
        data = {key: value for key, value in form.items() if not hasattr(value, "read")}
        for field in ("images", "image"):
            for item in form.getlist(field):
                if hasattr(item, "read") and getattr(item, "filename", ""):
                    images.append(item)

    prompt = data.get("prompt")
    model_id = data.get("modelId", MODEL_ID)
    if not prompt:
        return failure("Introduce un prompt", code=2301)
    if not get_model_spec(model_id):
        return failure("Este modelo no es compatible", code=2302)

    try:
        batch_size = max(1, min(4, int(data.get("batchSize") or 1)))
    except (TypeError, ValueError):
        return failure("El tamaño del lote debe ser un entero entre 1 y 4", code=2304)

    loras = []
    raw_loras = data.get("loras")
    if isinstance(raw_loras, str) and raw_loras.strip():
        try:
            raw_loras = json.loads(raw_loras)
        except json.JSONDecodeError:
            raw_loras = []
    if isinstance(raw_loras, list):
        for item in raw_loras:
            if isinstance(item, dict) and item.get("path"):
                loras.append({"path": str(item["path"]), "scale": float(item.get("scale", 0.8))})

    images_dir = _images_dir(request)
    input_path = None
    input_paths = []
    try:
        mode = data.get("generationMode", "img2img")
        service = MfluxService(images_dir, model_id=model_id, generation_mode=mode)
        service.validate_references(len(images), prompt)
        for input_image in images:
            input_path, error = await _save_upload(input_image, images_dir)
            if error:
                return failure(error, code=2303)
            input_paths.append(input_path)

        validated = MfluxService.validate_params(
            data.get("width", 768),
            data.get("height", 1024),
            data.get("imageStrength") if input_path and mode == "img2img" else None,
        )
        options = service.validate_options(
            data.get("steps"),
            data.get("guidance"),
            data.get("seed"),
        )
        service.validate_generation_dimensions(validated["width"], validated["height"])
        check_generation_space(images_dir)

        batch_id = uuid4().hex[:12] if batch_size > 1 else None
        base_seed = options["seed"]
        submitted_tasks = []
        for idx in range(batch_size):
            # 批量生成时，每张子任务持有独立的上传文件副本（若存在参考图），避免首个任务删掉后继参考图。
            if idx == 0:
                task_input_path = input_path
                task_input_paths = list(input_paths)
            else:
                task_input_paths = []
                for src in input_paths:
                    dup = src.with_name(f"{uuid4().hex}{src.suffix}")
                    shutil.copy2(src, dup)
                    task_input_paths.append(dup)
                task_input_path = task_input_paths[0] if task_input_paths else None

            item_seed = (
                (base_seed + idx) % 4_294_967_295
                if base_seed is not None
                else ((time.time_ns() + idx * 9973) % 1_000_000_000 if batch_size > 1 else None)
            )
            task_params = {
                "model_id": model_id,
                "prompt": prompt,
                "width": validated["width"],
                "height": validated["height"],
                "seed": item_seed,
                "steps": options["steps"],
                "guidance": options["guidance"],
                "image_strength": validated["image_strength"],
                "generation_mode": mode,
            }
            if batch_id:
                task_params["batch_id"] = batch_id
            if loras:
                task_params["loras"] = loras
            submitted = _task_manager(request).submit(
                task_params,
                **({"input_paths": task_input_paths} if mode == "reference" else {"input_path": task_input_path}),
            )
            submitted_tasks.append(submitted)

        input_path = None
        input_paths = []
        primary = dict(submitted_tasks[0])
        if batch_size > 1:
            primary["batchId"] = batch_id
            primary["batchTasks"] = submitted_tasks
        return success(primary, message="Tarea añadida a la cola", status_code=202)
    except QueueFullError as exc:
        return failure(str(exc), code=2305, status_code=429)
    except InsufficientSpaceError as exc:
        return failure(str(exc), code=2600, status_code=507)
    except ValueError as exc:
        return failure(str(exc), code=2304)
    except Exception as exc:
        logger.exception("图片生成失败")
        return failure(f"Error de generación: {exc}", code=2500, status_code=500)
    finally:
        for path in input_paths:
            path.unlink(missing_ok=True)


@router.post("/prompt/enhance")
async def enhance_prompt(request: Request):
    """调用本地 Qwen3-VL 将简短想法扩写为专业生图提示词。"""
    data = await _read_json_dict(request)
    raw_prompt = str(data.get("prompt") or "").strip()
    style = str(data.get("style") or "").strip()
    try:
        result = await asyncio.to_thread(_vlm_service(request).enhance_prompt, raw_prompt, style)
        return success(result)
    except ValueError as exc:
        return failure(str(exc), code=2308)
    except Exception as exc:
        logger.exception("提示词扩写失败")
        return failure(f"No se pudo ampliar el prompt: {exc}", code=2504, status_code=500)


@router.get("/describe/model")
def describe_model(request: Request):
    service = _vlm_service(request)
    return success({"modelId": service.model_id, "cached": service.is_model_cached()})


@router.post("/describe")
async def describe_reference(request: Request):
    form = await request.form()
    images = [item for item in form.getlist("image") if hasattr(item, "read") and getattr(item, "filename", "")]
    if not images:
        return failure("Elige primero una imagen de referencia", code=2306)
    if len(images) > 1:
        return failure("Solo se puede analizar una imagen de referencia a la vez", code=2306)
    focus = str(form.get("focus") or "").strip()
    image_path, error = await _save_upload(images[0], _images_dir(request))
    if error or image_path is None:
        return failure(error or "No se pudo subir la imagen de referencia", code=2303)
    try:
        result = await asyncio.to_thread(_vlm_service(request).describe, image_path, focus)
        return success(result)
    except ValueError as exc:
        return failure(str(exc), code=2306)
    except Exception as exc:
        logger.exception("参考图分析失败")
        return failure(f"No se pudo analizar la imagen de referencia: {exc}", code=2502, status_code=500)
    finally:
        image_path.unlink(missing_ok=True)


@router.get("/generate/tasks")
def generation_tasks(request: Request):
    return success(_task_manager(request).list_tasks())


@router.get("/generate/tasks/{task_id}")
def generation_task(task_id: str, request: Request):
    task = _task_manager(request).get_task(task_id)
    if not task:
        return failure("La tarea no existe o el servicio se ha reiniciado", code=2405, status_code=404)
    return success(task)


@router.delete("/generate/tasks/{task_id}")
def cancel_generation_task(task_id: str, request: Request):
    task = _task_manager(request).cancel(task_id)
    if not task:
        return failure("La tarea no existe o el servicio se ha reiniciado", code=2405, status_code=404)
    return success(task, message="Solicitud de cancelación enviada")


@router.get("/history")
def history(q: str = "", model: str = "", favorite: bool = False, limit: int | None = None, offset: int = 0):
    clean_history()
    return success(get_all_history(q=q, model=model, favorite_only=favorite, limit=limit, offset=offset))


@router.patch("/history/{timestamp}")
async def patch_history(timestamp: str, request: Request):
    data = await _read_json_dict(request)
    favorite = data.get("favorite") if "favorite" in data else None
    tags = data.get("tags") if isinstance(data.get("tags"), list) else None
    updated = update_history_entry(timestamp, favorite=favorite, tags=tags)
    if not updated:
        return failure("El registro no existe", code=2404, status_code=404)
    return success(updated, message="Actualizado")


@router.delete("/history/{timestamp}")
def delete_image(timestamp: str):
    entry = get_history_by_timestamp(timestamp)
    if not isinstance(entry, dict):
        return failure("El registro no existe", code=2404, status_code=404)
    try:
        image_path = Path(entry["image_path"])
        if image_path.exists():
            image_path.unlink()
        thumb_str = entry.get("thumbnail_path")
        if thumb_str:
            Path(thumb_str).unlink(missing_ok=True)
        delete_history(timestamp)
        return success(message="Eliminado correctamente")
    except Exception as exc:
        logger.exception("删除图片失败")
        return failure(f"No se pudo eliminar: {exc}", code=2501, status_code=500)
