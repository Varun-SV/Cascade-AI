// Runs the speech model in a process of its own: it keeps every core busy for seconds, and
// the terminal must go on drawing. Built to dist/speech-worker.js with the ONNX runtime inside
// (tsup.config.ts), and its WebAssembly beside it in dist/ort/.

import fs from 'node:fs/promises';
import os from 'node:os';
import * as ort from 'onnxruntime-web';
import { SPEECH_MODEL } from '../../core/speech/model.js';
import { transcribe, type SpeechRuntime } from '../../core/speech/recognizer.js';
import { parseVocab } from '../../core/speech/vocab.js';
import { speechFilePath } from './model-files.js';

export type SpeechAnswer = { text: string } | { error: string };

let runtime: Promise<SpeechRuntime> | null = null;

async function load(): Promise<SpeechRuntime> {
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

// The first message only says to get ready; each later one is a recording.
process.on('message', (samples: Float32Array | 'load') => {
  runtime ??= load();
  if (samples === 'load') { runtime.catch(() => {}); return; }
  void runtime
    .then((r) => transcribe(r, samples))
    .then((text): SpeechAnswer => ({ text }), (e: unknown): SpeechAnswer => ({ error: e instanceof Error ? e.message : String(e) }))
    .then((answer) => process.send?.(answer));
});
// Cascade closed: nobody is left to answer.
process.on('disconnect', () => process.exit(0));
