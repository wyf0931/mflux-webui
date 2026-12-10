"""桌面后端入口：由 Tauri 托管的 uv 运行时拉起，通过 stdin 接收会话配置，输出 ready 事件。"""

import argparse
import json
import logging
import os
import socket
import sys
import threading
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))


def prepare_private_temp_dirs(data_dir: Path):
    """把临时目录放进应用数据目录，避免系统临时目录不可用时后端启动失败。"""
    logger = logging.getLogger(__name__)
    temp_dir = Path(data_dir) / "tmp"
    try:
        temp_dir.mkdir(parents=True, exist_ok=True)
        os.environ["TMPDIR"] = str(temp_dir)
    except OSError as error:
        logger.warning("无法创建 %s，继续使用系统临时目录：%s", temp_dir, error)


def log_free_space(data_dir: Path):
    """启动时记录剩余磁盘空间，便于排查磁盘写满导致的异常退出。"""
    from solis_studio.disk_space import (
        GENERATION_MIN_FREE_BYTES,
        format_size,
        free_bytes,
    )

    available = free_bytes(data_dir)
    logger = logging.getLogger(__name__)
    (logger.warning if available < GENERATION_MIN_FREE_BYTES else logger.info)(
        "数据目录剩余磁盘空间：%s（生成至少需要 %s）",
        format_size(available),
        format_size(GENERATION_MIN_FREE_BYTES),
    )


def self_test():
    """在托管运行时内实际导入全部模型，并执行一次 Metal 运算（不下载权重）。"""
    import mlx.core as mx
    import mlx_vlm
    import transformers
    from mflux.models.common.config import ModelConfig
    from mflux.models.flux2 import Flux2Klein
    from mflux.models.krea2 import Krea2
    from mflux.models.qwen21.variants.edit.qwen_image_21_edit import QwenImage21Edit
    from mflux.models.qwen21.variants.txt2img.qwen_image_21 import QwenImage21
    from mflux.models.z_image import ZImageTurbo
    from transformers import AutoTokenizer

    mx.set_default_device(mx.gpu)
    result = mx.sum(mx.array([1.0, 2.0, 3.0])).item()
    if result != 6.0:
        raise RuntimeError("Metal 运算自检失败")
    qwen2_tokenizer = getattr(transformers, "Qwen2TokenizerFast")
    print(
        json.dumps(
            {
                "metal": True,
                "mlxVlm": mlx_vlm.__name__,
                "tokenizers": [AutoTokenizer.__name__, qwen2_tokenizer.__name__],
                "models": [
                    ModelConfig.__name__,
                    Flux2Klein.__name__,
                    Krea2.__name__,
                    QwenImage21.__name__,
                    QwenImage21Edit.__name__,
                    ZImageTurbo.__name__,
                ],
            }
        ),
        flush=True,
    )


def _bind_ephemeral_socket() -> tuple[socket.socket, int]:
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    sock.bind(("127.0.0.1", 0))
    sock.listen(128)
    port = sock.getsockname()[1]
    return sock, port


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--self-test", action="store_true")
    args = parser.parse_args()
    if args.self_test:
        self_test()
        return

    config_line = sys.stdin.readline()
    config = json.loads(config_line)
    token = config["token"]
    if not isinstance(token, str) or len(token) < 32:
        raise ValueError("桌面会话令牌无效")
    data_dir = Path(config["dataDir"]).expanduser().resolve()
    data_dir.mkdir(parents=True, exist_ok=True)
    os.environ["SOLIS_DATA_DIR"] = str(data_dir)

    # Rust 保持 stdin 管道打开；即使桌面外壳异常退出，也不会残留后端。
    def watch_parent():
        sys.stdin.read()
        os._exit(0)

    threading.Thread(target=watch_parent, daemon=True, name="desktop-parent").start()
    logging.basicConfig(level=logging.INFO, stream=sys.stderr)
    prepare_private_temp_dirs(data_dir)
    log_free_space(data_dir)

    import uvicorn

    from solis_studio import create_app

    app = create_app(desktop_token=token)
    sock, port = _bind_ephemeral_socket()
    uvicorn_config = uvicorn.Config(app, log_level="warning", access_log=False)
    server = uvicorn.Server(uvicorn_config)

    print(json.dumps({"event": "ready", "port": port}), flush=True)
    try:
        server.run(sockets=[sock])
    finally:
        sock.close()


if __name__ == "__main__":
    main()
