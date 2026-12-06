import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createTestDb, silentLogger } from './helpers/db.mjs';
import { createJobWorker } from '../src/queue/worker.mjs';
import { Cooldown } from '../src/domain/dedup.mjs';

test('the send ledger claims atomically, releases, and expires', async () => {
  const ctx = await createTestDb();
  try {
    const now = 1_000_000;
    const entries = [
      { key: 'send:test:a', ttlMs: 1_000 },
      { key: 'send-burst:test', ttlMs: 1_000 },
    ];
    assert.equal(ctx.repos.sends.claimMany(entries, now).claimed, true);
    assert.equal(ctx.repos.sends.claimMany(entries, now + 100).claimed, false);

    ctx.repos.sends.release(entries.map((entry) => entry.key));
    assert.equal(ctx.repos.sends.claimMany(entries, now + 200).claimed, true);

    assert.equal(
      ctx.repos.sends.claimMany([{ key: 'send:test:a', ttlMs: 1_000 }], now + 2_000).claimed,
      true,
      'an expired claim can be acquired again',
    );
  } finally {
    await ctx.cleanup();
  }
});

test('two audio jobs for the same chat/user burst send one sound sticker', { timeout: 60_000 }, async () => {
  const ctx = await createTestDb({
    users: ['ledger@c.us'],
    chats: [['ledger-chat@c.us', 'private', 'AUTO']],
  });
  try {
    const shaA = 'a'.repeat(64);
    const shaB = 'b'.repeat(64);
    const fileA = path.join(ctx.dir, 'a.ogg');
    const fileB = path.join(ctx.dir, 'b.ogg');
    await fs.writeFile(fileA, Buffer.from('OggS-a'));
    await fs.writeFile(fileB, Buffer.from('OggS-b'));
    ctx.repos.mediaCache.put({ sha256: shaA, path: fileA, bytes: 6, mime: 'audio/ogg' });
    ctx.repos.mediaCache.put({ sha256: shaB, path: fileB, bytes: 6, mime: 'audio/ogg' });

    const sender = {
      calls: 0,
      async sendSoundSticker() {
        this.calls += 1;
        return { id: { _serialized: 'sound-message' } };
      },
    };
    const audioService = {
      canAttemptEmbedded: () => true,
      async ensureBridge() {
        return { supported: true };
      },
      async processAudioSticker({ jobDir }) {
        return {
          mode: 'ready',
          stickerPath: path.join(jobDir, 'cover.webp'),
          audioPath: path.join(jobDir, 'audio.ogg'),
          audioBytes: 6,
          audioMime: 'audio/ogg',
          audioDuration: 1,
        };
      },
      markEmbeddedFailure() {},
      markEmbeddedSuccess() {},
      resetBridge() {},
    };
    const worker = createJobWorker({
      service: { isReady: () => true, getBotWid: () => null, getClient: () => ({}) },
      repos: ctx.repos,
      queue: ctx.queue,
      sender,
      config: ctx.config,
      logger: silentLogger(),
      audioService,
      cooldown: new Cooldown(),
    });

    function enqueueAudio(sha256, requestId) {
      return ctx.queue.enqueue({
        idempotencyKey: `send-ledger-${requestId}`,
        chatWaId: 'ledger-chat@c.us',
        userWaId: 'ledger@c.us',
        type: 'audio_sticker',
        payload: {
          sourceSha256: sha256,
          sourceMime: 'audio/ogg',
          sourceKind: 'audio',
          explicitAudio: true,
          chatWaId: 'ledger-chat@c.us',
          userWaId: 'ledger@c.us',
          requestMessageId: requestId,
        },
      }).job;
    }

    const first = enqueueAudio(shaA, 'ledger-request-a');
    const second = enqueueAudio(shaB, 'ledger-request-b');
    const firstResult = await worker(first, { signal: new AbortController().signal });
    const secondResult = await worker(second, { signal: new AbortController().signal });

    assert.equal(firstResult.mode, 'embedded');
    assert.equal(secondResult.deduplicated, true);
    assert.equal(sender.calls, 1, 'only one sound sticker may be sent in the burst');
  } finally {
    await ctx.cleanup();
  }
});
