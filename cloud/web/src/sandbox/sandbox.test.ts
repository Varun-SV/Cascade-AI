import { describe, expect, it } from 'vitest';
import { createPythonSandbox, type WorkerLike } from './sandbox';

/** A worker that boots and answers calls by script; `hang` never answers that tool. */
function fakeWorker(opts: { hang?: string; failBoot?: boolean } = {}) {
  const made: Array<WorkerLike & { terminated: boolean; posted: unknown[] }> = [];
  const make = (): WorkerLike => {
    const w = {
      onmessage: null as ((e: MessageEvent) => void) | null,
      onerror: null as ((e: Event) => void) | null,
      terminated: false,
      posted: [] as unknown[],
      terminate() { this.terminated = true; },
      postMessage(msg: { type: string; id?: string; tool?: string; input?: string }) {
        this.posted.push(msg);
        const reply = (data: unknown) => queueMicrotask(() => this.onmessage?.({ data } as MessageEvent));
        if (msg.type === 'boot') reply(opts.failBoot ? { type: 'boot-failed', error: 'no wasm' } : { type: 'booted' });
        else if (msg.type === 'call' && msg.tool !== opts.hang) reply({ type: 'result', id: msg.id, json: JSON.stringify({ ok: true, output: `${msg.tool} ${msg.input}` }) });
        else if (msg.type === 'files') reply({ type: 'files', id: msg.id, json: '[{"path":"a.txt","size":3}]' });
      },
    };
    made.push(w);
    return w;
  };
  return { make, made };
}

describe('createPythonSandbox', () => {
  it('boots once, then runs calls in order', async () => {
    const { make, made } = fakeWorker();
    const sb = createPythonSandbox({ makeWorker: make, indexURL: 'https://app.test/pyodide/' });
    const [a, b] = await Promise.all([sb.call('shell', { command: 'ls' }), sb.call('file_list', {})]);
    expect(a).toEqual({ ok: true, output: 'shell {"command":"ls"}' });
    expect(b).toEqual({ ok: true, output: 'file_list {}' });
    expect(made).toHaveLength(1);
    expect(made[0]!.posted[0]).toEqual({ type: 'boot', indexURL: 'https://app.test/pyodide/', packageBaseUrl: expect.stringMatching(/^https:\/\/cdn\.jsdelivr\.net\/pyodide\/v[\d.]+\/full\/$/) });
    expect(sb.status).toBe('ready');
    expect(await sb.files()).toEqual([{ path: 'a.txt', size: 3 }]);
  });

  it('stops a call that runs too long, says its files are gone, and starts afresh on the next', async () => {
    const { make, made } = fakeWorker({ hang: 'run_code' });
    const sb = createPythonSandbox({ makeWorker: make, callLimitMs: 20 });
    const stuck = await sb.call('run_code', { language: 'python', code: 'while True: pass' });
    expect(stuck).toEqual({ ok: false, error: expect.stringMatching(/ran past 0 s, so the sandbox was stopped and restarted\. Its files are gone/) });
    expect(made[0]!.terminated).toBe(true);
    expect(await sb.call('shell', { command: 'ls' })).toMatchObject({ ok: true });
    expect(made).toHaveLength(2);
  });

  it('reports a sandbox that cannot start as the call\'s error', async () => {
    const { make } = fakeWorker({ failBoot: true });
    const sb = createPythonSandbox({ makeWorker: make });
    const statuses: string[] = [];
    sb.onStatus((s) => statuses.push(s));
    expect(await sb.call('shell', { command: 'ls' })).toEqual({ ok: false, error: 'The sandbox could not start: no wasm' });
    expect(statuses).toEqual(['booting', 'failed']);
  });
});
