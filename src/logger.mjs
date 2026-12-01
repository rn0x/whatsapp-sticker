import pino from 'pino';

export function createLogger(config) {
  const options = {
    level: config.log.level,
    base: { service: 'sticker-bot' },
    timestamp: pino.stdTimeFunctions.isoTime,
  };

  if (config.privacy.redactPhones) {
    options.redact = {
      paths: [
        'phone',
        'waId',
        'wa_id',
        'jid',
        '*.phone',
        '*.waId',
        '*.wa_id',
        '*.jid',
        'req.headers.authorization',
        'req.headers.cookie',
      ],
      censor: '[redacted]',
    };
  }

  if (config.log.pretty) {
    options.transport = {
      target: 'pino-pretty',
      options: {
        colorize: true,
        translateTime: 'SYS:standard',
        ignore: 'pid,hostname,service',
        singleLine: false,
      },
    };
  }

  return pino(options);
}

export function childLogger(logger, bindings) {
  return logger.child(bindings);
}
