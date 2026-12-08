import { quotaStatus } from '../domain/quota.mjs';
import { replyText } from './helpers.mjs';

export async function statusCommand(ctx) {
  const stats = ctx.queue.stats();
  const quota = quotaStatus({
    repos: ctx.repos,
    config: ctx.config,
    userId: ctx.user.id,
    unlimited: Boolean(ctx.isGlobalAdmin),
  });
  const running = ctx.repos.jobs.runningForUser(ctx.user.id);
  const lines = [
    '📊 حالة البوت',
    quota.unlimited
      ? 'حصتك: غير محدودة (مشرف عام)'
      : `حصتك: ${quota.used}/${quota.limit} (متبقي ${quota.remaining}) خلال آخر 24 ساعة`,
    `مهامك قيد المعالجة: ${running}`,
    `الطابور: ${stats.queued} بانتظار، ${stats.running} قيد المعالجة، ${stats.retrying} لإعادة المحاولة`,
    `مهام ميتة: ${stats.dead} | مكتملة: ${stats.succeeded}`,
  ];
  replyText(ctx, lines.join('\n'), { suffix: 'status' });
  return { handled: true };
}
