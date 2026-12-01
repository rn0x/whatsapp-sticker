import { CorruptMediaError, MediaTooLargeError } from '../util/errors.mjs';

export const IMAGE_MIMES = Object.freeze(
  new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif', 'image/bmp', 'image/tiff']),
);

export const VIDEO_MIMES = Object.freeze(
  new Set(['video/mp4', 'video/webm', 'video/quicktime', 'video/3gpp', 'video/x-matroska']),
);

export const AUDIO_MIMES = Object.freeze(
  new Set([
    'audio/ogg',
    'audio/opus',
    'audio/mpeg',
    'audio/mp4',
    'audio/aac',
    'audio/wav',
    'audio/x-wav',
    'audio/webm',
  ]),
);

export const STICKER_MIME = 'image/webp';

export function classifyMime(mime) {
  if (!mime) return 'unknown';
  if (mime === 'image/gif') return 'animated';
  if (IMAGE_MIMES.has(mime)) return 'image';
  if (VIDEO_MIMES.has(mime)) return 'video';
  if (AUDIO_MIMES.has(mime)) return 'audio';
  return 'unknown';
}

export function assertInputSize(bytes, config) {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    throw new CorruptMediaError('Empty media file');
  }
  if (bytes > config.sticker.maxInputBytes) {
    throw new MediaTooLargeError(
      `Media exceeds input limit: ${bytes} > ${config.sticker.maxInputBytes}`,
      {
        userMessage: `حجم الملف كبير جدًا. الحد الأقصى هو ${Math.floor(
          config.sticker.maxInputBytes / (1024 * 1024),
        )} ميغابايت.`,
      },
    );
  }
}

export function attemptProfile(config, attempt) {
  const quality = Math.max(20, Math.round(config.sticker.quality - (attempt - 1) * 15));
  const fps = attempt >= 3 ? Math.min(10, config.sticker.fps) : config.sticker.fps;
  const dimension = attempt >= 3 ? Math.min(384, config.sticker.dimension) : config.sticker.dimension;
  return { quality, fps, dimension, attempt };
}
