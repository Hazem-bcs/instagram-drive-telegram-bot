"""Redacted upstream failure categories for logs and notifications."""

def safe_error_category(exc: Exception) -> str:
    """Categorize upstream failures without printing URLs, secrets, or private data."""
    msg = str(exc).lower()
    if any(t in msg for t in ("confirm you", "not a bot", "login required", "sign in to", "verification required")):
        return "upstream_requires_sign_in_or_bot_verification"
    if any(t in msg for t in ("http error 429", "too many requests", "rate limit")):
        return "upstream_rate_limited"
    if any(t in msg for t in ("http error 403", "forbidden", "access denied")):
        return "upstream_denied_http_403"
    if any(t in msg for t in ("video is unavailable", "video unavailable", "private video")):
        return "upstream_video_unavailable"
    if any(t in msg for t in ("requested format is not available", "no video formats found", "no formats found")):
        return "upstream_formats_unavailable"
    if any(t in msg for t in ("timed out", "timeout", "connection error", "remote end closed")):
        return "network_connection_error"
    return "other_download_or_upload_error"
