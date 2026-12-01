import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb, silentLogger } from './helpers/db.mjs';
import { createDeadLetterHandler } from '../src/queue/worker.mjs';

test('dead letters enqueue durable admin alerts without recursive alerts', async () => {
  const ctx = await createTestDb({
    overrides: { ADMIN_NUMBERS: '966500000000' },
    users: ['actor@c.us'],
    chats: [['actor-chat@c.us', 'private', 'AUTO']],
  });
  try {
    const onDead = createDeadLetterHandler({
      repos: ctx.repos,
      config: ctx.config,
      logger: silentLogger(),
      queue: ctx.queue,
    });

    const { job } = ctx.queue.enqueue({
      idempotencyKey: 'dead-source',
      chatWaId: 'actor-chat@c.us',
      userWaId: 'actor@c.us',
      type: 'text',
      payload: { text: 'will fail', chatWaId: 'actor-chat@c.us' },
    });

    await onDead(job, new Error('boom'));
    await onDead(job, new Error('boom'));

    const adminWaId = '966500000000@c.us';
    const adminChat = ctx.repos.chats.getByWaId(adminWaId);
    assert.ok(adminChat, 'admin chat is created on first alert');
    const textJobs = ctx.repos.jobs
      .listByChat(adminChat.id, 20)
      .filter((row) => row.type === 'text');
    assert.equal(textJobs.length, 1, 'the alert is queued once thanks to idempotency');

    const payload = JSON.parse(textJobs[0].payload_json);
    assert.match(payload.text, /مهمة ميتة/);
    assert.match(payload.text, /boom/);
    assert.equal(payload.adminAlert, true);

    await onDead(textJobs[0], new Error('alert delivery failed'));
    const afterAlertFailure = ctx.repos.jobs
      .listByChat(adminChat.id, 20)
      .filter((row) => row.type === 'text');
    assert.equal(afterAlertFailure.length, 1, 'an alert failure must not create another alert');
  } finally {
    await ctx.cleanup();
  }
});
