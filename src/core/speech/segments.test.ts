import { describe, expect, it } from 'vitest';
import { SAMPLE_RATE } from './features.js';
import { isSilent, pauseToCutAt, splitAtPauses } from './segments.js';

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

describe('pauseToCutAt', () => {
  it('leaves a piece open while someone is speaking, and when it is short', () => {
    expect(pauseToCutAt(speech(12, []))).toBe(0);
    expect(pauseToCutAt(speech(12, [[8, 8.3]]))).toBe(0); // a breath
    expect(pauseToCutAt(speech(4, [[3, 4]]))).toBe(0);
  });

  it('closes it inside the last real pause', () => {
    const at = pauseToCutAt(speech(12, [[6, 7], [9, 10]])) / SAMPLE_RATE;
    expect(at).toBeGreaterThan(9);
    expect(at).toBeLessThan(10);
  });

  it('stays at the same place while the pause goes on', () => {
    const at = pauseToCutAt(speech(12, [[8, 12]]));
    expect(pauseToCutAt(speech(10, [[8, 12]]))).toBe(at);
    expect(at / SAMPLE_RATE).toBeGreaterThan(8);
  });

  it('closes it all the same when nobody ever pauses', () => {
    const at = pauseToCutAt(speech(31, [])) / SAMPLE_RATE;
    expect(at).toBeGreaterThan(15);
    expect(at).toBeLessThanOrEqual(30);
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
