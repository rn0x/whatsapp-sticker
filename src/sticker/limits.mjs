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

function evenDimension(value, fallback) {
  const rounded = Math.round(Number(value) / 2) * 2;
  if (!Number.isFinite(rounded) || rounded <= 0) return fallback;
  return Math.max(64, Math.min(1024, rounded));
}

/**
 * A descending ladder of conversion profiles. The first profile is the user's
 * configured quality. Later profiles trade pixels and frame rate for a smaller
 * file so a sticker always fits WhatsApp's 1 MB limit instead of dying.
 *
 * Values are deliberately spread out: a sticker that is 30% too large at
 * quality 80 will not fit at quality 65 either, so dimensions and FPS must drop
 * as well.
 */
export function buildConversionProfiles(config) {
  const baseQuality = Math.max(10, Math.min(100, Number(config.sticker.quality) || 80));
  const baseFps = Math.max(5, Math.min(30, Number(config.sticker.fps) || 15));
  const baseDimension = evenDimension(config.sticker.dimension, 512);

  const candidates = [
    { quality: baseQuality, fps: baseFps, dimension: baseDimension },
    { quality: Math.min(baseQuality, 78), fps: Math.min(baseFps, 12), dimension: baseDimension },
    { quality: Math.min(baseQuality, 68), fps: Math.min(baseFps, 10), dimension: evenDimension(baseDimension * 0.875, baseDimension) },
    { quality: Math.min(baseQuality, 58), fps: Math.min(baseFps, 10), dimension: evenDimension(baseDimension * 0.75, baseDimension) },
    { quality: Math.min(baseQuality, 48), fps: Math.min(baseFps, 8), dimension: evenDimension(baseDimension * 0.625, baseDimension) },
    { quality: Math.min(baseQuality, 38), fps: Math.min(baseFps, 6), dimension: evenDimension(baseDimension * 0.5, baseDimension) },
    { quality: 30, fps: Math.min(baseFps, 5), dimension: evenDimension(Math.min(baseDimension, 256), 256) },
    { quality: 24, fps: Math.min(baseFps, 4), dimension: evenDimension(Math.min(baseDimension, 224), 224) },
  ];

  const ladder = [];
  for (const profile of candidates) {
    const previous = ladder[ladder.length - 1];
    if (
      previous &&
      previous.quality === profile.quality &&
      previous.fps === profile.fps &&
      previous.dimension === profile.dimension
    ) {
      continue;
    }
    ladder.push(profile);
  }
  return ladder;
}

export function attemptProfile(config, attempt, profiles = buildConversionProfiles(config)) {
  const index = Math.max(0, Math.min(profiles.length - 1, Number(attempt) - 1));
  return { ...profiles[index], attempt };
}
