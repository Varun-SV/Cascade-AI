import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { useEffect, useState } from 'react';
import { LEVEL, useBackButton, useBackStep } from './back.js';

/** What is open, by name, and a way to open and close it from outside. */
let set: (name: string, open: boolean) => void;
let open: string[] = [];
const stays = new Set<string>();

function Thing({ name, close }: { name: string; close: () => void }) { useBackStep(true, close, name === 'chat' ? LEVEL.chat : undefined); return null; }
function Page({ phone = true }: { phone?: boolean }) {
  const [names, setNames] = useState<string[]>([]);
  open = names;
  set = (name, on) => setNames((prev) => (on ? [...prev, name] : prev.filter((n) => n !== name)));
  useBackButton(phone);
  return <>{names.map((n) => <Thing key={n} name={n} close={() => { if (!stays.has(n)) set(n, false); }} />)}</>;
}

const settled = () => act(async () => { await new Promise((r) => { setTimeout(r, 40); }); });
const steps = () => (window.history.state as { steps?: number } | null)?.steps ?? 0;
const back = async () => { act(() => { window.history.back(); }); await settled(); };

beforeEach(async () => { stays.clear(); window.history.pushState(null, ''); });
afterEach(async () => { cleanup(); await new Promise((r) => { setTimeout(r, 20); }); });

describe('the Back button of a phone', () => {
  it('closes what is on top, one after the other, and then leaves', async () => {
    render(<Page />);
    act(() => { set('chat', true); }); await settled();
    act(() => { set('sheet', true); }); await settled();
    expect(steps()).toBe(2);
    await back(); expect([open, steps()]).toEqual([['chat'], 1]);
    await back(); expect([open, steps()]).toEqual([[], 0]);
    // Nothing is open: the browser goes where it was before Cascade.
    const left = vi.fn();
    window.addEventListener('popstate', left, { once: true });
    await back();
    expect([left.mock.calls.length, open]).toEqual([1, []]);
  });

  it('has nothing left over from what was closed by its own button, also where the next thing opens as it goes', async () => {
    render(<Page />);
    act(() => { set('chat', true); set('sheet', true); }); await settled();
    act(() => { set('sheet', false); set('window', true); }); await settled();
    expect([open, steps()]).toEqual([['chat', 'window'], 2]);
    act(() => { set('window', false); }); await settled();
    expect([open, steps()]).toEqual([['chat'], 1]);
    // And while the browser is still on its way back from that.
    act(() => { set('chat', false); }); act(() => { set('other', true); }); await settled();
    expect([open, steps()]).toEqual([['other'], 1]);
    await back(); expect([open, steps()]).toEqual([[], 0]);
  });

  it('has the step as soon as the thing is open: Back in the next moment closes only that', async () => {
    render(<Page />);
    act(() => { set('chat', true); }); await settled();
    act(() => { set('sheet', true); });
    expect(steps()).toBe(2);
    await back(); expect([open, steps()]).toEqual([['chat'], 1]);
  });

  it('closes a window before the chat below it, also where the chat came after it', async () => {
    render(<Page />);
    act(() => { set('window', true); }); await settled();
    act(() => { set('chat', true); }); await settled();
    act(() => { set('sheet', true); }); await settled();
    await back(); expect([open, steps()]).toEqual([['window', 'chat'], 2]);
    await back(); expect([open, steps()]).toEqual([['chat'], 1]);
    await back(); expect([open, steps()]).toEqual([[], 0]);
  });

  it('keeps the step of something that does not close', async () => {
    stays.add('question');
    render(<Page />);
    act(() => { set('question', true); }); await settled();
    await back(); expect([open, steps()]).toEqual([['question'], 1]);
  });

  it('begins once the page has tidied its address, so that this is not behind the first step', async () => {
    window.history.pushState(null, '', '/?chat=A');
    const before = window.history.length;
    const Linked = () => {
      useBackButton(true);
      useBackStep(true, () => {});
      useEffect(() => { window.history.replaceState(window.history.state, '', '/'); }, []);
      return null;
    };
    render(<Linked />); await settled();
    expect([steps(), window.history.length - before]).toEqual([1, 1]);
    act(() => { window.history.back(); });
    await new Promise((r) => { setTimeout(r, 5); });
    expect(window.location.search).toBe('');
  });

  it('is left alone on a wide screen', async () => {
    render(<Page phone={false} />);
    act(() => { set('window', true); }); await settled();
    expect(steps()).toBe(0);
  });
});
