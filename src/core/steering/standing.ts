// What the user said to a run, as an app shows it: where each message stands, in words, and what is
// left of it when the run is over. One wording for the web app, the desktop app and the terminal.

import type { SteerUpdate } from './steering.js';

/** One message to a run. */
export type Said = SteerUpdate;

/** One that goes next. */
export interface UpNext extends Said {
  /** Its run is over. `goes`: by itself, once the chat is free. `asks`: when the user says so. */
  waiting?: 'goes' | 'asks';
}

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
    return last && last.status !== 'next' ? [] : [{ ...s, ...last, status: 'next', waiting: well ? 'goes' : 'asks' }];
  });
}
