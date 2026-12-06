import { createAuditRepo } from './audit.mjs';
import { createChatsRepo } from './chats.mjs';
import { createJobsRepo } from './jobs.mjs';
import { createMediaCacheRepo } from './media_cache.mjs';
import { createNsfwReviewsRepo } from './nsfw_reviews.mjs';
import { createNoticeRepo } from './notices.mjs';
import { createQuotaRepo } from './quota.mjs';
import { createRateLimitRepo } from './rate_limits.mjs';
import { createSendsRepo } from './sends.mjs';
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
    nsfwReviews: createNsfwReviewsRepo(db),
    notices: createNoticeRepo(db),
    sends: createSendsRepo(db),
    settings: createSettingsRepo(db),
    audit: createAuditRepo(db),
  };
}

export {
  createAuditRepo,
  createChatsRepo,
  createJobsRepo,
  createMediaCacheRepo,
  createNsfwReviewsRepo,
  createNoticeRepo,
  createQuotaRepo,
  createRateLimitRepo,
  createSendsRepo,
  createSettingsRepo,
  createUsersRepo,
};
