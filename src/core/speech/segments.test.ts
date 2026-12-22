import { describe, expect, it } from 'vitest';
import { SAMPLE_RATE } from './features.js';
import { isSilent, splitAtPauses } from './segments.js';

/** A tone, quiet (but not silent) in the given stretches of seconds. */
function speech(seconds: number, pauses: Array<[number, number]>): Float32Array {
  return Float32Array.from({ length: seconds * SAMPLE_RATE }, (_, i) => {
    const t = i / SAMPLE_RATE;
    return (pauses.some(([a, b]) => t >= a && t < b) ? 0.002 : 0.3) * Math.sin(2 * Math.PI * 220 * t);
  });
}

describe('splitAtPauses', () => {
  it('leaves a short recording whole', () => {
    expect(splitAtPauses(speech(29, []))).toHaveLength(1);
  });

  it('cuts inside the pauses, and loses nothing', () => {
    const samples = speech(70, [[24, 25], [50, 51]]);
    const pieces = splitAtPauses(samples);
    expect(pieces).toHaveLength(3);
    const cuts = [pieces[0]!.length / SAMPLE_RATE, (pieces[0]!.length + pieces[1]!.length) / SAMPLE_RATE];
    expect(cuts[0]).toBeGreaterThan(24);
    expect(cuts[0]).toBeLessThan(25);
    expect(cuts[1]).toBeGreaterThan(50);
    expect(cuts[1]).toBeLessThan(51);
    expect(pieces.reduce((n, p) => n + p.length, 0)).toBe(samples.length);
  });

  it('keeps every piece within the limit when nobody pauses', () => {
    for (const piece of splitAtPauses(speech(100, []))) expect(piece.length).toBeLessThanOrEqual(30 * SAMPLE_RATE);
  });
});

describe('isSilent', () => {
  it('is true for a muted microphone and false once anything is said', () => {
    expect(isSilent(new Float32Array(SAMPLE_RATE))).toBe(true);
    const quiet = new Float32Array(SAMPLE_RATE);
    quiet.set(speech(1, []).subarray(0, 1600), 8000);
    expect(isSilent(quiet)).toBe(false);
  });
});
