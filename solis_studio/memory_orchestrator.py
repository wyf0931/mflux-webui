"""Apple Silicon 统一内存与 MLX GPU 调度器：统筹 Diffusion (mflux) 与 VLM (mlx-vlm) 生命周期。"""

import gc
import os
import subprocess
import sys
import threading
from collections.abc import Callable
from typing import Any

from .events import event_bus


def detect_total_memory_gb() -> float:
    """探测本机总物理内存（GB），优先读取 macOS sysctl hw.memsize。"""
    if sys.platform == "darwin":
        try:
            out = subprocess.run(
                ["sysctl", "-n", "hw.memsize"],
                capture_output=True,
                text=True,
                check=True,
                timeout=2,
            ).stdout.strip()
            mem_bytes = int(out)
            if mem_bytes > 0:
                return round(mem_bytes / (1024**3), 1)
        except Exception:
            pass
    try:
        pages = os.sysconf("SC_PHYS_PAGES")
        page_size = os.sysconf("SC_PAGE_SIZE")
        if pages > 0 and page_size > 0:
            return round((pages * page_size) / (1024**3), 1)
    except (AttributeError, OSError, ValueError):
        pass
    return 16.0


def memory_fit_for_model(size_gb: float, total_memory_gb: float | None = None) -> str:
    """根据本机统一内存估算模型运行流畅度：optimal / comfortable / tight。"""
    total = total_memory_gb if total_memory_gb is not None else detect_total_memory_gb()
    if size_gb <= 0:
        return "comfortable"
    estimated_working_gb = size_gb * 1.45 + 3.0
    if estimated_working_gb <= total * 0.68:
        return "optimal"
    if estimated_working_gb <= total * 0.90:
        return "comfortable"
    return "tight"


def clear_mlx_cache() -> None:
    """若 MLX 已加载，显式释放 Metal 缓冲内存。"""
    mx = sys.modules.get("mlx.core")
    if mx is not None:
        for fn_name in ("clear_cache",):
            fn = getattr(mx, fn_name, None)
            if callable(fn):
                try:
                    fn()
                except Exception:
                    pass


def _mlx_memory_mb() -> tuple[float, float]:
    mx = sys.modules.get("mlx.core")
    if mx is None:
        return 0.0, 0.0
    active = 0.0
    cache = 0.0
    try:
        if hasattr(mx, "get_active_memory"):
            active = round(mx.get_active_memory() / (1024**2), 1)
        if hasattr(mx, "get_cache_memory"):
            cache = round(mx.get_cache_memory() / (1024**2), 1)
    except Exception:
        pass
    return active, cache


class UnifiedMemoryOrchestrator:
    """单进程统一 GPU 互斥锁与跨引擎权重驱逐策略，杜绝 16GB/24GB Mac 双模型并发 OOM。"""

    def __init__(self, total_memory_gb: float | None = None):
        self.total_memory_gb = total_memory_gb if total_memory_gb is not None else detect_total_memory_gb()
        # 32GB 及以下统一内存设备不允许 Diffusion 与 VLM 同时常驻
        self.allow_co_residency = self.total_memory_gb >= 48.0
        self.gpu_lock = threading.RLock()
        self._state_lock = threading.Lock()
        self._evictors: dict[str, Callable[[], None]] = {}
        self._loaded: dict[str, list[str]] = {}

    def register_slot(self, slot: str, evictor: Callable[[], None]) -> None:
        with self._state_lock:
            self._evictors[slot] = evictor

    def prepare_for(self, slot: str) -> None:
        """在指定引擎加载权重前调用；低内存设备上自动驱逐其他引擎权重。"""
        if self.allow_co_residency:
            return
        with self._state_lock:
            others = [(name, fn) for name, fn in self._evictors.items() if name != slot and self._loaded.get(name)]
        for name, evictor in others:
            try:
                evictor()
            finally:
                with self._state_lock:
                    self._loaded[name] = []
        if others:
            gc.collect()
            clear_mlx_cache()
            self.broadcast_status()

    def set_loaded(self, slot: str, model_ids: list[str]) -> None:
        with self._state_lock:
            self._loaded[slot] = list(model_ids)
        self.broadcast_status()

    def unload_all(self) -> dict[str, Any]:
        with self.gpu_lock:
            with self._state_lock:
                evictors = list(self._evictors.items())
            for name, evictor in evictors:
                try:
                    evictor()
                finally:
                    with self._state_lock:
                        self._loaded[name] = []
            gc.collect()
            clear_mlx_cache()
        snapshot = self.status()
        event_bus.publish("system.memory", snapshot)
        return snapshot

    def status(self) -> dict[str, Any]:
        active_mb, cache_mb = _mlx_memory_mb()
        with self._state_lock:
            loaded_models = [m for items in self._loaded.values() for m in items]
            slots = {k: list(v) for k, v in self._loaded.items() if v}
        return {
            "totalMemoryGB": self.total_memory_gb,
            "recommendedBudgetGB": round(self.total_memory_gb * 0.72, 1),
            "allowCoResidency": self.allow_co_residency,
            "mlxActiveMB": active_mb,
            "mlxCacheMB": cache_mb,
            "loadedModels": loaded_models,
            "loadedSlots": slots,
        }

    def broadcast_status(self) -> None:
        event_bus.publish("system.memory", self.status())


memory_orchestrator = UnifiedMemoryOrchestrator()
