import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const bool = (defaultValue) =>
  z.preprocess(
    (value) => {
      if (value === undefined || value === '') return undefined;
      if (typeof value === 'boolean') return value;
      const normalized = String(value).trim().toLowerCase();
      if (['1', 'true', 'yes', 'on'].includes(normalized)) return true;
      if (['0', 'false', 'no', 'off'].includes(normalized)) return false;
      return value;
    },
    z.boolean().default(defaultValue),
  );

const int = (defaultValue, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) =>
  z.coerce.number().int().min(min).max(max).default(defaultValue);

const ratio = (defaultValue) =>
  z.preprocess(
    (value) => (value === undefined || value === '' ? undefined : value),
    z.coerce.number().min(0).max(1).default(defaultValue),
  );

const optionalText = z
  .string()
  .optional()
  .transform((value) => {
    const trimmed = value?.trim();
    return trimmed ? trimmed : undefined;
  });

const csv = z
  .string()
  .optional()
  .transform((value) =>
    (value ?? '')
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean),
  );

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .default('info'),
  LOG_PRETTY: bool(false),
  LOG_ERROR_FILE: optionalText,

  DATA_DIR: z.string().default('./data'),
  DB_PATH: optionalText,
  MEDIA_DIR: optionalText,
  TMP_DIR: optionalText,
  AUTH_DATA_PATH: z.string().default('./.wwebjs_auth'),
  CLIENT_ID: z
    .string()
    .regex(/^[-_\w]+$/i, 'CLIENT_ID may only contain letters, digits, underscores and hyphens')
    .default('sticker-bot'),

  PAIRING_NUMBER: optionalText,
  READY_TIMEOUT_MS: int(180_000, { min: 10_000 }),
  RECONNECT_MAX_ATTEMPTS: int(8, { min: 1, max: 100 }),
  RECONNECT_BASE_MS: int(2_000, { min: 100 }),
  RECONNECT_MAX_MS: int(120_000, { min: 1_000 }),
  SHUTDOWN_DEADLINE_MS: int(20_000, { min: 1_000 }),

  PUPPETEER_EXECUTABLE_PATH: optionalText,
  CHROME_NO_SANDBOX: bool(false),
  PUPPETEER_PROTOCOL_TIMEOUT_MS: int(180_000, { min: 10_000 }),
  PUPPETEER_EXTRA_ARGS: csv,

  ENABLE_HTTP: bool(true),
  HTTP_HOST: z.string().default('0.0.0.0'),
  HTTP_PORT: int(3000, { min: 1, max: 65_535 }),

  WORKER_CONCURRENCY: int(0, { min: 0, max: 256 }),
  MAX_INFLIGHT_PER_USER: int(2, { min: 1, max: 64 }),
  LEASE_TTL_MS: int(90_000, { min: 5_000 }),
  HEARTBEAT_INTERVAL_MS: int(15_000, { min: 1_000 }),
  SWEEP_INTERVAL_MS: int(30_000, { min: 1_000 }),
  JOB_TIMEOUT_MS: int(180_000, { min: 1_000 }),
  MAX_ATTEMPTS: int(3, { min: 1, max: 25 }),
  RETRY_BASE_MS: int(1_000, { min: 100 }),
  RETRY_MAX_MS: int(60_000, { min: 1_000 }),
  MAX_DEFERRALS: int(50, { min: 1, max: 10_000 }),

  DEFAULT_DAILY_QUOTA: int(30, { min: 1 }),
  QUOTA_WINDOW_HOURS: int(24, { min: 1, max: 168 }),

  RL_USER_PER_MIN: int(20, { min: 1 }),
  RL_USER_BURST: int(10, { min: 1 }),
  RL_GROUP_PER_MIN: int(60, { min: 1 }),
  RL_GROUP_BURST: int(30, { min: 1 }),
  RL_GLOBAL_PER_MIN: int(300, { min: 1 }),
  RL_GLOBAL_BURST: int(120, { min: 1 }),
  RL_COOLDOWN_SECONDS: int(3, { min: 0, max: 600 }),

  // Protect the bot from a user who drops 20-100 media files at once in AUTO
  // mode. Once the burst cap is crossed, automatic conversions pause for the
  // user for a cool-down period instead of filling the queue and the CPU.
  AUTO_BURST_MAX_MESSAGES: int(6, { min: 1, max: 500 }),
  AUTO_BURST_WINDOW_SEC: int(60, { min: 5, max: 3_600 }),
  AUTO_BURST_COOLDOWN_SEC: int(300, { min: 10, max: 86_400 }),

  // Human-like pacing reduces the "bot" fingerprint of instant, identical
  // replies. All delays are randomized between the min and max values.
  HUMANIZE_SENDS: bool(true),
  HUMAN_DELAY_MIN_MS: int(700, { min: 0, max: 60_000 }),
  HUMAN_DELAY_MAX_MS: int(2400, { min: 0, max: 120_000 }),
  HUMAN_TYPING_MAX_MS: int(2500, { min: 0, max: 60_000 }),
  HUMAN_SEND_GAP_MIN_MS: int(650, { min: 0, max: 60_000 }),
  HUMAN_SEND_GAP_MAX_MS: int(1800, { min: 0, max: 120_000 }),
  HUMAN_GLOBAL_GAP_MIN_MS: int(180, { min: 0, max: 60_000 }),
  HUMAN_GLOBAL_GAP_MAX_MS: int(650, { min: 0, max: 120_000 }),

  // Maximum number of repeated notices per user/window. A user who keeps
  // sending after hitting a limit must not receive a notice for every message.
  NOTICE_QUOTA_MAX: int(3, { min: 1, max: 50 }),
  NOTICE_ERROR_MAX: int(3, { min: 1, max: 50 }),
  NOTICE_RATE_MAX: int(2, { min: 1, max: 50 }),
  NOTICE_RATE_WINDOW_MIN: int(10, { min: 1, max: 1_440 }),
  NOTICE_ERROR_WINDOW_MIN: int(60, { min: 1, max: 10_080 }),
  NOTICE_ADMIN_DEAD_MAX: int(20, { min: 1, max: 500 }),

  // A durable claim is written immediately before a sticker is handed to
  // WhatsApp. The exact key stops the same content; the short burst key stops
  // album items/redeliveries even when their message ids differ.
  SEND_DEDUPE_TTL_MINUTES: int(10, { min: 1, max: 1_440 }),
  AUDIO_SEND_BURST_SECONDS: int(15, { min: 1, max: 300 }),
  STICKER_SEND_BURST_SECONDS: int(5, { min: 1, max: 300 }),
  COMMAND_BURST_SECONDS: int(10, { min: 1, max: 300 }),

  MAX_INPUT_MB: int(100, { min: 1, max: 256 }),
  STICKER_MAX_BYTES: int(1_048_576, { min: 65_536, max: 8_388_608 }),
  STICKER_DIMENSION: int(512, { min: 64, max: 1024 }),
  STICKER_MAX_DURATION_SEC: int(6, { min: 1, max: 15 }),
  STICKER_MAX_FRAMES: int(500, { min: 1, max: 2000 }),
  STICKER_FPS: int(15, { min: 5, max: 30 }),
  STICKER_QUALITY: int(80, { min: 10, max: 100 }),
  FFMPEG_TIMEOUT_MS: int(45_000, { min: 1_000 }),
  STICKER_CONVERSION_ATTEMPTS: int(3, { min: 1, max: 6 }),

  DEFAULT_STICKER_NAME: z.string().default('Sticker Bot'),
  DEFAULT_STICKER_AUTHOR: z.string().default('Sticker Bot'),
  DEFAULT_STICKER_CATEGORIES: z.string().default('🙂,⭐'),
  MAX_RIGHTS_LENGTH: int(64, { min: 1, max: 128 }),

  // When false, media is never converted automatically in private chats or
  // groups. Only explicit #sticker/#audio commands work.
  ENABLE_AUTO_MEDIA: bool(false),
  DEFAULT_PRIVATE_MODE: z
    .enum(['AUTO', 'COMMAND_ONLY', 'MENTION_ONLY', 'OFF'])
    .default('COMMAND_ONLY'),
  DEFAULT_GROUP_MODE: z
    .enum(['AUTO', 'COMMAND_ONLY', 'MENTION_ONLY', 'OFF'])
    .default('COMMAND_ONLY'),
  WELCOME_IN_GROUPS: bool(true),
  WELCOME_COOLDOWN_HOURS: int(24, { min: 1, max: 720 }),

  ENABLE_AUDIO_STICKERS: bool(false),
  AUDIO_STICKER_EXPERIMENTAL: bool(true),
  AUDIO_MAX_DURATION_SEC: int(10, { min: 1, max: 60 }),
  AUDIO_MAX_BYTES: int(1_048_576, { min: 32_768, max: 16_777_216 }),

  ADMIN_NUMBERS: csv,

  NSFW_FILTER_ENABLED: bool(true),
  NSFW_MODEL_PATH: optionalText,
  NSFW_LABELS_PATH: optionalText,
  NSFW_THRESHOLD: ratio(0.8),
  NSFW_VIDEO_MAX_FRAMES: int(8, { min: 1, max: 32 }),
  NSFW_THREADS: int(2, { min: 1, max: 16 }),
  NSFW_REVIEW_TTL_HOURS: int(24, { min: 1, max: 720 }),
  NSFW_FFMPEG_TIMEOUT_MS: int(30_000, { min: 1_000 }),

  CACHE_TTL_DAYS: int(7, { min: 1, max: 365 }),
  CACHE_SWEEP_INTERVAL_MS: int(3_600_000, { min: 60_000 }),
  CACHE_MAX_BYTES: int(2_147_483_648, { min: 67_108_864 }),

  REDACT_PHONES: bool(true),
});

function normalizePhone(value) {
  return String(value).replace(/[^\d]/g, '');
}

function buildConfig(raw, overrides = {}) {
  const dataDir = path.resolve(overrides.dataDir ?? raw.DATA_DIR);
  const dbPath = path.resolve(overrides.dbPath ?? raw.DB_PATH ?? path.join(dataDir, 'bot.sqlite'));
  const mediaDir = path.resolve(overrides.mediaDir ?? raw.MEDIA_DIR ?? path.join(dataDir, 'media'));
  const tmpDir = path.resolve(overrides.tmpDir ?? raw.TMP_DIR ?? path.join(dataDir, 'tmp'));
  const errorLogPath = path.resolve(
    overrides.errorLogPath ??
      raw.LOG_ERROR_FILE ??
      path.join(projectRoot, 'logs', 'errors.log'),
  );

  const concurrency =
    raw.WORKER_CONCURRENCY > 0
      ? raw.WORKER_CONCURRENCY
      : Math.max(2, Math.min(32, os.cpus().length - 1));

  const nsfwModelPath = path.resolve(
    overrides.nsfwModelPath ??
      raw.NSFW_MODEL_PATH ??
      path.join(projectRoot, 'models', 'nsfw', 'nsfw_image_detection_26_quantized_model.onnx'),
  );
  const nsfwLabelsPath = path.resolve(
    overrides.nsfwLabelsPath ??
      raw.NSFW_LABELS_PATH ??
      path.join(projectRoot, 'models', 'nsfw', 'labels.json'),
  );

  return Object.freeze({
    env: raw.NODE_ENV,
    adminNumbers: raw.ADMIN_NUMBERS.map(normalizePhone).filter(Boolean),
    log: Object.freeze({ level: raw.LOG_LEVEL, pretty: raw.LOG_PRETTY }),
    paths: Object.freeze({
      projectRoot,
      dataDir,
      dbPath,
      mediaDir,
      tmpDir,
      errorLogPath,
      authDataPath: path.resolve(raw.AUTH_DATA_PATH),
      clientId: raw.CLIENT_ID,
    }),
    whatsapp: Object.freeze({
      pairingNumber: raw.PAIRING_NUMBER ? normalizePhone(raw.PAIRING_NUMBER) : undefined,
      readyTimeoutMs: raw.READY_TIMEOUT_MS,
      reconnectMaxAttempts: raw.RECONNECT_MAX_ATTEMPTS,
      reconnectBaseMs: raw.RECONNECT_BASE_MS,
      reconnectMaxMs: raw.RECONNECT_MAX_MS,
      shutdownDeadlineMs: raw.SHUTDOWN_DEADLINE_MS,
      puppeteer: Object.freeze({
        executablePath: raw.PUPPETEER_EXECUTABLE_PATH,
        noSandbox: raw.CHROME_NO_SANDBOX,
        protocolTimeout: raw.PUPPETEER_PROTOCOL_TIMEOUT_MS,
        extraArgs: raw.PUPPETEER_EXTRA_ARGS,
      }),
    }),
    http: Object.freeze({ enabled: raw.ENABLE_HTTP, host: raw.HTTP_HOST, port: raw.HTTP_PORT }),
    queue: Object.freeze({
      concurrency,
      maxInflightPerUser: raw.MAX_INFLIGHT_PER_USER,
      leaseTtlMs: raw.LEASE_TTL_MS,
      heartbeatIntervalMs: Math.min(raw.HEARTBEAT_INTERVAL_MS, Math.floor(raw.LEASE_TTL_MS / 2)),
      sweepIntervalMs: raw.SWEEP_INTERVAL_MS,
      jobTimeoutMs: raw.JOB_TIMEOUT_MS,
      maxAttempts: raw.MAX_ATTEMPTS,
      retryBaseMs: raw.RETRY_BASE_MS,
      retryMaxMs: raw.RETRY_MAX_MS,
      maxDeferrals: raw.MAX_DEFERRALS,
    }),
    quota: Object.freeze({
      defaultLimit: raw.DEFAULT_DAILY_QUOTA,
      windowMs: raw.QUOTA_WINDOW_HOURS * 60 * 60 * 1000,
    }),
    rateLimit: Object.freeze({
      cooldownSeconds: raw.RL_COOLDOWN_SECONDS,
      scopes: Object.freeze({
        user: Object.freeze({ perMinute: raw.RL_USER_PER_MIN, burst: raw.RL_USER_BURST }),
        group: Object.freeze({ perMinute: raw.RL_GROUP_PER_MIN, burst: raw.RL_GROUP_BURST }),
        global: Object.freeze({ perMinute: raw.RL_GLOBAL_PER_MIN, burst: raw.RL_GLOBAL_BURST }),
      }),
    }),
    spam: Object.freeze({
      burstMax: raw.AUTO_BURST_MAX_MESSAGES,
      burstWindowMs: raw.AUTO_BURST_WINDOW_SEC * 1_000,
      burstCooldownMs: raw.AUTO_BURST_COOLDOWN_SEC * 1_000,
    }),
    humanize: Object.freeze({
      enabled: raw.HUMANIZE_SENDS,
      delayMinMs: Math.min(raw.HUMAN_DELAY_MIN_MS, raw.HUMAN_DELAY_MAX_MS),
      delayMaxMs: Math.max(raw.HUMAN_DELAY_MIN_MS, raw.HUMAN_DELAY_MAX_MS),
      typingMaxMs: raw.HUMAN_TYPING_MAX_MS,
      gapMinMs: Math.min(raw.HUMAN_SEND_GAP_MIN_MS, raw.HUMAN_SEND_GAP_MAX_MS),
      gapMaxMs: Math.max(raw.HUMAN_SEND_GAP_MIN_MS, raw.HUMAN_SEND_GAP_MAX_MS),
      globalGapMinMs: Math.min(raw.HUMAN_GLOBAL_GAP_MIN_MS, raw.HUMAN_GLOBAL_GAP_MAX_MS),
      globalGapMaxMs: Math.max(raw.HUMAN_GLOBAL_GAP_MIN_MS, raw.HUMAN_GLOBAL_GAP_MAX_MS),
    }),
    notices: Object.freeze({
      quotaMax: raw.NOTICE_QUOTA_MAX,
      errorMax: raw.NOTICE_ERROR_MAX,
      rateMax: raw.NOTICE_RATE_MAX,
      rateWindowMs: raw.NOTICE_RATE_WINDOW_MIN * 60_000,
      errorWindowMs: raw.NOTICE_ERROR_WINDOW_MIN * 60_000,
      adminDeadMax: raw.NOTICE_ADMIN_DEAD_MAX,
    }),
    sticker: Object.freeze({
      maxInputBytes: raw.MAX_INPUT_MB * 1024 * 1024,
      maxBytes: raw.STICKER_MAX_BYTES,
      dimension: raw.STICKER_DIMENSION,
      maxDurationSec: raw.STICKER_MAX_DURATION_SEC,
      maxFrames: raw.STICKER_MAX_FRAMES,
      fps: raw.STICKER_FPS,
      quality: raw.STICKER_QUALITY,
      ffmpegTimeoutMs: raw.FFMPEG_TIMEOUT_MS,
      conversionAttempts: raw.STICKER_CONVERSION_ATTEMPTS,
    }),
    rights: Object.freeze({
      defaultName: raw.DEFAULT_STICKER_NAME,
      defaultAuthor: raw.DEFAULT_STICKER_AUTHOR,
      defaultCategories: raw.DEFAULT_STICKER_CATEGORIES.split(',')
        .map((part) => part.trim())
        .filter(Boolean),
      maxLength: raw.MAX_RIGHTS_LENGTH,
    }),
    modes: Object.freeze({
      defaultPrivate: raw.DEFAULT_PRIVATE_MODE,
      defaultGroup: raw.DEFAULT_GROUP_MODE,
      welcomeInGroups: raw.WELCOME_IN_GROUPS,
      welcomeCooldownMs: raw.WELCOME_COOLDOWN_HOURS * 60 * 60 * 1000,
    }),
    features: Object.freeze({
      autoMedia: raw.ENABLE_AUTO_MEDIA,
      audioStickers: raw.ENABLE_AUDIO_STICKERS,
      audioExperimental: raw.AUDIO_STICKER_EXPERIMENTAL,
      audioMaxDurationSec: raw.AUDIO_MAX_DURATION_SEC,
      audioMaxBytes: raw.AUDIO_MAX_BYTES,
    }),
    sends: Object.freeze({
      ttlMs: raw.SEND_DEDUPE_TTL_MINUTES * 60_000,
      audioBurstMs: raw.AUDIO_SEND_BURST_SECONDS * 1_000,
      stickerBurstMs: raw.STICKER_SEND_BURST_SECONDS * 1_000,
      commandBurstMs: raw.COMMAND_BURST_SECONDS * 1_000,
    }),
    nsfw: Object.freeze({
      enabled: raw.NSFW_FILTER_ENABLED,
      modelPath: nsfwModelPath,
      labelsPath: nsfwLabelsPath,
      threshold: raw.NSFW_THRESHOLD,
      videoMaxFrames: raw.NSFW_VIDEO_MAX_FRAMES,
      threads: raw.NSFW_THREADS,
      reviewTtlMs: raw.NSFW_REVIEW_TTL_HOURS * 60 * 60 * 1000,
      ffmpegTimeoutMs: raw.NSFW_FFMPEG_TIMEOUT_MS,
    }),
    cache: Object.freeze({
      ttlDays: raw.CACHE_TTL_DAYS,
      ttlMs: raw.CACHE_TTL_DAYS * 24 * 60 * 60 * 1000,
      sweepIntervalMs: raw.CACHE_SWEEP_INTERVAL_MS,
      maxBytes: raw.CACHE_MAX_BYTES,
    }),
    privacy: Object.freeze({ redactPhones: raw.REDACT_PHONES }),
  });
}

export function loadConfig(env = process.env, overrides = {}) {
  // Many container platforms inject `PORT` instead of `HTTP_PORT`. Honour it
  // only as a fallback so existing deployments keep their explicit value.
  const normalizedEnv =
    env.HTTP_PORT === undefined && env.PORT !== undefined && env.PORT !== ''
      ? { ...env, HTTP_PORT: env.PORT }
      : env;
  const parsed = envSchema.safeParse(normalizedEnv);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('; ');
    const error = new Error(`Invalid environment configuration: ${details}`);
    error.code = 'CONFIG_INVALID';
    error.issues = parsed.error.issues;
    throw error;
  }
  return buildConfig(parsed.data, overrides);
}

export const configInternals = Object.freeze({ envSchema, buildConfig, normalizePhone });
