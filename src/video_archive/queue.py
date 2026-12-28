"""Cloudflare queue adapter. Credentials and upstream response bodies stay private."""
from dataclasses import dataclass
import requests

@dataclass(frozen=True)
class Lease:
    video_id: str
    url: str
    token: str

    def payload(self):
        return {"video_id": self.video_id, "lease": self.token}

class QueueClient:
    def __init__(self, url, key, session=None):
        self.url = url
        self.key = key
        self.session = session or requests.Session()

    def _call(self, endpoint, payload=None, *, conflict=False):
        response = self.session.request(
            "GET" if payload is None else "POST", f"{self.url}/{endpoint}",
            headers={"Authorization": f"Bearer {self.key}"},
            json=payload, timeout=(10, 25), allow_redirects=False,
        )
        if conflict and response.status_code == 409:
            return None
        if response.status_code != 200:
            raise RuntimeError("Queue request failed")
        result = response.json()
        if not isinstance(result, dict):
            raise ValueError("Invalid queue response")
        return result

    def pending(self):
        jobs = self._call("jobs")["jobs"]
        if not isinstance(jobs, list):
            raise ValueError("Invalid queue jobs")
        return [job["video_id"] for job in jobs]

    def claim(self, video_id):
        job = self._call("claim", {"video_id": video_id}, conflict=True)
        if job is None:
            return None
        if job["video_id"] != video_id:
            raise ValueError("Unexpected queue job")
        return Lease(video_id, job["url"], job["lease"])

    def complete(self, lease, drive_id):
        return self._call("complete", {**lease.payload(), "drive_id": drive_id})

    def fail(self, lease, category):
        return self._call("fail", {**lease.payload(), "category": category})
