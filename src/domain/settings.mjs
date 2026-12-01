import { sanitizeRightsText } from '../sticker/metadata.mjs';

const KEYS = Object.freeze({
  name: 'sticker.default_name',
  author: 'sticker.default_author',
  quota: 'quota.daily_limit',
  welcome: 'welcome.enabled',
});

export function getGlobalRights({ settings, config }) {
  return {
    name:
      sanitizeRightsText(settings.get(KEYS.name, config.rights.defaultName), config.rights.maxLength) ??
      config.rights.defaultName,
    author:
      sanitizeRightsText(settings.get(KEYS.author, config.rights.defaultAuthor), config.rights.maxLength) ??
      config.rights.defaultAuthor,
    categories: config.rights.defaultCategories,
  };
}

export function resolveRights({ user, chat, settings, config }) {
  const global = getGlobalRights({ settings, config });
  const isGroup = chat?.type === 'group';

  const pick = (userValue, groupValue, globalValue) => {
    if (userValue) return { value: userValue, source: 'user' };
    if (isGroup && groupValue) return { value: groupValue, source: 'group' };
    return { value: globalValue, source: 'global' };
  };

  return {
    name: pick(user?.sticker_name, chat?.sticker_name, global.name),
    author: pick(user?.sticker_author, chat?.sticker_author, global.author),
    categories: global.categories,
  };
}

export function getDailyQuotaLimit({ settings, config }) {
  const stored = settings.getNumber(KEYS.quota, config.quota.defaultLimit);
  return Math.max(1, Math.floor(stored));
}

export function setGlobalRights({ settings, config, name, author, now = Date.now() }) {
  if (name !== undefined) {
    const clean = sanitizeRightsText(name, config.rights.maxLength);
    settings.set(KEYS.name, clean ?? config.rights.defaultName, now);
  }
  if (author !== undefined) {
    const clean = sanitizeRightsText(author, config.rights.maxLength);
    settings.set(KEYS.author, clean ?? config.rights.defaultAuthor, now);
  }
}

export const SETTINGS_KEYS = KEYS;
