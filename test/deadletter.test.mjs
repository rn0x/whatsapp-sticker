import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb, silentLogger } from './helpers/db.mjs';
import { createDeadLetterHandler } from '../src/queue/worker.mjs';
import { TransientError } from '../src/util/errors.mjs';

test('dead media jobs notify the user once, even when no admin is configured', async () => {
  const ctx = await createTestDb({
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
    const chat = ctx.repos.chats.getByWaId('actor-chat@c.us');
    const { job } = ctx.queue.enqueue({
      idempotencyKey: 'dead-audio-source',
      chatWaId: 'actor-chat@c.us',
      userWaId: 'actor@c.us',
      type: 'ingest',
      payload: {
        kind: 'video_audio',
        chatWaId: 'actor-chat@c.us',
        userWaId: 'actor@c.us',
        quotedMessageId: 'command-id',
      },
    });

    const error = new TransientError('download failed', {
      expose: true,
      userMessage: 'تعذّر تنزيل الفيديو. أعد إرساله ثم ردّ عليه #audio.',
    });
    await onDead(job, error);
    await onDead(job, error);

    const textJobs = ctx.repos.jobs
      .listByChat(chat.id, 20)
      .filter((row) => row.type === 'text');
    assert.equal(textJobs.length, 1, 'the user notice is queued once');
    const payload = JSON.parse(textJobs[0].payload_json);
    assert.equal(payload.text, error.userMessage);
    assert.equal(payload.quotedMessageId, 'command-id');
  } finally {
    await ctx.cleanup();
  }
});

test('dead audio jobs without a user-facing error still explain what to do', async () => {
  const ctx = await createTestDb({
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
    const chat = ctx.repos.chats.getByWaId('actor-chat@c.us');
    const { job } = ctx.queue.enqueue({
      idempotencyKey: 'dead-audio-sticker',
      chatWaId: 'actor-chat@c.us',
      userWaId: 'actor@c.us',
      type: 'audio_sticker',
      payload: {
        sourceKind: 'video_audio',
        chatWaId: 'actor-chat@c.us',
        userWaId: 'actor@c.us',
      },
    });

    await onDead(job, new TransientError('send failed'));

    const textJobs = ctx.repos.jobs
      .listByChat(chat.id, 20)
      .filter((row) => row.type === 'text');
    assert.equal(textJobs.length, 1);
    assert.match(JSON.parse(textJobs[0].payload_json).text, /الملصق الصوتي/);
  } finally {
    await ctx.cleanup();
  }
});

test('a failed NSFW preview queues one text fallback for the admin', async () => {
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
    const adminWaId = '966500000000@c.us';
    ctx.repos.users.upsert(adminWaId);
    const adminChat = ctx.repos.chats.upsert(adminWaId, 'private', 'AUTO');
    const { job } = ctx.queue.enqueue({
      idempotencyKey: 'dead-nsfw-preview',
      chatWaId: adminWaId,
      userWaId: adminWaId,
      type: 'nsfw_preview',
      payload: {
        adminAlert: true,
        adminNumber: '966500000000',
        nsfwReviewId: 'review-1',
        fallbackText: 'المعرف: abc123\nللموافقة: #nsfw approve abc123',
        chatWaId: adminWaId,
        userWaId: adminWaId,
      },
    });

    await onDead(job, new Error('preview too large'));
    await onDead(job, new Error('preview too large'));

    const textJobs = ctx.repos.jobs
      .listByChat(adminChat.id, 20)
      .filter((row) => row.type === 'text');
    assert.equal(textJobs.length, 1, 'only one fallback is queued');
    const payload = JSON.parse(textJobs[0].payload_json);
    assert.match(payload.text, /#nsfw approve abc123/);
    assert.equal(payload.adminAlert, true);
  } finally {
    await ctx.cleanup();
  }
});

test('the internal dead-letter alert is not sent into the requester admin DM', async () => {
  const adminWaId = '966500000000@c.us';
  const ctx = await createTestDb({
    overrides: { ADMIN_NUMBERS: '966500000000' },
    users: [adminWaId],
    chats: [[adminWaId, 'private', 'AUTO']],
  });
  try {
    const onDead = createDeadLetterHandler({
      repos: ctx.repos,
      config: ctx.config,
      logger: silentLogger(),
      queue: ctx.queue,
    });
    const { job } = ctx.queue.enqueue({
      idempotencyKey: 'dead-same-admin-chat',
      chatWaId: adminWaId,
      userWaId: adminWaId,
      type: 'sticker',
      payload: {
        sourceKind: 'visual',
        chatWaId: adminWaId,
        userWaId: adminWaId,
      },
    });

    await onDead(job, new Error('boom'));

    const chat = ctx.repos.chats.getByWaId(adminWaId);
    const texts = ctx.repos.jobs
      .listByChat(chat.id, 20)
      .filter((row) => row.type === 'text')
      .map((row) => JSON.parse(row.payload_json).text);
    assert.equal(texts.length, 1, 'only the friendly user error is delivered');
    assert.doesNotMatch(texts[0], /مهمة ميتة/);
  } finally {
    await ctx.cleanup();
  }
});

test('a LID private chat is resolved so the admin does not get an internal alert', async () => {
  const lid = '241386204991557@lid';
  const adminWaId = '966500000000@c.us';
  const ctx = await createTestDb({
    overrides: { ADMIN_NUMBERS: '966500000000' },
    users: [lid],
    chats: [[lid, 'private', 'AUTO']],
  });
  try {
    const service = {
      getClient: () => ({
        async getContactLidAndPhone() {
          return [{ lid, pn: adminWaId }];
        },
      }),
    };
    const onDead = createDeadLetterHandler({
      repos: ctx.repos,
      config: ctx.config,
      logger: silentLogger(),
      queue: ctx.queue,
      service,
    });
    const { job } = ctx.queue.enqueue({
      idempotencyKey: 'dead-lid-admin-chat',
      chatWaId: lid,
      userWaId: lid,
      type: 'sticker',
      payload: {
        sourceKind: 'visual',
        chatWaId: lid,
        userWaId: lid,
      },
    });

    await onDead(job, new Error('bridge unavailable'));

    const chat = ctx.repos.chats.getByWaId(lid);
    const texts = ctx.repos.jobs
      .listByChat(chat.id, 20)
      .filter((row) => row.type === 'text')
      .map((row) => JSON.parse(row.payload_json).text);
    assert.equal(texts.length, 1, 'the LID requester gets only the friendly error');
    assert.doesNotMatch(texts[0], /مهمة ميتة/);
  } finally {
    await ctx.cleanup();
  }
});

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
