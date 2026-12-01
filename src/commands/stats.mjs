import { replyText, requireGlobalAdmin } from './helpers.mjs';

export async function statsCommand(ctx) {
  requireGlobalAdmin(ctx);
  if (ctx.isGroup) {
    replyText(ctx, 'استخدم الأمر #stats في محادثة خاصة مع البوت.', { suffix: 'stats-dm-only' });
    return { handled: true };
  }

  const stats = ctx.queue.stats();
  const quota = ctx.repos.quota.totals();
  const media = ctx.repos.mediaCache.totals();
  const nsfwPending = ctx.repos.nsfwReviews.countPending();
  const dead = ctx.repos.jobs.listDead(5);
  const uptime = process.uptime();
  const hours = Math.floor(uptime / 3600);
  const minutes = Math.floor((uptime % 3600) / 60);

  const lines = [
    '📈 إحصاءات المشرف',
    `المستخدمون: ${ctx.repos.users.count()} | المحادثات: ${ctx.repos.chats.count()}`,
    `المهام: ${stats.queued} queued / ${stats.running} running / ${stats.retrying} retrying`,
    `مكتملة: ${stats.succeeded} | ميتة: ${stats.dead}`,
    `الحصص النشطة: ${quota.reserved} محجوزة / ${quota.consumed} مستهلكة`,
    `كاش الوسائط: ${media.n} ملفات (${(Number(media.bytes) / (1024 * 1024)).toFixed(1)} MB)`,
    `مراجعات NSFW المعلقة: ${nsfwPending}`,
    `زمن التشغيل: ${hours}h ${minutes}m`,
    `النسخة: ${ctx.version ?? 'unknown'}`,
  ];
  if (dead.length > 0) {
    lines.push('', 'آخر المهام الميتة:');
    for (const job of dead) {
      lines.push(`- ${job.type} (${job.id.slice(0, 10)}): ${String(job.last_error ?? '').slice(0, 90)}`);
    }
  }
  replyText(ctx, lines.join('\n'), { suffix: 'stats' });
  return { handled: true };
}
