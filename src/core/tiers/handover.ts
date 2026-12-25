// ─────────────────────────────────────────────
//  Cascade AI — What a section is given of the sections it builds on
// ─────────────────────────────────────────────
//
//  A plan says that a section needs what another makes (`dependsOn`). The section waited for it, and
//  was then told nothing of it: where there were no files to read, its workers had the request and
//  their own part of the plan, and made up what had already been settled. Now its manager and its
//  workers are given that work.

import type { Handover, T2Result, T3Result } from '../../types.js';
import { hasAnswer, reasonForPerson } from './recovery.js';

/** Characters of earlier work a section is given, however many sections it builds on. */
export const MAX_HANDOVER_CHARS = 24_000;
/** Characters of all the work that the administrator's review reads. */
export const MAX_REVIEW_CHARS = 40_000;
/** And no more of a worker's context than this: a small local model needs room for the work itself. */
const CONTEXT_SHARE = 0.15;
const CHARS_PER_TOKEN = 4;

/** In place of work that was handed over, once its section was done again and nothing came of it. */
export const NO_LONGER = 'Nothing that can be used: this was done again since, and nothing came of it. What it said before no longer holds. Do not use or repeat its names and figures; say what is still open instead.';

/** The room there is for it, by the context window (in tokens) of the model that reads it. */
export const handoverRoom = (contextWindow = 0): number =>
  Math.min(MAX_HANDOVER_CHARS, contextWindow > 0 ? Math.floor(contextWindow * CHARS_PER_TOKEN * CONTEXT_SHARE) : MAX_HANDOVER_CHARS);

const textOf = (r: T3Result): string => (typeof r.output === 'string' ? r.output : JSON.stringify(r.output)).trim();

/** What the section's workers made. Work that did not pass its check is there too, and says so. */
function madeBy(result: T2Result): string {
  const parts = result.t3Results.filter((r) => hasAnswer(r) && textOf(r)).map((r) => (r.status === 'COMPLETED' ? textOf(r)
    : `[This part did not pass its check: ${r.issues.slice(0, 3).map(reasonForPerson).join('; ').slice(0, 300) || 'no reason recorded'}]\n${textOf(r)}`));
  // A failed section's summary is about its failure: nothing was made.
  return parts.join('\n\n') || (result.status === 'FAILED' ? '' : result.sectionSummary.trim());
}

/** The start and the end of the work, after its summary, which covers all of it. */
function shortened(summary: string, text: string, room: number): string {
  const first = summary && summary.length < room / 2 ? `In short: ${summary}\n\nThe work itself, cut:\n` : '';
  const left = Math.max(0, room - first.length - 60);
  const head = Math.ceil(left * 0.7);
  return `${first}${text.slice(0, head)}\n[… ${text.length - left} characters left out here …]\n${text.slice(text.length - (left - head))}`;
}

/** What each of these sections came to: short ones whole, and long ones sharing the room that is left. */
export function workOf(results: readonly T2Result[], room = MAX_HANDOVER_CHARS): string[] {
  const all = results.map((result) => ({ result, text: madeBy(result), shown: '' }));
  let left = room;
  [...all].sort((a, b) => a.text.length - b.text.length).forEach((one, i) => {
    const share = Math.floor(left / (all.length - i));
    one.shown = one.text.length <= share ? one.text : shortened(one.result.sectionSummary.trim(), one.text, share);
    left -= Math.min(share, one.shown.length);
  });
  return all.map(({ shown }) => shown);
}

/** The same, for a section that builds on them. */
export function handOver(results: readonly T2Result[], room?: number): Handover[] {
  const work = workOf(results, room);
  const named = new Map<string, number>();
  return results.map((r, i) => {
    // Told apart by name: its readers find what has changed by it.
    const nth = (named.get(r.sectionTitle) ?? 0) + 1;
    named.set(r.sectionTitle, nth);
    return { from: nth > 1 ? `${r.sectionTitle} (${nth})` : r.sectionTitle, output: work[i]! };
  }).filter(({ output }) => output);
}

/** The earlier work in a prompt, with what to do with it. '' when there is none. */
export function handoverBlock(handover: readonly Handover[] = [], use: string): string {
  if (!handover.length) return '';
  return `What the work this builds on came to. ${use}\n${handover.map(({ from, output }) => `<earlier_work from="${from.replace(/"/g, "'")}">\n${output}\n</earlier_work>`).join('\n')}\n`;
}
