"""Idempotent transfer use case; independent of Telegram and Cloudflare."""
from .youtube import identity

class Processor:
    def __init__(self, downloader, storage):
        self.downloader = downloader
        self.storage = storage

    def process(self, url, expected_video_id=None):
        normalized, video_id = identity(url)
        if expected_video_id is not None and expected_video_id != video_id:
            raise ValueError("Video identity mismatch")
        filename = f"YouTube_{video_id}.mp4"
        existing = self.storage.find(filename)
        if existing:
            return existing
        with self.downloader.download(normalized) as video:
            return self.storage.upload(video, filename)
