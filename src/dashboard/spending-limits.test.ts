import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Cascade } from '../core/cascade.js';
import { SpendLog } from '../core/router/spending.js';
import { MemoryStore } from '../memory/store.js';
import type { CascadeConfig } from '../types.js';
import { openSqlite } from '../utils/sqlite.js';
import { DashboardServer } from './server.js';

const hasSqlite = (() => { try { openSqlite(':memory:').close(); return true; } catch { return false; } })();

describe.skipIf(!hasSqlite)('the limits of the desktop, where each message has an engine of its own', () => {
  let dir = '';
  let store: MemoryStore;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-limits-')); store = new MemoryStore(path.join(dir, 'memory.db')); });
  afterEach(() => { store.close(); fs.rmSync(dir, { recursive: true, force: true }); });

  it('count what the chat spent before, and what every chat did today', async () => {
    const at = new Date().toISOString();
    store.createSession({ id: 'chat', title: 'Chat', createdAt: at, updatedAt: at, identityId: 'default', workspacePath: dir, messages: [], metadata: { totalTokens: 10, totalCostUsd: 2, modelsUsed: [], toolsUsed: [], taskCount: 1 } });
    const config = (budget: object) => ({ version: '1.0', defaultIdentityId: 'default', providers: [], models: {}, tools: { shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false }, hooks: {}, dashboard: { port: 0, auth: false, teamMode: 'single' }, telemetry: { enabled: false }, memory: { maxSessionMessages: 100, autoSummarizeAt: 1000, retentionDays: 9 }, workspace: {}, budget: { warnAtPct: 80, maxTokensPerRun: 1000, ...budget } }) as unknown as CascadeConfig;
    const server = new DashboardServer(config({}), store, dir) as unknown as DashboardServer & { app: http.RequestListener; cascadeFor(c: CascadeConfig, folder: string, chat: string): Cascade };
    /** The most its next message may cost. */
    const most = async (chat: string, budget: object) => {
      const cascade = server.cascadeFor(config(budget), dir, chat);
      await cascade.init();
      return Number(cascade.getRouter().runBudget().capUsd?.toFixed(2));
    };
    expect([await most('chat', { sessionBudgetUsd: 5 }), await most('new', { sessionBudgetUsd: 5 })]).toEqual([3, 5]);
    // A run of it ends, or is cut off: what it spent counts from the moment it did.
    SpendLog.ofThisComputer().for('chat').add(1, 2, 100);
    SpendLog.ofThisComputer().for('new').add(1, 1.5, 100);
    // Two dollars before, two since: one is left of the chat's five. And three and a half are gone of the day's four.
    expect([await most('chat', { sessionBudgetUsd: 5 }), await most('chat', { dailyBudgetUsd: 4 }), await most('new', { dailyBudgetUsd: 4 })]).toEqual([1, 0.5, 0.5]);
    expect([await most('chat', { sessionBudgetUsd: 5, dailyBudgetUsd: 4, maxCostPerRunUsd: 0.25 }), await most('chat', { dailyBudgetUsd: 3 })]).toEqual([0.25, 0]);

    // And that is what Insights says of today, not all that the chats of today ever cost.
    const listening = http.createServer(server.app);
    await new Promise<void>((r) => { listening.listen(0, '127.0.0.1', r); });
    try {
      const costs = await (await fetch(`http://127.0.0.1:${(listening.address() as AddressInfo).port}/api/costs`)).json() as { perDay: Array<{ costUsd: number; runs: number }>; totalCostUsd: number };
      expect(costs.perDay.at(-1)).toMatchObject({ costUsd: 3.5, runs: 2 });
    } finally { await new Promise((r) => { listening.close(r); }); }
  });
});
