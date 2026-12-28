"""Validated configuration. Pairing material is read from a private file."""
from dataclasses import dataclass
from pathlib import Path
import json
import os
import re
from urllib.parse import urlsplit

DEFAULT_QUEUE_URL = "https://instagram-drive-telegram-bot.zad-market.workers.dev/queue"
MAX_BYTES = 250 * 1024 * 1024

@dataclass(frozen=True)
class Config:
    queue_url: str
    queue_access_key: str
    drive_folder_id: str
    google_oauth: dict
    work_dir: Path
    max_bytes: int = MAX_BYTES
    max_height: int = 360
    rate_limit: int = 1024 * 1024
    public_files: bool = True

    @classmethod
    def load(cls, path: Path, work_dir: Path) -> "Config":
        raw = json.loads(path.read_text())
        url = raw.get("queue_url", DEFAULT_QUEUE_URL).rstrip("/")
        parsed = urlsplit(url)
        if (parsed.scheme != "https" or not parsed.hostname or parsed.username or
                parsed.password or parsed.query or parsed.fragment or parsed.path != "/queue"):
            raise ValueError("Invalid queue endpoint")
        key = raw["queue_access_key"]
        folder = raw["drive_folder_id"]
        oauth = raw["google_oauth"]
        if not isinstance(key, str) or not key or not re.fullmatch(r"[A-Za-z0-9_-]{10,150}", folder):
            raise ValueError("Invalid pairing")
        if not isinstance(oauth, dict) or not oauth.get("refresh_token"):
            raise ValueError("Invalid Drive credentials")
        def number(name, default, lower, upper):
            value = int(os.environ.get(name, default))
            if not lower <= value <= upper:
                raise ValueError("Invalid limit")
            return value
        public = os.environ.get("VIDEO_PUBLIC_FILES", "true").lower()
        if public not in ("true", "false"):
            raise ValueError("Invalid sharing setting")
        return cls(url, key, folder, oauth, work_dir,
                   number("VIDEO_MAX_BYTES", MAX_BYTES, 1024 * 1024, MAX_BYTES),
                   number("VIDEO_MAX_HEIGHT", 360, 144, 720),
                   number("VIDEO_RATE_LIMIT", 1024 * 1024, 64 * 1024, 4 * 1024 * 1024),
                   public == "true")
