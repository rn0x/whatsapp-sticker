import { newId } from '../../util/ids.mjs';

export function createChatsRepo(db) {
  const selectById = db.prepare('SELECT * FROM chats WHERE id = ?');
  const selectByWaId = db.prepare('SELECT * FROM chats WHERE wa_id = ?');
  const insertIgnore = db.prepare(`
    INSERT OR IGNORE INTO chats
      (id, wa_id, type, mode, sticker_name, sticker_author, welcome_sent_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, NULL, NULL, NULL, ?, ?)
  `);
  const updateModeStmt = db.prepare(
    'UPDATE chats SET mode = ?, updated_at = ? WHERE id = ?',
  );
  const updateRightsStmt = db.prepare(
    'UPDATE chats SET sticker_name = ?, sticker_author = ?, updated_at = ? WHERE id = ?',
  );
  const tryMarkWelcomeStmt = db.prepare(`
    UPDATE chats
       SET welcome_sent_at = ?, updated_at = ?
     WHERE id = ?
       AND (welcome_sent_at IS NULL OR welcome_sent_at <= ?)
  `);
  const countStmt = db.prepare('SELECT COUNT(*) AS n FROM chats');
  const modeCountsStmt = db.prepare(
    'SELECT mode, COUNT(*) AS n FROM chats GROUP BY mode',
  );

  const upsertTx = db.transaction((waId, type, mode, now) => {
    insertIgnore.run(newId('cht'), waId, type, mode, now, now);
    return selectByWaId.get(waId);
  });

  return {
    upsert(waId, type, defaultMode, now = Date.now()) {
      return upsertTx.immediate(waId, type, defaultMode, now);
    },
    getById(id) {
      return selectById.get(id);
    },
    getByWaId(waId) {
      return selectByWaId.get(waId);
    },
    setMode(chatId, mode, now = Date.now()) {
      updateModeStmt.run(mode, now, chatId);
      return selectById.get(chatId);
    },
    updateRights(chatId, { name, author }, now = Date.now()) {
      updateRightsStmt.run(name ?? null, author ?? null, now, chatId);
      return selectById.get(chatId);
    },
    clearRights(chatId, now = Date.now()) {
      updateRightsStmt.run(null, null, now, chatId);
      return selectById.get(chatId);
    },
    tryMarkWelcome(chatId, now = Date.now(), cooldownMs = 0) {
      return tryMarkWelcomeStmt.run(now, now, chatId, now - cooldownMs).changes > 0;
    },
    count() {
      return countStmt.get().n;
    },
    modeCounts() {
      return modeCountsStmt.all();
    },
  };
}
