"""模型下载与缓存生命周期管理：通用磁盘增量实时进度/速率/ETA、立即取消、代理配置与缓存清理。"""

import os
import shutil
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Event, Lock

from huggingface_hub import HfApi, hf_hub_download
from huggingface_hub.constants import HF_HUB_CACHE

from .db import get_setting, set_setting
from .disk_space import check_download_space, free_bytes
from .events import event_bus
from .model_cache import is_mflux_image_model
from .model_registry import configured_sources, get_assistant_spec, get_model_spec

PROXY_ENV_KEYS = ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy")


def apply_proxy_setting(proxy_url: str | None = None) -> str:
    """将用户配置的代理应用到当前进程环境变量，使 huggingface_hub / httpx / modelscope 生效。"""
    if proxy_url is None:
        proxy_url = get_setting("download_proxy", "") or ""
    cleaned = proxy_url.strip()
    if cleaned:
        if "://" not in cleaned:
            cleaned = f"http://{cleaned}"
        for key in PROXY_ENV_KEYS:
            os.environ[key] = cleaned
    else:
        for key in PROXY_ENV_KEYS:
            os.environ.pop(key, None)
    return cleaned


def save_proxy_setting(proxy_url: str) -> str:
    cleaned = proxy_url.strip()
    if cleaned and "://" not in cleaned:
        cleaned = f"http://{cleaned}"
    set_setting("download_proxy", cleaned)
    return apply_proxy_setting(cleaned)


def cache_root(source: str) -> Path:
    if source == "modelscope":
        return Path(os.getenv("MODELSCOPE_CACHE", Path.home() / ".cache" / "modelscope" / "hub" / "models"))
    return Path(HF_HUB_CACHE)


def repo_cache_dir(repo_id: str, source: str = "huggingface") -> Path:
    root = cache_root(source)
    if source == "modelscope":
        return root / repo_id
    return root / f"models--{repo_id.replace('/', '--')}"


def _dir_size(path: Path) -> int:
    total = 0
    if not path.exists():
        return 0
    for item in path.rglob("*"):
        if item.is_file() and not item.is_symlink():
            try:
                total += item.stat().st_size
            except OSError:
                pass
    return total


def delete_cached_model(repo_id: str, source: str = "huggingface") -> int:
    repo_id = (repo_id or "").strip()
    if not repo_id or "/" not in repo_id or ".." in repo_id:
        raise ValueError("无效的模型仓库 ID")
    root = cache_root(source).resolve()
    target = repo_cache_dir(repo_id, source).resolve()
    if root not in target.parents:
        raise ValueError("拒绝删除缓存目录之外的路径")
    if not target.exists():
        return 0
    freed = _dir_size(target)
    shutil.rmtree(target)
    return freed


def cache_disk_summary() -> dict:
    hf_root = cache_root("huggingface")
    ms_root = cache_root("modelscope")
    hf_bytes = _dir_size(hf_root) if hf_root.exists() else 0
    ms_bytes = _dir_size(ms_root) if ms_root.exists() else 0
    free = free_bytes(hf_root if hf_root.exists() else Path.home())
    return {
        "huggingfaceBytes": hf_bytes,
        "modelscopeBytes": ms_bytes,
        "totalCacheBytes": hf_bytes + ms_bytes,
        "freeDiskBytes": free,
    }


class _DownloadCancelledError(RuntimeError):
    pass


class ModelDownloadManager:
    def __init__(self):
        self._tasks = {}
        self._cancel_events = {}
        self._lock = Lock()
        self._executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="model-download")

    @staticmethod
    def _task_key(source, repo_id):
        return f"{source}:{repo_id}"

    def _set(self, task_key, **updates):
        with self._lock:
            updated = {**self._tasks.get(task_key, {}), **updates}
            self._tasks[task_key] = updated
        event_bus.publish("download.updated", updated)

    def list_tasks(self):
        with self._lock:
            return list(self._tasks.values())

    def start(self, repo_id, source="huggingface"):
        if source not in configured_sources():
            raise ValueError(f"当前未启用 {source} 模型渠道")
        spec = get_model_spec(repo_id, source)
        assistant_spec = get_assistant_spec(repo_id) if source == "huggingface" else None
        if spec:
            if not spec.custom and not is_mflux_image_model(repo_id):
                raise ValueError("仅支持目录中声明的图像或助手模型")
            size_gb = spec.size_gb
        elif assistant_spec:
            size_gb = assistant_spec.size_gb
        else:
            raise ValueError("仅支持目录中声明的图像或助手模型")
        check_download_space(cache_root(source), int(size_gb * 1024**3))
        task_key = self._task_key(source, repo_id)
        with self._lock:
            active = self._tasks.get(task_key)
            if active and active["status"] in {"queued", "downloading"}:
                return active
            cancel_event = Event()
            estimated_bytes = int(size_gb * 1024**3) if size_gb > 0 else 0
            task = {
                "taskId": task_key,
                "repoId": repo_id,
                "source": source,
                "status": "queued",
                "currentFile": "正在准备下载…",
                "filesDone": 0,
                "filesTotal": 0,
                "bytesDone": 0,
                "bytesTotal": estimated_bytes,
                "speedBps": 0,
                "etaSeconds": None,
                "error": None,
            }
            self._tasks[task_key] = task
            self._cancel_events[task_key] = cancel_event
        self._executor.submit(self._download, task_key, repo_id, source, cancel_event, estimated_bytes)
        return task

    def cancel(self, repo_id, source="huggingface"):
        task_key = self._task_key(source, repo_id)
        with self._lock:
            task = self._tasks.get(task_key)
            event = self._cancel_events.get(task_key)
            if not task or not event or task["status"] not in {"queued", "downloading"}:
                raise ValueError("没有可取消的下载任务")
            event.set()
        self._set(task_key, status="cancelling")

    def _download(self, task_key, repo_id, source, cancel_event, estimated_bytes=0):
        apply_proxy_setting()
        started_at = time.monotonic()
        stop_monitor = Event()
        target_cache = repo_cache_dir(repo_id, source)
        total_box = [estimated_bytes]

        # 通用缓存目录字节监视线程：无论底层是 hf_xet、hf_transfer 还是 ModelScope，均每 0.5s 实时推送精确进度与速度！
        def _monitor_cache_growth():
            prev_bytes = _dir_size(target_cache)
            prev_ts = time.monotonic()
            smooth_speed = 0.0
            while not stop_monitor.wait(0.5):
                if cancel_event.is_set():
                    break
                cur_bytes = _dir_size(target_cache)
                now = time.monotonic()
                dt = max(0.1, now - prev_ts)
                delta = max(0, cur_bytes - prev_bytes)
                inst_speed = delta / dt
                smooth_speed = inst_speed if smooth_speed == 0 else (smooth_speed * 0.65 + inst_speed * 0.35)
                prev_bytes = cur_bytes
                prev_ts = now
                total_target = total_box[0]
                done_display = min(cur_bytes, total_target) if total_target > 0 else cur_bytes
                remaining = max(0, total_target - done_display) if total_target > 0 else 0
                eta = int(remaining / smooth_speed) if smooth_speed > 1024 and remaining > 0 else None
                if cur_bytes > 0:
                    self._set(
                        task_key,
                        bytesDone=done_display,
                        bytesTotal=total_target,
                        speedBps=int(smooth_speed),
                        etaSeconds=eta,
                    )

        monitor_thread = threading.Thread(target=_monitor_cache_growth, daemon=True, name="dl-progress-monitor")
        monitor_thread.start()
        try:
            if source == "modelscope":
                self._set(task_key, status="downloading", currentFile="正在从 ModelScope 拉取模型快照…")
                from modelscope.hub.snapshot_download import snapshot_download

                if cancel_event.is_set():
                    raise _DownloadCancelledError()
                snapshot_download(repo_id)
            else:
                self._set(task_key, status="downloading", currentFile="正在获取仓库文件清单…")
                info = HfApi().model_info(repo_id, files_metadata=True, timeout=20)
                files = [file for file in (info.siblings or []) if file.rfilename]
                total = sum(file.size or 0 for file in files) or estimated_bytes
                total_box[0] = total
                self._set(task_key, status="downloading", filesTotal=len(files), bytesTotal=total)
                completed_bytes = 0

                for index, file in enumerate(files, start=1):
                    if cancel_event.is_set():
                        raise _DownloadCancelledError()
                    self._set(task_key, currentFile=file.rfilename)
                    hf_hub_download(repo_id=repo_id, filename=file.rfilename)
                    completed_bytes += file.size or 0
                    elapsed = max(0.2, time.monotonic() - started_at)
                    speed = int(completed_bytes / elapsed)
                    remaining = max(0, total - completed_bytes) if total else 0
                    eta = int(remaining / speed) if speed > 0 and remaining > 0 else None
                    self._set(
                        task_key,
                        filesDone=index,
                        bytesDone=max(completed_bytes, _dir_size(target_cache) if total == 0 else min(total, max(completed_bytes, _dir_size(target_cache)))),
                        speedBps=speed,
                        etaSeconds=eta,
                    )
            self._set(
                task_key,
                status="completed",
                currentFile=None,
                bytesDone=total_box[0],
                speedBps=0,
                etaSeconds=0,
            )
        except _DownloadCancelledError:
            self._set(task_key, status="cancelled", currentFile=None, speedBps=0, etaSeconds=None)
        except Exception as exc:
            self._set(task_key, status="failed", currentFile=None, speedBps=0, etaSeconds=None, error=str(exc))
        finally:
            stop_monitor.set()


download_manager = ModelDownloadManager()
