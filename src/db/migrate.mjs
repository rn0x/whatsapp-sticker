import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase, closeDatabase } from './connection.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const defaultMigrationsDir = path.join(here, 'migrations');

export function runMigrations(db, migrationsDir = defaultMigrationsDir) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      name TEXT PRIMARY KEY,
      applied_at INTEGER NOT NULL
    );
  `);

  const applied = new Set(
    db.prepare('SELECT name FROM schema_migrations').all().map((row) => row.name),
  );
  const files = fs
    .readdirSync(migrationsDir)
    .filter((name) => name.endsWith('.sql'))
    .sort();

  let count = 0;
  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
    const apply = db.transaction(() => {
      db.exec(sql);
      db.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)').run(
        file,
        Date.now(),
      );
    });
    apply.immediate();
    count += 1;
  }
  return { applied: count, total: files.length };
}

export function migrateFile({ dbPath, logger, migrationsDir }) {
  const db = openDatabase({ dbPath, logger });
  try {
    return runMigrations(db, migrationsDir);
  } finally {
    closeDatabase(db);
  }
}

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  await import('dotenv/config');
  const { loadConfig } = await import('../config.mjs');
  const { createLogger } = await import('../logger.mjs');
  const { ensureRuntimeDirs } = await import('../util/media-io.mjs');
  const config = loadConfig();
  const logger = createLogger(config);
  await ensureRuntimeDirs(config);
  const result = migrateFile({ dbPath: config.paths.dbPath, logger });
  logger.info(result, 'database migrations complete');
  process.exit(0);
}
