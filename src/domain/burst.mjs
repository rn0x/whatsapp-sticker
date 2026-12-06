/**
 * In-memory burst protection for automatic media conversion.
 *
 * AUTO mode converts every incoming photo/video. A user who sends 20-100 files
 * at once would otherwise enqueue 20-100 CPU-heavy jobs and monopolise the bot.
 * Once the burst threshold is crossed we drop further automatic media for that
 * user for a cool-down period. Explicit commands (#sticker/#audio) still work.
 */
export function createBurstGuard({ config, now = Date.now } = {}) {
  const users = new Map();
  const windowMs = Math.max(1_000, config.spam.burstWindowMs);
  const limit = Math.max(1, config.spam.burstMax);
  const cooldownMs = Math.max(1_000, config.spam.burstCooldownMs);

  function prune(state, current) {
    while (state.hits.length > 0 && current - state.hits[0] > windowMs) {
      state.hits.shift();
    }
  }

  function stateFor(userId, current) {
    let state = users.get(userId);
    if (!state) {
      state = { hits: [], blockedUntil: 0, tripId: 0 };
      users.set(userId, state);
    }
    prune(state, current);
    if (users.size > 20_000) {
      for (const [key, value] of users) {
        if (value.blockedUntil <= current && value.hits.length === 0) users.delete(key);
      }
    }
    return state;
  }

  return {
    /**
     * Record one automatic media message. Returns whether it may be converted.
     * `justTripped` is true only on the message that crossed the threshold, so
     * the caller can enqueue exactly one warning.
     */
    record(userId, current = now()) {
      const state = stateFor(userId, current);
      if (state.blockedUntil > current) {
        return {
          allowed: false,
          retryAfterMs: state.blockedUntil - current,
          justTripped: false,
          tripId: state.tripId,
        };
      }

      if (state.blockedUntil && state.blockedUntil <= current) {
        state.blockedUntil = 0;
      }

      state.hits.push(current);
      if (state.hits.length > limit) {
        state.hits = [];
        state.blockedUntil = current + cooldownMs;
        state.tripId += 1;
        return {
          allowed: false,
          retryAfterMs: cooldownMs,
          justTripped: true,
          tripId: state.tripId,
        };
      }

      return {
        allowed: true,
        retryAfterMs: 0,
        justTripped: false,
        tripId: state.tripId,
        remaining: Math.max(0, limit - state.hits.length),
      };
    },

    isBlocked(userId, current = now()) {
      const state = users.get(userId);
      return Boolean(state && state.blockedUntil > current);
    },

    retryAfterMs(userId, current = now()) {
      const state = users.get(userId);
      return state && state.blockedUntil > current ? state.blockedUntil - current : 0;
    },

    reset(userId) {
      if (userId) users.delete(userId);
      else users.clear();
    },
  };
}
