// ─────────────────────────────────────────────
//  Cascade AI — What a section is given of the sections it builds on
// ─────────────────────────────────────────────
//
//  A plan says that a section needs what another makes (`dependsOn`). The section waited for it, and
//  was then told nothing of it: where there were no files to read, its workers had the request and
//  their own part of the plan, and made up what had already been settled. Now its manager and its
//  workers are given that work.

import type { Handover, T2Result, T3Result } from '../../types.js';
import { findPassages } from './integrity.js';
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

/** What the final review may answer with, in tokens. */
export const REVIEW_TOKENS = 4_000;

/** Characters a model can be sent, by its context window, beside an answer of `answer` tokens. */
export const promptRoom = (contextWindow = 0, answer = 0): number =>
  contextWindow > 0 ? Math.max(0, Math.floor((contextWindow - answer - 300) * CHARS_PER_TOKEN * 0.9)) : Number.POSITIVE_INFINITY;

/** The room for the work in the final review, by the context window of its model, beside `other` characters of prompt. */
export const reviewRoom = (contextWindow = 0, other = 0): number =>
  Math.max(2_000, Math.min(MAX_REVIEW_CHARS, promptRoom(contextWindow, REVIEW_TOKENS) - other));

const textOf = (r: T3Result): string => (typeof r.output === 'string' ? r.output : JSON.stringify(r.output)).trim();

/** What the section's workers made, one by one. Work that did not pass its check is there too, and says so. */
export function piecesOf(result: T2Result, note: (piece: T3Result) => string = () => ''): string[] {
  return result.t3Results.filter((r) => hasAnswer(r) && textOf(r)).map((r) => note(r) + (r.status === 'COMPLETED' ? textOf(r)
    : `[This part did not pass its check: ${r.issues.slice(0, 3).map(reasonForPerson).join('; ').slice(0, 300) || 'no reason recorded'}]\n${textOf(r)}`));
}

function madeBy(result: T2Result): string {
  const parts = piecesOf(result);
  // A failed section's summary is about its failure: nothing was made.
  return parts.join('\n\n') || (result.status === 'FAILED' ? '' : result.sectionSummary.trim());
}

/** Whether a work is shown with a part left out. */
export const isCut = (shown: string): boolean => /\n\[… \d+ characters left out here/.test(shown);

/** Characters around a passage that are shown with it: a figure stands beside its word. */
const AROUND = 120;

/** What `text` says about this, in passages of it that share its words and figures. */
function excerpts(text: string, about: string, room: number): string[] {
  const flat = text.replace(/\s+/g, ' ');
  const spans: Array<{ start: number; end: number }> = [];
  for (const { start, end } of findPassages([{ label: '', text: flat }], about, room / 2)) {
    const [from, to] = [Math.max(0, start - AROUND), Math.min(flat.length, end + AROUND)];
    const last = spans.at(-1);
    if (last && from <= last.end) last.end = to; else spans.push({ start: from, end: to });
  }
  let left = room;
  return spans.map(({ start, end }) => flat.slice(start, end)).filter((t) => (left -= t.length + 3) >= 0);
}

/**
 * The start and the end of the work, after its summary, which covers all of it. With `about`, also
 * what is said of that in between: where the middle was only left out, nobody could tell a right
 * price in it from a wrong one.
 */
function shortened(summary: string, text: string, room: number, about = ''): string {
  const first = summary && summary.length < room / 2 ? `In short: ${summary}\n\nThe work itself, cut:\n` : '';
  const all = Math.max(0, room - first.length - 160);
  const cut = (left: number) => { const head = Math.ceil(left * 0.7); return { head, tail: left - head, middle: text.slice(head, text.length - (left - head)) }; };
  const found = about ? excerpts(cut(Math.floor(all * 0.7)).middle, about, Math.floor(all * 0.3)) : [];
  const { head, tail, middle } = cut(found.length ? Math.floor(all * 0.7) : all);
  const what = found.length ? `, but for these places, which have words of what was asked for:\n${found.map((t) => `"${t}"`).join('\n')}\n` : ' ';
  return `${first}${text.slice(0, head)}\n[… ${middle.length} characters left out here${what}…]\n${text.slice(text.length - tail)}`;
}

/** What each of these sections came to: short ones whole, and long ones sharing the room that is left. */
export function workOf(results: readonly T2Result[], room = MAX_HANDOVER_CHARS, about = ''): string[] {
  const all = results.map((result) => ({ result, text: madeBy(result), shown: '' }));
  let left = room;
  [...all].sort((a, b) => a.text.length - b.text.length).forEach((one, i) => {
    const share = Math.floor(left / (all.length - i));
    one.shown = one.text.length <= share ? one.text : shortened(one.result.sectionSummary.trim(), one.text, share, about);
    left -= Math.min(share, one.shown.length);
  });
  return all.map(({ shown }) => shown);
}

/** What was handed over, for a reader with less room: a manager plans with a model of its own. */
export function withinRoom(handover: readonly Handover[] = [], room: number): Handover[] {
  const all = handover.map((h) => ({ ...h }));
  let left = room;
  [...all].sort((a, b) => a.output.length - b.output.length).forEach((one, i) => {
    const share = Math.floor(left / (all.length - i));
    if (one.output.length > share) one.output = shortened('', one.output, share);
    left -= Math.min(share, one.output.length);
  });
  return all;
}

/** The same, for a section that builds on them. */
export function handOver(results: readonly T2Result[], room?: number): Handover[] {
  const work = workOf(results, room);
  // Told apart by name: its readers find what has changed by it.
  const taken = new Set(results.map((r) => r.sectionTitle));
  const first = new Set<string>();
  return results.map((r, i) => {
    let from = r.sectionTitle;
    if (first.has(from)) for (let n = 2; taken.has(from); n++) from = `${r.sectionTitle} (${n})`;
    first.add(from);
    taken.add(from);
    return { from, output: work[i]! };
  }).filter(({ output }) => output);
}

/** The earlier work in a prompt, with what to do with it. '' when there is none. */
export function handoverBlock(handover: readonly Handover[] = [], use: string): string {
  if (!handover.length) return '';
  return `What the work this builds on came to. ${use}\n${handover.map(({ from, output }) => `<earlier_work from="${from.replace(/"/g, "'")}">\n${output}\n</earlier_work>`).join('\n')}\n`;
}
