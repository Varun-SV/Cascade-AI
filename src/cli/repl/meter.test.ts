import { describe, expect, it } from 'vitest';
import { meterBar } from './meter.js';

describe('the bar of a limit', () => {
  it.each([[0, '░░░░░░░░░░'], [84, '████████░░'], [100, '██████████'], [130, '██████████'], [-5, '░░░░░░░░░░']])('at %d%%', (pct, bar) => {
    expect(meterBar(pct, 10)).toBe(bar);
  });
});
