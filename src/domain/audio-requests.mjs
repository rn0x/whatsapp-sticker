// Tracks videos/voice notes that the user explicitly asked to turn into a
// sound sticker. An automatic visual-sticker job for the same source must not
// send a second (normal) sticker once an explicit #audio request is pending.
const DEFAULT_TTL_MS = 120_000;
const MAX_ENTRIES = 5_000;

const requests = new Map();

function keyOf(chatWaId, sourceMessageId) {
  if (!chatWaId || !sourceMessageId) return null;
  return `${chatWaId}:${sourceMessageId}`;
}

function prune(now) {
  if (requests.size <= MAX_ENTRIES) return;
  for (const [key, expiresAt] of requests) {
    if (expiresAt <= now) requests.delete(key);
  }
}

export function markAudioRequested(chatWaId, sourceMessageId, now = Date.now(), ttlMs = DEFAULT_TTL_MS) {
  const key = keyOf(chatWaId, sourceMessageId);
  if (!key) return;
  requests.set(key, now + Math.max(1_000, ttlMs));
  prune(now);
}

export function isAudioRequested(chatWaId, sourceMessageId, now = Date.now()) {
  const key = keyOf(chatWaId, sourceMessageId);
  if (!key) return false;
  const expiresAt = requests.get(key);
  if (expiresAt === undefined) return false;
  if (expiresAt <= now) {
    requests.delete(key);
    return false;
  }
  return true;
}

export function clearAudioRequested(chatWaId, sourceMessageId) {
  const key = keyOf(chatWaId, sourceMessageId);
  if (key) requests.delete(key);
}

export function resetAudioRequests() {
  requests.clear();
}
