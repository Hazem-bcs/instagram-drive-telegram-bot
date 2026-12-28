"""Secure ephemeral transfer: encrypted GitHub input -> video site -> Google Drive -> Telegram.

Expected environment: ENCRYPTED_PAYLOAD, PIPELINE_KEY, GOOGLE_OAUTH_JSON,
TELEGRAM_BOT_TOKEN.  The workflow never prints URLs or credentials.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import time
import json
import os
import re
import sys
import tempfile
from pathlib import Path
from urllib.request import Request, urlopen

from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from media_urls import parse_video_url

from video_archive.storage import DRIVE_SCOPES, drive_service, search_existing, ensure_public, ensure_folder, upload_video
from video_archive.errors import safe_error_category
MAX_FILE_BYTES = 250 * 1024 * 1024


def decode_url_base64(value: str) -> bytes:
    return base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))


def decode_job(ciphertext: str, encoded_key: str) -> dict:
    key = decode_url_base64(encoded_key)
    if len(key) != 32:
        raise ValueError("Invalid encryption key")
    iv, encrypted = ciphertext.split(".", 1)
    data = AESGCM(key).decrypt(decode_url_base64(iv), decode_url_base64(encrypted), None)
    job = json.loads(data)
    if not isinstance(job, dict):
        raise ValueError("Job must be a JSON object")
    job_url, _ = parse_video_url(job.get("url", ""))
    chat_id = str(job.get("chat_id", ""))
    if not re.fullmatch(r"\d{3,20}", chat_id):
        raise ValueError("Invalid Telegram chat ID")
    result = {"url": job_url, "chat_id": chat_id}
    if "web_job_id" in job:
        web_id = job["web_job_id"]
        if not isinstance(web_id, str) or not re.fullmatch(r"[a-f0-9]{32}", web_id):
            raise ValueError("Invalid web job ID")
        result["web_job_id"] = web_id
    return result


def validate_instagram_url(raw: str) -> str:
    """Backward-compatible Instagram-only parser for existing integrations."""
    url, platform = parse_video_url(raw)
    if platform != "Instagram":
        raise ValueError("This helper only accepts Instagram")
    return url

def validate_video_url(raw: str) -> str:
    """Validate one approved video URL from the encrypted workflow payload."""
    return parse_video_url(raw)[0]


def telegram_message(bot_token: str, chat_id: str, text: str) -> None:
    endpoint = f"https://api.telegram.org/bot{bot_token}/sendMessage"
    payload = json.dumps({"chat_id": chat_id, "text": text, "disable_web_page_preview": True}).encode()
    req = Request(endpoint, data=payload, headers={"Content-Type": "application/json"}, method="POST")
    with urlopen(req, timeout=25) as response:
        if response.status != 200:
            raise RuntimeError("Telegram notification failed")


def web_status(job_id: str | None, status: str, **fields) -> None:
    """Report progress to the owner-only web archive, independent of notifications."""
    if not job_id:
        return
    body = json.dumps({"id": job_id, "status": status, **fields}, separators=(",", ":")).encode()
    try:
        key = decode_url_base64(os.environ["PIPELINE_KEY"])
        signature = hmac.new(key, b"video-archive-status-v1\n" + body, hashlib.sha256).hexdigest()
        request = Request(
            "https://instagram-drive-telegram-bot.zad-market.workers.dev/app/internal/status",
            data=body, headers={"Content-Type": "application/json", "X-Archive-Signature": signature},
            method="POST",
        )
        for attempt in range(2):
            try:
                with urlopen(request, timeout=10) as response:
                    if response.status == 200:
                        return
            except Exception:
                if attempt == 0:
                    time.sleep(2)
    except Exception:
        pass
    print("Web status callback could not be delivered.", file=sys.stderr)


class QuietLogger:
    def debug(self, msg):
        pass

    def warning(self, msg):
        pass

    def error(self, msg):
        pass


def get_first_video_info(info: dict) -> dict:
    if "entries" in info:
        entry = next((item for item in (info.get("entries") or []) if item), None)
        if not entry:
            raise ValueError("No downloadable video found")
        return entry
    return info


def download_video(url: str, directory: str) -> tuple[Path, str]:
    import yt_dlp
    from imageio_ffmpeg import get_ffmpeg_exe

    options = {
        "ffmpeg_location": get_ffmpeg_exe(),
        # Required by current yt-dlp YouTube support (yt-dlp-ejs + Node 22).
        "js_runtimes": {"node": {}},
        "outtmpl": str(Path(directory) / "video_%(id)s.%(ext)s"),
        "format": "bestvideo[ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4]/best",
        "merge_output_format": "mp4",
        "noplaylist": True,
        "playlist_items": "1",
        "max_filesize": MAX_FILE_BYTES,
        "socket_timeout": 20,
        "retries": 2,
        "fragment_retries": 2,
        "quiet": True,
        "no_warnings": True,
        "logger": QuietLogger(),
        "noprogress": True,
        "restrictfilenames": True,
    }
    with yt_dlp.YoutubeDL(options) as ydl:
        info = ydl.extract_info(url, download=True)
    if not info:
        raise ValueError("Unable to download video from supported platform")
    entry = get_first_video_info(info)
    video_id = str(entry.get("id") or "unknown")
    video_id = re.sub(r"[^A-Za-z0-9_-]", "", video_id)[:100] or "unknown"
    paths = [p for p in Path(directory).iterdir() if p.is_file() and p.suffix.lower() in {".mp4", ".mkv", ".webm", ".mov"}]
    if not paths:
        raise ValueError("Downloaded file not found")
    file_path = max(paths, key=lambda p: p.stat().st_size)
    if file_path.stat().st_size > MAX_FILE_BYTES:
        raise ValueError("Video exceeds the 250 MB limit")
    return file_path, video_id


def main() -> int:
    chat_id = None
    web_id = None
    try:
        job = decode_job(os.environ["ENCRYPTED_PAYLOAD"], os.environ["PIPELINE_KEY"])
        chat_id = job["chat_id"]
        web_id = job.get("web_job_id")
        web_status(web_id, "processing")
        bot_token = os.environ["TELEGRAM_BOT_TOKEN"]
        _, platform = parse_video_url(job["url"])
        service = drive_service()
        folder = ensure_folder(service, os.getenv("DRIVE_FOLDER_NAME", "Instagram Videos"))
        with tempfile.TemporaryDirectory() as directory:
            path, video_id = download_video(job["url"], directory)
            filename = f"{platform}_{video_id}{path.suffix.lower()}"
            found = search_existing(service, folder["id"], filename)
            result = found if found else upload_video(service, path, filename, folder["id"])
            ensure_public(service, result["id"])
        web_status(web_id, "complete", drive_id=result["id"])
        file_link = f"https://drive.google.com/file/d/{result['id']}/view"
        folder_link = f"https://drive.google.com/drive/folders/{folder['id']}"
        if not web_id:
            telegram_message(bot_token, chat_id, f"✅ تم حفظ فيديو {platform} في Google Drive.\n🎬 {file_link}\n📁 المجلد: {folder_link}\n💬 يمكنك إرسال الرابط إلى ChatGPT لمناقشة محتواه.")
        print("Transfer completed successfully (sensitive URLs omitted).")
        return 0
    except Exception as exc:
        # Public GitHub Actions logs must not include the input URL or secrets.
        print(f"Transfer failed ({type(exc).__name__}, category={safe_error_category(exc)}); sensitive details omitted.", file=sys.stderr)
        web_status(web_id, "failed", error=safe_error_category(exc))
        if not web_id and chat_id and os.getenv("TELEGRAM_BOT_TOKEN"):
            try:
                category = safe_error_category(exc)
                if category == "upstream_requires_sign_in_or_bot_verification":
                    user_message = (
                        "❌ منصة الفيديو رفضت التنزيل من خوادم GitHub، وطلبت تسجيل الدخول أو التحقق من أنك لست روبوتاً. "
                        "هذا ليس خطأ في Google Drive أو رابطك. "
                        "لا يمكنني ضمان تنزيل الفيديو تلقائياً من هذه المنصة؛ إذا كان لديك نسخة من الفيديو، ارفعها إلى Google Drive لمناقشتها مع ChatGPT."
                    )
                elif category == "upstream_rate_limited":
                    user_message = "❌ منصة الفيديو ترفض الطلبات مؤقتاً بسبب كثرة المحاولات (429). جرّب في وقت لاحق."
                elif category == "upstream_video_unavailable":
                    user_message = "❌ الفيديو غير متاح لأداة التنزيل. تأكد من أن الفيديو عام ولم يُحذف أو يُقيّد."
                else:
                    user_message = (
                        "❌ تعذّر تنزيل الفيديو أو رفعه. قد يكون الرابط خاصاً أو لا تسمح المنصة بتنزيله من خوادم GitHub، "
                        "أو الفيديو كبيراً، أو توجد مشكلة في Google Drive."
                    )
                telegram_message(os.environ["TELEGRAM_BOT_TOKEN"], chat_id, user_message)
            except Exception:
                print("Could not deliver error notification.", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
