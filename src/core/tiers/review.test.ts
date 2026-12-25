// ─────────────────────────────────────────────
//  Cascade AI — review verdict parsing
// ─────────────────────────────────────────────

import { describe, expect, it } from 'vitest';
import { findingsWithin, finalReviewPrompt, parseReviewResponse, reviewStatusLine } from './review.js';

/** The shape the reviewer is asked for. */
const structured = `REJECTED
Summary: The output partly answers the request; four things are missing.
- Requested internet search is not evidenced || sections 1, 2, 4 || No sources cited and no findings quoted.
- One thesis where a range was asked for || all || Everything converges on a single control-plane pitch.
- No build-vs-buy comparison || Build vs buy, Risks || Directions are never pressure-tested against each other.
- Unrequested background included || section 5 ||`;

describe('a verdict is data, not a paragraph', () => {
  it('reads the summary and the gaps', () => {
    const v = parseReviewResponse(structured);
    expect(v.approved).toBe(false);
    expect(v.summary).toBe('The output partly answers the request; four things are missing.');
    expect(v.gaps).toHaveLength(4);
    expect(v.gaps[0]).toEqual({
      title: 'Requested internet search is not evidenced',
      sections: ['sections 1', '2', '4'],
      detail: 'No sources cited and no findings quoted.',
    });
  });

  it('treats "all" as no attribution rather than a section named all', () => {
    expect(parseReviewResponse(structured).gaps[1]!.sections).toBeUndefined();
  });

  it('omits detail when the reviewer left it empty', () => {
    expect(parseReviewResponse(structured).gaps[3]!.detail).toBeUndefined();
  });

  it('keeps a section title that contains "and" whole', () => {
    // Splitting on " and " invented two sections, neither of them in the plan.
    const v = parseReviewResponse('REJECTED\nSummary: s\n- gap || Research and Development ||');
    expect(v.gaps[0]!.sections).toEqual(['Research and Development']);
  });

  it('keeps a section title that merely starts with "All"', () => {
    // `/^all\b/` read this as the wildcard and dropped the attribution.
    const v = parseReviewResponse('REJECTED\nSummary: s\n- gap || All Hands Migration ||');
    expect(v.gaps[0]!.sections).toEqual(['All Hands Migration']);
  });

  it('still reads the bare wildcard as every section', () => {
    for (const raw of ['all', 'All', 'all sections', '-']) {
      const v = parseReviewResponse(`REJECTED\nSummary: s\n- gap || ${raw} ||`);
      expect(v.gaps[0]!.sections, raw).toBeUndefined();
    }
  });

  it('keeps a summary short enough for a status line', () => {
    // The whole point. This string is rendered unclamped by the web chat's
    // status button, so anything long here is a wall of text on screen.
    const v = parseReviewResponse(`REJECTED\nSummary: ${'word '.repeat(200)}\n- a gap || all ||`);
    expect(v.summary!.length).toBeLessThanOrEqual(121);
  });

  it('accepts numbered items, because models write those too', () => {
    const v = parseReviewResponse('REJECTED\nSummary: two missing\n1. first thing\n2. second thing');
    expect(v.gaps.map((g) => g.title)).toEqual(['first thing', 'second thing']);
  });

  it('recognises approval', () => {
    expect(parseReviewResponse('APPROVED').approved).toBe(true);
    expect(parseReviewResponse('  approved  \n').approved).toBe(true);
    expect(parseReviewResponse('APPROVED').gaps).toEqual([]);
  });
});

describe('when the reviewer answers in prose anyway', () => {
  // Some model, some day, will ignore the format. The fallback has to degrade
  // to a SHORT summary plus a gap — putting the paragraph in `summary` would
  // reproduce the exact bug this replaces.
  const prose = 'The outputs only partially satisfy the request. '
    + 'The user asked for an internet search and there is no evidence of one, no cited sources, '
    + 'and no concrete findings. The summaries also converge on a single thesis rather than offering '
    + 'a range of distinct product directions to compare.';

  it('does not put the paragraph on the status line', () => {
    const v = parseReviewResponse(`REJECTED: ${prose}`);
    expect(v.summary!.length).toBeLessThanOrEqual(121);
    expect(v.summary).toBe('The outputs only partially satisfy the request.');
  });

  it('keeps the rest as a gap rather than losing it', () => {
    const v = parseReviewResponse(`REJECTED: ${prose}`);
    expect(v.gaps).toHaveLength(1);
    expect(v.gaps[0]!.title).toContain('no cited sources');
  });

  it('still hands the correction prompt the full detail', () => {
    // The replan needs everything; only the STATUS line needs to be short.
    const v = parseReviewResponse(structured);
    expect(v.reason).toContain('No sources cited');
    expect(v.reason).toContain('Build vs buy');
    expect(v.reason!.split('\n')).toHaveLength(5);
  });
});

describe('a verdict given after what it looked for', () => {
  const looked = 'CHECK: a name → "Kothrud Kettle"\nCHECK: three posts → only two of them';

  it('is read from its own line, with what it looked for left out', () => {
    expect(parseReviewResponse(`${looked}\n\nAPPROVED`)).toEqual({ approved: true, gaps: [] });
    const v = parseReviewResponse(`${looked}\n\n**REJECTED**\nSummary: One post is missing.\n- The third post is missing || Posts || They asked for three.`);
    expect(v).toMatchObject({ approved: false, summary: 'One post is missing.', gaps: [{ title: 'The third post is missing', sections: ['Posts'], detail: 'They asked for three.' }] });
    expect(parseReviewResponse('Verdict: APPROVED').approved).toBe(true);
    // The word inside what it looked for is not the verdict.
    expect(parseReviewResponse('CHECK: the budget → approved by the board, but no figure\nREJECTED\n- No figure || all || x').approved).toBe(false);
  });

  it('is none when the reply holds none: no pass is spent on it, and it is not one that passed', () => {
    for (const raw of ['', '  \n', looked]) expect(parseReviewResponse(raw), raw).toEqual({ approved: true, unfinished: true, gaps: [] });
  });
});

describe('the final review', () => {
  it('is asked to look for each thing first, and told what is no fault', () => {
    const prompt = finalReviewPrompt('Three posts', '**Posts**\n<work>\nPost 1\n</work>');
    expect(prompt).toMatch(/<request>\nThree posts\n<\/request>[\s\S]*<made>\n\*\*Posts\*\*[\s\S]*Never reject for style[\s\S]*CHECK:[\s\S]*APPROVED[\s\S]*REJECTED/);
    expect(prompt).not.toContain('An earlier check');
  });

  it('checks after a fix what was found before it, not something else', () => {
    const prompt = finalReviewPrompt('Three posts', 'x', { earlier: [{ title: 'The third post is missing.', detail: 'They asked for three.' }, { title: 'A price differs.' }], more: '\nThe tests passed.' });
    expect(prompt).toMatch(/The tests passed\.\n\nAn earlier check found[\s\S]*1\. The third post is missing\. They asked for three\.\n2\. A price differs\.\nSee whether each of these is right now/);
  });
});

describe('a rejection with nothing in it', () => {
  // An empty or truncated response that got as far as REJECTED. This used to
  // produce approved:false with zero gaps and the summary "0 things are
  // missing" — the orchestrator spent a corrective pass on a reason that said
  // nothing, while the client read zero gaps as an approval and cleared the
  // card. Whatever it does, the two have to agree.
  it('is still a rejection, and still has something to show', () => {
    for (const raw of ['REJECTED', 'REJECTED:', 'REJECTED\n\n', 'REJECTED: \n']) {
      const v = parseReviewResponse(raw);
      expect(v.approved, raw).toBe(false);
      expect(v.gaps.length, raw).toBe(1);
      expect(v.summary, raw).toBeTruthy();
      expect(v.summary, raw).not.toContain('0 things');
    }
  });

  it('never reports a count it does not have', () => {
    const line = reviewStatusLine(parseReviewResponse('REJECTED'), 1, 2);
    expect(line).toContain('1 gap,');
    expect(line).not.toContain('0 gap');
  });
});

describe('the status line', () => {
  it('fits the tightest budget any surface imposes', () => {
    // The CLI truncates currentAction at 38 characters in the agent tree. This
    // will not fit that, but it must stay readable when it is cut — and it must
    // fit the 80-character status bar whole.
    const v = parseReviewResponse(structured);
    const line = reviewStatusLine(v, 1, 2);
    expect(line).toBe('The output partly answers the request; four things are… — 4 gaps, pass 1 of 2');
    expect(line.length).toBeLessThanOrEqual(80);
    // The summary leads, so the 38-character cut still says what is wrong.
    expect(line.slice(0, 38)).toContain('partly answers');
  });

  it('carries the summary, which is all three non-cloud surfaces get', () => {
    // Only cloud/web renders the structured verdict as a card. The CLI, the
    // local dashboard and the desktop drawer show currentAction alone, so a
    // line without the summary tells them the run is repeating but not why.
    const v = parseReviewResponse(structured);
    expect(reviewStatusLine(v, 1, 2)).toContain('partly answers the request');
  });

  it('still fits 80 characters at the widest counter', () => {
    const gaps = Array.from({ length: 12 }, (_, i) => `- gap ${i} || all ||`).join('\n');
    const v = parseReviewResponse(
      `REJECTED\nSummary: ${'x'.repeat(300)}\n${gaps}`,
    );
    const line = reviewStatusLine(v, 9, 9);
    expect(line).toContain('12 gaps, pass 9 of 9');
    expect(line.length).toBeLessThanOrEqual(80);
  });

  it('does not say "1 gaps"', () => {
    const v = parseReviewResponse('REJECTED\nSummary: one thing\n- a single gap || all ||');
    expect(reviewStatusLine(v, 2, 2)).toBe('one thing — 1 gap, pass 2 of 2');
  });

  it('falls back to the count when there is no summary to lead with', () => {
    expect(reviewStatusLine({ approved: false, gaps: [{ title: 'x' }, { title: 'y' }] }, 1, 3))
      .toBe('Review found 2 gaps — replanning, pass 1 of 3');
  });
});

describe('work that was too long to show whole', () => {
  it('leaves what the reviewer could not see open, neither right nor missing', () => {
    expect(finalReviewPrompt('x', 'y')).not.toMatch(/not shown|left out/);
    expect(finalReviewPrompt('x', 'y', { cut: true })).toMatch(/CHECK: <the thing> → not shown/);
    const said = 'CHECK: a name → "Kothrud Kettle"\nCHECK: the price of the cold brew → not shown\n- CHECK: opening hours -> Not shown.\n\nAPPROVED';
    expect(parseReviewResponse(said)).toEqual({ approved: true, gaps: [], unseen: ['the price of the cold brew', 'opening hours'] });
    expect(parseReviewResponse('CHECK: a name → "not shown on the sign"\nAPPROVED')).toEqual({ approved: true, gaps: [] });
  });

  // What a real one replied: "not shown", and then a rejection for just that.
  const head = 'CHECK: a long guide → "Staff guide"\nCHECK: the cold brew costs ₹220 → not shown\nCHECK: we close at 22:00 → not shown\n';

  it('is not turned down for that alone', () => {
    const only = `${head}REJECTED\nSummary: Missing the required cold brew price and closing time.\n- The cold brew price is missing || Guide || They asked for ₹220, and it is not in the shown work.\n- The closing time is missing || Guide || They asked that we close at 22:00.`;
    expect(parseReviewResponse(only)).toEqual({ approved: true, gaps: [], unseen: ['the cold brew costs ₹220', 'we close at 22:00'] });
    expect(parseReviewResponse(`${head}REJECTED\nSummary: The cold brew costs ₹220 and we close at 22:00 are both missing.`)).toMatchObject({ approved: true });
  });

  it('is not turned down for it when the reviewer says so of the whole as well', () => {
    for (const whole of ['"# Staff guide" and a very long repeated guide text, or not shown in full', '"Staff guide" and a long body, or not shown', '"Staff guide" and a long body, not fully verifiable from the shown text']) {
      const said = `CHECK: a long guide for the staff → ${whole}\nCHECK: cold brew costs ₹220 → not shown\nCHECK: we close at 22:00 → not shown\nREJECTED\nSummary: Both details are missing.\n- cold brew price || Guide || They asked for the cold brew to cost ₹220, but no cold brew price appears in the work.\n- closing time || Guide || They asked for the café to close at 22:00, but no closing time appears in the work.`;
      expect(parseReviewResponse(said), whole).toMatchObject({ approved: true, unseen: ['cold brew costs ₹220', 'we close at 22:00'] });
    }
  });

  it('never takes what is wrong for what was not seen, though they share a word', () => {
    const v = parseReviewResponse('CHECK: tea price → not shown\nCHECK: coffee price → "₹290" instead of the requested ₹220\nREJECTED\nSummary: The coffee price is wrong.\n- The coffee price is wrong || Menu || It says ₹290.');
    expect([v.approved, v.gaps.map((g) => g.title)]).toEqual([false, ['The coffee price is wrong']]);
    // One gap for all of it, and one that could be about either: both stand.
    expect(parseReviewResponse('CHECK: tea price → not shown\nCHECK: coffee price → "₹290" instead of ₹220\nREJECTED\nThe tea price is missing and coffee is wrong.').approved).toBe(false);
    expect(parseReviewResponse('CHECK: tea price → not shown\nCHECK: coffee price → "₹220"\nREJECTED\nSummary: A price is wrong.\n- A price is wrong || Menu ||').approved).toBe(false);
  });

  it('never loses a fault it saw because another one is named beside it', () => {
    const v = parseReviewResponse('CHECK: tea price → not shown\nCHECK: coffee amount → "₹290" instead of ₹220\nCHECK: logo → missing\nREJECTED\n- Price is wrong || Menu || ₹290 instead of ₹220\n- Logo is missing || Branding || No logo');
    expect(v.gaps.map((g) => g.title)).toEqual(['Price is wrong', 'Logo is missing']);
    // It says what is wrong in other words, and a gap that is left shares a word with it.
    const other = parseReviewResponse('CHECK: tea price → not shown\nCHECK: coffee amount → differs from the request\nCHECK: coffee logo → missing\nREJECTED\n- Price is wrong || Menu || Not as asked.\n- Coffee logo is missing || Branding ||');
    expect(other.gaps.map((g) => g.title)).toEqual(['Price is wrong', 'Coffee logo is missing']);
  });

  it('is turned down for what is wrong beside it, and only that', () => {
    const v = parseReviewResponse(`${head}CHECK: a list of staff → nobody is named\nREJECTED\nSummary: Price and staff list are missing.\n- The cold brew price is missing || Guide || ₹220 is not there.\n- The staff list is missing || Guide || Nobody is named.`);
    expect([v.approved, v.gaps.map((g) => g.title), v.summary]).toEqual([false, ['The staff list is missing'], 'The staff list is missing']);
    expect(v.reason).not.toContain('220');
  });
});

describe('what a review found, for a model with little room', () => {
  const right = Array.from({ length: 20 }, (_, i) => `CHECK: drink ${i} → "Drink ${i}, ₹${i}0"`);
  const wrong = ['CHECK: coffee price → "₹290" instead of ₹220', 'CHECK: closing time → not shown'];

  it('is all of it where it fits', () => {
    expect(findingsWithin([...right, ...wrong].join('\n'), 10_000)).toBe([...right, ...wrong].join('\n'));
  });

  it('is first what is wrong or was not shown, each whole, then as much of the rest as there is room for', () => {
    const kept = findingsWithin([...right, ...wrong].join('\n'), 400)!;
    expect(kept.length).toBeLessThanOrEqual(400);
    for (const line of wrong) expect(kept).toContain(line);
    expect(kept).toContain(right[0]);
    expect(kept).toMatch(/\(1\d more were found, and right\.\)$/);
  });

  it('is nothing when what is wrong does not fit: no verdict can be given without it', () => {
    expect(findingsWithin([...right, ...wrong].join('\n'), 60)).toBeNull();
  });
});
