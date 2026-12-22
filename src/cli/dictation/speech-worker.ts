// Runs the speech model in a process of its own: it keeps every core busy for seconds, and
// the terminal must go on drawing. Built to dist/speech-worker.js with the ONNX runtime inside
// (tsup.config.ts), and its WebAssembly beside it in dist/ort/.

import fs from 'node:fs/promises';
import os from 'node:os';
import * as ort from 'onnxruntime-web';
import { SPEECH_MODEL } from '../../core/speech/model.js';
import type { SpeechRuntime } from '../../core/speech/recognizer.js';
import { serveSpeech, type WorkerRequest } from '../../core/speech/serve.js';
import { parseVocab } from '../../core/speech/vocab.js';
import { speechFilePath } from './model-files.js';

async function create(): Promise<SpeechRuntime> {
  ort.env.logLevel = 'error';
  ort.env.wasm.wasmPaths = {
    mjs: new URL('./ort/ort-wasm-simd-threaded.mjs', import.meta.url).href,
    wasm: new URL('./ort/ort-wasm-simd-threaded.wasm', import.meta.url).href,
  };
  ort.env.wasm.numThreads = Math.min(8, Math.max(1, os.availableParallelism() - 1));
  const { encoder, encoderData, decoder, vocab } = SPEECH_MODEL.files;
  return {
    tensor: (type, values, dims) => new ort.Tensor(type, values as never, dims) as never,
    encoder: await ort.InferenceSession.create(await fs.readFile(speechFilePath(encoder)), {
      externalData: [{ path: SPEECH_MODEL.encoderDataName, data: await fs.readFile(speechFilePath(encoderData)) }],
    }) as never,
    decoder: await ort.InferenceSession.create(await fs.readFile(speechFilePath(decoder))) as never,
    vocab: parseVocab(await fs.readFile(speechFilePath(vocab), 'utf8')),
  };
}

const handle = serveSpeech({
  create,
  download: async () => { throw new Error('Cascade downloads the model itself, through its own proxy settings.'); },
  reply: (message) => { process.send?.(message); },
});
process.on('message', (request: WorkerRequest) => handle(request));
// Cascade closed: nobody is left to answer.
process.on('disconnect', () => process.exit(0));
