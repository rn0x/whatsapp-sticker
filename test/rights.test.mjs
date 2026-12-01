import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveRights, getGlobalRights } from '../src/domain/settings.mjs';
import { messageSenderName, contactDisplayName, clientBotName } from '../src/whatsapp/identity.mjs';

const BASE_CONFIG = {
  rights: {
    defaultName: 'Default Pack',
    defaultAuthor: 'Default Author',
    maxLength: 100,
    defaultCategories: [],
  },
};

test('getGlobalRights returns config defaults when settings are empty', () => {
  const global = getGlobalRights({ settings: { get: () => undefined }, config: BASE_CONFIG });
  assert.equal(global.name, 'Default Pack');
  assert.equal(global.author, 'Default Author');
});

const EMPTY_SETTINGS = { get: () => undefined };

test('resolveRights prefers user custom name over group and defaults', () => {
  const user = { sticker_name: 'My Name', sticker_author: 'My Author' };
  const chat = { sticker_name: 'Group Name', sticker_author: 'Group Author' };
  const rights = resolveRights({ user, chat, settings: EMPTY_SETTINGS, config: BASE_CONFIG, memberName: 'Alice', botName: 'Bob' });
  assert.equal(rights.name.value, 'My Name');
  assert.equal(rights.name.source, 'user');
  assert.equal(rights.author.value, 'My Author');
  assert.equal(rights.author.source, 'user');
});

test('resolveRights falls back to group custom when user has none', () => {
  const user = {};
  const chat = { type: 'group', sticker_name: 'Group Name', sticker_author: 'Group Author' };
  const rights = resolveRights({ user, chat, settings: EMPTY_SETTINGS, config: BASE_CONFIG, memberName: 'Alice', botName: 'Bob' });
  assert.equal(rights.name.value, 'Group Name');
  assert.equal(rights.name.source, 'group');
  assert.equal(rights.author.value, 'Group Author');
  assert.equal(rights.author.source, 'group');
});

test('resolveRights uses member display name when no user or group override exists', () => {
  const rights = resolveRights({ user: {}, chat: {}, settings: EMPTY_SETTINGS, config: BASE_CONFIG, memberName: 'Alice', botName: 'Bob' });
  assert.equal(rights.name.value, 'Alice');
  assert.equal(rights.name.source, 'member');
});

test('resolveRights uses bot display name for author when no override exists', () => {
  const rights = resolveRights({ user: {}, chat: {}, settings: EMPTY_SETTINGS, config: BASE_CONFIG, memberName: 'Alice', botName: 'Bob' });
  assert.equal(rights.author.value, 'Bob');
  assert.equal(rights.author.source, 'bot');
});

test('resolveRights falls back to config defaults when names are unavailable', () => {
  const rights = resolveRights({ user: {}, chat: {}, settings: EMPTY_SETTINGS, config: BASE_CONFIG, memberName: null, botName: null });
  assert.equal(rights.name.value, 'Default Pack');
  assert.equal(rights.name.source, 'global');
  assert.equal(rights.author.value, 'Default Author');
  assert.equal(rights.author.source, 'global');
});

test('resolveRights respects user override even if member/bot names exist', () => {
  const user = { sticker_name: 'User Set' };
  const rights = resolveRights({ user, chat: {}, settings: EMPTY_SETTINGS, config: BASE_CONFIG, memberName: 'Alice', botName: 'Bob' });
  assert.equal(rights.name.value, 'User Set');
  assert.equal(rights.author.source, 'bot');
});

test('resolveRights respects group override as second priority', () => {
  const user = {};
  const chat = { type: 'group', sticker_author: 'Group Set' };
  const rights = resolveRights({ user, chat, settings: EMPTY_SETTINGS, config: BASE_CONFIG, memberName: 'Alice', botName: 'Bob' });
  assert.equal(rights.author.value, 'Group Set');
  assert.equal(rights.author.source, 'group');
});

test('messageSenderName extracts the first non-empty name field', () => {
  const msg = { notifyName: '', notify: 'John Doe', pushname: null };
  assert.equal(messageSenderName(msg), 'John Doe');
});

test('messageSenderName returns null when no name fields are available', () => {
  assert.equal(messageSenderName(null), null);
  assert.equal(messageSenderName({}), null);
});

test('contactDisplayName reads preferred contact fields', () => {
  const contact = { name: 'Contact Name', verifiedName: null };
  assert.equal(contactDisplayName(contact), 'Contact Name');
});

test('contactDisplayName falls back through multiple fields', () => {
  const contact = { _data: { shortName: 'Short' }, name: null };
  assert.equal(contactDisplayName(contact), 'Short');
});

test('contactDisplayName returns null for absent contacts', () => {
  assert.equal(contactDisplayName(null), null);
});

test('clientBotName resolves pushname before name', () => {
  const client = { info: { pushname: 'Bot Push', name: 'Bot Name' } };
  assert.equal(clientBotName(client), 'Bot Push');
});

test('clientBotName returns null without info', () => {
  assert.equal(clientBotName(null), null);
  assert.equal(clientBotName({}), null);
});
