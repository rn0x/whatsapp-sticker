export function buildWelcomeText(config) {
  const lines = [
    'أهلًا بك في بوت الملصقات! 🎨',
    '',
    'أرسل صورة أو فيديو أو GIF أو WebP، أو ردّ على وسائط موجودة، وسأحوّلها إلى ملصق واتساب بحجم 512×512 مع الحفاظ على الشفافية والجودة.',
    '',
    'الأوامر (بالإنجليزية فقط، ويجب أن تبدأ بـ #):',
    '#sticker — تحويل الوسائط المرفقة أو المردود عليها إلى ملصق',
    '#audio (أو #sound) — تحويل فيديو أو رسالة صوتية (بالرد عليها) إلى ملصق صوتي',
    '#name <text> — تعيين اسم حزمة ملصقاتك',
    '#author <text> — تعيين مؤلف ملصقاتك',
    '#rights — عرض الحقوق الحالية ومصدرها',
    '#rights default — استرجاع الحقوق الافتراضية',
    '#mode off|auto|mention|command — وضع المجموعة (للمشرفين فقط)',
    '#group name <text> / #group author <text> — حقوق المجموعة (للمشرفين فقط)',
    '#status — حالة الطابور وحصتك المتبقية',
    '#help — عرض هذه الرسالة',
    '',
    '⏳ أرسل ملفًا واحدًا في كل مرة. عند إرسال عشرات الملفات دفعة واحدة سيتوقف التحويل التلقائي مؤقتًا لحماية البوت؛ استخدم #sticker أو #audio لملف محدد.',
    '',
    '🔒 الخصوصية: لا نحتفظ بمحتوى رسائلك. تُحفظ الوسائط مؤقتًا للمعالجة فقط وتُنظّف تلقائيًا.',
  ];
  if (config.modes.defaultGroup === 'COMMAND_ONLY') {
    lines.push('', 'في المجموعات، الوضع الافتراضي هو الأوامر فقط. استخدم #mode auto للتحويل التلقائي (للمشرفين).');
  }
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

  if (isGroup && config.modes.welcomeInGroups && !suppressGroupWelcome) {
    const allowed = repos.chats.tryMarkWelcome(chat.id, now, config.modes.welcomeCooldownMs);
    if (allowed) {
      const bucket = Math.floor(now / Math.max(1, config.modes.welcomeCooldownMs));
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
