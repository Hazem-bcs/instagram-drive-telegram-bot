"""YouTube download adapter. MP4 remux only; no transcoding or live video."""
from pathlib import Path
import shutil
import tempfile
from contextlib import contextmanager
from media_urls import parse_video_url

class DownloadLimit(Exception):
    pass

class DiskSpaceLow(Exception):
    pass

class UnsupportedVideo(Exception):
    pass

class QuietLogger:
    def debug(self, msg): pass
    def warning(self, msg): pass
    def error(self, msg): pass

def identity(url):
    normalized, platform = parse_video_url(url)
    if platform != "YouTube":
        raise ValueError("Only YouTube is accepted by this worker")
    return normalized, normalized.rsplit("v=", 1)[1]

class YouTubeDownloader:
    def __init__(self, config):
        self.config = config

    @contextmanager
    def download(self, url):
        import yt_dlp
        from imageio_ffmpeg import get_ffmpeg_exe
        config = self.config
        config.work_dir.mkdir(parents=True, exist_ok=True)
        if shutil.disk_usage(config.work_dir).free < 2 * 1024**3:
            raise DiskSpaceLow("Insufficient free disk space")
        normalized, _ = identity(url)
        with tempfile.TemporaryDirectory(prefix="job-", dir=config.work_dir) as folder:
            directory = Path(folder)
            def limit(progress):
                # Check actual temporary files as well as estimates supplied by the downloader.
                if progress.get("downloaded_bytes", 0) > config.max_bytes:
                    raise DownloadLimit("Download exceeds configured limit")
                if sum(p.stat().st_size for p in directory.iterdir() if p.is_file()) > 2 * config.max_bytes:
                    raise DownloadLimit("Temporary data exceeds configured limit")
            rejection = []
            def validate(info, *, incomplete=False):
                if info.get("is_live") or info.get("live_status") == "is_upcoming":
                    rejection.append("live")
                    return "Live video is not supported"
                size = info.get("filesize") or info.get("filesize_approx")
                if size and size > config.max_bytes:
                    rejection.append("size")
                    return "Video exceeds configured limit"
                return None
            height = config.max_height
            opts = {
                "ffmpeg_location": get_ffmpeg_exe(),
                "js_runtimes": {"node": {}},
                "format": f"bv[ext=mp4][height<={height}]+ba[ext=m4a][language^=ar]/bv[ext=mp4][height<={height}]+ba[ext=m4a]/b[ext=mp4][height<={height}]",
                "merge_output_format": "mp4", "noplaylist": True, "playlist_items": "1",
                "outtmpl": str(directory / "video.%(ext)s"), "max_filesize": config.max_bytes,
                "ratelimit": config.rate_limit, "socket_timeout": 20, "retries": 0,
                "fragment_retries": 0, "concurrent_fragment_downloads": 1,
                "quiet": True, "no_warnings": True, "noprogress": True,
                "logger": QuietLogger(), "match_filter": validate, "progress_hooks": [limit],
            }
            with yt_dlp.YoutubeDL(opts) as downloader:
                downloader.extract_info(normalized, download=True)
            path = directory / "video.mp4"
            if not path.is_file():
                if "size" in rejection:
                    raise DownloadLimit("Video exceeds configured limit")
                if "live" in rejection:
                    raise UnsupportedVideo("Live video not supported")
                raise ValueError("Requested format is not available")
            if not 0 < path.stat().st_size <= config.max_bytes:
                raise DownloadLimit("Video exceeds configured limit or is empty")
            yield path
