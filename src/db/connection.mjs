import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

export function openDatabase({ dbPath, logger }) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('busy_timeout = 5000');
  db.pragma('foreign_keys = ON');
  db.pragma('temp_store = MEMORY');
  db.pragma('wal_autocheckpoint = 1000');
  db.defaultSafeIntegers(false);
  logger?.debug({ dbPath }, 'database opened');
  return db;
}

const immediateTransactions = new WeakMap();

export function inImmediateTransaction(db, fn) {
  let byFunction = immediateTransactions.get(db);
  if (!byFunction) {
    byFunction = new Map();
    immediateTransactions.set(db, byFunction);
  }
  let transaction = byFunction.get(fn);
  if (!transaction) {
    transaction = db.transaction(fn);
    byFunction.set(fn, transaction);
  }
  return transaction.immediate();
}

export function isDatabaseWritable(db) {
  try {
    db.exec('BEGIN IMMEDIATE');
    db.exec('ROLLBACK');
    return true;
  } catch {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore rollback failures after a failed transaction start
    }
    return false;
  }
}

export function closeDatabase(db) {
  try {
    db.pragma('wal_checkpoint(TRUNCATE)');
  } catch {
    // checkpoint is best effort
  }
  db.close();
}
