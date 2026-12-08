export function buildWelcomeText(config) {
  const lines = [
    'أهلًا بك في بوت الملصقات! 🎨',
    '',
    'يعمل البوت بالأوامر فقط. أرسل صورة أو فيديو أو GIF أو WebP مع #sticker، أو ردّ على وسائط موجودة بـ #sticker لتحويلها إلى ملصق واتساب بحجم 512×512 مع الحفاظ على الشفافية والجودة.',
    '',
    'الأوامر (بالإنجليزية فقط، ويجب أن تبدأ بـ #):',
    '#sticker (أو #s) — تحويل الوسائط المرفقة أو المردود عليها إلى ملصق',
    '#audio (أو #sound) — تحويل فيديو أو رسالة صوتية (بالرد عليها) إلى ملصق صوتي',
    '#name <text> — تعيين اسم حزمة ملصقاتك',
    '#author <text> — تعيين مؤلف ملصقاتك',
    '#rights — عرض الحقوق الحالية ومصدرها',
    '#rights default — استرجاع الحقوق الافتراضية',
    '#status — حالة الطابور وحصتك المتبقية',
    '#help — عرض هذه الرسالة',
    '',
    '⏳ أرسل ملفًا واحدًا في كل مرة مع أمره. لا يوجد تحويل تلقائي للوسائط في الخاص أو المجموعات.',
    '',
    '🔒 الخصوصية: لا نحتفظ بمحتوى رسائلك. تُحفظ الوسائط مؤقتًا للمعالجة فقط وتُنظّف تلقائيًا.',
  ];
  return lines.join('\n');
}

export function buildHelpText(config) {
  return buildWelcomeText(config);
}

export function ensureWelcome({
  repos,
  config,
  user,
  chat,
  isGroup,
  enqueueText,
  now = Date.now(),
  logger,
  suppressUserWelcome = false,
  suppressGroupWelcome = false,
}) {
  const enqueued = [];

  // Private onboarding is independent from group usage: a user who first
  // appeared in a group should still get the private welcome on their first DM.
  if (!isGroup && !user.onboarded_at) {
    const marked = repos.users.markOnboarded(user.id, now);
    if (marked) user.onboarded_at = now;
    if (marked && !suppressUserWelcome) {
      enqueueText({
        chatWaId: chat.wa_id,
        userWaId: user.wa_id,
        text: buildWelcomeText(config),
        idempotencyKey: `welcome:user:${user.id}`,
        priority: -10,
      });
      enqueued.push('user');
    }
  }

  if (isGroup && config.welcome.inGroups && !suppressGroupWelcome) {
    const allowed = repos.chats.tryMarkWelcome(chat.id, now, config.welcome.cooldownMs);
    if (allowed) {
      const bucket = Math.floor(now / Math.max(1, config.welcome.cooldownMs));
      enqueueText({
        chatWaId: chat.wa_id,
        userWaId: user.wa_id,
        text: buildWelcomeText(config),
        idempotencyKey: `welcome:group:${chat.id}:${bucket}`,
        priority: -10,
      });
      enqueued.push('group');
    }
  }

  if (enqueued.length > 0) {
    logger?.debug({ welcome: enqueued }, 'welcome message enqueued');
  }
  return enqueued;
}
