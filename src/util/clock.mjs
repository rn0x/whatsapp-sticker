export function nowMs() {
  return Date.now();
}

export function toIso(ms) {
  return new Date(ms).toISOString();
}

export function sleep(ms, { signal } = {}) {
  if (!Number.isFinite(ms) || ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    timer.unref?.();

    const onAbort = () => {
      cleanup();
      const error = new Error('Operation aborted');
      error.name = 'AbortError';
      reject(error);
    };
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };

    if (signal) {
      if (signal.aborted) {
        cleanup();
        const error = new Error('Operation aborted');
        error.name = 'AbortError';
        reject(error);
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

export function withTimeout(promise, timeoutMs, makeError) {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return promise;
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(makeError ? makeError() : new Error(`Operation timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
