# Solis Studio

English | [简体中文](README.zh-CN.md)

**Solis Studio** is an Apple Silicon–native AI image creation studio powered by MLX (`mflux` + `mlx-vlm`), designed for fast local text-to-image, image-to-image, multi-reference editing, local vision prompt extraction, and AI prompt enhancement — all inside a **5.8 MB** macOS desktop app.

---

## Highlights

- **Ultra-Lightweight Native macOS App (~5.8 MB DMG)**: Built with Tauri v2 + a `uv`-managed Apple Silicon MLX runtime (down from 303 MB PyInstaller bundles) with in-app engine inspection and hot-upgrades.
- **Photography-First Studio UI**: Warm-cream light & warm-charcoal dark themes anchored by Solis Red (`#e60023`), collapsible inspector, zoomable canvas (`⌘ + Scroll`), Before/After comparison slider, visual aspect-ratio icons, bottom filmstrip, and `⌘K` Command Palette.
- **Top Distilled MLX Models**: Qwen Image 2.1 Turbo (including 1–10 multi-reference image editing), Krea 2 Turbo, Z-Image Turbo, FLUX.2 Klein 4B/9B, plus custom HuggingFace models and local `.safetensors` LoRA management.
- **Tiered Local VLM Assistants**: Built-in curated assistant lineup (`LiquidAI LFM3-VL 2B 4-bit/8-bit`, `Qwen3-VL 4B/8B`) with automatic hardware RAM recommendations, powering both inline **AI Prompt Enhance** and **Image-to-Prompt** extraction.
- **Unified Memory Orchestrator & Real-Time Streaming**: FastAPI + SSE real-time step progress, task cancellation, SQLite (WAL + FTS5) unlimited gallery search, WebP thumbnails, lossless PNG metadata embedding (drag any output PNG back onto the canvas to restore parameters), live download speed/ETA, and built-in HTTP/SOCKS5 proxy configuration.

---

## Screenshots

### Studio Workbench
![Solis Studio Workbench](docs/images/studio.png)

### Models & Curated VLM Assistants
![Solis Studio Models Library](docs/images/models.png)

### Gallery
![Solis Studio Gallery](docs/images/gallery.png)

### Vision-to-Prompt (Describe)
![Solis Studio Describe](docs/images/describe.png)

---

## System Requirements

- **Hardware**: Apple Silicon Mac (M1 / M2 / M3 / M4 series)
- **OS**: macOS 14.0 (Sonoma) or later
- **Memory**:
  - **16 GB Unified Memory**: Recommended with `FLUX.2 Klein 4B` / `Z-Image Turbo` + `LFM3-VL 2B · 4-bit`
  - **24–32 GB Unified Memory**: Recommended with `Qwen Image 2.1 Turbo` / `FLUX.2 Klein 9B` + `LFM3-VL 2B · 8-bit` or `Qwen3-VL 4B · 4-bit`
  - **48 GB+ Unified Memory**: Smooth co-residency for `Krea 2 Turbo` + `Qwen3-VL 8B · 4-bit`
- **Disk Space**: ~15–40 GB free depending on downloaded model weights (installers do not bundle model weights).

---

## Quick Start

### macOS Desktop App (Recommended)

1. Download `Solis-Studio_<version>_macos-arm64.dmg` from [GitHub Releases](https://github.com/wyf0931/mflux-webui/releases).
2. Drag **Solis Studio.app** into **Applications** and launch it.
3. On first launch, Solis Studio automatically provisions its isolated Python 3.11 + MLX runtime via `uv` inside `~/Library/Application Support/ai.ohmyagent.solis/runtime/`. Subsequent launches open instantly.

### Local Development

```bash
# Install Python & Node dependencies
uv sync --group dev
npm install
npm --prefix frontend install

# Run desktop app in dev mode (Vite HMR + Tauri v2)
npm run desktop:dev

# Or run standalone web backend + built SPA
npm run build
uv run python app.py
```

---

## Core Stack & Licenses

| Component | Purpose | License |
| --- | --- | --- |
| [Tauri v2](https://v2.tauri.app/) | Native macOS desktop shell & updater | MIT / Apache-2.0 |
| [React 19](https://react.dev/) + [Vite](https://vite.dev/) + [Radix UI](https://www.radix-ui.com/) | Canvas-first Studio SPA | MIT |
| [FastAPI](https://fastapi.tiangolo.com/) + [Uvicorn](https://www.uvicorn.org/) | Async API & SSE real-time event stream | MIT |
| [mflux](https://github.com/mflux-community/mflux) | Apple Silicon MLX diffusion inference | MIT |
| [mlx-vlm](https://github.com/Blaizzy/mlx-vlm) | Local vision-language inference | MIT |
| [uv](https://github.com/astral-sh/uv) | Managed Python + MLX runtime provisioning | MIT / Apache-2.0 |

---

## Documentation & Verification

- Detailed Chinese docs index: [docs/README.md](docs/README.md)
- Desktop release notes: [docs/desktop-release-notes.md](docs/desktop-release-notes.md)
- Verification commands:
  - `uv lock --check`
  - `uv run python -m unittest discover -s tests`
  - `npm --prefix frontend run build`
  - `npm run desktop:build`
