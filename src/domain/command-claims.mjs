/**
 * Short-lived, in-memory claims for explicit media commands.
 *
 * A double tap on a WhatsApp command button can deliver the same command twice
 * (or two commands seconds apart). Both would otherwise create separate ingest
 * jobs and send two stickers for one source. The claim is keyed by the source
 * message and expires quickly so a genuine retry after a failure still works.
 */
const claims = new Map();
const bursts = new Map();
const MAX_ENTRIES = 5_000;

export function claimMediaCommand(
  kind,
  chatWaId,
  sourceMessageId,
  now = Date.now(),
  ttlMs = 60_000,
) {
  if (!chatWaId || !sourceMessageId) return true;
  const key = `${kind}:${chatWaId}:${sourceMessageId}`;
  const expiresAt = claims.get(key);
  if (expiresAt !== undefined && expiresAt > now) return false;
  claims.set(key, now + Math.max(1_000, ttlMs));
  if (claims.size > MAX_ENTRIES) {
    for (const [entry, expires] of claims) {
      if (expires <= now) claims.delete(entry);
    }
  }
  return true;
}

/**
 * Collapse a burst of commands from one user/chat. WhatsApp albums deliver each
 * media item as a separate message with the same caption (`#audio`), which used
 * to create one job per item and therefore multiple stickers for one visible
 * command. The first command in the window wins; the rest are ignored.
 */
export function claimCommandBurst(
  kind,
  chatWaId,
  userWaId,
  now = Date.now(),
  windowMs = 10_000,
) {
  if (!chatWaId || !userWaId) return true;
  const key = `${kind}:${chatWaId}:${userWaId}`;
  const last = bursts.get(key) ?? 0;
  if (now - last < Math.max(500, windowMs)) return false;
  bursts.set(key, now);
  if (bursts.size > MAX_ENTRIES) {
    for (const [entry, value] of bursts) {
      if (now - value >= windowMs) bursts.delete(entry);
    }
  }
  return true;
}

export function resetMediaCommandClaims() {
  claims.clear();
  bursts.clear();
}
