const COMMANDS = Object.freeze({
  sticker: 'sticker',
  s: 'sticker',
  audio: 'audio',
  sound: 'audio',
  name: 'name',
  author: 'author',
  rights: 'rights',
  group: 'group',
  mode: 'mode',
  status: 'status',
  help: 'help',
  stats: 'stats',
  nsfw: 'nsfw',
});

const COMMAND_NAMES = new Set(Object.keys(COMMANDS));

export function normalizeText(value) {
  return String(value ?? '')
    .normalize('NFKC')
    .replace(/[\u200b-\u200f\u202a-\u202e\u2060\ufeff]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseCommand(body) {
  const text = normalizeText(body);
  if (!text) return null;
  const tokens = text.split(' ');
  const rawFirst = tokens[0];
  // Commands are explicit only: `audio` is ordinary text/caption, `#audio` is
  // the command. This prevents a video caption such as "audio" from being
  // executed as a command and producing duplicate stickers.
  if (!rawFirst.startsWith('#')) return null;
  const first = rawFirst.slice(1).toLowerCase();
  if (!COMMAND_NAMES.has(first)) return null;
  const name = COMMANDS[first];
  return {
    name,
    alias: first,
    args: tokens.slice(1),
    argText: tokens.slice(1).join(' '),
    raw: text,
    hadHash: true,
  };
}

export function isVisualMedia(message) {
  if (!message?.hasMedia) return false;
  if (message.isGif) return true;
  return ['image', 'video', 'sticker'].includes(message.type);
}

export function isAudioMedia(message) {
  if (!message?.hasMedia) return false;
  return ['audio', 'ptt'].includes(message.type);
}

function declaredMime(message) {
  return String(message?.mimetype ?? message?._data?.mimetype ?? '').toLowerCase();
}

function documentKind(message) {
  if (message?.type !== 'document') return null;
  const mime = declaredMime(message);
  const filename = String(message?.filename ?? message?._data?.filename ?? '').toLowerCase();
  if (
    mime.startsWith('video/') ||
    /\.(mp4|mov|m4v|mkv|webm|avi|3gp|3g2)$/i.test(filename)
  ) {
    return 'video_audio';
  }
  if (
    mime.startsWith('audio/') ||
    /\.(ogg|opus|mp3|m4a|aac|wav|flac|amr)$/i.test(filename)
  ) {
    return 'audio';
  }
  return null;
}

export function audioTargetKind(message) {
  if (!message) return null;
  // Use the message type rather than hasMedia here. Quoted-message models from
  // WhatsApp Web sometimes omit directPath/hasMedia even for a valid voice
  // note. The worker re-fetches the source by id before downloading, so the
  // quoted model is enough to decide whether the target is audio-capable.
  if (['audio', 'ptt'].includes(message.type)) return 'audio';
  // A GIF is a silent video. Only real videos are candidates for an audio
  // sticker; images and existing stickers have no audio track.
  if (message.type === 'video' && !message.isGif) return 'video_audio';
  // WhatsApp also lets users send a video or voice file as a document. Those
  // are valid #audio inputs even though their type is "document".
  return documentKind(message);
}

export function hasConvertibleMedia(message) {
  return isVisualMedia(message) || isAudioMedia(message) || Boolean(documentKind(message));
}

export function detectMention({ message, botWid, botNumber, isGroup }) {
  if (!isGroup) return false;
  const mentioned = Array.isArray(message.mentionedIds) ? message.mentionedIds : [];
  if (botWid && mentioned.some((id) => String(id) === botWid)) return true;
  if (botNumber) {
    const body = String(message.body ?? '');
    if (body.includes(`@${botNumber}`)) return true;
  }
  return false;
}

export async function isReplyToBot(message, botWid) {
  if (!message?.hasQuotedMsg || !botWid) return false;
  try {
    const quoted = await message.getQuotedMessage();
    if (!quoted) return false;
    return Boolean(quoted.fromMe) || quoted.author === botWid || quoted.from === botWid;
  } catch {
    return false;
  }
}

export function describeMessageType(message) {
  if (!message) return 'unknown';
  if (message.type) return message.type;
  if (message.hasMedia) return 'media';
  return 'text';
}

export const COMMAND_LIST = Object.freeze([...COMMAND_NAMES]);
