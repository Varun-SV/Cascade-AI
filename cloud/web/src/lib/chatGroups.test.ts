import { describe, it, expect } from 'vitest';
import { groupByDay } from './chatGroups.js';

describe('groupByDay', () => {
  const now = new Date(2026, 11, 9, 14, 0).getTime();
  const at = (d: number, h: number) => new Date(2026, 11, d, h, 0).getTime();

  it('puts chats under the day they were last used, keeping their order', () => {
    const groups = groupByDay([
      { id: 'a', updatedAt: at(9, 13) },
      { id: 'b', updatedAt: at(9, 0) },
      { id: 'c', updatedAt: at(8, 23) },
      { id: 'd', updatedAt: at(4, 12) },
      { id: 'e', updatedAt: at(1, 12) },
    ], now);
    expect(groups.map((g) => [g.label, g.items.map((i) => i.id)])).toEqual([
      ['Today', ['a', 'b']],
      ['Yesterday', ['c']],
      ['Previous 7 days', ['d']],
      ['Earlier', ['e']],
    ]);
  });

  it('leaves out empty groups and files a chat with no time under Earlier', () => {
    expect(groupByDay([{ id: 'x' }, { id: 'y', updatedAt: Number.NaN }], now)).toEqual([
      { label: 'Earlier', items: [{ id: 'x' }, { id: 'y', updatedAt: Number.NaN }] },
    ]);
    expect(groupByDay([], now)).toEqual([]);
  });
});
