import { inImmediateTransaction } from '../connection.mjs';
import { RateLimitedError } from '../../util/errors.mjs';

export function createRateLimitRepo(db) {
  const selectStmt = db.prepare(
    'SELECT tokens, updated_at FROM rate_buckets WHERE scope = ? AND key = ?',
  );
  const upsertStmt = db.prepare(`
    INSERT INTO rate_buckets (scope, key, tokens, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(scope, key) DO UPDATE SET tokens = excluded.tokens, updated_at = excluded.updated_at
  `);

  const evaluate = (bucket, now) => {
    const row = selectStmt.get(bucket.scope, bucket.key);
    const burst = Math.max(1, bucket.burst);
    const ratePerMs = bucket.perMinute / 60_000;
    let tokens = row ? row.tokens : burst;
    if (row) {
      const elapsed = Math.max(0, now - row.updated_at);
      tokens = Math.min(burst, tokens + elapsed * ratePerMs);
    } else {
      tokens = burst;
    }
    return { ...bucket, tokens, ratePerMs, burst };
  };

  const consumeTx = db.transaction((buckets, now) => {
    const evaluated = buckets.map((bucket) => evaluate(bucket, now));
    let retryAfterMs = 0;
    let rejectedScope = null;
    for (const bucket of evaluated) {
      if (bucket.tokens < 1) {
        const wait = Math.ceil((1 - bucket.tokens) / bucket.ratePerMs);
        if (wait > retryAfterMs) {
          retryAfterMs = wait;
          rejectedScope = bucket.scope;
        }
      }
    }
    if (rejectedScope) {
      for (const bucket of evaluated) {
        upsertStmt.run(bucket.scope, bucket.key, bucket.tokens, now);
      }
      throw new RateLimitedError(Math.max(250, retryAfterMs), rejectedScope);
    }
    for (const bucket of evaluated) {
      upsertStmt.run(bucket.scope, bucket.key, bucket.tokens - 1, now);
    }
    return {
      allowed: true,
      buckets: evaluated.map((bucket) => ({
        scope: bucket.scope,
        key: bucket.key,
        remaining: Math.max(0, bucket.tokens - 1),
        burst: bucket.burst,
      })),
    };
  });

  return {
    consume(buckets, now = Date.now()) {
      return consumeTx.immediate(buckets, now);
    },
    peek(scope, key, burst, now = Date.now()) {
      const bucket = evaluate({ scope, key, burst, perMinute: 1 }, now);
      return { tokens: bucket.tokens, updatedAt: now };
    },
    reset() {
      db.prepare('DELETE FROM rate_buckets').run();
    },
    transaction(fn) {
      return inImmediateTransaction(db, fn);
    },
  };
}
