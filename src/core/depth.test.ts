import { describe, expect, it } from 'vitest';
import { RUN_DEPTHS, depthForTier, depthLabel, parseDepth, tierForDepth } from './depth.js';

describe('depth', () => {
  it('names each stored tier for what it does, and back', () => {
    expect(RUN_DEPTHS.map((d) => [d.depth, d.tier])).toEqual([
      ['auto', 'auto'], ['quick', 'T3'], ['standard', 'T2'], ['thorough', 'T1'],
    ]);
    for (const d of RUN_DEPTHS) expect(depthForTier(tierForDepth(d.depth))).toBe(d.depth);
  });

  it('reads an unknown or missing tier as Auto', () => {
    expect(depthForTier(undefined)).toBe('auto');
    expect(depthForTier('T9')).toBe('auto');
  });

  it('takes a depth in any case, or the tier it is stored as', () => {
    expect(parseDepth('Thorough')).toBe('thorough');
    expect(parseDepth(' QUICK ')).toBe('quick');
    expect(parseDepth('t2')).toBe('standard');
    expect(parseDepth('T1')).toBe('thorough');
    expect(parseDepth('deep')).toBeUndefined();
    expect(parseDepth('')).toBeUndefined();
    expect(parseDepth(undefined)).toBeUndefined();
  });

  it('has a label for the decision trail', () => {
    expect(depthLabel('standard')).toBe('Standard');
  });
});
