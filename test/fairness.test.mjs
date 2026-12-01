import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb } from './helpers/db.mjs';

test('one user cannot monopolize the workers', async () => {
  const ctx = await createTestDb({
    overrides: { MAX_INFLIGHT_PER_USER: '1' },
    users: ['heavy@c.us', 'light@c.us'],
    chats: [
      ['heavy-chat@c.us', 'private', 'AUTO'],
      ['light-chat@c.us', 'private', 'AUTO'],
    ],
  });
  try {
    const now = Date.now();
    let heavyJob = null;
    for (let index = 0; index < 200; index += 1) {
      const { job } = ctx.queue.enqueue({
        idempotencyKey: `heavy-${index}`,
        chatWaId: 'heavy-chat@c.us',
        userWaId: 'heavy@c.us',
        type: 'text',
        payload: { text: `heavy ${index}` },
        now: now + index,
      });
      if (index === 0) heavyJob = job;
    }
    const { job: lightJob } = ctx.queue.enqueue({
      idempotencyKey: 'light-0',
      chatWaId: 'light-chat@c.us',
      userWaId: 'light@c.us',
      type: 'text',
      payload: { text: 'light' },
      now: now + 1000,
    });

    const first = ctx.queue.claim('worker-1', now + 2000);
    assert.equal(first.id, heavyJob.id);
    assert.equal(ctx.repos.jobs.runningForUser(ctx.users[0].id), 1);

    const second = ctx.queue.claim('worker-2', now + 2001);
    assert.equal(second.id, lightJob.id, 'the light user must be served while the heavy user is saturated');

    const third = ctx.queue.claim('worker-3', now + 2002);
    assert.equal(third, null, 'the heavy user is at the per-user inflight cap');

    ctx.queue.complete(second.id, 'worker-2', { ok: true }, now + 2003);
    ctx.queue.complete(first.id, 'worker-1', { ok: true }, now + 2004);
    const next = ctx.queue.claim('worker-4', now + 2005);
    assert.equal(next.user_id, ctx.users[0].id, 'the heavy user resumes after finishing a job');
  } finally {
    await ctx.cleanup();
  }
});

test('aging raises the effective priority of old jobs', async () => {
  const ctx = await createTestDb({
    overrides: { MAX_INFLIGHT_PER_USER: '5' },
    users: ['old@c.us', 'new@c.us'],
    chats: [
      ['old-chat@c.us', 'private', 'AUTO'],
      ['new-chat@c.us', 'private', 'AUTO'],
    ],
  });
  try {
    const now = Date.now();
    const oldJob = ctx.queue.enqueue({
      idempotencyKey: 'old',
      chatWaId: 'old-chat@c.us',
      userWaId: 'old@c.us',
      type: 'text',
      payload: { text: 'old' },
      priority: 0,
      now: now - 10 * 60 * 1000,
    }).job;
    ctx.queue.enqueue({
      idempotencyKey: 'new',
      chatWaId: 'new-chat@c.us',
      userWaId: 'new@c.us',
      type: 'text',
      payload: { text: 'new' },
      priority: 5,
      now,
    });
    const claimed = ctx.queue.claim('worker-aging', now);
    assert.equal(claimed.id, oldJob.id, 'aging must eventually outrank newer high-priority work');
  } finally {
    await ctx.cleanup();
  }
});
