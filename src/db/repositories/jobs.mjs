import { inImmediateTransaction } from '../connection.mjs';
import { newId } from '../../util/ids.mjs';

const JOB_STATES = ['queued', 'running', 'succeeded', 'failed', 'retrying', 'dead'];

export function createJobsRepo(db) {
  const insertIgnore = db.prepare(`
    INSERT OR IGNORE INTO jobs (
      id, idempotency_key, chat_id, user_id, type, payload_json, state, priority,
      attempts, max_attempts, lease_owner, lease_expires_at, heartbeat_at,
      available_at, created_at, started_at, finished_at, last_error, result_json
    ) VALUES (?, ?, ?, ?, ?, ?, 'queued', ?, 0, ?, NULL, NULL, NULL, ?, ?, NULL, NULL, NULL, NULL)
  `);
  const selectByKey = db.prepare('SELECT * FROM jobs WHERE idempotency_key = ?');
  const selectById = db.prepare('SELECT * FROM jobs WHERE id = ?');

  const claimSelect = db.prepare(`
    SELECT j.*
      FROM jobs j
      JOIN users u ON u.id = j.user_id AND u.is_blocked = 0
     WHERE j.state IN ('queued', 'retrying')
       AND j.available_at <= ?
       AND (
         SELECT COUNT(*) FROM jobs r
          WHERE r.user_id = j.user_id AND r.state = 'running'
       ) < ?
     ORDER BY
       (j.priority + CAST((? - j.created_at) / 60000 AS INTEGER)) DESC,
       (
         SELECT COUNT(*) FROM jobs r
          WHERE r.user_id = j.user_id AND r.state = 'running'
       ) ASC,
       j.created_at ASC
     LIMIT 1
  `);
  const claimUpdate = db.prepare(`
    UPDATE jobs
       SET state = 'running',
           lease_owner = ?,
           lease_expires_at = ?,
           heartbeat_at = ?,
           started_at = COALESCE(started_at, ?),
           available_at = ?
     WHERE id = ? AND state IN ('queued', 'retrying')
  `);

  const heartbeatStmt = db.prepare(`
    UPDATE jobs
       SET heartbeat_at = ?, lease_expires_at = ?
     WHERE id = ? AND lease_owner = ? AND state = 'running'
  `);

  const succeedStmt = db.prepare(`
    UPDATE jobs
       SET state = 'succeeded',
           result_json = ?,
           finished_at = ?,
           lease_owner = NULL,
           lease_expires_at = NULL,
           heartbeat_at = NULL,
           last_error = NULL
     WHERE id = ? AND state = 'running' AND (lease_owner = ? OR lease_owner IS NULL)
  `);

  const retryStmt = db.prepare(`
    UPDATE jobs
       SET state = CASE WHEN attempts + 1 >= max_attempts THEN 'dead' ELSE 'retrying' END,
           attempts = attempts + 1,
           available_at = ?,
           last_error = ?,
           finished_at = CASE WHEN attempts + 1 >= max_attempts THEN ? ELSE NULL END,
           lease_owner = NULL,
           lease_expires_at = NULL,
           heartbeat_at = NULL
     WHERE id = ? AND state = 'running' AND (lease_owner = ? OR lease_owner IS NULL)
  `);

  const deadStmt = db.prepare(`
    UPDATE jobs
       SET state = 'dead',
           attempts = attempts + 1,
           last_error = ?,
           finished_at = ?,
           lease_owner = NULL,
           lease_expires_at = NULL,
           heartbeat_at = NULL
     WHERE id = ? AND state IN ('running', 'queued', 'retrying')
  `);

  const releaseStmt = db.prepare(`
    UPDATE jobs
       SET state = 'queued',
           available_at = ?,
           lease_owner = NULL,
           lease_expires_at = NULL,
           heartbeat_at = NULL
     WHERE id = ? AND state = 'running' AND lease_owner = ?
  `);

  const expiredStmt = db.prepare(`
    SELECT * FROM jobs
     WHERE state = 'running'
       AND lease_expires_at IS NOT NULL
       AND lease_expires_at < ?
  `);

  const recoveryUpdate = db.prepare(`
    UPDATE jobs
       SET state = CASE WHEN attempts + 1 >= max_attempts THEN 'dead' ELSE 'queued' END,
           attempts = attempts + 1,
           available_at = ?,
           finished_at = CASE WHEN attempts + 1 >= max_attempts THEN ? ELSE NULL END,
           last_error = COALESCE(last_error, 'lease expired'),
           lease_owner = NULL,
           lease_expires_at = NULL,
           heartbeat_at = NULL
     WHERE id = ? AND state = 'running'
  `);

  const deferStmt = db.prepare(`
    UPDATE jobs
       SET state = 'queued',
           payload_json = ?,
           available_at = ?,
           lease_owner = NULL,
           lease_expires_at = NULL,
           heartbeat_at = NULL
     WHERE id = ? AND state = 'running'
  `);

  const forceExpireStmt = db.prepare(
    "UPDATE jobs SET lease_expires_at = ? WHERE state = 'running' AND lease_expires_at IS NOT NULL",
  );

  const statsStmt = db.prepare('SELECT state, COUNT(*) AS n FROM jobs GROUP BY state');
  const oldestQueuedStmt = db.prepare(
    "SELECT MIN(created_at) AS ts FROM jobs WHERE state IN ('queued', 'retrying')",
  );
  const runningForUserStmt = db.prepare(
    "SELECT COUNT(*) AS n FROM jobs WHERE user_id = ? AND state = 'running'",
  );
  const listByChatStmt = db.prepare(
    'SELECT * FROM jobs WHERE chat_id = ? ORDER BY created_at DESC LIMIT ?',
  );
  const listDeadStmt = db.prepare(
    "SELECT * FROM jobs WHERE state = 'dead' ORDER BY finished_at DESC LIMIT ?",
  );
  const purgeStmt = db.prepare(
    "DELETE FROM jobs WHERE state IN ('succeeded', 'dead') AND finished_at IS NOT NULL AND finished_at < ?",
  );

  const enqueueTx = db.transaction((params) => {
    const {
      idempotencyKey,
      chatId,
      userId,
      type,
      payload,
      priority = 0,
      maxAttempts = 3,
      availableAt = Date.now(),
      now = Date.now(),
    } = params;
    const result = insertIgnore.run(
      newId('job'),
      idempotencyKey,
      chatId,
      userId,
      type,
      JSON.stringify(payload ?? {}),
      priority,
      maxAttempts,
      availableAt,
      now,
    );
    return { job: selectByKey.get(idempotencyKey), created: result.changes > 0 };
  });

  return {
    enqueue(params) {
      return enqueueTx.immediate(params);
    },
    getById(id) {
      return selectById.get(id);
    },
    getByKey(key) {
      return selectByKey.get(key);
    },
    claimNext({ workerId, now, leaseTtlMs, maxInflightPerUser }) {
      const claim = db.transaction(() => {
        const candidate = claimSelect.get(now, maxInflightPerUser, now);
        if (!candidate) return null;
        const changed = claimUpdate.run(
          workerId,
          now + leaseTtlMs,
          now,
          now,
          now,
          candidate.id,
        ).changes;
        if (changed === 0) return null;
        return selectById.get(candidate.id);
      });
      return claim.immediate();
    },
    heartbeat(jobId, workerId, now, leaseTtlMs) {
      return heartbeatStmt.run(now, now + leaseTtlMs, jobId, workerId).changes > 0;
    },
    markSucceeded(jobId, workerId, result, now) {
      const changes = succeedStmt.run(
        JSON.stringify(result ?? {}),
        now,
        jobId,
        workerId,
      ).changes;
      return changes > 0 ? selectById.get(jobId) : null;
    },
    markRetry(jobId, workerId, { error, availableAt, now }) {
      const changes = retryStmt.run(
        availableAt,
        String(error).slice(0, 2000),
        now,
        jobId,
        workerId,
      ).changes;
      return changes > 0 ? selectById.get(jobId) : null;
    },
    markDead(jobId, error, now) {
      deadStmt.run(String(error).slice(0, 2000), now, jobId);
      return selectById.get(jobId);
    },
    releaseLease(jobId, workerId, now) {
      return releaseStmt.run(now, jobId, workerId).changes > 0;
    },
    defer(jobId, workerId, { availableAt, reason, maxDeferrals, now }) {
      const defer = db.transaction(() => {
        const row = selectById.get(jobId);
        if (!row || row.state !== 'running' || row.lease_owner !== workerId) return null;
        let payload = {};
        try {
          payload = JSON.parse(row.payload_json);
        } catch {
          payload = {};
        }
        payload.deferrals = Number(payload.deferrals ?? 0) + 1;
        if (payload.deferrals > maxDeferrals) {
          deadStmt.run(`deferral limit reached: ${String(reason).slice(0, 1800)}`, now, jobId);
          return selectById.get(jobId);
        }
        deferStmt.run(JSON.stringify(payload), availableAt, jobId);
        return selectById.get(jobId);
      });
      return defer.immediate();
    },
    forceExpireLeases(now = Date.now()) {
      return forceExpireStmt.run(now).changes;
    },
    sweepExpired(now) {
      const sweep = db.transaction(() => {
        const expired = expiredStmt.all(now);
        let recovered = 0;
        let dead = 0;
        for (const job of expired) {
          const changes = recoveryUpdate.run(now, now, job.id).changes;
          if (changes > 0) {
            recovered += 1;
            if (job.attempts + 1 >= job.max_attempts) dead += 1;
          }
        }
        return { recovered, dead, scanned: expired.length };
      });
      return sweep.immediate();
    },
    stats() {
      const counts = Object.fromEntries(JOB_STATES.map((state) => [state, 0]));
      for (const row of statsStmt.all()) counts[row.state] = row.n;
      const oldest = oldestQueuedStmt.get()?.ts ?? null;
      return { ...counts, oldestQueuedAt: oldest };
    },
    runningForUser(userId) {
      return runningForUserStmt.get(userId).n;
    },
    listByChat(chatId, limit = 20) {
      return listByChatStmt.all(chatId, limit);
    },
    listDead(limit = 20) {
      return listDeadStmt.all(limit);
    },
    purgeFinished(olderThanMs) {
      return purgeStmt.run(olderThanMs).changes;
    },
    transaction(fn) {
      return inImmediateTransaction(db, fn);
    },
  };
}
