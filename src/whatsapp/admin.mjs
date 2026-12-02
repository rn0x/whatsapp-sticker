const LOOKUP_TIMEOUT_MS = 4_000;
const RESOLVED_TTL_MS = 60 * 60 * 1_000;
const UNRESOLVED_TTL_MS = 5 * 60 * 1_000;

const PHONE_FIELDS = ['senderPn', 'participantPn', 'authorPn', 'pn'];

export function normalizeNumber(value) {
  return String(value ?? '')
    .split('@')[0]
    .split(':')[0]
    .replace(/\D/g, '');
}

function serializeId(value) {
  if (!value) return null;
  if (typeof value === 'string') return value;
  return value._serialized ?? value.$1 ?? null;
}

function isPhoneWaId(value) {
  return (
    typeof value === 'string' && /@(c\.us|s\.whatsapp\.net)$/i.test(value.trim())
  );
}

function phoneDigits(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!text) return null;
  // A WhatsApp id with a domain is only a phone number when it is a PN id.
  if (text.includes('@') && !isPhoneWaId(text)) return null;
  const digits = normalizeNumber(text);
  return digits.length >= 7 && digits.length <= 15 ? digits : null;
}

function withTimeout(promise, timeoutMs) {
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(null), timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function phoneFromMessage(message) {
  const data = message?._data;
  if (!data) return null;

  for (const field of PHONE_FIELDS) {
    const digits = phoneDigits(serializeId(data[field]));
    if (digits) return digits;
  }

  // Never read from/author/to here: in a private LID chat `to` is the bot's
  // own phone number, which used to short-circuit the real LID lookup and
  // made the configured admin look like a stranger.
  return null;
}

export function createAdminResolver({ service, config, logger, now = Date.now }) {
  const adminNumbers = new Set(config.adminNumbers ?? []);
  const cache = new Map();
  const inflight = new Map();
  let directory = null;
  let directoryPromise = null;
  let directoryFailedAt = 0;

  function cacheGet(userWaId) {
    const entry = cache.get(userWaId);
    if (!entry) return undefined;
    if (entry.expiresAt <= now()) {
      cache.delete(userWaId);
      return undefined;
    }
    return entry.phone;
  }

  function cacheSet(userWaId, phone) {
    const ttl = phone ? RESOLVED_TTL_MS : UNRESOLVED_TTL_MS;
    cache.set(userWaId, { phone, expiresAt: now() + ttl });
    if (cache.size > 5_000) {
      const cutoff = now();
      for (const [key, entry] of cache) {
        if (entry.expiresAt <= cutoff) cache.delete(key);
      }
    }
  }

  // WhatsApp now often delivers DMs with a LID (@lid) instead of the phone
  // number. Resolve every configured admin number to its LID once, then keep
  // the mapping in memory. This avoids a browser round-trip for every command.
  async function loadDirectory() {
    if (directory) return directory;
    if (directoryPromise) return directoryPromise;
    if (directoryFailedAt && now() - directoryFailedAt < UNRESOLVED_TTL_MS) {
      return new Map();
    }

    const client = service.getClient?.();
    if (
      !client ||
      typeof client.getContactLidAndPhone !== 'function' ||
      adminNumbers.size === 0
    ) {
      directory = new Map();
      return directory;
    }

    directoryPromise = (async () => {
      const ids = [...adminNumbers].map((number) => `${number}@c.us`);
      const rows = await withTimeout(
        client.getContactLidAndPhone(ids).catch((error) => {
          logger?.debug?.(
            { err: error?.message ?? String(error) },
            'failed to resolve admin LIDs',
          );
          return [];
        }),
        LOOKUP_TIMEOUT_MS,
      );

      const map = new Map();
      for (const row of Array.isArray(rows) ? rows : []) {
        const lid = serializeId(row?.lid);
        const phone = phoneDigits(serializeId(row?.pn));
        if (lid && phone && lid.endsWith('@lid')) map.set(lid, phone);
      }

      if (map.size > 0) directory = map;
      else directoryFailedAt = now();
      return map;
    })().finally(() => {
      directoryPromise = null;
    });

    return directoryPromise;
  }

  async function lookupPhone(userWaId) {
    const client = service.getClient?.();
    if (!client) return null;

    const lookups = [];

    if (typeof client.getContactLidAndPhone === 'function') {
      lookups.push(
        withTimeout(
          client
            .getContactLidAndPhone([userWaId])
            .then((rows) => {
              const row = Array.isArray(rows) ? rows[0] : rows;
              return phoneDigits(serializeId(row?.pn));
            })
            .catch((error) => {
              logger?.debug?.(
                { err: error?.message ?? String(error) },
                'failed to resolve sender LID',
              );
              return null;
            }),
          LOOKUP_TIMEOUT_MS,
        ),
      );
    }

    if (typeof client.getContactById === 'function') {
      lookups.push(
        withTimeout(
          client
            .getContactById(userWaId)
            .then((contact) => {
              const lidDigits = normalizeNumber(userWaId);
              const candidates = [
                serializeId(contact?.id),
                contact?.number,
                contact?._data?.userid,
                serializeId(contact?._data?.phoneNumber),
                serializeId(contact?._data?.id),
              ];
              for (const candidate of candidates) {
                const digits = phoneDigits(candidate);
                if (digits && digits !== lidDigits && adminNumbers.has(digits)) {
                  return digits;
                }
              }
              return null;
            })
            .catch((error) => {
              logger?.debug?.(
                { err: error?.message ?? String(error) },
                'failed to resolve sender contact',
              );
              return null;
            }),
          LOOKUP_TIMEOUT_MS,
        ),
      );
    }

    if (lookups.length === 0) return null;

    const results = await Promise.all(lookups);
    return results.find(Boolean) ?? null;
  }

  async function resolvePhone(userWaId, message = null) {
    if (!userWaId) return null;

    const direct = phoneDigits(userWaId);
    if (direct) return direct;

    const hinted = phoneFromMessage(message);
    // A `senderPn` hint is only useful when it is actually the admin. Other
    // hints can point at the recipient or a linked account, so fall through to
    // the LID directory instead of trusting them blindly.
    if (hinted && adminNumbers.has(hinted)) return hinted;

    const cached = cacheGet(userWaId);
    if (cached !== undefined) return cached;

    if (inflight.has(userWaId)) return inflight.get(userWaId);

    const promise = (async () => {
      const knownAdminLids = await loadDirectory();
      const fromDirectory = knownAdminLids.get(userWaId);
      if (fromDirectory) return fromDirectory;
      return lookupPhone(userWaId);
    })()
      .then((phone) => {
        cacheSet(userWaId, phone);
        return phone;
      })
      .finally(() => {
        inflight.delete(userWaId);
      });

    inflight.set(userWaId, promise);
    return promise;
  }

  return {
    resolvePhone,
    isAdminNumber(phone) {
      return Boolean(phone && adminNumbers.has(phone));
    },
    async warm() {
      const map = await loadDirectory();
      return map.size;
    },
  };
}
