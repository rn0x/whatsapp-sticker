export class AppError extends Error {
  constructor(message, options = {}) {
    super(message, options.cause ? { cause: options.cause } : undefined);
    this.name = new.target.name;
    this.code = options.code ?? 'APP_ERROR';
    this.userMessage = options.userMessage ?? null;
    this.retryable = options.retryable ?? false;
    this.retryAfterMs = options.retryAfterMs ?? null;
    this.meta = options.meta ?? null;
    this.expose = options.expose ?? false;
  }
}

export class ConfigError extends AppError {
  constructor(message, options = {}) {
    super(message, { code: 'CONFIG_INVALID', ...options });
  }
}

export class ValidationError extends AppError {
  constructor(message, options = {}) {
    super(message, {
      code: 'VALIDATION_ERROR',
      userMessage: options.userMessage ?? 'المدخلات غير صالحة.',
      expose: true,
      ...options,
    });
  }
}

export class PermissionError extends AppError {
  constructor(message = 'Permission denied', options = {}) {
    super(message, {
      code: 'PERMISSION_DENIED',
      userMessage: options.userMessage ?? 'هذا الأمر متاح للمشرفين فقط.',
      expose: true,
      ...options,
    });
  }
}

export class UnsupportedMediaError extends AppError {
  constructor(message = 'Unsupported media', options = {}) {
    super(message, {
      code: 'UNSUPPORTED_MEDIA',
      userMessage:
        options.userMessage ??
        'نوع الوسائط غير مدعوم. أرسل صورة أو فيديو أو GIF أو WebP أو ملصقًا صوتيًا.',
      expose: true,
      ...options,
    });
  }
}

export class MediaTooLargeError extends AppError {
  constructor(message = 'Media too large', options = {}) {
    super(message, {
      code: 'MEDIA_TOO_LARGE',
      userMessage: options.userMessage ?? 'حجم الملف كبير جدًا. الحد الأقصى هو 100 ميغابايت.',
      expose: true,
      ...options,
    });
  }
}

export class CorruptMediaError extends AppError {
  constructor(message = 'Corrupt media', options = {}) {
    super(message, {
      code: 'CORRUPT_MEDIA',
      userMessage: options.userMessage ?? 'تعذّر قراءة الوسائط. قد يكون الملف تالفًا أو غير مكتمل.',
      expose: true,
      ...options,
    });
  }
}

export class AudioStickerError extends AppError {
  constructor(message = 'Audio sticker unavailable', options = {}) {
    super(message, {
      code: 'AUDIO_STICKER_UNAVAILABLE',
      userMessage:
        options.userMessage ??
        'تعذّر إنشاء الملصق الصوتي الآن. لم أُرسل أي ملصق أو صوت بديل. أعد المحاولة لاحقًا، أو ردّ على الرسالة بالأمر #sticker للحصول على ملصق عادي.',
      retryable: false,
      expose: true,
      ...options,
    });
  }
}

export class SoundStickerPreparationError extends AppError {
  constructor(message = 'Sound sticker preparation failed', options = {}) {
    super(message, {
      code: 'AUDIO_STICKER_PREPARING',
      userMessage:
        options.userMessage ??
        'تعذّر تجهيز الملصق الصوتي الآن. سأعيد المحاولة تلقائيًا. إذا لم يصلك خلال دقيقة، أعد إرسال الفيديو ثم ردّ عليه بـ `#audio`.',
      retryable: true,
      retryAfterMs: options.retryAfterMs ?? 5_000,
      expose: true,
      ...options,
    });
  }
}

export class QuotaExceededError extends AppError {
  constructor(retryAfterMs, options = {}) {
    const minutes = Math.max(1, Math.ceil(retryAfterMs / 60_000));
    super('Daily quota exceeded', {
      code: 'QUOTA_EXCEEDED',
      userMessage: `وصلت إلى حصة الملصقات المسموحة خلال آخر 24 ساعة. حاول مرة أخرى بعد حوالي ${minutes} دقيقة.`,
      retryable: false,
      retryAfterMs,
      expose: true,
      ...options,
    });
  }
}

export class RateLimitedError extends AppError {
  constructor(retryAfterMs, scope = 'user', options = {}) {
    super(`Rate limit exceeded for scope ${scope}`, {
      code: 'RATE_LIMITED',
      userMessage: 'الطلبات سريعة جدًا. سأعالج طلبك بعد قليل.',
      retryable: true,
      retryAfterMs,
      meta: { scope },
      expose: true,
      ...options,
    });
  }
}

export class TransientError extends AppError {
  constructor(message = 'Transient failure', options = {}) {
    super(message, {
      code: 'TRANSIENT',
      retryable: true,
      userMessage: null,
      expose: false,
      ...options,
    });
  }
}

export class JobTimeoutError extends AppError {
  constructor(timeoutMs, options = {}) {
    super(`Job exceeded ${timeoutMs}ms timeout`, {
      code: 'JOB_TIMEOUT',
      retryable: true,
      ...options,
    });
  }
}

export class JobAbortedError extends AppError {
  constructor(options = {}) {
    super('Job aborted', { code: 'JOB_ABORTED', retryable: false, ...options });
  }
}

export function isAppError(error) {
  return error instanceof AppError;
}

export function toError(value) {
  if (value instanceof Error) return value;
  return new Error(typeof value === 'string' ? value : JSON.stringify(value));
}

export function isRetryable(error) {
  if (!error) return false;
  if (error instanceof AppError) return Boolean(error.retryable);
  const code = error.code ?? '';
  return (
    code === 'ECONNRESET' ||
    code === 'ETIMEDOUT' ||
    code === 'EPIPE' ||
    code === 'EAI_AGAIN' ||
    code === 'SQLITE_BUSY' ||
    code === 'SQLITE_LOCKED'
  );
}

export function userMessageFor(error) {
  if (error instanceof AppError && error.expose && error.userMessage) return error.userMessage;
  return 'حدث خطأ غير متوقع أثناء معالجة طلبك. حاول مرة أخرى لاحقًا.';
}
