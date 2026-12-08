import test from 'node:test';
import assert from 'node:assert/strict';
import { isValidWaId } from '../src/util/ids.mjs';

test('isValidWaId rejects synthetic WhatsApp ids', () => {
  assert.equal(isValidWaId('0@c.us'), false);
  assert.equal(isValidWaId('000@c.us'), false);
  assert.equal(isValidWaId('@c.us'), false);
  assert.equal(isValidWaId('123@'), false);
  assert.equal(isValidWaId(''), false);
  assert.equal(isValidWaId(null), false);
});

test('isValidWaId accepts real private, group and LID ids', () => {
  assert.equal(isValidWaId('15550001111@c.us'), true);
  assert.equal(isValidWaId('15550001111@s.whatsapp.net'), true);
  assert.equal(isValidWaId('247772569706606@lid'), true);
  assert.equal(isValidWaId('120363123456789012@g.us'), true);
});
