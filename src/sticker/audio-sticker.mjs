import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { CorruptMediaError, MediaTooLargeError } from '../util/errors.mjs';
import { removeFile, statSafe } from '../util/media-io.mjs';
import { runFfmpeg } from './pipeline.mjs';
import {
  SOUND_STICKER_AUDIO_MIME,
  probeSoundStickerBridge,
} from './sound-sticker.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const packageRoot = path.resolve(here, '..', '..', 'node_modules', 'whatsapp-web.js');

export async function detectStickerAudioCapability() {
  const evidence = [];
  const files = [
    path.join(packageRoot, 'src', 'Client.js'),
    path.join(packageRoot, 'src', 'util', 'Util.js'),
    path.join(packageRoot, 'index.d.ts'),
  ];
  for (const file of files) {
    try {
      const content = await fs.readFile(file, 'utf8');
      if (/stickerAudio|sticker-audio|audioSticker/i.test(content)) {
        evidence.push(path.relative(packageRoot, file));
      }
    } catch {
      // The package layout may change; a missing file means no positive evidence.
    }
  }
  return {
    supported: evidence.length > 0,
    evidence,
    checkedAt: Date.now(),
  };
}

async function generateCover(outputPath, { name, author, config }) {
  const label = (name || 'Sticker').slice(0, 28);
  const sub = (author || 'Audio').slice(0, 28);
  const svg = `
    <svg width="${config.sticker.dimension}" height="${config.sticker.dimension}" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#1f1147"/>
          <stop offset="55%" stop-color="#5b21b6"/>
          <stop offset="100%" stop-color="#0ea5e9"/>
        </linearGradient>
      </defs>
      <rect width="100%" height="100%" rx="80" fill="url(#bg)"/>
      <text x="50%" y="44%" font-size="160" text-anchor="middle" dominant-baseline="middle">🎵</text>
      <text x="50%" y="70%" font-family="Arial, sans-serif" font-size="34" fill="#ffffff" text-anchor="middle">${escapeXml(label)}</text>
      <text x="50%" y="80%" font-family="Arial, sans-serif" font-size="24" fill="#e9d5ff" text-anchor="middle">${escapeXml(sub)}</text>
    </svg>`;
  await sharp(Buffer.from(svg))
    .resize(config.sticker.dimension, config.sticker.dimension)
    .webp({ quality: config.sticker.quality, effort: 4 })
    .toFile(outputPath);
  return outputPath;
}

function escapeXml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export async function readOggOpusDuration(filePath) {
  let buffer;
  try {
    buffer = await fs.readFile(filePath);
  } catch {
    return null;
  }

  const noGranule = 0xffffffffffffffffn;
  let lastGranule = 0n;
  let offset = 0;
  while (offset + 27 <= buffer.length) {
    const pageStart = buffer.indexOf('OggS', offset, 'ascii');
    if (pageStart === -1 || pageStart + 27 > buffer.length) break;
    const granule = buffer.readBigUInt64LE(pageStart + 6);
    if (granule !== noGranule && granule > lastGranule) lastGranule = granule;
    const segmentCount = buffer[pageStart + 26];
    const headerLength = 27 + segmentCount;
    if (pageStart + headerLength > buffer.length) break;
    let bodyLength = 0;
    for (let index = 0; index < segmentCount; index += 1) {
      bodyLength += buffer[pageStart + 27 + index];
    }
    const nextPage = pageStart + headerLength + bodyLength;
    if (nextPage <= pageStart) break;
    offset = nextPage;
  }

  if (lastGranule <= 0n) return null;
  return Math.max(1, Math.round((Number(lastGranule) / 48_000) * 10) / 10);
}

export async function extractAudio(inputPath, outputPath, { config, signal, logger, userMessage }) {
  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  const bitrates = [64, 48, 32];
  let lastError = null;
  for (const bitrate of bitrates) {
    try {
      const args = [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-i',
        inputPath,
        '-t',
        String(config.features.audioMaxDurationSec),
        '-vn',
        // Force the audio timeline to start at sample zero. Some sources (for
        // example the HE-AAC track WhatsApp writes into phone-recorded videos)
        // begin at a negative timestamp such as -0.000042 s. ffmpeg then writes
        // the first Ogg Opus data page with granule 47998 instead of 48000, and
        // WhatsApp's Kaleidoscope media classifier rejects that malformed page
        // with "dangerous score 90", which makes the sticker audio unplayable.
        // Aligning the first sample to PTS 0 produces a clean 48000 granule.
        '-af',
        'aresample=48000:first_pts=0',
        '-c:a',
        'libopus',
        '-b:a',
        `${bitrate}k`,
        '-ar',
        '48000',
        '-ac',
        '1',
        '-f',
        'ogg',
        outputPath,
      ];
      await runFfmpeg(args, { timeoutMs: config.sticker.ffmpegTimeoutMs, signal, logger });
      const stat = await statSafe(outputPath);
      if (!stat?.isFile() || stat.size === 0) throw new CorruptMediaError('Audio extraction produced no file');
      if (stat.size > config.features.audioMaxBytes) {
        lastError = new MediaTooLargeError('Extracted audio exceeds the 1MB limit');
        await removeFile(outputPath);
        continue;
      }
      const duration = await readOggOpusDuration(outputPath);
      return {
        outputPath,
        bytes: stat.size,
        mime: 'audio/ogg',
        duration: duration ?? undefined,
      };
    } catch (error) {
      lastError = error;
      await removeFile(outputPath);
      if (error.name === 'JobAbortedError') throw error;
      // Retrying the same source at a lower bitrate cannot add a missing audio
      // stream. Report the real reason instead of a generic conversion error.
      if (/does not contain any stream|matches no streams|no audio stream/i.test(String(error.message))) {
        throw new CorruptMediaError('The video has no audio track', {
          cause: error,
          userMessage:
            'الفيديو لا يحتوي على مسار صوتي، لذلك لا يمكن تحويله إلى ملصق صوتي. أرسل فيديو بصوت أو رسالة صوتية.',
        });
      }
    }
  }
  throw new CorruptMediaError('Unable to extract a valid Opus/OGG audio track', {
    cause: lastError ?? undefined,
    userMessage,
  });
}

export function createAudioStickerService({ config, logger, getClient }) {
  let capability = null;
  let bridge = null;
  let disabledReason = null;

  const enabled = () => config.features.audioStickers && !disabledReason;
  const canAttemptEmbedded = () =>
    config.features.audioExperimental && !disabledReason;

  async function init() {
    capability = await detectStickerAudioCapability();
    logger.info(
      { supported: capability.supported, evidence: capability.evidence },
      'audio sticker capability detection complete',
    );
    return capability;
  }

  async function ensureBridge() {
    if (!canAttemptEmbedded()) return { supported: false, reason: disabledReason };
    if (bridge) return bridge;
    const result = await probeSoundStickerBridge(getClient());
    logger.info(
      {
        supported: result.supported,
        evidence: result.evidence,
        reason: result.reason,
      },
      'embedded sound-sticker bridge probe complete',
    );
    if (!result.supported && result.reason === 'puppeteer page is not available') {
      // Do not disable the bridge permanently during startup or a reconnect.
      return result;
    }
    bridge = result;
    if (!bridge.supported) {
      disabledReason = bridge.reason ?? 'embedded sound-sticker bridge is unavailable';
    }
    return bridge;
  }

  function markEmbeddedFailure(reason) {
    // A single failed send is usually transient (network hiccup, reconnect,
    // WhatsApp Web reload). Never disable the bridge for the rest of the
    // session; the next #audio attempt probes again and tries once more.
    logger.warn(
      { reason: reason || 'embedded sound-sticker send failed' },
      'embedded sound sticker send failed; keeping the bridge enabled for the next attempt',
    );
  }

  function markEmbeddedSuccess() {
    logger.debug('embedded sound sticker sent successfully');
  }

  function resetBridge() {
    const hadState = bridge !== null || disabledReason !== null;
    bridge = null;
    disabledReason = null;
    if (hadState) {
      logger.info('embedded sound-sticker bridge state reset after reconnect');
    }
  }

  async function processAudioSticker({ sourcePath, jobDir, rights, explicit = false }) {
    if (!config.features.audioStickers && !explicit) {
      return {
        mode: 'disabled',
        reason: 'ENABLE_AUDIO_STICKERS is false',
      };
    }
    if (!capability) await init();

    const coverPath = path.join(jobDir, 'audio-cover.webp');
    const audioPath = path.join(jobDir, 'audio.ogg');
    await generateCover(coverPath, {
      name: rights?.name?.value,
      author: rights?.author?.value,
      config,
    });
    const audio = await extractAudio(sourcePath, audioPath, { config, logger });

    return {
      mode: 'ready',
      stickerPath: coverPath,
      audioPath: audio.outputPath,
      audioBytes: audio.bytes,
      audioMime: SOUND_STICKER_AUDIO_MIME,
      audioDuration: audio.duration,
    };
  }

  return {
    init,
    enabled,
    ensureBridge,
    canAttemptEmbedded,
    markEmbeddedFailure,
    markEmbeddedSuccess,
    resetBridge,
    processAudioSticker,
    getCapability: () => capability,
    getDisabledReason: () => disabledReason,
  };
}
