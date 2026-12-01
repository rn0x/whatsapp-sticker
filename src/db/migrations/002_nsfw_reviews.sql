CREATE TABLE IF NOT EXISTS nsfw_reviews (
  id TEXT PRIMARY KEY,
  short_id TEXT NOT NULL UNIQUE,
  job_id TEXT,
  job_type TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  chat_wa_id TEXT NOT NULL,
  user_wa_id TEXT NOT NULL,
  request_message_id TEXT,
  source_sha256 TEXT NOT NULL,
  source_mime TEXT NOT NULL,
  source_kind TEXT,
  score REAL NOT NULL,
  frames INTEGER NOT NULL DEFAULT 0,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'rejected', 'expired')),
  pin_held INTEGER NOT NULL DEFAULT 1 CHECK (pin_held IN (0, 1)),
  approved_job_id TEXT,
  created_at INTEGER NOT NULL,
  resolved_at INTEGER,
  resolved_by TEXT,
  note TEXT,
  FOREIGN KEY (chat_id) REFERENCES chats(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_nsfw_reviews_status_created
  ON nsfw_reviews (status, created_at);
CREATE INDEX IF NOT EXISTS idx_nsfw_reviews_pin
  ON nsfw_reviews (pin_held);
CREATE INDEX IF NOT EXISTS idx_nsfw_reviews_source
  ON nsfw_reviews (source_sha256);

-- A retried job must reuse its pending review instead of pinning the same
-- source twice or alerting the admins again.
CREATE UNIQUE INDEX IF NOT EXISTS idx_nsfw_reviews_pending_job_source
  ON nsfw_reviews (job_id, source_sha256)
  WHERE status = 'pending';
