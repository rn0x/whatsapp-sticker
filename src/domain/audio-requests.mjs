// Tracks videos/voice notes that the user explicitly asked to turn into a
// sound sticker. An automatic visual-sticker job for the same source must not
// send a second (normal) sticker once an explicit #audio request is pending.
const DEFAULT_TTL_MS = 120_000;
const MAX_ENTRIES = 5_000;

const requests = new Map();
const commandClaims = new Map();
const ackAt = new Map();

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

/**
 * Deduplicate rapid #audio commands for the same source message. Without this,
 * double-tapping send (or a WhatsApp redelivery) creates two ingest jobs, two
 * "processing" acknowledgements and two sound-sticker sends for one video.
 *
 * The claim is deliberately short-lived: after a failure the user can retry.
 */
export function claimAudioCommand(
  chatWaId,
  sourceMessageId,
  now = Date.now(),
  ttlMs = 60_000,
) {
  const key = keyOf(chatWaId, sourceMessageId);
  if (!key) return true;
  const expiresAt = commandClaims.get(key);
  if (expiresAt !== undefined && expiresAt > now) return false;
  commandClaims.set(key, now + Math.max(1_000, ttlMs));
  if (commandClaims.size > MAX_ENTRIES) {
    for (const [entry, expires] of commandClaims) {
      if (expires <= now) commandClaims.delete(entry);
    }
  }
  return true;
}

/**
 * Throttle the "processing your audio sticker" acknowledgement per chat/user.
 * Two different audio requests arriving together should not produce two
 * identical acknowledgement bubbles; the stickers themselves are still
 * processed normally.
 */
export function claimAudioAck(chatWaId, userWaId, now = Date.now(), windowMs = 10_000) {
  if (!chatWaId || !userWaId) return true;
  const key = `${chatWaId}:${userWaId}`;
  const last = ackAt.get(key) ?? 0;
  if (now - last < Math.max(1_000, windowMs)) return false;
  ackAt.set(key, now);
  if (ackAt.size > MAX_ENTRIES) {
    for (const [entry, value] of ackAt) {
      if (now - value >= windowMs) ackAt.delete(entry);
    }
  }
  return true;
}

export function resetAudioRequests() {
  requests.clear();
  commandClaims.clear();
  ackAt.clear();
}
