// The Back button on a phone, and the swipe that does the same. What opens over something else (a chat over the
// list of them, a sheet over a chat) is a step: Back closes the one on top, and leaves Cascade only when there
// is none. Without this it left at once, from wherever one was.
//
// What is open decides, and the browser's history is brought in line with it after every change. So it holds as
// many steps as are open, also where a sheet closes in the same moment as the window it leads to opens.

import { useEffect, useRef } from 'react';

interface Step { close: () => void; level: number }
const steps: Step[] = [];
let on = false;
/** We are going back ourselves, for something that was closed by its own button. */
let going: ReturnType<typeof setTimeout> | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;

/** How many steps the history has at the place it is at. A page that is loaded again starts with those it had. */
function held(): number {
  const n = (window.history.state as { steps?: unknown } | null)?.steps;
  return typeof n === 'number' ? n : 0;
}

/** At once: Back may be pressed in the next moment. */
function forward(): void {
  if (going !== undefined || !on) return;
  for (let n = held() + 1; n <= steps.length; n++) window.history.pushState({ ...(window.history.state as object | null), steps: n }, '');
}
/** Only once whatever closes and opens in this moment has done so. */
function backward(): void {
  if (going !== undefined) return;
  const over = held() - (on ? steps.length : 0);
  if (over <= 0) { forward(); return; }
  // The browser says when it is there (popstate); should it never, the next change is not to wait for it.
  going = setTimeout(() => { going = undefined; }, 1_000);
  window.history.go(-over);
}
const soon = (): void => { clearTimeout(timer); timer = setTimeout(backward, 0); };

function onBack(): void {
  if (going !== undefined) {
    clearTimeout(going);
    going = undefined;
  } else if (on) {
    for (const step of steps.slice(held()).reverse()) step.close();
  }
  soon(); // one that did not close has its step again
}

/** What lies over what, where that is not the order in which things were opened: a screen that turns makes its pages while a window is open. */
export const LEVEL = { page: 0, chat: 1, window: 2 } as const;

/** While `open`, Back calls `close`. */
export function useBackStep(open: boolean, close: () => void, level: number = LEVEL.window): void {
  const latest = useRef(close);
  latest.current = close;
  useEffect(() => {
    if (!open) return;
    const step: Step = { close: () => latest.current(), level };
    let at = steps.length;
    while (at > 0 && steps[at - 1]!.level > level) at--;
    steps.splice(at, 0, step);
    forward();
    soon();
    return () => { steps.splice(steps.indexOf(step), 1); soon(); };
  }, [open, level]);
}

let listening = false;

/** Where Back works like that: on a phone. On a wide screen everything is beside everything else. */
export function useBackButton(enabled: boolean): void {
  const opened = useRef(false);
  useEffect(() => {
    // For good: when the chat app goes (somebody signs out), its steps still have to be gone back.
    if (!listening) window.addEventListener('popstate', onBack);
    listening = true;
    let begin: ReturnType<typeof setTimeout> | undefined;
    const start = (): void => { opened.current = true; on = enabled; forward(); soon(); };
    // As the page opens, not before it has tidied its address (a link to a chat, the way back from a sign-in):
    // that belongs to the place before the first step, or Back would lead to it.
    if (opened.current) start(); else begin = setTimeout(start, 0);
    return () => { clearTimeout(begin); on = false; soon(); };
  }, [enabled]);
}
