export function computeBackoff(attempt, { baseMs = 1_000, maxMs = 60_000, jitterRatio = 0.2 } = {}) {
  const safeAttempt = Math.max(1, Number(attempt) || 1);
  const raw = Math.min(maxMs, baseMs * 2 ** (safeAttempt - 1));
  const jitter = raw * jitterRatio * Math.random();
  return Math.max(0, Math.round(raw + jitter));
}

export function computeRetryDelay(
  attempt,
  { baseMs = 1_000, maxMs = 60_000, retryAfterMs = null } = {},
) {
  const backoff = computeBackoff(attempt, { baseMs, maxMs });
  if (Number.isFinite(retryAfterMs) && retryAfterMs > 0) {
    return Math.min(maxMs, Math.max(backoff, retryAfterMs));
  }
  return backoff;
}
