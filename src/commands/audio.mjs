import { replyText, messageIdOf } from './helpers.mjs';
import { audioTargetKind, hasConvertibleMedia } from '../whatsapp/triggers.mjs';

export async function audioCommand(ctx) {
  const current = ctx.message;
  const quoted = ctx.quotedMessage;

  // Prefer media on the command message itself, then the quoted message. This
  // lets `#audio` be used either as a caption or as a reply to a video/voice
  // note, matching the behaviour of `#sticker`.
  let target = null;
  if (audioTargetKind(current)) target = current;
  else if (audioTargetKind(quoted)) target = quoted;

  if (!target) {
    const hasMedia = hasConvertibleMedia(current) || Boolean(quoted && hasConvertibleMedia(quoted));
    replyText(
      ctx,
      hasMedia
        ? 'الأمر #audio يعمل على فيديو أو رسالة صوتية فقط. الصور وGIF والملصقات لا تحتوي على مسار صوتي.'
        : [
            'أرسل فيديو أو رسالة صوتية، أو ردّ على أحدهما، مع الأمر #audio.',
            'Example: reply to a video with #audio',
          ].join('\n'),
      { suffix: 'audio-usage' },
    );
    return { handled: true, queued: false };
  }

  const requestId = messageIdOf(current);
  const targetId = messageIdOf(target);
  const kind = audioTargetKind(target);
  const { job, created } = ctx.queue.enqueue({
    idempotencyKey: `audio-ingest:${ctx.chatWaId}:${ctx.userWaId}:${requestId}`,
    chatWaId: ctx.chatWaId,
    userWaId: ctx.userWaId,
    type: 'ingest',
    priority: 0,
    payload: {
      sourceMessageId: targetId,
      requestMessageId: requestId,
      kind,
      explicitAudio: true,
      automatic: false,
      skipRateLimit: true,
      chatWaId: ctx.chatWaId,
      userWaId: ctx.userWaId,
      quotedMessageId: requestId,
    },
  });

  ctx.logger.debug(
    { job_id: job.id, type: 'audio', created, media_source: targetId },
    'audio sticker request accepted',
  );
  return { handled: true, queued: true, jobId: job.id };
}
