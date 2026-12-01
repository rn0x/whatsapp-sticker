import { quotaStatus } from '../domain/quota.mjs';
import { describeMode } from '../domain/modes.mjs';
import { replyText } from './helpers.mjs';

export async function statusCommand(ctx) {
  const stats = ctx.queue.stats();
  const quota = quotaStatus({ repos: ctx.repos, config: ctx.config, userId: ctx.user.id });
  const running = ctx.repos.jobs.runningForUser(ctx.user.id);
  const lines = [
    '📊 حالة البوت',
    `حصتك: ${quota.used}/${quota.limit} (متبقي ${quota.remaining}) خلال آخر 24 ساعة`,
    `مهامك قيد المعالجة: ${running}`,
    `الطابور: ${stats.queued} بانتظار، ${stats.running} قيد المعالجة، ${stats.retrying} لإعادة المحاولة`,
    `مهام ميتة: ${stats.dead} | مكتملة: ${stats.succeeded}`,
  ];
  if (ctx.isGroup) {
    lines.push(`وضع المجموعة: ${describeMode(ctx.chat.mode)} (${ctx.chat.mode})`);
  }
  replyText(ctx, lines.join('\n'), { suffix: 'status' });
  return { handled: true };
}
