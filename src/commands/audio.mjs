import { replyText, messageIdOf } from './helpers.mjs';
import { audioTargetKind, hasConvertibleMedia } from '../whatsapp/triggers.mjs';
import {
  claimAudioAck,
  claimAudioCommand,
  markAudioRequested,
} from '../domain/audio-requests.mjs';
import { claimCommandBurst } from '../domain/command-claims.mjs';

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

  // An automatic sticker job for this same video may still be running. Mark
  // the source before enqueueing so that job can recognise the explicit audio
  // request and avoid sending a second, normal sticker.
  markAudioRequested(ctx.chatWaId, targetId);

  // WhatsApp albums deliver each video as a separate message, all carrying the
  // same caption (#audio). Only the first command in a short burst should win.
  if (
    !claimCommandBurst(
      'audio',
      ctx.chatWaId,
      ctx.userWaId,
      Date.now(),
      ctx.config.sends.commandBurstMs,
    )
  ) {
    ctx.logger.info(
      { chat_wa_id: ctx.chatWaId, source: targetId },
      'audio command burst collapsed',
    );
    return { handled: true, queued: false, duplicate: true };
  }

  // A double tap or a WhatsApp redelivery must not produce two acks and two
  // sound stickers for one video. The claim is keyed by the source message, so
  // a genuine retry after the cool-down is still allowed.
  if (!claimAudioCommand(ctx.chatWaId, targetId)) {
    ctx.logger.info(
      { chat_wa_id: ctx.chatWaId, source: targetId },
      'duplicate audio command ignored',
    );
    return { handled: true, queued: false, duplicate: true };
  }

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
      isAdmin: Boolean(ctx.isGlobalAdmin),
      chatWaId: ctx.chatWaId,
      userWaId: ctx.userWaId,
      quotedMessageId: requestId,
      memberName: ctx.memberName ?? null,
      botName: ctx.botName ?? null,
    },
  });

  // Audio stickers involve a download plus an ffmpeg pass, and the embedded
  // WhatsApp bridge is slow on some videos. Acknowledge only the command that
  // actually created the job, never a duplicate. In groups the sticker itself
  // is the confirmation and an extra message would be noisy.
  if (created && !ctx.isGroup && claimAudioAck(ctx.chatWaId, ctx.userWaId)) {
    try {
      replyText(ctx, '⏳ استلمت طلب الملصق الصوتي. جاري المعالجة، وسيصلك الملصق هنا.', {
        suffix: 'audio-ack',
        priority: 8,
      });
    } catch (error) {
      ctx.logger.warn({ err: error.message }, 'failed to enqueue audio acknowledgement');
    }
  }

  ctx.logger.debug(
    { job_id: job.id, type: 'audio', created, media_source: targetId },
    'audio sticker request accepted',
  );
  return { handled: true, queued: created, jobId: job.id, duplicate: !created };
}
