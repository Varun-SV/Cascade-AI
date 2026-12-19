import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Socket } from 'socket.io';
import { Cascade } from '#cascade-ai';
import { SandboxRunError, openSandboxForRun, type SandboxTransport } from './browser-sandbox.js';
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
  return { transport, emitted, fire, handlers };
}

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

describe('a run started with sandbox: python', () => {
  async function start(opts: { off?: boolean; payload?: Record<string, unknown>; env?: Record<string, string> } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-sbx-run-'));
    const store = new CloudStore(path.join(dir, 'cloud.db'));
    cleanup.push(() => { store.close(); fs.rmSync(dir, { recursive: true, force: true }); });
    const user = store.upsertUser({ provider: 'github', providerId: 'alice', email: 'a@example.com', name: 'Alice', avatar: null });
    const stub = await startStubOpenAIServer();
    cleanup.push(() => stub.close());
    const env = loadEnv({
      PORT: '8787', SESSION_SECRET: 'x'.repeat(20), DATA_DIR: dir, WEB_ORIGIN: 'http://localhost:5173',
      OAUTH_REDIRECT_BASE_URL: 'http://localhost:8787', MAX_COST_PER_RUN_USD: '1', ...(opts.off ? { BROWSER_SANDBOX: 'off' } : {}),
      PYTHON_SANDBOX_ORIGIN: 'http://127.0.0.1:5174', ...opts.env,
    });
    const t = tab();
    // What socket.ts hands a run: the connection behind a transport that can be re-pointed. It has no id.
    const transport = new RebindableTransport(t.transport as unknown as Socket, () => {}, () => 'client-run-1');
    const payload = parseChatRunPayload({
      prompt: 'hello', runId: 'client-run-1', sandbox: 'python', ...opts.payload,
      providers: [{ type: 'openai-compatible', baseUrl: stub.url, apiKey: 'test-key', model: 'stub-model' }],
    });
    return { t, store, userId: user.id, result: runChatTurn(payload, { env, store, userId: user.id, socket: transport }) };
  }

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
