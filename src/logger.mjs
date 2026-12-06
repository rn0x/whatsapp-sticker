import fs from 'node:fs';
import path from 'node:path';
import pino from 'pino';

function openErrorStream(errorLogPath) {
  if (!errorLogPath) return null;
  try {
    fs.mkdirSync(path.dirname(errorLogPath), { recursive: true });
    // Errors are rare and must survive a crash, so this stream is synchronous.
    return pino.destination({ dest: errorLogPath, sync: true, mkdir: true });
  } catch (error) {
    process.stderr.write(`Unable to open error log ${errorLogPath}: ${error.message}\n`);
    return null;
  }
}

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

  const streams = [];
  if (config.log.pretty) {
    streams.push({
      level: config.log.level,
      stream: pino.transport({
        target: 'pino-pretty',
        options: {
          colorize: true,
          translateTime: 'SYS:standard',
          ignore: 'pid,hostname,service',
          singleLine: false,
        },
      }),
    });
  } else {
    streams.push({ level: config.log.level, stream: pino.destination({ dest: 1, sync: false }) });
  }

  const errorStream = openErrorStream(config.paths.errorLogPath);
  if (errorStream) {
    // A dedicated, machine-readable errors-only log. `sticker-bot.log` can stay
    // at info while this file contains every error/dead-letter with its stack.
    streams.push({ level: 'error', stream: errorStream });
  }

  return pino(options, pino.multistream(streams));
}

export function childLogger(logger, bindings) {
  return logger.child(bindings);
}
