// The desktop's window in a browser: its built page, a backend that says what it is told to, and a
// stand-in for what Electron gives the page. For app/src/window.browser.test.ts.

import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { Server } from 'socket.io';
import parser from 'socket.io-msgpack-parser';
import type { Browser, Page } from 'playwright';

const TYPES: Record<string, string> = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.woff2': 'font/woff2' };
const ago = (hours: number): string => new Date(Date.now() - hours * 3_600_000).toISOString();
const chat = (sessionId: string, title: string, workspacePath: string, hours: number) => ({ sessionId, title, workspacePath, status: 'COMPLETED', startedAt: ago(hours + 0.1), updatedAt: ago(hours), latestPrompt: title });

export const CHATS = [
  chat('fix', 'Fix session refresh', '/home/v/cascade', 0.1), chat('docs', 'Write release notes', '/home/v/cascade', 2),
  chat('audio', 'Investigate audio clipping', '/home/v/audio', 5),
];
const ANSWER = 'Two requests refreshed the same session at once. They now **share one refresh**.\n\n```ts\npending ??= refreshToken();\n```\n\n| Case | Now |\n|---|---|\n| Two at once | one refresh |\n';

export interface Told { event: string; data: Record<string, unknown> }
export interface Window extends Page { problems: string[] }

export async function startWindow(dist: string, browser: Browser) {
  /** What the window told the backend. */
  const told: Told[] = [];
  let uploads: Promise<void> = Promise.resolve();
  let chats: Promise<void> = Promise.resolve();
  let lost = '';
  const server = http.createServer((req, res) => {
    const { pathname } = new URL(req.url ?? '/', 'http://x');
    if (pathname === '/api/runtime') { res.end(JSON.stringify({ sessions: CHATS })); return; }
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
  const io = new Server(server, { parser });
  io.on('connection', (socket) => { socket.onAny((event: string, data: Record<string, unknown>) => { told.push({ event, data }); }); });
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  const { port } = server.address() as AddressInfo;

  /** `refuses`: a folder that cannot be opened. `slow`: how long opening one takes. */
  const open = async ({ width = 1440, height = 900, theme = 'light', refuses = '', slow = 0 }: { width?: number; height?: number; theme?: 'light' | 'dark' | 'midnight'; refuses?: string; slow?: number } = {}): Promise<Window> => {
    const context = await browser.newContext({ viewport: { width, height }, reducedMotion: 'reduce' });
    const page = (await context.newPage()) as Window;
    page.setDefaultTimeout(8_000);
    page.problems = [];
    page.on('pageerror', (e) => { page.problems.push(e.message); });
    await page.addInitScript((set) => {
      const calls: unknown[] = [];
      Object.assign(window, {
        calls,
        cascade: {
          platform: 'win32',
          getMeta: async () => ({ port: set.port, token: 't', platform: 'win32', version: '0', error: null }),
          restartBackend: async () => ({ port: set.port, token: 't', error: null }),
          setWorkspace: async (folder: string) => { calls.push(['setWorkspace', folder]); await new Promise((r) => { setTimeout(r, set.slow); }); return { ok: folder !== set.refuses }; },
          onBackendStatus: () => {},
          getConfig: async () => ({ provider: 'anthropic', hasCredential: true, workspace: '/home/v/cascade', onboardingDone: true }),
          getSettings: async () => ({ providersWithKey: ['anthropic'] }),
          listModels: async () => ({ models: [] }),
          selectDirectory: async () => '/home/v/notes',
          fs: { readDir: async () => [] },
          theme: { get: async () => ({ preference: set.theme, shouldUseDark: set.theme !== 'light' }), set: async () => ({}), onChanged: () => {} },
        },
      });
    }, { port, theme, refuses, slow });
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

  /** A run in a chat, as the backend tells of it. */
  const run = (sessionId: string) => {
    const agent = (tierId: string, role: string, label: string, status: string, parentId?: string, currentAction?: string) =>
      io.emit('tier:status', { tierId, role, label, status, parentId, sessionId, currentAction });
    return {
      agent,
      team: () => { agent('T1', 'T1', 'Plan the fix', 'COMPLETED'); agent('m', 'T2', 'Session refresh', 'ACTIVE', 'T1', 'Reading the results'); agent('a', 'T3', 'Fix the refresh', 'COMPLETED', 'm'); agent('b', 'T3', 'Write the test', 'ACTIVE', 'm', 'Using tool: shell'); },
      /** One worker for a short question, and what the engine says at its end: that under a name nobody has. */
      alone: (output: string) => {
        agent('w', 'T3', 'Direct Request', 'ACTIVE', 'root', 'Reading');
        agent('w', 'T3', 'Direct Request', 'COMPLETED', 'root');
        io.emit('tier:status', { tierId: 't3-root', role: 'T3', status: 'COMPLETED', sessionId });
        io.emit('run:why', { sessionId, capturedAt: ago(0), decisions: [], savedUsd: 0, savedPct: 0, totalCostUsd: 0.0021, totalTokens: 900, costByTier: {}, durationMs: 3_000 });
        io.emit('session:complete', { sessionId, result: { output } });
      },
      says: (text: string) => io.emit('stream:token', { sessionId, tierId: 'm', text, primary: true }),
      asks: (command: string) => io.emit('permission:user-required', { sessionId, id: `ask ${command}`, toolName: 'shell', input: { command }, requestedBy: 'Write the test' }),
      plans: () => io.emit('plan:approval-required', { sessionId, taskId: 't', t3Count: 3, estCostUsd: 0.12, plan: { reasoning: 'Three parts', sections: ['Backend', 'Web app', 'Tests'].map((sectionTitle) => ({ sectionTitle, description: `The ${sectionTitle}`, t3Subtasks: [{}] })) } }),
      stops: () => io.emit('escalation:decision-required', { sessionId, taskId: 't', requestId: `stop ${sessionId}`, sectionId: `s ${sessionId}`, sectionTitle: 'Backend', issues: ['It does not start'], summary: 'A server', timeoutMs: 300_000 }),
      fails: (error: string) => {
        io.emit('run:why', { sessionId, capturedAt: ago(0), decisions: [], savedUsd: 0, savedPct: 0, totalCostUsd: 0, totalTokens: 0, costByTier: {}, durationMs: 300 });
        io.emit('session:error', { sessionId, error });
      },
      ends: (output: string, parts: Record<string, number> = { 'Fix the refresh': 0.021 }, costUnknown = false) => {
        io.emit('cost:update', { totalCostUsd: 0.0312, totalTokens: 4920 });
        io.emit('run:why', { sessionId, capturedAt: ago(0), decisions: [], savedUsd: 0, savedPct: 0, totalCostUsd: 0.0312, totalTokens: 4920, costByTier: {}, durationMs: 84_000 });
        io.emit('session:complete', { sessionId, result: { output, costByFeature: parts, usage: { costUnknown } } });
      },
    };
  };
  const wasTold = (event: string): Array<Record<string, unknown>> => told.filter((t) => t.event === event).map((t) => t.data);
  return { open, run, holdUploads, holdChats, lose, wasTold, forget: () => { told.length = 0; lost = ''; }, close: async () => { await io.close(); server.close(); } };
}
