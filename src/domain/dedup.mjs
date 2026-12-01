import { sha256Hex } from '../util/redact.mjs';
import { sha256File } from '../util/media-io.mjs';
import { TtlCache } from '../util/lru.mjs';

export function mediaFingerprint(filePath) {
  return sha256File(filePath);
}

export function buildIdempotencyKey(kind, parts) {
  return sha256Hex([kind, ...parts.map((part) => String(part ?? ''))].join('|'));
}

export function stickerCacheKey(sourceSha256, { dimension, quality, version = 1, duration = null }) {
  // The duration matters for sound stickers: their animated cover must match
  // the extracted audio instead of being capped at the normal sticker limit.
  const durationKey = duration == null ? '' : Number(duration).toFixed(3);
  return sha256Hex(`sticker|${version}|${sourceSha256}|${dimension}|${quality}|${durationKey}`);
}

export function audioCacheKey(sourceSha256, { version = 1 }) {
  return sha256Hex(`audio-sticker|${version}|${sourceSha256}`);
}

export class Cooldown {
  constructor({ maxEntries = 10_000 } = {}) {
    this.cache = new TtlCache({ maxEntries });
  }

  isDuplicate(key, ttlMs, now = Date.now()) {
    if (ttlMs <= 0) return false;
    const seen = this.cache.get(key, now);
    if (seen !== undefined) return true;
    this.cache.set(key, now, ttlMs, now);
    return false;
  }

  has(key, now = Date.now()) {
    return this.cache.get(key, now) !== undefined;
  }

  mark(key, ttlMs, now = Date.now()) {
    if (ttlMs <= 0) return;
    this.cache.set(key, now, ttlMs, now);
  }

  clear() {
    this.cache.clear();
  }
}
