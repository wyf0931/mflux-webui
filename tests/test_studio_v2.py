"""Phase 2 & Phase 3 后端核心能力回归：SQLite FTS5、PNG 元数据/缩略图、统一内存调度、Batch/LoRA/AI 扩写。"""

import io
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from fastapi.testclient import TestClient
from PIL import Image

import solis_studio.db as db_module
from solis_studio import create_app
from solis_studio.media import embed_png_metadata, ensure_thumbnail, read_png_metadata
from solis_studio.memory_orchestrator import UnifiedMemoryOrchestrator, memory_fit_for_model


class StudioV2Test(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.root = Path(self.temp_dir.name)
        self.images_dir = self.root / "images"
        self.images_dir.mkdir()
        self.orig_db_file = db_module.DB_FILE
        db_module.DB_FILE = self.root / "solis.db"
        db_module._ensure_db_file()
        self.app = create_app(images_dir=self.images_dir)
        self.client = TestClient(self.app)
        patcher = patch("solis_studio.disk_space.free_bytes", return_value=1024**4)
        patcher.start()
        self.addCleanup(patcher.stop)

    def tearDown(self):
        db_module.DB_FILE = self.orig_db_file
        db_module._ensure_db_file()
        self.temp_dir.cleanup()

    def test_sqlite_unlimited_history_fts_search_and_favorites(self):
        for i in range(105):
            img_path = self.images_dir / f"2026-12-10-00-00-{i:03d}.png"
            img_path.write_bytes(b"png")
            db_module.add_history_entry({
                "timestamp": f"2026-12-10-00-00-{i:03d}",
                "model": "mflux-community/krea-2-turbo-mflux-q4",
                "width": 1024,
                "height": 1024,
                "prompt": f"cyberpunk neon rain street #{i}" if i == 42 else f"calm mountain landscape #{i}",
                "image_path": str(img_path),
                "duration": 2.5,
            })
        all_rows = self.client.get("/api/history").json()["data"]
        self.assertEqual(len(all_rows), 105)

        searched = self.client.get("/api/history?q=cyberpunk").json()["data"]
        self.assertEqual(len(searched), 1)
        self.assertEqual(searched[0]["timestamp"], "2026-12-10-00-00-042")

        patched = self.client.patch(
            "/api/history/2026-12-10-00-00-042",
            json={"favorite": True, "tags": ["neon", "精选"]},
        )
        self.assertEqual(patched.status_code, 200)
        self.assertTrue(patched.json()["data"]["favorite"])
        self.assertEqual(patched.json()["data"]["tags"], ["neon", "精选"])

        favs = self.client.get("/api/history?favorite=true").json()["data"]
        self.assertEqual(len(favs), 1)

    def test_png_metadata_roundtrip_and_webp_thumbnail(self):
        img_path = self.images_dir / "2026-12-10-12-00-00.png"
        Image.new("RGB", (640, 960), color=(30, 60, 120)).save(img_path, format="PNG")
        embed_png_metadata(img_path, {"prompt": "cinematic portrait", "seed": 777, "steps": 8, "model": "krea2"})

        meta = read_png_metadata(img_path)
        self.assertIsNotNone(meta)
        self.assertTrue(meta["embedded"])
        self.assertEqual(meta["prompt"], "cinematic portrait")
        self.assertEqual(meta["seed"], 777)

        resp = self.client.post(
            "/api/media/inspect",
            files={"image": ("sample.png", io.BytesIO(img_path.read_bytes()), "image/png")},
        )
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.json()["data"]["seed"], 777)

        thumb = ensure_thumbnail(img_path, self.root / "thumbnails")
        self.assertIsNotNone(thumb)
        self.assertTrue(thumb.is_file())
        thumb_resp = self.client.get(f"/static/thumbnails/{thumb.name}")
        self.assertEqual(thumb_resp.status_code, 200)
        self.assertEqual(thumb_resp.headers["content-type"], "image/webp")

    def test_unified_memory_orchestrator_eviction_and_fit(self):
        orch_16 = UnifiedMemoryOrchestrator(total_memory_gb=16.0)
        evicted = []
        orch_16.register_slot("diffusion", lambda: evicted.append("diffusion"))
        orch_16.register_slot("vlm", lambda: evicted.append("vlm"))
        orch_16.set_loaded("diffusion", ["krea2"])
        orch_16.prepare_for("vlm")
        self.assertEqual(evicted, ["diffusion"])

        orch_64 = UnifiedMemoryOrchestrator(total_memory_gb=64.0)
        evicted_64 = []
        orch_64.register_slot("diffusion", lambda: evicted_64.append("diffusion"))
        orch_64.set_loaded("diffusion", ["krea2"])
        orch_64.prepare_for("vlm")
        self.assertEqual(evicted_64, [])

        self.assertEqual(memory_fit_for_model(4.3, 16.0), "optimal")
        self.assertEqual(memory_fit_for_model(14.7, 16.0), "tight")
        self.assertEqual(memory_fit_for_model(14.7, 64.0), "optimal")

    def test_batch_generation_lora_custom_model_and_prompt_enhance(self):
        manager = Mock()
        manager.submit.side_effect = [
            {"taskId": f"t-{i}", "status": "pending", "position": i + 1} for i in range(4)
        ]
        self.app.state.generation_task_manager = manager
        resp = self.client.post("/api/generate", json={"prompt": "forest cabin", "batchSize": 4, "seed": 100})
        self.assertEqual(resp.status_code, 202)
        data = resp.json()["data"]
        self.assertEqual(len(data["batchTasks"]), 4)
        self.assertTrue(data["batchId"])
        self.assertEqual(manager.submit.call_count, 4)
        seeds = [call.args[0]["seed"] for call in manager.submit.call_args_list]
        self.assertEqual(seeds, [100, 101, 102, 103])

        # Custom model CRUD
        cm = self.client.post("/api/models/custom", json={
            "repoId": "user/my-flux-4bit", "name": "My Custom Flux", "backend": "flux2-4b", "sizeGB": 4.5,
        })
        self.assertEqual(cm.status_code, 201)
        self.assertEqual(self.client.delete("/api/models/custom/user/my-flux-4bit").status_code, 200)

        # LoRA CRUD
        lora_file = self.root / "cinematic.safetensors"
        lora_file.write_bytes(b"safetensors")
        lr = self.client.post("/api/loras", json={"path": str(lora_file), "defaultScale": 0.75})
        self.assertEqual(lr.status_code, 201)
        lora_id = lr.json()["data"]["id"]
        self.assertEqual(len(self.client.get("/api/loras").json()["data"]), 1)
        self.assertEqual(self.client.delete(f"/api/loras/{lora_id}").status_code, 200)

        # Prompt Enhance
        vlm = Mock()
        vlm.enhance_prompt.return_value = {"prompt": "A moody sunlit forest cabin, 35mm film", "model": "qwen3-vl", "duration": 0.8}
        self.app.state.vlm_service = vlm
        enh = self.client.post("/api/prompt/enhance", json={"prompt": "森林木屋", "style": "电影感"})
        self.assertEqual(enh.status_code, 200)
        self.assertIn("forest cabin", enh.json()["data"]["prompt"])

    def test_assistant_catalog_ram_recommendation_and_engine_info(self):
        from solis_studio.model_registry import recommended_assistant_repo_id

        self.assertEqual(recommended_assistant_repo_id(16.0), "LiquidAI/LFM3-VL-2B-MLX-4bit")
        self.assertEqual(recommended_assistant_repo_id(24.0), "LiquidAI/LFM3-VL-2B-MLX-8bit")
        self.assertEqual(recommended_assistant_repo_id(32.0), "mlx-community/Qwen3-VL-4B-Instruct-4bit")
        self.assertEqual(recommended_assistant_repo_id(48.0), "lmstudio-community/Qwen3-VL-8B-Instruct-MLX-4bit")

        resp = self.client.get("/api/models/assistants")
        self.assertEqual(resp.status_code, 200)
        models = resp.json()["data"]["models"]
        self.assertGreaterEqual(len(models), 5)
        self.assertTrue(any(m["repoId"] == "LiquidAI/LFM3-VL-2B-MLX-8bit" for m in models))

        switch = self.client.post("/api/models/assistants/active", json={"repoId": "LiquidAI/LFM3-VL-2B-MLX-4bit"})
        self.assertEqual(switch.status_code, 200)
        self.assertEqual(switch.json()["data"]["activeModelId"], "LiquidAI/LFM3-VL-2B-MLX-4bit")

        engine = self.client.get("/api/system/engine")
        self.assertEqual(engine.status_code, 200)
        pkg_names = {p["name"] for p in engine.json()["data"]["packages"]}
        self.assertIn("mflux", pkg_names)
        self.assertIn("mlx", pkg_names)


if __name__ == "__main__":
    unittest.main()
