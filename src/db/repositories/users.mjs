import { inImmediateTransaction } from '../connection.mjs';
import { newId } from '../../util/ids.mjs';

export function createUsersRepo(db) {
  const selectById = db.prepare('SELECT * FROM users WHERE id = ?');
  const selectByWaId = db.prepare('SELECT * FROM users WHERE wa_id = ?');
  const insertIgnore = db.prepare(`
    INSERT OR IGNORE INTO users
      (id, wa_id, first_seen_at, onboarded_at, sticker_name, sticker_author, is_blocked, created_at, updated_at)
    VALUES (?, ?, ?, NULL, NULL, NULL, 0, ?, ?)
  `);
  const markOnboardedStmt = db.prepare(
    'UPDATE users SET onboarded_at = ?, updated_at = ? WHERE id = ? AND onboarded_at IS NULL',
  );
  const updateRightsStmt = db.prepare(
    'UPDATE users SET sticker_name = ?, sticker_author = ?, updated_at = ? WHERE id = ?',
  );
  const setBlockedStmt = db.prepare(
    'UPDATE users SET is_blocked = ?, updated_at = ? WHERE id = ?',
  );
  const countStmt = db.prepare('SELECT COUNT(*) AS n FROM users');

  const upsertTx = db.transaction((waId, now) => {
    insertIgnore.run(newId('usr'), waId, now, now, now);
    return selectByWaId.get(waId);
  });

  return {
    upsert(waId, now = Date.now()) {
      return upsertTx.immediate(waId, now);
    },
    getById(id) {
      return selectById.get(id);
    },
    getByWaId(waId) {
      return selectByWaId.get(waId);
    },
    markOnboarded(userId, now = Date.now()) {
      return markOnboardedStmt.run(now, now, userId).changes > 0;
    },
    updateRights(userId, { name, author }, now = Date.now()) {
      updateRightsStmt.run(name ?? null, author ?? null, now, userId);
      return selectById.get(userId);
    },
    clearRights(userId, now = Date.now()) {
      updateRightsStmt.run(null, null, now, userId);
      return selectById.get(userId);
    },
    setBlocked(userId, blocked, now = Date.now()) {
      setBlockedStmt.run(blocked ? 1 : 0, now, userId);
      return selectById.get(userId);
    },
    count() {
      return countStmt.get().n;
    },
    transaction(fn) {
      return inImmediateTransaction(db, fn);
    },
  };
}
