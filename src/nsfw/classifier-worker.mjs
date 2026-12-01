import { parentPort, workerData } from 'node:worker_threads';
import * as ort from 'onnxruntime-node';

const FRAME_SIZE = 224;
const FRAME_BYTES = FRAME_SIZE * FRAME_SIZE * 3;

let session = null;
let inputName = null;
let outputName = null;

function reportError(error, id = null) {
  parentPort?.postMessage({
    type: id === null ? 'init-error' : 'error',
    id,
    message: error instanceof Error ? error.message : String(error),
  });
}

try {
  session = await ort.InferenceSession.create(workerData.modelPath, {
    graphOptimizationLevel: 'all',
    executionMode: 'sequential',
    intraOpNumThreads: Math.max(1, Math.min(16, Number(workerData.threads) || 2)),
    interOpNumThreads: 1,
  });
  inputName = session.inputNames[0];
  outputName = session.outputNames[0];
  if (!inputName || !outputName) throw new Error('ONNX model has no input/output tensors');
  parentPort?.postMessage({ type: 'ready', inputName, outputName });
} catch (error) {
  reportError(error);
}

function softmaxNsfw(logits, nsfwIndex) {
  const a = logits[0] ?? 0;
  const b = logits[1] ?? 0;
  const max = Math.max(a, b);
  const ea = Math.exp(a - max);
  const eb = Math.exp(b - max);
  const total = ea + eb;
  if (!total || !Number.isFinite(total)) return 0;
  return (nsfwIndex === 0 ? ea : eb) / total;
}

parentPort?.on('message', async (message) => {
  if (!message || message.type !== 'classify') return;
  if (!session) {
    reportError(new Error('NSFW classifier is not initialized'), message.id);
    return;
  }

  try {
    const frames = Array.isArray(message.frames) ? message.frames : [];
    if (frames.length === 0) throw new Error('No frames supplied for NSFW classification');
    const count = frames.length;
    const data = new Float32Array(count * 3 * FRAME_SIZE * FRAME_SIZE);

    for (let index = 0; index < count; index += 1) {
      const frame = frames[index];
      if (!frame || frame.length !== FRAME_BYTES) {
        throw new Error(`Invalid frame ${index}: expected ${FRAME_BYTES} bytes`);
      }
      const base = index * 3 * FRAME_SIZE * FRAME_SIZE;
      for (let channel = 0; channel < 3; channel += 1) {
        const channelBase = base + channel * FRAME_SIZE * FRAME_SIZE;
        for (let pixel = 0; pixel < FRAME_SIZE * FRAME_SIZE; pixel += 1) {
          // (value / 255 - 0.5) / 0.5  ===  value / 127.5 - 1
          data[channelBase + pixel] = frame[pixel * 3 + channel] / 127.5 - 1;
        }
      }
    }

    const output = await session.run({
      [inputName]: new ort.Tensor('float32', data, [count, 3, FRAME_SIZE, FRAME_SIZE]),
    });
    const logits = output[outputName]?.data;
    if (!logits || logits.length < count * 2) {
      throw new Error('ONNX model returned an unexpected output shape');
    }

    const scores = [];
    for (let index = 0; index < count; index += 1) {
      scores.push(
        softmaxNsfw(
          [logits[index * 2], logits[index * 2 + 1]],
          Number(workerData.nsfwIndex) || 0,
        ),
      );
    }
    parentPort?.postMessage({ type: 'result', id: message.id, scores });
  } catch (error) {
    reportError(error, message.id);
  }
});
