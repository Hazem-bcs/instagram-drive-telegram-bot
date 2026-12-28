"""Application entry point. Run with PYTHONPATH=src python -m video_archive."""
import argparse
import fcntl
import logging
from pathlib import Path
import shutil
from .config import Config
from .queue import QueueClient
from .storage import DriveStorage
from .youtube import YouTubeDownloader
from .processor import Processor
from .service import run_once, category_for
from .host_policy import defer_reason

def main():
    parser = argparse.ArgumentParser(description="Process at most one queued YouTube video")
    parser.add_argument("--config", type=Path, default=Path.home()/".config/video-archive/pairing.json")
    parser.add_argument("--work-dir", type=Path, default=Path.home()/".cache/video-archive")
    parser.add_argument("--check", action="store_true", help="Read-only connectivity check")
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    try:
        config = Config.load(args.config, args.work_dir)
        queue = QueueClient(config.queue_url, config.queue_access_key)
        def storage():
            return DriveStorage(config)
        if args.check:
            print("Queue available; pending:", len(queue.pending()))
            storage()
            print("Drive folder available")
            return 0
        reason = defer_reason()
        if reason:
            logging.info("Worker deferred: %s", reason)
            return 0
        config.work_dir.mkdir(parents=True, exist_ok=True)
        with (config.work_dir / "worker.lock").open("a") as lock:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                return 0
            # Remove only scratch directories created by this worker, left after interruption.
            for item in config.work_dir.glob("job-*"):
                if item.is_dir() and not item.is_symlink():
                    shutil.rmtree(item)
            return run_once(queue, lambda: Processor(YouTubeDownloader(config), storage()))
    except Exception as exc:
        logging.error("Worker stopped: %s", category_for(exc))
        return 1

if __name__ == "__main__":
    raise SystemExit(main())
