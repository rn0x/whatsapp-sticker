import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb, makeTempDir, silentLogger, testConfig } from './helpers/db.mjs';
import { createBurstGuard } from '../src/domain/burst.mjs';
import { createRouter } from '../src/whatsapp/router.mjs';

function privateMediaMessage({ from, id }) {
  return {
    id: { _serialized: id },
    from,
    author: from,
    body: '',
    type: 'image',
    hasMedia: true,
    isGif: false,
    isStatus: false,
    fromMe: false,
    hasQuotedMsg: false,
    mentionedIds: [],
    timestamp: 1,
  };
}

test('the burst guard allows the cap, trips once, then blocks during cooldown', async () => {
  const dir = await makeTempDir('burst-guard');
  try {
    const config = testConfig(dir, {
      AUTO_BURST_MAX_MESSAGES: '3',
      AUTO_BURST_WINDOW_SEC: '60',
      AUTO_BURST_COOLDOWN_SEC: '120',
    });
    let now = 1_000_000;
    const guard = createBurstGuard({ config, now: () => now });

    assert.equal(guard.record('u1').allowed, true);
    assert.equal(guard.record('u1').allowed, true);
    assert.equal(guard.record('u1').allowed, true);

    const crossed = guard.record('u1');
    assert.equal(crossed.allowed, false);
    assert.equal(crossed.justTripped, true);
    assert.equal(crossed.retryAfterMs, 120_000);

    const blocked = guard.record('u1');
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.justTripped, false, 'only one warning per trip');

    now += 120_001;
    assert.equal(guard.record('u1').allowed, true);
  } finally {
    const fs = await import('node:fs/promises');
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('AUTO mode stops queuing media after a burst and sends one notice', async () => {
  const ctx = await createTestDb({
    overrides: {
      AUTO_BURST_MAX_MESSAGES: '3',
      AUTO_BURST_WINDOW_SEC: '60',
      AUTO_BURST_COOLDOWN_SEC: '300',
    },
    users: ['spam@c.us'],
    chats: [['spam-chat@c.us', 'private', 'AUTO']],
  });
  try {
    const router = createRouter({
      service: { getBotWid: () => null, getClient: () => ({}) },
      repos: ctx.repos,
      queue: ctx.queue,
      sender: {},
      config: ctx.config,
      logger: silentLogger(),
    });

    for (let index = 1; index <= 8; index += 1) {
      await router.handleMessage(
        privateMediaMessage({ from: 'spam-chat@c.us', id: `spam-${index}` }),
      );
    }

    const chat = ctx.repos.chats.getByWaId('spam-chat@c.us');
    const jobs = ctx.repos.jobs.listByChat(chat.id, 50);
    const ingests = jobs.filter((job) => job.type === 'ingest');
    assert.equal(ingests.length, 3, 'only the allowed burst is converted');

    const notices = jobs
      .filter((job) => job.type === 'text')
      .map((job) => JSON.parse(job.payload_json).text)
      .filter((text) => text.includes('تم إيقاف التحويل التلقائي'));
    assert.equal(notices.length, 1, 'one burst warning, not one per message');
    assert.match(notices[0], /#sticker/);
  } finally {
    await ctx.cleanup();
  }
});
