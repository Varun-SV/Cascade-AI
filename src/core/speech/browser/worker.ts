// Runs the speech model off the main thread: on the GPU where the browser has WebGPU,
// on the processor otherwise.

import * as ort from 'onnxruntime-web/webgpu';
import { SPEECH_MODEL } from '../model.js';
import { transcribe, type SpeechRuntime } from '../recognizer.js';
import { parseVocab } from '../vocab.js';
import { downloadModel, readModelFile } from './store.js';

export type WorkerRequest =
  | { id: number; type: 'download' }
  | { id: number; type: 'load' }
  | { id: number; type: 'transcribe'; samples: Float32Array };
export type WorkerReply =
  | { id: number; type: 'progress'; share: number }
  | { id: number; type: 'done'; text?: string }
  | { id: number; type: 'failed'; message: string };

let runtime: Promise<SpeechRuntime> | null = null;

function load(): Promise<SpeechRuntime> {
  runtime ??= create().catch((e: unknown) => { runtime = null; throw e; });
  return runtime;
}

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

const reply = (message: WorkerReply) => self.postMessage(message);

// One at a time: a session cannot run twice at once, and a dictation that was cancelled may
// still be read when the next one starts.
let queue = Promise.resolve();
self.onmessage = ({ data }: MessageEvent<WorkerRequest>) => { queue = queue.then(() => handle(data)); };

async function handle(request: WorkerRequest): Promise<void> {
  const { id } = request;
  const progress = (share: number) => reply({ id, type: 'progress', share });
  try {
    if (request.type === 'download') {
      await downloadModel(progress);
      reply({ id, type: 'done' });
    } else if (request.type === 'load') {
      await load();
      reply({ id, type: 'done' });
    } else {
      const text = await transcribe(await load(), request.samples, { onProgress: (_text, share) => progress(share) });
      reply({ id, type: 'done', text });
    }
  } catch (e) {
    reply({ id, type: 'failed', message: e instanceof Error ? e.message : String(e) });
  }
}
