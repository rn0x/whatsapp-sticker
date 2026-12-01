import { newId } from '../../util/ids.mjs';

export function createAuditRepo(db) {
  const insertStmt = db.prepare(`
    INSERT INTO audit_log (id, actor_id, action, target, detail_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  const listStmt = db.prepare(
    'SELECT * FROM audit_log ORDER BY created_at DESC LIMIT ?',
  );
  const countStmt = db.prepare('SELECT COUNT(*) AS n FROM audit_log');

  return {
    record({ actorId = null, action, target = null, detail = null }, now = Date.now()) {
      insertStmt.run(
        newId('aud'),
        actorId,
        action,
        target,
        detail === null ? null : JSON.stringify(detail),
        now,
      );
    },
    list(limit = 50) {
      return listStmt.all(limit);
    },
    count() {
      return countStmt.get().n;
    },
  };
}
