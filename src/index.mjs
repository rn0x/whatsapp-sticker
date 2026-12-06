import 'dotenv/config';
import { loadConfig } from './config.mjs';
import { createLogger } from './logger.mjs';
import { ensureRuntimeDirs, removeFile } from './util/media-io.mjs';
import { openDatabase, closeDatabase } from './db/connection.mjs';
import { runMigrations } from './db/migrate.mjs';
import { createRepositories } from './db/repositories/index.mjs';
import { DurableQueue } from './queue/queue.mjs';
import { Scheduler } from './queue/scheduler.mjs';
import { createJobWorker, createDeadLetterHandler } from './queue/worker.mjs';
import { WhatsAppService } from './whatsapp/client.mjs';
import { createSender } from './whatsapp/sender.mjs';
import { createRouter } from './whatsapp/router.mjs';
import { createAudioStickerService } from './sticker/audio-sticker.mjs';
import { createNsfwService } from './nsfw/service.mjs';
import { expireNsfwReviews, reconcileNsfwPins } from './nsfw/reviews.mjs';
import { Cooldown } from './domain/dedup.mjs';
import {
  createMetrics,
  createHttpApp,
  startHttpServer,
  stopHttpServer,
} from './http/health.mjs';

const startedAt = Date.now();

async function sweepMediaCache({ repos, config, logger }) {
  const now = Date.now();
  try {
    await expireNsfwReviews({ repos, logger, config, now });
    await reconcileNsfwPins({ repos, logger, now, repin: false });
  } catch (error) {
    logger.warn({ err: error.message }, 'NSFW review maintenance failed; continuing');
  }

  const cutoff = now - config.cache.ttlMs;
  const expired = repos.mediaCache.listExpired(cutoff, 500);
  let removed = 0;
  for (const row of expired) {
    await removeFile(row.path);
    repos.mediaCache.delete(row.sha256);
    removed += 1;
  }

  let totals = repos.mediaCache.totals();
  if (totals.bytes > config.cache.maxBytes) {
    const candidates = repos.mediaCache.listExpired(now, 2_000);
    for (const row of candidates) {
      if (totals.bytes <= config.cache.maxBytes) break;
      await removeFile(row.path);
      repos.mediaCache.delete(row.sha256);
      totals = { ...totals, bytes: totals.bytes - row.bytes, n: totals.n - 1 };
      removed += 1;
    }
  }

  const purgedJobs = repos.jobs.purgeFinished(now - 7 * 24 * 60 * 60 * 1000);
  const purgedQuota = repos.quota.cleanup(now);
  const purgedNotices = repos.notices?.cleanup(now - 30 * 24 * 60 * 60 * 1000) ?? 0;
  const purgedSends = repos.sends?.cleanup(now - 7 * 24 * 60 * 60 * 1000) ?? 0;
  if (
    removed > 0 ||
    purgedJobs > 0 ||
    purgedQuota > 0 ||
    purgedNotices > 0 ||
    purgedSends > 0
  ) {
    logger.info(
      {
        media_removed: removed,
        media_bytes: totals.bytes,
        jobs_purged: purgedJobs,
        quota_purged: purgedQuota,
        notices_purged: purgedNotices,
        sends_purged: purgedSends,
      },
      'maintenance sweep complete',
    );
  }
}

async function main() {
  let config;
  try {
    config = loadConfig();
  } catch (error) {
    process.stderr.write(`Configuration error: ${error.message}\n`);
    process.exit(1);
  }

  const logger = createLogger(config);
  logger.info(
    { env: config.env, node: process.version, concurrency: config.queue.concurrency },
    'sticker bot starting',
  );

  await ensureRuntimeDirs(config);

  const db = openDatabase({ dbPath: config.paths.dbPath, logger });
  const migrations = runMigrations(db);
  logger.info(migrations, 'database ready');
  const repos = createRepositories(db);
  repos.mediaCache.resetRefs();

  let nsfwService;
  try {
    nsfwService = await createNsfwService({ config, logger });
  } catch (error) {
    logger.fatal({ err: error.message }, 'failed to initialize the NSFW filter');
    closeDatabase(db);
    process.exit(1);
  }

  try {
    await reconcileNsfwPins({ repos, logger, repin: true });
  } catch (error) {
    logger.warn({ err: error.message }, 'failed to reconcile NSFW review pins; continuing');
  }

  const queue = new DurableQueue({ repos, config, logger });
  const startupNow = Date.now();
  const recovered = repos.jobs.forceExpireLeases(startupNow - 1);
  if (recovered > 0) logger.warn({ jobs: recovered }, 'forced expired leases for restart recovery');
  queue.sweep(startupNow);
  try {
    await sweepMediaCache({ repos, config, logger });
  } catch (error) {
    logger.warn({ err: error.message }, 'startup cache sweep failed; continuing');
  }

  const metrics = createMetrics();
  const service = new WhatsAppService({ config, logger });
  const sender = createSender({ service, config, logger });
  const cooldown = new Cooldown();
  const audioService = createAudioStickerService({
    config,
    logger,
    getClient: () => service.getClient(),
  });
  await audioService.init();
  if (!config.features.audioStickers) {
    logger.info(
      'automatic audio stickers are disabled; explicit #audio still tries the embedded sound-sticker path and reports a clear error when it cannot send',
    );
  }
  if (config.features.audioExperimental) {
    logger.info(
      'embedded sound-sticker bridge is enabled; #audio sends only the sound sticker and never a sticker/voice fallback',
    );
  }

  const worker = createJobWorker({
    service,
    repos,
    queue,
    sender,
    config,
    logger,
    audioService,
    cooldown,
    nsfwService,
  });
  const onDead = createDeadLetterHandler({ repos, config, logger, queue, service });
  const scheduler = new Scheduler({ queue, worker, config, logger, metrics, onDead });
  const router = createRouter({ service, repos, queue, sender, config, logger });
  service.onMessage(router.handleMessage);
  service.onGroupJoin(router.handleGroupJoin);

  let schedulerStarted = false;
  service.onReady(() => {
    // A reconnect can change which internal WhatsApp modules are exposed.
    // Re-probe the experimental bridge instead of keeping stale state.
    audioService.resetBridge?.();
    router
      .warmAdminDirectory?.()
      .then((count) => {
        if (count > 0) logger.info({ admins: count }, 'admin identity directory warmed');
      })
      .catch((error) => {
        logger.debug({ err: error.message }, 'failed to warm admin identity directory');
      });
    if (schedulerStarted) scheduler.resume();
    else {
      schedulerStarted = true;
      scheduler.start();
    }
  });
  service.onDisconnected(() => {
    scheduler.pause();
  });

  const httpApp = createHttpApp({
    config,
    logger,
    db,
    service,
    queue,
    repos,
    metrics,
    nsfw: nsfwService,
    startedAt,
  });
  let httpServer = null;
  try {
    httpServer = await startHttpServer({ app: httpApp, config, logger });
  } catch (error) {
    logger.fatal({ err: error.message }, 'failed to start HTTP server');
    closeDatabase(db);
    process.exit(1);
  }

  const intervals = [];
  intervals.push(
    setInterval(() => {
      try {
        queue.sweep(Date.now());
      } catch (error) {
        logger.error({ err: error.message }, 'periodic lease sweep failed');
      }
    }, config.queue.sweepIntervalMs),
  );
  intervals.push(
    setInterval(() => {
      sweepMediaCache({ repos, config, logger }).catch((error) =>
        logger.error({ err: error.message }, 'periodic cache sweep failed'),
      );
    }, config.cache.sweepIntervalMs),
  );
  for (const timer of intervals) timer.unref?.();

  let shuttingDown = false;
  let shutdownResolver;
  const shutdownComplete = new Promise((resolve) => {
    shutdownResolver = resolve;
  });

  const shutdown = async (code, reason) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.warn({ reason, code }, 'graceful shutdown started');
    const forceTimer = setTimeout(() => {
      logger.fatal('graceful shutdown deadline exceeded; forcing exit');
      process.exit(code);
    }, config.whatsapp.shutdownDeadlineMs + 10_000);
    forceTimer.unref?.();

    for (const timer of intervals) clearInterval(timer);
    try {
      if (schedulerStarted) await scheduler.stop({ deadlineMs: config.whatsapp.shutdownDeadlineMs });
      await nsfwService?.close();
      await service.stop();
      await stopHttpServer(httpServer);
      closeDatabase(db);
      logger.info('graceful shutdown complete');
    } catch (error) {
      logger.error({ err: error.message }, 'error during shutdown');
    } finally {
      clearTimeout(forceTimer);
      shutdownResolver?.();
      process.exit(code);
    }
  };

  service.onFatal((error) => {
    logger.fatal({ err: error.message }, 'fatal WhatsApp client error');
    shutdown(1, 'whatsapp_fatal');
  });

  process.on('unhandledRejection', (reason) => {
    logger.error(
      {
        err: reason instanceof Error ? reason.message : String(reason),
        stack: reason instanceof Error ? reason.stack : null,
      },
      'unhandled rejection',
    );
  });
  process.on('uncaughtException', (error) => {
    logger.fatal({ err: error.message, stack: error.stack }, 'uncaught exception');
    shutdown(1, 'uncaught_exception');
  });
  process.on('SIGINT', () => shutdown(0, 'SIGINT'));
  process.on('SIGTERM', () => shutdown(0, 'SIGTERM'));

  try {
    await service.start();
    logger.info('WhatsApp client connected');
  } catch (error) {
    logger.fatal({ err: error.message }, 'unable to start WhatsApp client');
    await shutdown(1, 'whatsapp_start_failed');
  }

  await shutdownComplete;
}

main().catch((error) => {
  process.stderr.write(`Fatal startup error: ${error?.stack ?? error}\n`);
  process.exit(1);
});
