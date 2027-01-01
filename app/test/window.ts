// The desktop's window in a browser: its built page, a backend that says what it is told to, and a
// stand-in for what Electron gives the page. For app/src/window.browser.test.ts.

import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { Server } from 'socket.io';
import parser from 'socket.io-msgpack-parser';
import type { Browser, Page } from 'playwright';
import type { FileChange } from '../../src/dashboard/changes.js';

const TYPES: Record<string, string> = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.woff2': 'font/woff2' };
const ago = (hours: number): string => new Date(Date.now() - hours * 3_600_000).toISOString();
const chat = (sessionId: string, title: string, workspacePath: string, hours: number) => ({ sessionId, title, workspacePath, status: 'COMPLETED', startedAt: ago(hours + 0.1), updatedAt: ago(hours), latestPrompt: title });

export const CHATS = [
  chat('fix', 'Fix session refresh', '/home/v/cascade', 0.1), chat('docs', 'Write release notes', '/home/v/cascade', 2),
  chat('audio', 'Investigate audio clipping', '/home/v/audio', 5),
];
const ANSWER = 'Two requests refreshed the same session at once. They now **share one refresh**.\n\n```ts\npending ??= refreshToken();\n```\n\n| Case | Now |\n|---|---|\n| Two at once | one refresh |\n';

/** What a run did to three files: one changed, one made, one a picture. */
export const CHANGES: FileChange[] = [
  { filePath: '/home/v/cascade/src/auth/session.ts', added: 4, removed: 1, parts: [
    { was: 1, is: 1, lines: [' import { refreshToken } from "./api";', ' ', '+let pending: Promise<string> | null = null;', '+', ' export function refreshSession() {', '-  return refreshToken();', '+  pending ??= refreshToken().finally(() => { pending = null; });', '+  return pending;', ' }'] },
    { was: 41, is: 44, lines: [' // The end.'] },
  ] },
  { filePath: '/home/v/cascade/src/auth/session.test.ts', added: 2, removed: 0, made: true, parts: [{ was: 0, is: 1, lines: ['+it("shares one refresh", async () => {', '+});'] }] },
  { filePath: '/home/v/cascade/docs/flow.png', added: 0, removed: 0, noText: true, parts: [] },
];

/** What Insights is told, of an app that was used and of one that was not. */
const day = (n: number): string => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
const INSIGHTS: Record<string, { some: unknown; none: unknown }> = {
  '/api/costs': {
    some: {
      totalCostUsd: 12.84, totalTokens: 4_210_000, totalSessions: 31, totalRuns: 96, budget: { dailyBudgetUsd: 5 },
      perDay: Array.from({ length: 30 }, (_, i) => ({ date: day(29 - i), costUsd: i === 29 ? 1.9 : i % 7 > 4 ? 0 : Math.round(Math.abs(Math.sin(i * 1.7)) * 140) / 100, tokens: 1000 * i, runs: i % 7 > 4 ? 0 : 1 + (i % 4) })),
      topSessions: [{ sessionId: 'fix', title: 'Fix session refresh', costUsd: 2.31 }, { sessionId: 'docs', title: 'Write release notes', costUsd: 0.84 }, { sessionId: 'gone', title: 'A chat that was deleted', costUsd: 0.006 }],
    },
    none: { totalCostUsd: 0, totalTokens: 0, totalSessions: 0, totalRuns: 0, budget: {}, perDay: Array.from({ length: 30 }, (_, i) => ({ date: day(29 - i), costUsd: 0, tokens: 0, runs: 0 })), topSessions: [] },
  },
  '/api/schedules': {
    some: [{ id: 's1', name: 'Commits of yesterday', cronExpression: '30 8 * * 1-5', prompt: 'Sum up yesterday’s commits, and say what looks risky.', enabled: true, lastRun: ago(20) }, { id: 's2', name: 'Check the links', cronExpression: '0 9 1 * *', prompt: 'Open every link in the docs.', enabled: false }],
    none: [],
  },
  '/api/audit-chain': {
    some: { total: 412, entries: [{ id: 'e1', timestamp: ago(0.2), eventType: 'tool_call', tierId: 'T3_a', payload: '{"tool":"file_edit","path":"src/auth/session.ts"}' }, { id: 'e2', timestamp: ago(0.3), eventType: 'run_started', tierId: 'root', payload: '{}' }] },
    none: { total: 0, entries: [] },
  },
  '/api/audit/verify': { some: { ok: true, entries: 412 }, none: { ok: true, entries: 0 } },
  '/api/knowledge': {
    some: { facts: [{ entity: 'session.ts', relation: 'exports', value: 'refreshSession, which shares one refresh between callers', sourceWorker: 'T3_a', timestamp: ago(2) }, { entity: 'tests', relation: 'run with', value: 'npm test', sourceWorker: 'T3_b', timestamp: ago(30) }] },
    none: { facts: [] },
  },
  '/api/knowledge/fact/history': { some: { history: [{ value: 'yarn test', validFrom: ago(90), validTo: ago(30), change: 'updated' }] }, none: { history: [] } },
};

export interface Told { event: string; data: Record<string, unknown> }
export interface Window extends Page { problems: string[] }

/** Plays the Python sandbox's page: it starts, runs what it is told by saying so, and has a file. */
const RUNNER = `<!doctype html><script>addEventListener('message', (e) => {
  const port = e.ports[0]; if (!port) return;
  const files = { 'out/sum.csv': 'total\\n1234\\n' };
  port.onmessage = ({ data: m }) => {
    if (m.type === 'boot') setTimeout(() => port.postMessage({ type: 'booted', packages: [] }), 400);
    if (m.type === 'call') {
      if (m.tool === 'file_write') { const { path, content } = JSON.parse(m.input); files[path] = content; }
      port.postMessage({ type: 'result', id: m.id, json: JSON.stringify({ ok: true, output: 'ran ' + m.input }) });
    }
    if (m.type === 'files') port.postMessage({ type: 'files', id: m.id, json: JSON.stringify(Object.entries(files).map(([path, text]) => ({ path, size: text.length }))) });
    if (m.type === 'read') port.postMessage({ type: 'read', id: m.id, bytes: new TextEncoder().encode(files[m.path]) });
  };
  port.postMessage({ type: 'ready', protocol: 1 });
});</script>`;

export async function startWindow(dist: string, browser: Browser) {
  /** What the window told the backend. */
  const told: Told[] = [];
  let uploads: Promise<void> = Promise.resolve();
  /** By chat: what its runs changed. */
  const changed = new Map<string, FileChange[]>();
  let chats: Promise<void> = Promise.resolve();
  let lost = '';
  const deleted = new Set<string>();
  /** A chat that is being worked on. */
  let busy = '';
  let insights: 'some' | 'none' = 'some';
  const server = http.createServer((req, res) => {
    const { pathname } = new URL(req.url ?? '/', 'http://x');
    const insight = INSIGHTS[pathname];
    if (insight && req.method === 'GET') { res.end(JSON.stringify(insights === 'none' ? insight.none : insight.some)); return; }
    if (/^\/api\/(schedules|knowledge)/.test(pathname)) {
      let body = '';
      req.on('data', (part: Buffer) => { body += part.toString(); }).on('end', () => { told.push({ event: `${req.method} ${pathname}`, data: JSON.parse(body || '{}') as Record<string, unknown> }); res.end('{"ok":true}'); });
      return;
    }
    if (pathname === '/python/runner.html') { res.setHeader('Content-Type', 'text/html'); res.end(RUNNER); return; }
    if (pathname === '/api/runtime') { res.end(JSON.stringify({ sessions: CHATS.filter((c) => !deleted.has(c.sessionId)) })); return; }
    if (pathname === '/api/projects' && req.method === 'DELETE') {
      let body = '';
      req.on('data', (part: Buffer) => { body += part.toString(); }).on('end', () => {
        // As Express does: what is not called JSON is not read as that.
        const { folder } = (req.headers['content-type'] === 'application/json' ? JSON.parse(body) : {}) as { folder?: string };
        if (folder === undefined) { res.statusCode = 400; res.end('{}'); return; }
        const ids = CHATS.filter((c) => c.workspacePath === folder && !deleted.has(c.sessionId)).map((c) => c.sessionId);
        if (ids.some((id) => id === busy)) { res.statusCode = 409; res.end('{}'); return; }
        told.push({ event: 'DELETE project', data: { folder, ids } });
        for (const id of ids) deleted.add(id);
        res.end(JSON.stringify({ ok: true, ids }));
      });
      return;
    }
    const [, id, what] = /^\/api\/sessions\/([^/]+)\/(changes|revert-file|keep-changes|rollback)$/.exec(pathname) ?? [];
    if (id && what === 'changes') { res.end(JSON.stringify({ folder: '/home/v/cascade', changes: changed.get(id) ?? [] })); return; }
    if (id && what) {
      let body = '';
      req.on('data', (part: Buffer) => { body += part.toString(); }).on('end', () => {
        const data = JSON.parse(body || '{}') as { filePath?: string };
        told.push({ event: what, data });
        changed.set(id, (changed.get(id) ?? []).filter((c) => data.filePath && c.filePath !== data.filePath));
        res.end(JSON.stringify({ ok: true, ...(what === 'rollback' ? { message: '2 files put back.' } : {}) }));
      });
      return;
    }
    if (/^\/api\/sessions\/[^/]+$/.test(pathname)) {
      if (req.method === 'DELETE') told.push({ event: 'DELETE', data: { pathname } });
      const said = [['user', 'Fix the sign-in loop'], ['assistant', ANSWER]].map(([role, content], i) => ({ id: `${pathname}${i}`, role, content, timestamp: ago(1) }));
      void (async () => { await chats; if (lost === pathname.split('/').at(-1)) res.statusCode = 500; res.end(JSON.stringify({ messages: said })); })();
      return;
    }
    if (pathname === '/api/attachments') { void (async () => { await uploads; res.end(JSON.stringify({ id: 'pic', kind: 'image', mime: 'image/png', filename: 'shot.png', size: 9 })); })(); return; }
    const file = path.join(dist, pathname === '/' ? 'index.html' : pathname);
    if (pathname.startsWith('/api') || !file.startsWith(dist) || !fs.existsSync(file)) { res.statusCode = 404; res.end('{}'); return; }
    res.setHeader('Content-Type', TYPES[path.extname(file)] ?? 'application/octet-stream');
    res.end(fs.readFileSync(file));
  });
  let site: Record<string, string> = {};
  const offline = new Map<string, () => unknown>();
  const io = new Server(server, { parser });
  io.on('connection', (socket) => { socket.onAny((event: string, data: Record<string, unknown>) => { told.push({ event, data }); });
    // The website in the open folder, as the backend gives its files out.
    socket.on('site:files', (_msg: unknown, reply: (said: unknown) => void) => reply({ ok: true, value: Object.entries(site).map(([file, text]) => ({ path: file, size: text.length })) }));
    socket.on('site:read', (msg: { path: string }, reply: (said: unknown) => void) => reply(msg.path in site ? { ok: true, value: Buffer.from(site[msg.path]!) } : { ok: false, error: 'none' }));
    socket.on('site:offline', ({ look }: { look: string }, reply: (said: unknown) => void) => reply(offline.get(look)?.() ?? { ok: true, value: false }));
  });
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  const { port } = server.address() as AddressInfo;

  /** `refuses`: a folder that cannot be opened. `slow`: how long opening one takes. */
  const open = async ({ width = 1440, height = 900, theme = 'light', refuses = '', slow = 0, user = null, python = false }: { python?: boolean; user?: { id: string; name: string | null; email: string | null; plan?: string } | null; width?: number; height?: number; theme?: 'light' | 'dark' | 'midnight'; refuses?: string; slow?: number } = {}): Promise<Window> => {
    const context = await browser.newContext({ viewport: { width, height }, reducedMotion: 'reduce' });
    const page = (await context.newPage()) as Window;
    page.setDefaultTimeout(8_000);
    page.problems = [];
    page.on('pageerror', (e) => { page.problems.push(e.message); });
    await page.addInitScript((set) => {
      const calls: unknown[] = [];
      /** What is saved on this computer, until the account's is brought here. */
      let budget = { maxCostPerRun: 1 };
      /** How long the next readings of the settings take. */
      const slowReads: number[] = [];
      const disk: Record<string, string> = { '/home/v/cascade/a.ts': 'export const a = 1;\n', '/home/v/cascade/b.ts': 'export const b = 2;\n' };
      Object.assign(window, {
        calls, disk, slowReads,
        cascade: {
          platform: 'win32',
          getMeta: async () => ({ port: set.port, token: 't', platform: 'win32', version: '0', error: null }),
          restartBackend: async () => ({ port: set.port, token: 't', error: null }),
          setWorkspace: async (folder: string) => { calls.push(['setWorkspace', folder]); await new Promise((r) => { setTimeout(r, set.slow); }); return { ok: folder !== set.refuses }; },
          onBackendStatus: () => {},
          getConfig: async () => ({ provider: 'anthropic', hasCredential: true, workspace: '/home/v/cascade', onboardingDone: true }),
          getSettings: async () => { const read = { providersWithKey: ['anthropic'], budget }; await new Promise((r) => { setTimeout(r, slowReads.shift() ?? 0); }); return read; },
          updateSettings: async (what: { budget?: object; keys?: object }) => { calls.push(['updateSettings', what.budget, what.keys]); return { ok: true }; },
          listModels: async () => ({ models: [] }),
          sandbox: { python: async () => set.python },
          cloud: { status: async () => ({ signedIn: !!set.user, user: set.user, serverUrl: 'https://cascade.example.org', storage: 'keychain' }), logout: async () => { set.user = null; return { ok: true }; }, syncPush: async () => ({ ok: true }), syncPull: async () => { budget = { maxCostPerRun: 7 }; return { ok: true }; } },
          edit: async (what: string) => { calls.push(['edit', what, document.activeElement?.getAttribute('aria-label')]); },
          selectDirectory: async () => '/home/v/notes',
          // A folder of its own, that a test can look into and write to.
          fs: {
            chatFile: async (folder: string, href: string) => {
              calls.push(['chatFile', href, folder]);
              const file = new URL(href, 'file://' + folder + '/').pathname;
              return file in disk ? file : null;
            },
            readDir: async () => Object.keys(disk).map((fullPath) => ({ name: fullPath.split('/').pop(), fullPath, isDirectory: false })),
            readFile: async (p: string) => { if (!(p in disk)) throw new Error('ENOENT: no such file or directory'); return disk[p]; },
            fileInfo: async (p: string) => { if (!(p in disk)) throw new Error('gone'); const head = new TextEncoder().encode(disk[p]); return { size: head.length, head }; },
            readPicture: async (p: string) => { calls.push(['readPicture', p]); return 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='; },
            writeFile: async (p: string, content: string) => { disk[p] = content; return { ok: true }; },
          },
          // The page itself is a native view: here only what it is told, and what it says.
          browser: (() => {
            const asked = (name: string) => async (...of: unknown[]) => { calls.push([`browser.${name}`, ...of.filter((a) => typeof a === 'string')]); return { ok: true, state }; };
            let state: object = { open: true, url: 'https://example.com/prices', title: 'Prices', loading: false, canGoBack: true, canGoForward: false };
            let tell: (s: object) => void = () => {};
            Object.assign(window, { browserSays: (s: object) => { state = { ...state, ...s }; tell(state); } });
            return {
              ...Object.fromEntries(['open', 'hide', 'close', 'setBounds', 'navigate', 'back', 'forward', 'reload', 'stop', 'openExternal', 'stopAgent'].map((name) => [name, asked(name)])),
              state: async () => state,
              onState: (told: typeof tell) => { tell = told; return () => { tell = () => {}; }; },
            };
          })(),
          theme: { get: async () => ({ preference: set.theme, shouldUseDark: set.theme !== 'light' }), set: async () => ({}), onChanged: () => {} },
        },
      });
    }, { port, theme, refuses, slow, user, python: python ? `http://127.0.0.1:${port}/python` : null });
    await page.goto(`http://localhost:${port}/`);
    await page.getByText('On this computer').waitFor({ state: 'attached' });
    return page;
  };

  /** Pictures sent from here on are taken only once this is called. */
  const holdUploads = (): (() => void) => { let go = () => {}; uploads = new Promise((done) => { go = done; }); return go; };

  /** Chats opened from here on come only once this is called. */
  const holdChats = (): (() => void) => { let go = () => {}; chats = new Promise((done) => { go = done; }); return go; };
  /** A chat that can't be read. */
  const lose = (id: string): void => { lost = id; };

  /** Asks the window for its Python sandbox, as a run does. Returns the way to call a tool of it. */
  const opensSandbox = (chat: string) => {
    io.emit('sandbox:open', { key: 'sb:1', runtime: 'python', chat });
    return (tool: string, input: object) => io.emit('sandbox:frame', { key: 'sb:1', frame: JSON.stringify({ v: 1, t: 'call', id: 'c1', tool, input }) });
  };

  /** What a run could not record as it began. */
  const unrecorded = (sessionId: string, files: string[], count: number) => io.emit('run:unrecorded', { sessionId, files, count });

  /** A run in a chat, as the backend tells of it. */
  const run = (sessionId: string) => {
    const agent = (tierId: string, role: string, label: string, status: string, parentId?: string, currentAction?: string) =>
      io.emit('tier:status', { tierId, role, label, status, parentId, sessionId, currentAction });
    return {
      agent,
      siteChanged: (page: string) => io.emit('site:changed', { sessionId, folder: '/home/v/cascade', page }),
      assetsChanged: (assets: string[]) => io.emit('site:changed', { sessionId, folder: '/home/v/cascade', assets }),
      team: () => { agent('T1', 'T1', 'Plan the fix', 'COMPLETED'); agent('m', 'T2', 'Session refresh', 'ACTIVE', 'T1', 'Reading the results'); agent('a', 'T3', 'Fix the refresh', 'COMPLETED', 'm'); agent('b', 'T3', 'Write the test', 'ACTIVE', 'm', 'Using tool: shell'); },
      /** Four sections of three, too many for a graph. */
      largeTeam: () => {
        agent('T1', 'T1', 'Plan the release', 'COMPLETED');
        for (const [n, title] of ['Backend', 'Web app', 'Tests', 'Documentation'].entries()) {
          agent(`m${n}`, 'T2', title, n ? 'ACTIVE' : 'COMPLETED', 'T1', n ? 'Waiting for its workers' : undefined);
          for (const [k, work] of ['Look at what is there', 'Do the work', 'Check it against the request'].entries()) agent(`w${n}${k}`, 'T3', `${work} (${title})`, !n || !k ? 'COMPLETED' : k === 1 ? 'ACTIVE' : 'IDLE', `m${n}`, k === 1 && n ? 'Using tool: file_edit' : undefined);
        }
      },
      /** One worker for a short question, and what the engine says at its end: that under a name nobody has. */
      alone: (output: string) => {
        agent('w', 'T3', 'Direct Request', 'ACTIVE', 'root', 'Reading');
        agent('w', 'T3', 'Direct Request', 'COMPLETED', 'root');
        io.emit('tier:status', { tierId: 't3-root', role: 'T3', status: 'COMPLETED', sessionId });
        io.emit('run:why', { sessionId, capturedAt: ago(0), decisions: [], savedUsd: 0, savedPct: 0, totalCostUsd: 0.0021, totalTokens: 900, costByTier: {}, durationMs: 3_000 });
        io.emit('session:complete', { sessionId, result: { output } });
      },
      says: (text: string) => io.emit('stream:token', { sessionId, tierId: 'm', text, primary: true }),
      answered: (reply: object) => io.emit('session:steered', { sessionId, ...reply }),
      withdraw: (command: string) => io.emit('permission:closed', { sessionId, requestId: `ask ${command}` }),
      asks: (command: string, more: object = {}) => io.emit('permission:user-required', { sessionId, id: `ask ${command}`, toolName: 'shell', input: { command }, requestedBy: 'b', ...more }),
      edits: () => io.emit('permission:user-required', { sessionId, id: 'edit', toolName: 'file_edit', input: { path: '/home/v/cascade/src/auth/session.ts', old_string: '  return refreshToken();', new_string: '  pending ??= refreshToken();\n  return pending;' }, requestedBy: 'T3_330ac71f', subtaskContext: 'Direct Request' }),
      plans: () => io.emit('plan:approval-required', { sessionId, taskId: 't', t3Count: 3, estCostUsd: 0.12, plan: { reasoning: 'Three parts', sections: ['Backend', 'Web app', 'Tests'].map((sectionTitle) => ({ sectionTitle, description: `The ${sectionTitle}`, t3Subtasks: [{}] })) } }),
      stops: () => io.emit('escalation:decision-required', { sessionId, taskId: 't', requestId: `stop ${sessionId}`, sectionId: `s ${sessionId}`, sectionTitle: 'Backend', issues: ['It does not start'], summary: 'A server', timeoutMs: 300_000 }),
      fails: (error: string) => {
        io.emit('run:why', { sessionId, capturedAt: ago(0), decisions: [], savedUsd: 0, savedPct: 0, totalCostUsd: 0, totalTokens: 0, costByTier: {}, durationMs: 300 });
        io.emit('session:error', { sessionId, error });
      },
      /** Stopped by one of the limits on what it may cost. */
      reaches: (limit: string, output: string) => io.emit('session:complete', { sessionId, result: { output, limit } }),
      ends: (output: string, parts: Record<string, number> = { 'Fix the refresh': 0.021 }, costUnknown = false, steered?: object[]) => {
        io.emit('cost:update', { totalCostUsd: 0.0312, totalTokens: 4920 });
        io.emit('run:why', { sessionId, capturedAt: ago(0), decisions: [], savedUsd: 0, savedPct: 0, totalCostUsd: 0.0312, totalTokens: 4920, costByTier: {}, durationMs: 84_000 });
        io.emit('session:complete', { sessionId, result: { output, costByFeature: parts, usage: { costUnknown }, steered } });
      },
    };
  };
  const wasTold = (event: string): Array<Record<string, unknown>> => told.filter((t) => t.event === event).map((t) => t.data);
  const works = (id: string): void => { busy = id; };
  const hasSite = (files: Record<string, string>): void => { site = files; };
  /** The backend asks only a window that advertised its page handler. */
  const looksAt = (msg: object): void => {
    const window = [...io.sockets.sockets.values()].find((s) => s.handshake.auth?.siteLook === true);
    if (!window) throw new Error('No window advertised site:look.');
    window.emit('site:look', msg);
  };
  return { hasSite, looksAt, offline, open, run, unrecorded, works, opensSandbox, holdUploads, holdChats, lose, changed, wasTold, unused: () => { insights = 'none'; }, forget: () => { told.length = 0; deleted.clear(); busy = ''; lost = ''; insights = 'some'; changed.clear(); offline.clear(); site = {}; }, close: async () => { await io.close(); server.close(); } };
}
