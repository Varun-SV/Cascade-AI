import { describe, expect, it } from 'vitest';
import { nextToGo, saidReducer, type SaidState } from './said.js';

const at = (s: SaidState) => s.map((x) => [x.id, x.sessionId, x.status, x.waiting]);
const run = (...acts: Parameters<typeof saidReducer>[1][]) => acts.reduce(saidReducer, [] as SaidState);

describe('what the user says to a run, in the desktop app', () => {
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

  it('keeps the rest behind the run that takes the first one\'s place', () => {
    const s = run(
      { type: 'say', said: { id: 'b', text: 'y', status: 'next', sessionId: 's1' } }, { type: 'say', said: { id: 'd', text: 'w', status: 'next', sessionId: 's1' } },
      { type: 'over', sessionId: 's1', steered: undefined, well: true }, { type: 'gone', id: 'b' }, { type: 'began', sessionId: 's1' },
    );
    expect(at(s)).toEqual([['d', 's1', 'next', undefined]]);
    expect(nextToGo(saidReducer(s, { type: 'over', sessionId: 's1', steered: [], well: true }), 's1', false)?.id).toBe('d');
  });
});
