import io
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from fastapi.testclient import TestClient

import solis_studio.api as api_module
from solis_studio import create_app
from solis_studio.mflux_service import MODEL_ID


class ApiTest(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.images_dir = Path(self.temp_dir.name) / "images"
        self.images_dir.mkdir()
        self.app = create_app(images_dir=self.images_dir)
        self.client = TestClient(self.app)
        patcher = patch("solis_studio.disk_space.free_bytes", return_value=1024**4)
        patcher.start()
        self.addCleanup(patcher.stop)

    def tearDown(self):
        self.temp_dir.cleanup()

    def test_health_and_unload_endpoints(self):
        response = self.client.get("/api/health")
        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(payload["code"], 0)
        self.assertEqual(payload["data"]["status"], "ok")

        unload = self.client.post("/api/system/unload")
        self.assertEqual(unload.status_code, 200)
        self.assertEqual(unload.json()["data"]["loadedModels"], [])

    def test_reference_upload_order_and_validation(self):
        manager = Mock()
        manager.submit.return_value = {"taskId": "multi", "status": "pending"}
        self.app.state.generation_task_manager = manager
        response = self.client.post(
            "/api/generate",
            data={
                "prompt": "图一参考图二",
                "modelId": "mflux-community/qwen-image-2-1-turbo-mflux-q4",
                "generationMode": "reference",
            },
            files=[
                ("images", ("图一.png", io.BytesIO(b"one"), "image/png")),
                ("images", ("衣服.png", io.BytesIO(b"two"), "image/png")),
            ],
        )
        self.assertEqual(response.status_code, 202)
        paths = manager.submit.call_args.kwargs["input_paths"]
        self.assertEqual([path.read_bytes() for path in paths], [b"one", b"two"])
        self.assertEqual(manager.submit.call_args.args[0]["generation_mode"], "reference")
        for path in paths:
            path.unlink()

        response = self.client.post(
            "/api/generate",
            data={
                "prompt": "图三",
                "modelId": "mflux-community/qwen-image-2-1-turbo-mflux-q4",
                "generationMode": "reference",
            },
            files=[("images", ("one.png", io.BytesIO(b"one"), "image/png"))],
        )
        self.assertEqual(response.status_code, 400)
        self.assertIn("supera las", response.json()["message"])

        response = self.client.post(
            "/api/generate",
            data={
                "prompt": "图一和图二",
                "modelId": "mflux-community/qwen-image-2-1-turbo-mflux-q4",
                "generationMode": "reference",
            },
            files=[
                ("images", ("one.png", io.BytesIO(b"one"), "image/png")),
                ("images", ("two.gif", io.BytesIO(b"bad"), "image/gif")),
            ],
        )
        self.assertEqual(response.status_code, 400)
        self.assertEqual(list((self.images_dir.parent / "uploads").iterdir()), [])
        self.assertEqual(manager.submit.call_count, 1)

    def test_image_to_image_upload_creates_async_task(self):
        captured = {}

        class Manager:
            def submit(self, params, input_path):
                captured["params"] = params
                captured["input_path"] = input_path
                return {
                    "taskId": "task-1",
                    "status": "pending",
                    "position": 1,
                    "ahead": 0,
                    "queueLength": 1,
                    "etaSeconds": 0,
                }

        self.app.state.generation_task_manager = Manager()
        response = self.client.post(
            "/api/generate",
            data={
                "prompt": "把衣服变为紫色",
                "width": "768",
                "height": "1376",
                "steps": "12",
                "seed": "42",
                "imageStrength": "0.35",
            },
            files={"image": ("reference.png", io.BytesIO(b"fake image"), "image/png")},
        )

        payload = response.json()
        self.assertEqual(response.status_code, 202)
        self.assertEqual(payload["code"], 0)
        self.assertEqual(payload["message"], "Tarea añadida a la cola")
        self.assertEqual(payload["data"]["taskId"], "task-1")
        self.assertEqual(captured["params"]["image_strength"], 0.35)
        self.assertTrue(captured["input_path"].is_file())
        captured["input_path"].unlink()

    def test_cancel_task_endpoint(self):
        manager = Mock()
        manager.cancel.return_value = {"taskId": "task-9", "status": "cancelled"}
        self.app.state.generation_task_manager = manager
        response = self.client.delete("/api/generate/tasks/task-9")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["data"]["status"], "cancelled")
        manager.cancel.assert_called_once_with("task-9")

    @patch.object(api_module, "get_cached_models", return_value={"models": [], "error": None})
    def test_model_cache_uses_standard_response(self, _cache):
        payload = self.client.get("/api/models/cache").json()
        self.assertEqual(payload, {"code": 0, "data": [], "message": "ok"})

    @patch.object(api_module, "get_cached_models", return_value={"models": [], "error": None})
    def test_model_catalog_uses_local_cache_only(self, cache):
        payload = self.client.get("/api/models/catalog").json()
        self.assertEqual(payload["code"], 0)
        cache.assert_called_once_with(include_hub_metadata=False)
        self.assertTrue(any(model["repoId"] == MODEL_ID for model in payload["data"]))

    @patch.object(api_module.download_manager, "start", return_value={"repoId": MODEL_ID, "status": "queued"})
    def test_download_uses_standard_response(self, _start):
        response = self.client.post("/api/models/downloads", json={"repoId": MODEL_ID})
        self.assertEqual(response.status_code, 202)
        self.assertEqual(response.json()["code"], 0)

    def test_invalid_image_strength_uses_standard_error(self):
        response = self.client.post(
            "/api/generate",
            data={"prompt": "一只猫", "width": "768", "height": "1376", "imageStrength": "2"},
            files={"image": ("reference.png", io.BytesIO(b"fake image"), "image/png")},
        )
        payload = response.json()
        self.assertEqual(response.status_code, 400)
        self.assertNotEqual(payload["code"], 0)
        self.assertIn("entre 0 y 1", payload["message"])

    def test_unknown_api_uses_standard_error(self):
        response = self.client.get("/api/not-found")
        self.assertEqual(response.status_code, 404)
        self.assertEqual(response.json(), {"code": 2404, "data": None, "message": "El endpoint no existe"})

    def test_invalid_turbo_options_are_rejected_before_enqueue_and_upload_is_cleaned(self):
        manager = Mock()
        self.app.state.generation_task_manager = manager
        response = self.client.post(
            "/api/generate",
            data={
                "modelId": "mflux-community/qwen-image-2-1-turbo-mflux-q4",
                "prompt": "改成水彩画",
                "guidance": "3.5",
            },
            files={"image": ("clipboard.png", io.BytesIO(b"clipboard bytes"), "image/png")},
        )
        self.assertEqual(response.status_code, 400)
        self.assertIn("debe ser 1.0", response.json()["message"])
        manager.submit.assert_not_called()
        self.assertEqual(list((self.images_dir.parent / "uploads").iterdir()), [])

    @patch.object(api_module, "get_cached_models", return_value={"models": [], "error": None})
    def test_catalog_declares_model_specific_advanced_options(self, _cache):
        models = self.client.get("/api/models/catalog").json()["data"]
        qwen = next(model for model in models if model["family"] == "Qwen Image 2.1 Turbo")
        self.assertEqual(qwen["steps"], 8)
        self.assertEqual(qwen["guidance"], 1.0)
        self.assertEqual(qwen["guidanceMode"], "fixed")
        self.assertEqual(next(model for model in models if model["family"] == "Z-Image Turbo")["guidanceMode"], "ignored")

    def test_describe_reference_returns_prompt_and_structure_and_cleans_upload(self):
        service = Mock()
        service.describe.return_value = {
            "model": "local-vlm",
            "duration": 1.2,
            "prompt": "A woman by the window.",
            "structure": [{"label": "Composición y encuadre", "value": "居中"}],
        }
        self.app.state.vlm_service = service
        response = self.client.post(
            "/api/describe",
            data={"focus": " 人物 "},
            files={"image": ("参考图.png", io.BytesIO(b"png bytes"), "image/png")},
        )
        payload = response.json()
        self.assertEqual(response.status_code, 200)
        self.assertEqual(payload["data"]["prompt"], "A woman by the window.")
        self.assertEqual(payload["data"]["structure"][0]["label"], "Composición y encuadre")
        image_path = service.describe.call_args.args[0]
        self.assertEqual(service.describe.call_args.args[1], "人物")
        self.assertFalse(image_path.exists())
        uploads = self.images_dir.parent / "uploads"
        self.assertEqual(list(uploads.iterdir()) if uploads.exists() else [], [])

    def test_describe_rejects_missing_or_unsupported_image(self):
        response = self.client.post("/api/describe", data={"focus": "人物"})
        self.assertEqual(response.status_code, 400)
        self.assertIn("Elige primero una imagen de referencia", response.json()["message"])
        response = self.client.post(
            "/api/describe",
            files={"image": ("anim.gif", io.BytesIO(b"gif"), "image/gif")},
        )
        self.assertEqual(response.status_code, 400)
        self.assertIn("PNG", response.json()["message"])

    def test_describe_model_endpoint_reports_cache_state(self):
        service = Mock()
        service.model_id = "lmstudio-community/Qwen3-VL-8B-Instruct-MLX-4bit"
        service.is_model_cached.return_value = True
        self.app.state.vlm_service = service
        response = self.client.get("/api/describe/model")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["data"], {"modelId": service.model_id, "cached": True})

    def test_sse_events_endpoint_sends_initial_snapshot(self):
        with self.client.stream("GET", "/api/events") as response:
            self.assertEqual(response.status_code, 200)
            self.assertIn("text/event-stream", response.headers["content-type"])
            lines = []
            for line in response.iter_lines():
                lines.append(line)
                if line.startswith("data: "):
                    break
            self.assertIn("event: snapshot", lines)
            self.assertTrue(any('"tasks"' in line and '"downloads"' in line for line in lines))


if __name__ == "__main__":
    unittest.main()
