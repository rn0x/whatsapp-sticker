import test from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
import { createTestDb } from './helpers/db.mjs';
import { reserveQuota, quotaStatus } from '../src/domain/quota.mjs';

test('quota reservation is atomic under 100 concurrent attempts', { timeout: 60_000 }, async () => {
  const ctx = await createTestDb({ users: ['quota-user@c.us'] });
  try {
    const userId = ctx.users[0].id;
    const limit = 10;
    const workers = 8;
    const attemptsPerWorker = 13;

    const results = await Promise.all(
      Array.from({ length: workers }, () =>
        new Promise((resolve, reject) => {
          const worker = new Worker(new URL('./helpers/quota-worker.mjs', import.meta.url), {
            workerData: {
              dbPath: ctx.config.paths.dbPath,
              userId,
              limit,
              attempts: attemptsPerWorker,
              windowMs: 24 * 60 * 60 * 1000,
            },
          });
          worker.once('message', resolve);
          worker.once('error', reject);
          worker.once('exit', (code) => {
            if (code !== 0) reject(new Error(`quota worker exited with ${code}`));
          });
        }),
      ),
    );

    const successes = results.reduce((sum, result) => sum + result.successes, 0);
    const failures = results.reduce((sum, result) => sum + result.failures, 0);
    const errors = results.flatMap((result) => result.errors);

    assert.deepEqual(errors, [], `unexpected quota errors: ${errors.join(', ')}`);
    assert.equal(successes, limit, 'exactly the configured limit may be reserved');
    assert.equal(failures, workers * attemptsPerWorker - limit);
    assert.equal(results.reduce((sum, r) => sum + r.successes + r.failures, 0), workers * attemptsPerWorker);

    const status = ctx.repos.quota.status(userId, limit);
    assert.equal(status.used, limit);
    assert.equal(status.remaining, 0);
  } finally {
    await ctx.cleanup();
  }
});

test('quota consumption and release update the rolling window', async () => {
  const ctx = await createTestDb({ users: ['quota-user2@c.us'] });
  try {
    const userId = ctx.users[0].id;
    const now = Date.now();
    const first = ctx.repos.quota.reserve({
      userId,
      jobId: 'job-a',
      limit: 2,
      windowMs: 60_000,
      now,
    });
    assert.equal(first.remaining, 1);
    assert.equal(ctx.repos.quota.consume('job-a'), true);
    assert.equal(ctx.repos.quota.status(userId, 2, now).used, 1);

    ctx.repos.quota.reserve({
      userId,
      jobId: 'job-b',
      limit: 2,
      windowMs: 60_000,
      now,
    });
    assert.equal(ctx.repos.quota.release('job-b'), true);
    assert.equal(ctx.repos.quota.status(userId, 2, now).used, 1);

    assert.throws(
      () =>
        ctx.repos.quota.reserve({
          userId,
          jobId: 'job-c',
          limit: 1,
          windowMs: 60_000,
          now,
        }),
      (error) => error.code === 'QUOTA_EXCEEDED' && error.retryAfterMs > 0,
    );
  } finally {
    await ctx.cleanup();
  }
});

test('global admins bypass the daily quota without writing ledger rows', async () => {
  const ctx = await createTestDb({ users: ['15550001111@c.us'] });
  try {
    const userId = ctx.users[0].id;
    for (let index = 0; index < 5; index += 1) {
      const reservation = reserveQuota({
        repos: ctx.repos,
        config: ctx.config,
        userId,
        jobId: `admin-job-${index}`,
        unlimited: true,
      });
      assert.equal(reservation.unlimited, true);
      assert.equal(reservation.remaining, Number.POSITIVE_INFINITY);
    }
    const status = quotaStatus({
      repos: ctx.repos,
      config: ctx.config,
      userId,
      unlimited: true,
    });
    assert.equal(status.unlimited, true);
    assert.equal(ctx.repos.quota.status(userId, ctx.config.quota.defaultLimit).used, 0);
  } finally {
    await ctx.cleanup();
  }
});
