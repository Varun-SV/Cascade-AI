// A run reports its real input/output split: the router counts both per tier,
// and the run result used to say 0 for each beside a non-zero total.
import { describe, expect, it } from 'vitest';
import { sumTiers } from './cascade.js';

describe('a run\'s token split', () => {
  it('adds every tier\'s count', () => {
    expect(sumTiers({ T1: 1200, T2: 300, T3: 45 })).toBe(1545);
  });
  it('is 0 for nothing, and ignores a count that is not a number', () => {
    expect(sumTiers(undefined)).toBe(0);
    expect(sumTiers({ T1: Number.NaN, T3: 10 })).toBe(10);
  });
});
