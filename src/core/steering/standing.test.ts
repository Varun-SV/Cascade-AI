import { describe, expect, it } from 'vitest';
import { leftToSay, standing, type Said, type UpNext } from './standing.js';

const said = (status: Said['status'], more: Partial<Said> = {}): Said => ({ id: status, text: 'Use Rust', status, ...more });

describe('where a message to a run stands', () => {
  it.each([
    [said('sorting'), false, 'Reading it…'],
    [said('passed', { to: ['Backend'] }), false, 'Passed to “Backend”'],
    [said('passed'), false, 'Passed on'],
    [said('working', { to: ['Backend'] }), false, '“Backend” is working it in'],
    [said('working', { to: ['Backend', 'Docs'] }), false, '“Backend” and “Docs” are working it in'],
    [said('done', { to: ['Backend', 'Docs', 'Site', 'Tests'] }), true, 'Worked in by “Backend”, “Docs” and 2 more'],
    [said('done'), true, 'Worked in'],
    // Nobody said it is in, and the run is over: the answer is where to look.
    [said('working', { to: ['Backend'] }), true, 'Passed to “Backend”. Check the answer for it'],
    [said('done', { to: ['x'.repeat(80)] }), true, `Worked in by “${'x'.repeat(47)}…”`],
  ])('is said in plain words: %j', (s, over, words) => {
    expect(standing(s, over)).toBe(words);
  });

  it('is said of one that goes next too', () => {
    expect(standing(said('next'))).toBe('Goes next');
    expect(standing(said('next', { late: true }))).toBe('Goes next: it came too late for this answer');
  });
});

describe('what is still to go once a run is over', () => {
  const all: UpNext[] = [said('working', { id: 'a' }), said('next', { id: 'b' }), said('sorting', { id: 'c' }), { ...said('next', { id: 'd' }), waiting: 'asks' }];
  const steered = [said('done', { id: 'a' }), said('next', { id: 'b' }), said('next', { id: 'c', late: true })];

  it('is all that did not go into its answer, and goes by itself after one that ended well', () => {
    expect(leftToSay(all, steered, true).map((s) => [s.id, s.status, s.waiting, s.late])).toEqual([['b', 'next', 'goes', undefined], ['c', 'next', 'goes', true], ['d', 'next', 'asks', undefined]]);
  });

  it('waits for the user after one that was stopped, and is everything after one that failed', () => {
    expect(leftToSay(all, steered, false).map((s) => s.waiting)).toEqual(['asks', 'asks', 'asks']);
    expect(leftToSay(all, undefined, false).map((s) => s.id)).toEqual(['a', 'b', 'c', 'd']);
  });
});
