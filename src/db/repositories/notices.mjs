import { inImmediateTransaction } from '../connection.mjs';

/**
 * A small durable budget for user-facing notices.
 *
 * Without this, a user who sends 100 media messages after exhausting their
 * quota receives 100 "quota exceeded" replies. Each budget row stores how many
 * notices were sent inside a rolling window; once the cap is reached the bot
 * stays silent until the window expires.
 */
export function createNoticeRepo(db) {
  const selectStmt = db.prepare(
    'SELECT window_start, sent FROM notice_budget WHERE user_id = ? AND kind = ?',
  );
  const upsertStmt = db.prepare(`
    INSERT INTO notice_budget (user_id, kind, window_start, sent)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(user_id, kind) DO UPDATE SET
      window_start = excluded.window_start,
      sent = excluded.sent
  `);
  const cleanupStmt = db.prepare('DELETE FROM notice_budget WHERE window_start < ?');

  const claimTx = db.transaction((userId, kind, max, windowMs, now) => {
    const limit = Math.max(0, Number(max) || 0);
    if (!limit) {
      return { allowed: false, sent: 0, remaining: 0, retryAfterMs: windowMs };
    }

    const row = selectStmt.get(userId, kind);
    const active =
      row && now >= row.window_start && now - row.window_start < Math.max(1, windowMs);
    const windowStart = active ? row.window_start : now;
    const sent = active ? Number(row.sent) || 0 : 0;

    if (sent >= limit) {
      return {
        allowed: false,
        sent,
        remaining: 0,
        retryAfterMs: Math.max(1_000, windowStart + windowMs - now),
      };
    }

    const next = sent + 1;
    upsertStmt.run(userId, kind, windowStart, next);
    return {
      allowed: true,
      sent: next,
      remaining: Math.max(0, limit - next),
      retryAfterMs: 0,
    };
  });

  return {
    claim({ userId, kind, max, windowMs, now = Date.now() }) {
      if (!userId) return { allowed: false, sent: 0, remaining: 0, retryAfterMs: 0 };
      return claimTx.immediate(userId, kind, max, windowMs, now);
    },
    peek({ userId, kind, max, windowMs, now = Date.now() }) {
      const row = selectStmt.get(userId, kind);
      const active =
        row && now >= row.window_start && now - row.window_start < Math.max(1, windowMs);
      const sent = active ? Number(row.sent) || 0 : 0;
      return { sent, remaining: Math.max(0, max - sent), windowStart: row?.window_start ?? null };
    },
    cleanup(now = Date.now()) {
      return cleanupStmt.run(now).changes;
    },
    transaction(fn) {
      return inImmediateTransaction(db, fn);
    },
  };
}
