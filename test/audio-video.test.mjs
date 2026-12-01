import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import ffmpegPath from 'ffmpeg-static';
import { createTestDb, makeTempDir, silentLogger } from './helpers/db.mjs';
import { createJobWorker } from '../src/queue/worker.mjs';
import {
  createAudioStickerService,
  readOggOpusDuration,
} from '../src/sticker/audio-sticker.mjs';
import { Cooldown } from '../src/domain/dedup.mjs';

function recordingSender({ failSound = false } = {}) {
  const calls = { stickers: 0, texts: 0, audio: 0, sound: 0 };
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
    async sendSoundSticker() {
      calls.sound += 1;
      if (failSound) throw new Error('sound upload failed');
    },
  };
}

async function makeVideoWithAudio(filePath) {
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
      'color=c=red:s=320x320:d=1',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=1',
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

async function runVideoAudioCase({ sender, audioService }) {
  const ctx = await createTestDb({
    users: ['video-audio@c.us'],
    chats: [['video-audio-chat@c.us', 'private', 'AUTO']],
  });
  try {
    const video = await makeVideoWithAudio(path.join(ctx.dir, 'source.mp4'));
    const service = {
      isReady: () => true,
      getBotWid: () => 'bot@c.us',
      getClient: () => ({
        getMessageById: async () => ({
          hasMedia: true,
          downloadMedia: async () => ({
            data: video.toString('base64'),
            mimetype: 'video/mp4',
          }),
        }),
      }),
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
    const result = await worker(stickerJob, { signal: new AbortController().signal });
    return { result, ctx };
  } catch (error) {
    await ctx.cleanup();
    throw error;
  }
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

test('#audio on a video sends one embedded sound sticker when the bridge works', { timeout: 60_000 }, async () => {
  const sender = recordingSender();
  const audioService = embeddedAudioService();
  const { result, ctx } = await runVideoAudioCase({ sender, audioService });
  try {
    assert.equal(result.mode, 'embedded');
    assert.ok(result.audioBytes > 0);
    assert.equal(sender.calls.sound, 1);
    assert.equal(sender.calls.stickers, 0);
    assert.equal(sender.calls.audio, 0);
    assert.equal(audioService.state.successes, 1);
    assert.equal(audioService.state.failures, 0);
  } finally {
    await ctx.cleanup();
  }
});

test('#audio falls back to a sticker plus voice note when embedded send fails', { timeout: 60_000 }, async () => {
  const sender = recordingSender({ failSound: true });
  const audioService = embeddedAudioService();
  const { result, ctx } = await runVideoAudioCase({ sender, audioService });
  try {
    assert.equal(result.mode, 'fallback');
    assert.ok(result.audioBytes > 0);
    assert.equal(sender.calls.sound, 1);
    assert.equal(sender.calls.stickers, 1);
    assert.equal(sender.calls.audio, 1);
    assert.equal(audioService.state.failures, 1);
    assert.equal(audioService.state.successes, 0);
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

test('#audio on a voice note works when automatic audio is disabled', { timeout: 60_000 }, async () => {
  const ctx = await createTestDb({
    users: ['voice-audio@c.us'],
    chats: [['voice-audio-chat@c.us', 'private', 'AUTO']],
  });
  try {
    const voice = await makeVoiceNote(path.join(ctx.dir, 'voice.ogg'));
    const service = {
      isReady: () => true,
      getBotWid: () => 'bot@c.us',
      getClient: () => ({
        getMessageById: async () => ({
          hasMedia: true,
          downloadMedia: async () => ({
            data: voice.toString('base64'),
            mimetype: 'audio/ogg',
          }),
        }),
      }),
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
    const result = await worker(stickerJob, { signal: new AbortController().signal });

    assert.equal(result.mode, 'fallback');
    assert.ok(result.audioBytes > 0);
    assert.equal(sender.calls.stickers, 1);
    assert.equal(sender.calls.audio, 1);
  } finally {
    await ctx.cleanup();
  }
});

test('#audio on a voice note prefers one embedded sound sticker', { timeout: 60_000 }, async () => {
  const ctx = await createTestDb({
    users: ['voice-embedded@c.us'],
    chats: [['voice-embedded-chat@c.us', 'private', 'AUTO']],
  });
  try {
    const voice = await makeVoiceNote(path.join(ctx.dir, 'voice.ogg'));
    const service = {
      isReady: () => true,
      getBotWid: () => 'bot@c.us',
      getClient: () => ({
        getMessageById: async () => ({
          hasMedia: true,
          downloadMedia: async () => ({
            data: voice.toString('base64'),
            mimetype: 'audio/ogg',
          }),
        }),
      }),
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

test('#audio on a video sends an animated sticker plus a separate voice note', { timeout: 60_000 }, async () => {
  const ctx = await createTestDb({
    users: ['video-audio@c.us'],
    chats: [['video-audio-chat@c.us', 'private', 'AUTO']],
  });
  try {
    const video = await makeVideoWithAudio(path.join(ctx.dir, 'source.mp4'));
    const service = {
      isReady: () => true,
      getBotWid: () => 'bot@c.us',
      getClient: () => ({
        getMessageById: async () => ({
          hasMedia: true,
          downloadMedia: async () => ({
            data: video.toString('base64'),
            mimetype: 'video/mp4',
          }),
        }),
      }),
    };
    const sender = recordingSender();
    const worker = createJobWorker({
      service,
      repos: ctx.repos,
      queue: ctx.queue,
      sender,
      config: ctx.config,
      logger: silentLogger(),
      audioService: {
        getCapability: () => ({ supported: false }),
        async processAudioSticker() {
          throw new Error('the video-audio branch must not use the cover path');
        },
      },
      cooldown: new Cooldown(),
    });

    const { job: ingest } = ctx.queue.enqueue({
      idempotencyKey: 'video-audio-ingest',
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
    assert.equal(stickerJob.type, 'audio_sticker');
    const result = await worker(stickerJob, { signal: new AbortController().signal });

    assert.equal(result.mode, 'fallback');
    assert.ok(result.audioBytes > 0);
    assert.equal(sender.calls.stickers, 1);
    assert.equal(sender.calls.audio, 1);
  } finally {
    await ctx.cleanup();
  }
});
