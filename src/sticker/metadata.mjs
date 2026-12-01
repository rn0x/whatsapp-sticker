const CONTROL_CHARS = /[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060\ufeff]/g;
const MULTI_SPACE = /\s+/g;

export function sanitizeRightsText(value, maxLength = 64) {
  if (value === null || value === undefined) return null;
  const cleaned = String(value)
    .normalize('NFKC')
    .replace(CONTROL_CHARS, ' ')
    .replace(MULTI_SPACE, ' ')
    .trim();
  if (!cleaned) return null;
  const codePoints = Array.from(cleaned);
  return codePoints.slice(0, Math.max(1, maxLength)).join('');
}

export function parseCategories(value) {
  if (Array.isArray(value)) {
    return value.map((item) => String(item).trim()).filter(Boolean);
  }
  if (typeof value === 'string') {
    return value
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);
  }
  return [];
}

export function buildStickerSendOptions({ rights, quotedMessageId }) {
  const options = {
    sendMediaAsSticker: true,
    stickerName: rights?.name?.value ?? rights?.name ?? undefined,
    stickerAuthor: rights?.author?.value ?? rights?.author ?? undefined,
    stickerCategories: rights?.categories ?? undefined,
    waitUntilMsgSent: true,
    sendSeen: false,
  };
  if (quotedMessageId) options.quotedMessageId = quotedMessageId;
  return options;
}

export function describeRights(rights) {
  const sourceLabel = (source) => {
    if (source === 'user') return 'شخصي';
    if (source === 'group') return 'المجموعة';
    if (source === 'member') return 'العضو';
    if (source === 'bot') return 'البوت';
    return 'الاحتياطي';
  };
  return {
    name: `${rights.name.value} (${sourceLabel(rights.name.source)})`,
    author: `${rights.author.value} (${sourceLabel(rights.author.source)})`,
  };
}
