CREATE TABLE IF NOT EXISTS web_pairings (
  code_hash TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS web_sessions (
  token_hash TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS web_jobs (
  id TEXT PRIMARY KEY,
  url TEXT NOT NULL,
  platform TEXT NOT NULL,
  youtube_id TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','processing','complete','failed')),
  drive_id TEXT,
  error TEXT
);
CREATE INDEX IF NOT EXISTS web_jobs_url ON web_jobs(url,created_at DESC);
CREATE INDEX IF NOT EXISTS web_jobs_created ON web_jobs(created_at DESC);
