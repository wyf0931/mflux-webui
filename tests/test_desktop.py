"""桌面后端的会话令牌隔离与独立数据目录回归。"""

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from fastapi.testclient import TestClient

from solis_studio import create_app

ROOT = Path(__file__).resolve().parent.parent


class DesktopSessionTest(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.token = "a" * 64
        self.app = create_app(desktop_token=self.token, images_dir=Path(self.temporary.name) / "images")
        self.client = TestClient(self.app)

    def test_requires_bearer_or_query_token_in_desktop_mode(self):
        self.assertEqual(self.client.get("/api/health").status_code, 403)
        self.assertEqual(self.client.get("/api/health", headers={"Authorization": "Bearer wrong"}).status_code, 403)

        ok_header = self.client.get("/api/health", headers={"Authorization": f"Bearer {self.token}"})
        self.assertEqual(ok_header.status_code, 200)
        self.assertEqual(ok_header.headers.get("X-Frame-Options"), "DENY")

        ok_query = self.client.get(f"/api/health?token={self.token}")
        self.assertEqual(ok_query.status_code, 200)

    def test_separate_data_directory_preserves_packaged_resources(self):
        with tempfile.TemporaryDirectory() as data_dir:
            result = subprocess.run(
                [
                    sys.executable,
                    "-c",
                    (
                        "import json; from solis_studio import app; "
                        "from solis_studio.db import DB_FILE; "
                        "from solis_studio.model_registry import MODEL_CONFIG_PATH; "
                        "print(json.dumps([str(DB_FILE), app.state.images_dir, str(MODEL_CONFIG_PATH)]))"
                    ),
                ],
                cwd=ROOT,
                env={**os.environ, "SOLIS_DATA_DIR": data_dir},
                capture_output=True,
                text=True,
                check=True,
            )
            database, images, models = json.loads(result.stdout)
            self.assertEqual(Path(database), Path(data_dir).resolve() / "solis.db")
            self.assertEqual(Path(images), Path(data_dir).resolve() / "images")
            self.assertEqual(Path(models), ROOT / "config/models.json")


if __name__ == "__main__":
    unittest.main()
