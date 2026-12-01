export function createSettingsRepo(db) {
  const selectAll = db.prepare('SELECT key, value FROM settings');
  const selectOne = db.prepare('SELECT value FROM settings WHERE key = ?');
  const upsertStmt = db.prepare(`
    INSERT INTO settings (key, value, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
  `);

  return {
    getAll() {
      const out = {};
      for (const row of selectAll.all()) out[row.key] = row.value;
      return out;
    },
    get(key, fallback = null) {
      const row = selectOne.get(key);
      return row ? row.value : fallback;
    },
    getNumber(key, fallback) {
      const raw = selectOne.get(key)?.value;
      if (raw === undefined) return fallback;
      const parsed = Number(raw);
      return Number.isFinite(parsed) ? parsed : fallback;
    },
    set(key, value, now = Date.now()) {
      upsertStmt.run(key, String(value), now);
      return String(value);
    },
  };
}
