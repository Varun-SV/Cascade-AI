import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.resetModules(); document.body.innerHTML = ''; });

/** Frames whose load the test decides on, and what was parsed in them. */
function held() {
  const frames: HTMLIFrameElement[] = [];
  const parsed: string[] = [];
  const loads: Array<() => void> = [];
  vi.spyOn(document.body, 'append').mockImplementation((...nodes) => {
    for (const n of nodes) {
      // jsdom would open it by itself.
      loads.push((n as HTMLIFrameElement).onload as () => void);
      (n as HTMLIFrameElement).onload = null;
      document.body.appendChild(n as Node);
      Object.defineProperty(n, 'contentWindow', { value: { DOMParser: class { parseFromString(html: string) { parsed.push(html); return new DOMParser().parseFromString(html, 'text/html'); } } } });
      frames.push(n as HTMLIFrameElement);
    }
  });
  const load = (n: number) => loads[n]!();
  return { frames, parsed, load };
}
const rest = () => new Promise((r) => { setTimeout(r, 5); });

describe('reading a page', () => {
  it('has nobody parse before the frame has its rules, also not the second who asks', async () => {
    const { frames, parsed, load } = held();
    const { parsePage } = await import('../../../../src/preview/browser/parse');
    const both = Promise.all([parsePage('<p>one'), parsePage('<p>two')]);
    await rest();
    expect(frames).toHaveLength(1);
    expect(parsed).toEqual([]);
    load(0);
    expect((await both).map((d) => d.body.textContent)).toEqual(['one', 'two']);
    // Taken out of the page: one new frame for both, and again nobody is early.
    frames[0]!.remove();
    const again = Promise.all([parsePage('<p>three'), parsePage('<p>four')]);
    await rest();
    expect(frames).toHaveLength(2);
    expect(parsed).toHaveLength(2);
    load(1);
    await again;
    expect(parsed).toHaveLength(4);
  });

  it('gives up on a frame that never opens, and tries anew the next time', async () => {
    const { frames, parsed, load } = held();
    vi.useFakeTimers();
    const { parsePage } = await import('../../../../src/preview/browser/parse');
    const failed = Promise.allSettled([parsePage('<p>one'), parsePage('<p>two')]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await failed).map((r) => r.status)).toEqual(['rejected', 'rejected']);
    expect(parsed).toEqual([]);
    expect(frames[0]!.isConnected).toBe(false);
    const next = parsePage('<p>three');
    await vi.advanceTimersByTimeAsync(0);
    load(1);
    expect((await next).body.textContent).toBe('three');
  });
});
