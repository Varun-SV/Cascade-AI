import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Socket } from 'socket.io';
import { Cascade } from '#cascade-ai';
import { SandboxRunError, openSandboxForRun, type SandboxTransport } from './browser-sandbox.js';
import { offerSandbox, putDocuments } from './sandbox-offer.js';
import { CloudStore } from './db.js';
import { loadEnv } from './env.js';
import { SANDBOX_FILE_DELIVERY, parseChatRunPayload, runChatTurn } from './runs.js';
import { RebindableTransport } from './socket.js';
import { startStubOpenAIServer } from './test-support/stub-openai-server.js';

const cleanup: Array<() => unknown> = [];
afterEach(async () => { for (const fn of cleanup.splice(0).reverse()) await fn(); });

/** The run's socket, with a tab on the other end that answers like the web app's bridge. */
function tab(opts: { ready?: boolean; answer?: (tool: string, input: Record<string, unknown>) => { ok: boolean; output?: string; error?: string } } = {}) {
  const handlers = new Map<string, Set<(...a: unknown[]) => void>>();
  const emitted: Array<{ event: string; payload: unknown }> = [];
  const fire = (event: string, ...args: unknown[]) => { for (const fn of [...(handlers.get(event) ?? [])]) fn(...args); };
  const transport: SandboxTransport = {
    on: (e, fn) => { if (!handlers.has(e)) handlers.set(e, new Set()); handlers.get(e)!.add(fn); },
    off: (e, fn) => { handlers.get(e)?.delete(fn); },
    emit: (event, payload) => {
      emitted.push({ event, payload });
      const p = payload as { key: string; frame?: string; runtime?: string };
      // The tab: ready on open, a result for each call.
      queueMicrotask(() => {
        if (event === 'sandbox:open' && opts.ready !== false) {
          fire('sandbox:frame', { key: p.key, frame: JSON.stringify({ v: 1, t: 'ready', label: 'Python sandbox in this browser', tools: [
            { name: 'shell', description: 'run', inputSchema: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] } },
          ] }) });
        }
        if (event === 'sandbox:frame' && p.frame) {
          const f = JSON.parse(p.frame) as { t: string; id: string; tool: string; input: Record<string, unknown> };
          if (f.t === 'call') {
            const r = opts.answer?.(f.tool, f.input) ?? { ok: true, output: 'ran' };
            fire('sandbox:frame', { key: p.key, frame: JSON.stringify({ v: 1, t: 'result', id: f.id, ...r }) });
          }
        }
      });
    },
  };
  const made = { transport, emitted, fire, handlers };
  tabs.push(made);
  return made;
}
/** Every tab a test has made, newest last. */
const tabs: Array<{ transport: SandboxTransport; emitted: Array<{ event: string; payload: unknown }>; fire: (event: string, ...args: unknown[]) => void; handlers: Map<string, Set<(...a: unknown[]) => void>> }> = [];

describe('a run\'s sandbox in the browser tab', () => {
  it('ends the start at once, with the tab\'s reason, when the tab says its sandbox cannot start', async () => {
    const t = tab({ ready: false });
    const started = Date.now();
    const opening = openSandboxForRun(t.transport, 'python', { readyTimeoutMs: 60_000 });
    const key = (t.emitted[0]!.payload as { key: string }).key;
    // Another run's failure changes nothing here.
    t.fire('sandbox:failed', { key: 'sb:someone-else', error: 'not yours' });
    t.fire('sandbox:failed', { key, error: 'The Python sandbox did not answer.\nIts page could not be loaded.' });
    await expect(opening).rejects.toThrow('The Python sandbox did not answer. Its page could not be loaded. This run was not started. Choose another environment, or try again later.');
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(t.emitted.at(-1)).toMatchObject({ event: 'sandbox:close', payload: { key } });
    expect(t.handlers.get('sandbox:failed')?.size ?? 0).toBe(0);
  });

  it('opens in the tab and gives the run the tab\'s tools, whose calls run there', async () => {
    const t = tab({ answer: (tool, input) => ({ ok: true, output: `${tool}: ${String(input['command'])}` }) });
    const ws = await openSandboxForRun(t.transport, 'python');
    expect(t.emitted[0]).toEqual({ event: 'sandbox:open', payload: { key: expect.stringMatching(/^sb:/), runtime: 'python' } });
    expect(ws.remote.label).toBe('Python sandbox in this browser');
    expect(ws.remote.tools.map((x) => x.name)).toEqual(['shell']);
    const out = await ws.remote.tools[0]!.execute({ command: 'ls' }, { tierId: 't3', sessionId: 's' } as never);
    expect(String(out)).toContain('shell: ls');
    ws.release('done');
    expect(t.emitted.at(-1)).toMatchObject({ event: 'sandbox:close' });
  });

  it('opens a Linux VM when the run asks for one, saying so in its tools', async () => {
    const t = tab();
    const ws = await openSandboxForRun(t.transport, 'linux');
    expect(t.emitted[0]).toMatchObject({ event: 'sandbox:open', payload: { runtime: 'linux' } });
    expect(ws.remote.tools[0]!.description).toContain('Linux virtual machine');
    ws.release('done');
  });

  it('names the chat in the open, when the run has one, so the tab keeps a sandbox per chat', async () => {
    const t = tab();
    const ws = await openSandboxForRun(t.transport, 'python', { chat: 'conv-a' });
    expect(t.emitted[0]).toEqual({ event: 'sandbox:open', payload: { key: expect.stringMatching(/^sb:/), runtime: 'python', chat: 'conv-a' } });
    ws.release('done');
  });

  it('reads only its own run\'s frames: another key is ignored', async () => {
    const t = tab();
    const ws = await openSandboxForRun(t.transport, 'python');
    // A frame for another run in the same tab changes nothing here.
    t.fire('sandbox:frame', { key: 'sb:someone-else', frame: JSON.stringify({ v: 1, t: 'result', id: 'x', ok: true, output: 'not yours' }) });
    expect(String(await ws.remote.tools[0]!.execute({ command: 'pwd' }, { tierId: 't3', sessionId: 's' } as never))).toContain('ran');
    ws.release();
  });

  it('refuses the start, saying so, when the tab never gets its sandbox ready', async () => {
    const t = tab({ ready: false });
    await expect(openSandboxForRun(t.transport, 'python', { readyTimeoutMs: 30 })).rejects.toBeInstanceOf(SandboxRunError);
    expect(t.emitted.at(-1)).toMatchObject({ event: 'sandbox:close' });
  });

  it('fails the calls in flight when the tab goes away', async () => {
    const t = tab({ answer: () => { setTimeout(() => t.fire('disconnect'), 0); return { ok: true, output: 'late' }; } });
    const ws = await openSandboxForRun(t.transport, 'python');
    const [first] = await Promise.allSettled([ws.remote.tools[0]!.execute({ command: 'x' }, { tierId: 't3', sessionId: 's' } as never)]);
    expect(first.status).toBe('fulfilled');
    await new Promise((r) => setTimeout(r, 5));
    await expect(ws.remote.tools[0]!.execute({ command: 'y' }, { tierId: 't3', sessionId: 's' } as never)).rejects.toThrow();
  });
});

async function start(opts: { off?: boolean; payload?: Record<string, unknown>; env?: Record<string, string>; answer?: (last: string) => string; tab?: Parameters<typeof tab>[0]; files?: Array<{ filename: string; text: string }>; signal?: AbortSignal } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-sbx-run-'));
  const store = new CloudStore(path.join(dir, 'cloud.db'));
  cleanup.push(() => { store.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const user = store.upsertUser({ provider: 'github', providerId: 'alice', email: 'a@example.com', name: 'Alice', avatar: null });
  const stub = await startStubOpenAIServer(opts.answer ? { answer: opts.answer } : {});
  cleanup.push(() => stub.close());
  const attach = (f: { filename: string; text: string }): string => {
    const file = path.join(dir, `upload-${Math.random()}`);
    fs.writeFileSync(file, f.text);
    return store.addAttachment({ userId: user.id, messageId: null, kind: 'document', mime: 'text/csv', path: file, filename: f.filename, extractedText: f.text.trim() }).id;
  };
  const attachmentIds = (opts.files ?? []).map(attach);
  const env = loadEnv({
    PORT: '8787', SESSION_SECRET: 'x'.repeat(20), DATA_DIR: dir, WEB_ORIGIN: 'http://localhost:5173',
    OAUTH_REDIRECT_BASE_URL: 'http://localhost:8787', MAX_COST_PER_RUN_USD: '1', ...(opts.off ? { BROWSER_SANDBOX: 'off' } : {}),
    PYTHON_SANDBOX_ORIGIN: 'http://127.0.0.1:5174', ...opts.env,
  });
  const t = tab(opts.tab);
  // What socket.ts hands a run: the connection behind a transport that can be re-pointed. It has no id.
  const transport = new RebindableTransport(t.transport as unknown as Socket, () => {}, () => 'client-run-1');
  const payload = parseChatRunPayload({
    prompt: 'hello', runId: 'client-run-1', sandbox: 'python', ...(attachmentIds.length ? { attachmentIds } : {}), ...opts.payload,
    providers: [{ type: 'openai-compatible', baseUrl: stub.url, apiKey: 'test-key', model: 'stub-model' }],
  });
  /** The next message in the same chat, in the same tab. */
  const again = (more: Record<string, unknown>, files: Array<{ filename: string; text: string }> = []) => runChatTurn(parseChatRunPayload({
    runId: 'client-run-2', forceTier: 'T3', attachmentIds: files.map(attach), ...more,
    providers: [{ type: 'openai-compatible', baseUrl: stub.url, apiKey: 'test-key', model: 'stub-model' }],
  }), { env, store, userId: user.id, socket: transport });
  return { again, t, stub, store, userId: user.id, result: runChatTurn(payload, { env, store, userId: user.id, socket: transport, ...(opts.signal ? { signal: opts.signal } : {}) }) };
}

describe('a run started with sandbox: python', () => {
  it('opens the sandbox in the tab that started it, gives the run its tools, and closes it when the run is over', async () => {
    const registered: string[][] = [];
    const original = Cascade.prototype.addRemoteTools;
    const spy = vi.spyOn(Cascade.prototype, 'addRemoteTools').mockImplementation(function (this: InstanceType<typeof Cascade>, tools) {
      registered.push(tools.map((x) => x.name));
      return original.call(this, tools);
    });
    cleanup.push(() => spy.mockRestore());
    const { t, result } = await start();
    expect((await result).output).toContain('Hello from the stub model.');
    expect(registered).toEqual([['shell']]);
    // The new chat is saved, and the tab told, before the sandbox opens; the sandbox is the chat's.
    const named = t.emitted.findIndex((e) => e.event === 'run:conversation');
    const opened = t.emitted.findIndex((e) => e.event === 'sandbox:open');
    expect(named).toBeGreaterThanOrEqual(0);
    expect(named).toBeLessThan(opened);
    const chatId = (t.emitted[named]!.payload as { conversationId: string }).conversationId;
    expect(t.emitted[opened]!.payload).toMatchObject({ runtime: 'python', chat: chatId });
    expect(t.emitted.find((e) => e.event === 'workspace:attached')?.payload).toMatchObject({ device: { id: 'sandbox' } });
    await vi.waitFor(() => expect(t.emitted.some((e) => e.event === 'sandbox:close')).toBe(true));
  }, 30_000);

  it('tells the run that its files reach the user as downloads under the reply, not as links', async () => {
    // A run linked [the stories](stories.pdf); the link opened the site's home page.
    const prompts: string[] = [];
    const original = Cascade.prototype.run;
    const spy = vi.spyOn(Cascade.prototype, 'run').mockImplementation(function (this: InstanceType<typeof Cascade>, opts) {
      prompts.push(opts.prompt);
      return original.call(this, opts);
    });
    cleanup.push(() => spy.mockRestore());
    const { t, result } = await start();
    await result;
    expect(prompts[0]).toContain(SANDBOX_FILE_DELIVERY);
    expect(SANDBOX_FILE_DELIVERY).toMatch(/Do not write a markdown link/);
    // What gets a download button under the reply: the files it names in backticks, not every file.
    expect(SANDBOX_FILE_DELIVERY).toMatch(/exact path in backticks/);
    expect(SANDBOX_FILE_DELIVERY).not.toMatch(/Every file in the sandbox is listed under your reply/);
    expect(SANDBOX_FILE_DELIVERY).toMatch(/one \.zip/);
    await vi.waitFor(() => expect(t.emitted.some((e) => e.event === 'sandbox:close')).toBe(true));
  }, 30_000);

  it('lets the run look at files in the sandbox and copies its pictures there', async () => {
    const media: unknown[] = [];
    const spy = vi.spyOn(Cascade.prototype, 'setRemoteWorkspaceMedia').mockImplementation((m) => { media.push(m); });
    cleanup.push(() => spy.mockRestore());
    const { t, result } = await start();
    await result;
    expect(media).toHaveLength(1);
    expect(media[0]).toMatchObject({ mirror: expect.any(Function), reader: expect.any(Function) });
    expect(SANDBOX_FILE_DELIVERY).toMatch(/view_image shows a picture in the sandbox/);
    await vi.waitFor(() => expect(t.emitted.some((e) => e.event === 'sandbox:close')).toBe(true));
  }, 30_000);

  it('is refused, saying why, when the server has it off or the run asks for a computer too', async () => {
    const off = await start({ off: true });
    await expect(off.result).rejects.toThrow(/turned off on this server/);
    expect(off.t.emitted.some((e) => e.event === 'sandbox:open')).toBe(false);
    // The chat was saved at the start, and a refused start removes it again: it saves nothing.
    expect(off.t.emitted.some((e) => e.event === 'run:conversation')).toBe(true);
    expect(off.store.listConversations(off.userId)).toEqual([]);
    const both = await start({ payload: { workspaceDeviceId: 'some-device' } });
    await expect(both.result).rejects.toThrow();
    expect(both.t.emitted.some((e) => e.event === 'sandbox:open')).toBe(false);
  }, 30_000);

  it('refuses Python without a runner on its own site, never running it on the app\'s origin', async () => {
    for (const origin of ['', 'http://localhost:5173', 'http://sandbox.localhost:5173']) {
      const r = await start({ env: { PYTHON_SANDBOX_ORIGIN: origin } });
      await expect(r.result).rejects.toThrow(/Python sandbox is turned off on this server/);
      expect(r.t.emitted.some((e) => e.event === 'sandbox:open')).toBe(false);
      expect(r.store.listConversations(r.userId)).toEqual([]);
    }
  }, 30_000);

  it('turns Python or the Linux VM off alone, each refused clearly and the other kept', async () => {
    const py = await start({ env: { PYTHON_SANDBOX: 'off' } });
    await expect(py.result).rejects.toThrow(/Python sandbox is turned off/);
    expect(py.t.emitted.some((e) => e.event === 'sandbox:open')).toBe(false);
    const linuxOff = await start({ env: { LINUX_SANDBOX: 'off' }, payload: { sandbox: 'linux' } });
    await expect(linuxOff.result).rejects.toThrow(/Linux VM is turned off/);
    expect(linuxOff.t.emitted.some((e) => e.event === 'sandbox:open')).toBe(false);
    const pyStill = await start({ env: { LINUX_SANDBOX: 'off' } });
    expect((await pyStill.result).output).toContain('Hello from the stub model.');
  }, 30_000);
});

describe('Auto: a run that asks for a sandbox', () => {
  const NEEDS = '{"use":"python","why":"to add the sales up"}';
  /** Answers like the small model: this one needs something to be run. `seen`: every message a model got. */
  const model = (use: string, seen: string[] = []) => (last: string) => {
    seen.push(last);
    return last.startsWith('Does this request need something to be run?') ? use : last.startsWith('Self-test') ? '{"completeness":"pass","correctness":"pass","compliance":"pass","notes":""}' : 'THE ANSWER';
  };
  const auto = { sandbox: 'auto', sandboxCan: ['python', 'linux'], prompt: 'Add the sales in the attached list up by shop and by month, and say which shop did best', forceTier: 'T3' };
  const events = (t: ReturnType<typeof tab>, name: string) => t.emitted.filter((e) => e.event === name).map((e) => e.payload as Record<string, unknown>);
  /** The person presses a button as soon as they are asked. */
  const pressing = (on: boolean) => {
    const seen: string[] = [];
    return { seen, go: async (more: Parameters<typeof start>[0] = {}) => {
      const r = await start({ answer: model(NEEDS, seen), files: [{ filename: 'sales.csv', text: 'shop,month,eur\nA,1,100\n' }], ...more, payload: { ...auto, ...more?.payload } });
      const asked = await vi.waitFor(() => { const [o] = events(r.t, 'sandbox:offer'); expect(o).toBeDefined(); return o!; }, { timeout: 10_000 });
      r.t.fire('sandbox:answer', { requestId: 'somebody else\'s', on: !on });
      r.t.fire('sandbox:answer', { requestId: asked['requestId'], conversationId: asked['conversationId'], on });
      return { ...r, asked, output: (await r.result).output };
    } };
  };

  it('asks first, then opens it, puts the files in and works there', async () => {
    const wrote: Array<Record<string, unknown>> = [];
    const { seen, go } = pressing(true);
    const { t, asked, output } = await go({ tab: { answer: (tool, input) => { if (tool === 'file_read') return { ok: false, error: 'No such file or directory' }; if (tool === 'file_write') wrote.push(input); return { ok: true, output: 'ran' }; } } });
    expect(output).toBe('THE ANSWER');
    expect(asked).toMatchObject({ runtime: 'python', why: 'to add the sales up', runId: 'client-run-1' });
    const order = t.emitted.map((e) => e.event);
    expect(order.indexOf('sandbox:offer')).toBeLessThan(order.indexOf('sandbox:open'));
    expect(events(t, 'sandbox:offer-closed')).toMatchObject([{ requestId: asked['requestId'], outcome: 'on' }]);
    expect(events(t, 'sandbox:open')[0]).toMatchObject({ runtime: 'python', chat: asked['conversationId'] });
    expect(events(t, 'workspace:attached')).toHaveLength(1);
    expect(wrote).toEqual([{ path: 'attached/sales.csv', content: Buffer.from('shop,month,eur\nA,1,100\n').toString('base64'), encoding: 'base64' }]);
    // The small model is told which files there are, and the work of the sandbox and what is in it.
    expect(seen.find((m) => m.startsWith('Does this request need'))).toContain('<attached_files>\n- sales.csv\n');
    const work = seen.find((m) => m.includes('Execute the following subtask'))!;
    expect(work).toMatch(/You have a sandbox in the user's browser/);
    expect(work).toContain('`attached/sales.csv`');
    await vi.waitFor(() => expect(events(t, 'sandbox:close')).toHaveLength(1));
  }, 30_000);

  it('answers without it after a no', async () => {
    const { seen, go } = pressing(false);
    const { t, output } = await go();
    expect(output).toBe('THE ANSWER');
    expect(events(t, 'sandbox:open')).toEqual([]);
    expect(seen.join()).not.toMatch(/You have a sandbox/);
    expect(t.handlers.get('sandbox:answer')?.size ?? 0).toBe(0);
  }, 30_000);

  it('answers without it, and says why, when it does not start', async () => {
    const { go } = pressing(true);
    const r = go({ tab: { ready: false } });
    const failing = vi.waitFor(async () => { const t = tabs.at(-1)!; const [open] = events(t, 'sandbox:open'); expect(open).toBeDefined(); t.fire('sandbox:failed', { key: open!['key'], error: 'No room for it' }); }, { timeout: 10_000 });
    const { t, output } = await r;
    await failing;
    expect(output).toBe('THE ANSWER');
    expect(events(t, 'sandbox:not-started')).toMatchObject([{ runtime: 'python', error: 'No room for it.' }]);
    expect(events(t, 'workspace:attached')).toEqual([]);
  }, 30_000);

  it('keeps the files of the messages before in the chat\'s sandbox, also under the same name', async () => {
    const files = new Map<string, string>();
    const run = disk(files);
    const seen: string[] = [];
    let output = Promise.resolve('');
    const answer = (tool: string, input: Record<string, unknown>) => { // the tab's own files, which outlive a run
      const path = String(input['path']);
      if (tool === 'file_read' && !files.has(path)) return { ok: false, error: `No such file or directory: ${path}` };
      output = run(tool, input);
      return { ok: true, output: files.get(path) ?? 'ok' };
    };
    const first = await start({ answer: model('{"use":"none"}', seen), tab: { answer }, files: [{ filename: 'sales.csv', text: 'January' }], payload: { ...auto, sandbox: 'python' } });
    const { conversationId } = await first.result;
    await output;
    files.set('attached/sales.csv', 'January, corrected'); // by the run, or by the next message
    seen.length = 0;
    await first.again({ conversationId, sandbox: 'python', prompt: 'Compare February with it, please, shop by shop' }, [{ filename: 'sales.csv', text: 'February' }]);
    expect(Object.fromEntries(files)).toEqual({ 'attached/sales.csv': 'January, corrected', 'attached/sales (2).csv': 'February' });
    expect(seen.find((m) => m.includes('Execute the following subtask'))).toContain('as the text in them: `attached/sales (2).csv`.');
  }, 30_000);

  it('asks nobody where the request needs none, or where there is none to start', async () => {
    const seen: string[] = [];
    const none = await start({ answer: model('{"use":"none"}', seen), payload: auto });
    await none.result;
    expect(seen.some((m) => m.startsWith('Does this request need'))).toBe(true);
    for (const more of [{ off: true }, { payload: { sandboxCan: [] } }, { payload: { sandboxCan: undefined } }, { payload: { sandboxCan: ['linux'] }, env: { LINUX_SANDBOX: 'off' } }, { payload: { fastAnswer: true, forceTier: 'auto' } }]) {
      const quiet: string[] = [];
      const r = await start({ answer: model(NEEDS, quiet), ...more, payload: { ...auto, ...more.payload } });
      expect((await r.result).output, JSON.stringify(more)).toBe('THE ANSWER');
      expect(quiet.some((m) => m.startsWith('Does this request need')), JSON.stringify(more)).toBe(false);
      expect(events(r.t, 'sandbox:offer')).toEqual([]);
    }
  }, 60_000);

  it('offers only what this tab can start', async () => {
    const seen: string[] = [];
    const r = await start({ answer: model('{"use":"linux","why":"x"}', seen), payload: { ...auto, sandboxCan: ['python'] } });
    await r.result;
    expect(events(r.t, 'sandbox:offer')).toEqual([]);
  }, 30_000);
});

/** The files of a sandbox, as its tools read and write them. It refuses one that is called so. */
const disk = (files: Map<string, string>) => async (tool: string, input: Record<string, unknown>): Promise<string> => {
  const path = String(input['path']);
  if (path.includes('refused')) throw new Error('no');
  if (tool === 'file_write') { files.set(path, Buffer.from(String(input['content']), 'base64').toString()); return 'ok'; }
  if (!files.has(path)) throw new Error(`No such file or directory: ${path}`);
  return files.get(path)!;
};

/** An uploaded text file; `text` is what was read from it. */
const doc = (filename: string, content: string | Buffer) => {
  const file = path.join(uploads(), `f-${Math.random()}`);
  fs.writeFileSync(file, content);
  return { filename, mime: 'text/csv', path: file, text: `the text of ${content.toString().slice(0, 20)}` };
};
const uploads = (): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-sbx-files-'));
  cleanup.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

describe('the question in the tab', () => {
  const about = { conversationId: 'c1', runtime: 'linux' as const, why: 'to run your script' };

  it('goes on without an answer after a while, and at once when the run is stopped', async () => {
    const t = tab();
    await expect(offerSandbox(t.transport, about, { limitMs: 10 })).resolves.toBe('timeout');
    const stop = new AbortController();
    const waiting = offerSandbox(t.transport, about, { signal: stop.signal });
    stop.abort();
    await expect(waiting).resolves.toBe('stopped');
    await expect(offerSandbox(t.transport, about, { signal: stop.signal })).resolves.toBe('stopped');
    const closed = t.emitted.filter((e) => e.event === 'sandbox:offer-closed').map((e) => (e.payload as { outcome: string }).outcome);
    expect(closed).toEqual(['timeout', 'stopped', 'stopped']);
    expect(t.handlers.get('sandbox:answer')?.size ?? 0).toBe(0);
  });

  it('puts the documents in under names that fit, and leaves out what does not go in', async () => {
    const files = new Map<string, string>();
    const docs = [
      doc('sales.csv', 'a'), doc('sales.csv', 'b'), { ...doc('C:\\old\\Bericht März.pdf', 'c'), mime: 'application/pdf' }, doc('../../.bashrc.txt', 'd'),
      doc('refused.txt', 'e'), doc('huge.csv', 'x'.repeat(2_000_000)), doc('', 'f'), { ...doc('gone.csv', 'g'), path: '/nowhere/at/all' },
    ];
    const put = await putDocuments({ request: disk(files) } as never, docs);
    expect(put).toEqual(['attached/sales.csv', 'attached/sales (2).csv', 'attached/Bericht März.pdf.txt', 'attached/bashrc.txt', 'attached/document.txt']);
    expect(files.get('attached/Bericht März.pdf.txt')).toBe('the text of c');
    expect([...files.keys()]).toEqual(put);
  });

  it('writes over nothing that is there: another file of that name, or what a run has made of the first one', async () => {
    const files = new Map([['attached/sales.csv', 'January, corrected by hand'], ['attached/sales (2).csv', 'something else']]);
    expect(await putDocuments({ request: disk(files) } as never, [doc('sales.csv', 'February')])).toEqual(['attached/sales (3).csv']);
    expect([...files.values()]).toEqual(['January, corrected by hand', 'something else', 'February']);
    // What cannot be looked at is taken for one that is there.
    const locked = async (tool: string) => { if (tool === 'file_read') throw new Error('attached/sales.csv is a directory; use file_list'); throw new Error('must not write'); };
    expect(await putDocuments({ request: locked } as never, [doc('sales.csv', 'February')])).toEqual([]);
  });

  it('copies a text file byte by byte, and not what was read from it', async () => {
    const wrote: Array<Record<string, unknown>> = [];
    const request = async (tool: string, input: Record<string, unknown>) => { if (tool === 'file_read') throw new Error('No such file or directory'); wrote.push(input); return 'ok'; };
    // Blank lines inside a value, both kinds of line ends, a mark at the start, spaces at the end, and one letter that is not UTF-8.
    const bytes = Buffer.concat([Buffer.from('\ufeffid,note\r\n1,"a\n\n\n\nb"\n2, x  \n\n'), Buffer.from([0xe4])]);
    await putDocuments({ request } as never, [doc('notes.csv', bytes)]);
    expect(wrote).toEqual([{ path: 'attached/notes.csv', content: bytes.toString('base64'), encoding: 'base64' }]);
  });

  it('ends with the run, also where the tab does not answer', async () => {
    const stop = new AbortController();
    const asked: string[] = [];
    const request = (tool: string, input: Record<string, unknown>, signal?: AbortSignal) => new Promise<string>((resolve, reject) => {
      asked.push(`${tool} ${String(input['path'])}`);
      if (tool === 'file_read') { reject(new Error('No such file or directory')); return; }
      signal?.addEventListener('abort', () => reject(new Error('stopped')), { once: true });
      queueMicrotask(() => stop.abort());
    });
    await expect(putDocuments({ request } as never, [doc('a.csv', 'a'), doc('b.csv', 'b')], stop.signal)).resolves.toEqual([]);
    expect(asked).toEqual(['file_read attached/a.csv', 'file_write attached/a.csv']);
  });
});
