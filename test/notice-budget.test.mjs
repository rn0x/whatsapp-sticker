import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb, silentLogger } from './helpers/db.mjs';
import { claimNotice } from '../src/domain/notices.mjs';
import { QuotaExceededError } from '../src/util/errors.mjs';
import { createDeadLetterHandler } from '../src/queue/worker.mjs';

test('quota notices are capped at three per user/window', async () => {
  const ctx = await createTestDb({ users: ['notice@c.us'] });
  try {
    const userId = ctx.users[0].id;
    const now = Date.now();
    assert.equal(claimNotice({ repos: ctx.repos, config: ctx.config, userId, kind: 'quota', now }).allowed, true);
    assert.equal(claimNotice({ repos: ctx.repos, config: ctx.config, userId, kind: 'quota', now }).allowed, true);
    assert.equal(claimNotice({ repos: ctx.repos, config: ctx.config, userId, kind: 'quota', now }).allowed, true);

    const fourth = claimNotice({ repos: ctx.repos, config: ctx.config, userId, kind: 'quota', now });
    assert.equal(fourth.allowed, false);
    assert.ok(fourth.retryAfterMs > 0);

    const nextWindow = now + ctx.config.quota.windowMs + 1;
    assert.equal(
      claimNotice({ repos: ctx.repos, config: ctx.config, userId, kind: 'quota', now: nextWindow }).allowed,
      true,
      'the budget resets in the next window',
    );
  } finally {
    await ctx.cleanup();
  }
});

test('five quota-dead media jobs produce at most three user notices', async () => {
  const ctx = await createTestDb({
    users: ['quota-spam@c.us'],
    chats: [['quota-spam-chat@c.us', 'private', 'AUTO']],
  });
  try {
    const onDead = createDeadLetterHandler({
      repos: ctx.repos,
      config: ctx.config,
      logger: silentLogger(),
      queue: ctx.queue,
    });
    const now = Date.now();

    for (let index = 0; index < 5; index += 1) {
      const { job } = ctx.queue.enqueue({
        idempotencyKey: `quota-spam-${index}`,
        chatWaId: 'quota-spam-chat@c.us',
        userWaId: 'quota-spam@c.us',
        type: 'sticker',
        payload: {
          sourceKind: 'visual',
          chatWaId: 'quota-spam-chat@c.us',
          userWaId: 'quota-spam@c.us',
        },
        now,
      });
      const claimed = ctx.queue.claim(`quota-spam-worker-${index}`, now);
      assert.equal(claimed.id, job.id);
      const outcome = ctx.queue.fail(
        claimed,
        `quota-spam-worker-${index}`,
        new QuotaExceededError(60_000),
        now,
      );
      assert.equal(outcome.action, 'dead');
      await onDead(ctx.repos.jobs.getById(job.id), new QuotaExceededError(60_000));
    }

    const chat = ctx.repos.chats.getByWaId('quota-spam-chat@c.us');
    const notices = ctx.repos.jobs
      .listByChat(chat.id, 50)
      .filter((job) => job.type === 'text');
    assert.equal(notices.length, 3, 'quota notice budget caps the replies at three');
  } finally {
    await ctx.cleanup();
  }
});

test('an exhausted quota drops the job instead of deferring it forever', async () => {
  const ctx = await createTestDb({
    users: ['quota-dead@c.us'],
    chats: [['quota-dead-chat@c.us', 'private', 'AUTO']],
  });
  try {
    const now = Date.now();
    const { job } = ctx.queue.enqueue({
      idempotencyKey: 'quota-dead-job',
      chatWaId: 'quota-dead-chat@c.us',
      userWaId: 'quota-dead@c.us',
      type: 'text',
      payload: { text: 'hello' },
      now,
    });
    const claimed = ctx.queue.claim('quota-worker', now);
    assert.equal(claimed.id, job.id);

    const outcome = ctx.queue.fail(
      claimed,
      'quota-worker',
      new QuotaExceededError(5 * 60_000),
      now,
    );
    assert.equal(outcome.action, 'dead');
    assert.equal(ctx.repos.jobs.getById(job.id).state, 'dead');
    assert.equal(ctx.repos.jobs.getById(job.id).available_at <= now, true);
  } finally {
    await ctx.cleanup();
  }
});
