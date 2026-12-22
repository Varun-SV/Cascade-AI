// Speech to text: features → encoder → greedy TDT decoding → text. The ONNX runtime is
// handed in, because it differs by surface (WebGPU in a browser and in the desktop app,
// WebAssembly in the terminal) while everything around it must not.

import { MEL_BINS, melFeatures } from './features.js';
import { isSilent, splitAtPauses } from './segments.js';
import type { Vocab } from './vocab.js';

export interface SpeechTensor {
  readonly dims: readonly number[];
  /** The values, wherever they live: a tensor on the GPU is read back. */
  getData(): Promise<unknown>;
  dispose(): void;
}
export interface SpeechSession {
  run(feeds: Record<string, SpeechTensor>): Promise<Record<string, SpeechTensor>>;
}
export interface SpeechRuntime {
  tensor(type: 'float32' | 'int32' | 'int64', data: Float32Array | Int32Array | BigInt64Array, dims: number[]): SpeechTensor;
  encoder: SpeechSession;
  decoder: SpeechSession;
  vocab: Vocab;
}

export interface TranscribeOptions {
  signal?: AbortSignal;
  /** Called after each piece with the text so far and the share done, 0 to 1. */
  onProgress?: (text: string, done: number) => void;
}

/** A frame that keeps giving words without moving on is left after this many. */
const MAX_TOKENS_PER_FRAME = 10;
const STATE_DIMS = [2, 1, 640];

/** Transcribes 16 kHz mono samples. Empty when nothing was said. */
export async function transcribe(runtime: SpeechRuntime, samples: Float32Array, options: TranscribeOptions = {}): Promise<string> {
  const pieces = splitAtPauses(samples);
  const texts: string[] = [];
  let done = 0;
  for (const piece of pieces) {
    options.signal?.throwIfAborted();
    if (!isSilent(piece)) {
      const text = runtime.vocab.decode(await tokens(runtime, piece, options.signal));
      if (text) texts.push(text);
    }
    done += piece.length;
    options.onProgress?.(texts.join(' '), samples.length ? done / samples.length : 1);
  }
  return texts.join(' ');
}

async function tokens(runtime: SpeechRuntime, samples: Float32Array, signal?: AbortSignal): Promise<number[]> {
  const { tensor, encoder, decoder, vocab } = runtime;
  const mel = melFeatures(samples);
  const encoded = await run(encoder, {
    audio_signal: tensor('float32', mel.data, [1, MEL_BINS, mel.frames]),
    length: tensor('int64', BigInt64Array.of(BigInt(mel.frames)), [1]),
  });
  const [, width, stride] = encoded['outputs']!.dims as [number, number, number];
  const frames = await encoded['outputs']!.getData() as Float32Array;
  const count = Math.min(stride, Number((await encoded['encoded_lengths']!.getData() as BigInt64Array)[0]));
  for (const t of Object.values(encoded)) t.dispose();

  const out: number[] = [];
  let states: [Float32Array, Float32Array] = [new Float32Array(2 * 640), new Float32Array(2 * 640)];
  let last = vocab.blank;
  let given = 0;
  for (let frame = 0; frame < count;) {
    signal?.throwIfAborted();
    const column = new Float32Array(width);
    for (let i = 0; i < width; i++) column[i] = frames[i * stride + frame]!;
    const result = await run(decoder, {
      encoder_outputs: tensor('float32', column, [1, width, 1]),
      targets: tensor('int32', Int32Array.of(last), [1, 1]),
      target_length: tensor('int32', Int32Array.of(1), [1]),
      input_states_1: tensor('float32', states[0], STATE_DIMS),
      input_states_2: tensor('float32', states[1], STATE_DIMS),
    });
    // One row: a score for each token, then one for each number of frames to move on by.
    const scores = await result['outputs']!.getData() as Float32Array;
    const token = argmax(scores, 0, vocab.blank + 1);
    let skip = argmax(scores, vocab.blank + 1, scores.length) - (vocab.blank + 1);
    if (token === vocab.blank) {
      skip = Math.max(1, skip);
    } else {
      out.push(token);
      last = token;
      // The predictor only moves on for a real token.
      states = [
        (await result['output_states_1']!.getData() as Float32Array).slice(),
        (await result['output_states_2']!.getData() as Float32Array).slice(),
      ];
      given = skip === 0 ? given + 1 : 0;
      if (given >= MAX_TOKENS_PER_FRAME) skip = 1;
    }
    if (skip > 0) given = 0;
    frame += skip;
    for (const t of Object.values(result)) t.dispose();
  }
  return out;
}

async function run(session: SpeechSession, feeds: Record<string, SpeechTensor>): Promise<Record<string, SpeechTensor>> {
  try { return await session.run(feeds); }
  finally { for (const t of Object.values(feeds)) t.dispose(); }
}

function argmax(values: Float32Array, from: number, to: number): number {
  let best = from;
  for (let i = from + 1; i < to; i++) if (values[i]! > values[best]!) best = i;
  return best;
}
