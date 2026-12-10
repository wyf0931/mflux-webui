# Solis Studio

[English](README.md) | 简体中文

**Solis Studio** 是一款面向 Apple Silicon 原生打造的本地 AI 图像创作工作台，基于 MLX（`mflux` + `mlx-vlm`）提供高速文生图、图生图、多参考图编辑、本地图生文与 AI 提示词扩写——全部装进一个仅 **5.8 MB** 的原生 macOS 桌面应用。

---

## 核心亮点

- **极致轻量原生桌面端（约 5.8 MB DMG）**：基于 Tauri v2 + `uv` 托管 Apple Silicon MLX 运行时（较旧版 303 MB 体积缩小 60 倍），支持应用内查看引擎版本与一键热更新。
- **摄影优先的 Studio 设计语言**：以暖奶油浅色与暖炭黑深色暗房为基底、Solis Red（`#e60023`）为主行动色；配备可折叠参数面板、可缩放画布（`⌘ + 滚轮`）、Before/After 滑动对比、可视化画幅比例图标、底部胶片条与 `⌘K` 命令面板。
- **主流高速蒸馏模型全覆盖**：支持 Qwen Image 2.1 Turbo（含 1–10 张多参考图编辑）、Krea 2 Turbo、Z-Image Turbo、FLUX.2 Klein 4B/9B，并支持添加自定义 HuggingFace 模型与本地 `.safetensors` LoRA 权重调节。
- **多档位本地视觉与提示词助手（VLM）**：内置精选 `LiquidAI LFM3-VL 2B (4-bit/8-bit)`、`Qwen3-VL 4B/8B` 量化组合，根据本机统一内存自动推荐最佳搭配，同时驱动工作台 **AI 扩写** 与 **图生文** 反推。
- **统一内存调度与实时流式体验**：FastAPI + SSE 实时步进进度、随时取消任务、SQLite (WAL + FTS5) 无限作品库全文检索、WebP 轻量缩略图、PNG 无损元数据内嵌（拖入历史作品即可还原参数）、实时下载网速/ETA 与内置 HTTP/SOCKS5 代理配置。

---

## 界面预览

### 创作工作台
![Solis Studio 创作工作台](docs/images/studio.png)

### 模型库与视觉助手
![Solis Studio 模型库](docs/images/models.png)

### 作品画廊
![Solis Studio 作品画廊](docs/images/gallery.png)

### 视觉反推提示词（图生文）
![Solis Studio 图生文](docs/images/describe.png)

---

## 环境与推荐配置

- **硬件**：Apple Silicon Mac（M1 / M2 / M3 / M4 系列）
- **系统**：macOS 14.0 (Sonoma) 及以上
- **内存建议**：
  - **16 GB 统一内存**：推荐 `FLUX.2 Klein 4B` / `Z-Image Turbo` + `LFM3-VL 2B · 4-bit`
  - **24–32 GB 统一内存**：推荐 `Qwen Image 2.1 Turbo` / `FLUX.2 Klein 9B` + `LFM3-VL 2B · 8-bit` 或 `Qwen3-VL 4B · 4-bit`
  - **48 GB 及以上统一内存**：流畅支持 `Krea 2 Turbo` + `Qwen3-VL 8B · 4-bit` 同驻内存
- **磁盘空间**：按实际下载的模型权重预留 15–40 GB（安装包本身不含模型权重）。

---

## 快速开始

### macOS 桌面版（推荐）

1. 前往 [GitHub Releases](https://github.com/wyf0931/mflux-webui/releases) 下载 `Solis-Studio_<版本>_macos-arm64.dmg`。
2. 打开镜像将 **Solis Studio.app** 拖入 **应用程序（Applications）** 并启动。
3. 首次启动会自动通过 `uv` 在 `~/Library/Application Support/ai.ohmyagent.solis/runtime/` 装配独立的 Python 3.11 + MLX 运行时，之后每次冷启动均为秒开。

### 本地源码开发

```bash
# 安装 Python 与前端依赖
uv sync --group dev
npm install
npm --prefix frontend install

# 启动桌面开发模式（Vite 热更新 + Tauri v2）
npm run desktop:dev

# 或单独构建前端并以本地 Web 服务运行
npm run build
uv run python app.py
```

---

## 核心技术栈与许可证

| 组件 | 用途 | 许可证 |
| --- | --- | --- |
| [Tauri v2](https://v2.tauri.app/) | 原生 macOS 桌面外壳与自动更新框架 | MIT / Apache-2.0 |
| [React 19](https://react.dev/) + [Vite](https://vite.dev/) + [Radix UI](https://www.radix-ui.com/) | 画布优先 Studio SPA 界面 | MIT |
| [FastAPI](https://fastapi.tiangolo.com/) + [Uvicorn](https://www.uvicorn.org/) | 异步接口与 SSE 实时事件流 | MIT |
| [mflux](https://github.com/mflux-community/mflux) | Apple Silicon MLX 图像生成引擎 | MIT |
| [mlx-vlm](https://github.com/Blaizzy/mlx-vlm) | 本地视觉语言与提示词扩写推理 | MIT |
| [uv](https://github.com/astral-sh/uv) | 托管 Python + MLX 运行时装配与热更新 | MIT / Apache-2.0 |

---

## 文档导航与开发检查

- 详细中文文档目录：[docs/README.md](docs/README.md)
- 桌面版发布说明：[docs/desktop-release-notes.md](docs/desktop-release-notes.md)
- 本地回归检查命令：
  - `uv lock --check`
  - `uv run python -m unittest discover -s tests`
  - `npm --prefix frontend run build`
  - `npm run desktop:build`
