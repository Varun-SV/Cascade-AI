import { describe, expect, it } from 'vitest';
import type { UpNext } from '../../../core/steering/standing.js';
import { saidLines } from './SaidLines.js';

const said = (id: string, status: UpNext['status'], more: Partial<UpNext> = {}): UpNext => ({ id, text: `Say ${id}`, status, ...more });
const lines = (all: UpNext[]) => saidLines(all).map((l) => `${l.lead}${l.text}${l.note ? ` · ${l.note}` : ''}`);

describe('what was typed during a run, above the prompt', () => {
  it('leaves the full status reply in the transcript and the live lines for changes and queued tasks', () => {
    expect(lines([said('a', 'next'), said('b', 'answered', { answer: 'Checking the tests.' })])).toEqual(['Up next  Say a']);
  });

  it('says where each change stands, then what comes next', () => {
    expect(lines([said('a', 'working', { to: ['Backend'] }), said('b', 'next'), said('c', 'sorting'), said('d', 'next', { late: true })])).toEqual([
      '↳ Say a · “Backend” is working it in', '↳ Say c · Reading it…', 'Up next  Say b', '         Say d · came too late for this answer',
    ]);
  });

  it('says that there is nothing to do for a thank-you', () => {
    expect(lines([said('a', 'noted', { text: 'thanks!' })])).toEqual(['↳ thanks! · Nothing to do for this one']);
  });

  it('says how to get back one that waits for you', () => {
    expect(lines([said('a', 'next', { waiting: 'asks' }), said('b', 'next', { waiting: 'asks' })])).toEqual(['Up next  Say a · Esc to edit or send it', '         Say b']);
  });

  it('stays short: one line each, and the latest or the first few', () => {
    const many = [...['1', '2', '3', '4', '5'].map((i) => said(i, 'done')), ...['6', '7', '8', '9', '10'].map((i) => said(i, 'next'))];
    expect(lines(many)).toEqual(['↳ Say 3 · Worked in', '↳ Say 4 · Worked in', '↳ Say 5 · Worked in', 'Up next  Say 6', '         Say 7', '         Say 8', '         and 2 more']);
    expect(lines([said('a', 'sorting', { text: `${'long '.repeat(30)}\nsecond line` })])[0]!.length).toBeLessThan(90);
    expect(lines([said('a', 'sorting', { text: 'one\ntwo' })])[0]).toBe('↳ one two · Reading it…');
  });
});
