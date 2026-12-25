// ─────────────────────────────────────────────
//  Cascade AI — Following a text while it is written
// ─────────────────────────────────────────────
//
//  The view stays at the end of what is being written for as long as the reader is there. Any move
//  up lets go at once, so they can read while more is written below, and being back at the end takes
//  it up again. Scrolling to the end on every word, wherever the reader was, made that impossible.

import { type RefObject, useEffect, useRef, useState } from 'react';

/** Within this many pixels of the end, a reader scrolling down is taken to want to be there. */
const NEAR = 32;
/** The part of what is left that is covered in one frame. */
const EASE = 0.2;

const stillness = (): boolean =>
  document.documentElement.dataset['reduceMotion'] === '1' || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;

export interface Following {
  /** Go to the end, and follow it from there. */
  toEnd(): void;
  stop(): void;
}

/** Keeps `box`, which scrolls, at the end of what it holds. `onChange` hears when it lets go, and takes up again. */
export function followEnd(box: HTMLElement, onChange: (following: boolean) => void = () => {}): Following {
  let following = true;
  /** A finger is on it. */
  let held = false;
  let frame = 0;
  /** Where the box was last seen, or put. */
  let last = box.scrollTop;
  const left = () => box.scrollHeight - box.clientHeight - box.scrollTop;

  const set = (on: boolean) => {
    // The browser's own keeping of the place would count as the reader's move while this one is at work.
    box.style.overflowAnchor = on ? 'none' : '';
    if (on === following) return;
    following = on;
    onChange(on);
  };
  /** What the reader has done since: up is away from the end, unless the text got shorter under them. */
  const look = () => {
    const top = box.scrollTop;
    if (left() <= 1) set(true);
    else if (top < last) set(false);
    else if (top > last && !following && left() <= NEAR) set(true);
    last = top;
  };
  const step = () => {
    frame = 0;
    look();
    const rest = left();
    if (!following || held || rest <= 1) return;
    // A long way, as into another chat, is not travelled.
    box.scrollTop += stillness() || rest > box.clientHeight * 2 ? rest : Math.max(1, rest * EASE);
    last = box.scrollTop;
    go();
  };
  const go = () => { if (following && !held && !frame) frame = requestAnimationFrame(step); };

  const onScroll = () => { look(); go(); };
  const onTouch = () => { held = true; };
  const onLift = () => { held = false; go(); };
  box.addEventListener('scroll', onScroll, { passive: true });
  box.addEventListener('touchstart', onTouch, { passive: true });
  box.addEventListener('touchend', onLift, { passive: true });
  box.addEventListener('touchcancel', onLift, { passive: true });

  // Whatever makes it longer or the box smaller: a word, a picture, a panel that opens.
  const sizes = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(go);
  sizes?.observe(box);
  for (const child of box.children) sizes?.observe(child);
  const parts = new MutationObserver((changes) => {
    for (const { addedNodes, removedNodes } of changes) {
      for (const n of removedNodes) if (n instanceof Element) sizes?.unobserve(n);
      for (const n of addedNodes) if (n instanceof Element) sizes?.observe(n);
    }
    go();
  });
  parts.observe(box, { childList: true });
  set(true);
  go();

  return {
    toEnd() { set(true); last = box.scrollTop; go(); },
    stop() {
      if (frame) cancelAnimationFrame(frame);
      sizes?.disconnect();
      parts.disconnect();
      box.style.overflowAnchor = '';
      box.removeEventListener('scroll', onScroll);
      box.removeEventListener('touchstart', onTouch);
      box.removeEventListener('touchend', onLift);
      box.removeEventListener('touchcancel', onLift);
    },
  };
}

/**
 * `followEnd` for a component's box. It goes to the end when `what` is shown there changes (another
 * chat), and when `sent`, the number of messages the reader sent, goes up.
 */
export function useFollowEnd(box: RefObject<HTMLElement | null>, what?: unknown, sent = 0): { following: boolean; toEnd: () => void } {
  const [following, setFollowing] = useState(true);
  const follow = useRef<Following | null>(null);
  const el = useRef<HTMLElement | null>(null);
  // Looked at after every render: the box may come and go with what it shows.
  useEffect(() => {
    if (el.current === box.current) return;
    follow.current?.stop();
    el.current = box.current;
    follow.current = box.current ? followEnd(box.current, setFollowing) : null;
    setFollowing(true);
  });
  useEffect(() => () => { follow.current?.stop(); follow.current = null; el.current = null; }, []);

  const before = useRef({ what, sent });
  useEffect(() => {
    if (what !== before.current.what || sent > before.current.sent) follow.current?.toEnd();
    before.current = { what, sent };
  }, [what, sent]);
  return { following, toEnd: () => follow.current?.toEnd() };
}
