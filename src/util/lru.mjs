export class TtlCache {
  #map = new Map();
  #maxEntries;

  constructor({ maxEntries = 5_000 } = {}) {
    this.#maxEntries = maxEntries;
  }

  get(key, now = Date.now()) {
    const entry = this.#map.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= now) {
      this.#map.delete(key);
      return undefined;
    }
    this.#map.delete(key);
    this.#map.set(key, entry);
    return entry.value;
  }

  has(key, now = Date.now()) {
    return this.get(key, now) !== undefined;
  }

  set(key, value, ttlMs, now = Date.now()) {
    if (this.#map.has(key)) this.#map.delete(key);
    this.#map.set(key, { value, expiresAt: now + ttlMs });
    while (this.#map.size > this.#maxEntries) {
      const oldest = this.#map.keys().next().value;
      this.#map.delete(oldest);
    }
  }

  delete(key) {
    return this.#map.delete(key);
  }

  clear() {
    this.#map.clear();
  }

  get size() {
    return this.#map.size;
  }
}

export class LruCache {
  #map = new Map();
  #maxEntries;

  constructor({ maxEntries = 500 } = {}) {
    this.#maxEntries = maxEntries;
  }

  get(key) {
    if (!this.#map.has(key)) return undefined;
    const value = this.#map.get(key);
    this.#map.delete(key);
    this.#map.set(key, value);
    return value;
  }

  set(key, value) {
    if (this.#map.has(key)) this.#map.delete(key);
    this.#map.set(key, value);
    while (this.#map.size > this.#maxEntries) {
      const oldest = this.#map.keys().next().value;
      this.#map.delete(oldest);
    }
  }

  clear() {
    this.#map.clear();
  }

  get size() {
    return this.#map.size;
  }
}
