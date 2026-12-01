import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb, silentLogger } from './helpers/db.mjs';
import { Scheduler } from '../src/queue/scheduler.mjs';

function waitFor(predicate, { timeoutMs = 3000, intervalMs = 20 } = {}) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const timer = setInterval(() => {
      try {
        if (predicate()) {
          clearInterval(timer);
          resolve();
        } else if (Date.now() - started > timeoutMs) {
          clearInterval(timer);
          reject(new Error('condition not met in time'));
        }
      } catch (error) {
        clearInterval(timer);
        reject(error);
      }
    }, intervalMs);
  });
}

test('graceful shutdown aborts work and leaves no stuck lease', { timeout: 30_000 }, async () => {
  const ctx = await createTestDb({
    overrides: { LEASE_TTL_MS: '5000', HEARTBEAT_INTERVAL_MS: '1000' },
    users: ['shutdown@c.us'],
    chats: [['shutdown-chat@c.us', 'private', 'AUTO']],
  });
  try {
    const { job } = ctx.queue.enqueue({
      idempotencyKey: 'shutdown-job',
      chatWaId: 'shutdown-chat@c.us',
      userWaId: 'shutdown@c.us',
      type: 'text',
      payload: { text: 'never finishes' },
    });

    const scheduler = new Scheduler({
      queue: ctx.queue,
      config: ctx.config,
      logger: silentLogger(),
      metrics: {
        jobsStarted() {},
        jobsSucceeded() {},
        jobsRetried() {},
        jobsDeferred() {},
        jobsDead() {},
      },
      worker: (_job, { signal }) =>
        new Promise((_resolve, reject) => {
          const abort = () => {
            const error = new Error('aborted');
            error.name = 'AbortError';
            reject(error);
          };
          if (signal.aborted) abort();
          else signal.addEventListener('abort', abort, { once: true });
        }),
    });

    scheduler.start();
    await waitFor(() => ctx.repos.jobs.getById(job.id).state === 'running');

    const result = await scheduler.stop({ deadlineMs: 300 });
    assert.ok(result.aborted >= 1);

    const after = ctx.repos.jobs.getById(job.id);
    assert.equal(after.state, 'queued');
    assert.equal(after.lease_owner, null);
    assert.equal(after.lease_expires_at, null);
    assert.equal(after.attempts, 0, 'a graceful release is not a failed attempt');

    const running = ctx.db
      .prepare("SELECT COUNT(*) AS n FROM jobs WHERE state = 'running'")
      .get().n;
    assert.equal(running, 0);
  } finally {
    await ctx.cleanup();
  }
});
