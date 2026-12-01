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

export function resolveRights({
  user,
  chat,
  settings,
  config,
  memberName = null,
  botName = null,
}) {
  const global = getGlobalRights({ settings, config });
  const isGroup = chat?.type === 'group';
  const memberDefault = sanitizeRightsText(memberName, config.rights.maxLength);
  const botDefault = sanitizeRightsText(botName, config.rights.maxLength);

  const pick = (userValue, groupValue, dynamicValue, dynamicSource, globalValue) => {
    if (userValue) return { value: userValue, source: 'user' };
    if (isGroup && groupValue) return { value: groupValue, source: 'group' };
    if (dynamicValue) return { value: dynamicValue, source: dynamicSource };
    return { value: globalValue, source: 'global' };
  };

  return {
    name: pick(
      user?.sticker_name,
      chat?.sticker_name,
      memberDefault,
      'member',
      global.name,
    ),
    author: pick(
      user?.sticker_author,
      chat?.sticker_author,
      botDefault,
      'bot',
      global.author,
    ),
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
