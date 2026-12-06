import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import ffmpegPath from 'ffmpeg-static';
import sharp from 'sharp';
import { createTestDb, makeTempDir, silentLogger, testConfig } from './helpers/db.mjs';
import { createJobWorker } from '../src/queue/worker.mjs';
import { Cooldown } from '../src/domain/dedup.mjs';
import { loadNsfwLabels } from '../src/nsfw/labels.mjs';
import { extractNsfwFrames, NSFW_FRAME_BYTES } from '../src/nsfw/frames.mjs';
import {
  approveReview,
  expireNsfwReviews,
  reconcileNsfwPins,
  rejectReview,
} from '../src/nsfw/reviews.mjs';
import { nsfwCommand } from '../src/commands/nsfw.mjs';
import { createNsfwService } from '../src/nsfw/service.mjs';

sharp.cache(false);

async function pngBase64(size = 300) {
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
  const calls = { stickers: 0, texts: 0, audio: 0, previews: 0 };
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
    async sendMediaPreview() {
      calls.previews += 1;
    },
  };
}

function fakeNsfw({ blocked = true, score = 0.97 } = {}) {
  const calls = { classify: 0 };
  return {
    enabled: true,
    threshold: 0.8,
    calls,
    isReady: () => true,
    async classifySource() {
      calls.classify += 1;
      return { blocked, score, frames: 1, threshold: 0.8 };
    },
    async close() {},
  };
}

async function setupWorker(ctx, { nsfwService, sender, media }) {
  const worker = createJobWorker({
    service: fakeService(media),
    repos: ctx.repos,
    queue: ctx.queue,
    sender,
    config: ctx.config,
    logger: silentLogger(),
    audioService: {
      async processAudioSticker() {
        return { mode: 'disabled' };
      },
    },
    cooldown: new Cooldown(),
    nsfwService,
  });

  const requestId = `request-${Math.random().toString(16).slice(2)}`;
  const { job: ingestJob } = ctx.queue.enqueue({
    idempotencyKey: `ingest-${requestId}`,
    chatWaId: ctx.chats[0].wa_id,
    userWaId: ctx.users[0].wa_id,
    type: 'ingest',
    payload: {
      sourceMessageId: 'source-message@c.us',
      requestMessageId: requestId,
      kind: 'visual',
      automatic: false,
      chatWaId: ctx.chats[0].wa_id,
      userWaId: ctx.users[0].wa_id,
      quotedMessageId: requestId,
      skipRateLimit: true,
    },
  });
  const ingestResult = await worker(ingestJob, { signal: new AbortController().signal });
  const stickerJob = ctx.repos.jobs.getById(ingestResult.stickerJobId);
  const result = await worker(stickerJob, { signal: new AbortController().signal });
  return { worker, result, stickerJob, ingestResult };
}

async function blockedContext() {
  const png = await pngBase64();
  const ctx = await createTestDb({
    overrides: {
      NSFW_FILTER_ENABLED: 'true',
      NSFW_THRESHOLD: '0.8',
      ADMIN_NUMBERS: '15550001111',
    },
    users: ['sender@c.us'],
    chats: [['sender-chat@c.us', 'private', 'AUTO']],
  });
  const nsfwService = fakeNsfw();
  const sender = recordingSender();
  const setup = await setupWorker(ctx, {
    nsfwService,
    sender,
    media: { data: png, mimetype: 'image/png' },
  });
  return { ctx, nsfwService, sender, ...setup };
}

function textJobsFor(ctx, chatId) {
  return ctx.repos.jobs
    .listByChat(chatId, 50)
    .filter((row) => row.type === 'text')
    .map((row) => ({ row, payload: JSON.parse(row.payload_json) }));
}

function jobsOfType(ctx, chatId, type) {
  return ctx.repos.jobs
    .listByChat(chatId, 50)
    .filter((row) => row.type === type)
    .map((row) => ({ row, payload: JSON.parse(row.payload_json) }));
}

test('labels keep the NSFW index explicit and reject ambiguous files', async () => {
  const dir = await makeTempDir('nsfw-labels');
  try {
    const good = path.join(dir, 'good.json');
    await fs.writeFile(good, JSON.stringify({ 0: 'nsfw', 1: 'normal' }));
    const labels = await loadNsfwLabels(good);
    assert.equal(labels.nsfwIndex, 0);
    assert.equal(labels.labels[1], 'normal');

    const array = path.join(dir, 'array.json');
    await fs.writeFile(array, JSON.stringify(['normal', 'nsfw']));
    assert.equal((await loadNsfwLabels(array)).nsfwIndex, 1);

    const duplicate = path.join(dir, 'duplicate.json');
    await fs.writeFile(duplicate, JSON.stringify({ 0: 'nsfw', 1: 'NSFW' }));
    await assert.rejects(() => loadNsfwLabels(duplicate), /exactly one/);

    const missing = path.join(dir, 'missing.json');
    await assert.rejects(() => loadNsfwLabels(missing), /Unable to read/);
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('static images and videos are converted into 224x224 RGB frames', { timeout: 60_000 }, async () => {
  const dir = await makeTempDir('nsfw-frames');
  try {
    const image = path.join(dir, 'image.png');
    await fs.writeFile(image, Buffer.from(await pngBase64(96), 'base64'));
    const still = await extractNsfwFrames(image, { mime: 'image/png', maxFrames: 8 });
    assert.equal(still.length, 1);
    assert.equal(still[0].length, NSFW_FRAME_BYTES);

    const video = path.join(dir, 'clip.mp4');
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
        'color=c=red:s=240x240:d=1',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        video,
      ],
      { encoding: 'utf8' },
    );
    assert.equal(result.status, 0, result.stderr);

    const frames = await extractNsfwFrames(video, { mime: 'video/mp4', maxFrames: 4 });
    assert.ok(frames.length >= 2 && frames.length <= 4, `sampled ${frames.length} frames`);
    for (const frame of frames) {
      assert.equal(frame.length, NSFW_FRAME_BYTES);
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('animated WebP files are inspected with sharp instead of the ffmpeg WebP decoder', { timeout: 60_000 }, async () => {
  const dir = await makeTempDir('nsfw-webp');
  try {
    const webp = path.join(dir, 'animated.webp');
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
        'testsrc=size=64x64:rate=5:duration=1',
        '-c:v',
        'libwebp',
        '-loop',
        '0',
        webp,
      ],
      { encoding: 'utf8' },
    );
    assert.equal(result.status, 0, result.stderr);

    const frames = await extractNsfwFrames(webp, { mime: 'image/webp', maxFrames: 8 });
    assert.ok(frames.length >= 2, `expected animated frames, got ${frames.length}`);
    for (const frame of frames) assert.equal(frame.length, NSFW_FRAME_BYTES);
    assert.ok(
      new Set(frames.map((frame) => frame.toString('base64'))).size > 1,
      'sampled pages must not all be the same frame',
    );
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('a blocked sticker is held, pinned, and approved exactly once', { timeout: 60_000 }, async () => {
  const { ctx, nsfwService, sender, result, stickerJob } = await blockedContext();
  try {
    assert.equal(result.blocked, 'nsfw');
    assert.equal(sender.calls.stickers, 0, 'no sticker may be sent before approval');
    assert.equal(nsfwService.calls.classify, 1);

    const review = ctx.repos.nsfwReviews.getById(result.reviewId);
    assert.ok(review);
    assert.equal(review.status, 'pending');
    assert.equal(review.pin_held, 1);
    assert.equal(review.job_id, stickerJob.id);
    assert.equal(ctx.repos.mediaCache.get(review.source_sha256).ref_count, 1);

    const held = textJobsFor(ctx, ctx.chats[0].id);
    assert.equal(held.length, 1);
    assert.match(held[0].payload.text, /تم إيقاف هذا المحتوى/);

    const adminChat = ctx.repos.chats.getByWaId('15550001111@c.us');
    assert.ok(adminChat, 'the admin chat is created for the alert');
    const alerts = jobsOfType(ctx, adminChat.id, 'nsfw_preview');
    assert.equal(alerts.length, 1);
    assert.match(alerts[0].payload.caption, /#nsfw approve/);
    assert.match(alerts[0].payload.caption, /`#nsfw approve [0-9a-f]+`/);
    assert.match(alerts[0].payload.caption, new RegExp(review.short_id));
    assert.match(alerts[0].payload.caption, /أُرفق المحتوى الأصلي/);
    assert.match(alerts[0].payload.fallbackText, /تعذّر إرفاق المعاينة/);
    assert.equal(alerts[0].payload.sourceSha256, review.source_sha256);
    assert.equal(alerts[0].payload.adminAlert, true);

    const approved = await approveReview({
      repos: ctx.repos,
      queue: ctx.queue,
      config: ctx.config,
      logger: silentLogger(),
      review,
      actorId: null,
    });
    assert.equal(approved.ok, true);
    const approvedPayload = JSON.parse(approved.job.payload_json);
    assert.equal(approvedPayload.nsfwOverride, true);
    assert.equal(approvedPayload.nsfwReleasePin, true);
    assert.equal(approvedPayload.automatic, false);
    assert.equal(approvedPayload.nsfwReviewId, review.id);
    assert.equal(ctx.repos.nsfwReviews.getById(review.id).status, 'approved');
    assert.equal(ctx.repos.mediaCache.get(review.source_sha256).ref_count, 1);

    const approvedRow = ctx.repos.jobs.getById(approved.job.id);
    const approvedResult = await createJobWorker({
      service: fakeService({ data: await pngBase64(), mimetype: 'image/png' }),
      repos: ctx.repos,
      queue: ctx.queue,
      sender,
      config: ctx.config,
      logger: silentLogger(),
      audioService: { async processAudioSticker() { return { mode: 'disabled' }; } },
      cooldown: new Cooldown(),
      nsfwService,
    })(approvedRow, { signal: new AbortController().signal });

    assert.ok(approvedResult);
    assert.equal(sender.calls.stickers, 1, 'the approved sticker is sent once');
    assert.equal(nsfwService.calls.classify, 1, 'approval bypasses the classifier');
    assert.equal(ctx.repos.nsfwReviews.getById(review.id).pin_held, 0);
    assert.equal(ctx.repos.mediaCache.get(review.source_sha256).ref_count, 0);
  } finally {
    await ctx.cleanup();
  }
});

test('the NSFW alert preview sends the held media with the review caption', { timeout: 60_000 }, async () => {
  const { ctx, sender, worker, result } = await blockedContext();
  try {
    const review = ctx.repos.nsfwReviews.getById(result.reviewId);
    const adminChat = ctx.repos.chats.getByWaId('15550001111@c.us');
    const [preview] = jobsOfType(ctx, adminChat.id, 'nsfw_preview');
    assert.ok(preview, 'a preview job is queued for the admin');

    await worker(ctx.repos.jobs.getById(preview.row.id), {
      signal: new AbortController().signal,
    });

    assert.equal(sender.calls.previews, 1, 'the held media is sent as a preview');
    assert.equal(sender.calls.stickers, 0);
    assert.equal(
      ctx.repos.mediaCache.get(review.source_sha256).ref_count,
      1,
      'the review pin survives the preview send',
    );
  } finally {
    await ctx.cleanup();
  }
});

test('rejecting a review releases the pin and notifies a private requester', { timeout: 60_000 }, async () => {
  const { ctx, result } = await blockedContext();
  try {
    const review = ctx.repos.nsfwReviews.getById(result.reviewId);
    const rejected = await rejectReview({
      repos: ctx.repos,
      queue: ctx.queue,
      logger: silentLogger(),
      review,
      actorId: null,
    });
    assert.equal(rejected.ok, true);
    assert.equal(ctx.repos.nsfwReviews.getById(review.id).status, 'rejected');
    assert.equal(ctx.repos.nsfwReviews.getById(review.id).pin_held, 0);
    assert.equal(ctx.repos.mediaCache.get(review.source_sha256).ref_count, 0);

    const notices = textJobsFor(ctx, ctx.chats[0].id);
    assert.equal(notices.length, 2, 'held notice plus rejection notice');
    assert.ok(notices.some((notice) => /تعذّر إنشاء الملصق/.test(notice.payload.text)));
  } finally {
    await ctx.cleanup();
  }
});

test('a stale approval cannot send a sticker after the review was rejected', { timeout: 60_000 }, async () => {
  const { ctx, result } = await blockedContext();
  try {
    const review = ctx.repos.nsfwReviews.getById(result.reviewId);
    await rejectReview({
      repos: ctx.repos,
      queue: ctx.queue,
      logger: silentLogger(),
      review,
      actorId: null,
    });

    // Simulate an admin who loaded the pending row just before the rejection.
    const stale = { ...review };
    const approval = await approveReview({
      repos: ctx.repos,
      queue: ctx.queue,
      config: ctx.config,
      logger: silentLogger(),
      review: stale,
      actorId: null,
    });
    assert.equal(approval.ok, false);
    assert.equal(approval.reason, 'resolved');
    assert.equal(ctx.repos.jobs.getById(approval.job.id).state, 'dead');
    assert.equal(ctx.repos.mediaCache.get(review.source_sha256).ref_count, 0);
  } finally {
    await ctx.cleanup();
  }
});

test('expiring a pending review releases its pin', { timeout: 60_000 }, async () => {
  const { ctx, result } = await blockedContext();
  try {
    const review = ctx.repos.nsfwReviews.getById(result.reviewId);
    const count = await expireNsfwReviews({
      repos: ctx.repos,
      logger: silentLogger(),
      config: ctx.config,
      now: Date.now() + ctx.config.nsfw.reviewTtlMs + 1_000,
    });
    assert.equal(count, 1);
    const expired = ctx.repos.nsfwReviews.getById(review.id);
    assert.equal(expired.status, 'expired');
    assert.equal(expired.pin_held, 0);
    assert.equal(ctx.repos.mediaCache.get(review.source_sha256).ref_count, 0);
  } finally {
    await ctx.cleanup();
  }
});

test('startup reconciliation re-pins pending reviews and releases stale approvals', { timeout: 60_000 }, async () => {
  const { ctx, result } = await blockedContext();
  try {
    const review = ctx.repos.nsfwReviews.getById(result.reviewId);
    ctx.repos.mediaCache.resetRefs();
    assert.equal(ctx.repos.mediaCache.get(review.source_sha256).ref_count, 0);

    const repinned = await reconcileNsfwPins({ repos: ctx.repos, logger: silentLogger(), repin: true });
    assert.equal(repinned.pinned, 1);
    assert.equal(ctx.repos.mediaCache.get(review.source_sha256).ref_count, 1);

    const approved = await approveReview({
      repos: ctx.repos,
      queue: ctx.queue,
      config: ctx.config,
      logger: silentLogger(),
      review: ctx.repos.nsfwReviews.getById(review.id),
      actorId: null,
    });
    assert.equal(approved.ok, true);

    // Simulate the approved job finishing: the pin is no longer needed.
    ctx.db
      .prepare("UPDATE jobs SET state = 'succeeded', finished_at = ? WHERE id = ?")
      .run(Date.now(), approved.job.id);
    await reconcileNsfwPins({ repos: ctx.repos, logger: silentLogger(), repin: false });
    const after = ctx.repos.nsfwReviews.getById(review.id);
    assert.equal(after.pin_held, 0);
    assert.equal(ctx.repos.mediaCache.get(review.source_sha256).ref_count, 0);
  } finally {
    await ctx.cleanup();
  }
});

test('#nsfw is admin-only, DM-only, and lists pending reviews', { timeout: 60_000 }, async () => {
  const { ctx, result } = await blockedContext();
  try {
    const adminUser = ctx.repos.users.upsert('15550001111@c.us');
    const adminChat = ctx.repos.chats.upsert('15550001111@c.us', 'private', 'AUTO');
    const base = {
      repos: ctx.repos,
      queue: ctx.queue,
      config: ctx.config,
      logger: silentLogger(),
      chatWaId: adminChat.wa_id,
      userWaId: adminUser.wa_id,
      user: adminUser,
      isGroup: false,
      isGlobalAdmin: true,
      message: { id: { _serialized: 'admin-message-1' } },
    };

    await assert.rejects(
      () => nsfwCommand({ ...base, isGlobalAdmin: false }),
      /Global admin/,
    );

    await nsfwCommand({ ...base, isGroup: true, command: { name: 'nsfw', args: ['list'] } });
    const groupReplies = textJobsFor(ctx, adminChat.id);
    assert.ok(groupReplies.some((reply) => /محادثة خاصة/.test(reply.payload.text)));

    await nsfwCommand({ ...base, command: { name: 'nsfw', args: ['list'] } });
    const listReplies = textJobsFor(ctx, adminChat.id);
    assert.ok(
      listReplies.some(
        (reply) =>
          reply.payload.text.includes('المراجعات المعلقة') &&
          reply.payload.text.includes(result.reviewShortId),
      ),
    );

    const previewsBefore = jobsOfType(ctx, adminChat.id, 'nsfw_preview').length;
    await nsfwCommand({
      ...base,
      message: { id: { _serialized: 'admin-message-preview' } },
      command: { name: 'nsfw', args: ['preview', result.reviewShortId] },
    });
    const previews = jobsOfType(ctx, adminChat.id, 'nsfw_preview');
    assert.equal(previews.length, previewsBefore + 1, 'preview enqueues one media job');
    assert.match(
      previews[previews.length - 1].payload.caption,
      new RegExp(result.reviewShortId),
      'the preview caption includes the review id',
    );
    assert.ok(
      textJobsFor(ctx, adminChat.id).some((reply) => reply.payload.text.includes('تم إرسال معاينة')),
      'the admin gets a confirmation',
    );

    await nsfwCommand({
      ...base,
      message: { id: { _serialized: 'admin-message-2' } },
      command: { name: 'nsfw', args: ['approve', result.reviewShortId] },
    });
    const review = ctx.repos.nsfwReviews.getById(result.reviewId);
    assert.equal(review.status, 'approved');
    const jobs = ctx.repos.jobs.listByChat(ctx.chats[0].id, 50);
    const approvedJob = jobs.find((job) => {
      if (job.type !== 'sticker') return false;
      const payload = JSON.parse(job.payload_json);
      return payload.nsfwOverride === true && payload.nsfwReviewId === review.id;
    });
    assert.ok(approvedJob, 'approval enqueues the original sticker job');
  } finally {
    await ctx.cleanup();
  }
});

test('#nsfw approve all resolves every pending review in one command', { timeout: 60_000 }, async () => {
  const { ctx, result } = await blockedContext();
  try {
    const adminUser = ctx.repos.users.upsert('15550001111@c.us');
    const adminChat = ctx.repos.chats.upsert('15550001111@c.us', 'private', 'AUTO');
    await nsfwCommand({
      repos: ctx.repos,
      queue: ctx.queue,
      config: ctx.config,
      logger: silentLogger(),
      chatWaId: adminChat.wa_id,
      userWaId: adminUser.wa_id,
      user: adminUser,
      isGroup: false,
      isGlobalAdmin: true,
      message: { id: { _serialized: 'admin-bulk-approve' } },
      command: { name: 'nsfw', args: ['approve', 'all'] },
    });

    assert.equal(ctx.repos.nsfwReviews.getById(result.reviewId).status, 'approved');
    const replies = textJobsFor(ctx, adminChat.id);
    assert.ok(replies.some((reply) => /الموافقة على 1/.test(reply.payload.text)));
  } finally {
    await ctx.cleanup();
  }
});

test('#nsfw reject all resolves every pending review in one command', { timeout: 60_000 }, async () => {
  const { ctx, result } = await blockedContext();
  try {
    const adminUser = ctx.repos.users.upsert('15550001111@c.us');
    const adminChat = ctx.repos.chats.upsert('15550001111@c.us', 'private', 'AUTO');
    await nsfwCommand({
      repos: ctx.repos,
      queue: ctx.queue,
      config: ctx.config,
      logger: silentLogger(),
      chatWaId: adminChat.wa_id,
      userWaId: adminUser.wa_id,
      user: adminUser,
      isGroup: false,
      isGlobalAdmin: true,
      message: { id: { _serialized: 'admin-bulk-reject' } },
      command: { name: 'nsfw', args: ['reject', 'all'] },
    });

    assert.equal(ctx.repos.nsfwReviews.getById(result.reviewId).status, 'rejected');
    const replies = textJobsFor(ctx, adminChat.id);
    assert.ok(replies.some((reply) => /الرفض على 1/.test(reply.payload.text)));
  } finally {
    await ctx.cleanup();
  }
});

test('the real quantized ONNX model loads and scores a synthetic image', { timeout: 180_000 }, async (t) => {
  const modelPath = path.resolve('models', 'nsfw', 'nsfw_image_detection_26_quantized_model.onnx');
  const labelsPath = path.resolve('models', 'nsfw', 'labels.json');
  try {
    await fs.access(modelPath);
  } catch {
    t.skip('local NSFW model is not present');
    return;
  }

  const dir = await makeTempDir('nsfw-model');
  let service = null;
  try {
    const config = testConfig(dir, {
      NSFW_FILTER_ENABLED: 'true',
      NSFW_MODEL_PATH: modelPath,
      NSFW_LABELS_PATH: labelsPath,
    });
    service = await createNsfwService({ config, logger: silentLogger() });
    assert.equal(service.isReady(), true);
    assert.equal(service.nsfwIndex, 0);

    const image = path.join(dir, 'safe.png');
    await fs.writeFile(image, Buffer.from(await pngBase64(320), 'base64'));
    const verdict = await service.classifySource({ sourcePath: image, mime: 'image/png' });
    assert.equal(verdict.frames, 1);
    assert.ok(verdict.score >= 0 && verdict.score <= 1, `score ${verdict.score}`);
  } finally {
    await service?.close();
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
