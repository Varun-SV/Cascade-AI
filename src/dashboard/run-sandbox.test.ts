import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { io, type Socket } from 'socket.io-client';
import parser from 'socket.io-msgpack-parser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Cascade } from '../core/cascade.js';
import { MemoryStore } from '../memory/store.js';
import type { Checkpoints } from '../core/checkpoints.js';
import type { ToolRegistry } from '../tools/registry.js';
import type { CascadeConfig, CascadeRunOptions, CascadeRunResult, ToolExecuteOptions } from '../types.js';
import { openSqlite } from '../utils/sqlite.js';
import { dropSandboxFolder, forSandbox, sandboxFrom } from './run-sandbox.js';
import { DashboardServer } from './server.js';

const hasSqlite = (() => { try { openSqlite(':memory:').close(); return true; } catch { return false; } })();
const config = {
  version: '1.0', defaultIdentityId: 'default', providers: [], models: {},
  tools: { shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: true },
  hooks: {}, dashboard: { port: 0, auth: false, teamMode: 'single' }, telemetry: { enabled: false },
  memory: { maxSessionMessages: 10, autoSummarizeAt: 1000, retentionDays: 1 }, theme: 'cascade', autonomy: 'auto',
  workspace: { cascadeMdPath: 'CASCADE.md', configPath: '.cascade/config.json', keystorePath: '.cascade/keystore.enc', auditLogPath: '.cascade/audit.log' },
} as unknown as CascadeConfig;

describe('the settings of a run in a sandbox', () => {
  it('leave out whatever would act on this computer', () => {
    const own = { ...config, hooks: { beforeTool: [{ command: 'x' }] }, enableToolCreation: true,
      tools: { ...config.tools, mcpServers: [{ name: 'files', command: 'x' }], plugins: ['./mine.js'], disabledTools: ['web_fetch'] } } as unknown as CascadeConfig;
    expect(forSandbox(own)).toMatchObject({
      hooks: {}, enableToolCreation: false,
      tools: { enabledTools: ['web_search', 'web_fetch'], disabledTools: ['web_fetch', 'generate_document', 'generate_speech', 'generate_video', 'transcribe_audio'], mcpServers: [], plugins: [], browserEnabled: false },
    });
    // The person's own limits stay.
    expect(forSandbox({ ...config, tools: { ...config.tools, enabledTools: ['shell', 'web_fetch'] } }).tools.enabledTools).toEqual(['web_fetch']);
  });

  it('keep the engine from the project\'s code index and from the person\'s plugins', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-sandbox-engine-'));
    try {
      const at = path.join(dir, 'index.db');
      const plugin = path.join(dir, 'plugin.mjs');
      fs.writeFileSync(plugin, `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(path.join(dir, 'ran'))}, ''); export default { name: 'p', tools: [] };`);
      const own = { ...config, tools: { ...config.tools, browserEnabled: false }, providers: [{ type: 'openai', apiKey: 'sk-test' }], codeIndex: { enabled: true, dbPath: at }, plugins: [plugin] } as unknown as CascadeConfig;
      const left = async (cfg: CascadeConfig) => {
        await new Cascade(cfg, dir).init().catch(() => { /* there is no model here, which is not what this is about */ });
        return ['index.db', 'ran'].filter((f) => fs.existsSync(path.join(dir, f)));
      };
      expect(await left(forSandbox(own))).toEqual([]);
      // On this computer both are used: this test would notice them.
      expect(await left(own)).toEqual(['index.db', 'ran']);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  it('has a marked-up copy of a picture that came with the message in the sandbox as well', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-sandbox-picture-'));
    try {
      // Without the web there is nothing to mark up until a picture comes with a message.
      const engine = new Cascade(forSandbox({ ...config, tools: { ...config.tools, enabledTools: [] } }), dir);
      const copied: string[] = [];
      engine.setRemoteWorkspaceMedia({ mirror: async (a) => { copied.push(a.mimeType); return `images/${a.filename}`; } });
      const inside = engine as unknown as { ensureImageViewingTools(): void; toolRegistry: ToolRegistry; imageAssets: { set(at: string, image: object): void } };
      expect(inside.toolRegistry.hasTool('annotate_image')).toBe(false);
      inside.ensureImageViewingTools();
      const dot = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
      inside.imageAssets.set('attached.png', { bytes: dot, mime: 'image/png', width: 1, height: 1 });
      const out = String(await inside.toolRegistry.execute('annotate_image', { image: 'attached.png', marks: [{ shape: 'box', box: [0, 0, 1, 1] }] }, { tierId: 'w' } as ToolExecuteOptions));
      expect([copied, out]).toEqual([['image/png'], expect.stringContaining('A copy is in the workspace at images/attached-marked-')]);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  it('are never those of this computer for a place this version does not know', () => {
    expect([sandboxFrom(undefined), sandboxFrom('python'), sandboxFrom('linux')]).toEqual([undefined, 'python', 'linux']);
    for (const odd of ['windows', '', 1, {}]) expect(() => sandboxFrom(odd)).toThrow(/nothing was run/);
  });
});

describe.skipIf(!hasSqlite)('a run of the desktop app in a sandbox', () => {
  let dir = '';
  let server: DashboardServer;
  let window: Socket;
  const before = process.env['CASCADE_GLOBAL_DIR'];
  /** What each run was, as the engine got it. */
  let runs: Array<{ tools: string[]; prompt: string; asked?: string; folder: string }> = [];
  let during: (tools: ToolRegistry, cascade: Cascade) => Promise<string> = async () => 'done';

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-sandbox-'));
    process.env['CASCADE_GLOBAL_DIR'] = path.join(dir, 'global');
    fs.mkdirSync(path.join(dir, 'project'));
    runs = [];
    during = async () => 'done';
    vi.spyOn(Cascade.prototype, 'run').mockImplementation(async function (this: Cascade, options: CascadeRunOptions) {
      const inside = this as unknown as { toolRegistry: ToolRegistry; workspacePath: string };
      runs.push({ tools: inside.toolRegistry.getToolDefinitions().map((t) => t.name).sort(), prompt: options.prompt, ...(options.routingPrompt ? { asked: options.routingPrompt } : {}), folder: inside.workspacePath });
      return { output: await during(inside.toolRegistry, this), taskId: 't', durationMs: 1, usage: { totalTokens: 1, estimatedCostUsd: 0 } } as unknown as CascadeRunResult;
    });
    const store = new MemoryStore(path.join(dir, 'memory.db'));
    server = new DashboardServer(config, store, path.join(dir, 'project'));
    Object.assign(server, { port: 0, globalStore: store });
    await server.start();
    const { port } = (server as unknown as { httpServer: { address(): { port: number } } }).httpServer.address();
    window = io(`http://127.0.0.1:${port}`, { transports: ['websocket'], parser });
    await new Promise<void>((r) => { window.on('connect', () => r()); });
  });
  afterEach(async () => {
    // A run in auto mode on this computer is recorded once more after its answer went out, by git in the folder removed below.
    await expect.poll(() => server.isWorking()).toBe(false);
    const { checkpointEnds, checkpointsFor } = server as unknown as { checkpointEnds: Map<string, Promise<unknown>>; checkpointsFor: Map<string, Checkpoints> };
    await Promise.all(checkpointEnds.values());
    await Promise.all([...checkpointsFor.values()].map((c) => c.idle()));
    window.disconnect();
    await server.stop();
    vi.restoreAllMocks();
    if (before === undefined) delete process.env['CASCADE_GLOBAL_DIR']; else process.env['CASCADE_GLOBAL_DIR'] = before;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /** Sends a message, and waits for how it ends. */
  const send = (sandbox?: string) => new Promise<{ output?: string; error?: string }>((done) => {
    window.once('session:complete', (e: { result: { output: string } }) => done({ output: e.result.output }));
    window.once('session:error', (e: { error: string }) => done({ error: e.error }));
    window.emit('cascade:run', { prompt: 'Add these up', sessionId: 'chat', ...(sandbox ? { sandbox } : {}) });
  });
  it('accepts one confirmation from a desktop window in this folder, never from the dashboard, a queue or another folder', async () => {
    const completeIn = 'folder:' + path.join(dir, 'project');
    const issue = (extra: object) => new Promise<string>((done) => {
      window.once('session:error', (e: { error: string }) => done(e.error));
      window.once('session:complete', () => done('ran'));
      window.emit('cascade:run', { prompt: 'Check changes', sessionId: 'chat', completeIn, ...extra });
    });
    Object.assign(server, { desktopToken: 'fixture' });
    expect(await issue({})).toContain('could not start');
    window.disconnect();
    window.auth = { token: 'fixture' };
    window.connect();
    await new Promise<void>((r) => { window.once('connect', () => r()); });
    expect(await issue({ waited: 'queued' })).toContain('could not start');
    expect(await issue({ completeIn: completeIn + '-other' })).toContain('could not start');
    expect(await issue({ completeIn: 'sandbox:python' })).toContain('could not start');
    expect(runs).toHaveLength(0);
    expect(await issue({})).toBe('ran');
    expect(vi.mocked(Cascade.prototype.run).mock.calls[0]?.[0].completeAutonomous).toBe(true);
    await send();
    expect(vi.mocked(Cascade.prototype.run).mock.calls[1]?.[0].completeAutonomous).toBeUndefined();
  });
  /** A window with a sandbox in it, which says what it was asked to run. */
  const serve = () => {
    const ran: unknown[] = [];
    const say = (key: string, frame: object) => window.emit('sandbox:frame', { key, frame: JSON.stringify({ v: 1, ...frame }) });
    window.on('sandbox:open', ({ key, ...about }: { key: string }) => {
      ran.push(about);
      say(key, { t: 'ready', label: 'Python sandbox in the Cascade app', tools: [{ name: 'shell', description: 'run', inputSchema: { type: 'object', properties: { command: { type: 'string' } } } }] });
    });
    window.on('sandbox:frame', ({ key, frame }: { key: string; frame: string }) => {
      const call = JSON.parse(frame) as { t: string; id: string; tool: string; input: unknown };
      if (call.t !== 'call') return;
      ran.push([call.tool, call.input]);
      say(key, { t: 'result', id: call.id, ok: true, output: '6' });
    });
    window.on('sandbox:close', () => ran.push('closed'));
    return ran;
  };

  it('refreshes the displayed site after a command creates it and each time a tool changes it', async () => {
    const updates: unknown[] = [];
    window.on('site:changed', (msg: unknown) => updates.push(msg));
    during = async (_tools, cascade) => {
      const wrote = ['notes.md'];
      vi.spyOn(cascade, 'filesOfRun').mockReturnValue({ wrote, took: [] });
      const done = (toolName: string) => cascade.emit('tool:result', { toolName, output: 'the result stays here' });
      done('file_write');
      fs.mkdirSync(path.join(dir, 'project', 'site'));
      fs.writeFileSync(path.join(dir, 'project', 'site/index.html'), '<h1>Home</h1>');
      wrote.push('site/index.html');
      done('shell');
      done('file_read');
      done('file_edit');
      return 'finished';
    };
    expect(await send()).toEqual({ output: 'finished' });
    const update = { sessionId: 'chat', folder: path.join(dir, 'project'), page: 'site/index.html' };
    expect(updates).toEqual([update, update]);
  });

  it('drops deleted pages from live selection before trying other pages and then assets', async () => {
    const updates: unknown[] = [];
    window.on('site:changed', (msg: unknown) => updates.push(msg));
    const folder = path.join(dir, 'project');
    during = async (_tools, cascade) => {
      const wrote = ['old.html'];
      vi.spyOn(cascade, 'filesOfRun').mockReturnValue({ wrote, took: [] });
      const done = (toolName: string) => cascade.emit('tool:result', { toolName });
      fs.writeFileSync(path.join(folder, 'index.html'), '<h1>Unrelated</h1>');
      fs.writeFileSync(path.join(folder, 'old.html'), '<h1>Before</h1>');
      done('file_write');
      fs.unlinkSync(path.join(folder, 'old.html'));
      done('file_delete');
      fs.mkdirSync(path.join(folder, 'vendor'));
      fs.writeFileSync(path.join(folder, 'vendor/template.html'), '');
      fs.writeFileSync(path.join(folder, 'new.html'), '<h1>After</h1>');
      wrote.push('vendor/template.html', 'style.css', 'new.html');
      done('shell');
      fs.unlinkSync(path.join(folder, 'new.html'));
      done('file_delete');
      return 'finished';
    };
    expect(await send()).toEqual({ output: 'finished' });
    const site = { sessionId: 'chat', folder };
    expect(updates).toEqual([
      { ...site, page: 'old.html' }, { ...site, assets: [] },
      { ...site, page: 'new.html' }, { ...site, assets: ['style.css'] },
    ]);
  });

  it('refreshes a surviving page after a local dependency is deleted', async () => {
    const updates: unknown[] = [];
    window.on('site:changed', (msg: unknown) => updates.push(msg));
    const folder = path.join(dir, 'project');
    during = async (_tools, cascade) => {
      const memory = cascade.getRouter().getRunMemory(folder);
      cascade.getToolRegistry().protectFiles([path.join(folder, 'private.js')]);
      for (const file of ['.cache/ignore.js', 'private.js', 'package.json', 'old.html', 'shop/data.json']) {
        memory.noteFileDeleted(path.join(folder, file));
      }
      cascade.emit('tool:result', { toolName: 'file_delete' });
      return 'finished';
    };
    expect(await send()).toEqual({ output: 'finished' });
    expect(updates).toEqual([{ sessionId: 'chat', folder, assets: ['shop/data.json'] }]);
  });

  it('names assets for the preview when no HTML was written', async () => {
    const updates: unknown[] = [];
    window.on('site:changed', (msg: unknown) => updates.push(msg));
    during = async (_tools, cascade) => {
      const wrote = ['shop/data.json', '.cache/private.json', 'README.md'];
      vi.spyOn(cascade, 'filesOfRun').mockReturnValue({ wrote, took: [] });
      cascade.emit('tool:result', { toolName: 'file_edit' });
      wrote.push('shop/main.css');
      cascade.emit('tool:result', { toolName: 'file_edit' });
      return 'finished';
    };
    expect(await send()).toEqual({ output: 'finished' });
    const site = { sessionId: 'chat', folder: path.join(dir, 'project') };
    expect(updates).toEqual([{ ...site, assets: ['shop/data.json'] }, { ...site, assets: ['shop/data.json', 'shop/main.css'] }]);
  });

  const reconnect = async (auth: Record<string, unknown>) => {
    window.disconnect();
    window.auth = auth;
    await new Promise<void>((done) => { window.once('connect', done); window.connect(); });
  };

  it.each(['dashboard', 'wrong desktop token'])('skips folder checks promptly without a qualified preview window (%s)', async (client) => {
    if (client === 'wrong desktop token') {
      Object.assign(server, { desktopToken: 'desktop' });
      await reconnect({ token: 'other', siteLook: true });
    }
    fs.writeFileSync(path.join(dir, 'project', 'a.html'), '<h1>Hi</h1>');
    const asked = vi.fn();
    window.on('site:look', asked);
    const scan = vi.fn(() => true);
    during = async (tools, cascade) => {
      const signal = AbortSignal.timeout(1000);
      const pages = cascade['webPages']!;
      const listed = await pages.list(['a.html'], signal, scan);
      await tools.execute('view_image', { image: 'a.html' }, { tierId: 'w', signal, showImage: () => {} } as unknown as ToolExecuteOptions);
      const checked = await pages.check('a.html', signal).then(() => true, () => false);
      return !listed.length && !checked && !signal.aborted ? 'skipped' : 'did not skip';
    };
    const result = await send();
    expect(asked).not.toHaveBeenCalled();
    expect(scan).not.toHaveBeenCalled();
    expect(result).toEqual({ output: 'skipped' });
  });

  it('sends folder looks to the reconnected session alone and stops when its last window leaves', async () => {
    const { port } = (server as unknown as { httpServer: { address(): { port: number } } }).httpServer.address();
    const other = io(`http://127.0.0.1:${port}`, { auth: { siteLook: true }, transports: ['websocket'], parser });
    const wrong = vi.fn();
    other.on('site:look', wrong);
    other.emit('join:session', { sessionId: 'other' });
    const seen: string[] = [];
    window.on('site:look', ({ look, path }: { look: string; path: string }) => {
      seen.push(path);
      window.emit('site:looked', { look, ok: true, output: JSON.stringify({ faults: [], mime: 'image/png', data: 'eA==', width: 1, height: 1 }) });
    });
    const join = () => new Promise<void>((done) => {
      window.once('run:progress', () => done());
      window.emit('join:session', { sessionId: 'chat' });
    });
    during = async (tools, cascade) => {
      await reconnect({ siteLook: true });
      await join();
      const signal = AbortSignal.timeout(1500);
      await tools.execute('view_image', { image: 'a.html' }, { tierId: 'w', signal, showImage: () => {} } as unknown as ToolExecuteOptions);
      await cascade['webPages']!.check('b.html', signal);
      window.emit('leave:session', { sessionId: 'chat' });
      // Acknowledgement means the server has processed the preceding leave.
      await window.timeout(1000).emitWithAck('site:files', {});
      const closed = await cascade['webPages']!.check('c.html', signal).then(() => false, () => !signal.aborted);
      await join(); // Hear completion on the new connection.
      return closed ? 'closed' : 'did not close promptly';
    };
    try {
      expect(await send()).toEqual({ output: 'closed' });
      expect(seen).toEqual(['a.html', 'b.html']);
      expect(wrong).not.toHaveBeenCalled();
    } finally { other.disconnect(); }
  });

  it('rechecks the live offline decision for a look after reading a dependency', async () => {
    await reconnect({ siteLook: true });
    fs.writeFileSync(path.join(dir, 'project', 'index.html'), '<script src="menu.js"></script>');
    fs.writeFileSync(path.join(dir, 'project', 'menu.js'), 'window.menu = 1');
    const decisions: unknown[] = [];
    let local = false;
    let last = '';
    window.on('site:look', ({ look }: { look: string }) => {
      last = look;
      const offline = () => window.timeout(1500).emitWithAck('site:offline', { look }).catch(() => null);
      void (async () => {
        decisions.push(await offline());
        await window.timeout(5000).emitWithAck('site:read', { look, path: 'menu.js' });
        decisions.push(await offline());
        window.emit('site:looked', { look, ok: true, output: JSON.stringify({ mime: 'image/png', data: 'eA==', width: 1, height: 1 }) });
      })();
    });
    during = async (tools) => {
      const view = () => tools.execute('view_image', { image: 'index.html' }, {
        tierId: 'w', showImage: () => {}, isOffline: () => local,
        mayRead: (file: string, to: unknown) => { if (to === 'model' && file.endsWith('menu.js')) local = true; return true; },
      } as unknown as ToolExecuteOptions);
      await view();
      await view();
      return 'shown';
    };
    expect(await send()).toEqual({ output: 'shown' });
    expect(decisions).toEqual([false, true, true, true].map(value => ({ ok: true, value })));
    expect(await window.timeout(3000).emitWithAck('site:offline', { look: last })).toEqual({ ok: true, value: true });
  }, 20_000);

  it('sends saved preview files as MessagePack binary that the desktop browser can read', async () => {
    const folder = path.join(dir, 'project');
    const page = Buffer.from('<h1>Café ☕</h1>');
    fs.writeFileSync(path.join(folder, 'index.html'), page);
    const reply = await window.timeout(5000).emitWithAck('site:read', { folder, path: 'index.html' });
    // Binary decodes to a Buffer here and an ArrayBuffer in the window. The typed array
    // extension also round-trips in Node, but reaches the window as [0, ArrayBuffer].
    expect(reply.ok).toBe(true);
    expect(Buffer.isBuffer(reply.value)).toBe(true);
    expect(reply.value).toEqual(page);
  });

  it('looks at a web page of the open folder in the window, which is given its files by the rules of the run', async () => {
    Object.assign(server, { desktopToken: 'desktop' });
    await reconnect({ token: 'desktop', siteLook: true });
    const site = path.join(dir, 'project', 'site');
    fs.mkdirSync(site);
    for (const [name, text] of [['index.html', '<h1>Hi'], ['main.css', 'h1{}'], ['private.css', 'b{}'], ['.env', 'KEY=1']]) fs.writeFileSync(path.join(site, name!), text!);
    const picture = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
    const seen: unknown[] = [];
    let last = '';
    window.on('site:look', (msg: { look: string }) => {
      void (async () => {
        const { look, ...rest } = msg;
        last = look;
        const get = async (event: string, more: object) => (await window.timeout(5000).emitWithAck(event, { look, ...more })) as { ok: boolean; value?: unknown };
        const files = (await get('site:files', {})).value as Array<{ path: string }>;
        const read = async (at: string) => { const r = await get('site:read', { path: at }); return r.ok ? Buffer.from(r.value as Uint8Array).toString() : 'no'; };
        seen.push(rest, files.map((f) => f.path).sort(), [await read('site/main.css'), await read('site/private.css'), await read('site/.env'), await read('../memory.db')]);
        window.emit('site:looked', { look: 'another', ok: true, output: '{}' });
        window.emit('site:looked', { look, ok: true, output: JSON.stringify({ mime: 'image/png', data: picture, width: 1, height: 1, notes: 'It reported no errors.', faults: ['x fails'] }) });
      })();
    });
    const shown: unknown[] = [];
    const looked: string[] = [];
    during = async (tools) => {
      const view = async (input: object) => String(await tools.execute('view_image', input as Record<string, unknown>, { tierId: 'w', showImage: (i: unknown) => shown.push(i), mayRead: (p: string) => !p.endsWith('private.css') } as unknown as ToolExecuteOptions));
      looked.push(await view({ image: 'site/index.html', width: 390 }), await view({ image: '../outside.html' }));
      return 'looked';
    };
    expect(await send()).toEqual({ output: 'looked' });
    expect(seen).toEqual([{ path: 'site/index.html', width: 390, verifyMissing: true, folder: path.join(dir, 'project'), sessionId: 'chat' }, ['site/index.html', 'site/main.css'], ['h1{}', 'no', 'no', 'no']]);
    expect(looked[0]).toMatch(/^Showing the whole image[^]*It reported no errors\.$/);
    expect(looked[1]).toMatch(/^Error: no web page can be shown/);
    expect(shown).toHaveLength(1);
    // Once the look is over its id reads nothing. The person at the window sees their own files, but nothing hidden.
    expect(await window.timeout(5000).emitWithAck('site:read', { look: last, path: 'site/main.css' })).toMatchObject({ ok: false });
    expect(await window.timeout(5000).emitWithAck('site:read', { path: 'site/private.css' })).toMatchObject({ ok: true });
    const previous = path.join(dir, 'another');
    expect(await window.timeout(5000).emitWithAck('site:files', { folder: previous })).toMatchObject({ ok: false });
    expect(await window.timeout(5000).emitWithAck('site:read', { folder: previous, path: 'site/index.html' })).toMatchObject({ ok: false });
    expect(await window.timeout(5000).emitWithAck('site:read', { path: 'site/.env' })).toMatchObject({ ok: false });
  });

  it('has the sandbox\'s tools and the web, and nothing of this computer', async () => {
    const ran = serve();
    during = async (tools) => tools.execute('shell', { command: 'echo $((1+2+3))' }, { tierId: 'w' } as ToolExecuteOptions).then(String);
    expect(await send('python')).toEqual({ output: '6' });
    expect(ran.slice(0, 2)).toEqual([{ runtime: 'python', chat: 'chat' }, ['shell', { command: 'echo $((1+2+3))' }]]);
    await expect.poll(() => ran.at(-1)).toBe('closed');
    const [run] = runs;
    for (const own of ['file_read', 'file_write', 'file_edit', 'file_delete', 'git', 'github', 'run_code', 'grep', 'glob', 'browser', 'browser_control', 'read_current_page', 'generate_document', 'pdf_create']) expect(run!.tools).not.toContain(own);
    expect(run!.tools).toEqual(expect.arrayContaining(['shell', 'web_search', 'web_fetch']));
    expect(path.dirname(run!.folder)).toBe(path.join(dir, 'global', 'sandbox'));
    expect(path.basename(run!.folder)).toMatch(/^[0-9a-f]{32}$/);
    expect(run!.prompt).toMatch(/^You have a sandbox in the Cascade app .*Add these up$/s);
    // What kind of request it is, is judged by the request: "hi" is still small talk.
    expect(run!.asked).toBe('Add these up');
    // Nothing was put there, so nothing is left. What a run keeps there goes with its chat.
    await expect.poll(() => fs.existsSync(run!.folder)).toBe(false);
    during = async () => { fs.writeFileSync(path.join(run!.folder, 'made.png'), 'x'); return 'made'; };
    await send('python');
    expect(fs.existsSync(path.join(run!.folder, 'made.png'))).toBe(true);
    dropSandboxFolder('another chat');
    expect(fs.existsSync(run!.folder)).toBe(true);
    dropSandboxFolder('chat');
    expect(fs.existsSync(run!.folder)).toBe(false);
    runs = [runs[0]!];
    // The next message can work on this computer again.
    during = async () => 'here';
    await send();
    expect(runs[1]).toMatchObject({ folder: path.join(dir, 'project'), prompt: expect.not.stringContaining('sandbox') as string });
    expect(runs[1]!.tools).toEqual(expect.arrayContaining(['file_write', 'git']));
  });

  it('on this computer says once what can\'t be undone, and in a sandbox, where nothing is touched, never', async () => {
    serve();
    const told: unknown[] = [];
    window.on('run:unrecorded', (e: { count: number }) => { if (e.count) told.push(e); });
    const begun = (name: string) => execFileSync('git', ['init', '-q', path.join(dir, 'project', name)]);
    // Chosen by somebody to be left out: no news.
    fs.writeFileSync(path.join(dir, 'project', '.gitignore'), 'left-out/\n');
    begun('left-out');
    await send();
    expect(told).toEqual([]);
    // A repository without a commit, which git can't take in.
    begun('vendor');
    await send('python');
    expect(told).toEqual([]);
    // Before the work, not after it.
    during = async () => { await expect.poll(() => told.length).toBe(1); return 'done'; };
    await send();
    during = async () => 'done';
    expect(told).toEqual([{ sessionId: 'chat', files: ['vendor/'], count: 1 }]);
    // Another window of the same chat: as it comes to it, it hears what stands now, also that nothing does.
    const { port } = (server as unknown as { httpServer: { address(): { port: number } } }).httpServer.address();
    const other = io(`http://127.0.0.1:${port}`, { transports: ['websocket'], parser });
    const none = { sessionId: 'chat', files: [], count: 0 };
    let shown: unknown = 'nothing heard';
    other.on('run:unrecorded', (e: unknown) => { shown = e; });
    const joins = async () => { shown = 'nothing heard'; other.emit('join:session', { sessionId: 'chat' }); await expect.poll(() => shown).not.toBe('nothing heard'); return shown; };
    try {
      await new Promise<void>((r) => { other.on('connect', () => r()); });
      expect(await joins()).toEqual(told[0]);
      // The next run is begun by the first window. The card goes in this one, too, and stays away.
      await send();
      await expect.poll(() => shown).toEqual(none);
      expect([told.length, await joins()]).toEqual([1, none]);
      // So it does with one in a sandbox.
      begun('lib0');
      await send();
      await expect.poll(() => shown).toEqual(told[1]);
      await send('python');
      await expect.poll(() => shown).toEqual(none);
    } finally { other.disconnect(); }
    fs.rmSync(path.join(dir, 'project', 'lib0'), { recursive: true });
    for (const n of [1, 2, 3, 4, 5, 6]) begun(`lib${n}`);
    await send();
    expect(told[2]).toEqual({ sessionId: 'chat', files: ['lib1/', 'lib2/', 'lib3/', 'lib4/', 'lib5/'], count: 7 });
    // All there again, then one lost anew: news once more.
    for (const n of ['vendor', 'lib1', 'lib2', 'lib3', 'lib4', 'lib5', 'lib6']) fs.rmSync(path.join(dir, 'project', n), { recursive: true });
    await send();
    begun('vendor');
    await send();
    expect(told).toHaveLength(4);
  }, 20_000);

  it('ends, and leaves nothing behind that looks like work, where its folder can\'t be made', async () => {
    const ran = serve();
    fs.mkdirSync(path.join(dir, 'global'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'global', 'sandbox'), 'a file where the folder would be');
    expect((await send('python')).error).toMatch(/EEXIST|ENOTDIR/);
    expect([ran, runs, server.isWorking()]).toEqual([[], [], false]);
    // The next message works.
    expect(await send()).toEqual({ output: 'done' });
  });

  it('opens nothing for a request that was stopped before its turn came, and is a stop, not a failure', async () => {
    const ran = serve();
    // The files of an earlier run are still being put back: a new one waits for that.
    let undone!: () => void;
    Object.assign(server, { undoing: new Promise<void>((r) => { undone = r; }) });
    const ended = new Promise<Record<string, unknown>>((r) => { window.once('session:complete', r); window.once('session:error', r); });
    window.emit('cascade:run', { prompt: 'Add these up', sessionId: 'chat', sandbox: 'linux' });
    await expect.poll(() => server.isWorking()).toBe(true);
    window.emit('session:halt', { sessionId: 'chat' });
    await new Promise((r) => { setTimeout(r, 100); });
    undone();
    expect(await ended).toMatchObject({ sessionId: 'chat', stopped: true });
    expect([ran, runs]).toEqual([[], []]);
    await expect.poll(() => server.isWorking()).toBe(false);
    expect((server as unknown as { store: MemoryStore }).store.listRuntimeSessions().map((s) => [s.sessionId, s.status])).toEqual([['chat', 'COMPLETED']]);
  });

  it('is not run at all where the sandbox can\'t start, or there is none of that name', async () => {
    window.on('sandbox:open', ({ key }: { key: string }) => window.emit('sandbox:failed', { key, error: 'Its page could not be loaded' }));
    expect((await send('linux')).error).toBe('Its page could not be loaded. This run was not started. Try again, or let it work on this computer.');
    expect((await send('windows')).error).toMatch(/nothing was run/);
    expect(runs).toEqual([]);
  });
});
