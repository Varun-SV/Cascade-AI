// What the user said to a run, as an app shows it: where each message stands, in words, and what is
// left of it when the run is over. One wording for the web app, the desktop app and the terminal.

import type { SteerUpdate } from './steering.js';

export { withLatest } from '../run-progress.js'; // for the same apps: what a run has done, after a gap

/** One message to a run. */
export type Said = SteerUpdate;

/** One that goes next. */
export interface UpNext extends Said {
  /** Its run is over. `goes`: by itself, once the chat is free. `asks`: when the user says so. */
  waiting?: 'goes' | 'asks';
  /** A run it was said to was stopped or failed: from then on only the user sends it. */
  asks?: boolean;
}

/** Whether the run it was said to took it in, as a change: then it is part of what was asked for there. */
export const tookIn = (s: Said): boolean => s.status === 'passed' || s.status === 'working' || s.status === 'done';

const MAX_NAME = 47;
const quoted = (title: string): string => `“${title.length > MAX_NAME ? `${title.slice(0, MAX_NAME).trimEnd()}…` : title}”`;
function names(to: readonly string[]): string {
  const all = to.map(quoted);
  return all.length > 2 ? `${all.slice(0, 2).join(', ')} and ${all.length - 2} more` : all.join(' and ');
}

/** Where a message stands, in words. `over`: the run it was said to has ended. */
export function standing(s: Said, over = false): string {
  const who = s.to?.length ? names(s.to) : '';
  if (s.status === 'next') return s.late ? 'Goes next: it came too late for this answer' : 'Goes next';
  if (s.status === 'sorting') return 'Reading it…';
  if (s.status === 'answered') return s.answer ?? 'Progress update';
  if (s.status === 'noted') return 'Nothing to do for this one';
  if (s.status === 'done') return who ? `Worked in by ${who}` : 'Worked in';
  if (over) return `${who ? `Passed to ${who}` : 'Passed on'}. Check the answer for it`;
  if (s.status === 'working') return who ? `${who} ${s.to!.length > 1 ? 'are' : 'is'} working it in` : 'Being worked in';
  return who ? `Passed to ${who}` : 'Passed on';
}

/**
 * What is still to go once a run is over: `steered` is what became of each message, by the run's own
 * last word. What went into the answer is shown with that. After a run that ended `well` the next
 * goes by itself; after one that was stopped or failed it waits for the user.
 */
export function leftToSay<T extends UpNext>(said: readonly T[], steered: readonly Said[] | undefined, well: boolean): T[] {
  return said.flatMap((s) => {
    if (s.waiting) return [s];
    const last = steered?.find((x) => x.id === s.id);
    if (last ? last.status !== 'next' : s.status === 'noted' || s.status === 'answered') return [];
    return [{ ...s, ...last, status: 'next', late: well ? last?.late : undefined, waiting: well && !s.asks ? 'goes' : 'asks' }];
  });
}

// ── What was said, across runs (the desktop app's store, the terminal) ──
// Kept with its session, so what waits there waits while another one is on screen.

export interface SaidHere extends UpNext { sessionId: string }
export type SaidState = SaidHere[];

export type SaidAction =
  | { type: 'say'; said: SaidHere }
  /** How one stands, by its run's word. */
  | { type: 'stands'; said: Said & { sessionId: string } }
  /** Taken back, or sent. */
  | { type: 'gone'; id: string }
  /** A run has ended. `steered`: what became of each, by its own last word. */
  | { type: 'over'; sessionId: string; steered: readonly Said[] | undefined; well: boolean }
  /** A run has begun: what still waits in its session waits for this one now. */
  | { type: 'began'; sessionId: string };

export function saidReducer(all: SaidState, act: SaidAction): SaidState {
  if (act.type === 'say') return [...all, act.said];
  if (act.type === 'gone') return all.filter((s) => s.id !== act.id);
  if (act.type === 'began') return all.map((s) => (s.waiting && s.sessionId === act.sessionId ? { ...s, waiting: undefined, asks: s.waiting === 'asks' } : s));
  if (act.type === 'over') {
    const left = leftToSay(all.filter((s) => s.sessionId === act.sessionId), act.steered, act.well);
    return all.flatMap((s) => (s.sessionId === act.sessionId ? left.filter((l) => l.id === s.id) : [s]));
  }
  // Said in another window of the app: shown here too.
  if (!all.some((s) => s.id === act.said.id)) return [...all, act.said];
  return all.map((s) => (s.id === act.said.id && !s.waiting ? { ...s, ...act.said } : s));
}

/** The one that goes now by itself: the first waiting in the session on screen, when nothing is running. */
export function nextToGo(all: SaidState, sessionId: string | null | undefined, running: boolean): SaidHere | undefined {
  const first = running ? undefined : all.find((s) => s.sessionId === sessionId);
  return first?.waiting === 'goes' ? first : undefined;
}
