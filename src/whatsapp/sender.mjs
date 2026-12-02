import whatsapp from 'whatsapp-web.js';
import { AudioStickerError, TransientError, MediaTooLargeError } from '../util/errors.mjs';
import { extensionForMime, readBase64Limited, statSafe } from '../util/media-io.mjs';
import { withTimeout, sleep } from '../util/clock.mjs';
import { buildStickerSendOptions } from '../sticker/metadata.mjs';
import {
  SOUND_STICKER_AUDIO_MIME,
  prepareSoundStickerPayload,
} from '../sticker/sound-sticker.mjs';

const { MessageMedia } = whatsapp;

const OUTGOING_ACK_SENT = 1;
const OUTGOING_ACK_DELIVERED = 2;
const SOUND_STATE_TIMEOUT_MS = 15_000;
const SOUND_STATE_POLL_MS = 500;
const SOUND_STATE_CHECK_TIMEOUT_MS = 5_000;
const MEDIA_SEND_GAP_MS = 750;

function sentMessageId(result) {
  return result?.id?._serialized ?? result?.id ?? null;
}

async function readOutgoingMessageState(client, messageId) {
  if (!client?.pupPage || !messageId) return { checked: false };
  try {
    const state = await withTimeout(
      client.pupPage.evaluate((id) => {
        let msg = null;
        try {
          msg = window.require('WAWebCollections')?.Msg?.get(id);
        } catch {
          msg = null;
        }
        if (!msg) return { missing: true };
        return {
          ack: typeof msg.ack === 'number' ? msg.ack : 0,
          serverId: msg.serverId ?? null,
          type: msg.type,
          isUnsentMedia: msg.isUnsentMedia ?? null,
          mediaStage: msg.mediaData?.mediaStage ?? null,
          hasMediaKey: Boolean(msg.mediaKey),
          hasStickerAudio: Boolean(msg.stickerAudio),
          stickerAudioKeys: msg.stickerAudio ? Object.keys(msg.stickerAudio) : [],
        };
      }, messageId),
      SOUND_STATE_CHECK_TIMEOUT_MS,
      () => new Error('outgoing message state check timed out'),
    );
    return { checked: true, ...state };
  } catch (error) {
    return { checked: false, error: error.message };
  }
}

// waitUntilMsgSent only proves that WhatsApp Web created a local message. A
// message can still be rejected by the server and stay at ack 0 forever. Poll
// the outgoing model until WhatsApp acknowledges it, so the job cannot report a
// success for a sticker that was never delivered.
async function waitForOutgoingDelivery(client, messageId, { timeoutMs = SOUND_STATE_TIMEOUT_MS } = {}) {
  if (!client?.pupPage || !messageId) return { checked: false };
  const deadline = Date.now() + timeoutMs;
  let state = null;
  while (Date.now() < deadline) {
    state = await readOutgoingMessageState(client, messageId);
    if (!state.checked) return state;
    if (!state.missing) {
      if (state.ack >= OUTGOING_ACK_SENT) return state;
      if (state.ack < 0) return state;
      if (state.isUnsentMedia === true) return state;
    }
    await sleep(SOUND_STATE_POLL_MS);
  }
  return state ?? { checked: false };
}

async function loadStickerMedia(filePath, config) {
  const stat = await statSafe(filePath);
  if (!stat?.isFile() || stat.size === 0) {
    throw new TransientError('Sticker file is missing before send');
  }
  if (stat.size > config.sticker.maxBytes) {
    throw new MediaTooLargeError('Sticker file exceeds WhatsApp size limit');
  }
  const base64 = await readBase64Limited(filePath, config.sticker.maxBytes);
  return {
    stat,
    base64,
    media: new MessageMedia('image/webp', base64, 'sticker.webp', stat.size),
  };
}

function isTransientSendError(error) {
  if (!error) return false;
  if (error instanceof TransientError) return true;
  const message = String(error.message ?? '');
  return (
    /not ready|not connected|disconnected|Target closed|Session closed|Protocol error|Evaluation failed|timed out/i.test(
      message,
    ) || ['ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'EAI_AGAIN'].includes(error.code)
  );
}

export function createSender({ service, config, logger }) {
  async function run(operation, { label, retries = 2, retryDelayMs = 750, timeoutMs = 60_000 } = {}) {
    let lastError = null;
    for (let attempt = 1; attempt <= retries; attempt += 1) {
      if (!service.isReady()) {
        lastError = new TransientError(`WhatsApp client is not ready (${label})`);
      } else {
        try {
          return await withTimeout(
            operation(),
            timeoutMs,
            () => new TransientError(`WhatsApp ${label} timed out after ${timeoutMs}ms`),
          );
        } catch (error) {
          lastError = error;
          if (!isTransientSendError(error)) break;
        }
      }
      if (attempt < retries) {
        logger.warn({ label, attempt, err: lastError?.message }, 'retrying WhatsApp send');
        await sleep(retryDelayMs * attempt);
      }
    }
    if (lastError instanceof TransientError) throw lastError;
    throw new TransientError(`WhatsApp ${label} failed: ${lastError?.message ?? 'unknown error'}`, {
      cause: lastError ?? undefined,
    });
  }

  const mediaChains = new Map();

  function serializeMediaSend(chatWaId, task) {
    const previous = mediaChains.get(chatWaId) ?? Promise.resolve();
    const current = previous.catch(() => {}).then(task);
    const tracked = current.finally(() => {
      if (mediaChains.get(chatWaId) === tracked) mediaChains.delete(chatWaId);
    });
    mediaChains.set(chatWaId, tracked);
    return tracked;
  }

  return {
    async sendText(chatWaId, text, { quotedMessageId = null } = {}) {
      const client = service.getClient();
      const options = { sendSeen: false, waitUntilMsgSent: true };
      if (quotedMessageId) options.quotedMessageId = quotedMessageId;
      return run(() => client.sendMessage(chatWaId, text, options), { label: 'sendText' });
    },

    async sendSticker(chatWaId, filePath, { rights, quotedMessageId = null, extra = null } = {}) {
      return serializeMediaSend(chatWaId, async () => {
        const { media } = await loadStickerMedia(filePath, config);
        const options = buildStickerSendOptions({ rights, quotedMessageId });
        if (extra) options.extra = extra;
        const client = service.getClient();
        const result = await run(() => client.sendMessage(chatWaId, media, options), {
          label: 'sendSticker',
          retries: 1,
          timeoutMs: 120_000,
        });
        await sleep(MEDIA_SEND_GAP_MS);
        return result;
      });
    },

    async sendSoundSticker(
      chatWaId,
      stickerPath,
      audioPath,
      {
        rights,
        quotedMessageId = null,
        audioMime = SOUND_STICKER_AUDIO_MIME,
        audioDuration = null,
      } = {},
    ) {
      return serializeMediaSend(chatWaId, async () => {
        const { media } = await loadStickerMedia(stickerPath, config);
        const audioStat = await statSafe(audioPath);
        if (!audioStat?.isFile() || audioStat.size === 0) {
          throw new TransientError('Audio file is missing before sound-sticker send');
        }
        if (audioStat.size > config.features.audioMaxBytes) {
          throw new MediaTooLargeError('Audio file exceeds WhatsApp size limit');
        }
        const audioBase64 = await readBase64Limited(
          audioPath,
          config.features.audioMaxBytes,
        );
        const client = service.getClient();
        const extra = await prepareSoundStickerPayload(client, {
          stickerBase64: media.data,
          audioBase64,
          audioMime,
          audioDuration,
        });
        const options = buildStickerSendOptions({ rights, quotedMessageId });
        options.extra = extra;
        const sent = await run(() => client.sendMessage(chatWaId, media, options), {
          label: 'sendSoundSticker',
          retries: 1,
          timeoutMs: 120_000,
        });
        const messageId = sentMessageId(sent);
        const state = await waitForOutgoingDelivery(client, messageId);
        logger.info({ message_id: messageId, state }, 'sound sticker send state');
        if (!state.checked) {
          logger.warn(
            { message_id: messageId },
            'could not verify sound sticker delivery; leaving the send as-is',
          );
          await sleep(MEDIA_SEND_GAP_MS);
          return sent;
        }
        if (state.missing || (state.ack ?? 0) < OUTGOING_ACK_SENT || state.isUnsentMedia === true) {
          throw new AudioStickerError('Sound sticker was not accepted by WhatsApp', {
            userMessage:
              'لم يتمكن البوت من تأكيد إرسال الملصق الصوتي، لذلك لم يُعتبر الطلب ناجحًا. لم أُعد المحاولة تلقائيًا لتجنّب إرسال نسخة مكررة. إذا لم يصلك الملصق، انتظر قليلًا ثم ردّ على الرسالة بالأمر #audio.',
          });
        }
        if ((state.ack ?? 0) < OUTGOING_ACK_DELIVERED) {
          logger.warn(
            { message_id: messageId, ack: state.ack },
            'sound sticker is accepted by the server but delivery is not confirmed yet',
          );
        }
        await sleep(MEDIA_SEND_GAP_MS);
        return sent;
      });
    },

    async sendAudio(chatWaId, filePath, { quotedMessageId = null } = {}) {
      return serializeMediaSend(chatWaId, async () => {
        const stat = await statSafe(filePath);
        if (!stat?.isFile() || stat.size === 0) {
          throw new TransientError('Audio file is missing before send');
        }
        if (stat.size > config.features.audioMaxBytes) {
          throw new MediaTooLargeError('Audio file exceeds WhatsApp size limit');
        }
        const base64 = await readBase64Limited(filePath, config.features.audioMaxBytes);
        const media = new MessageMedia('audio/ogg', base64, 'audio.ogg', stat.size);
        const options = { sendAudioAsVoice: true, sendSeen: false, waitUntilMsgSent: true };
        if (quotedMessageId) options.quotedMessageId = quotedMessageId;
        const client = service.getClient();
        const result = await run(() => client.sendMessage(chatWaId, media, options), {
          label: 'sendAudio',
          retries: 1,
          timeoutMs: 120_000,
        });
        await sleep(MEDIA_SEND_GAP_MS);
        return result;
      });
    },

    async sendMediaPreview(
      chatWaId,
      filePath,
      mime,
      { caption = null, quotedMessageId = null } = {},
    ) {
      return serializeMediaSend(chatWaId, async () => {
        const stat = await statSafe(filePath);
        if (!stat?.isFile() || stat.size === 0) {
          throw new TransientError('Preview media file is missing before send');
        }
        if (stat.size > config.sticker.maxInputBytes) {
          throw new MediaTooLargeError('Preview media exceeds the configured input size limit');
        }
        const normalizedMime = /^(image|video)\//i.test(String(mime ?? ''))
          ? mime
          : 'application/octet-stream';
        const base64 = await readBase64Limited(filePath, config.sticker.maxInputBytes);
        const media = new MessageMedia(
          normalizedMime,
          base64,
          `preview.${extensionForMime(normalizedMime)}`,
          stat.size,
        );
        const options = { sendSeen: false, waitUntilMsgSent: true };
        if (caption) options.caption = caption;
        if (quotedMessageId) options.quotedMessageId = quotedMessageId;
        const client = service.getClient();
        const result = await run(() => client.sendMessage(chatWaId, media, options), {
          label: 'sendMediaPreview',
          retries: 1,
          timeoutMs: 120_000,
        });
        await sleep(MEDIA_SEND_GAP_MS);
        return result;
      });
    },

    async sendImage(chatWaId, filePath, { caption = null, quotedMessageId = null } = {}) {
      return serializeMediaSend(chatWaId, async () => {
        const stat = await statSafe(filePath);
        if (!stat?.isFile() || stat.size === 0) {
          throw new TransientError('Image file is missing before send');
        }
        const base64 = await readBase64Limited(filePath, 8 * 1024 * 1024);
        const media = new MessageMedia('image/webp', base64, 'image.webp', stat.size);
        const options = { sendSeen: false, waitUntilMsgSent: true };
        if (caption) options.caption = caption;
        if (quotedMessageId) options.quotedMessageId = quotedMessageId;
        const client = service.getClient();
        const result = await run(() => client.sendMessage(chatWaId, media, options), {
          label: 'sendImage',
          retries: 1,
        });
        await sleep(MEDIA_SEND_GAP_MS);
        return result;
      });
    },
  };
}
