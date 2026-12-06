/**
 * User-facing notice budgets.
 *
 * The durable queue guarantees one notice per *job*, but a user can create many
 * jobs by sending many messages. These budgets guarantee at most N notices per
 * user/kind/window, which is what stops the "quota exceeded" message from being
 * repeated for every photo in a burst.
 */
export function claimNotice({ repos, config, userId, kind, now = Date.now() }) {
  if (!userId) return { allowed: false, sent: 0, remaining: 0, retryAfterMs: 0 };
  const notices = config.notices;
  let spec;
  switch (kind) {
    case 'quota':
      spec = { max: notices.quotaMax, windowMs: config.quota.windowMs };
      break;
    case 'rate':
      spec = { max: notices.rateMax, windowMs: notices.rateWindowMs };
      break;
    case 'admin-dead':
      spec = { max: notices.adminDeadMax, windowMs: notices.errorWindowMs };
      break;
    case 'error':
    default:
      spec = { max: notices.errorMax, windowMs: notices.errorWindowMs };
      break;
  }
  return repos.notices.claim({
    userId,
    kind,
    max: spec.max,
    windowMs: spec.windowMs,
    now,
  });
}

export function noticeBudgetText(kind) {
  switch (kind) {
    case 'quota':
      return 'تم الوصول إلى الحد اليومي';
    case 'rate':
      return 'الطلبات سريعة جدًا';
    default:
      return 'تعذّرت معالجة الطلب';
  }
}
