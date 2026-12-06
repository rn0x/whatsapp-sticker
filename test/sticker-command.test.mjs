import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb, silentLogger } from './helpers/db.mjs';
import { stickerCommand } from '../src/commands/sticker.mjs';
import { resetMediaCommandClaims } from '../src/domain/command-claims.mjs';

function commandContext(ctx, message, quotedMessage = null) {
  const chat = ctx.repos.chats.getByWaId('sticker-chat@c.us');
  return {
    message,
    quotedMessage,
    command: { name: 'sticker' },
    user: ctx.repos.users.getByWaId('sticker-chat@c.us'),
    chat,
    chatWaId: 'sticker-chat@c.us',
    userWaId: 'sticker-chat@c.us',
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

function mediaMessage({ id, type = 'image', hasMedia = true, body = '#sticker' }) {
  return {
    id: { _serialized: id },
    from: 'sticker-chat@c.us',
    author: 'sticker-chat@c.us',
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

test('an album-like burst of #sticker captions creates one ingest job', async () => {
  const ctx = await createTestDb({
    users: ['sticker-chat@c.us'],
    chats: [['sticker-chat@c.us', 'private', 'AUTO']],
  });
  try {
    resetMediaCommandClaims();
    const first = await stickerCommand(
      commandContext(ctx, mediaMessage({ id: 'sticker-burst-source-1' })),
    );
    const second = await stickerCommand(
      commandContext(ctx, mediaMessage({ id: 'sticker-burst-source-2' })),
    );
    assert.equal(first.queued, true);
    assert.equal(second.queued, false);
    assert.equal(second.duplicate, true);

    const chat = ctx.repos.chats.getByWaId('sticker-chat@c.us');
    const ingests = ctx.repos.jobs
      .listByChat(chat.id, 20)
      .filter((job) => job.type === 'ingest');
    assert.equal(ingests.length, 1, 'one album burst must create one ingest job');
  } finally {
    resetMediaCommandClaims();
    await ctx.cleanup();
  }
});

test('a double-tapped #sticker command creates only one ingest job', async () => {
  const ctx = await createTestDb({
    users: ['sticker-chat@c.us'],
    chats: [['sticker-chat@c.us', 'private', 'AUTO']],
  });
  try {
    resetMediaCommandClaims();
    const message = mediaMessage({ id: 'sticker-duplicate-source-1' });
    const first = await stickerCommand(commandContext(ctx, message));
    const second = await stickerCommand(commandContext(ctx, message));
    assert.equal(first.queued, true);
    assert.equal(second.queued, false);
    assert.equal(second.duplicate, true);

    const chat = ctx.repos.chats.getByWaId('sticker-chat@c.us');
    const ingests = ctx.repos.jobs
      .listByChat(chat.id, 20)
      .filter((job) => job.type === 'ingest');
    assert.equal(ingests.length, 1, 'one source must create one ingest job');
    assert.equal(JSON.parse(ingests[0].payload_json).sourceMessageId, 'sticker-duplicate-source-1');
  } finally {
    resetMediaCommandClaims();
    await ctx.cleanup();
  }
});
