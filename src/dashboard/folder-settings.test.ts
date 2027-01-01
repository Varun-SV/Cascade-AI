// The desktop app opens another folder while its server runs: from then on that folder's settings
// are the ones in use, the ones shown, and the ones a save changes.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import parser from 'socket.io-msgpack-parser';
import { io as client } from 'socket.io-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfigManager } from '../config/index.js';
import { STATE, statePath } from '../config/project-state.js';
import { Cascade } from '../core/cascade.js';
import type { CascadeConfig, Identity } from '../types.js';
import { DashboardServer } from './server.js';

let home: string;
beforeEach(() => { home = mkdtempSync(path.join(os.tmpdir(), 'folders-')); vi.stubEnv('HOME', home); vi.stubEnv('USERPROFILE', home); });
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); rmSync(home, { recursive: true, force: true }); });

const folder = async (name: string, budget: number) => {
  const dir = path.join(home, name);
  mkdirSync(dir);
  const manager = new ConfigManager(dir, path.join(home, '.cascade-ai'));
  await manager.load({ activateProxy: false });
  await manager.updateConfig({ budget: { ...manager.getConfig().budget, maxCostPerRunUsd: budget } } as Partial<CascadeConfig>);
  return { dir, manager, saved: () => (JSON.parse(readFileSync(statePath(dir, STATE.config), 'utf8')) as CascadeConfig).budget };
};

const freePort = () => new Promise<number>((done) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address() as AddressInfo; s.close(() => done(port)); }); });

it('shows and saves the settings of the folder that is open, and leaves the other\'s alone', async () => {
  const [a, b] = [await folder('a', 1), await folder('b', 2)];
  const port = await freePort();
  const here = (config: CascadeConfig) => Object.assign(config, { dashboard: { ...config.dashboard, port, host: '127.0.0.1', auth: false } });
  const server = new DashboardServer(here(a.manager.getConfig()), a.manager.getStore(), a.dir);
  await server.start();
  const app = client(`http://127.0.0.1:${port}`, { parser, transports: ['websocket'] });
  try {
    await new Promise<void>((r) => { app.on('connect', () => r()); });
    const shown = () => new Promise<{ budget: { maxCostPerRun?: number } }>((r) => { app.once('config:current', r); app.emit('config:get'); });
    expect((await shown()).budget.maxCostPerRun).toBe(1);

    server.setWorkspacePath(b.dir, here(b.manager.getConfig()), b.manager.getStore());
    expect((await shown()).budget.maxCostPerRun).toBe(2);
    expect(a.manager.getConfig().budget).toMatchObject({ maxCostPerRunUsd: 1 }); // what a task going on works by

    const answer = await new Promise<{ error?: string }>((r) => { app.emit('config:update', { budget: { dailyBudgetUsd: 9 } }, r); });
    expect(answer.error).toBeUndefined();
    expect(b.saved()).toMatchObject({ maxCostPerRunUsd: 2, dailyBudgetUsd: 9 });
    expect(a.saved()).toMatchObject({ maxCostPerRunUsd: 1 });
    expect(a.saved()).not.toHaveProperty('dailyBudgetUsd');
  } finally {
    app.close();
    await server.stop();
  }
});

describe('after another folder was opened', () => {
  type Ran = { folder: string; budget?: number; as?: string };
  async function opened() {
    const [a, b] = [await folder('a', 1), await folder('b', 2)];
    for (const [f, prompt] of [[a, 'You work for A.'], [b, 'You work for B.']] as const) f.manager.getStore().updateIdentity(f.manager.getStore().getDefaultIdentity()!.id, { systemPrompt: prompt });
    await a.manager.load({ activateProxy: false }); await b.manager.load({ activateProxy: false }); // knows its identity now
    const server = new DashboardServer(a.manager.getConfig(), a.manager.getStore(), a.dir) as unknown as DashboardServer & { runScheduledTask(t: unknown): Promise<void>; cascadeFor(c: CascadeConfig, f: string): Cascade };
    server.setWorkspacePath(b.dir, b.manager.getConfig(), b.manager.getStore());
    const ran: Ran[] = [];
    vi.spyOn(Cascade.prototype, 'run').mockImplementation(function (this: Cascade) {
      const me = this as unknown as { config: CascadeConfig; workspacePath: string; identities(): Identity[] };
      ran.push({ folder: me.workspacePath, budget: me.config.budget.maxCostPerRunUsd, as: me.identities().find((i) => i.id === me.config.defaultIdentityId)?.systemPrompt });
      return Promise.reject(new Error('far enough'));
    });
    return { a, b, server, ran };
  }
  const task = (over: object) => ({ id: 't', name: 'Nightly', prompt: 'Look at it', cronExpression: '0 0 * * *', enabled: true, createdAt: '', ...over });

  it('withdraws an expired approval from the session without accepting a late reply', async () => {
    const { server } = await opened();
    const closed = vi.spyOn(server['socket'], 'broadcastToRoom').mockImplementation(() => {});
    const waiting = new AbortController();
    const reply = server['makeApprovalCallback']('chat')({
      id: 'one', tierId: 'T3', isDangerous: true, description: 'test', toolName: 'shell', input: {},
    }, waiting.signal);
    waiting.abort();
    expect(closed).toHaveBeenCalledWith(['session:chat'], 'permission:closed', { sessionId: 'chat', requestId: 'one' });
    expect(server['pendingApprovals'].has('one')).toBe(false);
    expect(await reply).toEqual({ approved: false, always: false });
  });

  it('marks scheduled runs as noninteractive so command summaries are never generated for unattended approvals', async () => {
    const { b, server } = await opened();
    await expect(server.runScheduledTask(task({ workspacePath: b.dir }))).rejects.toThrow('far enough');
    expect(Cascade.prototype.run).toHaveBeenCalledWith(expect.objectContaining({ interactiveApprovals: false }));
  });

  it('a task scheduled in the one before still runs by that one\'s settings, as they are saved then', async () => {
    const { a, b, server, ran } = await opened();
    await a.manager.updateConfig({ budget: { ...a.manager.getConfig().budget, maxCostPerRunUsd: 3 } } as Partial<CascadeConfig>);
    await expect(server.runScheduledTask(task({ workspacePath: a.dir }))).rejects.toThrow('far enough');
    await expect(server.runScheduledTask(task({ workspacePath: b.dir }))).rejects.toThrow('far enough');
    expect(ran).toEqual([{ folder: a.dir, budget: 3, as: 'You work for A.' }, { folder: b.dir, budget: 2, as: 'You work for B.' }]);
  });

  it('a task scheduled in one whose settings can\'t be read does not run by another\'s', async () => {
    const { a, server, ran } = await opened();
    writeFileSync(statePath(a.dir, STATE.config), '{ not json');
    await expect(server.runScheduledTask(task({ workspacePath: a.dir }))).rejects.toThrow(/JSON/);
    expect(ran).toEqual([]);
  });

  it('a task scheduled in one with a proxy of its own does not go out by another\'s way', async () => {
    const { a, b, server, ran } = await opened();
    await a.manager.updateConfig({ proxy: { url: 'http://proxy.test:3128' } } as Partial<CascadeConfig>);
    await expect(server.runScheduledTask(task({ workspacePath: a.dir }))).rejects.toThrow(/proxy settings of its own/);
    expect(ran).toEqual([]);
    server.setWorkspacePath(b.dir, { ...b.manager.getConfig(), proxy: { url: 'http://proxy.test:3128' } }, b.manager.getStore());
    await expect(server.runScheduledTask(task({ workspacePath: a.dir }))).rejects.toThrow('far enough');
  });

  it('keeps one store open for each folder, however often they are switched, and none that a run reads is closed', async () => {
    const { a, b, server } = await opened();
    const running = server.cascadeFor(b.manager.getConfig(), b.dir) as unknown as { identities(): Identity[] };
    const isOpen = (m: ConfigManager) => { try { m.getStore().listIdentities(); return true; } catch { return false; } };
    const later: ConfigManager[] = [];
    for (const f of [a, b, a, b, a]) {
      const manager = new ConfigManager(f.dir, path.join(home, '.cascade-ai'));
      await manager.load({ activateProxy: false });
      server.setWorkspacePath(f.dir, manager.getConfig(), manager.getStore());
      later.push(manager);
    }
    expect([isOpen(a.manager), isOpen(b.manager), ...later.map(isOpen)]).toEqual([true, true, false, false, false, false, false]);
    expect(running.identities().map((i) => i.systemPrompt)).toContain('You work for B.');
  });

  it('identities are listed, brought in and taken along with the folder that is open', async () => {
    const [a, b] = [await folder('a', 1), await folder('b', 2)];
    const port = await freePort();
    const here = (config: CascadeConfig) => Object.assign(config, { dashboard: { ...config.dashboard, port, host: '127.0.0.1', auth: false } });
    const server = new DashboardServer(here(a.manager.getConfig()), a.manager.getStore(), a.dir);
    await server.start();
    try {
      server.setWorkspacePath(b.dir, here(b.manager.getConfig()), b.manager.getStore());
      const api = async (at: string, body?: unknown) => (await fetch(`http://127.0.0.1:${port}/api/${at}`, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {})).json();
      await api('import', { format: 'cascade-export@1', sessions: [], memories: { identities: [{ id: 'x', name: 'Reviewer', systemPrompt: 'You review.', isDefault: false, createdAt: '' }] } });
      const names = (list: Identity[]) => list.map((i) => i.name);
      expect(names(await api('identities') as Identity[])).toContain('Reviewer');
      expect(names(((await api('export?memories=1')) as { memories: { identities: Identity[] } }).memories.identities)).toContain('Reviewer');
      expect(names(b.manager.getStore().listIdentities())).toContain('Reviewer');
      expect(names(a.manager.getStore().listIdentities())).not.toContain('Reviewer');
    } finally { await server.stop(); }
  });

  it('a run is given the identity of the folder it works in', async () => {
    const { b, server, ran } = await opened();
    await server.cascadeFor(b.manager.getConfig(), b.dir).run({ prompt: 'Hello' }).catch(() => undefined);
    expect(ran[0]!.as).toBe('You work for B.');
  });
});
