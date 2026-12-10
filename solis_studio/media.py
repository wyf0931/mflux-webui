"""媒体资产管线：PNG 无损元数据内嵌/读取 + WebP 轻量缩略图生成。"""

import io
import json
from pathlib import Path
from typing import Any

from PIL import Image, PngImagePlugin

METADATA_KEY = "solis_studio"
THUMBNAIL_MAX_EDGE = 512


def embed_png_metadata(image_path: Path, payload: dict[str, Any]) -> None:
    """将完整生成参数以无损 tEXt/iTXt 块写入 PNG，拖回工作台可 100% 复现。"""
    if not image_path.is_file():
        return
    try:
        with Image.open(image_path) as img:
            pnginfo = PngImagePlugin.PngInfo()
            pnginfo.add_text(METADATA_KEY, json.dumps(payload, ensure_ascii=False))
            summary = (
                f"{payload.get('prompt', '')}\n"
                f"Model: {payload.get('model', '')}, Size: {payload.get('width', '')}x{payload.get('height', '')}, "
                f"Steps: {payload.get('steps', '')}, Seed: {payload.get('seed', '')}, Guidance: {payload.get('guidance', '')}"
            )
            pnginfo.add_text("parameters", summary)
            tmp_path = image_path.with_suffix(".meta.png")
            img.save(tmp_path, format="PNG", pnginfo=pnginfo)
            tmp_path.replace(image_path)
    except Exception:
        # 元数据写入失败不影响主图产出
        pass


def read_png_metadata(source: Path | bytes) -> dict[str, Any] | None:
    """从 PNG 文件或字节流中提取 Solis Studio 元数据；若无内嵌 JSON 则返回基础尺寸信息。"""
    try:
        stream = io.BytesIO(source) if isinstance(source, bytes) else source
        with Image.open(stream) as img:
            width, height = img.size
            raw = img.info.get(METADATA_KEY)
            if isinstance(raw, str):
                data = json.loads(raw)
                if isinstance(data, dict):
                    data.setdefault("width", width)
                    data.setdefault("height", height)
                    data["embedded"] = True
                    return data
            return {"width": width, "height": height, "embedded": False}
    except Exception:
        return None


def ensure_thumbnail(image_path: Path, thumbnails_dir: Path, max_edge: int = THUMBNAIL_MAX_EDGE) -> Path | None:
    """生成轻量 WebP 缩略图供画廊高速加载（单张 ~20-40 KB）。"""
    if not image_path.is_file():
        return None
    thumbnails_dir.mkdir(parents=True, exist_ok=True)
    thumb_path = thumbnails_dir / f"{image_path.stem}.webp"
    if thumb_path.is_file():
        return thumb_path
    try:
        with Image.open(image_path) as img:
            copy = img.copy()
            copy.thumbnail((max_edge, max_edge), Image.Resampling.LANCZOS)
            tmp = thumb_path.with_suffix(".tmp.webp")
            copy.save(tmp, format="WEBP", quality=82, method=4)
            tmp.replace(thumb_path)
        return thumb_path
    except Exception:
        return None
