import { nextToGo, type SaidHere } from '@cascade/steering';
import type { AppState } from '../store/index.js';

type Shown = Pick<AppState, 'sessionId' | 'activeSessionId' | 'opening'>;

/**
 * Another chat is on its way: its folder is being opened, or its messages are not there yet. Nothing is
 * sent until both are, or it would go to the chat before it, and that would work in the folder of this one.
 */
export const isOpening = ({ sessionId, activeSessionId, opening }: Shown): boolean => opening || (!!activeSessionId && activeSessionId !== sessionId);

/** What waited for a run and goes now by itself, in the session on screen. */
export const goesNow = ({ said, runActive, ...shown }: Pick<AppState, 'said' | 'runActive'> & Shown): SaidHere | undefined =>
  (isOpening(shown) ? undefined : nextToGo(said, shown.sessionId, runActive));
