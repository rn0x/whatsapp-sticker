/**
 * Short-lived, in-memory claims for explicit media commands.
 *
 * A double tap on a WhatsApp command button can deliver the same command twice
 * (or two commands seconds apart). Both would otherwise create separate ingest
 * jobs and send two stickers for one source. The claim is keyed by the source
 * message and expires quickly so a genuine retry after a failure still works.
 */
const claims = new Map();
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

export function resetMediaCommandClaims() {
  claims.clear();
}
