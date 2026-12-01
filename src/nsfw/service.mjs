import { loadNsfwLabels } from './labels.mjs';
import { extractNsfwFrames } from './frames.mjs';
import { createOnnxClassifier } from './classifier.mjs';
import { TransientError } from '../util/errors.mjs';

/**
 * Local NSFW screening service.
 *
 * The service is fail-closed: when the filter is enabled and a visual source
 * cannot be decoded or classified, the caller receives an error and no sticker
 * is produced. The only bypass is an explicit admin approval stored in the
 * job payload (`nsfwOverride`).
 */
export async function createNsfwService({ config, logger, classifier = null }) {
  const enabled = Boolean(config.nsfw.enabled);
  let labels = null;
  let impl = classifier;
  let initialized = false;

  if (enabled) {
    labels = await loadNsfwLabels(config.nsfw.labelsPath);
    if (![0, 1].includes(labels.nsfwIndex)) {
      throw new Error(
        `NSFW labels file must use a binary classifier (nsfw index 0 or 1); got ${labels.nsfwIndex}`,
      );
    }
    impl ??= createOnnxClassifier({
      modelPath: config.nsfw.modelPath,
      nsfwIndex: labels.nsfwIndex,
      threads: config.nsfw.threads,
      logger,
    });
    if (typeof impl.classify !== 'function') {
      throw new Error('NSFW classifier must implement classify(frames)');
    }
    await impl.init?.();
    initialized = true;
    logger?.info(
      {
        model: config.nsfw.modelPath,
        threshold: config.nsfw.threshold,
        nsfw_index: labels.nsfwIndex,
        video_max_frames: config.nsfw.videoMaxFrames,
      },
      'NSFW filter enabled',
    );
  } else {
    logger?.warn('NSFW filter is disabled; visual media will not be screened');
  }

  return {
    enabled,
    threshold: config.nsfw.threshold,
    nsfwIndex: labels?.nsfwIndex ?? null,
    isReady() {
      if (!enabled) return true;
      return Boolean(impl?.isReady ? impl.isReady() : initialized);
    },
    async classifySource({ sourcePath, mime, signal } = {}) {
      if (!enabled) return { blocked: false, score: 0, frames: 0, threshold: null };
      if (!sourcePath) throw new TransientError('NSFW inspection requires a source path');

      const frames = await extractNsfwFrames(sourcePath, {
        mime,
        maxFrames: config.nsfw.videoMaxFrames,
        timeoutMs: config.nsfw.ffmpegTimeoutMs,
        signal,
      });
      const scores = await impl.classify(frames);
      if (!Array.isArray(scores) || scores.length === 0) {
        throw new TransientError('NSFW classifier returned no scores');
      }
      const score = Math.max(...scores.map((value) => Number(value) || 0));
      return {
        blocked: score >= config.nsfw.threshold,
        score,
        frames: frames.length,
        threshold: config.nsfw.threshold,
      };
    },
    async close() {
      await impl?.close?.();
    },
  };
}
