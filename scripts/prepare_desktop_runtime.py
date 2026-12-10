"""准备轻量级桌面应用资源：构建 React Studio SPA 并仅打包纯 Python 源码与 uv.lock（零 PyInstaller）。"""

import shutil
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def copy_runtime_sources(target: Path) -> None:
    if target.exists():
        shutil.rmtree(target)
    target.mkdir(parents=True, exist_ok=True)

    # 仅拷贝纯 Python 源码、模型目录配置与锁定文件（总计 < 500 KB）
    shutil.copytree(
        ROOT / "solis_studio",
        target / "solis_studio",
        ignore=shutil.ignore_patterns("__pycache__", "*.pyc", "static", "templates"),
    )
    (target / "config").mkdir(exist_ok=True)
    shutil.copy2(ROOT / "config" / "models.json", target / "config" / "models.json")
    (target / "desktop").mkdir(exist_ok=True)
    shutil.copy2(ROOT / "desktop" / "backend.py", target / "desktop" / "backend.py")
    for filename in ("pyproject.toml", "uv.lock", "LICENSE"):
        src = ROOT / filename
        if src.is_file():
            shutil.copy2(src, target / filename)


def main() -> None:
    subprocess.run(["npm", "--prefix", "frontend", "run", "build"], check=True, cwd=ROOT)
    runtime_src = ROOT / "build" / "desktop" / "runtime-src"
    copy_runtime_sources(runtime_src)
    total_kb = sum(p.stat().st_size for p in runtime_src.rglob("*") if p.is_file()) / 1024
    print(f"轻量运行时源码已准备完成：{runtime_src}（{total_kb:.1f} KB）")


if __name__ == "__main__":
    main()
