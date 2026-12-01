import test from 'node:test';
import assert from 'node:assert/strict';
import { MODES, parseModeInput, shouldProcess } from '../src/domain/modes.mjs';
import { modeCommand } from '../src/commands/mode.mjs';
import { PermissionError } from '../src/util/errors.mjs';

test('mode parsing and policy decisions', () => {
  assert.equal(parseModeInput('off'), MODES.OFF);
  assert.equal(parseModeInput('AUTO'), MODES.AUTO);
  assert.equal(parseModeInput('mention'), MODES.MENTION_ONLY);
  assert.equal(parseModeInput('command'), MODES.COMMAND_ONLY);
  assert.equal(parseModeInput('nonsense'), null);

  assert.equal(
    shouldProcess({ mode: MODES.OFF, hasCommand: false, isGroup: true, mentioned: false, replyToBot: false, hasMedia: true }),
    false,
  );
  assert.equal(
    shouldProcess({ mode: MODES.OFF, hasCommand: true, isGroup: true, mentioned: false, replyToBot: false, hasMedia: false }),
    true,
    'explicit commands recover a group disabled with OFF',
  );
  assert.equal(
    shouldProcess({ mode: MODES.MENTION_ONLY, hasCommand: false, isGroup: true, mentioned: true, replyToBot: false, hasMedia: true }),
    true,
  );
  assert.equal(
    shouldProcess({ mode: MODES.MENTION_ONLY, hasCommand: false, isGroup: true, mentioned: false, replyToBot: false, hasMedia: true }),
    false,
  );
  assert.equal(
    shouldProcess({ mode: MODES.COMMAND_ONLY, hasCommand: false, isGroup: true, mentioned: false, replyToBot: false, hasMedia: true }),
    false,
  );
  assert.equal(
    shouldProcess({ mode: MODES.AUTO, hasCommand: false, isGroup: true, mentioned: false, replyToBot: false, hasMedia: true }),
    true,
  );
});

test('#mode from a non-admin is rejected', async () => {
  const ctx = {
    isGroup: true,
    isGroupAdmin: false,
    isGlobalAdmin: false,
    command: { name: 'mode', args: ['auto'], argText: 'auto' },
  };
  await assert.rejects(() => modeCommand(ctx), (error) => {
    assert.ok(error instanceof PermissionError);
    assert.equal(error.code, 'PERMISSION_DENIED');
    return true;
  });
});

test('#mode in a private chat is rejected', async () => {
  const ctx = {
    isGroup: false,
    isGroupAdmin: false,
    isGlobalAdmin: true,
    command: { name: 'mode', args: ['auto'], argText: 'auto' },
  };
  await assert.rejects(() => modeCommand(ctx), (error) => error instanceof PermissionError);
});
