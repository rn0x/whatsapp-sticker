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

export function requireGroup(ctx) {
  if (!ctx.isGroup) {
    throw new PermissionError('This command only works in groups', {
      userMessage: 'هذا الأمر متاح داخل المجموعات فقط.',
    });
  }
}

export function requireGroupAdmin(ctx) {
  requireGroup(ctx);
  if (!ctx.isGroupAdmin && !ctx.isGlobalAdmin) {
    throw new PermissionError('Group admin rights required');
  }
}

export function requireGlobalAdmin(ctx) {
  if (!ctx.isGlobalAdmin) {
    throw new PermissionError('Global admin rights required', {
      userMessage: 'هذا الأمر متاح لمشرف البوت العام فقط.',
    });
  }
}

export function usage(lines) {
  return ['الصيغة الصحيحة:', ...lines].join('\n');
}
