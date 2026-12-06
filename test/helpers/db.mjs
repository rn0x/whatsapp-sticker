import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../../src/config.mjs';
import { openDatabase, closeDatabase } from '../../src/db/connection.mjs';
import { runMigrations } from '../../src/db/migrate.mjs';
import { createRepositories } from '../../src/db/repositories/index.mjs';
import { DurableQueue } from '../../src/queue/queue.mjs';

const baseTemp = process.env.STICKER_TEST_DIR || path.join(os.tmpdir(), 'opencode', 'sticker-tests');

export async function makeTempDir(prefix = 'case') {
  await fs.mkdir(baseTemp, { recursive: true });
  return fs.mkdtemp(path.join(baseTemp, `${prefix}-`));
}

export function testConfig(dir, overrides = {}) {
  const env = {
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    LOG_PRETTY: 'false',
    DATA_DIR: dir,
    DB_PATH: path.join(dir, 'bot.sqlite'),
    MEDIA_DIR: path.join(dir, 'media'),
    TMP_DIR: path.join(dir, 'tmp'),
    AUTH_DATA_PATH: path.join(dir, 'auth'),
    ENABLE_HTTP: 'false',
    NSFW_FILTER_ENABLED: 'false',
    WORKER_CONCURRENCY: '1',
    MAX_INFLIGHT_PER_USER: '1',
    LEASE_TTL_MS: '5000',
    HEARTBEAT_INTERVAL_MS: '1000',
    JOB_TIMEOUT_MS: '5000',
    DEFAULT_DAILY_QUOTA: '30',
    RL_USER_PER_MIN: '1000',
    RL_USER_BURST: '1000',
    RL_GROUP_PER_MIN: '1000',
    RL_GROUP_BURST: '1000',
    RL_GLOBAL_PER_MIN: '1000',
    RL_GLOBAL_BURST: '1000',
    HUMANIZE_SENDS: 'false',
    ...overrides,
  };
  return loadConfig(env);
}

export async function createTestDb({ overrides = {}, users = ['user1@c.us'], chats = [] } = {}) {
  const dir = await makeTempDir();
  const config = testConfig(dir, overrides);
  await fs.mkdir(config.paths.mediaDir, { recursive: true });
  await fs.mkdir(config.paths.tmpDir, { recursive: true });
  const db = openDatabase({ dbPath: config.paths.dbPath });
  runMigrations(db);
  const repos = createRepositories(db);
  const createdUsers = users.map((waId) => repos.users.upsert(waId));
  // The third tuple element is kept for backwards compatibility; the bot is
  // command-only and no longer stores a per-chat mode.
  const createdChats = chats.map(([waId, type]) => repos.chats.upsert(waId, type));
  const queue = new DurableQueue({ repos, config, logger: silentLogger() });
  return {
    dir,
    config,
    db,
    repos,
    queue,
    users: createdUsers,
    chats: createdChats,
    async cleanup() {
      closeDatabase(db);
      await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    },
  };
}

export function silentLogger() {
  const noop = () => {};
  const logger = {
    fatal: noop,
    error: noop,
    warn: noop,
    info: noop,
    debug: noop,
    trace: noop,
    child() {
      return logger;
    },
  };
  return logger;
}

export const PNG_1X1_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z3n0AAAAASUVORK5CYII=';
