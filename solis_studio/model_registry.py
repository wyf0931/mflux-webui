"""从 JSON 配置加载 mflux 模型目录与运行时能力声明。"""

import json
import os
from dataclasses import dataclass

from .db import list_custom_models
from .memory_orchestrator import detect_total_memory_gb, memory_fit_for_model
from .paths import PROJECT_ROOT

MODEL_CONFIG_PATH = PROJECT_ROOT / "config" / "models.json"
MODEL_SOURCES = ("huggingface", "modelscope")
VALID_MODEL_REPOS = ("all", *MODEL_SOURCES)


@dataclass(frozen=True)
class ModelSpec:
    key: str
    repo_id: str
    source: str
    name: str
    family: str
    backend: str
    size_gb: float
    steps: int
    guidance: float | None
    scheduler: str | None
    supports_image_to_image: bool = True
    custom: bool = False

    @property
    def guidance_mode(self):
        if self.backend == "zimage":
            return "ignored"
        if self.backend == "qwen21" or self.backend.startswith("flux2-"):
            return "fixed"
        return "editable"


def _load_config_payload():
    try:
        with MODEL_CONFIG_PATH.open(encoding="utf-8") as config_file:
            config = json.load(config_file)
    except (OSError, json.JSONDecodeError) as exc:
        raise RuntimeError(f"No se pudo leer la configuración de modelos {MODEL_CONFIG_PATH}: {exc}") from exc
    if not isinstance(config, dict) or not isinstance(config.get("models"), list):
        raise RuntimeError("La configuración de modelos debe contener el array models")
    return config


_CONFIG_PAYLOAD = _load_config_payload()
MODEL_CONFIG = _CONFIG_PAYLOAD["models"]
ASSISTANTS_CONFIG = _CONFIG_PAYLOAD.get("assistants") if isinstance(_CONFIG_PAYLOAD.get("assistants"), list) else []


@dataclass(frozen=True)
class AssistantSpec:
    key: str
    repo_id: str
    name: str
    family: str
    quantization: str
    size_gb: float
    min_ram_gb: int
    tier: str
    tagline: str


def iter_assistant_specs():
    for entry in ASSISTANTS_CONFIG:
        repo_id = entry.get("huggingface")
        if not repo_id:
            continue
        yield AssistantSpec(
            key=entry["key"],
            repo_id=repo_id,
            name=entry["name"],
            family=entry["family"],
            quantization=entry.get("quantization", "4-bit"),
            size_gb=float(entry.get("sizeGB", 0)),
            min_ram_gb=int(entry.get("minRamGB", 16)),
            tier=entry.get("tier", ""),
            tagline=entry.get("tagline", ""),
        )


def get_assistant_spec(repo_id: str) -> AssistantSpec | None:
    if not repo_id:
        return None
    for spec in iter_assistant_specs():
        if spec.repo_id.casefold() == repo_id.casefold():
            return spec
    return None


def recommended_assistant_repo_id(total_ram_gb: float | None = None) -> str:
    """按本机统一内存容量推荐最合理的视觉与提示词助手模型。"""
    ram = total_ram_gb if total_ram_gb is not None else detect_total_memory_gb()
    if ram >= 48:
        preferred = "lmstudio-community/Qwen3-VL-8B-Instruct-MLX-4bit"
    elif ram >= 32:
        preferred = "mlx-community/Qwen3-VL-4B-Instruct-4bit"
    elif ram >= 24:
        preferred = "LiquidAI/LFM3-VL-2B-MLX-8bit"
    else:
        preferred = "LiquidAI/LFM3-VL-2B-MLX-4bit"
    spec = get_assistant_spec(preferred)
    if spec:
        return spec.repo_id
    first = next(iter_assistant_specs(), None)
    return first.repo_id if first else preferred


def catalog_assistants(active_repo_id: str | None = None, total_ram_gb: float | None = None):
    """返回精选视觉/提示词助手目录（带安装状态、内存适配度与硬件推荐标记）。"""
    from huggingface_hub import try_to_load_from_cache

    ram = total_ram_gb if total_ram_gb is not None else detect_total_memory_gb()
    recommended_id = recommended_assistant_repo_id(ram)
    items = []
    for spec in iter_assistant_specs():
        try:
            cached_path = try_to_load_from_cache(spec.repo_id, "config.json")
            installed = isinstance(cached_path, str)
        except Exception:
            installed = False
        items.append({
            "key": spec.key,
            "source": "huggingface",
            "repoId": spec.repo_id,
            "repoUrl": _repo_url("huggingface", spec.repo_id),
            "name": spec.name,
            "family": spec.family,
            "quantization": spec.quantization,
            "sizeGB": spec.size_gb,
            "minRamGB": spec.min_ram_gb,
            "tier": spec.tier,
            "tagline": spec.tagline,
            "memoryFit": memory_fit_for_model(spec.size_gb, ram),
            "recommended": spec.repo_id.casefold() == recommended_id.casefold(),
            "installed": installed,
            "active": bool(active_repo_id and spec.repo_id.casefold() == active_repo_id.casefold()),
        })
    return items


def configured_sources():
    """返回当前启用的模型渠道；空值或非法值均按 all 处理。"""
    value = os.getenv("MODEL_REPO", "all").strip().casefold()
    return MODEL_SOURCES if value == "all" or value not in VALID_MODEL_REPOS else (value,)


def _spec_from_entry(entry, source, repo_id):
    return ModelSpec(
        key=entry["key"], repo_id=repo_id, source=source,
        name=entry["name"], family=entry["family"], backend=entry["backend"],
        size_gb=float(entry.get("sizeGB", 0)), steps=int(entry.get("steps", 4)),
        guidance=entry.get("guidance"), scheduler=entry.get("scheduler"),
        supports_image_to_image=bool(entry.get("supportsImageToImage", True)),
    )


def iter_model_specs(sources=None):
    """按配置顺序返回可用渠道的模型能力（含用户在 SQLite 中登记的自定义模型）。"""
    sources = tuple(sources or configured_sources())
    seen: set[tuple[str, str]] = set()
    for entry in MODEL_CONFIG:
        for source in sources:
            repo_id = entry.get(source)
            if repo_id:
                seen.add((source, repo_id.casefold()))
                yield _spec_from_entry(entry, source, repo_id)
    for custom in list_custom_models():
        source = custom.get("source") or "huggingface"
        repo_id = custom.get("repo_id") or ""
        if not repo_id or source not in sources or (source, repo_id.casefold()) in seen:
            continue
        yield ModelSpec(
            key=f"custom-{repo_id}",
            repo_id=repo_id,
            source=source,
            name=custom["name"],
            family=custom["family"],
            backend=custom["backend"],
            size_gb=float(custom.get("size_gb") or 0),
            steps=int(custom.get("steps") or 4),
            guidance=custom.get("guidance"),
            scheduler=custom.get("scheduler"),
            supports_image_to_image=True,
            custom=True,
        )


def get_model_spec(repo_id, source=None):
    """按仓库 ID 和可选渠道返回模型能力。"""
    if not repo_id:
        return None
    for spec in iter_model_specs((source,) if source else MODEL_SOURCES):
        if spec.repo_id.casefold() == repo_id.casefold():
            return spec

    normalized = repo_id.casefold().replace("_", "-")
    fallback = None
    if "krea-2" in normalized or "krea2" in normalized:
        fallback = ("Krea 2 Turbo", "krea2", 8, 1.0, "er_sde")
    elif "z-image" in normalized or "zimage" in normalized:
        fallback = ("Z-Image Turbo", "zimage", 4, None, None)
    elif any(token in normalized for token in ("flux2-klein-4b", "flux-2-klein-4b", "flux.2-klein-4b")):
        fallback = ("FLUX.2 Klein 4B", "flux2-4b", 4, 1.0, "flow_match_euler_discrete")
    elif any(token in normalized for token in ("flux2-klein-9b", "flux-2-klein-9b", "flux.2-klein-9b")):
        fallback = ("FLUX.2 Klein 9B", "flux2-9b", 4, 1.0, "flow_match_euler_discrete")
    elif any(token in normalized for token in (
        "qwen-image-2-1-turbo", "qwen-image-21-turbo", "qwen-2.1-turbo", "qwen-image-turbo-21",
    )):
        fallback = ("Qwen Image 2.1 Turbo", "qwen21", 8, 1.0, "linear")
    if not fallback:
        return None
    family, backend, steps, guidance, scheduler = fallback
    return ModelSpec(repo_id, repo_id, source or "huggingface", repo_id, family, backend, 0, steps, guidance, scheduler)


def _repo_url(source, repo_id):
    host = "huggingface.co" if source == "huggingface" else "modelscope.cn/models"
    return f"https://{host}/{repo_id}"


def catalog_models(installed_ids=(), sources=None):
    """返回带渠道、仓库链接和安装状态的受控模型目录。"""
    installed = {
        (item.get("source", "huggingface"), item["repoId"]): item
        if isinstance(item, dict)
        else {"repoId": item, "sizeBytes": 0}
        for item in installed_ids
    }
    installed_any_source = {
        item["repoId"] if isinstance(item, dict) else item: item
        for item in installed_ids
    }
    models = []
    for spec in iter_model_specs(sources):
        cached_item = installed.get((spec.source, spec.repo_id)) or installed_any_source.get(spec.repo_id)
        is_installed = cached_item is not None
        disk_bytes = cached_item.get("sizeBytes", 0) if isinstance(cached_item, dict) else 0
        models.append({
            "key": spec.key, "source": spec.source, "repoId": spec.repo_id,
            "repoUrl": _repo_url(spec.source, spec.repo_id), "name": spec.name,
            "family": spec.family, "sizeGB": spec.size_gb, "diskBytes": disk_bytes,
            "memoryFit": memory_fit_for_model(spec.size_gb),
            "custom": spec.custom,
            "steps": spec.steps,
            "guidance": spec.guidance, "guidanceMode": spec.guidance_mode,
            "scheduler": spec.scheduler,
            "installed": is_installed, "supportsImageToImage": spec.supports_image_to_image,
            "supportsReferenceEditing": spec.backend == "qwen21",
            "maxReferenceImages": 10 if spec.backend == "qwen21" else 1,
        })
    return models
