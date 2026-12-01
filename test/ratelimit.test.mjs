import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb } from './helpers/db.mjs';
import { enforceRateLimit } from '../src/domain/ratelimit.mjs';
import { RateLimitedError } from '../src/util/errors.mjs';

test('token buckets reject with retry_after and defer instead of dropping work', async () => {
  const ctx = await createTestDb({
    overrides: { RL_USER_PER_MIN: '60', RL_USER_BURST: '2' },
    users: ['rate@c.us'],
    chats: [['rate-chat@c.us', 'private', 'AUTO']],
  });
  try {
    const user = ctx.users[0];
    const chat = ctx.chats[0];
    const now = Date.now();

    enforceRateLimit({ repos: ctx.repos, config: ctx.config, userId: user.id, chatId: chat.id, isGroup: false, now });
    enforceRateLimit({ repos: ctx.repos, config: ctx.config, userId: user.id, chatId: chat.id, isGroup: false, now });

    let rejected = null;
    try {
      enforceRateLimit({ repos: ctx.repos, config: ctx.config, userId: user.id, chatId: chat.id, isGroup: false, now });
    } catch (error) {
      rejected = error;
    }
    assert.ok(rejected instanceof RateLimitedError);
    assert.ok(rejected.retryAfterMs > 0);
    assert.equal(rejected.meta.scope, 'user');

    const { job } = ctx.queue.enqueue({
      idempotencyKey: 'rate-job',
      chatWaId: 'rate-chat@c.us',
      userWaId: 'rate@c.us',
      type: 'text',
      payload: { text: 'hello' },
      now,
    });
    const claimed = ctx.queue.claim('rate-worker', now);
    assert.equal(claimed.id, job.id);

    const outcome = ctx.queue.fail(claimed, 'rate-worker', rejected, now);
    assert.equal(outcome.action, 'deferred');
    const deferred = ctx.repos.jobs.getById(job.id);
    assert.equal(deferred.state, 'queued');
    assert.equal(deferred.attempts, 0, 'rate limiting must not burn a retry attempt');
    assert.ok(deferred.available_at > now);

    assert.equal(ctx.queue.claim('rate-worker', now), null);
    const later = ctx.queue.claim('rate-worker', deferred.available_at + 1);
    assert.equal(later.id, job.id, 'the deferred job is still present and claimable later');
  } finally {
    await ctx.cleanup();
  }
});
