import { randomBytes } from 'node:crypto';
import { newId } from '../../util/ids.mjs';

function shortId() {
  return randomBytes(4).toString('hex');
}

export function createNsfwReviewsRepo(db) {
  const insertStmt = db.prepare(`
    INSERT INTO nsfw_reviews (
      id, short_id, job_id, job_type, chat_id, user_id, chat_wa_id, user_wa_id,
      request_message_id, source_sha256, source_mime, source_kind, score, frames,
      payload_json, status, pin_held, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 1, ?)
  `);
  const selectById = db.prepare('SELECT * FROM nsfw_reviews WHERE id = ?');
  const selectByShortId = db.prepare('SELECT * FROM nsfw_reviews WHERE short_id = ?');
  const listPendingStmt = db.prepare(`
    SELECT * FROM nsfw_reviews
     WHERE status = 'pending'
     ORDER BY created_at ASC
     LIMIT ?
  `);
  const findPendingJobSourceStmt = db.prepare(`
    SELECT * FROM nsfw_reviews
     WHERE job_id = ? AND source_sha256 = ? AND status = 'pending'
     LIMIT 1
  `);
  const countPendingStmt = db.prepare("SELECT COUNT(*) AS n FROM nsfw_reviews WHERE status = 'pending'");
  const listPinnedStmt = db.prepare('SELECT * FROM nsfw_reviews WHERE pin_held = 1');
  const listExpiredStmt = db.prepare(`
    SELECT * FROM nsfw_reviews
     WHERE status = 'pending' AND created_at < ?
     ORDER BY created_at ASC
     LIMIT ?
  `);
  const findPendingPrefixStmt = db.prepare(`
    SELECT * FROM nsfw_reviews
     WHERE short_id LIKE ? AND status = 'pending'
     ORDER BY created_at ASC
     LIMIT 2
  `);
  const approveStmt = db.prepare(`
    UPDATE nsfw_reviews
       SET status = 'approved',
           resolved_at = ?,
           resolved_by = ?,
           approved_job_id = ?,
           note = ?
     WHERE id = ? AND status = 'pending'
  `);
  const rejectStmt = db.prepare(`
    UPDATE nsfw_reviews
       SET status = 'rejected',
           resolved_at = ?,
           resolved_by = ?,
           pin_held = 0,
           note = ?
     WHERE id = ? AND status = 'pending'
  `);
  const expireStmt = db.prepare(`
    UPDATE nsfw_reviews
       SET status = 'expired',
           resolved_at = ?,
           pin_held = 0,
           note = ?
     WHERE id = ? AND status = 'pending'
  `);
  const clearPinStmt = db.prepare(
    'UPDATE nsfw_reviews SET pin_held = 0 WHERE id = ? AND pin_held = 1',
  );

  const createTx = db.transaction((params, now) => {
    let lastError = null;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const id = newId('nsfw');
      const code = shortId();
      try {
        insertStmt.run(
          id,
          code,
          params.jobId ?? null,
          params.jobType,
          params.chatId,
          params.userId,
          params.chatWaId,
          params.userWaId,
          params.requestMessageId ?? null,
          params.sourceSha256,
          params.sourceMime,
          params.sourceKind ?? null,
          params.score,
          params.frames ?? 0,
          params.payloadJson,
          now,
        );
        return selectById.get(id);
      } catch (error) {
        lastError = error;
        if (!String(error.code ?? '').startsWith('SQLITE_CONSTRAINT')) throw error;
      }
    }
    throw lastError ?? new Error('Unable to allocate an NSFW review id');
  });

  return {
    create(params, now = Date.now()) {
      return createTx.immediate(params, now);
    },
    getById(id) {
      return selectById.get(id);
    },
    getByShortId(code) {
      return selectByShortId.get(String(code));
    },
    findPendingByPrefix(prefix) {
      return findPendingPrefixStmt.all(`${String(prefix)}%`);
    },
    listPending(limit = 20) {
      return listPendingStmt.all(limit);
    },
    findPendingByJobSource(jobId, sourceSha256) {
      return findPendingJobSourceStmt.get(jobId, sourceSha256);
    },
    countPending() {
      return countPendingStmt.get().n;
    },
    listPinned() {
      return listPinnedStmt.all();
    },
    listExpired(cutoff, limit = 100) {
      return listExpiredStmt.all(cutoff, limit);
    },
    approve(id, { actorId = null, jobId = null, note = null } = {}, now = Date.now()) {
      const changed = approveStmt.run(now, actorId, jobId, note, id).changes > 0;
      return changed ? selectById.get(id) : null;
    },
    reject(id, { actorId = null, note = null } = {}, now = Date.now()) {
      const changed = rejectStmt.run(now, actorId, note, id).changes > 0;
      return changed ? selectById.get(id) : null;
    },
    expire(id, { note = null } = {}, now = Date.now()) {
      const changed = expireStmt.run(now, note, id).changes > 0;
      return changed ? selectById.get(id) : null;
    },
    clearPin(id) {
      return clearPinStmt.run(id).changes > 0;
    },
  };
}
