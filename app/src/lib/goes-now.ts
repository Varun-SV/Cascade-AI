import { nextToGo, type SaidHere } from '@cascade/steering';
import type { AppState } from '../store/index.js';

/**
 * What waited for a run and goes now by itself, in the session on screen. Not while that one is
 * still being opened: its messages are not there yet, and a run would begin in the one shown before.
 */
export const goesNow = ({ said, sessionId, activeSessionId, runActive }: Pick<AppState, 'said' | 'sessionId' | 'activeSessionId' | 'runActive'>): SaidHere | undefined =>
  (activeSessionId && activeSessionId !== sessionId ? undefined : nextToGo(said, sessionId, runActive));
