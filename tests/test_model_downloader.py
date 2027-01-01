import unittest
from unittest.mock import Mock, patch

from solis_studio.mflux_service import MODEL_ID
from solis_studio.model_downloader import ModelDownloadManager


class ModelDownloadManagerTest(unittest.TestCase):
    def setUp(self):
        self.manager = ModelDownloadManager()
        self.executor = Mock()
        self.manager._executor = self.executor
        # 下载前的空间检查依赖机器实际磁盘，测试统一模拟为充足空间。
        patcher = patch("solis_studio.disk_space.free_bytes", return_value=1024**4)
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_starts_curated_model_download(self):
        task = self.manager.start(MODEL_ID)
        self.assertEqual(task["status"], "queued")
        self.executor.submit.assert_called_once()

    def test_separates_modelscope_tasks_from_huggingface_tasks(self):
        task = self.manager.start("krea/Krea-2-Turbo", source="modelscope")
        self.assertEqual(task["source"], "modelscope")
        self.assertEqual(task["taskId"], "modelscope:krea/Krea-2-Turbo")

    def test_rejects_download_when_disk_is_full(self):
        with patch("solis_studio.disk_space.free_bytes", return_value=1024**3), \
                self.assertRaisesRegex(Exception, "Espacio en disco insuficiente"):
            self.manager.start(MODEL_ID)

    def test_rejects_unrelated_or_unknown_model(self):
        with self.assertRaisesRegex(ValueError, "Solo se admiten"):
            self.manager.start("mlx-community/Qwen3.8-27B-4bit")
