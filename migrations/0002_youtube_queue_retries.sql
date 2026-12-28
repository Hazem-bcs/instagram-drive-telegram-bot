-- Backward-compatible schema extension for automated workers.
ALTER TABLE youtube_jobs ADD COLUMN attempt_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE youtube_jobs ADD COLUMN next_attempt_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE youtube_jobs ADD COLUMN failed_at INTEGER;
ALTER TABLE youtube_jobs ADD COLUMN last_error TEXT;
CREATE INDEX IF NOT EXISTS youtube_jobs_pending ON youtube_jobs(drive_id, failed_at, next_attempt_at, lease_until, created_at);
