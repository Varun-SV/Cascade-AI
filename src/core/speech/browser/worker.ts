// Runs the speech model off the main thread: on the GPU where the browser has WebGPU,
// on the processor otherwise.

import * as ort from 'onnxruntime-web/webgpu';
import { SPEECH_MODEL } from '../model.js';
import type { SpeechRuntime } from '../recognizer.js';
import { serveSpeech, type WorkerRequest } from '../serve.js';
import { parseVocab } from '../vocab.js';
import { downloadModel, readModelFile } from './store.js';

async function create(): Promise<SpeechRuntime> {
  ort.env.logLevel = 'error';
  const [graph, data, decoder, vocab] = await Promise.all([
    readModelFile('encoder'), readModelFile('encoderData'), readModelFile('decoder'), readModelFile('vocab'),
  ]);
  const encoderOn = (provider: 'webgpu' | 'wasm') => ort.InferenceSession.create(graph, {
    externalData: [{ path: SPEECH_MODEL.encoderDataName, data }],
    executionProviders: [provider],
  });
  const adapter = await (navigator as { gpu?: { requestAdapter(): Promise<unknown> } }).gpu?.requestAdapter().catch(() => null);
  // A GPU that is there but cannot take the model still leaves the processor.
  const encoder = adapter ? await encoderOn('webgpu').catch(() => encoderOn('wasm')) : await encoderOn('wasm');
  return {
    tensor: (type, values, dims) => new ort.Tensor(type, values as never, dims) as never,
    encoder: encoder as never,
    // Many tiny steps: sending each to the GPU and back would cost more than it saves.
    decoder: await ort.InferenceSession.create(decoder, { executionProviders: ['wasm'] }) as never,
    vocab: parseVocab(new TextDecoder().decode(vocab)),
  };
}

const handle = serveSpeech({ create, download: downloadModel, reply: (message) => self.postMessage(message) });
self.onmessage = ({ data }: MessageEvent<WorkerRequest>) => handle(data);
