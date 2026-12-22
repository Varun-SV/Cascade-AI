import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SAMPLE_RATE } from './features.js';
import { LiveTranscript } from './live.js';

/** Speech is loud, a pause is quiet; the "model" says how many seconds it was given. */
function setup(readingSeconds: number, end = '.') {
  let clock = 0;
  let said = new Float32Array(0);
  const lengths: number[] = [];
  const texts: string[] = [];
  const live = new LiveTranscript({
    read: async (from) => said.slice(from),
    transcribe: async (samples) => {
      clock += readingSeconds * 1000;
      const seconds = samples.length / SAMPLE_RATE;
      lengths.push(seconds);
      return `${Math.round(seconds)}s${end}`;
    },
    onText: (t) => { texts.push(t); },
  }, () => clock);
  const speak = (seconds: number, level = 0.3) => {
    const more = new Float32Array(said.length + seconds * SAMPLE_RATE).fill(level);
    more.set(said);
    said = more;
  };
  return { live, speak, lengths, texts };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });
const rest = () => vi.advanceTimersByTimeAsync(500);

describe('LiveTranscript', () => {
  it('reads the open piece again as it grows, and never a closed one', async () => {
    const t = setup(0.1);
    t.speak(3);
    void t.live.start();
    await rest();
    t.speak(4);
    await rest();
    expect(t.texts).toEqual(['3s.', '7s.']);
    t.speak(1, 0);
    await rest(); // the pause closes the first 7 s
    t.speak(2);
    await rest();
    expect(t.texts.at(-1)).toBe('7s. 3s.');
    expect(await t.live.finish()).toBe('7s. 3s.');
    expect(Math.max(...t.lengths)).toBeLessThan(8.1);
  });

  it('waits for the pauses where reading is slow', async () => {
    const t = setup(3);
    t.speak(3);
    void t.live.start();
    await rest();
    t.speak(4);
    await rest();
    await rest();
    expect(t.lengths).toEqual([3]); // once, to find out how slow it is
    t.speak(1, 0);
    await rest();
    expect(t.texts.at(-1)).toBe('7s.');
  });

  it('keeps a sentence whole across a pause, but not for ever', async () => {
    const t = setup(6, '');
    t.speak(7);
    t.speak(1, 0);
    void t.live.start();
    await rest();
    expect(t.texts.at(-1)).toBe('7s');
    t.speak(4, 0);
    await rest();
    expect(t.lengths).toHaveLength(1); // the same pause going on is not read again
    t.speak(5);
    t.speak(1, 0);
    await rest();
    expect(t.texts.at(-1)).toBe('17s'); // read from its beginning
    t.speak(3);
    expect(await t.live.finish()).toBe('17s 4s');
  });

  it('waits until there is something to hear', async () => {
    const t = setup(0.1);
    t.speak(3, 0);
    t.speak(1);
    void t.live.start();
    await rest();
    expect(t.texts).toEqual([]);
  });

  it('says nothing more once stopped', async () => {
    const t = setup(0.1);
    t.speak(3);
    void t.live.start();
    t.live.stop();
    await rest();
    expect(t.texts).toEqual([]);
  });
});
