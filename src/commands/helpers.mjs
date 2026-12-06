import { PermissionError } from '../util/errors.mjs';

export function messageIdOf(message) {
  return message?.id?._serialized ?? String(message?.id ?? 'unknown');
}

export function replyText(ctx, text, { suffix = 'reply', priority = 5, quoted = true } = {}) {
  return ctx.queue.enqueueText({
    chatWaId: ctx.chatWaId,
    userWaId: ctx.userWaId,
    text,
    idempotencyKey: `cmd-reply:${messageIdOf(ctx.message)}:${suffix}`,
    priority,
    quotedMessageId: quoted ? messageIdOf(ctx.message) : null,
  });
}

export function requireGlobalAdmin(ctx) {
  if (!ctx.isGlobalAdmin) {
    throw new PermissionError('Global admin rights required', {
      userMessage: 'هذا الأمر متاح لمدير البوت فقط.',
    });
  }
}

export function usage(lines) {
  return ['الصيغة الصحيحة:', ...lines].join('\n');
}
