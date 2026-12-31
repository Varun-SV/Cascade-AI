import { describe, expect, it } from 'vitest';
import { digest } from '../../../../src/preview/browser/digest';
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
    const sb = createPythonSandbox({ runnerOrigin: 'https://runner.test', makeWorker: make });
    const [a, b] = await Promise.all([sb.call('shell', { command: 'ls' }), sb.call('file_list', {})]);
    expect(a).toEqual({ ok: true, output: 'shell {"command":"ls"}' });
    expect(b).toEqual({ ok: true, output: 'file_list {}' });
    expect(made).toHaveLength(1);
    expect(made[0]!.posted[0]).toEqual({ type: 'boot' });
    expect(sb.status).toBe('ready');
    expect(await sb.files()).toEqual([{ path: 'a.txt', size: 3 }]);
  });

  it('stops a call that runs too long, says its files are gone, and starts afresh on the next', async () => {
    const { make, made } = fakeWorker({ hang: 'run_code' });
    const sb = createPythonSandbox({ runnerOrigin: 'https://runner.test', makeWorker: make, callLimitMs: 20 });
    const stuck = await sb.call('run_code', { language: 'python', code: 'while True: pass' });
    expect(stuck).toEqual({ ok: false, error: expect.stringMatching(/ran past 0 s, so the sandbox was stopped and restarted\. Its files are gone/) });
    expect(made[0]!.terminated).toBe(true);
    expect(await sb.call('shell', { command: 'ls' })).toMatchObject({ ok: true });
    expect(made).toHaveLength(2);
  });

  it('knows the files that the user gave by what is in them, and counts its lives', async () => {
    const { make } = fakeWorker({ hang: 'shell' });
    const sandbox = createPythonSandbox({ runnerOrigin: 'https://run.test', makeWorker: make, callLimitMs: 30 });
    await sandbox.call('file_write', { path: 'attached/list.csv', content: 'a,b\u00e9' });
    await sandbox.call('file_write', { path: '.cascade/inputs/r/image-1.png', content: btoa('PIC'), encoding: 'base64' });
    await sandbox.call('file_write', { path: 'index.html', content: '<p>' });
    await sandbox.call('file_write', { path: 'attached/odd', content: '***', encoding: 'base64' });
    const text = (t: string) => digest(new TextEncoder().encode(t));
    expect(new Map(await sandbox.given!())).toEqual(new Map([[await text('a,b\u00e9'), 'attached/list.csv'], [await text('PIC'), '.cascade/inputs/r/image-1.png']]));
    expect(sandbox.life).toBe(0);
    expect((await sandbox.call('shell', {})).ok).toBe(false);
    expect(sandbox.life).toBe(1);
  });
  it('reports a sandbox that cannot start as the call\'s error', async () => {
    const { make } = fakeWorker({ failBoot: true });
    const sb = createPythonSandbox({ runnerOrigin: 'https://runner.test', makeWorker: make });
    const statuses: string[] = [];
    sb.onStatus((s) => statuses.push(s));
    expect(await sb.call('shell', { command: 'ls' })).toEqual({ ok: false, error: 'The sandbox could not start: no wasm' });
    expect(statuses).toEqual(['booting', 'failed']);
  });
});
