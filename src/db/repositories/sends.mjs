import { inImmediateTransaction } from '../connection.mjs';

/**
 * Durable claim ledger for outgoing stickers.
 *
 * A claim is inserted immediately before the sticker is handed to WhatsApp. If
 * another job (or a retry after a restart, or an album item with a different
 * message id) tries to send the same thing, the claim already exists and the
 * send is skipped.
 */
export function createSendsRepo(db) {
  const selectStmt = db.prepare('SELECT * FROM send_ledger WHERE key = ?');
  const upsertStmt = db.prepare(`
    INSERT INTO send_ledger (key, chat_id, user_id, source_sha256, kind, job_id, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET
      chat_id = excluded.chat_id,
      user_id = excluded.user_id,
      source_sha256 = excluded.source_sha256,
      kind = excluded.kind,
      job_id = excluded.job_id,
      created_at = excluded.created_at
  `);
  const deleteStmt = db.prepare('DELETE FROM send_ledger WHERE key = ?');
  const cleanupStmt = db.prepare('DELETE FROM send_ledger WHERE created_at < ?');

  const claimTx = db.transaction((entries, now) => {
    for (const entry of entries) {
      const row = selectStmt.get(entry.key);
      if (row && now - row.created_at < entry.ttlMs) {
        return { claimed: false, key: entry.key, existing: row };
      }
    }
    for (const entry of entries) {
      upsertStmt.run(
        entry.key,
        entry.chatId ?? null,
        entry.userId ?? null,
        entry.sourceSha256 ?? null,
        entry.kind ?? null,
        entry.jobId ?? null,
        now,
      );
    }
    return { claimed: true, keys: entries.map((entry) => entry.key) };
  });

  const releaseTx = db.transaction((keys) => {
    let removed = 0;
    for (const key of keys) removed += deleteStmt.run(key).changes;
    return removed;
  });

  return {
    claimMany(entries, now = Date.now()) {
      if (!Array.isArray(entries) || entries.length === 0) return { claimed: true, keys: [] };
      return claimTx.immediate(entries, now);
    },
    release(keys) {
      if (!Array.isArray(keys) || keys.length === 0) return 0;
      return releaseTx(keys);
    },
    get(key) {
      return selectStmt.get(key);
    },
    cleanup(cutoff = Date.now()) {
      return cleanupStmt.run(cutoff).changes;
    },
    transaction(fn) {
      return inImmediateTransaction(db, fn);
    },
  };
}
