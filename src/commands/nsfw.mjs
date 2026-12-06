import { approveReview, rejectReview, reviewAlertText } from '../nsfw/reviews.mjs';
import { statSafe } from '../util/media-io.mjs';
import { messageIdOf, replyText, requireGlobalAdmin, usage } from './helpers.mjs';

const HELP = [
  '🛡️ مراجعة المحتوى',
  'الأوامر (في محادثة خاصة مع البوت):',
  '`#nsfw list` — عرض المراجعات المعلقة',
  '`#nsfw preview <id>` — إعادة إرسال معاينة المحتوى',
  '`#nsfw approve <id>` — الموافقة وإنشاء الملصق',
  '`#nsfw reject <id>` — رفض المحتوى',
  '`#nsfw approve all` — الموافقة على جميع المراجعات المعلقة',
  '`#nsfw reject all` — رفض جميع المراجعات المعلقة',
].join('\n');

function ageText(ms) {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes} دقيقة`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} ساعة`;
  return `${Math.floor(hours / 24)} يوم`;
}

function kindText(review) {
  if (review.job_type === 'audio_sticker') return 'فيديو/صوت';
  return String(review.source_mime ?? '').startsWith('video/') ? 'فيديو' : 'صورة';
}

function resolvePending(ctx, code) {
  const normalized = String(code ?? '').trim().toLowerCase();
  if (!normalized) return { error: 'missing' };
  const matches = ctx.repos.nsfwReviews.findPendingByPrefix(normalized);
  if (matches.length === 1) return { review: matches[0] };
  if (matches.length > 1) return { error: 'ambiguous' };
  const existing = ctx.repos.nsfwReviews.getByShortId(normalized);
  if (existing) return { error: 'resolved', review: existing };
  return { error: 'not-found' };
}

function resolutionErrorText(code) {
  switch (code) {
    case 'missing':
      return usage(['#nsfw preview <id>', '#nsfw approve <id>', '#nsfw reject <id>']);
    case 'ambiguous':
      return 'المعرف غير كافٍ. استخدم الأحرف الثمانية كاملة من رسالة التنبيه.';
    case 'not-found':
      return 'لا توجد مراجعة معلقة بهذا المعرف. استخدم #nsfw list لعرض المراجعات.';
    default:
      return 'تعذّرت معالجة المراجعة.';
  }
}

export async function nsfwCommand(ctx) {
  requireGlobalAdmin(ctx);
  if (ctx.isGroup) {
    replyText(ctx, 'استخدم أمر #nsfw في محادثة خاصة مع البوت.', {
      suffix: 'nsfw-dm-only',
    });
    return { handled: true };
  }

  const args = Array.isArray(ctx.command.args) ? ctx.command.args : [];
  const sub = String(args[0] ?? '').toLowerCase();

  if (!sub || sub === 'help') {
    replyText(ctx, HELP, { suffix: 'nsfw-help' });
    return { handled: true };
  }

  if (sub === 'list') {
    const pending = ctx.repos.nsfwReviews.listPending(10);
    if (pending.length === 0) {
      replyText(ctx, '✅ لا توجد مراجعات NSFW معلقة.', { suffix: 'nsfw-list-empty' });
      return { handled: true };
    }
    const now = Date.now();
    const lines = ['🛡️ المراجعات المعلقة:'];
    for (const review of pending) {
      lines.push(
        `- ${review.short_id} | ${kindText(review)} | ${(review.score * 100).toFixed(1)}% | قبل ${ageText(
          now - review.created_at,
        )} | ${review.user_wa_id}`,
      );
    }
    lines.push(
      '',
      'للموافقة على واحدة: `#nsfw approve <id>`',
      'للرفض على واحدة: `#nsfw reject <id>`',
      'للموافقة على الكل: `#nsfw approve all`',
      'للرفض على الكل: `#nsfw reject all`',
    );
    replyText(ctx, lines.join('\n'), { suffix: 'nsfw-list' });
    return { handled: true };
  }

  if (sub !== 'approve' && sub !== 'reject' && sub !== 'preview') {
    replyText(ctx, HELP, { suffix: 'nsfw-help-unknown' });
    return { handled: true };
  }

  // Bulk moderation: an admin can clear the whole pending list at once. This is
  // intentionally capped so one command cannot enqueue hundreds of media jobs.
  if ((sub === 'approve' || sub === 'reject') && String(args[1] ?? '').toLowerCase() === 'all') {
    const pending = ctx.repos.nsfwReviews.listPending(50);
    if (pending.length === 0) {
      replyText(ctx, '✅ لا توجد مراجعات معلقة لمعالجتها.', {
        suffix: `nsfw-${sub}-all-empty`,
      });
      return { handled: true };
    }

    let done = 0;
    let missing = 0;
    let already = 0;
    for (const item of pending) {
      const result =
        sub === 'approve'
          ? await approveReview({
              repos: ctx.repos,
              queue: ctx.queue,
              config: ctx.config,
              logger: ctx.logger,
              review: item,
              actorId: ctx.user.id,
            })
          : await rejectReview({
              repos: ctx.repos,
              queue: ctx.queue,
              config: ctx.config,
              logger: ctx.logger,
              review: item,
              actorId: ctx.user.id,
            });
      if (result.ok) done += 1;
      else if (result.reason === 'source-missing') missing += 1;
      else already += 1;
    }

    const verb = sub === 'approve' ? 'الموافقة' : 'الرفض';
    const remaining = ctx.repos.nsfwReviews.countPending();
    replyText(
      ctx,
      [
        `✅ تم تنفيذ ${verb} على ${done} مراجعة.`,
        missing ? `⚠️ ${missing} مراجعة لم يعد مصدرها موجودًا.` : null,
        already ? `ℹ️ ${already} مراجعة كانت معالجة مسبقًا.` : null,
        remaining > 0
          ? `ℹ️ بقي ${remaining} مراجعة معلقة. أعد الأمر لمعالجتها.`
          : '✅ لم تعد هناك مراجعات معلقة.',
      ]
        .filter(Boolean)
        .join('\n'),
      { suffix: `nsfw-${sub}-all` },
    );
    return { handled: true };
  }

  const resolved = resolvePending(ctx, args[1]);
  if (resolved.error) {
    if (resolved.error === 'resolved') {
      replyText(
        ctx,
        `هذه المراجعة (${resolved.review.short_id}) عولجت مسبقًا: ${resolved.review.status}.`,
        { suffix: `nsfw-${sub}-resolved` },
      );
    } else {
      replyText(ctx, resolutionErrorText(resolved.error), {
        suffix: `nsfw-${sub}-error`,
      });
    }
    return { handled: true };
  }

  const review = resolved.review;
  try {
    if (sub === 'preview') {
      const media = ctx.repos.mediaCache.get(review.source_sha256);
      const stat = media?.path ? await statSafe(media.path) : null;
      if (!media || !stat?.isFile()) {
        replyText(ctx, `المصدر الأصلي للمراجعة ${review.short_id} لم يعد موجودًا.`, {
          suffix: `nsfw-preview-missing-${review.short_id}`,
        });
        return { handled: true };
      }
      let original = {};
      try {
        original = JSON.parse(review.payload_json) ?? {};
      } catch {
        original = {};
      }
      const caption = reviewAlertText({ review, payload: original, config: ctx.config });
      const fallbackText = reviewAlertText({
        review,
        payload: original,
        config: ctx.config,
        previewAvailable: false,
      });
      ctx.queue.enqueue({
        idempotencyKey: `nsfw-preview-manual:${review.id}:${messageIdOf(ctx.message)}`,
        chatWaId: ctx.chatWaId,
        userWaId: ctx.userWaId,
        type: 'nsfw_preview',
        priority: 9,
        payload: {
          adminAlert: true,
          adminNumber: ctx.resolvedNumber ?? ctx.userWaId,
          nsfwReviewId: review.id,
          sourceSha256: review.source_sha256,
          sourceMime: review.source_mime,
          caption,
          fallbackText,
          chatWaId: ctx.chatWaId,
          userWaId: ctx.userWaId,
        },
      });
      replyText(ctx, `📎 تم إرسال معاينة ${review.short_id}.`, {
        suffix: `nsfw-preview-${review.short_id}`,
      });
      return { handled: true };
    }

    if (sub === 'approve') {
      const result = await approveReview({
        repos: ctx.repos,
        queue: ctx.queue,
        config: ctx.config,
        logger: ctx.logger,
        review,
        actorId: ctx.user.id,
      });
      if (!result.ok) {
        const text =
          result.reason === 'source-missing'
            ? `تعذّر إنشاء الملصق: وسائط المراجعة ${review.short_id} لم تعد موجودة، وتم إغلاقها.`
            : result.reason === 'invalid-payload'
              ? `تعذّر إنشاء الملصق: بيانات المراجعة ${review.short_id} غير صالحة.`
              : `المراجعة ${review.short_id} لم تعد معلقة.`;
        replyText(ctx, text, { suffix: `nsfw-approve-failed-${review.short_id}` });
        return { handled: true };
      }
      replyText(
        ctx,
        [
          `✅ تمت الموافقة على المراجعة ${review.short_id}.`,
          'سيُرسل الملصق إلى المحادثة الأصلية الآن.',
          `المهمة: ${result.job.id.slice(0, 12)}${result.created ? '' : ' (موجودة مسبقًا)'}`,
        ].join('\n'),
        { suffix: `nsfw-approve-${review.short_id}` },
      );
      return { handled: true };
    }

    const result = await rejectReview({
      repos: ctx.repos,
      queue: ctx.queue,
      config: ctx.config,
      logger: ctx.logger,
      review,
      actorId: ctx.user.id,
    });
    if (!result.ok) {
      replyText(ctx, `المراجعة ${review.short_id} لم تعد معلقة.`, {
        suffix: `nsfw-reject-failed-${review.short_id}`,
      });
      return { handled: true };
    }
    replyText(
      ctx,
      [
        `✅ تم رفض المحتوى ${review.short_id}.`,
        'لن يُرسل أي ملصق، وحُرّر مرجع الوسائط من الكاش.',
      ].join('\n'),
      { suffix: `nsfw-reject-${review.short_id}` },
    );
    return { handled: true };
  } catch (error) {
    ctx.logger?.error(
      { err: error.message, review: review.short_id, action: sub },
      'NSFW review action failed',
    );
    replyText(ctx, 'تعذّر تنفيذ إجراء المراجعة الآن. حاول مرة أخرى بعد قليل.', {
      suffix: `nsfw-${sub}-exception`,
    });
    return { handled: true };
  }
}
