import { getDailyQuotaLimit } from './settings.mjs';

export function reserveQuota({ repos, config, userId, jobId, now = Date.now(), unlimited = false }) {
  if (unlimited) {
    // Global admins should never hit the daily sticker limit. Do not write a
    // ledger row either, so their usage cannot consume a normal user's quota.
    return {
      alreadyReserved: false,
      consumed: false,
      used: 0,
      remaining: Number.POSITIVE_INFINITY,
      unlimited: true,
    };
  }
  const limit = getDailyQuotaLimit({ settings: repos.settings, config });
  return repos.quota.reserve({
    userId,
    jobId,
    limit,
    windowMs: config.quota.windowMs,
    now,
  });
}

export function consumeQuota({ repos, jobId }) {
  return repos.quota.consume(jobId);
}

export function releaseQuota({ repos, jobId }) {
  return repos.quota.release(jobId);
}

export function quotaStatus({ repos, config, userId, now = Date.now(), unlimited = false }) {
  if (unlimited) {
    return {
      used: 0,
      limit: Number.POSITIVE_INFINITY,
      remaining: Number.POSITIVE_INFINITY,
      nextExpiryAt: null,
      unlimited: true,
    };
  }
  const limit = getDailyQuotaLimit({ settings: repos.settings, config });
  return repos.quota.status(userId, limit, now);
}
