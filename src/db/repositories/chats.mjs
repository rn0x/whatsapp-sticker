import { newId } from '../../util/ids.mjs';

export function createChatsRepo(db) {
  const selectById = db.prepare('SELECT * FROM chats WHERE id = ?');
  const selectByWaId = db.prepare('SELECT * FROM chats WHERE wa_id = ?');
  // `mode` is a legacy NOT NULL column in existing databases. The bot is
  // command-only, so every row keeps the same value and the column is never
  // exposed or changed at runtime.
  const insertIgnore = db.prepare(`
    INSERT OR IGNORE INTO chats
      (id, wa_id, type, mode, sticker_name, sticker_author, welcome_sent_at, created_at, updated_at)
    VALUES (?, ?, ?, 'COMMAND_ONLY', NULL, NULL, NULL, ?, ?)
  `);
  const tryMarkWelcomeStmt = db.prepare(`
    UPDATE chats
       SET welcome_sent_at = ?, updated_at = ?
     WHERE id = ?
       AND (welcome_sent_at IS NULL OR welcome_sent_at <= ?)
  `);
  const countStmt = db.prepare('SELECT COUNT(*) AS n FROM chats');

  const upsertTx = db.transaction((waId, type, now) => {
    insertIgnore.run(newId('cht'), waId, type, now, now);
    return selectByWaId.get(waId);
  });

  return {
    upsert(waId, type, now = Date.now()) {
      return upsertTx.immediate(waId, type, now);
    },
    getById(id) {
      return selectById.get(id);
    },
    getByWaId(waId) {
      return selectByWaId.get(waId);
    },
    tryMarkWelcome(chatId, now = Date.now(), cooldownMs = 0) {
      return tryMarkWelcomeStmt.run(now, now, chatId, now - cooldownMs).changes > 0;
    },
    count() {
      return countStmt.get().n;
    },
  };
}
