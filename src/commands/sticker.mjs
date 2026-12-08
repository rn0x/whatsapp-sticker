import { replyText, messageIdOf } from './helpers.mjs';
import { hasConvertibleMedia, isAudioMedia } from '../whatsapp/triggers.mjs';
import { claimCommandBurst, claimMediaCommand } from '../domain/command-claims.mjs';

export async function stickerCommand(ctx) {
  const current = ctx.message;
  const quoted = ctx.quotedMessage;

  let target = null;
  if (hasConvertibleMedia(current)) target = current;
  else if (quoted && hasConvertibleMedia(quoted)) target = quoted;

  if (!target) {
    replyText(
      ctx,
      [
        'أرسل صورة أو فيديو أو GIF أو WebP أو ملصقًا صوتيًا، أو ردّ على واحدة منها، مع الأمر #sticker.',
        'للحصول على الصوت من فيديو أو رسالة صوتية استخدم #audio.',
        '',
        'Example: reply to a photo with #sticker',
      ].join('\n'),
      { suffix: 'sticker-usage' },
    );
    return { handled: true, queued: false };
  }

  const requestId = messageIdOf(current);
  const targetId = messageIdOf(target);
  const kind = isAudioMedia(target) ? 'audio' : 'visual';

  // Albums repeat the same caption for every image/video. Collapse them into a
  // single command instead of sending one sticker per album item.
  if (
    !claimCommandBurst(
      'sticker',
      ctx.chatWaId,
      ctx.userWaId,
      Date.now(),
      ctx.config.sends.commandBurstMs,
    )
  ) {
    ctx.logger.info(
      { chat_wa_id: ctx.chatWaId, source: targetId },
      'sticker command burst collapsed',
    );
    return { handled: true, queued: false, duplicate: true };
  }

  if (!claimMediaCommand('sticker', ctx.chatWaId, targetId)) {
    ctx.logger.info(
      { chat_wa_id: ctx.chatWaId, source: targetId },
      'duplicate sticker command ignored',
    );
    return { handled: true, queued: false, duplicate: true };
  }

  const { job, created } = ctx.queue.enqueue({
    idempotencyKey: `ingest:${ctx.chatWaId}:${ctx.userWaId}:${requestId}`,
    chatWaId: ctx.chatWaId,
    userWaId: ctx.userWaId,
    type: 'ingest',
    priority: 0,
    payload: {
      sourceMessageId: targetId,
      requestMessageId: requestId,
      kind,
      automatic: false,
      skipRateLimit: true,
      isAdmin: Boolean(ctx.isGlobalAdmin),
      chatWaId: ctx.chatWaId,
      userWaId: ctx.userWaId,
      quotedMessageId: requestId,
      memberName: ctx.memberName ?? null,
      botName: ctx.botName ?? null,
    },
  });

  ctx.logger.debug(
    { job_id: job.id, type: kind, created, media_source: targetId ? 'message' : 'unknown' },
    'sticker request accepted',
  );
  return { handled: true, queued: created, jobId: job.id, duplicate: !created };
}
