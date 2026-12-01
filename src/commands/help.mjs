import { buildHelpText } from '../domain/onboarding.mjs';
import { replyText } from './helpers.mjs';

const cooldowns = new Map();

export function markHelpCooldown(userId, now = Date.now()) {
  cooldowns.set(userId, now);
  if (cooldowns.size > 10_000) cooldowns.clear();
}

export async function helpCommand(ctx) {
  const now = Date.now();
  const last = cooldowns.get(ctx.user.id) ?? 0;
  if (now - last < 60_000) {
    return { handled: true, suppressed: true };
  }
  cooldowns.set(ctx.user.id, now);
  if (cooldowns.size > 10_000) cooldowns.clear();
  replyText(ctx, buildHelpText(ctx.config), { suffix: 'help' });
  return { handled: true };
}
