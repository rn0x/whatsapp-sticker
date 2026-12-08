import { dispatchCommand } from '../commands/index.mjs';
import { markHelpCooldown } from '../commands/help.mjs';
import { ensureWelcome } from '../domain/onboarding.mjs';
import { enforceRateLimit } from '../domain/ratelimit.mjs';
import { claimNotice } from '../domain/notices.mjs';
import { RateLimitedError, userMessageFor, isAppError } from '../util/errors.mjs';
import { parseCommand } from './triggers.mjs';
import { clientBotName, messageSenderName } from './identity.mjs';
import { createAdminResolver, normalizeNumber } from './admin.mjs';
import { isValidWaId } from '../util/ids.mjs';

function messageKey(message) {
  return message?.id?._serialized ?? `${message?.timestamp ?? Date.now()}`;
}

function maskNumber(value) {
  const digits = normalizeNumber(value);
  if (!digits) return null;
  if (digits.length <= 4) return '*'.repeat(digits.length);
  return `${digits.slice(0, 3)}***${digits.slice(-4)}`;
}

export function createRouter({ service, repos, queue, sender, config, logger }) {
  const adminResolver = createAdminResolver({ service, config, logger });

  async function resolveGroupAdmin(chatWaId, userWaId, resolvedNumber) {
    try {
      const client = service.getClient();
      const chat = await client.getChatById(chatWaId);
      if (!chat?.isGroup) return false;
      const participants = chat.participants ?? [];
      const targetIds = new Set([userWaId]);
      const targetNumbers = new Set([normalizeNumber(userWaId)]);
      if (resolvedNumber) {
        targetNumbers.add(resolvedNumber);
        targetIds.add(`${resolvedNumber}@c.us`);
        targetIds.add(`${resolvedNumber}@s.whatsapp.net`);
      }
      const participant = participants.find((item) => {
        const serialized = item.id?._serialized ?? item.id;
        return targetIds.has(serialized) || targetNumbers.has(normalizeNumber(serialized));
      });
      if (participant?.isAdmin || participant?.isSuperAdmin) return true;
      const owner = chat.owner?._serialized ?? chat.groupMetadata?.owner?._serialized ?? chat.owner;
      return owner ? targetNumbers.has(normalizeNumber(owner)) : false;
    } catch (error) {
      logger.debug({ err: error.message }, 'failed to resolve group admin status');
      return false;
    }
  }

  async function handleCommandError(error, ctx) {
    const expose = isAppError(error) && error.expose;
    if (!expose) {
      logger.error(
        {
          err: error.message,
          stack: error.stack ?? null,
          code: error.code ?? null,
          command: ctx.command?.name,
          chat_id: ctx.chat.id,
          user_wa_id: ctx.userWaId,
          resolved_number: maskNumber(ctx.resolvedNumber),
        },
        'command failed',
      );
    } else {
      logger.warn(
        {
          err: error.message,
          command: ctx.command?.name,
          chat_id: ctx.chat.id,
          user_wa_id: ctx.userWaId,
          resolved_number: maskNumber(ctx.resolvedNumber),
        },
        'command rejected',
      );
    }
    const text = expose ? userMessageFor(error) : 'تعذّر تنفيذ الأمر. حاول مرة أخرى لاحقًا.';
    try {
      queue.enqueueText({
        chatWaId: ctx.chatWaId,
        userWaId: ctx.userWaId,
        text,
        idempotencyKey: `cmd-error:${messageKey(ctx.message)}`,
        priority: 8,
        quotedMessageId: ctx.message.id?._serialized ?? null,
      });
    } catch (enqueueError) {
      logger.error({ err: enqueueError.message }, 'failed to enqueue command error reply');
    }
  }

  function recipientWaId(recipient) {
    if (!recipient) return '';
    if (typeof recipient === 'string') return recipient;
    return recipient._serialized ?? recipient.$1 ?? String(recipient);
  }

  async function handleGroupJoin(notification) {
    try {
      const chatWaId = notification?.chatId;
      if (!isValidWaId(chatWaId) || !chatWaId.endsWith('@g.us')) return;
      const botWid = service.getBotWid();
      if (!botWid) return;

      const recipients = Array.isArray(notification.recipientIds)
        ? notification.recipientIds
        : [];
      const botNumber = normalizeNumber(botWid);
      const botAdded = recipients.some((recipient) => {
        const value = recipientWaId(recipient);
        return value === botWid || (botNumber && normalizeNumber(value) === botNumber);
      });
      if (!botAdded) return;

      const authorWaId = notification.author || botWid;
      if (!isValidWaId(authorWaId)) return;
      const user = repos.users.upsert(authorWaId);
      if (user.is_blocked) return;
      const chat = repos.chats.upsert(chatWaId, 'group');

      const welcomed = ensureWelcome({
        repos,
        config,
        user,
        chat,
        isGroup: true,
        now: Date.now(),
        logger,
        enqueueText: (args) => queue.enqueueText(args),
      });
      if (welcomed.length > 0) markHelpCooldown(user.id);
      logger.info(
        { chat_id: chat.id, welcomed, author: normalizeNumber(authorWaId) },
        'bot added to group; welcome handled',
      );
    } catch (error) {
      logger.error({ err: error.message }, 'failed to handle group join');
    }
  }

  async function handleMessage(message) {
    if (!message || message.fromMe) return;
    const chatWaId = message.from;
    const userWaId = message.author || message.from;
    if (!chatWaId || !userWaId) return;
    if (message.isStatus) return;
    if (chatWaId.includes('@broadcast') || chatWaId.includes('@newsletter')) return;
    if (!isValidWaId(chatWaId) || !isValidWaId(userWaId)) {
      logger.debug(
        { chat_wa_id: chatWaId, user_wa_id: userWaId, type: message.type },
        'message ignored; sender or chat id is not a valid WhatsApp id',
      );
      return;
    }

    const isGroup = chatWaId.endsWith('@g.us');
    const type = isGroup ? 'group' : 'private';

    const user = repos.users.upsert(userWaId);
    if (user.is_blocked) return;
    const chat = repos.chats.upsert(chatWaId, type);
    const command = parseCommand(message.body);

    let quotedMessage = null;
    if (message.hasQuotedMsg) {
      try {
        quotedMessage = (await message.getQuotedMessage()) ?? null;
      } catch (error) {
        logger.debug(
          { chat_id: chat.id, err: error.message },
          'failed to resolve quoted message',
        );
        quotedMessage = null;
      }
    }
    const memberName = messageSenderName(message);
    const botName = clientBotName(service.getClient());
    const helpCommand = command?.name === 'help';

    // The bot is command-only. A first private message still gets the welcome,
    // even when it is plain text. For #help we mark the user as onboarded but
    // suppress the welcome because the help reply is the same text; this avoids
    // sending two identical messages.
    if (!isGroup) {
      const welcomed = ensureWelcome({
        repos,
        config,
        user,
        chat,
        isGroup,
        now: Date.now(),
        logger,
        suppressUserWelcome: helpCommand,
        enqueueText: (args) => queue.enqueueText(args),
      });
      // The welcome text is the same as #help. If it was just queued, avoid a
      // second identical help reply in the next 60 seconds.
      if (welcomed.length > 0) markHelpCooldown(user.id);
    }

    // Group onboarding also runs before the command gate, so a group receives
    // its one-time welcome on the first ordinary message.
    if (isGroup) {
      const welcomed = ensureWelcome({
        repos,
        config,
        user,
        chat,
        isGroup,
        now: Date.now(),
        logger,
        suppressGroupWelcome: helpCommand,
        enqueueText: (args) => queue.enqueueText(args),
      });
      if (welcomed.length > 0) markHelpCooldown(user.id);
    }

    if (!command) {
      logger.debug({ chat_id: chat.id, type }, 'message ignored; the bot is command-only');
      return;
    }

    if (command) {
      try {
        enforceRateLimit({ repos, config, userId: user.id, chatId: chat.id, isGroup });
      } catch (error) {
        if (error instanceof RateLimitedError) {
          logger.warn(
            {
              chat_id: chat.id,
              user_id: user.id,
              scope: error.meta?.scope,
              retry_after_ms: error.retryAfterMs,
            },
            'command rejected by rate limiter',
          );
          try {
            // Repeating "slow down" for every message is itself spam. Cap it at
            // a small number of notices per user/window.
            const budget = claimNotice({
              repos,
              config,
              userId: user.id,
              kind: 'rate',
            });
            if (budget.allowed) {
              queue.enqueueText({
                chatWaId,
                userWaId,
                text: error.userMessage,
                idempotencyKey: `rate-notice:${user.id}:${Date.now()}`,
                priority: 9,
                quotedMessageId: message.id?._serialized ?? null,
              });
            }
          } catch {
            // A notice is best effort; never fail the message handler.
          }
          return;
        }
        throw error;
      }

      const resolvedNumber = await adminResolver.resolvePhone(userWaId, message);
      const isGlobalAdmin = adminResolver.isAdminNumber(resolvedNumber);
      const isGroupAdmin = isGroup
        ? isGlobalAdmin || (await resolveGroupAdmin(chatWaId, userWaId, resolvedNumber))
        : false;
      const ctx = {
        message,
        quotedMessage,
        command,
        user,
        chat,
        chatWaId,
        userWaId,
        resolvedNumber,
        isGroup,
        isGroupAdmin,
        isGlobalAdmin,
        service,
        repos,
        queue,
        sender,
        config,
        logger,
        version: '1.0.0',
        memberName,
        botName,
      };
      try {
        const result = await dispatchCommand(ctx);
        logger.info(
          {
            chat_id: chat.id,
            user_id: user.id,
            command: command.name,
            handled: Boolean(result?.handled),
          },
          'command processed',
        );
      } catch (error) {
        await handleCommandError(error, ctx);
      }
      return;
    }
  }

  return {
    handleMessage,
    handleGroupJoin,
    warmAdminDirectory: () => adminResolver.warm(),
  };
}
