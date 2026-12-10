"""Solis Studio 独立 Web 后端入口（Uvicorn + FastAPI）。"""

import uvicorn

from solis_studio import app, create_app

__all__ = ["app", "create_app"]

if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=8090, log_level="info")
