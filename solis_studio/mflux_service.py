"""mflux Python API 适配层。"""

import math
import re
import time
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from .checkpoints import resolve_krea_checkpoint
from .model_registry import ModelSpec, get_model_spec

MODEL_ID = "mflux-community/krea-2-turbo-mflux-q4"
# Krea 2 Turbo 是 CFG 1.0 蒸馏模型；更高的引导系数会偏离官方采样设置并损伤画面质量。
DEFAULTS = {"width": 768, "height": 1376, "steps": 8, "guidance": 1.0}


class TaskCancelledError(RuntimeError):
    """用户主动取消正在执行的推理任务。"""


@dataclass
class GenerationResult:
    image_path: str
    filename: str
    duration: float
    model: str
    width: int
    height: int
    prompt: str
    metadata: dict = field(default_factory=dict)


class MfluxService:
    """按模型目录中的能力声明调用 mflux Python API。"""

    def __init__(self, images_dir, model_id=MODEL_ID, generation_mode="img2img", lora_paths=None, lora_scales=None):
        self.images_dir = Path(images_dir)
        self.images_dir.mkdir(parents=True, exist_ok=True)
        self.model_id = model_id
        self.generation_mode = generation_mode
        self.lora_paths = list(lora_paths or [])
        self.lora_scales = list(lora_scales or [])
        spec = get_model_spec(model_id)
        if not spec:
            raise ValueError("Este modelo no es compatible")
        self.spec: ModelSpec = spec

    @property
    def cache_key(self):
        base = self.model_id + ("::reference" if self.generation_mode == "reference" else "")
        if self.lora_paths:
            lora_sig = ",".join(f"{p}:{s}" for p, s in zip(self.lora_paths, self.lora_scales))
            return f"{base}::lora={lora_sig}"
        return base

    def validate_references(self, count, prompt):
        if not isinstance(prompt, str):
            raise ValueError("El prompt debe ser texto")
        if self.generation_mode not in ("img2img", "reference"):
            raise ValueError("Modo de generación no compatible")
        if self.generation_mode == "reference":
            if self.spec.backend != "qwen21":
                raise ValueError("La edición con varias referencias solo está disponible para Qwen Image 2.1 Turbo")
            if not 1 <= count <= 10:
                raise ValueError("La edición con varias referencias requiere subir entre 1 y 10 imágenes")
            chinese = dict(zip("一二三四五六七八九", range(1, 10)))
            chinese["十"] = 10

            def replace(match):
                value = match.group(1) or match.group(2)
                number = int(value) if value.isascii() and value.isdigit() else chinese.get(value, 0)
                if not 1 <= number <= count:
                    raise ValueError(f"La referencia de imagen {match.group(0)} supera las {count} imágenes subidas")
                return f"<image{number}>"

            return re.sub(r"<image(\d+)>|图([一二三四五六七八九十百零〇\d]+)", replace, prompt)
        if count > 1:
            raise ValueError("El modo de imagen a imagen solo admite una referencia; usa la edición con varias referencias")
        return prompt

    def validate_generation_dimensions(self, width, height):
        if self.generation_mode == "reference" and (width % 32 or height % 32):
            raise ValueError("En la edición con varias referencias, el ancho y el alto deben ser múltiplos de 32")

    @staticmethod
    def validate_params(width, height, image_strength=None):
        try:
            width = int(width)
            height = int(height)
        except (TypeError, ValueError) as exc:
            raise ValueError("Las dimensiones de la imagen deben ser numéricas") from exc

        width = max(256, min(2048, width)) // 16 * 16
        height = max(256, min(2048, height)) // 16 * 16
        if image_strength is not None:
            try:
                image_strength = float(image_strength)
            except (TypeError, ValueError) as exc:
                raise ValueError("La intensidad de la referencia debe ser un número") from exc
            if not math.isfinite(image_strength) or not 0 <= image_strength <= 1:
                raise ValueError("La intensidad de la referencia debe estar entre 0 y 1")
        return {"width": width, "height": height, "image_strength": image_strength}

    def validate_options(self, steps=None, guidance=None, seed=None):
        """在任务入队及加载权重前验证高级参数。"""
        try:
            step_value = float(steps if steps not in (None, "") else self.spec.steps)
            seed_value = float(seed) if seed not in (None, "") else None
            guidance_value = float(guidance if guidance not in (None, "") else (
                self.spec.guidance if self.spec.guidance is not None else DEFAULTS["guidance"]
            ))
        except (TypeError, ValueError, OverflowError) as exc:
            raise ValueError("Pasos, guía (CFG) y semilla deben ser números válidos") from exc
        if not math.isfinite(step_value) or not step_value.is_integer() or not 1 <= step_value <= 100:
            raise ValueError("Los pasos deben ser un entero entre 1 y 100")
        if self.generation_mode == "reference" and step_value < 2:
            raise ValueError("La edición con varias referencias requiere al menos 2 pasos")
        if not math.isfinite(guidance_value) or not 0 <= guidance_value <= 20:
            raise ValueError("La guía (CFG) debe estar entre 0 y 20")
        if self.spec.backend == "qwen21" and guidance_value != 1.0:
            raise ValueError("La guía (CFG) de Qwen Image 2.1 Turbo debe ser 1.0")
        if seed_value is not None and (
            not math.isfinite(seed_value) or not seed_value.is_integer() or not 0 <= seed_value <= 4_294_967_295
        ):
            raise ValueError("La semilla debe ser un entero entre 0 y 4294967295")
        return {"steps": int(step_value), "guidance": guidance_value,
                "seed": int(seed_value) if seed_value is not None else None}

    def _load_model(self):
        """按模型家族加载已缓存的量化模型。"""
        # 延迟导入 MLX，确保模型目录、缓存 API 和开发测试不需要在导入阶段初始化 Metal。
        from mflux.models.common.config import ModelConfig
        from mflux.models.flux2 import Flux2Klein
        from mflux.models.krea2 import Krea2
        from mflux.models.qwen21.variants.txt2img.qwen_image_21 import QwenImage21
        from mflux.models.z_image import ZImageTurbo

        lora_kwargs: dict[str, Any] = {}
        if self.lora_paths:
            lora_kwargs = {"lora_paths": self.lora_paths, "lora_scales": self.lora_scales}

        if self.spec.backend == "krea2":
            return Krea2(model_config=ModelConfig.krea2(), model_path=resolve_krea_checkpoint(self.model_id), **lora_kwargs)
        if self.spec.backend == "zimage":
            return ZImageTurbo(model_path=self.model_id, **lora_kwargs)
        if self.spec.backend == "flux2-4b":
            return Flux2Klein(model_config=ModelConfig.flux2_klein_4b(), model_path=self.model_id, **lora_kwargs)
        if self.spec.backend == "flux2-9b":
            return Flux2Klein(model_config=ModelConfig.flux2_klein_9b(), model_path=self.model_id, **lora_kwargs)
        if self.spec.backend == "qwen21":
            if self.generation_mode == "reference":
                from mflux.models.qwen21.variants.edit.qwen_image_21_edit import (
                    QwenImage21Edit,
                )
                return QwenImage21Edit(model_config=ModelConfig.qwen_image_21_turbo(), model_path=self.model_id, **lora_kwargs)
            return QwenImage21(model_config=ModelConfig.qwen_image_21_turbo(), model_path=self.model_id, **lora_kwargs)
        raise ValueError("Este modelo no es compatible")

    def load_model(self):
        """加载模型，供进程级模型缓存管理器调用。"""
        return self._load_model()

    def generate(self, prompt, width, height, seed=None, steps=None, guidance=None,
                 input_image=None, image_strength=None, model=None, input_images=None,
                 cancel_event=None, on_progress=None):
        references = list(input_images or ([input_image] if input_image else []))
        encoded_prompt = self.validate_references(len(references), prompt)
        image_strength = image_strength if self.generation_mode == "img2img" and input_image and image_strength not in (None, "") else None
        validated = self.validate_params(width, height, image_strength)
        self.validate_generation_dimensions(validated["width"], validated["height"])
        options = self.validate_options(steps, guidance, seed)
        steps, guidance = options["steps"], options["guidance"]
        seed = options["seed"] if options["seed"] is not None else time.time_ns() % 1_000_000_000

        if cancel_event is not None and cancel_event.is_set():
            raise TaskCancelledError("Tarea cancelada")

        filename = f"{datetime.now(UTC).astimezone().strftime('%Y-%m-%d-%H-%M-%S-%f')}.png"
        output_path = self.images_dir / filename
        started_at = time.monotonic()
        callback_registered = None
        try:
            model = model or self.load_model()
            if cancel_event is not None and cancel_event.is_set():
                raise TaskCancelledError("Tarea cancelada")
            arguments: dict[str, Any] = dict(
                seed=seed,
                prompt=encoded_prompt,
                num_inference_steps=steps,
                height=validated["height"],
                width=validated["width"],
                guidance=guidance,
                scheduler=self.spec.scheduler,
            )
            if self.generation_mode == "reference":
                arguments.update(image_paths=references, output_resolution=1024)
            else:
                arguments.update(image_path=input_image, image_strength=validated["image_strength"])

            if on_progress is not None:
                on_progress(0, steps)

            callbacks = getattr(model, "callbacks", None)
            if callbacks is not None and hasattr(callbacks, "register") and (cancel_event is not None or on_progress is not None):
                class _StepObserver:
                    def call_in_loop(self, t, seed, prompt, latents, config, time_steps):
                        if cancel_event is not None and cancel_event.is_set():
                            raise TaskCancelledError("Tarea cancelada")
                        if on_progress is not None:
                            on_progress(min(int(t) + 1, steps), steps)

                callback_registered = _StepObserver()
                callbacks.register(callback_registered)

            image = model.generate_image(**arguments)
            if cancel_event is not None and cancel_event.is_set():
                raise TaskCancelledError("Tarea cancelada")
            image.save(output_path)
            if on_progress is not None:
                on_progress(steps, steps)
        except TaskCancelledError:
            output_path.unlink(missing_ok=True)
            raise
        except Exception as exc:
            raise RuntimeError(f"Error de generación de mflux: {exc}") from exc
        finally:
            if callback_registered is not None:
                callbacks = getattr(model, "callbacks", None)
                in_loop = getattr(callbacks, "in_loop_callbacks", None)
                if isinstance(in_loop, list) and callback_registered in in_loop:
                    in_loop.remove(callback_registered)

        if not output_path.is_file():
            raise RuntimeError("mflux no generó ninguna imagen de salida")

        return GenerationResult(
            image_path=str(output_path), filename=filename,
            duration=time.monotonic() - started_at, model=self.model_id,
            width=validated["width"], height=validated["height"], prompt=prompt,
            metadata={"seed": seed, "steps": steps, "guidance": guidance,
                      "scheduler": self.spec.scheduler,
                      "generationMode": self.generation_mode, "referenceCount": len(references),
                      "imageStrength": validated["image_strength"] if input_image else None},
        )
