"""Single activation of the queue worker. At most one claimed transfer per run."""
import logging
from .errors import safe_error_category
from .youtube import DownloadLimit, DiskSpaceLow, UnsupportedVideo

LOG = logging.getLogger("video_archive")

def category_for(exc):
    if isinstance(exc, DownloadLimit) or "exceeds configured limit" in str(exc).lower():
        return "download_limit"
    if isinstance(exc, UnsupportedVideo):
        return "upstream_video_unavailable"
    if isinstance(exc, DiskSpaceLow):
        return "insufficient_disk"
    return safe_error_category(exc)

def run_once(queue, processor_factory):
    pending = queue.pending()
    if not pending:
        LOG.debug("No available jobs")
        return 0
    # Authenticate Drive before claiming, so configuration failure does not consume an attempt.
    processor = processor_factory()
    for video_id in pending:
        lease = queue.claim(video_id)
        if lease is None:
            continue
        try:
            drive_id = processor.process(lease.url, lease.video_id)
        except Exception as exc:
            category = category_for(exc)
            LOG.warning("Transfer failed: %s", category)
            outcome = queue.fail(lease, category)
            LOG.info("Queue recorded failure: %s", outcome.get("state", "unknown"))
            return 1
        # If completion cannot be recorded, let the lease expire. Drive dedup prevents re-upload.
        outcome = queue.complete(lease, drive_id)
        LOG.info("Transfer completed: notified=%s", outcome.get("notified", False))
        return 0
    return 0
