import { inImmediateTransaction } from '../connection.mjs';
import { newId } from '../../util/ids.mjs';
import { QuotaExceededError } from '../../util/errors.mjs';

export function createQuotaRepo(db) {
  const usedStmt = db.prepare(`
    SELECT COALESCE(SUM(consumed), 0) + COALESCE(SUM(reserved), 0) AS used
      FROM quota_ledger
     WHERE user_id = ? AND expires_at > ?
  `);
  const nextExpiryStmt = db.prepare(
    'SELECT MIN(expires_at) AS ts FROM quota_ledger WHERE user_id = ? AND expires_at > ?',
  );
  const selectByJobStmt = db.prepare('SELECT * FROM quota_ledger WHERE job_id = ?');
  const insertStmt = db.prepare(`
    INSERT INTO quota_ledger (id, user_id, job_id, reserved, consumed, created_at, expires_at)
    VALUES (?, ?, ?, 1, 0, ?, ?)
  `);
  const deleteByJobStmt = db.prepare('DELETE FROM quota_ledger WHERE job_id = ?');
  const deleteUnconsumedStmt = db.prepare(
    'DELETE FROM quota_ledger WHERE job_id = ? AND consumed = 0',
  );
  const consumeStmt = db.prepare(
    'UPDATE quota_ledger SET reserved = 0, consumed = 1 WHERE job_id = ? AND consumed = 0',
  );
  const cleanupStmt = db.prepare('DELETE FROM quota_ledger WHERE expires_at < ?');
  const totalsStmt = db.prepare(`
    SELECT COALESCE(SUM(reserved), 0) AS reserved, COALESCE(SUM(consumed), 0) AS consumed
      FROM quota_ledger WHERE expires_at > ?
  `);

  const reserveTx = db.transaction((userId, jobId, limit, windowMs, now) => {
    const existing = selectByJobStmt.get(jobId);
    if (existing && existing.expires_at > now) {
      const used = usedStmt.get(userId, now).used;
      return {
        alreadyReserved: true,
        consumed: Boolean(existing.consumed),
        used,
        remaining: Math.max(0, limit - used),
      };
    }
    if (existing) deleteByJobStmt.run(jobId);

    const used = usedStmt.get(userId, now).used;
    if (used + 1 > limit) {
      const next = nextExpiryStmt.get(userId, now)?.ts;
      const retryAfterMs = next ? Math.max(1_000, next - now) : windowMs;
      throw new QuotaExceededError(retryAfterMs);
    }
    insertStmt.run(newId('qta'), userId, jobId, now, now + windowMs);
    const after = usedStmt.get(userId, now).used;
    return {
      alreadyReserved: false,
      consumed: false,
      used: after,
      remaining: Math.max(0, limit - after),
    };
  });

  return {
    reserve({ userId, jobId, limit, windowMs, now = Date.now() }) {
      return reserveTx.immediate(userId, jobId, limit, windowMs, now);
    },
    consume(jobId) {
      return consumeStmt.run(jobId).changes > 0;
    },
    release(jobId) {
      return deleteUnconsumedStmt.run(jobId).changes > 0;
    },
    deleteByJob(jobId) {
      return deleteByJobStmt.run(jobId).changes > 0;
    },
    status(userId, limit, now = Date.now()) {
      const used = usedStmt.get(userId, now).used;
      const next = nextExpiryStmt.get(userId, now)?.ts ?? null;
      return {
        used,
        limit,
        remaining: Math.max(0, limit - used),
        nextExpiryAt: next,
      };
    },
    cleanup(now = Date.now()) {
      return cleanupStmt.run(now).changes;
    },
    totals(now = Date.now()) {
      return totalsStmt.get(now);
    },
    transaction(fn) {
      return inImmediateTransaction(db, fn);
    },
  };
}
