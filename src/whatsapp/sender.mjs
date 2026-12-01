import whatsapp from 'whatsapp-web.js';
import { TransientError, MediaTooLargeError } from '../util/errors.mjs';
import { readBase64Limited, statSafe } from '../util/media-io.mjs';
import { withTimeout, sleep } from '../util/clock.mjs';
import { buildStickerSendOptions } from '../sticker/metadata.mjs';
import {
  SOUND_STICKER_AUDIO_MIME,
  prepareSoundStickerPayload,
} from '../sticker/sound-sticker.mjs';

const { MessageMedia } = whatsapp;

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

  return {
    async sendText(chatWaId, text, { quotedMessageId = null } = {}) {
      const client = service.getClient();
      const options = { sendSeen: false, waitUntilMsgSent: true };
      if (quotedMessageId) options.quotedMessageId = quotedMessageId;
      return run(() => client.sendMessage(chatWaId, text, options), { label: 'sendText' });
    },

    async sendSticker(chatWaId, filePath, { rights, quotedMessageId = null, extra = null } = {}) {
      const { media } = await loadStickerMedia(filePath, config);
      const options = buildStickerSendOptions({ rights, quotedMessageId });
      if (extra) options.extra = extra;
      const client = service.getClient();
      return run(() => client.sendMessage(chatWaId, media, options), {
        label: 'sendSticker',
        retries: 1,
        timeoutMs: 120_000,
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
      return run(() => client.sendMessage(chatWaId, media, options), {
        label: 'sendSoundSticker',
        retries: 1,
        timeoutMs: 120_000,
      });
    },

    async sendAudio(chatWaId, filePath, { quotedMessageId = null } = {}) {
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
      return run(() => client.sendMessage(chatWaId, media, options), {
        label: 'sendAudio',
        retries: 1,
        timeoutMs: 120_000,
      });
    },

    async sendImage(chatWaId, filePath, { caption = null, quotedMessageId = null } = {}) {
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
      return run(() => client.sendMessage(chatWaId, media, options), {
        label: 'sendImage',
        retries: 1,
      });
    },
  };
}
