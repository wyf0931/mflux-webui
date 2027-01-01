"""模型下载与缓存生命周期管理：通用磁盘增量实时进度/速率/ETA、立即取消、代理配置与缓存清理。"""

import os
import re
import shutil
import subprocess
import sys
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


def detect_macos_system_proxy() -> str:
    """在 macOS 上通过 scutil --proxy 自动读取当前开启的系统代理地址。"""
    if sys.platform != "darwin":
        return ""
    try:
        out = subprocess.run(
            ["scutil", "--proxy"],
            capture_output=True,
            text=True,
            check=True,
            timeout=2,
        ).stdout
    except Exception:
        return ""

    def _val(key: str) -> str:
        match = re.search(rf"^\s*{re.escape(key)}\s*:\s*(.+?)\s*$", out, re.MULTILINE)
        return match.group(1).strip() if match else ""

    if _val("HTTPSEnable") == "1" and _val("HTTPSProxy") and _val("HTTPSPort"):
        return f"http://{_val('HTTPSProxy')}:{_val('HTTPSPort')}"
    if _val("HTTPEnable") == "1" and _val("HTTPProxy") and _val("HTTPPort"):
        return f"http://{_val('HTTPProxy')}:{_val('HTTPPort')}"
    if _val("SOCKSEnable") == "1" and _val("SOCKSProxy") and _val("SOCKSPort"):
        return f"socks5://{_val('SOCKSProxy')}:{_val('SOCKSPort')}"
    return ""


def _reset_hf_http_session() -> None:
    """重置 huggingface_hub 缓存的 HTTP 连接池，确保新代理无需重启即刻生效。"""
    try:
        from huggingface_hub.utils._http import close_session

        close_session()
    except Exception:
        pass


def apply_proxy_setting(proxy_url: str | None = None) -> str:
    """将用户配置的代理应用到当前进程环境变量，使 huggingface_hub / httpx / modelscope 即时生效。"""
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
    _reset_hf_http_session()
    return cleaned


def test_proxy_connection(proxy_url: str = "") -> dict:
    """测试指定代理（或直连）访问 HuggingFace 的连通性与延迟。"""
    import httpx

    cleaned = (proxy_url or "").strip()
    if cleaned and "://" not in cleaned:
        cleaned = f"http://{cleaned}"
    started = time.monotonic()
    try:
        with httpx.Client(
            proxy=cleaned or None,
            timeout=6.0,
            follow_redirects=True,
            trust_env=False,
        ) as client:
            resp = client.head("https://huggingface.co")
            latency_ms = round((time.monotonic() - started) * 1000)
            return {
                "ok": resp.status_code < 500,
                "statusCode": resp.status_code,
                "latencyMs": latency_ms,
                "proxy": cleaned,
                "target": "huggingface.co",
            }
    except httpx.TimeoutException as exc:
        raise ValueError("Tiempo de espera agotado al conectar con HuggingFace (6 s); comprueba que el nodo del proxy funcione") from exc
    except httpx.ConnectError as exc:
        if cleaned:
            raise ValueError(f"No se pudo conectar con el proxy {cleaned} (puerto sin escuchar o proxy detenido)") from exc
        raise ValueError(f"Falló la conexión directa con HuggingFace: {exc}") from exc
    except Exception as exc:
        raise ValueError(f"Falló la prueba de conexión del proxy: {exc}") from exc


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
        raise ValueError("ID de repositorio de modelo no válido")
    root = cache_root(source).resolve()
    target = repo_cache_dir(repo_id, source).resolve()
    if root not in target.parents:
        raise ValueError("Se rechaza borrar rutas fuera del directorio de caché")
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
            raise ValueError(f"El origen de modelos {source} no está habilitado")
        spec = get_model_spec(repo_id, source)
        assistant_spec = get_assistant_spec(repo_id) if source == "huggingface" else None
        if spec:
            if not spec.custom and not is_mflux_image_model(repo_id):
                raise ValueError("Solo se admiten modelos de imagen o asistentes declarados en el catálogo")
            size_gb = spec.size_gb
        elif assistant_spec:
            size_gb = assistant_spec.size_gb
        else:
            raise ValueError("Solo se admiten modelos de imagen o asistentes declarados en el catálogo")
        check_download_space(cache_root(source), int(size_gb * 1024**3))
        task_key = self._task_key(source, repo_id)
        with self._lock:
            active = self._tasks.get(task_key)
            if active and active["status"] in {"queued", "downloading"}:
                return active
            cancel_event = Event()
            estimated_bytes = int(size_gb * 1024**3) if size_gb > 0 else 0
            existing_bytes = _dir_size(repo_cache_dir(repo_id, source))
            initial_done = min(existing_bytes, estimated_bytes) if estimated_bytes > 0 else existing_bytes
            task = {
                "taskId": task_key,
                "repoId": repo_id,
                "source": source,
                "status": "queued",
                "currentFile": "Reanudando la descarga anterior…" if initial_done > 0 else "Preparando la descarga…",
                "filesDone": 0,
                "filesTotal": 0,
                "bytesDone": initial_done,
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
                raise ValueError("No hay ninguna tarea de descarga que cancelar")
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

        max_retries = 4

        def _with_retry(label: str, fn):
            last_exc = None
            for attempt in range(1, max_retries + 1):
                if cancel_event.is_set():
                    raise _DownloadCancelledError()
                try:
                    return fn()
                except _DownloadCancelledError:
                    raise
                except Exception as exc:
                    last_exc = exc
                    if attempt >= max_retries or cancel_event.is_set():
                        raise
                    wait_sec = 2 * (2 ** (attempt - 1))
                    self._set(
                        task_key,
                        currentFile=f"Conexión interrumpida; reintento automático en {wait_sec}s ({attempt}/{max_retries - 1}): {label}",
                        speedBps=0,
                    )
                    if cancel_event.wait(wait_sec):
                        raise _DownloadCancelledError()
                    apply_proxy_setting()
            if last_exc:
                raise last_exc

        monitor_thread = threading.Thread(target=_monitor_cache_growth, daemon=True, name="dl-progress-monitor")
        monitor_thread.start()
        try:
            if source == "modelscope":
                self._set(task_key, status="downloading", currentFile="Descargando la instantánea del modelo desde ModelScope…")
                from modelscope.hub.snapshot_download import snapshot_download

                _with_retry("Instantánea de ModelScope", lambda: snapshot_download(repo_id))
            else:
                self._set(task_key, status="downloading", currentFile="Obteniendo la lista de archivos del repositorio…")
                info = _with_retry(
                    "Lista de archivos",
                    lambda: HfApi().model_info(repo_id, files_metadata=True, timeout=20),
                )
                files = [file for file in (info.siblings or []) if file.rfilename]
                total = sum(file.size or 0 for file in files) or estimated_bytes
                total_box[0] = total
                self._set(task_key, status="downloading", filesTotal=len(files), bytesTotal=total)
                completed_bytes = 0

                for index, file in enumerate(files, start=1):
                    if cancel_event.is_set():
                        raise _DownloadCancelledError()
                    self._set(task_key, currentFile=file.rfilename)
                    # hf_hub_download 原生基于 .incomplete 块断点续传；中断后自动重试不重头下载。
                    _with_retry(
                        file.rfilename,
                        lambda filename=file.rfilename: hf_hub_download(repo_id=repo_id, filename=filename),
                    )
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
