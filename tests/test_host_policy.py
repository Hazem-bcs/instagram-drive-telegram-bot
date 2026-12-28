import unittest
from unittest.mock import patch
from pathlib import Path
import sys
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
from video_archive.host_policy import defer_reason

class HostPolicyTests(unittest.TestCase):
    @patch("video_archive.host_policy.available_mib", return_value=1200)
    def test_defers_when_memory_is_low(self, _):
        self.assertEqual(defer_reason(), "insufficient_host_memory")

    @patch("video_archive.host_policy.available_mib", return_value=2100)
    @patch("video_archive.host_policy.os.cpu_count", return_value=2)
    @patch("video_archive.host_policy.os.getloadavg", return_value=(1.8,1,1))
    def test_defers_when_cpu_is_busy(self, *_):
        self.assertEqual(defer_reason(), "high_host_load")

    @patch("video_archive.host_policy.available_mib", return_value=2100)
    @patch("video_archive.host_policy.os.cpu_count", return_value=2)
    @patch("video_archive.host_policy.os.getloadavg", return_value=(0.3,1,1))
    def test_admits_when_headroom_exists(self, *_):
        self.assertIsNone(defer_reason())

    @patch("video_archive.host_policy.available_mib", side_effect=OSError)
    def test_metrics_failure_defers(self, _):
        self.assertEqual(defer_reason(), "host_metrics_unavailable")
