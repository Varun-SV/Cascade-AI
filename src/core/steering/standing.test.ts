import { describe, expect, it } from 'vitest';
import { leftToSay, nextToGo, saidReducer, standing, type Said, type SaidState, type UpNext } from './standing.js';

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
    [said('noted'), true, 'Nothing to do for this one'],
    [said('answered', { answer: 'One worker is testing.' }), true, 'One worker is testing.'],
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
  it('never queues an answered question, even without a final transcript', () => {
    const update = said('answered', { answer: 'One worker is testing.' });
    expect(leftToSay([update], undefined, false)).toEqual([]);
    expect(leftToSay([update], [], true)).toEqual([]);
    expect(leftToSay([said('sorting', { id: update.id })], [update], true)).toEqual([]);
  });

  const all: UpNext[] = [said('working', { id: 'a' }), said('next', { id: 'b' }), said('sorting', { id: 'c' }), { ...said('next', { id: 'd' }), waiting: 'asks' }];
  const steered = [said('done', { id: 'a' }), said('next', { id: 'b' }), said('next', { id: 'c', late: true })];

  it('is all that did not go into its answer, and goes by itself after one that ended well', () => {
    expect(leftToSay(all, steered, true).map((s) => [s.id, s.status, s.waiting, s.late])).toEqual([['b', 'next', 'goes', undefined], ['c', 'next', 'goes', true], ['d', 'next', 'asks', undefined]]);
  });

  it('waits for the user after one that was stopped, and is everything after one that failed', () => {
    // Nothing came too late for an answer that was stopped.
    expect(leftToSay(all, steered, false).map((s) => [s.waiting, s.late])).toEqual([['asks', undefined], ['asks', undefined], ['asks', undefined]]);
    expect(leftToSay([...all, said('noted', { id: 'e' })], undefined, false).map((s) => s.id)).toEqual(['a', 'b', 'c', 'd']);
  });
});

const at = (s: SaidState) => s.map((x) => [x.id, x.sessionId, x.status, x.waiting]);
const run = (...acts: Parameters<typeof saidReducer>[1][]) => acts.reduce(saidReducer, [] as SaidState);

describe('what was said, across runs', () => {
  it('stands as the run says, by its name', () => {
    const s = run(
      { type: 'say', said: { id: 'a', text: 'Use Rust', status: 'sorting', sessionId: 's1' } },
      { type: 'stands', said: { id: 'a', text: 'Use Rust', status: 'working', to: ['Backend'], sessionId: 's1' } },
      { type: 'stands', said: { id: 'b', text: 'From another window', status: 'passed', sessionId: 's1' } },
    );
    expect(at(s)).toEqual([['a', 's1', 'working', undefined], ['b', 's1', 'passed', undefined]]);
  });

  it('leaves what goes next when its run is over, and nothing of other sessions is touched', () => {
    const s = run(
      { type: 'say', said: { id: 'a', text: 'x', status: 'working', sessionId: 's1' } },
      { type: 'say', said: { id: 'b', text: 'y', status: 'next', sessionId: 's1' } },
      { type: 'say', said: { id: 'c', text: 'z', status: 'sorting', sessionId: 's2' } },
      { type: 'over', sessionId: 's1', steered: [{ id: 'a', text: 'x', status: 'done' }, { id: 'b', text: 'y', status: 'next' }], well: true },
    );
    expect(at(s)).toEqual([['b', 's1', 'next', 'goes'], ['c', 's2', 'sorting', undefined]]);
    // Its run is over: a last word that arrives late changes nothing.
    expect(at(saidReducer(s, { type: 'stands', said: { id: 'b', text: 'y', status: 'working', sessionId: 's1' } }))).toEqual(at(s));
    expect(at(saidReducer(s, { type: 'gone', id: 'b' }))).toEqual([['c', 's2', 'sorting', undefined]]);
  });

  it('says which goes now: the first waiting one of the session on screen, when nothing is running', () => {
    const s = run(
      { type: 'say', said: { id: 'b', text: 'y', status: 'next', sessionId: 's1' } }, { type: 'say', said: { id: 'd', text: 'w', status: 'next', sessionId: 's1' } },
      { type: 'over', sessionId: 's1', steered: undefined, well: true },
    );
    expect(nextToGo(s, 's1', false)?.id).toBe('b');
    expect(nextToGo(s, 's1', true)).toBeUndefined();
    expect(nextToGo(s, 's2', false)).toBeUndefined();
    const stopped = run({ type: 'say', said: { id: 'b', text: 'y', status: 'next', sessionId: 's1' } }, { type: 'over', sessionId: 's1', steered: undefined, well: false });
    expect(nextToGo(stopped, 's1', false)).toBeUndefined();
  });

  it('never sends by itself what a stopped run left, also not after a later one', () => {
    const s = run(
      { type: 'say', said: { id: 'b', text: 'y', status: 'next', sessionId: 's1' } }, { type: 'over', sessionId: 's1', steered: undefined, well: false },
      { type: 'began', sessionId: 's1' }, { type: 'say', said: { id: 'd', text: 'w', status: 'next', sessionId: 's1' } }, { type: 'over', sessionId: 's1', steered: [], well: true },
    );
    expect(at(s)).toEqual([['b', 's1', 'next', 'asks'], ['d', 's1', 'next', 'goes']]);
  });

  it('keeps the rest behind the run that takes the first one\'s place', () => {
    const s = run(
      { type: 'say', said: { id: 'b', text: 'y', status: 'next', sessionId: 's1' } }, { type: 'say', said: { id: 'd', text: 'w', status: 'next', sessionId: 's1' } },
      { type: 'over', sessionId: 's1', steered: undefined, well: true }, { type: 'gone', id: 'b' }, { type: 'began', sessionId: 's1' },
    );
    expect(at(s)).toEqual([['d', 's1', 'next', undefined]]);
    expect(nextToGo(saidReducer(s, { type: 'over', sessionId: 's1', steered: [], well: true }), 's1', false)?.id).toBe('d');
  });
});
