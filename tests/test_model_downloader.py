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
                self.assertRaisesRegex(Exception, "磁盘空间不足"):
            self.manager.start(MODEL_ID)

    def test_cancel_marks_task_cancelled_and_allows_resuming(self):
        self.manager.start(MODEL_ID)
        cancelled = self.manager.cancel(MODEL_ID)
        self.assertEqual(cancelled["status"], "cancelled")
        # 重复取消是幂等的，而不是返回错误。
        self.assertEqual(self.manager.cancel(MODEL_ID)["status"], "cancelled")
        resumed = self.manager.start(MODEL_ID)
        self.assertEqual(resumed["status"], "queued")
        self.assertEqual(self.executor.submit.call_count, 2)

    def test_stale_worker_cannot_overwrite_a_newer_task(self):
        self.manager.start(MODEL_ID)
        task_key = self.manager._task_key("huggingface", MODEL_ID)
        old_run = self.manager._run_ids[task_key]
        self.manager.cancel(MODEL_ID)
        resumed = self.manager.start(MODEL_ID)
        self.manager._set(task_key, run_id=old_run, status="failed", error="old worker")
        self.assertEqual(self.manager.list_tasks()[0], resumed)

    def test_cancel_unknown_task_is_rejected(self):
        with self.assertRaisesRegex(ValueError, "没有可取消的下载任务"):
            self.manager.cancel(MODEL_ID)

    def test_rejects_unrelated_or_unknown_model(self):
        with self.assertRaisesRegex(ValueError, "仅支持"):
            self.manager.start("mlx-community/Qwen3.8-27B-4bit")
