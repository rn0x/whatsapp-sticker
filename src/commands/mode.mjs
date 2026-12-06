import { MODES, describeMode, parseModeInput } from '../domain/modes.mjs';
import { replyText, requireGroupAdmin, usage } from './helpers.mjs';

export async function modeCommand(ctx) {
  requireGroupAdmin(ctx);
  const requested = ctx.command.args[0];
  const mode = parseModeInput(requested);
  if (!mode) {
    replyText(
      ctx,
      usage(['#mode off', '#mode auto', '#mode mention', '#mode command']),
      { suffix: 'mode-usage' },
    );
    return { handled: true };
  }
  if (mode === MODES.AUTO && !ctx.config.features.autoMedia) {
    replyText(
      ctx,
      'التحويل التلقائي معطّل في هذا البوت. استخدم `#sticker` أو `#audio` على الوسائط المطلوبة.',
      { suffix: 'mode-auto-disabled' },
    );
    return { handled: true, mode: ctx.chat.mode };
  }
  const chat = ctx.repos.chats.setMode(ctx.chat.id, mode);
  ctx.repos.audit.record({
    actorId: ctx.user.id,
    action: 'group.mode',
    target: chat.id,
    detail: { mode, requested },
  });
  const extra =
    mode === MODES.AUTO
      ? '\nسيتم تحويل الوسائط تلقائيًا مع احترام الحصص والتحديد.'
      : mode === MODES.MENTION_ONLY
        ? '\nسيعمل البوت عند الإشارة إليه أو الرد على رسائله فقط.'
        : mode === MODES.COMMAND_ONLY
          ? '\nسيعمل البوت عند استخدام الأوامر فقط.'
          : '\nتم تعطيل البوت في هذه المجموعة.';
  replyText(ctx, `تم تعيين وضع المجموعة إلى: ${describeMode(mode)} (${mode}).${extra}`, {
    suffix: `mode-${mode}`,
  });
  return { handled: true, mode };
}
