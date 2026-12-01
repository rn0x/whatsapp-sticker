import fs from 'node:fs/promises';

/**
 * Load a labels file mapping ONNX output indices to class names.
 *
 * Accepted shapes:
 *   { "0": "nsfw", "1": "normal" }
 *   ["nsfw", "normal"]
 *
 * Exactly one label must be "nsfw"; its index is the probability we compare
 * with the configured threshold. The 2026 Falconsai ONNX model uses index 0 for
 * NSFW, while the older model used index 1. Keeping this explicit prevents a
 * silent model swap from blocking every safe image.
 */
export async function loadNsfwLabels(labelsPath) {
  let raw;
  try {
    raw = await fs.readFile(labelsPath, 'utf8');
  } catch (error) {
    throw new Error(
      `Unable to read NSFW labels file at ${labelsPath}: ${error.message}. ` +
        'Place models/nsfw/labels.json in the project or set NSFW_LABELS_PATH.',
    );
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`NSFW labels file is not valid JSON: ${error.message}`);
  }

  const entries = Array.isArray(parsed)
    ? parsed.map((label, index) => [String(index), label])
    : parsed && typeof parsed === 'object'
      ? Object.entries(parsed)
      : [];

  if (entries.length < 2) {
    throw new Error('NSFW labels file must define at least two labels');
  }

  const labels = {};
  for (const [key, value] of entries) {
    const index = Number(key);
    if (!Number.isInteger(index) || index < 0) {
      throw new Error(`NSFW labels file contains an invalid index: ${key}`);
    }
    labels[index] = String(value).trim().toLowerCase();
  }

  const nsfwIndexes = Object.entries(labels)
    .filter(([, label]) => label === 'nsfw')
    .map(([index]) => Number(index));

  if (nsfwIndexes.length !== 1) {
    throw new Error(
      'NSFW labels file must contain exactly one "nsfw" label ' +
        `(found ${nsfwIndexes.length})`,
    );
  }

  return { nsfwIndex: nsfwIndexes[0], labels };
}
