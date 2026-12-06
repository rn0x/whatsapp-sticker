import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCommand } from '../src/whatsapp/triggers.mjs';

test('commands require the # prefix', () => {
  assert.equal(parseCommand('audio'), null);
  assert.equal(parseCommand('sticker'), null);
  assert.equal(parseCommand('mode auto'), null);
  assert.equal(parseCommand('hello #audio'), null);
  assert.equal(parseCommand('#mode auto'), null);
  assert.equal(parseCommand('#group name Test'), null);

  const audio = parseCommand('#audio');
  assert.equal(audio.name, 'audio');
  assert.equal(audio.hadHash, true);

  const sticker = parseCommand('#sticker');
  assert.equal(sticker.name, 'sticker');

  const mixedCase = parseCommand('#AUDIO');
  assert.equal(mixedCase.name, 'audio');

  const withArgs = parseCommand('#name My Pack');
  assert.equal(withArgs.name, 'name');
  assert.deepEqual(withArgs.args, ['My', 'Pack']);
});
