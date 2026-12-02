import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { makeTempDir, silentLogger, testConfig } from './helpers/db.mjs';
import { createSender } from '../src/whatsapp/sender.mjs';

test('sendMediaPreview uploads the original image with the review caption', async () => {
  const dir = await makeTempDir('sender-preview');
  try {
    const config = testConfig(dir);
    const file = path.join(dir, 'preview.png');
    await fs.writeFile(file, Buffer.from('not-a-real-png-but-uploaded-as-bytes'));

    const calls = [];
    const sender = createSender({
      service: {
        isReady: () => true,
        getClient: () => ({
          async sendMessage(chatWaId, media, options) {
            calls.push({ chatWaId, media, options });
            return { id: { _serialized: 'preview-message-1' } };
          },
        }),
      },
      config,
      logger: silentLogger(),
    });

    await sender.sendMediaPreview('15550001111@c.us', file, 'image/png', {
      caption: '🚫 محتوى محتمل غير مناسب\n#nsfw approve abc123',
    });

    assert.equal(calls.length, 1);
    assert.equal(calls[0].chatWaId, '15550001111@c.us');
    assert.equal(calls[0].media.mimetype, 'image/png');
    assert.equal(calls[0].media.filename, 'preview.png');
    assert.equal(calls[0].options.caption.includes('#nsfw approve abc123'), true);
    assert.equal(calls[0].options.sendMediaAsSticker, undefined);
    assert.ok(calls[0].media.data.length > 0);
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('sendMediaPreview sends videos as normal media, not as stickers', async () => {
  const dir = await makeTempDir('sender-preview-video');
  try {
    const config = testConfig(dir);
    const file = path.join(dir, 'preview.mp4');
    await fs.writeFile(file, Buffer.from('fake-video-bytes'));

    const calls = [];
    const sender = createSender({
      service: {
        isReady: () => true,
        getClient: () => ({
          async sendMessage(chatWaId, media, options) {
            calls.push({ chatWaId, media, options });
            return { id: { _serialized: 'preview-message-2' } };
          },
        }),
      },
      config,
      logger: silentLogger(),
    });

    await sender.sendMediaPreview('15550001111@c.us', file, 'video/mp4', {
      caption: 'معاينة الفيديو',
    });

    assert.equal(calls.length, 1);
    assert.equal(calls[0].media.mimetype, 'video/mp4');
    assert.equal(calls[0].media.filename, 'preview.mp4');
    assert.equal(calls[0].options.caption, 'معاينة الفيديو');
    assert.equal(calls[0].options.sendMediaAsSticker, undefined);
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
