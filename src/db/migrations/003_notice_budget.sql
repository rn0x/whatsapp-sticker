-- Persistent budget for user-facing notices. This stops the bot from sending a
-- fresh quota/rate/error message for every single request after a limit is hit.
CREATE TABLE IF NOT EXISTS notice_budget (
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  sent INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, kind)
);

CREATE INDEX IF NOT EXISTS idx_notice_budget_window
  ON notice_budget (window_start);
