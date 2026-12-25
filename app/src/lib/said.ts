// What the user says to runs while they are going, in the desktop app: kept in its store, so it is the
// same in every view, and with its session, so it waits there while another one is on screen.

import { leftToSay, type Said, type UpNext } from '../../../src/core/steering/standing.js';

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
  if (act.type === 'began') return all.map(({ waiting, ...s }) => (waiting && s.sessionId === act.sessionId ? s : { ...s, ...(waiting ? { waiting } : {}) }));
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
