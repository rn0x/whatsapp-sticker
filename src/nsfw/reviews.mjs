import { statSafe } from '../util/media-io.mjs';
import { JobAbortedError } from '../util/errors.mjs';
import { claimNotice } from '../domain/notices.mjs';

const ACTIVE_JOB_STATES = new Set(['queued', 'running', 'retrying']);

function chatType(chatWaId) {
  return String(chatWaId ?? '').endsWith('@g.us') ? 'مجموعة' : 'خاصة';
}

export function reviewAlertText({ review, payload, config, previewAvailable = true }) {
  const score = (Number(review.score) * 100).toFixed(1);
  const member = payload?.memberName ? `${payload.memberName} (${review.user_wa_id})` : review.user_wa_id;
  return [
    '🚫 محتوى محتمل غير مناسب',
    `المعرف: ${review.short_id}`,
    `النوع: ${review.job_type === 'audio_sticker' ? 'فيديو لملصق صوتي' : 'وسائط مرئية'}`,
    `الصيغة: ${review.source_mime}`,
    `الدرجة: ${score}% (الحد ${(config.nsfw.threshold * 100).toFixed(0)}%)`,
    `الإطارات المفحوصة: ${review.frames}`,
    `المرسل: ${member}`,
    `المحادثة: ${chatType(review.chat_wa_id)} (${review.chat_wa_id})`,
    previewAvailable
      ? 'أُرفق المحتوى الأصلي للمعاينة فقط، ولن يُنشأ الملصق حتى تقرر.'
      : 'تعذّر إرفاق المعاينة الأصلية، ولن يُنشأ الملصق حتى تقرر. يمكنك الموافقة أو الرفض من المعرف أدناه.',
    '',
    // Wrap commands in inline code so WhatsApp renders them as a tappable
    // monospace chip that is easy to copy.
    `للموافقة: \`#nsfw approve ${review.short_id}\``,
    `للرفض: \`#nsfw reject ${review.short_id}\``,
    `للموافقة على الكل: \`#nsfw approve all\``,
    `للرفض على الكل: \`#nsfw reject all\``,
  ].join('\n');
}

export function notifyAdminsOfReview({ repos, queue, config, logger, review, payload }) {
  if (!config.adminNumbers.length) {
    logger?.warn(
      { review: review.short_id },
      'NSFW review created but ADMIN_NUMBERS is empty; nobody can approve it',
    );
    return 0;
  }

  let sent = 0;
  const caption = reviewAlertText({ review, payload, config });
  const fallbackText = reviewAlertText({ review, payload, config, previewAvailable: false });
  for (const number of config.adminNumbers) {
    const waId = `${number}@c.us`;
    try {
      repos.users.upsert(waId);
      repos.chats.upsert(waId, 'private', config.modes.defaultPrivate);
      // Send the held media itself with the review text as its caption, so the
      // admin can see what they are approving. If the media cannot be sent, the
      // dead-letter handler queues `fallbackText` instead.
      queue.enqueue({
        idempotencyKey: `nsfw-preview:${review.id}:${number}`,
        chatWaId: waId,
        userWaId: waId,
        type: 'nsfw_preview',
        priority: 9,
        payload: {
          adminAlert: true,
          adminNumber: number,
          nsfwReviewId: review.id,
          sourceSha256: review.source_sha256,
          sourceMime: review.source_mime,
          caption,
          fallbackText,
          chatWaId: waId,
          userWaId: waId,
        },
      });
      sent += 1;
    } catch (error) {
      logger?.warn(
        { err: error.message, admin: number.slice(0, 4) + '***' },
        'failed to queue an NSFW admin alert',
      );
    }
  }
  return sent;
}

export async function createHeldReview({
  repos,
  queue,
  config,
  logger,
  job,
  payload,
  source,
  verdict,
  signal,
}) {
  if (signal?.aborted) throw new JobAbortedError();

  const existing = repos.nsfwReviews.findPendingByJobSource(job.id, payload.sourceSha256);
  if (existing) {
    logger?.info(
      { review: existing.short_id, job_id: job.id },
      'reusing the pending NSFW review for a retried job',
    );
    return existing;
  }

  // The worker holds one temporary reference for the duration of the job. This
  // extra reference keeps the source on disk while an admin decides.
  repos.mediaCache.acquire(payload.sourceSha256);

  let review;
  try {
    review = repos.nsfwReviews.create(
      {
        jobId: job.id,
        jobType: job.type,
        chatId: job.chat_id,
        userId: job.user_id,
        chatWaId: payload.chatWaId,
        userWaId: payload.userWaId,
        requestMessageId: payload.requestMessageId ?? null,
        sourceSha256: payload.sourceSha256,
        sourceMime: source.mime,
        sourceKind: payload.sourceKind ?? null,
        score: verdict.score,
        frames: verdict.frames,
        payloadJson: JSON.stringify(payload),
      },
      Date.now(),
    );
  } catch (error) {
    repos.mediaCache.release(payload.sourceSha256);
    throw error;
  }

  repos.audit.record(
    {
      action: 'nsfw.block',
      target: review.id,
      detail: {
        short_id: review.short_id,
        job_id: job.id,
        chat_wa_id: review.chat_wa_id,
        user_wa_id: review.user_wa_id,
        source_sha256: review.source_sha256.slice(0, 16),
        mime: review.source_mime,
        score: review.score,
        frames: review.frames,
      },
    },
    review.created_at,
  );

  logger?.info(
    {
      review: review.short_id,
      job_id: job.id,
      score: review.score,
      frames: review.frames,
      mime: review.source_mime,
    },
    'visual media held for NSFW review',
  );

  notifyAdminsOfReview({ repos, queue, config, logger, review, payload });
  return review;
}

export async function screenSource({
  nsfwService,
  repos,
  queue,
  config,
  logger,
  job,
  payload,
  source,
  signal,
}) {
  if (!nsfwService?.enabled) return { blocked: false };
  if (!/^(image|video)\//i.test(String(source.mime ?? ''))) {
    return { blocked: false, skipped: 'not-visual' };
  }
  if (payload.nsfwOverride) {
    logger?.info({ job_id: job.id, review: payload.nsfwReviewId ?? null }, 'NSFW check bypassed by admin approval');
    return { blocked: false, overridden: true };
  }

  const verdict = await nsfwService.classifySource({
    sourcePath: source.sourcePath,
    mime: source.mime,
    signal,
  });
  if (!verdict.blocked) {
    logger?.debug(
      { job_id: job.id, score: verdict.score, frames: verdict.frames },
      'NSFW check passed',
    );
    return { blocked: false, score: verdict.score, frames: verdict.frames };
  }

  const review = await createHeldReview({
    repos,
    queue,
    config,
    logger,
    job,
    payload,
    source,
    verdict,
    signal,
  });
  return { blocked: true, score: verdict.score, frames: verdict.frames, review };
}

export function releaseReviewPin({ repos, logger, reviewId }) {
  if (!reviewId) return false;
  const review = repos.nsfwReviews.getById(reviewId);
  if (!review || !review.pin_held) return false;
  repos.mediaCache.release(review.source_sha256);
  repos.nsfwReviews.clearPin(review.id);
  logger?.debug({ review: review.short_id }, 'released NSFW review media pin');
  return true;
}

export function releasePayloadPin({ repos, logger, payload }) {
  if (!payload?.nsfwReleasePin || !payload?.nsfwReviewId) return false;
  return releaseReviewPin({ repos, logger, reviewId: payload.nsfwReviewId });
}

export async function expireNsfwReviews({ repos, logger, config, now = Date.now() }) {
  const cutoff = now - config.nsfw.reviewTtlMs;
  const expired = repos.nsfwReviews.listExpired(cutoff, 100);
  let count = 0;
  for (const review of expired) {
    const updated = repos.nsfwReviews.expire(review.id, { note: 'expired' }, now);
    if (!updated) continue;
    // `expire` clears pin_held, so use the row we selected before the update.
    if (review.pin_held) repos.mediaCache.release(updated.source_sha256);
    repos.audit.record(
      {
        action: 'nsfw.expire',
        target: updated.id,
        detail: { short_id: updated.short_id, score: updated.score },
      },
      now,
    );
    count += 1;
    logger?.info({ review: updated.short_id }, 'NSFW review expired');
  }
  return count;
}

/**
 * Rebuild media pins after startup `resetRefs()` and clean pins whose job is
 * gone or finished. Runs before the startup media sweep.
 */
export async function reconcileNsfwPins({ repos, logger, now = Date.now(), repin = true }) {
  const pinned = repos.nsfwReviews.listPinned();
  let pinnedCount = 0;
  let released = 0;

  for (const review of pinned) {
    const media = repos.mediaCache.get(review.source_sha256);
    const stat = media?.path ? await statSafe(media.path) : null;
    const sourceExists = Boolean(stat?.isFile());

    if (review.status === 'pending') {
      if (!sourceExists) {
        repos.nsfwReviews.expire(review.id, { note: 'source media missing' }, now);
        if (media) repos.mediaCache.release(review.source_sha256);
        repos.nsfwReviews.clearPin(review.id);
        repos.audit.record(
          { action: 'nsfw.expire', target: review.id, detail: { reason: 'source media missing' } },
          now,
        );
        logger?.warn({ review: review.short_id }, 'NSFW review expired because its source is missing');
        released += 1;
        continue;
      }
      // `repin` is only true at startup, right after resetRefs() zeroed every
      // reference count. During periodic sweeps the pin is already counted.
      if (repin) repos.mediaCache.acquire(review.source_sha256, now);
      pinnedCount += 1;
      continue;
    }

    if (review.status === 'approved') {
      const job = review.approved_job_id ? repos.jobs.getById(review.approved_job_id) : null;
      const active = job && ACTIVE_JOB_STATES.has(job.state);
      if (active && sourceExists) {
        if (repin) repos.mediaCache.acquire(review.source_sha256, now);
        pinnedCount += 1;
      } else {
        if (media) repos.mediaCache.release(review.source_sha256);
        repos.nsfwReviews.clearPin(review.id);
        released += 1;
      }
      continue;
    }

    // rejected / expired
    if (media) repos.mediaCache.release(review.source_sha256);
    repos.nsfwReviews.clearPin(review.id);
    released += 1;
  }

  if (pinnedCount || released) {
    logger?.info({ pinned: pinnedCount, released }, 'NSFW review pins reconciled');
  }
  return { pinned: pinnedCount, released };
}

export async function approveReview({ repos, queue, config, logger, review, actorId, now = Date.now() }) {
  if (review.status !== 'pending') return { ok: false, reason: 'resolved' };

  const media = repos.mediaCache.get(review.source_sha256);
  const stat = media?.path ? await statSafe(media.path) : null;
  if (!media || !stat?.isFile()) {
    repos.nsfwReviews.expire(review.id, { note: 'source media missing' }, now);
    if (media && review.pin_held) repos.mediaCache.release(review.source_sha256);
    repos.nsfwReviews.clearPin(review.id);
    repos.audit.record(
      { action: 'nsfw.expire', target: review.id, detail: { reason: 'source media missing before approval' } },
      now,
    );
    return { ok: false, reason: 'source-missing' };
  }

  let original;
  try {
    original = JSON.parse(review.payload_json);
  } catch {
    return { ok: false, reason: 'invalid-payload' };
  }

  const payload = {
    ...original,
    // An approved job is already vetted by a human; skip the automatic-video
    // grace period so the approved sticker is not cancelled by a stale #audio
    // request from the original message.
    automatic: false,
    nsfwOverride: true,
    nsfwReviewId: review.id,
    nsfwReleasePin: true,
  };

  // Enqueue first: if this throws, the review stays pending and the admin can
  // retry. The idempotency key makes a repeated approval a no-op.
  const enqueued = queue.enqueue({
    idempotencyKey: `nsfw-approve:${review.id}`,
    chatWaId: review.chat_wa_id,
    userWaId: review.user_wa_id,
    type: review.job_type,
    payload,
    priority: 5,
    now,
  });

  const approved = repos.nsfwReviews.approve(
    review.id,
    { actorId, jobId: enqueued.job.id, note: 'approved via #nsfw' },
    now,
  );
  if (!approved) {
    // A concurrent reject/expire won the conditional update. The enqueue above
    // created a job only if this approval was the first one; kill that orphan
    // instead of letting it send the sticker after a rejection. If another
    // admin already approved, `created` is false and the existing job is valid.
    if (enqueued.created) {
      repos.jobs.markDead(enqueued.job.id, 'NSFW review resolved concurrently', now);
    }
    return { ok: false, reason: 'resolved', job: enqueued.job };
  }

  repos.audit.record(
    {
      action: 'nsfw.approve',
      target: review.id,
      detail: {
        short_id: review.short_id,
        job_id: enqueued.job.id,
        score: review.score,
        created: enqueued.created,
      },
    },
    now,
  );
  logger?.info(
    { review: review.short_id, job_id: enqueued.job.id },
    'NSFW review approved',
  );
  return { ok: true, review: approved, job: enqueued.job, created: enqueued.created };
}

export async function rejectReview({
  repos,
  queue,
  config = null,
  logger,
  review,
  actorId,
  now = Date.now(),
}) {
  if (review.status !== 'pending') return { ok: false, reason: 'resolved' };

  const rejected = repos.nsfwReviews.reject(
    review.id,
    { actorId, note: 'rejected via #nsfw' },
    now,
  );
  if (!rejected) return { ok: false, reason: 'resolved' };

  if (review.pin_held) repos.mediaCache.release(rejected.source_sha256);
  repos.audit.record(
    {
      action: 'nsfw.reject',
      target: rejected.id,
      detail: { short_id: rejected.short_id, score: rejected.score },
    },
    now,
  );

  if (!String(rejected.chat_wa_id).endsWith('@g.us')) {
    // Bulk rejection must not become its own spam source. Apply the same
    // durable error budget as other terminal user notices when config is given.
    const budget = config
      ? claimNotice({ repos, config, userId: rejected.user_id, kind: 'error', now })
      : { allowed: true };
    if (budget.allowed) {
      try {
        queue.enqueueText({
          chatWaId: rejected.chat_wa_id,
          userWaId: rejected.user_wa_id,
          text: 'تعذّر إنشاء الملصق من هذا المحتوى بعد المراجعة.',
          idempotencyKey: `nsfw-rejected:${rejected.id}`,
          priority: 7,
        });
      } catch (error) {
        logger?.warn({ err: error.message }, 'failed to queue NSFW rejection notice');
      }
    }
  }

  logger?.info({ review: rejected.short_id }, 'NSFW review rejected');
  return { ok: true, review: rejected };
}
