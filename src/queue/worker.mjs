import fs from 'node:fs/promises';
import path from 'node:path';
import { enforceRateLimit } from '../domain/ratelimit.mjs';
import {
  reserveQuota,
  consumeQuota,
  releaseQuota,
  quotaStatus,
} from '../domain/quota.mjs';
import { claimNotice } from '../domain/notices.mjs';
import { resolveRights } from '../domain/settings.mjs';
import { stickerCacheKey } from '../domain/dedup.mjs';
import { isAudioRequested } from '../domain/audio-requests.mjs';
import { clientBotName, contactDisplayName } from '../whatsapp/identity.mjs';
import { createAdminResolver, normalizeNumber } from '../whatsapp/admin.mjs';
import { isValidWaId } from '../util/ids.mjs';
import { sleep } from '../util/clock.mjs';
import { convertToSticker, detectMediaType } from '../sticker/pipeline.mjs';
import { extractAudio } from '../sticker/audio-sticker.mjs';
import { SOUND_STICKER_AUDIO_MIME } from '../sticker/sound-sticker.mjs';
import { screenSource, releasePayloadPin } from '../nsfw/reviews.mjs';
import {
  isAppError,
  AudioStickerError,
  SoundStickerPreparationError,
  TransientError,
  UnsupportedMediaError,
  MediaTooLargeError,
  CorruptMediaError,
  QuotaExceededError,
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

// Videos are often followed by a separate "#audio" reply. Give that reply a
// brief window to arrive before an automatic video-to-sticker job sends, so the
// user gets the sound sticker they asked for instead of a normal sticker plus a
// sound sticker.
const AUTO_VIDEO_AUDIO_GRACE_MS = 3_000;
const EXPLICIT_AUDIO_DEDUPE_MS = 30_000;
const AUTO_STICKER_DEDUPE_MS = 30_000;
const NSFW_HELD_MESSAGE =
  '🛑 تم إيقاف هذا المحتوى للمراجعة، ولن يتم إنشاء الملصق الآن. سيراجعه مشرف البوت.';

function isAudioPayload(payload) {
  return (
    payload?.kind === 'audio' ||
    payload?.kind === 'video_audio' ||
    payload?.sourceKind === 'audio' ||
    payload?.sourceKind === 'video_audio'
  );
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
  nsfwService,
}) {
  async function notifyUser(job, payload, text, suffix = 'error', { budgetKind = null } = {}) {
    try {
      if (budgetKind) {
        const budget = claimNotice({
          repos,
          config,
          userId: job.user_id,
          kind: budgetKind,
        });
        if (!budget.allowed) {
          logger.debug(
            { job_id: job.id, kind: budgetKind, sent: budget.sent },
            'user notice suppressed by notice budget',
          );
          return false;
        }
      }
      queue.enqueueText({
        chatWaId: payload.chatWaId,
        userWaId: payload.userWaId,
        text,
        idempotencyKey: `job-notice:${job.id}:${suffix}`,
        priority: 8,
        quotedMessageId: payload.quotedMessageId ?? null,
      });
      return true;
    } catch (error) {
      logger.error({ job_id: job.id, err: error.message }, 'failed to enqueue user notice');
      return false;
    }
  }

  async function handleText(job, payload) {
    const chat = repos.chats.getById(job.chat_id);
    if (!chat) throw new TransientError('Text job references an unknown chat');
    if (!isValidWaId(chat.wa_id)) {
      logger.warn(
        { job_id: job.id, chat_wa_id: chat.wa_id },
        'text job dropped because the chat id is not a valid WhatsApp id',
      );
      return { skipped: 'invalid-chat' };
    }
    await sender.sendText(chat.wa_id, payload.text, {
      quotedMessageId: payload.quotedMessageId ?? null,
      urgent: Boolean(payload.adminAlert),
    });
    return { sent: true, kind: 'text' };
  }

  async function handleNsfwPreview(job, payload) {
    const chat = repos.chats.getById(job.chat_id);
    if (!chat) throw new TransientError('NSFW preview job references an unknown chat');
    let sourceAcquired = false;
    try {
      const source = await sourceForJob(payload);
      sourceAcquired = true;
      await sender.sendMediaPreview(chat.wa_id, source.sourcePath, source.mime, {
        caption: payload.caption ?? null,
        urgent: Boolean(payload.adminAlert),
      });
      return { sent: true, kind: 'nsfw_preview' };
    } finally {
      if (sourceAcquired) repos.mediaCache.release(payload.sourceSha256);
    }
  }

  function missingSourceError(payload, message) {
    if (isAudioPayload(payload)) {
      return new UnsupportedMediaError(message, {
        userMessage:
          'تعذّر تنزيل الصوت من الرسالة. قد تكون قديمة أو لم تعد متاحة. أعد إرسالها ثم ردّ عليها بالأمر #audio.',
      });
    }
    return new UnsupportedMediaError(message);
  }

  function transientSourceError(payload, message) {
    return new TransientError(message, {
      expose: true,
      userMessage: isAudioPayload(payload)
        ? 'تعذّر تنزيل الفيديو أو الصوت من واتساب بعد عدة محاولات. تأكد أن الرسالة ما زالت متاحة، ثم أعد إرسالها وردّ عليها #audio.'
        : 'تعذّر تنزيل الوسائط من واتساب بعد عدة محاولات. أعد إرسال الملف ثم جرّب #sticker.',
    });
  }

  async function downloadSource(job, payload) {
    const client = service.getClient();
    let message;
    try {
      message = await client.getMessageById(payload.sourceMessageId);
    } catch (error) {
      throw transientSourceError(payload, `Unable to load source message: ${error.message}`);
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
      throw transientSourceError(payload, `Media download failed: ${error.message}`);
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
      if (payload.automatic && !payload.skipRateLimit && !payload.isAdmin) {
        enforceRateLimit({
          repos,
          config,
          userId: job.user_id,
          chatId: job.chat_id,
          isGroup: payload.chatWaId?.endsWith('@g.us') ?? false,
        });

        // Check the quota *before* downloading, hashing, and screening a file.
        // There is no point spending bandwidth/CPU on media that cannot be
        // converted today. Global admins are exempt.
        const quota = quotaStatus({
          repos,
          config,
          userId: job.user_id,
          unlimited: Boolean(payload.isAdmin),
        });
        if (!quota.unlimited && quota.remaining <= 0) {
          const retryAfterMs = quota.nextExpiryAt
            ? Math.max(1_000, quota.nextExpiryAt - Date.now())
            : config.quota.windowMs;
          throw new QuotaExceededError(retryAfterMs);
        }
      }

      // Stop a second album item before downloading it. This prevents the
      // second copy from producing a second ack or a misleading "file too
      // large" error when the first item is already being processed.
      const audioIngestBurst =
        payload.kind === 'audio' || payload.kind === 'video_audio';
      if (
        audioIngestBurst &&
        cooldown?.isDuplicate(
          `audio-ingest-burst:${job.user_id}:${job.chat_id}`,
          config.sends.audioBurstMs,
        )
      ) {
        logger.info(
          { job_id: job.id, chat_id: job.chat_id },
          'duplicate audio ingest burst skipped',
        );
        return { skipped: 'duplicate-audio-burst' };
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

      // Two WhatsApp events can carry the same video with different message ids.
      // Deduplicate by content hash so one video cannot produce two sound
      // stickers, even if it arrives through two different message objects.
      if (
        audioKind &&
        cooldown?.isDuplicate(
          `audio-content:${job.user_id}:${source.sha256}`,
          60_000,
        )
      ) {
        logger.info(
          { job_id: job.id, sha: source.sha256.slice(0, 12) },
          'duplicate audio content skipped',
        );
        return { skipped: 'duplicate-audio-content', sha256: source.sha256 };
      }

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
          sourceMessageId: payload.sourceMessageId ?? null,
          explicitAudio: Boolean(payload.explicitAudio),
          chatWaId: payload.chatWaId,
          userWaId: payload.userWaId,
          requestMessageId: payload.requestMessageId,
          quotedMessageId: payload.quotedMessageId ?? payload.requestMessageId,
          skipRateLimit: Boolean(payload.skipRateLimit),
          isAdmin: Boolean(payload.isAdmin),
          automatic,
          memberName: payload.memberName ?? null,
          botName: payload.botName ?? null,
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

  async function resolveMemberName(payload) {
    if (payload?.memberName) return payload.memberName;
    try {
      const client = service.getClient();
      if (typeof client?.getContactById !== 'function' || !payload?.userWaId) return null;
      const contact = await client.getContactById(payload.userWaId);
      return contactDisplayName(contact);
    } catch (error) {
      logger.debug(
        { err: error.message, user_id: payload?.userWaId },
        'failed to resolve member display name',
      );
      return null;
    }
  }

  function resolveBotName(payload) {
    try {
      return (
        service.getBotName?.() ??
        clientBotName(service.getClient?.()) ??
        payload?.botName ??
        null
      );
    } catch (error) {
      logger.debug({ err: error.message }, 'failed to resolve bot display name');
      return payload?.botName ?? null;
    }
  }

  async function resolveJobRights(job, payload) {
    const user = repos.users.getById(job.user_id);
    const memberName = await resolveMemberName(payload);
    return resolveRights({
      user,
      settings: repos.settings,
      config,
      memberName,
      botName: resolveBotName(payload),
    });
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
      throw transientSourceError(payload, 'Cached source media is missing');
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
    return {
      sourcePath,
      bytes: stat.size,
      mime: payload.sourceMime,
      sha256: payload.sourceSha256,
    };
  }

  function claimStickerSend(job, sourceSha256, kind, burstMs) {
    const entries = [
      {
        key: `send:${kind}:${job.chat_id}:${job.user_id}:${sourceSha256}`,
        ttlMs: config.sends.ttlMs,
        chatId: job.chat_id,
        userId: job.user_id,
        sourceSha256,
        kind,
        jobId: job.id,
      },
    ];
    if (burstMs > 0) {
      entries.push({
        key: `send-burst:${kind}:${job.chat_id}:${job.user_id}`,
        ttlMs: burstMs,
        chatId: job.chat_id,
        userId: job.user_id,
        sourceSha256,
        kind,
        jobId: job.id,
      });
    }
    return repos.sends.claimMany(entries);
  }

  async function buildStickerOutput(
    job,
    payload,
    ctx,
    source,
    { static: staticOutput = false, maxDurationSec = config.sticker.maxDurationSec } = {},
  ) {
    const cacheKey = stickerCacheKey(payload.sourceSha256, {
      dimension: config.sticker.dimension,
      quality: config.sticker.quality,
      // v7/v8: square center-crop, animated sound-sticker covers, a cover
      // duration matched to the extracted audio, and the adaptive size ladder.
      version: staticOutput ? 8 : 7,
      duration: maxDurationSec,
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
          static: staticOutput,
          maxDurationSec,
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
      throw new TransientError('Sticker output file is missing after conversion', {
        expose: true,
        userMessage: 'تعذّر إنشاء الملصق بعد المعالجة. أعد إرسال الملف ثم جرّب مرة أخرى.',
      });
    }

    return { cacheKey, outputPath, outputStat, cachedOutput };
  }

  async function handleSticker(job, payload, ctx) {
    const automaticVideo =
      Boolean(payload.automatic) &&
      config.features.audioExperimental &&
      String(payload.sourceMime ?? '').startsWith('video/');
    const sourceRef = payload.sourceMessageId ?? payload.requestMessageId;

    // Layer 1: limits. Reserve quota before any waiting, downloading, NSFW
    // screening, or conversion work.
    const reservation = reserveQuota({
      repos,
      config,
      userId: job.user_id,
      jobId: job.id,
      unlimited: Boolean(payload.isAdmin),
    });
    if (reservation.consumed) {
      return { deduplicated: true, reason: 'quota already consumed' };
    }

    // Give a following "#audio" reply a moment to arrive. Without this, the
    // automatic sticker can be sent first and the user receives two stickers
    // for one video (a normal one and a sound one).
    if (automaticVideo) {
      try {
        await sleep(AUTO_VIDEO_AUDIO_GRACE_MS);
      } catch (error) {
        releaseQuota({ repos, jobId: job.id });
        throw error;
      }
      if (isAudioRequested(payload.chatWaId, sourceRef)) {
        releaseQuota({ repos, jobId: job.id });
        logger.info(
          { job_id: job.id, source: sourceRef },
          'automatic sticker skipped because an explicit audio sticker was requested',
        );
        return { skipped: 'explicit-audio' };
      }
    }

    let sourceAcquired = false;
    let outputAcquired = false;
    let quotaConsumed = false;
    let jobFinished = false;
    let cacheKey = null;

    try {
      const source = await sourceForJob(payload);
      sourceAcquired = true;

      // If the user already asked for the sound version, do not spend CPU on a
      // normal sticker that would be cancelled right before sending.
      if (isAudioRequested(payload.chatWaId, sourceRef)) {
        logger.info(
          { job_id: job.id, source: sourceRef },
          'sticker cancelled before conversion because an audio sticker was requested',
        );
        jobFinished = true;
        return { skipped: 'explicit-audio' };
      }

      // In AUTO mode a redelivered message (or a second WhatsApp event for the
      // same file) can create a second ingest job with the same content hash.
      // Suppress the duplicate automatic send without blocking an explicit
      // #sticker request for the same source.
      const autoSentKey = `auto-sticker-sent:${job.user_id}:${job.chat_id}:${source.sha256}`;
      if (payload.automatic && cooldown?.has?.(autoSentKey)) {
        logger.info(
          { job_id: job.id, sha: source.sha256.slice(0, 12) },
          'duplicate automatic sticker send skipped',
        );
        jobFinished = true;
        return { deduplicated: true, reason: 'recent automatic sticker' };
      }

      const screening = await screenSource({
        nsfwService,
        repos,
        queue,
        config,
        logger,
        job,
        payload,
        source,
        signal: ctx.signal,
      });
      if (screening.blocked) {
        await notifyUser(job, payload, NSFW_HELD_MESSAGE, 'nsfw-held');
        return {
          blocked: 'nsfw',
          reviewId: screening.review.id,
          reviewShortId: screening.review.short_id,
          score: screening.score,
          frames: screening.frames,
        };
      }

      const rights = await resolveJobRights(job, payload);
      const output = await buildStickerOutput(job, payload, ctx, source);

      // This applies to explicit #sticker requests too: if an #audio request
      // for the same source arrived while the sticker was being prepared, send
      // only the sound sticker instead of two stickers for one video.
      if (isAudioRequested(payload.chatWaId, sourceRef)) {
        logger.info(
          { job_id: job.id, source: sourceRef },
          'sticker send cancelled because an explicit audio sticker was requested',
        );
        jobFinished = true;
        return { skipped: 'explicit-audio' };
      }

      if (payload.automatic) {
        const sendClaim = claimStickerSend(
          job,
          source.sha256,
          'sticker',
          config.sends.stickerBurstMs,
        );
        if (!sendClaim.claimed) {
          logger.info(
            {
              job_id: job.id,
              existing_job: sendClaim.existing?.job_id ?? null,
              reason: 'duplicate automatic sticker send',
            },
            'duplicate automatic sticker send suppressed',
          );
          jobFinished = true;
          return { deduplicated: true, reason: 'duplicate sticker send' };
        }
      }

      cacheKey = output.cacheKey;
      repos.mediaCache.acquire(cacheKey);
      outputAcquired = true;

      await sender.sendSticker(payload.chatWaId, output.outputPath, {
        rights,
        quotedMessageId: payload.quotedMessageId ?? null,
      });
      consumeQuota({ repos, jobId: job.id });
      quotaConsumed = true;
      jobFinished = true;
      if (payload.automatic) cooldown?.mark?.(autoSentKey, AUTO_STICKER_DEDUPE_MS);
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
      if (jobFinished) releasePayloadPin({ repos, logger, payload });
    }
  }

  async function embeddedStickerSupport() {
    if (typeof sender.sendSoundSticker !== 'function') {
      return { supported: false, reason: 'sender has no sound-sticker support' };
    }
    if (
      typeof audioService.canAttemptEmbedded === 'function' &&
      audioService.canAttemptEmbedded() === false
    ) {
      return { supported: false, reason: 'embedded sound stickers are disabled' };
    }
    if (typeof audioService.ensureBridge !== 'function') {
      return { supported: false, reason: 'audio service has no bridge' };
    }

    let bridge;
    try {
      bridge = await audioService.ensureBridge();
    } catch (error) {
      // Probing can fail while WhatsApp Web is reloading. That is temporary,
      // so let the queue retry instead of reporting a permanent failure.
      throw new TransientError(`Sound-sticker bridge probe failed: ${error.message}`, {
        expose: true,
        userMessage:
          'تعذّر تجهيز الملصق الصوتي الآن. تأكد أن البوت متصل بواتساب، ثم ردّ على الرسالة بالأمر #audio مرة أخرى.',
      });
    }

    if (!bridge?.supported && bridge?.reason === 'puppeteer page is not available') {
      throw new TransientError('WhatsApp page is not available for the sound-sticker bridge', {
        expose: true,
        userMessage:
          'تعذّر الوصول إلى واتساب الآن لإرسال الملصق الصوتي. انتظر قليلًا حتى يعود الاتصال، ثم أعد المحاولة.',
      });
    }

    return { supported: Boolean(bridge?.supported), reason: bridge?.reason ?? null };
  }

  function bridgeUnavailableError(reason) {
    return new AudioStickerError(
      `Embedded sound sticker is unavailable: ${reason ?? 'unknown reason'}`,
      {
        userMessage:
          'الملصق الصوتي غير متاح حاليًا على هذا البوت، ولم أُرسل أي ملصق أو صوت بديل. ردّ على الرسالة بالأمر #sticker للحصول على ملصق عادي دون صوت.',
      },
    );
  }

  async function assertEmbeddedStickerAvailable() {
    const support = await embeddedStickerSupport();
    if (!support.supported) throw bridgeUnavailableError(support.reason);
  }

  async function sendEmbeddedSoundSticker(
    job,
    payload,
    { rights, stickerPath, audioPath, audioMime, audioDuration, audioBytes },
  ) {
    const quotedMessageId = payload.quotedMessageId ?? null;
    try {
      await sender.sendSoundSticker(payload.chatWaId, stickerPath, audioPath, {
        rights,
        quotedMessageId,
        audioMime: audioMime ?? SOUND_STICKER_AUDIO_MIME,
        audioDuration,
      });
    } catch (error) {
      if (error instanceof SoundStickerPreparationError) {
        // The upload failed before sendMessage was called, so retrying cannot
        // create a duplicate sticker. Keep the cached bridge for the retry (the
        // page may just be re-injecting its helpers) and reset it only after the
        // final attempt so the next user request probes again.
        const finalAttempt =
          Number(job.attempts ?? 0) + 1 >= Number(job.max_attempts ?? 1);
        if (finalAttempt) audioService.resetBridge?.();
        logger.warn(
          { job_id: job.id, err: error.message, final_attempt: finalAttempt },
          'sound-sticker preparation failed; safe retry scheduled',
        );
        throw error;
      }

      audioService.markEmbeddedFailure?.(error.message);
      logger.warn(
        { job_id: job.id, err: error.message },
        'embedded sound sticker send failed; no fallback will be sent',
      );
      // The send may have reached WhatsApp before it failed. Never retry or
      // send a partial sticker/voice note, otherwise the user could receive a
      // duplicate or a mismatched pair.
      if (error instanceof AudioStickerError) throw error;
      throw new AudioStickerError(`Sound-sticker send failed: ${error.message}`, {
        cause: error,
        userMessage:
          'تعذّر تأكيد إرسال الملصق الصوتي، ولم أُرسل ملصقًا أو مقطع صوت بديل. لم أُعد المحاولة تلقائيًا لتجنّب إرسال نسخة مكررة. إذا لم يصلك الملصق، انتظر قليلًا ثم ردّ على الرسالة بالأمر #audio.',
      });
    }
    audioService.markEmbeddedSuccess?.();
    return { mode: 'embedded', audioBytes };
  }

  async function handleAudioSticker(job, payload, ctx) {
    const explicit = Boolean(payload.explicitAudio);
    const reservation = reserveQuota({
      repos,
      config,
      userId: job.user_id,
      jobId: job.id,
      unlimited: Boolean(payload.isAdmin),
    });
    if (reservation.consumed) return { deduplicated: true, reason: 'quota already consumed' };

    let sourceAcquired = false;
    let outputAcquired = false;
    let quotaConsumed = false;
    let jobFinished = false;
    let cacheKey = null;
    const dir = taskDir(config.paths.tmpDir, job.id);

    try {
      await fs.mkdir(dir, { recursive: true });
      const source = await sourceForJob(payload);
      sourceAcquired = true;

      const screening = await screenSource({
        nsfwService,
        repos,
        queue,
        config,
        logger,
        job,
        payload,
        source,
        signal: ctx.signal,
      });
      if (screening.blocked) {
        await notifyUser(job, payload, NSFW_HELD_MESSAGE, 'nsfw-held');
        return {
          blocked: 'nsfw',
          reviewId: screening.review.id,
          reviewShortId: screening.review.short_id,
          score: screening.score,
          frames: screening.frames,
        };
      }

      // Limits are checked first (above), then NSFW (above), and only now do we
      // probe the sound-sticker bridge and spend CPU on conversion.
      await assertEmbeddedStickerAvailable();

      const rights = await resolveJobRights(job, payload);

      // Protect against a repeated request for the same media (for example a
      // WhatsApp message redelivery or the user sending the same video twice).
      const sentKey = `audio-sent:${job.user_id}:${job.chat_id}:${source.sha256}`;
      if (explicit && cooldown?.has?.(sentKey)) {
        logger.info(
          { job_id: job.id, sha: source.sha256.slice(0, 12) },
          'duplicate explicit audio request skipped',
        );
        jobFinished = true;
        return { deduplicated: true, reason: 'recent identical audio sticker' };
      }

      let result;
      let activeSendClaim = null;
      try {
      if (payload.sourceKind === 'video_audio') {
        // Extract the audio first so the animated cover can use the same
        // duration. Otherwise a 6s cover loops while a 9s audio keeps playing.
        const audioPath = safeJoin(dir, 'audio.ogg');
        const audio = await extractAudio(source.sourcePath, audioPath, {
          config,
          signal: ctx.signal,
          logger,
          userMessage:
            'تعذّر استخراج الصوت من الفيديو. تأكد من أن الفيديو يحتوي على مسار صوتي.',
        });
        const coverDuration =
          Number.isFinite(audio.duration) && audio.duration > 0
            ? Math.min(audio.duration, config.features.audioMaxDurationSec)
            : config.features.audioMaxDurationSec;

        // Use an animated cover so the video remains visible and moves like a
        // normal video sticker. The pipeline center-crops videos to a square,
        // which prevents transparent/black letterbox bars on tall or wide
        // videos and avoids a black-looking sticker.
        const output = await buildStickerOutput(job, payload, ctx, source, {
          maxDurationSec: coverDuration,
        });
        cacheKey = output.cacheKey;
        repos.mediaCache.acquire(cacheKey);
        outputAcquired = true;

        activeSendClaim = claimStickerSend(
          job,
          source.sha256,
          'audio',
          config.sends.audioBurstMs,
        );
        if (!activeSendClaim.claimed) {
          logger.info(
            {
              job_id: job.id,
              existing_job: activeSendClaim.existing?.job_id ?? null,
            },
            'duplicate audio send suppressed',
          );
          jobFinished = true;
          return { deduplicated: true, reason: 'duplicate audio send' };
        }

        result = await sendEmbeddedSoundSticker(job, payload, {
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
        });

        if (audioResult.mode === 'disabled') {
          await notifyUser(
            job,
            payload,
            'التحويل التلقائي للصوت غير مفعّل حاليًا. ردّ على الرسالة الصوتية بالأمر #audio لتحويلها إلى ملصق صوتي.',
            'audio-disabled',
          );
          jobFinished = true;
          return { disabled: true };
        }

        activeSendClaim = claimStickerSend(
          job,
          source.sha256,
          'audio',
          config.sends.audioBurstMs,
        );
        if (!activeSendClaim.claimed) {
          logger.info(
            {
              job_id: job.id,
              existing_job: activeSendClaim.existing?.job_id ?? null,
            },
            'duplicate audio send suppressed',
          );
          jobFinished = true;
          return { deduplicated: true, reason: 'duplicate audio send' };
        }

        result = await sendEmbeddedSoundSticker(job, payload, {
          rights,
          stickerPath: audioResult.stickerPath,
          audioPath: audioResult.audioPath,
          audioMime: audioResult.audioMime,
          audioDuration: audioResult.audioDuration,
          audioBytes: audioResult.audioBytes,
        });
      }
      } catch (error) {
        if (error instanceof CorruptMediaError) {
          // A silent video or an unreadable voice note is a user error, not a
          // queue failure. Notify once and stop without creating a dead letter.
          if (activeSendClaim?.keys) repos.sends.release(activeSendClaim.keys);
          logger.warn(
            { job_id: job.id, err: error.message },
            'audio sticker skipped because the source cannot be converted',
          );
          await notifyUser(
            job,
            payload,
            error.userMessage ?? 'تعذّر استخراج الصوت من هذا الملف. أرسل فيديو بصوت أو رسالة صوتية.',
            'audio-corrupt',
            { budgetKind: 'error' },
          );
          jobFinished = true;
          return { skipped: 'corrupt-audio' };
        }
        // Preparation fails before sendMessage, so the claim can be released
        // safely and the queue can retry without risking a duplicate.
        if (error instanceof SoundStickerPreparationError && activeSendClaim?.keys) {
          repos.sends.release(activeSendClaim.keys);
        }
        throw error;
      }

      consumeQuota({ repos, jobId: job.id });
      quotaConsumed = true;
      jobFinished = true;
      if (explicit) cooldown?.mark?.(sentKey, EXPLICIT_AUDIO_DEDUPE_MS);
      return { mode: result.mode, audioBytes: result.audioBytes };
    } finally {
      if (outputAcquired && cacheKey) repos.mediaCache.release(cacheKey);
      await removeDir(dir);
      if (sourceAcquired) repos.mediaCache.release(payload.sourceSha256);
      if (!quotaConsumed) releaseQuota({ repos, jobId: job.id });
      if (jobFinished) releasePayloadPin({ repos, logger, payload });
    }
  }

  async function run(job, ctx) {
    const payload = payloadOf(job);
    switch (job.type) {
      case 'text':
        return handleText(job, payload);
      case 'nsfw_preview':
        return handleNsfwPreview(job, payload);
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
      // Quota notices are sent by the dead-letter handler, where they share the
      // same persistent budget as every other terminal notice. Sending them
      // here too would double-count and could still spam the user.
      const userFacing =
        isAppError(error) &&
        error.expose &&
        error.code !== 'RATE_LIMITED' &&
        error.code !== 'QUOTA_EXCEEDED';
      // Admin alerts are never user-facing. The dead-letter handler sends the
      // text fallback for a failed NSFW preview instead.
      if (!payload.adminAlert && userFacing && !isRetryable(error)) {
        await notifyUser(job, payload, userMessageFor(error), 'user-error', {
          budgetKind: 'error',
        });
      }
      throw error;
    }
  };
}

function deadUserMessage(job, error, payload) {
  if (isAppError(error) && error.expose && error.userMessage) return error.userMessage;
  if (job.type === 'audio_sticker' || isAudioPayload(payload)) {
    return 'تعذّر إكمال الملصق الصوتي بعد عدة محاولات. تأكد أن الفيديو يحتوي على صوت وأنه ما زال متاحًا، ثم أعد إرساله وردّ عليه #audio.';
  }
  if (job.type === 'sticker' || job.type === 'ingest') {
    return 'تعذّرت معالجة الوسائط بعد عدة محاولات. أعد إرسال الملف ثم جرّب #sticker أو #audio.';
  }
  return null;
}

export function createDeadLetterHandler({ repos, config, logger, queue, service = null }) {
  let adminResolver = null;

  async function resolveRequesterPhone(userWaId) {
    if (!service || !userWaId) return null;
    try {
      adminResolver ??= createAdminResolver({ service, config, logger });
      return await adminResolver.resolvePhone(userWaId);
    } catch (resolutionError) {
      logger.debug(
        { err: resolutionError.message },
        'failed to resolve the dead-letter requester phone',
      );
      return null;
    }
  }

  return async function onDead(job, error) {
    const errorMessage = error?.message ?? job.last_error ?? 'unknown';
    logger.error(
      {
        job_id: job.id,
        type: job.type,
        attempts: job.attempts,
        err: errorMessage,
        stack: error?.stack ?? null,
        code: error?.code ?? null,
      },
      'dead letter recorded',
    );
    const payload = (() => {
      try {
        return JSON.parse(job.payload_json);
      } catch {
        return {};
      }
    })();

    // Never notify about an admin alert (that would create a notification loop).
    // A failed NSFW preview still needs its text fallback, because it may be the
    // only copy of the review message the admin would receive.
    if (payload.adminAlert) {
      if (job.type === 'nsfw_preview' && payload.fallbackText) {
        try {
          queue.enqueueText({
            chatWaId: payload.chatWaId,
            userWaId: payload.userWaId,
            text: payload.fallbackText,
            idempotencyKey: `nsfw-alert-fallback:${payload.nsfwReviewId}:${
              payload.adminNumber ?? payload.chatWaId
            }`,
            priority: 9,
            extraPayload: { adminAlert: true },
          });
          logger.warn(
            { review: payload.nsfwReviewId, admin: String(payload.adminNumber ?? '').slice(0, 4) + '***' },
            'NSFW preview failed; queued the text alert fallback',
          );
        } catch (fallbackError) {
          logger.warn(
            { err: fallbackError.message, review: payload.nsfwReviewId },
            'failed to queue the NSFW text alert fallback',
          );
        }
      }
      return;
    }

    // An approved NSFW job keeps its source pinned across retries. Once the job
    // is dead, it will never run again, so release the pin now.
    try {
      releasePayloadPin({ repos, logger, payload });
    } catch (pinError) {
      logger.warn({ err: pinError.message }, 'failed to release an NSFW review pin');
    }

    // A text job is already a reply. If it dies, queueing another text job would
    // create a loop, so only media jobs get a user-facing failure notice.
    const userMessage = deadUserMessage(job, error, payload);
    const noticeKey = `job-notice:${job.id}:user-error`;
    // The worker may already have queued this exact notice. Check the durable
    // key before spending one unit of the user's notice budget.
    if (userMessage && !queue.hasKey?.(noticeKey)) {
      const budgetKind = error?.code === 'QUOTA_EXCEEDED' ? 'quota' : 'error';
      const budget = claimNotice({
        repos,
        config,
        userId: job.user_id,
        kind: budgetKind,
      });
      if (!budget.allowed) {
        logger.info(
          { job_id: job.id, kind: budgetKind, sent: budget.sent },
          'dead-letter user notice suppressed by notice budget',
        );
      } else {
        try {
          queue.enqueueText({
            chatWaId: payload.chatWaId,
            userWaId: payload.userWaId,
            text: userMessage,
            // Same key as the worker's early notice. The durable queue dedupes
            // this, so a user never receives the same error twice.
            idempotencyKey: noticeKey,
            priority: 8,
            quotedMessageId: payload.quotedMessageId ?? null,
          });
        } catch (enqueueError) {
          logger.warn({ err: enqueueError.message }, 'failed to queue a user dead-letter notice');
        }
      }
    }

    if (!config.adminNumbers.length) return;

    // Dead-letter admin alerts can also become spam during an outage. Keep the
    // full detail in logs/errors.log and cap the WhatsApp alerts.
    const adminBudget = claimNotice({
      repos,
      config,
      userId: '__dead_letter_admin__',
      kind: 'admin-dead',
    });
    if (!adminBudget.allowed) {
      logger.warn(
        { job_id: job.id, sent: adminBudget.sent },
        'dead-letter admin alert suppressed by notice budget; see errors log',
      );
      return;
    }

    const text = [
      '⚠️ مهمة ميتة في بوت الملصقات',
      `النوع: ${job.type}`,
      `المعرف: ${job.id.slice(0, 12)}`,
      `المحاولات: ${Number(job.attempts ?? 0) + 1}`,
      `السبب: ${String(errorMessage).slice(0, 180)}`,
      payload.chatWaId ? `المحادثة: ${String(payload.chatWaId).slice(0, 6)}***` : null,
    ]
      .filter(Boolean)
      .join('\n');

    // WhatsApp often delivers a private chat as a LID (@lid), not as the admin's
    // phone PN. Resolve it once so the owner does not receive the internal
    // dead-letter alert in the same conversation as the friendly error.
    const requesterPhone = await resolveRequesterPhone(payload.userWaId);
    const isGroupChat = String(payload.chatWaId ?? '').endsWith('@g.us');

    for (const number of config.adminNumbers) {
      const waId = `${number}@c.us`;
      const requesterDigits = String(payload.userWaId ?? '')
        .split('@')[0]
        .replace(/\D/g, '');
      const samePrivateRequester =
        !isGroupChat && requesterDigits.length > 0 && requesterDigits === number;
      const sameResolvedRequester =
        !isGroupChat && requesterPhone && normalizeNumber(waId) === requesterPhone;
      if (
        String(payload.chatWaId ?? '') === waId ||
        samePrivateRequester ||
        sameResolvedRequester
      ) {
        logger.info(
          { job_id: job.id, admin: number.slice(0, 4) + '***' },
          'dead-letter admin alert skipped because the admin is the requester',
        );
        continue;
      }
      try {
        repos.users.upsert(waId);
        repos.chats.upsert(waId, 'private');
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
