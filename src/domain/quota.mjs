import { getDailyQuotaLimit } from './settings.mjs';

export function reserveQuota({ repos, config, userId, jobId, now = Date.now() }) {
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

export function quotaStatus({ repos, config, userId, now = Date.now() }) {
  const limit = getDailyQuotaLimit({ settings: repos.settings, config });
  return repos.quota.status(userId, limit, now);
}
