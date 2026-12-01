import { sanitizeRightsText } from '../sticker/metadata.mjs';
import { replyText, usage } from './helpers.mjs';

export async function nameCommand(ctx) {
  const text = ctx.command.argText;
  if (!text) {
    replyText(ctx, usage(['#name My Sticker Pack']), { suffix: 'name-usage' });
    return { handled: true };
  }
  const clean = sanitizeRightsText(text, ctx.config.rights.maxLength);
  if (!clean) {
    replyText(ctx, 'الاسم غير صالح. استخدم نصًا قصيرًا بدون أسطر متعددة.', {
      suffix: 'name-invalid',
    });
    return { handled: true };
  }
  ctx.repos.users.updateRights(ctx.user.id, {
    name: clean,
    author: ctx.user.sticker_author,
  });
  replyText(ctx, `تم تعيين اسم حزمتك إلى: ${clean}`, { suffix: 'name-ok' });
  return { handled: true };
}
