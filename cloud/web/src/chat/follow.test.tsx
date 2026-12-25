// Reading while an answer is still being written: the view follows the text only while the reader is
// at its end, and new words fade in.
import { act, render, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRef } from 'react';
import { followEnd, useFollowEnd } from '@cascade/follow';
import Markdown from '../components/Markdown.js';

let watched: Array<{ see: () => void; on: Set<Element> }> = [];
let frames: Array<() => void> = [];
beforeEach(() => {
  watched = []; frames = [];
  vi.stubGlobal('ResizeObserver', class { me; constructor(see: () => void) { this.me = { see, on: new Set<Element>() }; watched.push(this.me); } observe(e: Element) { this.me.on.add(e); } unobserve(e: Element) { this.me.on.delete(e); } disconnect() { this.me.on.clear(); } });
  vi.stubGlobal('requestAnimationFrame', (f: () => void) => frames.push(f));
  vi.stubGlobal('cancelAnimationFrame', () => { frames = []; });
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
});
afterEach(() => { vi.unstubAllGlobals(); delete document.documentElement.dataset['reduceMotion']; });

/** A view 100 high on a text that grows. Scrolling it, by hand or not, says so as a browser does. */
function view(height = 300) {
  const box = document.createElement('div');
  box.append(document.createElement('div'));
  const at = { top: 0, height };
  Object.defineProperties(box, {
    scrollHeight: { get: () => at.height }, clientHeight: { get: () => 100 },
    scrollTop: { get: () => at.top, set: (v: number) => { const to = Math.max(0, Math.min(at.height - 100, v)); if (to === at.top) return; at.top = to; box.dispatchEvent(new Event('scroll')); } },
  });
  const run = () => { for (let i = 0; i < 200 && frames.length; i++) for (const f of frames.splice(0)) f(); };
  return { box, at, run, grow: (by: number) => { at.height += by; for (const w of watched) if (w.on.size) w.see(); run(); }, atEnd: () => at.height - 100 - at.top <= 1 };
}

describe('the view of an answer that is being written', () => {
  it('follows it to its end, a little at a time', () => {
    const v = view();
    const f = followEnd(v.box);
    v.run();
    expect(v.atEnd()).toBe(true);
    v.at.height += 24;
    for (const w of watched) w.see();
    frames.shift()!();
    expect(v.at.top).toBeGreaterThan(200);
    expect(v.at.top).toBeLessThan(224);
    v.run();
    expect(v.atEnd()).toBe(true);
    f.stop();
    const { top } = v.at;
    v.grow(50);
    expect(v.at.top).toBe(top);
  });

  it('stays where the reader scrolls up to, however much is written, until they are back at the end', () => {
    const v = view();
    const said: boolean[] = [];
    followEnd(v.box, (on) => said.push(on));
    v.run();
    v.box.scrollTop = 195; // a small move is enough
    for (let i = 0; i < 20; i++) v.grow(24);
    expect(v.at.top).toBe(195);
    v.box.scrollTop = 80;
    v.box.scrollTop = 300; // down again, but not to the end
    v.grow(24);
    expect(v.at.top).toBe(300);
    expect(said).toEqual([false]);
    v.box.scrollTop = v.at.height - 100 - 10;
    v.grow(24);
    expect(v.atEnd()).toBe(true);
    expect(said).toEqual([false, true]);
  });

  it('lets go in the middle of a glide too, and holds still under a finger', () => {
    const v = view();
    const f = followEnd(v.box);
    v.run();
    v.at.height += 60;
    for (const w of watched) w.see();
    frames.shift()!();
    v.at.top -= 6; // moved, and not said so yet
    v.run();
    expect(v.atEnd()).toBe(false);
    f.toEnd();
    v.run();
    v.box.dispatchEvent(new Event('touchstart'));
    const held = v.at.top;
    v.grow(24);
    expect(v.at.top).toBe(held);
    v.box.dispatchEvent(new Event('touchend'));
    v.run();
    expect(v.atEnd()).toBe(true);
  });

  it('is not let go of when the text gets shorter, or by its own steps', () => {
    const v = view(400);
    const said: boolean[] = [];
    followEnd(v.box, (on) => said.push(on));
    v.run();
    v.at.height = 250; v.at.top = 150; v.box.dispatchEvent(new Event('scroll'));
    v.grow(100);
    expect(v.atEnd()).toBe(true);
    expect(said).toEqual([]);
  });

  it('goes there at once over a long way, and with less motion asked for', () => {
    const v = view(5_000);
    followEnd(v.box);
    frames.shift()!();
    expect(v.atEnd()).toBe(true);
    document.documentElement.dataset['reduceMotion'] = '1';
    v.at.height += 60;
    for (const w of watched) w.see();
    frames.shift()!();
    expect(v.atEnd()).toBe(true);
  });

  it('comes back for a message the reader sends and for another chat, and not when the answer is saved', () => {
    const v = view();
    const ref = createRef<HTMLDivElement>() as { current: HTMLDivElement | null };
    ref.current = v.box as HTMLDivElement;
    const { result, rerender } = renderHook(({ chat, sent }) => useFollowEnd(ref, chat, sent), { initialProps: { chat: 'a', sent: 1 } });
    v.run();
    const away = () => { act(() => { v.box.scrollTop = 50; v.grow(24); }); expect([v.at.top, result.current.following]).toEqual([50, false]); };
    away();
    rerender({ chat: 'a', sent: 1 });
    act(v.run);
    expect(v.at.top).toBe(50);
    rerender({ chat: 'a', sent: 2 });
    act(v.run);
    expect([v.atEnd(), result.current.following]).toEqual([true, true]);
    away();
    rerender({ chat: 'b', sent: 2 });
    act(v.run);
    expect(v.atEnd()).toBe(true);
    away();
    act(() => { result.current.toEnd(); v.run(); });
    expect(v.atEnd()).toBe(true);
  });
});

describe('the words of an answer that is being written', () => {
  const words = (c: Element) => [...c.querySelectorAll('.fresh-word')].map((w) => w.textContent);
  const long = 'First paragraph.\n\nSecond one here.\n\n- a list\n- with **bold words** and `code`\n';

  it('are elements of their own at its end, which stay the same ones as more is written', async () => {
    const { container, rerender } = render(<Markdown streaming>{'Here is the ans'}</Markdown>);
    expect(words(container)).toEqual(['Here ', 'is ', 'the ', 'ans']);
    const first = container.querySelector('.fresh-word');
    rerender(<Markdown streaming>{'Here is the answer you want'}</Markdown>);
    await waitFor(() => expect(words(container)).toEqual(['Here ', 'is ', 'the ', 'answer ', 'you ', 'want'])); // it is drawn at the pace it allows
    expect(container.querySelector('.fresh-word')).toBe(first);
  });

  it('are plain text again further up, in code, and once it is done', () => {
    const { container, rerender } = render(<Markdown streaming>{long}</Markdown>);
    expect(words(container)).toEqual(['a ', 'list', 'with ', 'bold ', 'words', ' ', 'and ']);
    expect(container.querySelector('code')!.innerHTML).toBe('code');
    const text = container.textContent;
    rerender(<Markdown>{long}</Markdown>);
    expect(words(container)).toEqual([]);
    expect(container.textContent).toBe(text);
  });
});
