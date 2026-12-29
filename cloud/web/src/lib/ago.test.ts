import { expect, it } from 'vitest';
import { ago } from './ago.js';

it('says when something was, in a word or two', () => {
  const at = (...of: [number, number, number, number, number]) => new Date(...of).getTime();
  const now = at(2026, 11, 29, 9, 30);
  expect([now + 5_000, now - 30_000, now - 5 * 60_000, at(2026, 11, 29, 6, 10), at(2026, 11, 28, 22, 0), at(2026, 11, 27, 12, 0), at(2026, 11, 20, 12, 0), at(2025, 4, 3, 12, 0)].map((t) => ago(t, now)))
    .toEqual(['now', 'now', '5m ago', '3h ago', 'Yesterday', 'Sun', '20 Dec', '3 May 2025']);
  // Just after midnight, "Yesterday" would be two hours ago.
  expect(ago(at(2026, 11, 28, 23, 0), at(2026, 11, 29, 1, 0))).toBe('2h ago');
});
