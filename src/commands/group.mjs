import { sanitizeRightsText } from '../sticker/metadata.mjs';
import { replyText, requireGroupAdmin, usage } from './helpers.mjs';

export async function groupCommand(ctx) {
  requireGroupAdmin(ctx);
  const field = (ctx.command.args[0] ?? '').toLowerCase();
  const text = ctx.command.args.slice(1).join(' ');

  if (!['name', 'author'].includes(field) || !text) {
    replyText(
      ctx,
      usage(['#group name My Group Pack', '#group author Group Admin']),
      { suffix: 'group-usage' },
    );
    return { handled: true };
  }

  const clean = sanitizeRightsText(text, ctx.config.rights.maxLength);
  if (!clean) {
    replyText(ctx, 'القيمة غير صالحة. استخدم نصًا قصيرًا بدون أسطر متعددة.', {
      suffix: 'group-invalid',
    });
    return { handled: true };
  }

  const chat = ctx.repos.chats.getById(ctx.chat.id);
  const next = {
    name: field === 'name' ? clean : chat.sticker_name,
    author: field === 'author' ? clean : chat.sticker_author,
  };
  ctx.repos.chats.updateRights(chat.id, next);
  ctx.repos.audit.record({
    actorId: ctx.user.id,
    action: `group.rights.${field}`,
    target: chat.id,
    detail: { value: clean },
  });
  replyText(
    ctx,
    field === 'name'
      ? `تم تعيين اسم حزمة المجموعة إلى: ${clean}`
      : `تم تعيين مؤلف ملصقات المجموعة إلى: ${clean}`,
    { suffix: `group-${field}-ok` },
  );
  return { handled: true };
}
