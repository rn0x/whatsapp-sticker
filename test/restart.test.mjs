import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb } from './helpers/db.mjs';

test('a crashed running job is recovered and completed exactly once', async () => {
  const ctx = await createTestDb({
    users: ['restart-user@c.us'],
    chats: [['restart-chat@c.us', 'private', 'AUTO']],
  });
  try {
    const now = Date.now();
    const { job } = ctx.queue.enqueue({
      idempotencyKey: 'restart-job-1',
      chatWaId: 'restart-chat@c.us',
      userWaId: 'restart-user@c.us',
      type: 'text',
      payload: { text: 'hello' },
      now,
    });

    const claimed = ctx.queue.claim('worker-a', now);
    assert.equal(claimed.id, job.id);
    assert.equal(claimed.state, 'running');

    const sweep = ctx.queue.sweep(now + 10_000);
    assert.equal(sweep.recovered, 1);
    assert.equal(sweep.dead, 0);

    const recovered = ctx.repos.jobs.getById(job.id);
    assert.equal(recovered.state, 'queued');
    assert.equal(recovered.attempts, 1);
    assert.equal(recovered.lease_owner, null);
    assert.equal(recovered.lease_expires_at, null);

    const reclaimed = ctx.queue.claim('worker-b', now + 10_001);
    assert.equal(reclaimed.id, job.id);
    assert.equal(reclaimed.state, 'running');

    const completed = ctx.queue.complete(job.id, 'worker-b', { ok: true }, now + 10_002);
    assert.equal(completed.state, 'succeeded');
    assert.equal(completed.attempts, 1);

    const duplicate = ctx.queue.complete(job.id, 'worker-b', { ok: true }, now + 10_003);
    assert.equal(duplicate, null, 'a succeeded job cannot be completed twice');

    const claimAgain = ctx.queue.claim('worker-c', now + 10_004);
    assert.equal(claimAgain, null, 'a succeeded job is not claimable again');
  } finally {
    await ctx.cleanup();
  }
});
