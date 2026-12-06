import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb, silentLogger } from './helpers/db.mjs';
import { createRouter } from '../src/whatsapp/router.mjs';
import { resetMediaCommandClaims } from '../src/domain/command-claims.mjs';

function mediaMessage({ id, body = '', type = 'image' }) {
  return {
    id: { _serialized: id },
    from: 'auto-off-chat@c.us',
    author: 'auto-off-chat@c.us',
    body,
    type,
    hasMedia: true,
    isGif: false,
    isStatus: false,
    fromMe: false,
    hasQuotedMsg: false,
    mentionedIds: [],
    timestamp: 1,
  };
}

test('automatic media is disabled even when a chat is stored as AUTO', async () => {
  const ctx = await createTestDb({
    overrides: { ENABLE_AUTO_MEDIA: 'false' },
    users: ['auto-off-chat@c.us'],
    chats: [['auto-off-chat@c.us', 'private', 'AUTO']],
  });
  try {
    resetMediaCommandClaims();
    const router = createRouter({
      service: { getBotWid: () => null, getClient: () => ({}) },
      repos: ctx.repos,
      queue: ctx.queue,
      sender: {},
      config: ctx.config,
      logger: silentLogger(),
    });

    await router.handleMessage(mediaMessage({ id: 'auto-off-1' }));
    const chat = ctx.repos.chats.getByWaId('auto-off-chat@c.us');
    let ingests = ctx.repos.jobs
      .listByChat(chat.id, 20)
      .filter((job) => job.type === 'ingest');
    assert.equal(ingests.length, 0, 'plain media must not be converted automatically');

    await router.handleMessage(mediaMessage({ id: 'auto-off-2', body: '#sticker' }));
    ingests = ctx.repos.jobs
      .listByChat(chat.id, 20)
      .filter((job) => job.type === 'ingest');
    assert.equal(ingests.length, 1, 'an explicit #sticker command still works');
    assert.equal(JSON.parse(ingests[0].payload_json).sourceMessageId, 'auto-off-2');
  } finally {
    resetMediaCommandClaims();
    await ctx.cleanup();
  }
});
