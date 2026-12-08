import { customAlphabet } from 'nanoid';

const alphabet = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const generate = customAlphabet(alphabet, 21);

export function newId(prefix = '') {
  const id = generate();
  return prefix ? `${prefix}_${id}` : id;
}

export function leaseOwner(hostname, pid) {
  return `${hostname}:${pid}:${generate()}`;
}

export function safeFileStem(value) {
  return String(value)
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 96);
}

export function jobKey(parts) {
  return parts
    .map((part) => (part === null || part === undefined ? '' : String(part)))
    .join('|');
}

// WhatsApp occasionally emits synthetic events with a placeholder sender such
// as `0@c.us`. Queueing a welcome or notice for that id makes `sendText` hang
// until its 60s timeout, so reject anything that cannot be a real chat.
const WA_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}@(c\.us|s\.whatsapp\.net|lid|g\.us)$/i;

export function isValidWaId(value) {
  if (typeof value !== 'string') return false;
  const id = value.trim();
  if (!WA_ID_RE.test(id)) return false;
  const digits = id.split('@')[0];
  return !/^0+$/.test(digits);
}
