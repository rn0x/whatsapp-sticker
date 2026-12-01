export const MODES = Object.freeze({
  OFF: 'OFF',
  MENTION_ONLY: 'MENTION_ONLY',
  COMMAND_ONLY: 'COMMAND_ONLY',
  AUTO: 'AUTO',
});

export const MODE_VALUES = Object.freeze(Object.values(MODES));

const INPUT_ALIASES = Object.freeze({
  off: MODES.OFF,
  auto: MODES.AUTO,
  mention: MODES.MENTION_ONLY,
  mention_only: MODES.MENTION_ONLY,
  command: MODES.COMMAND_ONLY,
  command_only: MODES.COMMAND_ONLY,
});

export function parseModeInput(input) {
  if (!input) return null;
  return INPUT_ALIASES[String(input).trim().toLowerCase()] ?? null;
}

export function isValidMode(value) {
  return MODE_VALUES.includes(value);
}

export function shouldProcess({ mode, hasCommand, isGroup, mentioned, replyToBot, hasMedia }) {
  if (!isValidMode(mode)) return false;
  // Explicit commands remain available so an admin can always recover a group
  // that was switched to OFF with #mode auto.
  if (hasCommand) return true;
  if (mode === MODES.OFF) return false;
  if (!hasMedia) return false;
  if (!isGroup) return mode === MODES.AUTO;
  if (mode === MODES.AUTO) return true;
  if (mode === MODES.MENTION_ONLY) return Boolean(mentioned || replyToBot);
  if (mode === MODES.COMMAND_ONLY) return false;
  return false;
}

export function describeMode(mode) {
  switch (mode) {
    case MODES.OFF:
      return 'متوقف';
    case MODES.MENTION_ONLY:
      return 'الإشارة فقط';
    case MODES.COMMAND_ONLY:
      return 'الأوامر فقط';
    case MODES.AUTO:
      return 'تلقائي';
    default:
      return mode;
  }
}
