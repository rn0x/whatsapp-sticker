import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { makeTempDir, silentLogger, testConfig } from './helpers/db.mjs';
import { createSender } from '../src/whatsapp/sender.mjs';
import { SOUND_STICKER_AUDIO_MIME } from '../src/sticker/sound-sticker.mjs';

test('sender uploads audio metadata and attaches it to the sticker payload', async () => {
  const dir = await makeTempDir('sound-sender');
  try {
    const config = testConfig(dir);
    const stickerPath = path.join(dir, 'sticker.webp');
    const audioPath = path.join(dir, 'audio.ogg');
    await fs.writeFile(stickerPath, Buffer.from('RIFF0000WEBP'));
    await fs.writeFile(audioPath, Buffer.from('OggS0000'));

    let evaluatePayload = null;
    let sent = null;
    const client = {
      pupPage: {
        async evaluate(_fn, payload) {
          evaluatePayload = payload;
          return {
            isAnimated: true,
            firstFrameLength: 42,
            stickerAudio: {
              directPath: '/audio/direct',
              deprecatedMms3Url: 'https://media.example/audio',
              mediaKey: 'media-key',
              mediaKeyTimestamp: 123,
              filehash: 'filehash',
              encFilehash: 'encfilehash',
              size: payload.audioBase64.length,
              mimetype: payload.audioMime,
              duration: payload.audioDuration,
            },
          };
        },
      },
      async sendMessage(chatId, media, options) {
        sent = { chatId, media, options };
        return { id: { _serialized: 'sent-message' } };
      },
    };
    const sender = createSender({
      service: { isReady: () => true, getClient: () => client },
      config,
      logger: silentLogger(),
    });

    const result = await sender.sendSoundSticker(
      'chat@c.us',
      stickerPath,
      audioPath,
      {
        rights: {
          name: { value: 'Pack' },
          author: { value: 'Author' },
          categories: ['🙂'],
        },
        quotedMessageId: 'quoted-id',
        audioDuration: 1.2,
      },
    );

    assert.equal(result.id._serialized, 'sent-message');
    assert.equal(evaluatePayload.audioMime, SOUND_STICKER_AUDIO_MIME);
    assert.equal(evaluatePayload.audioDuration, 1.2);
    assert.equal(sent.chatId, 'chat@c.us');
    assert.equal(sent.media.mimetype, 'image/webp');
    assert.equal(sent.options.sendMediaAsSticker, true);
    assert.equal(sent.options.quotedMessageId, 'quoted-id');
    assert.equal(sent.options.stickerName, 'Pack');
    assert.equal(sent.options.stickerAuthor, 'Author');
    assert.equal(sent.options.extra.isAnimated, true);
    assert.equal(sent.options.extra.firstFrameLength, 42);
    assert.equal(sent.options.extra.stickerAudio.directPath, '/audio/direct');
    assert.equal(sent.options.extra.stickerAudio.mimetype, SOUND_STICKER_AUDIO_MIME);
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
