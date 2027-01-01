"""单进程图片生成队列与模型空闲缓存。"""

import gc
import logging
import os
import queue
import threading
import time
import traceback
from datetime import datetime
from pathlib import Path
from uuid import uuid4

from .db import (
    add_history_entry,
    create_generation_task,
    delete_incomplete_generation_tasks,
    get_generation_task,
    get_generation_tasks,
    trim_terminal_generation_tasks,
    update_generation_task,
)
from .disk_space import check_generation_space
from .events import event_bus
from .media import embed_png_metadata, ensure_thumbnail
from .memory_orchestrator import clear_mlx_cache, memory_orchestrator
from .mflux_service import MfluxService, TaskCancelledError
from .model_registry import get_model_spec

DEFAULT_MODEL_IDLE_TTL_SECONDS = 300
DEFAULT_QUEUE_MAX_SIZE = 10
TERMINAL_STATUSES = {"succeeded", "failed", "cancelled"}


def _positive_int_from_env(name, default):
    try:
        value = int(os.getenv(name, str(default)).strip())
    except (AttributeError, ValueError):
        return default
    return value if value > 0 else default


class ModelCache:
    """在单 worker 内复用已加载模型，并在空闲或统一内存紧张时释放强引用。"""

    def __init__(self, idle_ttl_seconds=DEFAULT_MODEL_IDLE_TTL_SECONDS, clock=time.monotonic):
        self.idle_ttl_seconds = idle_ttl_seconds
        self._clock = clock
        self._models = {}

    def get(self, service):
        key = getattr(service, "cache_key", service.model_id)
        # 同一仓库的文本/视觉编辑实例不能混用，也不同时保留两套权重。
        other = service.model_id if key != service.model_id else service.model_id + "::reference"
        if other in self._models:
            del self._models[other]
            gc.collect()
            clear_mlx_cache()
        cached = self._models.get(key)
        if cached is None:
            cached = {"model": service.load_model(), "last_used": self._clock()}
            self._models[key] = cached
            memory_orchestrator.set_loaded("diffusion", list(self._models.keys()))
        return cached["model"]

    def mark_used(self, model_id):
        cached = self._models.get(model_id)
        if cached is not None:
            cached["last_used"] = self._clock()

    def unload_expired(self):
        now = self._clock()
        expired = [
            model_id for model_id, cached in self._models.items()
            if now - cached["last_used"] >= self.idle_ttl_seconds
        ]
        for model_id in expired:
            del self._models[model_id]
        if expired:
            gc.collect()
            clear_mlx_cache()
            memory_orchestrator.set_loaded("diffusion", list(self._models.keys()))
        return expired

    def clear(self):
        self._models.clear()
        gc.collect()
        clear_mlx_cache()
        memory_orchestrator.set_loaded("diffusion", [])


class QueueFullError(RuntimeError):
    pass


class GenerationTaskManager:
    """将 Web 请求转为 FIFO 任务，并由单线程独占 GPU 推理。"""

    def __init__(self, images_dir, *, queue_max_size=None, model_idle_ttl_seconds=None,
                 service_factory=MfluxService, start_worker=True, logger=None):
        self.images_dir = Path(images_dir)
        self.queue_max_size = queue_max_size or _positive_int_from_env(
            "SOLIS_QUEUE_MAX_SIZE", DEFAULT_QUEUE_MAX_SIZE
        )
        ttl = model_idle_ttl_seconds or _positive_int_from_env(
            "SOLIS_MODEL_IDLE_TTL_SECONDS", DEFAULT_MODEL_IDLE_TTL_SECONDS
        )
        self.model_cache = ModelCache(ttl)
        memory_orchestrator.register_slot("diffusion", self.model_cache.clear)
        self._service_factory = service_factory
        self._queue = queue.Queue()
        self._submit_lock = threading.Lock()
        self._cancel_events: dict[str, threading.Event] = {}
        self._progress: dict[str, dict] = {}
        self._logger = logger or logging.getLogger(__name__)
        delete_incomplete_generation_tasks()
        self._worker = None
        if start_worker:
            self._worker = threading.Thread(target=self._work, name="mflux-generation-worker", daemon=True)
            self._worker.start()

    @staticmethod
    def _now():
        return datetime.now().astimezone().isoformat(timespec="microseconds")

    def submit(self, params, input_path=None, input_paths=None):
        with self._submit_lock:
            pending = self._pending_tasks()
            if len(pending) >= self.queue_max_size:
                raise QueueFullError("La cola de generación está llena; inténtalo más tarde")

            task_id = str(uuid4())
            task = {
                "task_id": task_id,
                "status": "pending",
                "created_at": self._now(),
                "started_at": None,
                "finished_at": None,
                "error": None,
                "logs": None,
                "filename": None,
                "timestamp": None,
                "duration": None,
                "metadata": None,
                "input_path": str(input_path) if input_path else None,
                "input_paths": [str(path) for path in input_paths or []],
                "params": params,
            }
            create_generation_task(task)
            self._cancel_events[task_id] = threading.Event()
            self._queue.put(task_id)
            position = len(pending) + 1
            payload = {
                "taskId": task_id,
                "status": "pending",
                "position": position,
                "ahead": position - 1,
                "queueLength": position,
                "etaSeconds": self._estimate_eta(position - 1),
            }
            event_bus.publish("task.created", self._serialize_task(task))
            return payload

    def cancel(self, task_id):
        """取消排队中或正在运行的生成任务。"""
        with self._submit_lock:
            task = get_generation_task(task_id)
            if not task:
                return None
            status = task.get("status")
            if status in TERMINAL_STATUSES:
                return self._serialize_task(task)
            cancel_event = self._cancel_events.setdefault(task_id, threading.Event())
            cancel_event.set()
            if status == "pending":
                updated = update_generation_task(task_id, {
                    "status": "cancelled",
                    "finished_at": self._now(),
                    "error": "Tarea cancelada",
                })
                for path_str in [*(task.get("input_paths") or []), *([task["input_path"]] if task.get("input_path") else [])]:
                    Path(path_str).unlink(missing_ok=True)
                self._cancel_events.pop(task_id, None)
                serialized = self._serialize_task(updated or task)
                event_bus.publish("task.cancelled", serialized)
                return serialized
            serialized = self._serialize_task(task)
            serialized["cancelling"] = True
            event_bus.publish("task.cancelling", serialized)
            return serialized

    def get_task(self, task_id):
        task = get_generation_task(task_id)
        return self._serialize_task(task, include_logs=True) if task else None

    def list_tasks(self):
        tasks = [self._serialize_task(task) for task in get_generation_tasks()]
        return {
            "tasks": tasks,
            "queueLength": len(self._pending_tasks()),
            "runningTaskId": next((task["taskId"] for task in tasks if task["status"] == "running"), None),
        }

    def _pending_tasks(self):
        return sorted(
            (task for task in get_generation_tasks() if task["status"] == "pending"),
            key=lambda task: (task["created_at"], task["task_id"]),
        )

    def _estimate_eta(self, ahead):
        if ahead <= 0:
            return 0
        durations = [
            task["duration"] for task in get_generation_tasks()
            if task["status"] == "succeeded" and isinstance(task.get("duration"), (int, float))
        ][:5]
        if not durations:
            return None
        return round(sum(durations) / len(durations) * ahead)

    def _serialize_task(self, task, include_logs=False):
        spec = get_model_spec(task["params"]["model_id"])
        result = {
            "taskId": task["task_id"],
            "status": task["status"],
            "createdAt": task["created_at"],
            "startedAt": task.get("started_at"),
            "finishedAt": task.get("finished_at"),
            "prompt": task["params"]["prompt"],
            "modelId": task["params"]["model_id"],
            "modelName": spec.name if spec else task["params"]["model_id"],
            "width": task["params"]["width"],
            "height": task["params"]["height"],
            "steps": task["params"].get("steps"),
            "generationMode": task["params"].get("generation_mode", "img2img"),
            "batchId": task["params"].get("batch_id"),
            "loras": task["params"].get("loras") or [],
            "referenceCount": len(task.get("input_paths") or []) or int(bool(task.get("input_path"))),
            "duration": task.get("duration"),
            "filename": task.get("filename"),
            "timestamp": task.get("timestamp"),
            "metadata": task.get("metadata"),
            "error": task.get("error"),
        }
        if include_logs:
            result["logs"] = task.get("logs") or task.get("error")
        if task["status"] == "running":
            progress = self._progress.get(task["task_id"])
            if progress:
                result["step"] = progress.get("step", 0)
                result["totalSteps"] = progress.get("totalSteps", task["params"].get("steps") or 0)
            cancel_event = self._cancel_events.get(task["task_id"])
            if cancel_event and cancel_event.is_set():
                result["cancelling"] = True
        if task["status"] == "pending":
            pending = self._pending_tasks()
            position = next((index + 1 for index, item in enumerate(pending) if item["task_id"] == task["task_id"]), None)
            result.update({
                "position": position,
                "ahead": position - 1 if position else 0,
                "queueLength": len(pending),
                "etaSeconds": self._estimate_eta(position - 1) if position else None,
            })
        return result

    def _work(self):
        while True:
            try:
                task_id = self._queue.get(timeout=1)
            except queue.Empty:
                self.model_cache.unload_expired()
                continue

            try:
                self._run_task(task_id)
            except Exception:
                self._logger.exception("生成任务 worker 发生未处理异常：%s", task_id)
            finally:
                self._queue.task_done()
                self.model_cache.unload_expired()

    def _run_task(self, task_id):
        task = get_generation_task(task_id)
        if not task or task.get("status") != "pending":
            return
        task = dict(task)

        cancel_event = self._cancel_events.setdefault(task_id, threading.Event())
        if cancel_event.is_set():
            updated = update_generation_task(task_id, {
                "status": "cancelled", "finished_at": self._now(), "error": "Tarea cancelada",
            })
            event_bus.publish("task.cancelled", self._serialize_task(updated or task))
            return

        started = update_generation_task(task_id, {"status": "running", "started_at": self._now()})
        total_steps = int(task["params"].get("steps") or 0)
        self._progress[task_id] = {"step": 0, "totalSteps": total_steps}
        event_bus.publish("task.started", self._serialize_task(started or task))
        input_path = Path(task["input_path"]) if task.get("input_path") else None
        input_paths = [Path(path) for path in task.get("input_paths", [])]
        params = dict(task["params"])

        def on_progress(step, total):
            self._progress[task_id] = {"step": step, "totalSteps": total}
            event_bus.publish("task.progress", {
                "taskId": task_id,
                "step": step,
                "totalSteps": total,
            })

        try:
            # 入队后可能又写入了其他文件，开始推理前再确认一次剩余空间。
            check_generation_space(self.images_dir)
            with memory_orchestrator.gpu_lock:
                memory_orchestrator.prepare_for("diffusion")
                service = self._service_factory(self.images_dir, model_id=params["model_id"])
                service.generation_mode = params.get("generation_mode", "img2img")
                loras = params.get("loras") or []
                if loras and hasattr(service, "lora_paths"):
                    service.lora_paths = [item["path"] for item in loras]
                    service.lora_scales = [float(item.get("scale", 0.8)) for item in loras]
                model = self.model_cache.get(service)
                reference_options = {"input_images": input_paths} if service.generation_mode == "reference" else {}
                generate_kwargs = {
                    "prompt": params["prompt"], "width": params["width"], "height": params["height"],
                    "seed": params.get("seed"), "steps": params.get("steps"), "guidance": params.get("guidance"),
                    "input_image": input_path, "image_strength": params.get("image_strength"), "model": model,
                    **reference_options,
                }
                if isinstance(service, MfluxService):
                    generate_kwargs["cancel_event"] = cancel_event
                    generate_kwargs["on_progress"] = on_progress
                result = service.generate(**generate_kwargs)
                self.model_cache.mark_used(getattr(service, "cache_key", service.model_id))

            output_path = Path(result.image_path)
            embed_png_metadata(output_path, {
                "model": result.model,
                "prompt": result.prompt,
                "width": result.width,
                "height": result.height,
                **(result.metadata or {}),
            })
            thumb_path = ensure_thumbnail(output_path, self.images_dir.parent / "thumbnails")
            timestamp = result.filename.removesuffix(".png")
            add_history_entry({
                "timestamp": timestamp, "model": result.model, "width": result.width,
                "height": result.height, "prompt": result.prompt, "image_path": result.image_path,
                "thumbnail_path": str(thumb_path) if thumb_path else "",
                "duration": result.duration, "metadata": result.metadata,
                "batch_id": params.get("batch_id"),
            })
            updated = update_generation_task(task_id, {
                "status": "succeeded", "finished_at": self._now(), "filename": result.filename,
                "timestamp": timestamp, "duration": result.duration, "metadata": result.metadata,
            })
            event_bus.publish("task.completed", self._serialize_task(updated or task))
        except TaskCancelledError:
            updated = update_generation_task(task_id, {
                "status": "cancelled", "finished_at": self._now(), "error": "Tarea cancelada",
            })
            event_bus.publish("task.cancelled", self._serialize_task(updated or task))
        except Exception as exc:
            task_logs = (
                f"ID de tarea: {task_id}\nModelo: {params['model_id']}\n\n{traceback.format_exc()}"
            )
            self._logger.exception("图片生成任务失败：%s", task_id)
            updated = update_generation_task(task_id, {
                "status": "failed", "finished_at": self._now(), "error": f"Error de generación: {exc}",
                "logs": task_logs,
            })
            event_bus.publish("task.failed", self._serialize_task(updated or task))
        finally:
            self._progress.pop(task_id, None)
            self._cancel_events.pop(task_id, None)
            for path in [*input_paths, *([input_path] if input_path else [])]:
                path.unlink(missing_ok=True)
            trim_terminal_generation_tasks()
