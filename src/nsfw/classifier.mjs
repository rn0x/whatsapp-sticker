import fs from 'node:fs/promises';
import { Worker } from 'node:worker_threads';
import { TransientError } from '../util/errors.mjs';

const INIT_TIMEOUT_MS = 120_000;
const CLASSIFY_TIMEOUT_MS = 90_000;

/**
 * Main-thread wrapper around a dedicated ONNX worker. Keeping inference off the
 * event loop matters: a single video check batches up to eight frames and can
 * take a few hundred milliseconds.
 */
export function createOnnxClassifier({ modelPath, nsfwIndex, threads = 2, logger }) {
  let worker = null;
  let workerReady = false;
  let readySettle = null;
  let starting = null;
  let nextRequestId = 1;
  let closed = false;
  const pending = new Map();

  function rejectPending(error) {
    for (const [id, entry] of pending) {
      clearTimeout(entry.timer);
      entry.reject(error);
      pending.delete(id);
    }
  }

  function failWorker(current, error) {
    if (worker === current) {
      worker = null;
      workerReady = false;
    }
    const wrapped =
      error instanceof Error ? error : new TransientError(String(error ?? 'NSFW worker failed'));
    if (readySettle) {
      readySettle.reject(wrapped);
      readySettle = null;
    }
    rejectPending(wrapped);
    current?.terminate?.().catch(() => {});
  }

  function handleMessage(current, message) {
    if (worker !== current) return;
    if (!message) return;
    if (message.type === 'ready') {
      workerReady = true;
      if (readySettle) {
        readySettle.resolve();
        readySettle = null;
      }
      logger?.info(
        { input: message.inputName, output: message.outputName },
        'NSFW classifier worker ready',
      );
      return;
    }
    if (message.type === 'init-error') {
      failWorker(current, new Error(`NSFW model failed to load: ${message.message}`));
      return;
    }
    if (message.type === 'result' || message.type === 'error') {
      const entry = pending.get(message.id);
      if (!entry) return;
      pending.delete(message.id);
      clearTimeout(entry.timer);
      if (message.type === 'error') {
        entry.reject(new TransientError(`NSFW inference failed: ${message.message}`));
      } else if (Array.isArray(message.scores) && message.scores.length > 0) {
        entry.resolve(message.scores.map((score) => Number(score) || 0));
      } else {
        entry.reject(new TransientError('NSFW inference returned no scores'));
      }
    }
  }

  async function spawnWorker() {
    if (closed) throw new Error('NSFW classifier is closed');
    const current = new Worker(new URL('./classifier-worker.mjs', import.meta.url), {
      workerData: { modelPath, nsfwIndex, threads },
    });
    worker = current;
    workerReady = false;

    const ready = new Promise((resolve, reject) => {
      let timer = null;
      timer = setTimeout(() => {
        if (worker === current) {
          worker = null;
          workerReady = false;
        }
        const error = new Error(`NSFW model load timed out after ${INIT_TIMEOUT_MS}ms`);
        if (readySettle) {
          readySettle.reject(error);
          readySettle = null;
        }
        current.terminate().catch(() => {});
      }, INIT_TIMEOUT_MS);
      timer.unref?.();
      readySettle = {
        resolve: () => {
          clearTimeout(timer);
          resolve();
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      };
    });

    current.on('message', (message) => handleMessage(current, message));
    current.on('error', (error) => {
      logger?.error({ err: error.message }, 'NSFW classifier worker error');
      failWorker(current, error);
    });
    current.on('exit', (code) => {
      if (worker === current) {
        worker = null;
        workerReady = false;
      }
      if (!closed) {
        logger?.warn({ code }, 'NSFW classifier worker exited');
      }
      if (readySettle) {
        readySettle.reject(new Error(`NSFW classifier worker exited with code ${code}`));
        readySettle = null;
      }
      rejectPending(new TransientError('NSFW classifier worker exited'));
    });

    await ready;
  }

  async function ensureWorker() {
    if (worker && workerReady) return;
    if (starting) {
      await starting;
      return;
    }
    starting = spawnWorker().finally(() => {
      starting = null;
    });
    await starting;
  }

  async function validateModelFile() {
    let stat;
    try {
      stat = await fs.stat(modelPath);
    } catch (error) {
      throw new Error(
        `NSFW model not found at ${modelPath}. Place the ONNX file there or set NSFW_MODEL_PATH. ` +
          `See models/nsfw/README.md. (${error.message})`,
      );
    }
    if (!stat.isFile() || stat.size < 1_000_000) {
      throw new Error(
        `NSFW model at ${modelPath} is too small (${stat.size} bytes). ` +
          'It may be an incomplete download or a Git LFS pointer.',
      );
    }
    const handle = await fs.open(modelPath, 'r');
    try {
      const header = Buffer.alloc(96);
      await handle.read(header, 0, header.length, 0);
      if (header.toString('utf8').includes('git-lfs.github.com')) {
        throw new Error(
          `NSFW model at ${modelPath} is a Git LFS pointer, not the real weights. ` +
            'Run "git lfs install && git lfs pull", or download the model directly from Hugging Face.',
        );
      }
    } finally {
      await handle.close();
    }
  }

  return {
    async init() {
      await validateModelFile();
      await ensureWorker();
    },
    isReady() {
      return Boolean(worker && workerReady);
    },
    async classify(frames) {
      if (!Array.isArray(frames) || frames.length === 0) {
        throw new TransientError('No frames supplied for NSFW classification');
      }
      await ensureWorker();
      if (!worker) throw new TransientError('NSFW classifier worker is unavailable');
      const id = nextRequestId;
      nextRequestId += 1;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(
            new TransientError('NSFW inference timed out', {
              expose: true,
              userMessage: 'تعذّر فحص المحتوى الآن. أعد إرسال الملف ثم جرّب مرة أخرى.',
            }),
          );
          // A hung native inference can poison the worker; recycle it.
          const current = worker;
          worker = null;
          workerReady = false;
          current?.terminate().catch(() => {});
        }, CLASSIFY_TIMEOUT_MS);
        timer.unref?.();
        pending.set(id, { resolve, reject, timer });
        try {
          worker.postMessage({ type: 'classify', id, frames });
        } catch (error) {
          clearTimeout(timer);
          pending.delete(id);
          reject(new TransientError(`Unable to send frames to NSFW worker: ${error.message}`));
        }
      });
    },
    async close() {
      closed = true;
      const current = worker;
      worker = null;
      workerReady = false;
      if (readySettle) {
        readySettle.reject(new Error('NSFW classifier closed'));
        readySettle = null;
      }
      rejectPending(new TransientError('NSFW classifier closed'));
      if (current) await current.terminate().catch(() => {});
    },
  };
}
