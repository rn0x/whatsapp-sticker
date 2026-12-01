import fs from 'node:fs/promises';
import path from 'node:path';
import { enforceRateLimit } from '../domain/ratelimit.mjs';
import { reserveQuota, consumeQuota, releaseQuota } from '../domain/quota.mjs';
import { resolveRights } from '../domain/settings.mjs';
import { stickerCacheKey } from '../domain/dedup.mjs';
import { convertToSticker, detectMediaType } from '../sticker/pipeline.mjs';
import { extractAudio } from '../sticker/audio-sticker.mjs';
import { SOUND_STICKER_AUDIO_MIME } from '../sticker/sound-sticker.mjs';
import {
  isAppError,
  TransientError,
  UnsupportedMediaError,
  MediaTooLargeError,
  isRetryable,
  userMessageFor,
} from '../util/errors.mjs';
import {
  extensionForMime,
  removeDir,
  safeJoin,
  sha256File,
  statSafe,
  taskDir,
} from '../util/media-io.mjs';

function payloadOf(job) {
  try {
    return JSON.parse(job.payload_json);
  } catch {
    return {};
  }
}

export function createJobWorker({
  service,
  repos,
  queue,
  sender,
  config,
  logger,
  audioService,
  cooldown,
}) {
  async function notifyUser(job, payload, text, suffix = 'error') {
    try {
      queue.enqueueText({
        chatWaId: payload.chatWaId,
        userWaId: payload.userWaId,
        text,
        idempotencyKey: `job-notice:${job.id}:${suffix}`,
        priority: 8,
        quotedMessageId: payload.quotedMessageId ?? null,
      });
    } catch (error) {
      logger.error({ job_id: job.id, err: error.message }, 'failed to enqueue user notice');
    }
  }

  async function handleText(job, payload) {
    const chat = repos.chats.getById(job.chat_id);
    if (!chat) throw new TransientError('Text job references an unknown chat');
    await sender.sendText(chat.wa_id, payload.text, {
      quotedMessageId: payload.quotedMessageId ?? null,
    });
    return { sent: true, kind: 'text' };
  }

  function missingSourceError(payload, message) {
    if (payload.kind === 'audio' || payload.kind === 'video_audio') {
      return new UnsupportedMediaError(message, {
        userMessage:
          'تعذّر تنزيل الصوت من الرسالة. قد تكون قديمة أو لم تعد متاحة. أعد إرسالها ثم ردّ عليها بالأمر #audio.',
      });
    }
    return new UnsupportedMediaError(message);
  }

  async function downloadSource(job, payload) {
    const client = service.getClient();
    let message;
    try {
      message = await client.getMessageById(payload.sourceMessageId);
    } catch (error) {
      throw new TransientError(`Unable to load source message: ${error.message}`);
    }
    if (!message) {
      throw missingSourceError(payload, 'Source message is no longer available');
    }
    if (!message.hasMedia) {
      throw missingSourceError(payload, 'The referenced message has no downloadable media');
    }
    let media;
    try {
      media = await message.downloadMedia();
    } catch (error) {
      throw new TransientError(`Media download failed: ${error.message}`);
    }
    if (!media?.data) {
      throw missingSourceError(payload, 'WhatsApp did not return any media for this message');
    }
    const buffer = Buffer.from(media.data, 'base64');
    if (buffer.length === 0) throw new UnsupportedMediaError('Downloaded media is empty');
    if (buffer.length > config.sticker.maxInputBytes) {
      throw new MediaTooLargeError(
        `Media exceeds the configured input size limit (${buffer.length} bytes)`,
        {
          userMessage: `حجم الملف كبير جدًا. الحد الأقصى هو ${Math.floor(
            config.sticker.maxInputBytes / (1024 * 1024),
          )} ميغابايت.`,
        },
      );
    }

    const dir = taskDir(config.paths.tmpDir, job.id);
    await fs.mkdir(dir, { recursive: true });
    const rawPath = safeJoin(dir, 'input.bin');
    await fs.writeFile(rawPath, buffer);
    const detected = await detectMediaType(rawPath);
    const sha256 = await sha256File(rawPath);
    const ext = extensionForMime(detected.mime);
    const finalPath = safeJoin(config.paths.mediaDir, 'sources', `${sha256}.${ext}`);
    const existing = await statSafe(finalPath);
    if (!existing?.isFile()) {
      await fs.mkdir(path.dirname(finalPath), { recursive: true });
      await fs.rename(rawPath, finalPath);
    } else {
      await fs.unlink(rawPath).catch(() => {});
    }
    repos.mediaCache.put({
      sha256,
      path: finalPath,
      bytes: buffer.length,
      mime: detected.mime,
    });
    return {
      sha256,
      path: finalPath,
      bytes: buffer.length,
      mime: detected.mime,
      dir,
      declaredMime: media.mimetype,
    };
  }

  async function handleIngest(job, payload, ctx) {
    let source = null;
    try {
      if (payload.automatic && !payload.skipRateLimit) {
        enforceRateLimit({
          repos,
          config,
          userId: job.user_id,
          chatId: job.chat_id,
          isGroup: payload.chatWaId?.endsWith('@g.us') ?? false,
        });
      }
      source = await downloadSource(job, payload);
      const automatic = Boolean(payload.automatic);
      if (automatic && config.rateLimit.cooldownSeconds > 0) {
        const duplicate = cooldown.isDuplicate(
          `auto-media:${job.user_id}:${source.sha256}`,
          config.rateLimit.cooldownSeconds * 1000,
        );
        if (duplicate) {
          logger.debug(
            { job_id: job.id, sha: source.sha256.slice(0, 12) },
            'duplicate automatic media skipped',
          );
          return { skipped: 'cooldown', sha256: source.sha256 };
        }
      }

      const audioKind = payload.kind === 'audio' || payload.kind === 'video_audio';
      const stickerType = audioKind ? 'audio_sticker' : 'sticker';
      const key = `sticker:${payload.chatWaId}:${payload.userWaId}:${payload.requestMessageId}:${source.sha256}`;
      const enqueued = queue.enqueue({
        idempotencyKey: key,
        chatWaId: payload.chatWaId,
        userWaId: payload.userWaId,
        type: stickerType,
        priority: 0,
        payload: {
          sourceSha256: source.sha256,
          sourceMime: source.mime,
          sourceBytes: source.bytes,
          sourceKind: payload.kind,
          explicitAudio: Boolean(payload.explicitAudio),
          chatWaId: payload.chatWaId,
          userWaId: payload.userWaId,
          requestMessageId: payload.requestMessageId,
          quotedMessageId: payload.quotedMessageId ?? payload.requestMessageId,
          skipRateLimit: Boolean(payload.skipRateLimit),
          automatic,
        },
      });
      return {
        sha256: source.sha256,
        mime: source.mime,
        bytes: source.bytes,
        stickerJobId: enqueued.job.id,
        stickerCreated: enqueued.created,
      };
    } finally {
      if (source?.dir) await removeDir(source.dir);
    }
  }

  async function resolveJobRights(job) {
    const user = repos.users.getById(job.user_id);
    const chat = repos.chats.getById(job.chat_id);
    return resolveRights({ user, chat, settings: repos.settings, config });
  }

  async function sourceForJob(payload) {
    const cached = repos.mediaCache.get(payload.sourceSha256);
    const ext = extensionForMime(payload.sourceMime);
    const fallbackPath = safeJoin(
      config.paths.mediaDir,
      'sources',
      `${payload.sourceSha256}.${ext}`,
    );
    let sourcePath = cached?.path ?? fallbackPath;
    let stat = await statSafe(sourcePath);
    if (!stat?.isFile() && sourcePath !== fallbackPath) {
      sourcePath = fallbackPath;
      stat = await statSafe(sourcePath);
    }
    if (!stat?.isFile()) {
      throw new TransientError('Cached source media is missing');
    }
    if (!cached || cached.path !== sourcePath) {
      repos.mediaCache.put({
        sha256: payload.sourceSha256,
        path: sourcePath,
        bytes: stat.size,
        mime: payload.sourceMime,
      });
    }
    repos.mediaCache.acquire(payload.sourceSha256);
    return { sourcePath, bytes: stat.size, mime: payload.sourceMime };
  }

  async function buildStickerOutput(job, payload, ctx, source) {
    const cacheKey = stickerCacheKey(payload.sourceSha256, {
      dimension: config.sticker.dimension,
      quality: config.sticker.quality,
    });
    const cachedOutput = repos.mediaCache.get(cacheKey);
    let outputPath = cachedOutput?.path ?? safeJoin(config.paths.mediaDir, 'stickers', `${cacheKey}.webp`);
    let outputStat = await statSafe(outputPath);

    if (!outputStat?.isFile()) {
      const dir = taskDir(config.paths.tmpDir, job.id);
      await fs.mkdir(dir, { recursive: true });
      const tempOutput = safeJoin(dir, 'sticker.webp');
      try {
        const conversion = await convertToSticker(source.sourcePath, tempOutput, {
          config,
          signal: ctx.signal,
          logger,
          declaredMime: payload.sourceMime,
        });
        outputPath = safeJoin(config.paths.mediaDir, 'stickers', `${cacheKey}.webp`);
        await fs.mkdir(path.dirname(outputPath), { recursive: true });
        await fs.rename(tempOutput, outputPath);
        outputStat = await statSafe(outputPath);
        repos.mediaCache.put({
          sha256: cacheKey,
          path: outputPath,
          bytes: conversion.bytes,
          mime: conversion.mime,
        });
      } finally {
        await removeDir(dir);
      }
    }

    if (!outputStat?.isFile()) {
      throw new TransientError('Sticker output file is missing after conversion');
    }

    return { cacheKey, outputPath, outputStat, cachedOutput };
  }

  async function handleSticker(job, payload, ctx) {
    const reservation = reserveQuota({
      repos,
      config,
      userId: job.user_id,
      jobId: job.id,
    });
    if (reservation.consumed) {
      return { deduplicated: true, reason: 'quota already consumed' };
    }

    let sourceAcquired = false;
    let outputAcquired = false;
    let quotaConsumed = false;
    let cacheKey = null;

    try {
      const source = await sourceForJob(payload);
      sourceAcquired = true;
      const rights = await resolveJobRights(job);
      const output = await buildStickerOutput(job, payload, ctx, source);
      cacheKey = output.cacheKey;
      repos.mediaCache.acquire(cacheKey);
      outputAcquired = true;

      await sender.sendSticker(payload.chatWaId, output.outputPath, {
        rights,
        quotedMessageId: payload.quotedMessageId ?? null,
      });
      consumeQuota({ repos, jobId: job.id });
      quotaConsumed = true;
      return {
        cacheKey,
        bytes: output.outputStat.size,
        animated: String(payload.sourceMime ?? '').startsWith('video/') ? true : undefined,
        reused: Boolean(output.cachedOutput),
      };
    } finally {
      if (outputAcquired && cacheKey) repos.mediaCache.release(cacheKey);
      if (sourceAcquired) repos.mediaCache.release(payload.sourceSha256);
      if (!quotaConsumed) releaseQuota({ repos, jobId: job.id });
    }
  }

  async function sendAudioStickerWithFallback(
    job,
    payload,
    { rights, stickerPath, audioPath, audioMime, audioDuration, audioBytes },
  ) {
    const quotedMessageId = payload.quotedMessageId ?? null;
    let bridgeSupported = false;
    if (typeof audioService.ensureBridge === 'function') {
      const bridge = await audioService.ensureBridge();
      bridgeSupported = Boolean(bridge?.supported);
    } else if (typeof audioService.canAttemptEmbedded === 'function') {
      bridgeSupported = Boolean(audioService.canAttemptEmbedded());
    }

    if (
      bridgeSupported &&
      typeof sender.sendSoundSticker === 'function' &&
      audioService.canAttemptEmbedded?.() !== false
    ) {
      try {
        await sender.sendSoundSticker(payload.chatWaId, stickerPath, audioPath, {
          rights,
          quotedMessageId,
          audioMime: audioMime ?? SOUND_STICKER_AUDIO_MIME,
          audioDuration,
        });
        audioService.markEmbeddedSuccess?.();
        return { mode: 'embedded', audioBytes };
      } catch (error) {
        audioService.markEmbeddedFailure?.(error.message);
        logger.warn(
          { job_id: job.id, err: error.message },
          'embedded sound sticker send failed; using sticker plus voice-note fallback',
        );
      }
    }

    await sender.sendSticker(payload.chatWaId, stickerPath, {
      rights,
      quotedMessageId,
    });
    await sender.sendAudio(payload.chatWaId, audioPath, { quotedMessageId });
    return { mode: 'fallback', audioBytes };
  }

  async function handleAudioSticker(job, payload, ctx) {
    const explicit = Boolean(payload.explicitAudio);
    if (!config.features.audioStickers && !explicit) {
      await notifyUser(
        job,
        payload,
        'التحويل التلقائي للصوت غير مفعّل حاليًا. ردّ على الرسالة الصوتية بالأمر #audio لتحويلها إلى ملصق صوتي.',
        'audio-disabled',
      );
      return { disabled: true };
    }

    const reservation = reserveQuota({
      repos,
      config,
      userId: job.user_id,
      jobId: job.id,
    });
    if (reservation.consumed) return { deduplicated: true, reason: 'quota already consumed' };

    let sourceAcquired = false;
    let outputAcquired = false;
    let quotaConsumed = false;
    let cacheKey = null;
    const dir = taskDir(config.paths.tmpDir, job.id);
    await fs.mkdir(dir, { recursive: true });

    try {
      const source = await sourceForJob(payload);
      sourceAcquired = true;
      const rights = await resolveJobRights(job);

      let result;
      if (payload.sourceKind === 'video_audio') {
        const output = await buildStickerOutput(job, payload, ctx, source);
        cacheKey = output.cacheKey;
        repos.mediaCache.acquire(cacheKey);
        outputAcquired = true;

        const audioPath = safeJoin(dir, 'audio.ogg');
        const audio = await extractAudio(source.sourcePath, audioPath, {
          config,
          signal: ctx.signal,
          logger,
          userMessage:
            'تعذّر استخراج الصوت من الفيديو. تأكد من أن الفيديو يحتوي على مسار صوتي.',
        });
        result = await sendAudioStickerWithFallback(job, payload, {
          rights,
          stickerPath: output.outputPath,
          audioPath: audio.outputPath,
          audioMime: SOUND_STICKER_AUDIO_MIME,
          audioDuration: audio.duration,
          audioBytes: audio.bytes,
        });
      } else {
        const audioResult = await audioService.processAudioSticker({
          sourcePath: source.sourcePath,
          jobDir: dir,
          rights,
          explicit,
        });

        if (audioResult.mode === 'disabled') {
          await notifyUser(
            job,
            payload,
            'التحويل التلقائي للصوت غير مفعّل حاليًا. ردّ على الرسالة الصوتية بالأمر #audio لتحويلها إلى ملصق صوتي.',
            'audio-disabled',
          );
          return { disabled: true };
        }

        result = await sendAudioStickerWithFallback(job, payload, {
          rights,
          stickerPath: audioResult.stickerPath,
          audioPath: audioResult.audioPath,
          audioMime: audioResult.audioMime,
          audioDuration: audioResult.audioDuration,
          audioBytes: audioResult.audioBytes,
        });
      }

      consumeQuota({ repos, jobId: job.id });
      quotaConsumed = true;
      return { mode: result.mode, audioBytes: result.audioBytes };
    } finally {
      if (outputAcquired && cacheKey) repos.mediaCache.release(cacheKey);
      await removeDir(dir);
      if (sourceAcquired) repos.mediaCache.release(payload.sourceSha256);
      if (!quotaConsumed) releaseQuota({ repos, jobId: job.id });
    }
  }

  async function run(job, ctx) {
    const payload = payloadOf(job);
    switch (job.type) {
      case 'text':
        return handleText(job, payload);
      case 'ingest':
        return handleIngest(job, payload, ctx);
      case 'sticker':
        return handleSticker(job, payload, ctx);
      case 'audio_sticker':
        return handleAudioSticker(job, payload, ctx);
      default:
        throw new UnsupportedMediaError(`Unknown job type: ${job.type}`);
    }
  }

  return async function worker(job, ctx) {
    try {
      return await run(job, ctx);
    } catch (error) {
      const payload = payloadOf(job);
      const userFacing =
        isAppError(error) && error.expose && error.code !== 'RATE_LIMITED';
      if (userFacing && (!isRetryable(error) || error.code === 'QUOTA_EXCEEDED')) {
        await notifyUser(job, payload, userMessageFor(error), 'user-error');
      }
      throw error;
    }
  };
}

export function createDeadLetterHandler({ repos, config, logger, queue }) {
  return async function onDead(job, error) {
    logger.error(
      { job_id: job.id, type: job.type, err: error?.message ?? job.last_error },
      'dead letter recorded',
    );
    const payload = (() => {
      try {
        return JSON.parse(job.payload_json);
      } catch {
        return {};
      }
    })();
    // Admin alerts are text jobs too; never alert about an alert (no recursion).
    if (payload.adminAlert || !config.adminNumbers.length) return;
    const text = [
      '⚠️ مهمة ميتة في بوت الملصقات',
      `النوع: ${job.type}`,
      `المعرف: ${job.id.slice(0, 12)}`,
      `السبب: ${String(error?.message ?? job.last_error ?? 'unknown').slice(0, 180)}`,
      payload.chatWaId ? `المحادثة: ${String(payload.chatWaId).slice(0, 6)}***` : null,
    ]
      .filter(Boolean)
      .join('\n');
    for (const number of config.adminNumbers) {
      const waId = `${number}@c.us`;
      try {
        repos.users.upsert(waId);
        repos.chats.upsert(waId, 'private', config.modes.defaultPrivate);
        queue.enqueueText({
          chatWaId: waId,
          userWaId: waId,
          text,
          idempotencyKey: `dead-alert:${job.id}:${number}`,
          priority: 9,
          extraPayload: { adminAlert: true },
        });
      } catch (enqueueError) {
        logger.warn({ err: enqueueError.message }, 'failed to queue a global admin alert');
      }
    }
  };
}
