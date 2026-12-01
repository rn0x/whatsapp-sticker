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
