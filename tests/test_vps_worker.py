import json
import os
import sys
import tempfile
import unittest
from contextlib import contextmanager
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
from video_archive.config import Config
from video_archive.processor import Processor
from video_archive.queue import QueueClient, Lease
from video_archive.service import run_once
from video_archive.youtube import DownloadLimit

ID = "abcdefghijk"
URL = "https://www.youtube.com/watch?v=" + ID

class ConfigTests(unittest.TestCase):
    def test_private_config_and_bounds(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "pairing.json"
            path.write_text(json.dumps({"queue_access_key":"fake","drive_folder_id":"test_folder_id","google_oauth":{"refresh_token":"fake"}}))
            with patch.dict(os.environ, {}, clear=True):
                cfg = Config.load(path, Path(tmp))
                self.assertEqual(cfg.max_height, 360)
                self.assertEqual(cfg.max_bytes, 250*1024*1024)
            with patch.dict(os.environ, {"VIDEO_MAX_HEIGHT":"1080"}, clear=True):
                with self.assertRaises(ValueError): Config.load(path, Path(tmp))

class ProcessorTests(unittest.TestCase):
    def test_dedup_without_download(self):
        storage, downloader = Mock(), Mock()
        storage.find.return_value = "drive-id"
        self.assertEqual(Processor(downloader,storage).process(URL,ID),"drive-id")
        downloader.download.assert_not_called()

    def test_validate_job_identity(self):
        storage, downloader = Mock(), Mock()
        with self.assertRaises(ValueError):
            Processor(downloader,storage).process(URL,"bad")
        storage.find.assert_not_called()

    def test_upload_and_cleanup_context(self):
        events=[]
        class Downloader:
            @contextmanager
            def download(self,url):
                events.append("enter")
                yield Path("test.mp4")
                events.append("exit")
        storage=Mock()
        storage.find.return_value=None
        storage.upload.return_value="drive-id"
        result=Processor(Downloader(),storage).process(URL,ID)
        self.assertEqual(result,"drive-id")
        storage.upload.assert_called_once_with(Path("test.mp4"),f"YouTube_{ID}.mp4")
        self.assertEqual(events,["enter","exit"])

class ServiceTests(unittest.TestCase):
    def setUp(self):
        self.queue=Mock()
        self.processor=Mock()
        self.factory=Mock(return_value=self.processor)
        self.lease=Lease(ID,URL,"lease")
        self.queue.claim.return_value=self.lease
        self.queue.pending.return_value=[ID,"second"]

    def test_idle_does_not_authenticate_drive(self):
        self.queue.pending.return_value=[]
        self.assertEqual(run_once(self.queue,self.factory),0)
        self.factory.assert_not_called()

    def test_only_one_job_each_run(self):
        self.processor.process.return_value="drive-id"
        self.queue.complete.return_value={"notified":True}
        self.assertEqual(run_once(self.queue,self.factory),0)
        self.queue.claim.assert_called_once_with(ID)
        self.queue.complete.assert_called_once_with(self.lease,"drive-id")

    def test_failure_is_categorized_without_leak(self):
        self.processor.process.side_effect=DownloadLimit("secret-url")
        self.queue.fail.return_value={"state":"failed"}
        self.assertEqual(run_once(self.queue,self.factory),1)
        self.queue.fail.assert_called_once_with(self.lease,"download_limit")
        self.queue.complete.assert_not_called()

    def test_drive_auth_failure_does_not_claim(self):
        self.factory.side_effect=RuntimeError("auth")
        with self.assertRaises(RuntimeError): run_once(self.queue,self.factory)
        self.queue.claim.assert_not_called()

    def test_completion_error_leaves_lease(self):
        self.processor.process.return_value="drive-id"
        self.queue.complete.side_effect=RuntimeError("network")
        with self.assertRaises(RuntimeError): run_once(self.queue,self.factory)
        self.queue.fail.assert_not_called()

class QueueTests(unittest.TestCase):
    def test_conflicts_are_not_claims(self):
        session=Mock()
        session.request.return_value.status_code=409
        self.assertIsNone(QueueClient("https://example.test/queue","key",session).claim(ID))
        self.assertFalse(session.request.call_args.kwargs["allow_redirects"])

if __name__ == "__main__":
    unittest.main()
