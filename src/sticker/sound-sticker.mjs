import { UnsupportedMediaError } from '../util/errors.mjs';
import { sleep } from '../util/clock.mjs';

export const SOUND_STICKER_AUDIO_MIME = 'audio/ogg; codecs=opus';

const SOUND_GATING_FUNCTIONS = Object.freeze([
  'isSoundStickerConsumptionEnabled',
  'isSoundStickerCreationEnabled',
  'isSoundStickerPlaybackEnabled',
]);

export async function probeSoundStickerBridge(client) {
  const page = client?.pupPage;
  if (!page) {
    return {
      supported: false,
      reason: 'puppeteer page is not available',
      evidence: [],
      checkedAt: Date.now(),
    };
  }

  try {
    const result = await page.evaluate(() => {
      const evidence = [];
      const check = (label, predicate) => {
        try {
          if (predicate()) evidence.push(label);
        } catch {
          // Build-specific modules may be absent; that is not fatal by itself.
        }
      };

      check(
        'WWebJS.mediaInfoToFile',
        () => typeof window.WWebJS?.mediaInfoToFile === 'function',
      );
      check('WWebJS.getFileHash', () => typeof window.WWebJS?.getFileHash === 'function');
      check(
        'WAWebUploadManager.encryptAndUpload',
        () => typeof window.require('WAWebUploadManager')?.encryptAndUpload === 'function',
      );
      check(
        'WAWebStartMediaUploadQpl.startMediaUploadQpl',
        () =>
          typeof window.require('WAWebStartMediaUploadQpl')?.startMediaUploadQpl ===
          'function',
      );
      check('WAWebSoundStickerGating', () =>
        Boolean(window.require('WAWebSoundStickerGating')),
      );
      check('WAWebMediaDataUtils.parseWebpNoOpaque', () =>
        Boolean(window.require('WAWebMediaDataUtils')?.parseWebpNoOpaque),
      );

      const required = [
        'WWebJS.mediaInfoToFile',
        'WWebJS.getFileHash',
        'WAWebUploadManager.encryptAndUpload',
        'WAWebStartMediaUploadQpl.startMediaUploadQpl',
      ];
      const supported = required.every((item) => evidence.includes(item));
      return {
        supported,
        evidence,
        reason: supported
          ? null
          : 'required internal media-upload modules are unavailable',
      };
    });

    return { ...result, checkedAt: Date.now() };
  } catch (error) {
    return {
      supported: false,
      reason: error.message,
      evidence: [],
      checkedAt: Date.now(),
    };
  }
}

export async function prepareSoundStickerPayload(
  client,
  {
    stickerBase64,
    audioBase64,
    audioMime = SOUND_STICKER_AUDIO_MIME,
    audioDuration = null,
  },
) {
  const page = client?.pupPage;
  if (!page) {
    throw new UnsupportedMediaError('WhatsApp page is unavailable for sound sticker upload');
  }

  // WhatsApp's stickerAudio.duration field is an integer number of seconds.
  // Passing a fractional duration (for example 9.4 from a 9.38s video) makes
  // the server accept the local message but silently drop it (ack stays 0).
  const parsedDuration = Number(audioDuration);
  const normalizedDuration =
    Number.isFinite(parsedDuration) && parsedDuration > 0
      ? Math.max(1, Math.round(parsedDuration))
      : 5;

  const attemptPreparation = () =>
    page.evaluate(
    async (payload) => {
      const wwebjs = window.WWebJS;
      if (
        typeof wwebjs?.mediaInfoToFile !== 'function' ||
        typeof wwebjs?.getFileHash !== 'function'
      ) {
        throw new Error('WWebJS media helpers are unavailable');
      }

      const gatingFlag = '__stickerBotSoundGatingPatched';
      if (!window[gatingFlag]) {
        for (const name of payload.gatingFunctions) {
          try {
            wwebjs.injectToFunction(
              { module: 'WAWebSoundStickerGating', function: name },
              () => true,
            );
          } catch {
            // Optional on builds that do not gate sound stickers.
          }
        }
        window[gatingFlag] = true;
      }

      // whatsapp-web.js 1.34.8 generates a 32-character ASCII media key, which
      // is not a valid 32-byte key. Sound stickers need the proper byte length.
      const hashFlag = '__stickerBotSoundMediaKeyPatched';
      if (!window[hashFlag]) {
        try {
          wwebjs.generateHash = async () => {
            const keyBytes = new Uint8Array(32);
            window.crypto.getRandomValues(keyBytes);
            return window.btoa(String.fromCharCode(...keyBytes));
          };
          window[hashFlag] = true;
        } catch {
          // Keep the library default if the helper cannot be replaced.
        }
      }

      let webpProps = {};
      try {
        const stickerFile = wwebjs.mediaInfoToFile({
          data: payload.stickerBase64,
          mimetype: 'image/webp',
          filename: 'sticker.webp',
        });
        const parsed = await window
          .require('WAWebMediaDataUtils')
          .parseWebpNoOpaque(stickerFile);
        if (parsed) {
          webpProps = {
            isAnimated: Boolean(parsed.animationDuration > 0),
            firstFrameLength: parsed.firstFrameLength,
          };
        }
      } catch {
        // Animation metadata improves compatibility but is not always exposed.
      }

      const audioFile = wwebjs.mediaInfoToFile({
        data: payload.audioBase64,
        mimetype: payload.audioMime,
        filename: 'sticker-audio.ogg',
      });
      const audioFilehash = await wwebjs.getFileHash(audioFile);
      const mediaKeyBytes = new Uint8Array(32);
      window.crypto.getRandomValues(mediaKeyBytes);
      const audioMediaKey = window.btoa(String.fromCharCode(...mediaKeyBytes));

      const uploadManager = window.require('WAWebUploadManager');
      if (typeof uploadManager?.encryptAndUpload !== 'function') {
        throw new Error('WAWebUploadManager.encryptAndUpload is unavailable');
      }

      const controller = new AbortController();
      const uploadedAudio = await uploadManager.encryptAndUpload({
        blob: audioFile,
        type: 'audio',
        signal: controller.signal,
        mediaKey: audioMediaKey,
        uploadQpl: window
          .require('WAWebStartMediaUploadQpl')
          .startMediaUploadQpl({ entryPoint: 'MediaUpload' }),
      });

      if (!uploadedAudio?.directPath) {
        throw new Error('WhatsApp did not return an audio directPath');
      }

      return {
        ...webpProps,
        stickerAudio: {
          directPath: uploadedAudio.directPath,
          deprecatedMms3Url:
            uploadedAudio.url ?? uploadedAudio.mmsUrl ?? uploadedAudio.deprecatedMms3Url,
          mediaKey: uploadedAudio.mediaKey || audioMediaKey,
          mediaKeyTimestamp:
            uploadedAudio.mediaKeyTimestamp || Math.floor(Date.now() / 1000),
          filehash: audioFilehash,
          encFilehash: uploadedAudio.encFilehash,
          size: audioFile.size,
          mimetype: payload.audioMime,
          duration: payload.audioDuration || 5,
        },
      };
    },
    {
      stickerBase64,
      audioBase64,
      audioMime,
      audioDuration: normalizedDuration,
      gatingFunctions: SOUND_GATING_FUNCTIONS,
    },
  );

  let result;
  for (let attempt = 1; ; attempt += 1) {
    try {
      result = await attemptPreparation();
      break;
    } catch (error) {
      // WhatsApp Web reloads its page after some media operations. During that
      // window `window.WWebJS` can be missing even though the startup probe
      // passed. One short retry recovers without failing the user's job.
      const helpersMissing = /WWebJS media helpers are unavailable|media helpers are unavailable/i.test(
        String(error?.message ?? ''),
      );
      if (!helpersMissing || attempt >= 2) throw error;
      await sleep(1_200);
    }
  }

  if (!result?.stickerAudio?.directPath) {
    throw new UnsupportedMediaError(
      'WhatsApp did not return a usable sound-sticker audio payload',
    );
  }
  return result;
}
