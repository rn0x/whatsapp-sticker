import express from 'express';
import { isDatabaseWritable } from '../db/connection.mjs';

export function createMetrics() {
  const counters = {
    jobsStarted: 0,
    jobsSucceeded: 0,
    jobsRetried: 0,
    jobsDeferred: 0,
    jobsDead: 0,
    totalDurationMs: 0,
  };
  return {
    counters,
    jobsStarted() {
      counters.jobsStarted += 1;
    },
    jobsSucceeded(durationMs = 0) {
      counters.jobsSucceeded += 1;
      counters.totalDurationMs += Number(durationMs) || 0;
    },
    jobsRetried() {
      counters.jobsRetried += 1;
    },
    jobsDeferred() {
      counters.jobsDeferred += 1;
    },
    jobsDead() {
      counters.jobsDead += 1;
    },
  };
}

function escapeLabel(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
}

function metricLine(name, value, labels = {}) {
  const entries = Object.entries(labels);
  const labelText =
    entries.length > 0
      ? `{${entries.map(([key, label]) => `${key}="${escapeLabel(label)}"`).join(',')}}`
      : '';
  return `${name}${labelText} ${Number.isFinite(Number(value)) ? Number(value) : 0}`;
}

export function createHttpApp({ config, logger, db, service, queue, repos, metrics, nsfw, startedAt }) {
  const app = express();
  app.disable('x-powered-by');

  app.get('/healthz', (_req, res) => {
    res.status(200).json({
      status: 'ok',
      uptime_s: Math.floor((Date.now() - startedAt) / 1000),
      pid: process.pid,
    });
  });

  app.get('/readyz', (_req, res) => {
    const dbWritable = isDatabaseWritable(db);
    const whatsappReady = service.isReady();
    const nsfwReady = nsfw ? nsfw.isReady() : true;
    const ready = dbWritable && whatsappReady && nsfwReady;
    res.status(ready ? 200 : 503).json({
      status: ready ? 'ready' : 'not_ready',
      checks: {
        database_writable: dbWritable,
        whatsapp_connected: whatsappReady,
        nsfw_model_ready: nsfwReady,
      },
      uptime_s: Math.floor((Date.now() - startedAt) / 1000),
    });
  });

  app.get('/metrics', (_req, res) => {
    const stats = queue.stats();
    const quota = repos.quota.totals();
    const media = repos.mediaCache.totals();
    const counters = metrics.counters;
    const avgDuration =
      counters.jobsSucceeded > 0 ? counters.totalDurationMs / counters.jobsSucceeded : 0;
    const lines = [
      '# HELP sticker_bot_up Process liveness indicator.',
      '# TYPE sticker_bot_up gauge',
      metricLine('sticker_bot_up', 1),
      '# HELP sticker_bot_ready WhatsApp and SQLite readiness.',
      '# TYPE sticker_bot_ready gauge',
      metricLine('sticker_bot_ready', service.isReady() ? 1 : 0),
      '# HELP sticker_bot_jobs Jobs by durable state.',
      '# TYPE sticker_bot_jobs gauge',
    ];
    for (const state of ['queued', 'running', 'retrying', 'succeeded', 'dead']) {
      lines.push(metricLine('sticker_bot_jobs', stats[state] ?? 0, { state }));
    }
    lines.push(
      '# HELP sticker_bot_jobs_started_total Jobs started in this process.',
      '# TYPE sticker_bot_jobs_started_total counter',
      metricLine('sticker_bot_jobs_started_total', counters.jobsStarted),
      '# HELP sticker_bot_jobs_succeeded_total Jobs succeeded in this process.',
      '# TYPE sticker_bot_jobs_succeeded_total counter',
      metricLine('sticker_bot_jobs_succeeded_total', counters.jobsSucceeded),
      '# HELP sticker_bot_retries_total Job retries scheduled in this process.',
      '# TYPE sticker_bot_retries_total counter',
      metricLine('sticker_bot_retries_total', counters.jobsRetried),
      '# HELP sticker_bot_deferrals_total Jobs deferred by quota/rate limits.',
      '# TYPE sticker_bot_deferrals_total counter',
      metricLine('sticker_bot_deferrals_total', counters.jobsDeferred),
      '# HELP sticker_bot_dead_total Jobs moved to the dead letter state.',
      '# TYPE sticker_bot_dead_total counter',
      metricLine('sticker_bot_dead_total', counters.jobsDead),
      '# HELP sticker_bot_job_duration_ms_average Average successful job duration.',
      '# TYPE sticker_bot_job_duration_ms_average gauge',
      metricLine('sticker_bot_job_duration_ms_average', avgDuration.toFixed(2)),
      '# HELP sticker_bot_quota_entries Active quota ledger entries.',
      '# TYPE sticker_bot_quota_entries gauge',
      metricLine('sticker_bot_quota_entries', quota.reserved, { kind: 'reserved' }),
      metricLine('sticker_bot_quota_entries', quota.consumed, { kind: 'consumed' }),
      '# HELP sticker_bot_media_cache_bytes Media cache size in bytes.',
      '# TYPE sticker_bot_media_cache_bytes gauge',
      metricLine('sticker_bot_media_cache_bytes', media.bytes),
      '# HELP sticker_bot_media_cache_files Media cache file count.',
      '# TYPE sticker_bot_media_cache_files gauge',
      metricLine('sticker_bot_media_cache_files', media.n),
      '# HELP sticker_bot_nsfw_reviews_pending NSFW reviews awaiting an admin decision.',
      '# TYPE sticker_bot_nsfw_reviews_pending gauge',
      metricLine('sticker_bot_nsfw_reviews_pending', repos.nsfwReviews.countPending()),
      '# HELP sticker_bot_nsfw_filter_ready NSFW classifier readiness.',
      '# TYPE sticker_bot_nsfw_filter_ready gauge',
      metricLine('sticker_bot_nsfw_filter_ready', nsfw?.isReady?.() ? 1 : 0),
      '# HELP sticker_bot_uptime_seconds Process uptime.',
      '# TYPE sticker_bot_uptime_seconds gauge',
      metricLine('sticker_bot_uptime_seconds', Math.floor((Date.now() - startedAt) / 1000)),
    );
    res.type('text/plain; version=0.0.4').send(`${lines.join('\n')}\n`);
  });

  app.use((_req, res) => {
    res.status(404).json({ error: 'not_found' });
  });

  app.use((error, _req, res, _next) => {
    logger.error({ err: error.message }, 'http handler error');
    res.status(500).json({ error: 'internal_error' });
  });

  return app;
}

export function startHttpServer({ app, config, logger }) {
  if (!config.http.enabled) {
    logger.info('HTTP server disabled');
    return null;
  }
  return new Promise((resolve, reject) => {
    const server = app.listen(config.http.port, config.http.host, () => {
      logger.info(
        { host: config.http.host, port: config.http.port },
        'HTTP health server listening',
      );
      resolve(server);
    });
    server.on('error', reject);
  });
}

export function stopHttpServer(server) {
  if (!server) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      server.closeAllConnections?.();
      resolve();
    }, 5_000);
    timer.unref?.();
    server.close(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}
