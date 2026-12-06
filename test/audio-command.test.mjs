import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb, silentLogger } from './helpers/db.mjs';
import { audioCommand } from '../src/commands/audio.mjs';
import { resetAudioRequests } from '../src/domain/audio-requests.mjs';
import { resetMediaCommandClaims } from '../src/domain/command-claims.mjs';

beforeEach(() => {
  resetAudioRequests();
  resetMediaCommandClaims();
});

function commandContext(ctx, message, quotedMessage = null) {
  const chat = ctx.repos.chats.getByWaId('audio-chat@c.us');
  return {
    message,
    quotedMessage,
    command: { name: 'audio' },
    user: ctx.repos.users.getByWaId('audio-chat@c.us'),
    chat,
    chatWaId: 'audio-chat@c.us',
    userWaId: 'audio-chat@c.us',
    isGroup: false,
    isGroupAdmin: false,
    isGlobalAdmin: false,
    service: {},
    repos: ctx.repos,
    queue: ctx.queue,
    sender: {},
    config: ctx.config,
    logger: silentLogger(),
    version: '1.0.0',
  };
}

function mediaMessage({ id, type, hasMedia = true, body = '#audio' }) {
  return {
    id: { _serialized: id },
    from: 'audio-chat@c.us',
    author: 'audio-chat@c.us',
    body,
    type,
    hasMedia,
    isGif: false,
    isStatus: false,
    fromMe: false,
    hasQuotedMsg: false,
    mentionedIds: [],
    timestamp: 1,
  };
}

test('#audio queues a video for video-audio conversion', async () => {
  const ctx = await createTestDb({
    users: ['audio-chat@c.us'],
    chats: [['audio-chat@c.us', 'private', 'AUTO']],
  });
  try {
    const message = mediaMessage({ id: 'audio-command-1', type: 'video' });
    const result = await audioCommand(commandContext(ctx, message));
    assert.equal(result.queued, true);

    const chat = ctx.repos.chats.getByWaId('audio-chat@c.us');
    const jobs = ctx.repos.jobs.listByChat(chat.id, 20);
    const ingest = jobs.find((job) => job.type === 'ingest');
    assert.ok(ingest);
    const payload = JSON.parse(ingest.payload_json);
    assert.equal(payload.kind, 'video_audio');
    assert.equal(payload.explicitAudio, true);
    assert.equal(payload.sourceMessageId, 'audio-command-1');
    assert.equal(payload.requestMessageId, 'audio-command-1');

    const ack = jobs
      .filter((job) => job.type === 'text')
      .map((job) => JSON.parse(job.payload_json))
      .find((item) => item.text.includes('استلمت طلب الملصق الصوتي'));
    assert.ok(ack, 'private commands should acknowledge the request immediately');
  } finally {
    await ctx.cleanup();
  }
});

test('a double-tapped #audio command creates one job and one acknowledgement', async () => {
  const ctx = await createTestDb({
    users: ['audio-chat@c.us'],
    chats: [['audio-chat@c.us', 'private', 'AUTO']],
  });
  try {
    const message = mediaMessage({ id: 'audio-duplicate-source-1', type: 'video' });
    const first = await audioCommand(commandContext(ctx, message));
    const second = await audioCommand(commandContext(ctx, message));
    assert.equal(first.queued, true);
    assert.equal(second.queued, false);
    assert.equal(second.duplicate, true);

    const chat = ctx.repos.chats.getByWaId('audio-chat@c.us');
    const jobs = ctx.repos.jobs.listByChat(chat.id, 20);
    assert.equal(jobs.filter((job) => job.type === 'ingest').length, 1);
    const acks = jobs
      .filter((job) => job.type === 'text')
      .map((job) => JSON.parse(job.payload_json))
      .filter((item) => item.text.includes('استلمت طلب الملصق الصوتي'));
    assert.equal(acks.length, 1, 'duplicate commands must not produce duplicate acknowledgements');
  } finally {
    await ctx.cleanup();
  }
});

test('two #audio commands targeting the same video create one job', async () => {
  const ctx = await createTestDb({
    users: ['audio-chat@c.us'],
    chats: [['audio-chat@c.us', 'private', 'AUTO']],
  });
  try {
    resetAudioRequests();
    const firstCommand = mediaMessage({ id: 'audio-same-source-cmd-1', type: 'chat', hasMedia: false });
    const secondCommand = mediaMessage({ id: 'audio-same-source-cmd-2', type: 'chat', hasMedia: false });
    const quoted = mediaMessage({ id: 'audio-same-source-video', type: 'video' });

    const first = await audioCommand(commandContext(ctx, firstCommand, quoted));
    const second = await audioCommand(commandContext(ctx, secondCommand, quoted));
    assert.equal(first.queued, true);
    assert.equal(second.queued, false);
    assert.equal(second.duplicate, true);

    const chat = ctx.repos.chats.getByWaId('audio-chat@c.us');
    const jobs = ctx.repos.jobs.listByChat(chat.id, 20);
    assert.equal(jobs.filter((job) => job.type === 'ingest').length, 1);
    const acks = jobs
      .filter((job) => job.type === 'text')
      .map((job) => JSON.parse(job.payload_json))
      .filter((item) => item.text.includes('استلمت طلب الملصق الصوتي'));
    assert.equal(acks.length, 1);
  } finally {
    await ctx.cleanup();
  }
});

test('an album-like burst of #audio captions is collapsed into one job and one ack', async () => {
  const ctx = await createTestDb({
    users: ['audio-chat@c.us'],
    chats: [['audio-chat@c.us', 'private', 'AUTO']],
  });
  try {
    resetAudioRequests();
    const first = await audioCommand(
      commandContext(ctx, mediaMessage({ id: 'audio-different-source-1', type: 'video' })),
    );
    const second = await audioCommand(
      commandContext(ctx, mediaMessage({ id: 'audio-different-source-2', type: 'video' })),
    );
    assert.equal(first.queued, true);
    assert.equal(second.queued, false);
    assert.equal(second.duplicate, true);

    const chat = ctx.repos.chats.getByWaId('audio-chat@c.us');
    const jobs = ctx.repos.jobs.listByChat(chat.id, 20);
    assert.equal(
      jobs.filter((job) => job.type === 'ingest').length,
      1,
      'one album/command burst must create one ingest job',
    );
    const acks = jobs
      .filter((job) => job.type === 'text')
      .map((job) => JSON.parse(job.payload_json))
      .filter((item) => item.text.includes('استلمت طلب الملصق الصوتي'));
    assert.equal(acks.length, 1, 'the acknowledgement is throttled');
  } finally {
    await ctx.cleanup();
  }
});

test('#audio accepts a video document', async () => {
  const ctx = await createTestDb({
    users: ['audio-chat@c.us'],
    chats: [['audio-chat@c.us', 'private', 'AUTO']],
  });
  try {
    const message = mediaMessage({ id: 'audio-document-video', type: 'document' });
    message.mimetype = 'video/mp4';
    message.filename = 'clip.mp4';
    const result = await audioCommand(commandContext(ctx, message));
    assert.equal(result.queued, true);

    const chat = ctx.repos.chats.getByWaId('audio-chat@c.us');
    const ingest = ctx.repos.jobs
      .listByChat(chat.id, 20)
      .find((job) => job.type === 'ingest');
    assert.ok(ingest);
    assert.equal(JSON.parse(ingest.payload_json).kind, 'video_audio');
  } finally {
    await ctx.cleanup();
  }
});

test('#audio accepts an audio document', async () => {
  const ctx = await createTestDb({
    users: ['audio-chat@c.us'],
    chats: [['audio-chat@c.us', 'private', 'AUTO']],
  });
  try {
    const message = mediaMessage({ id: 'audio-document-voice', type: 'document' });
    message.filename = 'voice.ogg';
    const result = await audioCommand(commandContext(ctx, message));
    assert.equal(result.queued, true);

    const chat = ctx.repos.chats.getByWaId('audio-chat@c.us');
    const ingest = ctx.repos.jobs
      .listByChat(chat.id, 20)
      .find((job) => job.type === 'ingest');
    assert.ok(ingest);
    assert.equal(JSON.parse(ingest.payload_json).kind, 'audio');
  } finally {
    await ctx.cleanup();
  }
});

test('#audio can target a quoted voice note', async () => {
  const ctx = await createTestDb({
    users: ['audio-chat@c.us'],
    chats: [['audio-chat@c.us', 'private', 'AUTO']],
  });
  try {
    const command = mediaMessage({ id: 'audio-command-2', type: 'chat', hasMedia: false });
    const quoted = mediaMessage({ id: 'quoted-voice-2', type: 'ptt' });
    const result = await audioCommand(commandContext(ctx, command, quoted));
    assert.equal(result.queued, true);

    const chat = ctx.repos.chats.getByWaId('audio-chat@c.us');
    const jobs = ctx.repos.jobs.listByChat(chat.id, 20);
    const ingest = jobs.find((job) => job.type === 'ingest');
    assert.ok(ingest);
    const payload = JSON.parse(ingest.payload_json);
    assert.equal(payload.kind, 'audio');
    assert.equal(payload.explicitAudio, true);
    assert.equal(payload.sourceMessageId, 'quoted-voice-2');
    assert.equal(payload.requestMessageId, 'audio-command-2');
  } finally {
    await ctx.cleanup();
  }
});

test('#audio can target a quoted voice note even when the quoted model omits hasMedia', async () => {
  const ctx = await createTestDb({
    users: ['audio-chat@c.us'],
    chats: [['audio-chat@c.us', 'private', 'AUTO']],
  });
  try {
    const command = mediaMessage({ id: 'audio-command-4', type: 'chat', hasMedia: false });
    // WhatsApp Web's quoted-message model may not expose directPath. The
    // worker re-fetches the source by id, so the command must still queue it.
    const quoted = mediaMessage({ id: 'quoted-voice-4', type: 'ptt', hasMedia: false });
    const result = await audioCommand(commandContext(ctx, command, quoted));
    assert.equal(result.queued, true);

    const chat = ctx.repos.chats.getByWaId('audio-chat@c.us');
    const jobs = ctx.repos.jobs.listByChat(chat.id, 20);
    const ingest = jobs.find((job) => job.type === 'ingest');
    assert.ok(ingest);
    const payload = JSON.parse(ingest.payload_json);
    assert.equal(payload.kind, 'audio');
    assert.equal(payload.explicitAudio, true);
    assert.equal(payload.sourceMessageId, 'quoted-voice-4');
    assert.equal(payload.requestMessageId, 'audio-command-4');
  } finally {
    await ctx.cleanup();
  }
});

test('#audio explains that images and stickers have no audio', async () => {
  const ctx = await createTestDb({
    users: ['audio-chat@c.us'],
    chats: [['audio-chat@c.us', 'private', 'AUTO']],
  });
  try {
    const message = mediaMessage({ id: 'audio-command-3', type: 'image' });
    const result = await audioCommand(commandContext(ctx, message));
    assert.equal(result.queued, false);

    const chat = ctx.repos.chats.getByWaId('audio-chat@c.us');
    const textJobs = ctx.repos.jobs.listByChat(chat.id, 20).filter((job) => job.type === 'text');
    assert.equal(textJobs.length, 1);
    assert.match(JSON.parse(textJobs[0].payload_json).text, /فيديو|صوت/);
  } finally {
    await ctx.cleanup();
  }
});
