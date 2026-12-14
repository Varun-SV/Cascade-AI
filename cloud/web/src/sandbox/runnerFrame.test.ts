import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeRunnerWorker, runnerOrigin, runnerPage } from './runnerFrame';
import { MAX_FILE_BYTES } from './runnerProtocol';
import { createPythonSandbox } from './sandbox';
import { runnerHello } from './runnerProtocol';

const ORIGIN = 'https://runner.test';
const tick = () => new Promise((r) => setTimeout(r, 10));

afterEach(() => { document.body.innerHTML = ''; vi.useRealTimers(); });

/** The runner worker, its iframe, and the runner's end of the port once the hello is sent. */
function open(handshakeMs = 1000) {
  const w = makeRunnerWorker(ORIGIN, { handshakeMs });
  const frame = document.body.querySelector('iframe')!;
  const hellos: Array<{ msg: unknown; origin: string; transfer: MessagePort[] }> = [];
  Object.defineProperty(frame, 'contentWindow', { value: { postMessage: (msg: unknown, origin: string, transfer: MessagePort[]) => hellos.push({ msg, origin, transfer }) } });
  const got: unknown[] = [];
  w.onmessage = (e) => got.push(e.data);
  let errors = 0;
  w.onerror = () => { errors += 1; };
  const load = () => frame.dispatchEvent(new Event('load'));
  const runner = () => {
    const port = hellos[0]!.transfer[0]!;
    const seen: unknown[] = [];
    port.onmessage = (e: MessageEvent) => seen.push(e.data);
    return { port, seen };
  };
  return { w, frame, hellos, got, load, runner, errors: () => errors };
}

describe('the Python runner frame', () => {
  it('is a hidden, sandboxed frame of the runner page, and says hello only to the runner\'s origin', () => {
    const r = open();
    expect(r.frame.getAttribute('src')).toBe(runnerPage(ORIGIN));
    expect(r.frame.getAttribute('sandbox')).toBe('allow-scripts allow-same-origin');
    expect(r.frame.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(r.frame.style.visibility).toBe('hidden');
    r.load();
    expect(r.hellos).toHaveLength(1);
    expect(r.hellos[0]!.msg).toEqual(runnerHello());
    expect(r.hellos[0]!.origin).toBe(ORIGIN);
    expect(r.hellos[0]!.transfer).toHaveLength(1);
    r.w.terminate();
  });

  it('keeps the app\'s messages until the runner is ready, then sends them in order', async () => {
    const r = open();
    r.w.postMessage({ type: 'boot' });
    r.load();
    const { port, seen } = r.runner();
    await tick();
    expect(seen).toEqual([]);
    port.postMessage({ type: 'ready', protocol: 1 });
    await tick();
    r.w.postMessage({ type: 'files', id: 'c1' });
    await tick();
    expect(seen).toEqual([{ type: 'boot' }, { type: 'files', id: 'c1' }]);
    r.w.terminate();
  });

  it('hands the sandbox only well-formed replies, and only after ready', async () => {
    const r = open();
    r.load();
    const { port } = r.runner();
    port.postMessage({ type: 'booted', packages: [] });
    await tick();
    expect(r.got).toEqual([]);
    port.postMessage({ type: 'ready', protocol: 1 });
    port.postMessage({ type: 'result', id: 'c1', json: '{}', cookie: 'x' });
    port.postMessage({ type: 'navigate', url: 'https://example.com' });
    port.postMessage({ type: 'booted', packages: ['numpy'] });
    port.postMessage({ type: 'result', id: 'c1', json: '{"ok":true}' });
    await tick();
    // The reply with an extra key is not passed on: its call fails, with a reason. One with no id is dropped.
    expect(r.got).toEqual([
      { type: 'failed', id: 'c1', error: expect.stringMatching(/too large or malformed/) },
      { type: 'booted', packages: ['numpy'] },
      { type: 'result', id: 'c1', json: '{"ok":true}' },
    ]);
    r.w.terminate();
  });

  it('refuses to send anything that is not a runner message', () => {
    const r = open();
    expect(() => r.w.postMessage({ type: 'boot', indexURL: 'https://cdn.example/' })).toThrow(/Not a message for the Python runner/);
    expect(() => r.w.postMessage({ type: 'call', id: 'c1', tool: 'fetch', input: '{}' })).toThrow();
    expect(() => r.w.postMessage({ type: 'read', id: 'c1', path: '../x' })).toThrow();
    r.w.terminate();
  });

  it('fails the boot, and removes the frame, when the runner does not answer in time', async () => {
    const r = open(30);
    r.load();
    await new Promise((res) => setTimeout(res, 60));
    expect(r.got).toEqual([{ type: 'boot-failed', error: expect.stringMatching(/did not answer/) }]);
    expect(document.body.querySelector('iframe')).toBeNull();
  });

  it('fails when the frame loads again (its files are gone), and when the runner stops', async () => {
    const r = open();
    r.load();
    const { port } = r.runner();
    port.postMessage({ type: 'ready', protocol: 1 });
    port.postMessage({ type: 'booted', packages: [] });
    await tick();
    r.load();
    expect(r.errors()).toBe(1);
    expect(document.body.querySelector('iframe')).toBeNull();
    const s = open();
    s.load();
    const second = s.runner();
    second.port.postMessage({ type: 'ready', protocol: 1 });
    second.port.postMessage({ type: 'stopped', error: 'worker died' });
    await tick();
    expect(s.got).toEqual([{ type: 'boot-failed', error: 'worker died' }]);
  });

  it('fails only the download a reply is too large for: the sandbox keeps running, with its files', async () => {
    let frames = 0;
    const sb = createPythonSandbox({
      runnerOrigin: ORIGIN,
      makeWorker: () => {
        frames += 1;
        const w = makeRunnerWorker(ORIGIN);
        const frame = [...document.body.querySelectorAll('iframe')].at(-1)!;
        Object.defineProperty(frame, 'contentWindow', { value: { postMessage: (_m: unknown, _o: string, [port]: MessagePort[]) => {
          // The runner: boots, lists one file, and answers a read with more than the bridge carries.
          port!.onmessage = (e: MessageEvent) => {
            const m = e.data as { type: string; id?: string };
            if (m.type === 'boot') port!.postMessage({ type: 'booted', packages: [] });
            if (m.type === 'files') port!.postMessage({ type: 'files', id: m.id, json: '[{"path":"big.csv","size":1}]' });
            if (m.type === 'read') port!.postMessage({ type: 'read', id: m.id, bytes: { byteLength: MAX_FILE_BYTES + 1 } });
          };
          port!.postMessage({ type: 'ready', protocol: 1 });
        } } });
        frame.dispatchEvent(new Event('load'));
        return w;
      },
    });
    await sb.boot();
    const started = Date.now();
    await expect(sb.read('big.csv')).rejects.toThrow(/too large or malformed/);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(sb.status).toBe('ready');
    expect(await sb.files()).toEqual([{ path: 'big.csv', size: 1 }]);
    expect(frames).toBe(1);
    sb.dispose();
  });

  it('refuses a download it cannot send without a timer left to restart the sandbox later', async () => {
    vi.useFakeTimers();
    const sb = createPythonSandbox({
      runnerOrigin: ORIGIN,
      callLimitMs: 1000,
      makeWorker: () => {
        const w = makeRunnerWorker(ORIGIN);
        const frame = [...document.body.querySelectorAll('iframe')].at(-1)!;
        Object.defineProperty(frame, 'contentWindow', { value: { postMessage: (_m: unknown, _o: string, [port]: MessagePort[]) => {
          port!.onmessage = (e: MessageEvent) => {
            const m = e.data as { type: string; id?: string };
            if (m.type === 'boot') port!.postMessage({ type: 'booted', packages: [] });
            if (m.type === 'files') port!.postMessage({ type: 'files', id: m.id, json: '[{"path":"a\\\\b.csv","size":1}]' });
          };
          port!.postMessage({ type: 'ready', protocol: 1 });
        } } });
        frame.dispatchEvent(new Event('load'));
        return w;
      },
    });
    vi.useRealTimers();
    await sb.boot();
    vi.useFakeTimers();
    await expect(sb.read('a\\b.csv')).rejects.toThrow(/cannot be downloaded: its name has characters/);
    // Well past the 30 s a read is allowed: nothing fires, the sandbox stays up.
    vi.advanceTimersByTime(60_000);
    vi.useRealTimers();
    expect(sb.status).toBe('ready');
    expect(document.body.querySelectorAll('iframe')).toHaveLength(1);
    expect(await sb.files()).toEqual([{ path: 'a\\b.csv', size: 1 }]);
    sb.dispose();
  });

  it('takes a runner origin only as another http(s) origin with no path', () => {
    const app = 'https://cascadeai.in';
    expect(runnerOrigin('https://cascade-runner.up.railway.app', app)).toBe('https://cascade-runner.up.railway.app');
    expect(runnerOrigin('https://cascade-runner.up.railway.app/', app)).toBe('https://cascade-runner.up.railway.app');
    expect(runnerOrigin('https://cascadeai.in', app)).toBeNull();
    expect(runnerOrigin('https://r.test/runner.html', app)).toBeNull();
    expect(runnerOrigin('javascript:alert(1)', app)).toBeNull();
    expect(runnerOrigin(null, app)).toBeNull();
    expect(runnerOrigin('', app)).toBeNull();
  });
});
