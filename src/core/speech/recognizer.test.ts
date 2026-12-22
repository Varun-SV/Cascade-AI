import { describe, expect, it } from 'vitest';
import { transcribe, type SpeechRuntime, type SpeechTensor } from './recognizer.js';
import { parseVocab } from './vocab.js';

const VOCAB = parseVocab(['<unk> 0', '▁he 1', 'llo 2', '▁wor 3', 'ld 4', '. 5', '<0xC3> 6', '<0xA9> 7', '<blk> 8', ''].join('\n'));
const FRAMES = 6;

interface Step { token: number; skip: number }

/** A model whose answers are scripted by the frame it is asked about, in order. */
function fakeRuntime(script: Record<number, Step[]>) {
  const asked: Array<{ frame: number; last: number; state: number }> = [];
  let alive = 0;
  const tensor = (_type: string, data: unknown, dims: number[]): SpeechTensor => {
    alive++;
    return { dims, getData: async () => data, dispose: () => { alive--; } };
  };
  const runtime: SpeechRuntime = {
    tensor: tensor as SpeechRuntime['tensor'],
    vocab: VOCAB,
    encoder: {
      run: async () => ({
        // Two values wide; the first says which frame it is.
        outputs: tensor('float32', Float32Array.from([0, 1, 2, 3, 4, 5, 9, 9, 9, 9, 9, 9]), [1, 2, FRAMES]),
        encoded_lengths: tensor('int64', BigInt64Array.of(BigInt(FRAMES)), [1]),
      }),
    },
    decoder: {
      run: async (feeds) => {
        const frame = (await feeds['encoder_outputs']!.getData() as Float32Array)[0]!;
        const last = (await feeds['targets']!.getData() as Int32Array)[0]!;
        const state = (await feeds['input_states_1']!.getData() as Float32Array)[0]!;
        asked.push({ frame, last, state });
        const step = script[frame]?.shift() ?? { token: VOCAB.blank, skip: 1 };
        const scores = new Float32Array(9 + 5);
        scores[step.token] = 5;
        scores[9 + step.skip] = 5;
        return {
          outputs: tensor('float32', scores, [1, 1, 1, 14]),
          output_states_1: tensor('float32', new Float32Array(1280).fill(state + 1), [2, 1, 640]),
          output_states_2: tensor('float32', new Float32Array(1280), [2, 1, 640]),
        };
      },
    },
  };
  return { runtime, asked, alive: () => alive };
}

const sound = (seconds = 1) => Float32Array.from({ length: seconds * 16_000 }, (_, i) => 0.2 * Math.sin(i / 10));

describe('transcribe', () => {
  it('follows the tokens and the frames each says to skip', async () => {
    const { runtime, asked, alive } = fakeRuntime({
      0: [{ token: 1, skip: 0 }, { token: 2, skip: 2 }],
      2: [{ token: 8, skip: 0 }], // blank always moves on
      3: [{ token: 3, skip: 1 }],
      4: [{ token: 4, skip: 0 }, { token: 5, skip: 4 }],
    });
    expect(await transcribe(runtime, sound())).toBe('hello world.');
    expect(asked.map((a) => a.frame)).toEqual([0, 0, 2, 3, 4, 4]);
    // The last token and the predictor's memory change only when a word piece is given.
    expect(asked.map((a) => a.last)).toEqual([8, 1, 2, 2, 3, 4]);
    expect(asked.map((a) => a.state)).toEqual([0, 1, 2, 2, 3, 4]);
    expect(alive()).toBe(0);
  });

  it('leaves a frame that never stops giving tokens', async () => {
    const { runtime, asked } = fakeRuntime({ 0: Array.from({ length: 50 }, () => ({ token: 1, skip: 0 })) });
    expect((await transcribe(runtime, sound())).split(' ')).toHaveLength(10);
    expect(asked.at(-1)!.frame).toBe(FRAMES - 1);
  });

  it('does not ask the model about silence', async () => {
    const { runtime, asked } = fakeRuntime({ 0: [{ token: 1, skip: 1 }] });
    expect(await transcribe(runtime, new Float32Array(16_000))).toBe('');
    expect(asked).toEqual([]);
  });

  it('joins the pieces of a long recording and reports how far it is', async () => {
    const { runtime } = fakeRuntime({ 0: [{ token: 1, skip: 4 }, { token: 3, skip: 4 }] });
    const seen: number[] = [];
    expect(await transcribe(runtime, sound(40), { onProgress: (_t, done) => seen.push(done) })).toBe('he wor');
    expect(seen).toHaveLength(2);
    expect(seen[1]).toBe(1);
  });

  it('stops when told to', async () => {
    const { runtime } = fakeRuntime({});
    await expect(transcribe(runtime, sound(), { signal: AbortSignal.abort() })).rejects.toThrow();
  });
});

describe('parseVocab', () => {
  it('puts split characters back together and leaves markers out', () => {
    expect(VOCAB.decode([0, 1, 6, 7])).toBe('heé');
  });
  it('refuses a file that is not a vocabulary', () => {
    expect(() => parseVocab('<html> 0')).toThrow(/vocabulary/);
  });
});
