import { createAuditRepo } from './audit.mjs';
import { createChatsRepo } from './chats.mjs';
import { createJobsRepo } from './jobs.mjs';
import { createMediaCacheRepo } from './media_cache.mjs';
import { createQuotaRepo } from './quota.mjs';
import { createRateLimitRepo } from './rate_limits.mjs';
import { createSettingsRepo } from './settings.mjs';
import { createUsersRepo } from './users.mjs';

export function createRepositories(db) {
  return {
    users: createUsersRepo(db),
    chats: createChatsRepo(db),
    jobs: createJobsRepo(db),
    quota: createQuotaRepo(db),
    rateLimits: createRateLimitRepo(db),
    mediaCache: createMediaCacheRepo(db),
    settings: createSettingsRepo(db),
    audit: createAuditRepo(db),
  };
}

export {
  createAuditRepo,
  createChatsRepo,
  createJobsRepo,
  createMediaCacheRepo,
  createQuotaRepo,
  createRateLimitRepo,
  createSettingsRepo,
  createUsersRepo,
};
