import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import ffmpegPath from 'ffmpeg-static';
import { fileTypeFromBuffer, fileTypeFromFile } from 'file-type';
import {
  CorruptMediaError,
  MediaTooLargeError,
  UnsupportedMediaError,
  JobAbortedError,
} from '../util/errors.mjs';
import { readFileLimited, removeFile, statSafe } from '../util/media-io.mjs';
import { classifyMime, assertInputSize, attemptProfile, STICKER_MIME } from './limits.mjs';

export const FFMPEG = ffmpegPath || 'ffmpeg';

// Do not let libvips keep file handles open: Windows will refuse to unlink cached
// inputs/outputs during media-cache cleanup while a handle is still held.
sharp.cache({ files: 0, items: 128, memory: 64 });

export async function detectMediaType(filePath) {
  let detected = null;
  try {
    detected = await fileTypeFromFile(filePath);
  } catch {
    detected = null;
  }
  if (!detected) {
    try {
      const head = (await fs.readFile(filePath)).subarray(0, 8192);
      detected = await fileTypeFromBuffer(head);
    } catch {
      detected = null;
    }
  }
  if (!detected) {
    throw new UnsupportedMediaError('Unable to detect the media type');
  }
  return detected;
}

export function runFfmpeg(args, { timeoutMs, signal, logger }) {
  return new Promise((resolve, reject) => {
    const child = spawn(FFMPEG, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    let settled = false;
    let timedOut = false;

    const finish = (error, code) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (error) reject(error);
      else resolve({ code, stderr });
    };

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    timer.unref?.();

    const onAbort = () => {
      child.kill('SIGKILL');
      finish(new JobAbortedError());
    };

    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };

    child.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk.toString()).slice(-16_384);
    });
    child.on('error', (error) => finish(error));
    child.on('close', (code) => {
      if (timedOut) {
        finish(new Error(`ffmpeg timed out after ${timeoutMs}ms`));
        return;
      }
      if (code !== 0) {
        logger?.warn({ code, stderr: stderr.slice(-2000) }, 'ffmpeg failed');
        finish(new Error(`ffmpeg exited with code ${code}: ${stderr.slice(-800)}`));
        return;
      }
      finish(null, code);
    });

    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

async function readSharpMetadata(filePath) {
  try {
    return await sharp(filePath, { failOn: 'error' }).metadata();
  } catch (error) {
    throw new CorruptMediaError('Unable to read media metadata', { cause: error });
  }
}

function framesWithinDuration(metadata, config) {
  const maxFrames = Math.max(1, config.sticker.maxFrames);
  const totalPages = Math.max(1, metadata.pages ?? 1);
  const delays = Array.isArray(metadata.delay) ? metadata.delay : [];
  const maxMs = config.sticker.maxDurationSec * 1000;
  let frames = Math.min(totalPages, maxFrames);
  if (delays.length > 0) {
    let elapsed = 0;
    let count = 0;
    for (const delay of delays) {
      elapsed += Number(delay) || 0;
      if (elapsed > maxMs) break;
      count += 1;
    }
    frames = Math.min(frames, Math.max(1, count));
  } else {
    frames = Math.min(frames, Math.max(1, Math.floor((maxMs / 1000) * config.sticker.fps)));
  }
  return frames;
}

async function convertWithSharp(inputPath, outputPath, { config, animated, metadata, profile }) {
  const { dimension, quality } = profile;
  const frames = animated ? framesWithinDuration(metadata, config) : 1;
  let pipeline = sharp(inputPath, {
    failOn: 'error',
    animated: animated || undefined,
    pages: animated ? frames : 1,
  });
  if (!animated) pipeline = pipeline.rotate();
  pipeline = pipeline.resize(dimension, dimension, {
    fit: 'contain',
    background: { r: 0, g: 0, b: 0, alpha: 0 },
    kernel: 'lanczos3',
  });
  await pipeline
    .webp({
      quality,
      effort: animated ? 3 : 4,
      smartSubsample: true,
      loop: animated ? 0 : undefined,
    })
    .toFile(outputPath);
  return { frames };
}

async function convertWithFfmpeg(
  inputPath,
  outputPath,
  { config, profile, animated, crop = false, maxDurationSec = null },
) {
  const { dimension, quality, fps } = profile;
  const duration =
    Number.isFinite(maxDurationSec) && maxDurationSec > 0
      ? maxDurationSec
      : config.sticker.maxDurationSec;
  const maxFrames = config.sticker.maxFrames;
  // Videos are center-cropped to a square so tall/wide videos fill the sticker
  // instead of getting transparent (often rendered as black) letterbox bars.
  const scale = crop
    ? `scale=${dimension}:${dimension}:force_original_aspect_ratio=increase:flags=lanczos`
    : `scale=${dimension}:${dimension}:force_original_aspect_ratio=decrease:flags=lanczos`;
  const fit = crop
    ? `crop=${dimension}:${dimension}`
    : `pad=${dimension}:${dimension}:(ow-iw)/2:(oh-ih)/2:color=0x00000000`;
  const filter = [
    scale,
    fit,
    'setsar=1',
    animated ? `fps=${fps}` : null,
  ]
    .filter(Boolean)
    .join(',');

  const args = [
    '-y',
    '-hide_banner',
    '-loglevel',
    'error',
    '-i',
    inputPath,
    '-t',
    String(duration),
    '-vf',
    filter,
    ...(animated ? ['-frames:v', String(maxFrames)] : ['-frames:v', '1']),
    '-c:v',
    'libwebp',
    '-lossless',
    '0',
    '-q:v',
    String(quality),
    '-compression_level',
    '6',
    '-loop',
    '0',
    '-an',
    '-vsync',
    '0',
    '-f',
    'webp',
    outputPath,
  ];
  await runFfmpeg(args, { timeoutMs: config.sticker.ffmpegTimeoutMs });
}

export async function convertToSticker(inputPath, outputPath, options) {
  const { config, signal, logger, declaredMime } = options;
  const staticOutput = Boolean(options.static);
  const maxDurationSec =
    Number.isFinite(options.maxDurationSec) && options.maxDurationSec > 0
      ? options.maxDurationSec
      : config.sticker.maxDurationSec;
  const stat = await statSafe(inputPath);
  if (!stat?.isFile()) throw new CorruptMediaError('Input file is missing');
  assertInputSize(stat.size, config);

  const detected = await detectMediaType(inputPath);
  const mime = detected.mime;
  const family = classifyMime(mime);
  if (family === 'audio') {
    throw new UnsupportedMediaError('Audio stickers are handled by the audio pipeline');
  }
  if (family === 'unknown') {
    throw new UnsupportedMediaError(`Unsupported media type: ${declaredMime ?? mime}`);
  }

  const metadata =
    family === 'video' ? { pages: 1, delay: [], format: mime } : await readSharpMetadata(inputPath);
  const animated = staticOutput
    ? false
    : family === 'video' || mime === 'image/gif' || (metadata.pages ?? 1) > 1;
  await fs.mkdir(path.dirname(outputPath), { recursive: true });

  let lastError = null;
  for (let attempt = 1; attempt <= config.sticker.conversionAttempts; attempt += 1) {
    const profile = attemptProfile(config, attempt);
    try {
      if (signal?.aborted) throw new JobAbortedError();
      const cropVideo = family === 'video';
      if (animated) {
        if (family === 'video') {
          await convertWithFfmpeg(inputPath, outputPath, {
            config,
            profile,
            animated: true,
            crop: cropVideo,
            maxDurationSec,
          });
        } else {
          try {
            await convertWithSharp(inputPath, outputPath, {
              config,
              animated: true,
              metadata,
              profile,
            });
          } catch (error) {
            logger?.debug({ err: error.message }, 'sharp animated conversion failed, falling back to ffmpeg');
            await convertWithFfmpeg(inputPath, outputPath, {
              config,
              profile,
              animated: true,
              crop: cropVideo,
              maxDurationSec,
            });
          }
        }
      } else if (family === 'video') {
        // A single frame is still useful for explicit static-video requests.
        await convertWithFfmpeg(inputPath, outputPath, {
          config,
          profile,
          animated: false,
          crop: cropVideo,
          maxDurationSec,
        });
      } else {
        await convertWithSharp(inputPath, outputPath, {
          config,
          animated: false,
          metadata,
          profile,
        });
      }

      const outStat = await statSafe(outputPath);
      if (!outStat?.isFile() || outStat.size === 0) {
        throw new CorruptMediaError('Conversion produced an empty file');
      }
      if (outStat.size > config.sticker.maxBytes) {
        lastError = new MediaTooLargeError(
          `Sticker output ${outStat.size} exceeds ${config.sticker.maxBytes}`,
        );
        await removeFile(outputPath);
        logger?.debug(
          { attempt, bytes: outStat.size, quality: profile.quality, dimension: profile.dimension },
          'sticker too large, retrying with lower quality',
        );
        continue;
      }
      return {
        outputPath,
        bytes: outStat.size,
        mime: STICKER_MIME,
        animated,
        attempts: attempt,
        sourceMime: mime,
      };
    } catch (error) {
      lastError = error;
      await removeFile(outputPath);
      if (error instanceof JobAbortedError) throw error;
      if (error.code === 'MEDIA_TOO_LARGE') throw error;
      if (attempt >= config.sticker.conversionAttempts) break;
      logger?.debug({ attempt, err: error.message }, 'sticker conversion attempt failed');
    }
  }

  if (lastError instanceof MediaTooLargeError) throw lastError;
  throw new CorruptMediaError('Failed to convert media into a valid sticker', {
    cause: lastError ?? undefined,
  });
}

export async function readMediaHead(filePath, maxBytes = 8192) {
  return readFileLimited(filePath, maxBytes);
}
