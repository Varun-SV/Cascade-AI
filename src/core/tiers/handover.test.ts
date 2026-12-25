import { describe, expect, it } from 'vitest';
import type { T2Result, T3Result } from '../../types.js';
import { MAX_HANDOVER_CHARS, MAX_REVIEW_CHARS, handOver, handoverBlock, handoverRoom, isCut, reviewRoom, workOf } from './handover.js';

const did = (output: string, more: Partial<T3Result> = {}): T3Result =>
  ({ subtaskId: 'x', status: 'COMPLETED', output, testResults: { checksRun: [], passed: [], failed: [] }, issues: [], peerSyncsUsed: [], correctionAttempts: 0, ...more });
const section = (sectionTitle: string, t3Results: T3Result[], sectionSummary = `About ${sectionTitle}`): T2Result =>
  ({ sectionId: sectionTitle, sectionTitle, status: 'COMPLETED', t3Results, sectionSummary, issues: [] });

describe('what a section is given of the ones it builds on', () => {
  it('is the work itself, by the name of its section', () => {
    expect(handOver([section('Menu', [did('Cold brew ₹220'), did('Filter coffee ₹90')]), section('Hours', [did('8 to 22')])]))
      .toEqual([{ from: 'Menu', output: 'Cold brew ₹220\n\nFilter coffee ₹90' }, { from: 'Hours', output: '8 to 22' }]);
  });

  it('says which part did not pass its check, and has nothing of one that made nothing', () => {
    const [menu] = handOver([section('Menu', [
      did('Cold brew ₹220'), did('A tea', { status: 'ESCALATED', issues: ['Check failed: completeness — The tea has no price.'] }),
      did('Dependency menu failed', { status: 'ESCALATED', blockedBy: 'menu', noDraft: true }),
    ])]);
    expect(menu!.output).toBe('Cold brew ₹220\n\n[This part did not pass its check: The tea has no price]\nA tea');
    expect(handOver([{ ...section('Menu', [did('No credit', { status: 'FAILED', noDraft: true })]), status: 'FAILED' }])).toEqual([]);
    // All there is of it, where no worker's words may leave it.
    expect(handOver([section('Menu', [], 'A menu of five drinks')])[0]!.output).toBe('A menu of five drinks');
  });

  it('fits its room: short work whole, and long work sharing the rest, its summary first and what is missing said', () => {
    const long = `START ${'x'.repeat(50_000)} END`;
    const given = handOver([section('Menu', [did(long)]), section('Hours', [did('8 to 22')]), section('Team', [did(long)])]);
    expect(given[1]!.output).toBe('8 to 22');
    expect(given.reduce((n, g) => n + g.output.length, 0)).toBeLessThanOrEqual(MAX_HANDOVER_CHARS);
    expect(given[0]!.output.length).toBeGreaterThan(11_000); // the room is used
    expect(given[0]!.output).toMatch(/^In short: About Menu\n\nThe work itself, cut:\nSTART x+\n\[… \d+ characters left out here …\]\nx+ END$/);
    const left = Number(/\[… (\d+) characters/.exec(given[0]!.output)![1]);
    expect(given[0]!.output.replace(/^[\s\S]*cut:\n/, '').replace(/\n\[….*…\]\n/, '')).toHaveLength(long.length - left);
  });

  it('leaves a small model room for the work itself', () => {
    expect([handoverRoom(8_000), handoverRoom(200_000), handoverRoom(undefined), handoverRoom(0)]).toEqual([4_800, MAX_HANDOVER_CHARS, MAX_HANDOVER_CHARS, MAX_HANDOVER_CHARS]);
  });

  it('has a name of its own for each, as its readers go by it to see what has changed', () => {
    expect(handOver([section('Menu', [did('a')]), section('Menu', [did('b')])]).map((h) => h.from)).toEqual(['Menu', 'Menu (2)']);
    // Also where one is called what another would be.
    expect(handOver([section('Menu', [did('a')]), section('Menu', [did('b')]), section('Menu (2)', [did('c')])]).map((h) => [h.from, h.output])).toEqual([['Menu', 'a'], ['Menu (3)', 'b'], ['Menu (2)', 'c']]);
  });

  it('is nothing in a prompt when there is none', () => {
    expect(handoverBlock(undefined, 'Use it.')).toBe('');
    expect(handoverBlock([{ from: 'The "big" menu', output: 'Cold brew' }], 'Use it.')).toBe('What the work this builds on came to. Use it.\n<earlier_work from="The \'big\' menu">\nCold brew\n</earlier_work>\n');
  });
});

describe('the work as the final review reads it', () => {
  const ASKED = 'A menu where cold brew has the price ₹220, and a team';
  const shown = (output: string) => workOf([section('Menu', [did(output)], 'Menu prepared.')], MAX_REVIEW_CHARS, ASKED)[0]!;

  it('has what was asked for from the middle of a long text, right or wrong', () => {
    const at = (price: string, glue = '') => shown(`${'A'.repeat(32_000)}${glue}Cold brew price: ₹${price}${glue}${'B'.repeat(32_000)}`);
    for (const glue of ['', ' ', '\n']) {
      expect(at('220', glue)).toContain('Cold brew price: ₹220');
      expect(at('290', glue)).toContain('Cold brew price: ₹290');
      expect(at('220', glue).length).toBeLessThanOrEqual(MAX_REVIEW_CHARS);
    }
    const prose = 'The basin turns once before the water goes on. '.repeat(1_600);
    const long = shown(`${prose}Cold brew price: ₹290. ${prose}`);
    expect(long).toMatch(/^In short: Menu prepared\.[\s\S]*characters left out here[\s\S]*Cold brew price: ₹290/);
    expect([isCut(long), isCut(shown('Cold brew price: ₹220'))]).toEqual([true, false]);
  });

  it('says of what shares nothing with it only that it was left out', () => {
    expect(shown('x '.repeat(40_000))).toMatch(/\n\[… \d+ characters left out here …\]\n/);
  });

  it('fits the model that reads it, beside the request and its own answer', () => {
    expect(reviewRoom(200_000, 3_000)).toBe(MAX_REVIEW_CHARS);
    expect(reviewRoom(undefined, 3_000)).toBe(MAX_REVIEW_CHARS);
    const small = reviewRoom(8_000, 3_000);
    expect(small).toBeGreaterThan(5_000);
    expect((small + 3_000) / 4 + 4_000).toBeLessThan(8_000);
    expect(reviewRoom(4_000, 3_000)).toBe(2_000); // never nothing
  });
});
