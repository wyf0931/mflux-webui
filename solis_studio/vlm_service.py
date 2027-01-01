"""用本地 mlx-vlm 视觉模型把参考图描述成生图提示词。"""

import gc
import json
import os
import re
import threading
import time
from typing import Any, cast

from .db import get_setting, set_setting
from .memory_orchestrator import clear_mlx_cache, memory_orchestrator
from .model_registry import iter_assistant_specs, recommended_assistant_repo_id

DEFAULT_MODEL_ID = "lmstudio-community/Qwen3-VL-8B-Instruct-MLX-4bit"
MAX_FOCUS_LENGTH = 300
MAX_TOKENS = 1200

# 顺序即前端结构化表格的展示顺序。
STRUCTURE_FIELDS = (
    "Composición y encuadre",
    "Sujeto y acción",
    "Entorno y fondo",
    "Luz y exposición",
    "Color y paleta",
    "Cámara y parámetros",
    "Estilo y textura",
)

INSTRUCTION = """You are an expert AI image prompt engineer. Analyze the image and output ONLY a single valid JSON object (no thinking process, no markdown fences, no extra text):
{{"prompt": "<one fluent English image-generation prompt ordered by subject, action, setting, composition, lighting, color palette, lens/camera, and style/texture>", "structure": {{{fields}}}}}
Rules:
1. "prompt" MUST be in English and directly usable for text-to-image models.
2. Each value inside "structure" MUST be one concise Spanish sentence describing that dimension.
3. For "Cámara y parámetros", infer plausible focal length, aperture, depth of field, and shutter/shooting style.
4. Never mention "reference image" or "imagen de referencia".{focus}"""


def configured_model_id():
    """返回当前生效的视觉与提示词助手模型 ID（优先级：环境变量 > 用户设置 > 本机内存推荐）。"""
    env_override = os.getenv("SOLIS_VLM_MODEL", "").strip()
    if env_override:
        return env_override
    saved = get_setting("active_vlm_model")
    if saved and saved.strip():
        return saved.strip()
    return recommended_assistant_repo_id()


def build_instruction(focus=""):
    """构造要求模型输出 JSON 的中文指令。"""
    fields = ", ".join(f'"{field}": ""' for field in STRUCTURE_FIELDS)
    focus = (focus or "").strip()[:MAX_FOCUS_LENGTH]
    focus_line = f"\nPuntos de interés del usuario: {focus}" if focus else "\nEl usuario no indicó puntos de interés; describe de forma equilibrada."
    return INSTRUCTION.format(fields=fields, focus=focus_line)


def _strip_thinking(text: str) -> str:
    """移除推理模型可能输出的 <think>...</think> 思维链块，只保留最终回答。"""
    if not isinstance(text, str):
        return ""
    cleaned = re.sub(r"<think>.*?</think>", "", text, flags=re.DOTALL | re.IGNORECASE).strip()
    if "<think>" in cleaned.lower():
        # 若思维链被截断未闭合，但后续或末尾包含 JSON，则尽量截出 JSON；否则去掉开头标签。
        idx = cleaned.lower().find("<think>")
        after = cleaned[idx + len("<think>"):]
        json_start = after.find("{")
        cleaned = after[json_start:].strip() if json_start != -1 else after.strip()
    return cleaned


def _extract_json(text):
    """从可能带思维链、代码围栏或前后缀的回复中取出最后一个完整 JSON 对象。"""
    cleaned = _strip_thinking(text)
    cleaned = re.sub(r"^```(?:json)?\s*|\s*```$", "", cleaned.strip(), flags=re.MULTILINE).strip()
    start, end = cleaned.find("{"), cleaned.rfind("}")
    if start == -1 or end <= start:
        return None
    candidate = cleaned[start:end + 1]
    try:
        return json.loads(candidate)
    except json.JSONDecodeError:
        # 若前面文本里混入过花括号，尝试从最后一个包含 "prompt" 的 '{' 开始解析
        alt_start = cleaned.rfind('{"prompt"')
        if alt_start != -1 and end > alt_start:
            try:
                return json.loads(cleaned[alt_start:end + 1])
            except json.JSONDecodeError:
                pass
        return None


def _structure_rows(structure):
    """把 dict 或 list 形式的结构化结果归一为有序的 label/value 行。"""
    if isinstance(structure, dict):
        items = [{"label": key, "value": value} for key, value in structure.items()]
    elif isinstance(structure, list):
        items = [
            {"label": item.get("label") or item.get("name"), "value": item.get("value") or item.get("detail")}
            for item in structure if isinstance(item, dict)
        ]
    else:
        items = []

    rows = []
    for item in items:
        label = str(item.get("label") or "").strip()
        value = str(item.get("value") or "").strip()
        if label and value:
            rows.append({"label": label, "value": value})
    order = {field: index for index, field in enumerate(STRUCTURE_FIELDS)}
    # 固定维度优先且按固定顺序；模型额外给出的维度排在其后。
    return sorted(rows, key=lambda row: order.get(row["label"], len(order)))


def parse_description(text):
    """把模型输出解析为一句提示词与结构化行；JSON 不可用时降级为清理后的纯文本提示词。"""
    if not isinstance(text, str) or not text.strip():
        raise ValueError("El modelo visual no devolvió ninguna descripción")
    data = _extract_json(text)
    if not isinstance(data, dict):
        fallback = _strip_thinking(text).strip()
        if not fallback:
            raise ValueError("El modelo visual no devolvió un prompt utilizable")
        return {"prompt": fallback, "structure": []}

    rows = _structure_rows(data.get("structure"))
    prompt = str(data.get("prompt") or "").strip()
    if not prompt:
        # 模型偶尔只给出结构化结果，用维度内容拼出可用的提示词。
        prompt = "; ".join(f"{row['label']}: {row['value']}" for row in rows)
    if not prompt:
        raise ValueError("El modelo visual no devolvió un prompt utilizable")
    return {"prompt": prompt, "structure": rows}


class VlmService:
    """进程内复用视觉模型；由 UnifiedMemoryOrchestrator 统筹 GPU 互斥与显存回收。"""

    def __init__(self, model_id=None):
        self.model_id = model_id or configured_model_id()
        self._lock = threading.Lock()
        self._loaded = None
        memory_orchestrator.register_slot("vlm", self.unload)

    def unload(self):
        with self._lock:
            self._loaded = None
        gc.collect()
        clear_mlx_cache()
        memory_orchestrator.set_loaded("vlm", [])

    def set_model_id(self, repo_id: str) -> str:
        repo_id = (repo_id or "").strip()
        if not repo_id:
            raise ValueError("Indica un ID de repositorio de modelo asistente válido")
        if repo_id != self.model_id:
            self.unload()
            self.model_id = repo_id
        set_setting("active_vlm_model", repo_id)
        return self.model_id

    @staticmethod
    def _is_repo_cached(repo_id: str) -> bool:
        from huggingface_hub import try_to_load_from_cache

        cached = try_to_load_from_cache(repo_id, "config.json")
        return isinstance(cached, str)

    def is_model_cached(self):
        """只使用已下载的权重，避免分析时意外拉取数 GB 模型。"""
        return self._is_repo_cached(self.model_id)

    def _ensure_ready_model(self):
        """优先使用当前选中的助手；若未下载则自动回退到本机任意已安装的助手，不强绑特定模型。"""
        if self.is_model_cached():
            return self.model_id
        for spec in iter_assistant_specs():
            if spec.repo_id != self.model_id and self._is_repo_cached(spec.repo_id):
                self.set_model_id(spec.repo_id)
                return self.model_id
        raise ValueError("Aún no hay ningún modelo asistente visual instalado; ve a «Modelos → Asistentes visuales y de prompt», elige uno y descárgalo")

    def _load(self):
        from mlx_vlm import load
        from mlx_vlm.utils import load_config

        model, processor = load(self.model_id)
        return model, processor, load_config(self.model_id)

    @staticmethod
    def _format_chat_prompt(processor, config, instruction: str, num_images: int) -> str:
        """构造聊天模板，对支持思考模式的模型（如 LFM3-VL / Qwen3）默认关闭思考链以直出结构化结果。"""
        from mlx_vlm.prompt_utils import apply_chat_template

        try:
            return cast(
                str,
                apply_chat_template(
                    processor,
                    config,
                    instruction,
                    num_images=num_images,
                    enable_thinking=False,
                ),
            )
        except TypeError:
            return cast(str, apply_chat_template(processor, config, instruction, num_images=num_images))

    def describe(self, image_path, focus=""):
        """分析一张本地图片，返回提示词、结构化维度、模型与耗时。"""
        self._ensure_ready_model()
        instruction = build_instruction(focus)
        started_at = time.monotonic()
        try:
            with memory_orchestrator.gpu_lock, self._lock:
                memory_orchestrator.prepare_for("vlm")
                # 延迟导入 MLX，模型库、缓存接口和测试都不需要初始化 Metal。
                from mlx_vlm import generate

                if self._loaded is None:
                    self._loaded = self._load()
                    memory_orchestrator.set_loaded("vlm", [self.model_id])
                model, processor, config = self._loaded
                prompt = self._format_chat_prompt(processor, config, instruction, num_images=1)
                # mlx-vlm 的 generate 签名把 processor 标注成 tokenizer，实际接受 VLM processor。
                run = cast(Any, generate)
                output = run(
                    model, processor, prompt, image=[str(image_path)],
                    max_tokens=MAX_TOKENS, temperature=0.0, verbose=False,
                )
        except Exception as exc:
            raise RuntimeError(f"Error al analizar con el modelo visual: {exc}") from exc

        text = getattr(output, "text", None) or str(output)
        return {
            "model": self.model_id,
            "duration": round(time.monotonic() - started_at, 1),
            **parse_description(text),
        }

    def enhance_prompt(self, raw_prompt: str, style: str = "") -> dict[str, Any]:
        """用本地视觉语言助手将简短中文/英文想法扩写为专业摄影/艺术英文生图提示词。"""
        raw_prompt = (raw_prompt or "").strip()
        if not raw_prompt:
            raise ValueError("Escribe primero la idea del prompt que quieres ampliar")
        self._ensure_ready_model()
        style_hint = f"Target style: {style}. " if style.strip() else ""
        instruction = (
            "You are a world-class AI image prompt director. Expand the user's short idea into ONE rich, "
            "fluent English prompt ready for FLUX/Qwen image generation. "
            f"{style_hint}Output ONLY the final English prompt text—no thinking, no quotes, no prefix, no explanation. "
            "Include vivid subject details, composition, lighting, color palette, lens/camera feel, and texture.\n"
            f"User idea: {raw_prompt}"
        )
        started_at = time.monotonic()
        try:
            with memory_orchestrator.gpu_lock, self._lock:
                memory_orchestrator.prepare_for("vlm")
                from mlx_vlm import generate

                if self._loaded is None:
                    self._loaded = self._load()
                    memory_orchestrator.set_loaded("vlm", [self.model_id])
                model, processor, config = self._loaded
                prompt = self._format_chat_prompt(processor, config, instruction, num_images=0)
                run = cast(Any, generate)
                output = run(model, processor, prompt, max_tokens=420, temperature=0.4, verbose=False)
        except Exception as exc:
            raise RuntimeError(f"Error al ampliar el prompt: {exc}") from exc

        raw_text = getattr(output, "text", None) or str(output)
        enhanced = _strip_thinking(raw_text).strip().strip('"').strip("'")
        if not enhanced:
            raise ValueError("El modelo no devolvió un resultado válido")
        return {
            "prompt": enhanced,
            "model": self.model_id,
            "duration": round(time.monotonic() - started_at, 1),
        }
