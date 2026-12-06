import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import ffmpegPath from 'ffmpeg-static';
import sharp from 'sharp';
import { createTestDb, makeTempDir, silentLogger } from './helpers/db.mjs';
import { createJobWorker } from '../src/queue/worker.mjs';
import {
  createAudioStickerService,
  extractAudio,
  readOggOpusDuration,
} from '../src/sticker/audio-sticker.mjs';
import { Cooldown } from '../src/domain/dedup.mjs';
import { AudioStickerError, TransientError } from '../src/util/errors.mjs';

function recordingSender({ failSound = false } = {}) {
  const calls = { stickers: 0, texts: 0, audio: 0, sound: 0, soundStickerPath: null };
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
    async sendSoundSticker(_chatId, stickerPath) {
      calls.sound += 1;
      calls.soundStickerPath = stickerPath;
      if (failSound) throw new Error('sound upload failed');
    },
  };
}

async function makeVideoWithAudio(filePath, durationSec = 1) {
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
      `color=c=red:s=320x320:d=${durationSec}`,
      '-f',
      'lavfi',
      '-i',
      `sine=frequency=440:duration=${durationSec}`,
      '-shortest',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-movflags',
      '+faststart',
      filePath,
    ],
    { encoding: 'utf8' },
  );
  assert.equal(result.status, 0, result.stderr);
  const stat = await fs.stat(filePath);
  assert.ok(stat.size > 0);
  return fs.readFile(filePath);
}

async function makeVoiceNote(filePath) {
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
      'sine=frequency=440:duration=1',
      '-c:a',
      'libopus',
      '-b:a',
      '32k',
      '-f',
      'ogg',
      filePath,
    ],
    { encoding: 'utf8' },
  );
  assert.equal(result.status, 0, result.stderr);
  const stat = await fs.stat(filePath);
  assert.ok(stat.size > 0);
  return fs.readFile(filePath);
}

// Reads the granule of the first audio data page (the page after OpusHead and
// OpusTags). WhatsApp's Kaleidoscope classifier flags a first-page granule that
// is lower than the number of decoded samples in that page as dangerous.
async function firstOggAudioPageGranule(filePath) {
  const buffer = await fs.readFile(filePath);
  let offset = 0;
  let pageIndex = 0;
  while (offset + 27 <= buffer.length) {
    const start = buffer.indexOf('OggS', offset, 'ascii');
    if (start === -1) return null;
    const segmentCount = buffer[start + 26];
    let bodyLength = 0;
    for (let index = 0; index < segmentCount; index += 1) {
      bodyLength += buffer[start + 27 + index];
    }
    if (pageIndex === 2) return Number(buffer.readBigUInt64LE(start + 6));
    pageIndex += 1;
    offset = start + 27 + segmentCount + bodyLength;
  }
  return null;
}

// AAC encoding pushes this -itsoffset source to a negative start time, the
// same shape as WhatsApp's HE-AAC track in phone-recorded videos.
function makeNegativeStartAudio(filePath) {
  const wavPath = `${filePath}.wav`;
  const wav = spawnSync(
    ffmpegPath,
    ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', '-c:a', 'pcm_s16le', wavPath],
    { encoding: 'utf8' },
  );
  assert.equal(wav.status, 0, wav.stderr);
  const encoded = spawnSync(
    ffmpegPath,
    ['-y', '-hide_banner', '-loglevel', 'error', '-itsoffset', '-0.5', '-copyts', '-i', wavPath, '-c:a', 'aac', filePath],
    { encoding: 'utf8' },
  );
  assert.equal(encoded.status, 0, encoded.stderr);
  const probe = spawnSync(ffmpegPath, ['-hide_banner', '-i', filePath], { encoding: 'utf8' });
  const match = probe.stderr.match(/start:\s*(-?[\d.]+)/);
  assert.ok(match, 'expected ffmpeg to report a start time');
  assert.ok(Number(match[1]) < 0, `expected a negative source start, got ${match[1]}`);
}

function fakeMediaClient(filePath, mimetype) {
  let bytes;
  return {
    async getMessageById() {
      bytes ??= await fs.readFile(filePath);
      return {
        hasMedia: true,
        downloadMedia: async () => ({
          data: bytes.toString('base64'),
          mimetype,
        }),
      };
    },
  };
}

async function prepareVideoAudioCase({ sender, audioService, durationSec = 1 }) {
  const ctx = await createTestDb({
    users: ['video-audio@c.us'],
    chats: [['video-audio-chat@c.us', 'private', 'AUTO']],
  });
  const videoPath = path.join(ctx.dir, 'source.mp4');
  await makeVideoWithAudio(videoPath, durationSec);
  const service = {
    isReady: () => true,
    getBotWid: () => 'bot@c.us',
    getClient: () => fakeMediaClient(videoPath, 'video/mp4'),
  };
  const worker = createJobWorker({
    service,
    repos: ctx.repos,
    queue: ctx.queue,
    sender,
    config: ctx.config,
    logger: silentLogger(),
    audioService,
    cooldown: new Cooldown(),
  });

  const { job: ingest } = ctx.queue.enqueue({
    idempotencyKey: `video-audio-ingest-${Date.now()}-${Math.random()}`,
    chatWaId: 'video-audio-chat@c.us',
    userWaId: 'video-audio@c.us',
    type: 'ingest',
    payload: {
      sourceMessageId: 'video-source',
      requestMessageId: 'video-request',
      kind: 'video_audio',
      explicitAudio: true,
      automatic: false,
      skipRateLimit: true,
      chatWaId: 'video-audio-chat@c.us',
      userWaId: 'video-audio@c.us',
      quotedMessageId: 'video-request',
    },
  });
  const ingestResult = await worker(ingest, { signal: new AbortController().signal });
  const stickerJob = ctx.repos.jobs.getById(ingestResult.stickerJobId);
  return { ctx, worker, stickerJob };
}

function embeddedAudioService() {
  const state = { failures: 0, successes: 0 };
  return {
    state,
    async ensureBridge() {
      return { supported: true };
    },
    canAttemptEmbedded() {
      return true;
    },
    markEmbeddedFailure() {
      state.failures += 1;
    },
    markEmbeddedSuccess() {
      state.successes += 1;
    },
    async processAudioSticker() {
      throw new Error('the video-audio branch must not use the cover path');
    },
  };
}

function textJobsFor(ctx, chatWaId) {
  const chat = ctx.repos.chats.getByWaId(chatWaId);
  return ctx.repos.jobs
    .listByChat(chat.id, 20)
    .filter((job) => job.type === 'text')
    .map((job) => JSON.parse(job.payload_json).text);
}

test('#audio on a video sends one embedded sound sticker when the bridge works', { timeout: 60_000 }, async () => {
  const sender = recordingSender();
  const audioService = embeddedAudioService();
  const { ctx, worker, stickerJob } = await prepareVideoAudioCase({ sender, audioService });
  try {
    const result = await worker(stickerJob, { signal: new AbortController().signal });
    assert.equal(result.mode, 'embedded');
    assert.ok(result.audioBytes > 0);
    assert.equal(sender.calls.sound, 1);
    assert.equal(sender.calls.stickers, 0);
    assert.equal(sender.calls.audio, 0);
    assert.equal(audioService.state.successes, 1);
    assert.equal(audioService.state.failures, 0);

    const cover = await sharp(sender.calls.soundStickerPath, { animated: true }).metadata();
    assert.ok(cover.pages > 1, 'video sound stickers must use an animated cover');
    assert.equal(cover.pageHeight, ctx.config.sticker.dimension);
    const frame = await sharp(sender.calls.soundStickerPath, { page: 0 })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    assert.equal(frame.info.width, ctx.config.sticker.dimension);
    assert.equal(frame.info.height, ctx.config.sticker.dimension);
    assert.equal(frame.data[3], 255, 'the first frame must be opaque (no letterbox bars)');
    assert.ok(frame.data[0] > 0, 'the first frame must not be black');
  } finally {
    await ctx.cleanup();
  }
});

test('two ingest events for the same audio content create one audio job', { timeout: 60_000 }, async () => {
  const sender = recordingSender();
  const audioService = embeddedAudioService();
  const { ctx, worker } = await prepareVideoAudioCase({ sender, audioService });
  try {
    const { job } = ctx.queue.enqueue({
      idempotencyKey: `video-audio-duplicate-${Date.now()}`,
      chatWaId: 'video-audio-chat@c.us',
      userWaId: 'video-audio@c.us',
      type: 'ingest',
      payload: {
        sourceMessageId: 'video-source-duplicate',
        requestMessageId: 'video-request-duplicate',
        kind: 'video_audio',
        explicitAudio: true,
        automatic: false,
        skipRateLimit: true,
        chatWaId: 'video-audio-chat@c.us',
        userWaId: 'video-audio@c.us',
        quotedMessageId: 'video-request-duplicate',
      },
    });
    const result = await worker(job, { signal: new AbortController().signal });
    assert.ok(
      ['duplicate-audio-content', 'duplicate-audio-burst'].includes(result.skipped),
      `expected a duplicate audio skip, got ${result.skipped}`,
    );

    const chat = ctx.repos.chats.getByWaId('video-audio-chat@c.us');
    const audioJobs = ctx.repos.jobs
      .listByChat(chat.id, 20)
      .filter((row) => row.type === 'audio_sticker');
    assert.equal(audioJobs.length, 1, 'one content hash must create one audio job');
  } finally {
    await ctx.cleanup();
  }
});

test('#audio on a long video matches the animated cover duration to the audio', { timeout: 120_000 }, async () => {
  const sender = recordingSender();
  const audioService = embeddedAudioService();
  const durationSec = 8;
  const { ctx, worker, stickerJob } = await prepareVideoAudioCase({
    sender,
    audioService,
    durationSec,
  });
  try {
    const result = await worker(stickerJob, { signal: new AbortController().signal });
    assert.equal(result.mode, 'embedded');
    assert.equal(sender.calls.sound, 1);
    const cover = await sharp(sender.calls.soundStickerPath, { animated: true }).metadata();
    const totalMs = (cover.delay ?? []).reduce((sum, delay) => sum + Number(delay || 0), 0);
    assert.ok(totalMs >= 7_500, `cover ${totalMs}ms should match the ${durationSec}s audio`);
    assert.ok(totalMs <= 8_500, `cover ${totalMs}ms should match the ${durationSec}s audio`);
    assert.equal(cover.pageHeight, ctx.config.sticker.dimension);
    assert.equal(audioService.state.successes, 1);
  } finally {
    await ctx.cleanup();
  }
});

test('a failed embedded send reports an error and sends no sticker or audio', { timeout: 60_000 }, async () => {
  const sender = recordingSender({ failSound: true });
  const audioService = embeddedAudioService();
  const { ctx, worker, stickerJob } = await prepareVideoAudioCase({ sender, audioService });
  try {
    await assert.rejects(
      () => worker(stickerJob, { signal: new AbortController().signal }),
      (error) => {
        assert.ok(error instanceof AudioStickerError);
        assert.equal(error.code, 'AUDIO_STICKER_UNAVAILABLE');
        assert.equal(error.retryable, false);
        assert.match(error.userMessage, /لم أُرسل ملصقًا أو مقطع صوت/);
        return true;
      },
    );

    assert.equal(sender.calls.sound, 1);
    assert.equal(sender.calls.stickers, 0);
    assert.equal(sender.calls.audio, 0);
    assert.equal(audioService.state.failures, 1);
    assert.equal(audioService.state.successes, 0);

    const notices = textJobsFor(ctx, 'video-audio-chat@c.us');
    assert.equal(notices.length, 1, 'exactly one clear failure notice');
    assert.match(notices[0], /لم أُرسل ملصقًا أو مقطع صوت/);
    assert.doesNotMatch(notices[0], /الوضع الاحتياطي/);
  } finally {
    await ctx.cleanup();
  }
});

test('an unavailable bridge fails before conversion and sends nothing', { timeout: 60_000 }, async () => {
  const sender = recordingSender();
  const audioService = {
    async ensureBridge() {
      return { supported: false, reason: 'required internal media-upload modules are unavailable' };
    },
    canAttemptEmbedded() {
      return true;
    },
    async processAudioSticker() {
      throw new Error('the video-audio branch must not use the cover path');
    },
  };
  const { ctx, worker, stickerJob } = await prepareVideoAudioCase({ sender, audioService });
  try {
    await assert.rejects(
      () => worker(stickerJob, { signal: new AbortController().signal }),
      (error) => {
        assert.ok(error instanceof AudioStickerError);
        assert.equal(error.retryable, false);
        assert.match(error.userMessage, /#sticker/);
        return true;
      },
    );
    assert.equal(sender.calls.sound, 0);
    assert.equal(sender.calls.stickers, 0);
    assert.equal(sender.calls.audio, 0);

    const notices = textJobsFor(ctx, 'video-audio-chat@c.us');
    assert.equal(notices.length, 1);
    assert.match(notices[0], /الملصق الصوتي غير متاح/);
  } finally {
    await ctx.cleanup();
  }
});

test('reads the duration from a generated Opus/OGG file', { timeout: 60_000 }, async () => {
  const dir = await makeTempDir('ogg-duration');
  try {
    const voicePath = path.join(dir, 'voice.ogg');
    await makeVoiceNote(voicePath);
    const duration = await readOggOpusDuration(voicePath);
    assert.ok(duration >= 1 && duration <= 2, `unexpected duration: ${duration}`);
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('#audio on a voice note retries clearly when the WhatsApp page is unavailable', { timeout: 60_000 }, async () => {
  const ctx = await createTestDb({
    users: ['voice-audio@c.us'],
    chats: [['voice-audio-chat@c.us', 'private', 'AUTO']],
  });
  const voicePath = path.join(ctx.dir, 'voice.ogg');
  try {
    await makeVoiceNote(voicePath);
    const service = {
      isReady: () => true,
      getBotWid: () => 'bot@c.us',
      getClient: () => fakeMediaClient(voicePath, 'audio/ogg'),
    };
    const sender = recordingSender();
    const audioService = createAudioStickerService({
      config: ctx.config,
      logger: silentLogger(),
      getClient: () => ({}),
    });
    await audioService.init();
    const worker = createJobWorker({
      service,
      repos: ctx.repos,
      queue: ctx.queue,
      sender,
      config: ctx.config,
      logger: silentLogger(),
      audioService,
      cooldown: new Cooldown(),
    });

    const { job: ingest } = ctx.queue.enqueue({
      idempotencyKey: 'voice-audio-ingest',
      chatWaId: 'voice-audio-chat@c.us',
      userWaId: 'voice-audio@c.us',
      type: 'ingest',
      payload: {
        sourceMessageId: 'voice-source',
        requestMessageId: 'voice-request',
        kind: 'audio',
        explicitAudio: true,
        automatic: false,
        skipRateLimit: true,
        chatWaId: 'voice-audio-chat@c.us',
        userWaId: 'voice-audio@c.us',
        quotedMessageId: 'voice-request',
      },
    });
    const ingestResult = await worker(ingest, { signal: new AbortController().signal });
    const stickerJob = ctx.repos.jobs.getById(ingestResult.stickerJobId);
    assert.equal(stickerJob.type, 'audio_sticker');

    await assert.rejects(
      () => worker(stickerJob, { signal: new AbortController().signal }),
      (error) => {
        assert.ok(error instanceof TransientError);
        assert.equal(error.retryable, true);
        assert.match(error.userMessage, /تعذّر الوصول إلى واتساب/);
        return true;
      },
    );
    assert.equal(sender.calls.sound, 0);
    assert.equal(sender.calls.stickers, 0);
    assert.equal(sender.calls.audio, 0);
  } finally {
    await ctx.cleanup();
  }
});

test('#audio on a voice note prefers one embedded sound sticker', { timeout: 60_000 }, async () => {
  const ctx = await createTestDb({
    users: ['voice-embedded@c.us'],
    chats: [['voice-embedded-chat@c.us', 'private', 'AUTO']],
  });
  const voicePath = path.join(ctx.dir, 'voice.ogg');
  try {
    await makeVoiceNote(voicePath);
    const service = {
      isReady: () => true,
      getBotWid: () => 'bot@c.us',
      getClient: () => fakeMediaClient(voicePath, 'audio/ogg'),
    };
    const sender = recordingSender();
    const state = { successes: 0, failures: 0 };
    const audioService = {
      async ensureBridge() {
        return { supported: true };
      },
      canAttemptEmbedded() {
        return true;
      },
      markEmbeddedSuccess() {
        state.successes += 1;
      },
      markEmbeddedFailure() {
        state.failures += 1;
      },
      async processAudioSticker({ jobDir }) {
        return {
          mode: 'ready',
          stickerPath: path.join(jobDir, 'cover.webp'),
          audioPath: path.join(jobDir, 'audio.ogg'),
          audioBytes: 128,
          audioMime: 'audio/ogg; codecs=opus',
          audioDuration: 1,
        };
      },
    };
    const worker = createJobWorker({
      service,
      repos: ctx.repos,
      queue: ctx.queue,
      sender,
      config: ctx.config,
      logger: silentLogger(),
      audioService,
      cooldown: new Cooldown(),
    });

    const { job: ingest } = ctx.queue.enqueue({
      idempotencyKey: 'voice-embedded-ingest',
      chatWaId: 'voice-embedded-chat@c.us',
      userWaId: 'voice-embedded@c.us',
      type: 'ingest',
      payload: {
        sourceMessageId: 'voice-embedded-source',
        requestMessageId: 'voice-embedded-request',
        kind: 'audio',
        explicitAudio: true,
        automatic: false,
        skipRateLimit: true,
        chatWaId: 'voice-embedded-chat@c.us',
        userWaId: 'voice-embedded@c.us',
        quotedMessageId: 'voice-embedded-request',
      },
    });
    const ingestResult = await worker(ingest, { signal: new AbortController().signal });
    const stickerJob = ctx.repos.jobs.getById(ingestResult.stickerJobId);
    const result = await worker(stickerJob, { signal: new AbortController().signal });

    assert.equal(result.mode, 'embedded');
    assert.equal(sender.calls.sound, 1);
    assert.equal(sender.calls.stickers, 0);
    assert.equal(sender.calls.audio, 0);
    assert.equal(state.successes, 1);
    assert.equal(state.failures, 0);
  } finally {
    await ctx.cleanup();
  }
});

test('a send failure does not permanently disable the sound-sticker bridge', async () => {
  const ctx = await createTestDb();
  try {
    const service = createAudioStickerService({
      config: ctx.config,
      logger: silentLogger(),
      getClient: () => ({}),
    });
    service.markEmbeddedFailure('sound upload failed');
    assert.equal(service.canAttemptEmbedded(), true);
    assert.equal(service.getDisabledReason(), null);
  } finally {
    await ctx.cleanup();
  }
});

test('resetBridge clears a previously disabled bridge state', async () => {
  const ctx = await createTestDb();
  try {
    const page = {
      evaluate: async () => ({
        supported: false,
        reason: 'required internal media-upload modules are unavailable',
        evidence: [],
      }),
    };
    const service = createAudioStickerService({
      config: ctx.config,
      logger: silentLogger(),
      getClient: () => ({ pupPage: page }),
    });
    await service.ensureBridge();
    assert.equal(service.canAttemptEmbedded(), false);
    assert.ok(service.getDisabledReason());

    service.resetBridge();
    assert.equal(service.canAttemptEmbedded(), true);
    assert.equal(service.getDisabledReason(), null);
  } finally {
    await ctx.cleanup();
  }
});

test('extractAudio aligns a negative-start source to sample zero', { timeout: 60_000 }, async () => {
  const ctx = await createTestDb();
  const dir = await makeTempDir('audio-granule');
  try {
    const sourcePath = path.join(dir, 'negative-start.mkv');
    const outputPath = path.join(dir, 'audio.ogg');
    await makeNegativeStartAudio(sourcePath);

    const result = await extractAudio(sourcePath, outputPath, {
      config: ctx.config,
      logger: silentLogger(),
    });

    assert.equal(result.mime, 'audio/ogg');
    assert.ok(result.bytes > 0);
    // A 2 s Opus file packs 50 × 20 ms frames (48 000 samples) into its first
    // data page. A granule below that (for example 47 990 for a -0.023 s
    // source) is what Kaleidoscope rejects with "dangerous score 90"; keeping
    // the first sample at PTS 0 makes the page valid again.
    assert.equal(await firstOggAudioPageGranule(outputPath), 48_000);
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    await ctx.cleanup();
  }
});
