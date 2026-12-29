import { expect, it } from 'vitest';
import { InOrder } from './inOrder.js';

it('shows no answer after one that was asked for later, nor one from before a change', () => {
  const reads = new InOrder();
  const [first, second, third] = [reads.ask(), reads.ask(), reads.ask()];
  // The third never comes. The second one is shown, and then the first is late.
  expect([second(), first()]).toEqual([true, false]);
  expect(third()).toBe(true);
  const before = reads.ask();
  reads.outdate();
  const after = reads.ask();
  expect([before(), after()]).toEqual([false, true]);
});
