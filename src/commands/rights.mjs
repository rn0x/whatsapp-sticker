import { resolveRights, getGlobalRights } from '../domain/settings.mjs';
import { describeRights } from '../sticker/metadata.mjs';
import { replyText } from './helpers.mjs';

export async function rightsCommand(ctx) {
  const wantsDefault = ctx.command.args[0]?.toLowerCase() === 'default';

  if (wantsDefault) {
    ctx.repos.users.clearRights(ctx.user.id);
    const refreshed = ctx.repos.users.getById(ctx.user.id);
    const rights = resolveRights({
      user: refreshed,
      chat: ctx.chat,
      settings: ctx.repos.settings,
      config: ctx.config,
      memberName: ctx.memberName ?? null,
      botName: ctx.botName ?? null,
    });
    const described = describeRights(rights);
    replyText(
      ctx,
      `تم استرجاع الحقوق الافتراضية.\nالاسم: ${described.name}\nالمؤلف: ${described.author}`,
      { suffix: 'rights-default' },
    );
    return { handled: true };
  }

  const currentUser = ctx.repos.users.getById(ctx.user.id);
  const rights = resolveRights({
    user: currentUser,
    chat: ctx.chat,
    settings: ctx.repos.settings,
    config: ctx.config,
    memberName: ctx.memberName ?? null,
    botName: ctx.botName ?? null,
  });
  const described = describeRights(rights);
  const global = getGlobalRights({ settings: ctx.repos.settings, config: ctx.config });
  replyText(
    ctx,
    [
      '🎨 الحقوق الفعّالة لملصقاتك:',
      `الاسم: ${described.name}`,
      `المؤلف: ${described.author}`,
      `الفئات: ${rights.categories.join(' ') || '—'}`,
      '',
      `الافتراضي العام: ${global.name} / ${global.author}`,
      'استخدم #rights default لاسترجاع الافتراضي.',
    ].join('\n'),
    { suffix: 'rights-show' },
  );
  return { handled: true };
}
