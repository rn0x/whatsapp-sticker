export function createMediaCacheRepo(db) {
  const selectStmt = db.prepare('SELECT * FROM media_cache WHERE sha256 = ?');
  const upsertStmt = db.prepare(`
    INSERT INTO media_cache (sha256, path, bytes, mime, ref_count, created_at, last_used_at)
    VALUES (?, ?, ?, ?, 0, ?, ?)
    ON CONFLICT(sha256) DO UPDATE SET
      path = excluded.path,
      bytes = excluded.bytes,
      mime = excluded.mime,
      last_used_at = excluded.last_used_at
  `);
  const acquireStmt = db.prepare(`
    UPDATE media_cache
       SET ref_count = ref_count + 1, last_used_at = ?
     WHERE sha256 = ?
  `);
  const releaseStmt = db.prepare(`
    UPDATE media_cache
       SET ref_count = MAX(0, ref_count - 1)
     WHERE sha256 = ?
  `);
  const touchStmt = db.prepare('UPDATE media_cache SET last_used_at = ? WHERE sha256 = ?');
  const deleteStmt = db.prepare('DELETE FROM media_cache WHERE sha256 = ?');
  const expiredStmt = db.prepare(`
    SELECT * FROM media_cache
     WHERE ref_count <= 0 AND last_used_at < ?
     ORDER BY last_used_at ASC
     LIMIT ?
  `);
  const totalStmt = db.prepare('SELECT COALESCE(SUM(bytes), 0) AS bytes, COUNT(*) AS n FROM media_cache');
  const resetRefsStmt = db.prepare('UPDATE media_cache SET ref_count = 0');

  return {
    get(sha256) {
      return selectStmt.get(sha256);
    },
    put({ sha256, path, bytes, mime }, now = Date.now()) {
      upsertStmt.run(sha256, path, bytes, mime, now, now);
      return selectStmt.get(sha256);
    },
    acquire(sha256, now = Date.now()) {
      acquireStmt.run(now, sha256);
      return selectStmt.get(sha256);
    },
    release(sha256) {
      return releaseStmt.run(sha256).changes > 0;
    },
    touch(sha256, now = Date.now()) {
      return touchStmt.run(now, sha256).changes > 0;
    },
    delete(sha256) {
      return deleteStmt.run(sha256).changes > 0;
    },
    listExpired(cutoff, limit = 500) {
      return expiredStmt.all(cutoff, limit);
    },
    totals() {
      return totalStmt.get();
    },
    resetRefs() {
      return resetRefsStmt.run().changes;
    },
  };
}
