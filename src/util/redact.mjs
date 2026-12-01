import { createHash } from 'node:crypto';

export function sha256Hex(value) {
  return createHash('sha256').update(value).digest('hex');
}

export function shortHash(value, length = 12) {
  return sha256Hex(String(value)).slice(0, length);
}

export function redactPhone(value) {
  if (!value) return value;
  const text = String(value);
  const at = text.indexOf('@');
  const local = at === -1 ? text : text.slice(0, at);
  const domain = at === -1 ? '' : text.slice(at);
  const digits = local.replace(/\D/g, '');
  if (digits.length < 4) return `***${domain}`;
  return `${digits.slice(0, 2)}***${digits.slice(-2)}${domain}`;
}

export function redactId(value) {
  if (!value) return value;
  const hashed = shortHash(value, 10);
  return `id_${hashed}`;
}

export function redactChatId(value) {
  return redactId(value);
}

export function redactUserId(value) {
  return redactId(value);
}

export function createRedactor({ enabled = true } = {}) {
  const cache = new Map();
  const cached = (kind, value) => {
    if (!enabled) return value;
    const key = `${kind}:${value}`;
    let result = cache.get(key);
    if (!result) {
      result = kind === 'phone' ? redactPhone(value) : redactId(value);
      if (cache.size > 10_000) cache.clear();
      cache.set(key, result);
    }
    return result;
  };
  return {
    phone: (value) => cached('phone', value),
    id: (value) => cached('id', value),
    chat: (value) => cached('id', value),
    user: (value) => cached('id', value),
    enabled,
  };
}
