import { sanitizeRightsText } from '../sticker/metadata.mjs';
import { replyText, usage } from './helpers.mjs';

export async function authorCommand(ctx) {
  const text = ctx.command.argText;
  if (!text) {
    replyText(ctx, usage(['#author Your Name']), { suffix: 'author-usage' });
    return { handled: true };
  }
  const clean = sanitizeRightsText(text, ctx.config.rights.maxLength);
  if (!clean) {
    replyText(ctx, 'اسم المؤلف غير صالح. استخدم نصًا قصيرًا بدون أسطر متعددة.', {
      suffix: 'author-invalid',
    });
    return { handled: true };
  }
  ctx.repos.users.updateRights(ctx.user.id, {
    name: ctx.user.sticker_name,
    author: clean,
  });
  replyText(ctx, `تم تعيين مؤلف ملصقاتك إلى: ${clean}`, { suffix: 'author-ok' });
  return { handled: true };
}
