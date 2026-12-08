import { spawn } from 'node:child_process';
import ffmpegPath from 'ffmpeg-static';
import sharp from 'sharp';
import { CorruptMediaError, JobAbortedError, TransientError } from '../util/errors.mjs';

export const NSFW_FRAME_SIZE = 224;
export const NSFW_FRAME_BYTES = NSFW_FRAME_SIZE * NSFW_FRAME_SIZE * 3;

const FFMPEG = ffmpegPath || 'ffmpeg';

// FFmpeg 7 rejects H.264/HEVC streams whose colour metadata is the reserved
// value 3 (common in WhatsApp-exported videos) with "Invalid color range".
// Rewriting the metadata in the bitstream is enough; no re-encode is needed.
const COLOR_RANGE_ERROR_RE = /Invalid color (?:range|space)/i;
const METADATA_FILTERS = [
  'h264_metadata=colour_primaries=1:transfer_characteristics=1:matrix_coefficients=1',
  'hevc_metadata=colour_primaries=1:transfer_characteristics=1:matrix_coefficients=1',
];

function withInputBitstreamFilter(args, filter) {
  const index = args.indexOf('-i');
  if (index === -1) return args;
  return [...args.slice(0, index), '-bsf:v', filter, ...args.slice(index)];
}

function framesFromStdout(stdout, frameLimit) {
  const expected = frameLimit * NSFW_FRAME_BYTES;
  const frames = [];
  const usable = Math.min(stdout.length, expected + NSFW_FRAME_BYTES);
  for (let offset = 0; offset + NSFW_FRAME_BYTES <= usable; offset += NSFW_FRAME_BYTES) {
    frames.push(stdout.subarray(offset, offset + NSFW_FRAME_BYTES));
  }
  return frames;
}

function runFfmpeg(args, { timeoutMs = 30_000, signal, maxStdoutBytes = 16 * 1024 * 1024 } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new JobAbortedError());
      return;
    }

    const child = spawn(FFMPEG, args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const stdout = [];
    const stderr = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let settled = false;
    let timer = null;

    const cleanup = () => {
      if (timer) clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      cleanup();
      fn(value);
    };
    const onAbort = () => {
      child.kill('SIGKILL');
      finish(reject, new JobAbortedError());
    };

    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish(
        reject,
        new TransientError(`NSFW frame extraction timed out after ${timeoutMs}ms`, {
          expose: true,
          userMessage: 'تعذّر فحص المحتوى الآن. أعد إرسال الملف ثم جرّب مرة أخرى.',
        }),
      );
    }, timeoutMs);

    child.stdout.on('data', (chunk) => {
      stdoutBytes += chunk.length;
      if (stdoutBytes > maxStdoutBytes) {
        child.kill('SIGKILL');
        finish(reject, new CorruptMediaError('NSFW frame extraction produced too much data'));
        return;
      }
      stdout.push(chunk);
    });
    child.stderr.on('data', (chunk) => {
      if (stderrBytes >= 16_384) return;
      const remaining = 16_384 - stderrBytes;
      const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
      stderr.push(slice);
      stderrBytes += slice.length;
    });
    child.on('error', (error) => {
      finish(reject, new TransientError(`Unable to start ffmpeg: ${error.message}`));
    });
    child.on('close', (code) => {
      finish(resolve, {
        code,
        stdout: Buffer.concat(stdout),
        stderr: Buffer.concat(stderr).toString('utf8'),
      });
    });
  });
}

export async function probeDurationMs(sourcePath, { timeoutMs = 30_000, signal } = {}) {
  const { stderr } = await runFfmpeg(
    ['-hide_banner', '-nostdin', '-i', sourcePath],
    { timeoutMs, signal, maxStdoutBytes: 1024 * 1024 },
  );
  const match = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(stderr);
  if (!match) return null;
  const ms =
    (Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3])) * 1000;
  return Number.isFinite(ms) && ms > 0 ? ms : null;
}

async function imageMetadata(sourcePath) {
  return sharp(sourcePath, { failOn: 'error' }).metadata();
}

async function imageFrame(sourcePath, page = undefined) {
  const options = { failOn: 'error' };
  if (page !== undefined) {
    options.page = page;
    options.pages = 1;
  }
  const buffer = await sharp(sourcePath, options)
    .rotate()
    .resize(NSFW_FRAME_SIZE, NSFW_FRAME_SIZE, { fit: 'fill', kernel: 'cubic' })
    .removeAlpha()
    .toColourspace('srgb')
    .raw()
    .toBuffer();
  if (buffer.length !== NSFW_FRAME_BYTES) {
    throw new CorruptMediaError(
      `Unexpected image frame size for NSFW inspection (${buffer.length} bytes)`,
    );
  }
  return buffer;
}

/**
 * Read still images and animated GIF/WebP files with sharp directly. ffmpeg's
 * WebP decoder rejects some valid animated/lossless WebP files with
 * "image data not found", which used to kill the job before conversion.
 */
async function extractImageFrames(sourcePath, { pages = 1, maxFrames = 8 } = {}) {
  const totalPages = Math.max(1, Number(pages) || 1);
  const limit = Math.max(1, Math.min(32, Number(maxFrames) || 8));
  const count = Math.min(totalPages, limit);

  const frames = [];
  for (let index = 0; index < count; index += 1) {
    const page =
      count === 1 || totalPages === 1
        ? 0
        : Math.round((index * (totalPages - 1)) / (count - 1));
    try {
      frames.push(await imageFrame(sourcePath, page));
    } catch (error) {
      if (frames.length === 0) {
        throw new CorruptMediaError(
          `Unable to decode an image frame for NSFW inspection: ${error.message}`,
          { cause: error },
        );
      }
      // A partially corrupt animation can still be inspected with the frames
      // that decoded successfully.
      break;
    }
  }
  return frames;
}

/**
 * Extract up to maxFrames evenly spaced RGB frames. The model was trained with
 * ViTImageProcessor (224x224 stretch, RGB), so ffmpeg uses a matching scale.
 * `(maxFrames - 1) / duration` samples the first frame and the end of the clip
 * without overshooting it.
 */
export async function extractVideoFrames(
  sourcePath,
  { maxFrames = 8, timeoutMs = 30_000, signal } = {},
) {
  const frameLimit = Math.max(1, Math.min(32, Number(maxFrames) || 8));
  const durationMs = await probeDurationMs(sourcePath, { timeoutMs, signal });
  const durationSec = durationMs ? durationMs / 1000 : null;
  let fps = 1;
  if (durationSec && durationSec > 0.05 && frameLimit > 1) {
    fps = Math.min(30, Math.max(0.0001, (frameLimit - 1) / durationSec));
  }

  const baseArgs = [
    '-hide_banner',
    '-nostdin',
    '-loglevel',
    'error',
    '-i',
    sourcePath,
    '-an',
    '-sn',
    '-dn',
    '-vf',
    `fps=${fps.toFixed(6)},scale=${NSFW_FRAME_SIZE}:${NSFW_FRAME_SIZE}:flags=bilinear`,
    '-frames:v',
    String(frameLimit),
    '-f',
    'rawvideo',
    '-pix_fmt',
    'rgb24',
    'pipe:1',
  ];
  const runOptions = {
    timeoutMs,
    signal,
    maxStdoutBytes: frameLimit * NSFW_FRAME_BYTES + NSFW_FRAME_BYTES,
  };

  let last = await runFfmpeg(baseArgs, runOptions);
  let frames = framesFromStdout(last.stdout, frameLimit);

  if (frames.length === 0 && COLOR_RANGE_ERROR_RE.test(last.stderr)) {
    for (const filter of METADATA_FILTERS) {
      last = await runFfmpeg(withInputBitstreamFilter(baseArgs, filter), runOptions);
      frames = framesFromStdout(last.stdout, frameLimit);
      if (frames.length > 0) break;
    }
  }

  if (frames.length === 0) {
    throw new CorruptMediaError(
      `No video frames could be extracted for NSFW inspection${
        last.stderr ? `: ${last.stderr.trim().slice(0, 300)}` : ''
      }`,
    );
  }
  return frames;
}

/**
 * Extract frames for any visual source. Static images produce one frame;
 * videos and animated GIF/WebP files are sampled across their duration.
 */
export async function extractNsfwFrames(
  sourcePath,
  { mime, maxFrames = 8, timeoutMs = 30_000, signal } = {},
) {
  const normalized = String(mime ?? '').toLowerCase();
  if (normalized.startsWith('video/')) {
    return extractVideoFrames(sourcePath, { maxFrames, timeoutMs, signal });
  }

  let metadata;
  try {
    metadata = await imageMetadata(sourcePath);
  } catch (error) {
    throw new CorruptMediaError(`Unable to inspect image for NSFW content: ${error.message}`, {
      cause: error,
    });
  }
  return extractImageFrames(sourcePath, {
    pages: Number(metadata.pages ?? 1),
    maxFrames,
  });
}
