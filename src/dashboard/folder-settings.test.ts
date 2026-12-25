// The desktop app opens another folder while its server runs: from then on that folder's settings
// are the ones in use, the ones shown, and the ones a save changes.
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import parser from 'socket.io-msgpack-parser';
import { io as client } from 'socket.io-client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ConfigManager } from '../config/index.js';
import { STATE, statePath } from '../config/project-state.js';
import type { CascadeConfig } from '../types.js';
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

    server.setWorkspacePath(b.dir, here(b.manager.getConfig()));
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
    b.manager.getStore().close();
  }
});
