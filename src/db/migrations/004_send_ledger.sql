-- Durable send ledger. A claim is taken immediately before a sticker is handed
-- to WhatsApp, keyed by chat/user/content (and a short chat/user burst key for
-- sound stickers). This prevents duplicate sends from two jobs, a retry, a
-- WhatsApp redelivery or two album items with different message ids.
CREATE TABLE IF NOT EXISTS send_ledger (
  key TEXT PRIMARY KEY,
  chat_id TEXT,
  user_id TEXT,
  source_sha256 TEXT,
  kind TEXT,
  job_id TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_send_ledger_created_at
  ON send_ledger (created_at);
