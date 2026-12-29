import { act, renderHook, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useOpenChat } from './useOpenChat.js';

/** A tab: what it asks for arrives when the test says so. */
function tab(first: { ranOn?: string } = {}) {
  const asked: string[] = []; const answers = new Map<string, { resolve: (v: string) => void; reject: (e: Error) => void }>();
  const shown: string[] = []; const gone = vi.fn();
  const read = (id: string) => { asked.push(id); return new Promise<string>((resolve, reject) => { answers.set(id, { resolve, reject }); }); };
  const view = renderHook((p: { ranOn?: string }) => {
    const [here, setHere] = useState<string>();
    const chats = useOpenChat({ ready: true, here, ranOn: here ? undefined : p.ranOn, read, show: (id, chat) => { shown.push(`${id}:${chat}`); setHere(id); }, gone });
    return { ...chats, newChat: () => { chats.leave(); setHere(undefined); } };
  }, { initialProps: first });
  const settle = async (id: string, ok = true) => { await act(async () => { if (ok) answers.get(id)!.resolve('its messages'); else answers.get(id)!.reject(new Error('404')); }); };
  return { view, asked, shown, gone, settle, now: () => view.result.current };
}

beforeEach(() => { sessionStorage.clear(); window.history.replaceState(null, '', '/'); });
afterEach(() => { window.history.replaceState(null, '', '/'); });

describe('which chat a tab shows', () => {
  it('is the one a link names, whatever run comes back while it loads', async () => {
    window.history.replaceState(null, '', '/?chat=B');
    const t = tab();
    expect(t.asked).toEqual(['B']);
    expect(window.location.search).toBe('');
    t.view.rerender({ ranOn: 'A' }); // the server names a run left going in A
    await t.settle('B');
    expect(t.asked).toEqual(['B']);
    expect(t.shown).toEqual(['B:its messages']);
  });

  it('is the one asked for last, in whatever order they arrive', async () => {
    const t = tab();
    act(() => { void t.now().open('B'); void t.now().open('C'); });
    await t.settle('C'); await t.settle('B');
    expect(t.shown).toEqual(['C:its messages']);
    // New chat, pressed while one loads, is asked for last too.
    act(() => { void t.now().open('D'); t.now().newChat(); });
    await t.settle('D');
    expect(t.shown).toEqual(['C:its messages']);
    expect(t.now().opening).toBeNull();
  });

  it('says that one could not be opened, but not of one that something else was asked for after', async () => {
    const t = tab();
    const failed: string[] = [];
    const open = (id: string) => { t.now().open(id).catch(() => { failed.push(id); }); };
    act(() => { open('B'); open('C'); });
    await t.settle('B', false);
    expect([failed, t.now().opening]).toEqual([[], 'C']);
    await t.settle('C', false);
    expect([failed, t.now().opening]).toEqual([['C'], null]);
  });

  it('is the one it had, after a refresh', async () => {
    sessionStorage.setItem('cascade.openChat', 'B');
    const t = tab({ ranOn: 'A' });
    expect(t.now().comingBack).toBe(true);
    await t.settle('B');
    expect(t.now().comingBack).toBe(false);
    expect(t.shown).toEqual(['B:its messages']);
    expect(t.asked).toEqual(['B']);
    act(() => { void t.now().open('C'); });
    await t.settle('C');
    expect(sessionStorage.getItem('cascade.openChat')).toBe('C');
    t.view.rerender({});
    act(() => { t.now().newChat(); });
    expect(sessionStorage.getItem('cascade.openChat')).toBeNull();
  });

  it('is none when the one it had is gone, without a word, and that one is forgotten', async () => {
    sessionStorage.setItem('cascade.openChat', 'B');
    const t = tab();
    expect(sessionStorage.getItem('cascade.openChat')).toBe('B');
    await t.settle('B', false);
    expect(t.now().comingBack).toBe(false);
    expect([t.shown, t.gone.mock.calls, sessionStorage.getItem('cascade.openChat')]).toEqual([[], [], null]);
  });

  it('is that of a run left going in a closed tab, when it shows none; asked for once', async () => {
    const t = tab();
    t.view.rerender({ ranOn: 'A' });
    expect(t.asked).toEqual(['A']);
    await t.settle('A', false);
    await waitFor(() => expect(t.gone).toHaveBeenCalledTimes(1));
    t.view.rerender({ ranOn: 'A' });
    expect(t.asked).toEqual(['A']);
  });

  it('waits until chats can be read', () => {
    sessionStorage.setItem('cascade.openChat', 'B');
    const asked: string[] = [];
    renderHook(() => useOpenChat({ ready: false, here: undefined, ranOn: undefined, read: async (id) => { asked.push(id); return ''; }, show: () => {}, gone: () => {} }));
    expect(asked).toEqual([]);
    expect(sessionStorage.getItem('cascade.openChat')).toBe('B');
  });
});
