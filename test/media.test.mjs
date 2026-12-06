import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import ffmpegPath from 'ffmpeg-static';
import sharp from 'sharp';
import { createTestDb, makeTempDir, testConfig } from './helpers/db.mjs';
import { createJobWorker } from '../src/queue/worker.mjs';
import { convertToSticker } from '../src/sticker/pipeline.mjs';
import { Cooldown } from '../src/domain/dedup.mjs';
import { markAudioRequested, resetAudioRequests } from '../src/domain/audio-requests.mjs';

sharp.cache(false);

async function pngBase64(size = 64) {
  const buffer = await sharp({
    create: {
      width: size,
      height: size,
      channels: 4,
      background: { r: 220, g: 40, b: 90, alpha: 1 },
    },
  })
    .png()
    .toBuffer();
  return buffer.toString('base64');
}

function fakeService(media) {
  return {
    isReady: () => true,
    getBotWid: () => 'bot@c.us',
    getClient: () => ({
      getMessageById: async () => ({
        hasMedia: true,
        downloadMedia: async () => media,
      }),
    }),
  };
}

function recordingSender() {
  const calls = { stickers: 0, texts: 0, audio: 0 };
  return {
    calls,
    async sendSticker() {
      calls.stickers += 1;
    },
    async sendText() {
      calls.texts += 1;
    },
    async sendAudio() {
      calls.audio += 1;
    },
  };
}

test('the same source media is converted once and reused', { timeout: 60_000 }, async () => {
  const ctx = await createTestDb({
    users: ['dedup@c.us'],
    chats: [['dedup-chat@c.us', 'private', 'AUTO']],
  });
  try {
    const png = await pngBase64();
    const service = fakeService({ data: png, mimetype: 'image/png' });
    const sender = recordingSender();
    const worker = createJobWorker({
      service,
      repos: ctx.repos,
      queue: ctx.queue,
      sender,
      config: ctx.config,
      logger: { debug() {}, info() {}, warn() {}, error() {} },
      audioService: { async processAudioSticker() { return { mode: 'disabled' }; } },
      cooldown: new Cooldown(),
    });

    async function requestOnce(requestId) {
      const { job } = ctx.queue.enqueue({
        idempotencyKey: `ingest-${requestId}`,
        chatWaId: 'dedup-chat@c.us',
        userWaId: 'dedup@c.us',
        type: 'ingest',
        payload: {
          sourceMessageId: 'source-message@c.us',
          requestMessageId: requestId,
          kind: 'visual',
          automatic: false,
          chatWaId: 'dedup-chat@c.us',
          userWaId: 'dedup@c.us',
          quotedMessageId: requestId,
          skipRateLimit: true,
        },
      });
      const ingestResult = await worker(job, { signal: new AbortController().signal });
      const stickerJob = ctx.repos.jobs.getById(ingestResult.stickerJobId);
      const stickerResult = await worker(stickerJob, { signal: new AbortController().signal });
      return stickerResult;
    }

    const first = await requestOnce('request-1');
    const second = await requestOnce('request-2');

    assert.equal(first.reused, false);
    assert.equal(second.reused, true, 'the second request must reuse the cached conversion');
    assert.equal(sender.calls.stickers, 2, 'both requests still receive a sticker');
    const outputRows = ctx.db
      .prepare("SELECT COUNT(*) AS n FROM media_cache WHERE mime = 'image/webp'")
      .get().n;
    assert.equal(outputRows, 1, 'only one WebP conversion is cached');
  } finally {
    await ctx.cleanup();
  }
});

test('corrupt media produces a user-facing error and never crashes the worker', async () => {
  const ctx = await createTestDb({
    users: ['corrupt@c.us'],
    chats: [['corrupt-chat@c.us', 'private', 'AUTO']],
  });
  try {
    const service = fakeService({
      data: Buffer.from('this is definitely not an image').toString('base64'),
      mimetype: 'image/png',
    });
    const sender = recordingSender();
    const worker = createJobWorker({
      service,
      repos: ctx.repos,
      queue: ctx.queue,
      sender,
      config: ctx.config,
      logger: { debug() {}, info() {}, warn() {}, error() {} },
      audioService: { async processAudioSticker() { return { mode: 'disabled' }; } },
      cooldown: new Cooldown(),
    });

    const { job } = ctx.queue.enqueue({
      idempotencyKey: 'corrupt-ingest',
      chatWaId: 'corrupt-chat@c.us',
      userWaId: 'corrupt@c.us',
      type: 'ingest',
      payload: {
        sourceMessageId: 'broken@c.us',
        requestMessageId: 'broken-request',
        kind: 'visual',
        automatic: false,
        chatWaId: 'corrupt-chat@c.us',
        userWaId: 'corrupt@c.us',
        skipRateLimit: true,
      },
    });

    let caught = null;
    try {
      await worker(job, { signal: new AbortController().signal });
    } catch (error) {
      caught = error;
    }
    assert.ok(caught);
    assert.equal(caught.code, 'UNSUPPORTED_MEDIA');
    ctx.queue.fail(job, 'test-worker', caught, Date.now());
    const dead = ctx.repos.jobs.getById(job.id);
    assert.equal(dead.state, 'dead');

    const textJobs = ctx.repos.jobs
      .listByChat(ctx.chats[0].id, 20)
      .filter((row) => row.type === 'text');
    assert.equal(textJobs.length, 1, 'a durable Arabic error message is queued');
    const payload = JSON.parse(textJobs[0].payload_json);
    assert.match(payload.text, /تعذّر|غير مدعوم/);
  } finally {
    await ctx.cleanup();
  }
});

test('a duplicate automatic media event sends only one normal sticker', { timeout: 60_000 }, async () => {
  const ctx = await createTestDb({
    overrides: { RL_COOLDOWN_SECONDS: '0' },
    users: ['auto-dup@c.us'],
    chats: [['auto-dup-chat@c.us', 'private', 'AUTO']],
  });
  try {
    const png = await pngBase64();
    const service = fakeService({ data: png, mimetype: 'image/png' });
    const sender = recordingSender();
    const worker = createJobWorker({
      service,
      repos: ctx.repos,
      queue: ctx.queue,
      sender,
      config: ctx.config,
      logger: { debug() {}, info() {}, warn() {}, error() {} },
      audioService: { async processAudioSticker() { return { mode: 'disabled' }; } },
      cooldown: new Cooldown(),
    });

    async function ingestAutomatic(id) {
      const { job } = ctx.queue.enqueue({
        idempotencyKey: `auto-dup-ingest-${id}`,
        chatWaId: 'auto-dup-chat@c.us',
        userWaId: 'auto-dup@c.us',
        type: 'ingest',
        payload: {
          sourceMessageId: id,
          requestMessageId: id,
          kind: 'visual',
          automatic: true,
          chatWaId: 'auto-dup-chat@c.us',
          userWaId: 'auto-dup@c.us',
        },
      });
      const result = await worker(job, { signal: new AbortController().signal });
      return ctx.repos.jobs.getById(result.stickerJobId);
    }

    const first = await ingestAutomatic('auto-dup-source-1');
    const second = await ingestAutomatic('auto-dup-source-2');
    await worker(first, { signal: new AbortController().signal });
    const duplicate = await worker(second, { signal: new AbortController().signal });

    assert.equal(duplicate.deduplicated, true);
    assert.equal(sender.calls.stickers, 1, 'the same content must not be sent twice');
  } finally {
    await ctx.cleanup();
  }
});

test('a normal sticker is cancelled when the same source was requested as audio', { timeout: 60_000 }, async () => {
  const ctx = await createTestDb({
    users: ['audio-cancel@c.us'],
    chats: [['audio-cancel-chat@c.us', 'private', 'AUTO']],
  });
  try {
    resetAudioRequests();
    const png = await pngBase64();
    const service = fakeService({ data: png, mimetype: 'image/png' });
    const sender = recordingSender();
    const worker = createJobWorker({
      service,
      repos: ctx.repos,
      queue: ctx.queue,
      sender,
      config: ctx.config,
      logger: { debug() {}, info() {}, warn() {}, error() {} },
      audioService: { async processAudioSticker() { return { mode: 'disabled' }; } },
      cooldown: new Cooldown(),
    });

    const { job: ingest } = ctx.queue.enqueue({
      idempotencyKey: 'audio-cancel-ingest',
      chatWaId: 'audio-cancel-chat@c.us',
      userWaId: 'audio-cancel@c.us',
      type: 'ingest',
      payload: {
        sourceMessageId: 'audio-cancel-source',
        requestMessageId: 'audio-cancel-request',
        kind: 'visual',
        automatic: false,
        skipRateLimit: true,
        chatWaId: 'audio-cancel-chat@c.us',
        userWaId: 'audio-cancel@c.us',
      },
    });
    const ingestResult = await worker(ingest, { signal: new AbortController().signal });
    const stickerJob = ctx.repos.jobs.getById(ingestResult.stickerJobId);

    markAudioRequested('audio-cancel-chat@c.us', 'audio-cancel-source');
    const result = await worker(stickerJob, { signal: new AbortController().signal });

    assert.equal(result.skipped, 'explicit-audio');
    assert.equal(sender.calls.stickers, 0, 'the normal sticker must not be sent');
  } finally {
    resetAudioRequests();
    await ctx.cleanup();
  }
});

test('static images become 512x512 WebP stickers under the size limit', { timeout: 60_000 }, async () => {
  const dir = await makeTempDir('pipeline');
  try {
    const config = testConfig(dir);
    await fs.mkdir(config.paths.tmpDir, { recursive: true });
    const input = path.join(dir, 'input.png');
    const output = path.join(dir, 'output.webp');
    const png = Buffer.from(await pngBase64(300), 'base64');
    await fs.writeFile(input, png);
    const result = await convertToSticker(input, output, { config });
    assert.equal(result.mime, 'image/webp');
    assert.ok(result.bytes > 0);
    assert.ok(result.bytes <= config.sticker.maxBytes);
    const metadata = await sharp(output).metadata();
    assert.equal(metadata.format, 'webp');
    assert.equal(metadata.width, 512);
    assert.equal(metadata.height, 512);
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('large animated output is re-encoded until it fits the size limit', { timeout: 120_000 }, async () => {
  const dir = await makeTempDir('pipeline-size-ladder');
  try {
    const config = testConfig(dir, { STICKER_MAX_BYTES: '180000' });
    const input = path.join(dir, 'noise.mp4');
    const output = path.join(dir, 'noise.webp');
    const result = spawnSync(
      ffmpegPath,
      [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        'testsrc2=size=512x512:rate=15:duration=3',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        input,
      ],
      { encoding: 'utf8' },
    );
    assert.equal(result.status, 0, result.stderr);

    const conversion = await convertToSticker(input, output, { config });
    assert.equal(conversion.mime, 'image/webp');
    assert.ok(conversion.bytes > 0);
    assert.ok(
      conversion.bytes <= config.sticker.maxBytes,
      `output ${conversion.bytes} must fit ${config.sticker.maxBytes}`,
    );
    assert.ok(conversion.dimension <= config.sticker.dimension);
    assert.ok(conversion.quality <= config.sticker.quality);
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('tall videos are center-cropped to a square without transparent bars', { timeout: 60_000 }, async () => {
  const dir = await makeTempDir('pipeline-tall-video');
  try {
    const config = testConfig(dir);
    const input = path.join(dir, 'tall.mp4');
    const output = path.join(dir, 'tall.webp');
    const result = spawnSync(
      ffmpegPath,
      [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        'color=c=red:s=240x480:d=1',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        input,
      ],
      { encoding: 'utf8' },
    );
    assert.equal(result.status, 0, result.stderr);

    const conversion = await convertToSticker(input, output, { config, static: true });
    assert.equal(conversion.animated, false);
    const frame = await sharp(output).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    assert.equal(frame.info.width, 512);
    assert.equal(frame.info.height, 512);
    assert.equal(frame.data[3], 255, 'the corner must be opaque, not a letterbox bar');
    assert.ok(frame.data[0] > 0, 'the corner must contain the video color, not black');
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
