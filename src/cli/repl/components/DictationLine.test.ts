import { expect, it } from 'vitest';
import { wave } from './DictationLine.js';

it('draws the latest sound as bars', () => {
  expect(wave([...new Array(30).fill(1), 0, 0.5, 1])).toBe(`${'█'.repeat(13)}▁▅█`);
});
