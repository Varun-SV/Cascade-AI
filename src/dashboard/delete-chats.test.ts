import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STATE, globalDir, statePath } from '../config/project-state.js';
import { GLOBAL_CONFIG_DIR, GLOBAL_RUNTIME_DB_FILE } from '../constants.js';
import { MemoryStore } from '../memory/store.js';
import type { CascadeConfig } from '../types.js';
import { openSqlite } from '../utils/sqlite.js';
import { DashboardServer } from './server.js';

const hasSqlite = (() => { try { openSqlite(':memory:').close(); return true; } catch { return false; } })();
const config = {
  version: '1.0', defaultIdentityId: 'default', providers: [], models: {}, tools: { shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false },
  hooks: {}, dashboard: { port: 0, auth: false, teamMode: 'single' }, telemetry: { enabled: false }, memory: { maxSessionMessages: 10, autoSummarizeAt: 1000, retentionDays: 1 }, theme: 'cascade',
  workspace: { cascadeMdPath: 'CASCADE.md', configPath: '.cascade/config.json', keystorePath: '.cascade/keystore.enc', auditLogPath: '.cascade/audit.log' },
} as unknown as CascadeConfig;

describe.skipIf(!hasSqlite)('deleting chats', () => {
  let dir = '';
  let store: MemoryStore;
  let server: DashboardServer;
  let listening: http.Server;
  let at = '';
  const chat = (id: string, folder: string, when: number) => {
    const time = new Date(when).toISOString();
    store.createSession({ id, title: id, createdAt: time, updatedAt: time, identityId: 'default', workspacePath: folder, messages: [], metadata: { totalTokens: 0, totalCostUsd: 0, modelsUsed: [], toolsUsed: [], taskCount: 0 } });
    store.addMessage({ id: `m-${id}`, sessionId: id, role: 'user', content: 'hi', timestamp: time });
    store.upsertRuntimeSession({ sessionId: id, title: id, workspacePath: folder, status: 'COMPLETED', startedAt: time, updatedAt: time });
  };
  const settle = () => new Promise((r) => { setTimeout(r, 60); });
  const left = () => store.chatsIn(() => true).sort();
  const ask = async (route: string, body?: string, headers: Record<string, string> = { 'Content-Type': 'application/json' }) => {
    const res = await fetch(`${at}${route}`, { method: 'DELETE', headers, ...(body === undefined ? {} : { body }) });
    await settle();
    return [res.status, await res.json()] as [number, Record<string, unknown>];
  };

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-delete-'));
    vi.spyOn(os, 'homedir').mockReturnValue(dir);
    fs.mkdirSync(path.join(dir, '.cascade-ai'));
    store = new MemoryStore(path.join(dir, 'memory.db'));
    server = new DashboardServer(config, store, dir);
    listening = http.createServer((server as unknown as { app: http.RequestListener }).app);
    await new Promise<void>((r) => { listening.listen(0, '127.0.0.1', r); });
    at = `http://127.0.0.1:${(listening.address() as AddressInfo).port}/api`;
    chat('a1', '/work/shop', 1_000);
    chat('a2', '/work/shop/', 2_000);
    chat('b1', '/work/shop-old', 3_000);
    chat('none', '', 4_000);
    await settle();
  });
  afterEach(async () => {
    await new Promise((r) => { listening.close(r); });
    await server.stop().catch(() => { /* its own server never listened */ });
    vi.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('of a project takes those of its folder and no others, also the ones too old to be listed', async () => {
    for (let i = 0; i < 230; i++) chat(`new-${i}`, '/work/other', 10_000 + i);
    await settle();
    expect(store.listRuntimeSessions(200).some((s) => s.sessionId.startsWith('a'))).toBe(false);
    const [status, said] = await ask('/projects', JSON.stringify({ folder: '/work/shop' }));
    expect([status, (said['ids'] as string[]).sort()]).toEqual([200, ['a1', 'a2']]);
    expect(left().filter((id) => !id.startsWith('new-'))).toEqual(['b1', 'none']);
    expect(left()).toHaveLength(232);
    expect(store.getSessionMessages('a1')).toEqual([]);
  });

  it('never takes a request that did not arrive whole for one to delete everything', async () => {
    // A list that is not called JSON is not read: what came of that was that all chats went.
    expect((await ask('/sessions', JSON.stringify({ ids: ['a1'] }), { 'Content-Type': 'text/plain' }))[0]).toBe(400);
    expect((await ask('/sessions', JSON.stringify({ ids: [] })))[0]).toBe(400);
    expect((await ask('/projects', JSON.stringify({ folder: '/work/shop' }), { 'Content-Type': 'text/plain' }))[0]).toBe(400);
    expect((await ask('/projects'))[0]).toBe(400);
    expect(left()).toEqual(['a1', 'a2', 'b1', 'none']);
    expect((await ask('/sessions', JSON.stringify({ ids: ['a1'] })))[0]).toBe(200);
    expect(left()).toEqual(['a2', 'b1', 'none']);
  });

  it('takes a chat for that project it was last worked on in, not for the one it was begun in', async () => {
    const time = new Date(9_000).toISOString();
    store.upsertRuntimeSession({ sessionId: 'a1', title: 'a1', workspacePath: '/work/shop-old', status: 'COMPLETED', startedAt: time, updatedAt: time });
    // One that is in no list any more is still found by where it was begun.
    store.deleteRuntimeSession('a2');
    await settle();
    expect(await ask('/projects', JSON.stringify({ folder: '/work/shop' }))).toEqual([200, { ok: true, ids: ['a2'] }]);
    expect(left()).toEqual(['a1', 'b1', 'none']);
    expect(((await ask('/projects', JSON.stringify({ folder: '/work/shop-old' })))[1]['ids'] as string[]).sort()).toEqual(['a1', 'b1']);
  });

  it('leaves a project alone that is being worked in, and takes the chats without a folder by themselves', async () => {
    (server as unknown as { activeSessions: Map<string, unknown> }).activeSessions.set('a2', {});
    expect((await ask('/projects', JSON.stringify({ folder: '/work/shop' })))[0]).toBe(409);
    expect(left()).toEqual(['a1', 'a2', 'b1', 'none']);
    expect(await ask('/projects', JSON.stringify({ folder: '' }))).toEqual([200, { ok: true, ids: ['none'] }]);
    expect(left()).toEqual(['a1', 'a2', 'b1']);
  });

  it('finds the chats of a project that were kept by an earlier start in another folder', async () => {
    const of = (name: string) => path.join(dir, name);
    const openedIn = (folder: string) => { fs.mkdirSync(folder); return new MemoryStore(statePath(folder, STATE.memoryDb)); };
    // The app was started in "other" once, and in "shop" once. It is started in a third folder now.
    const keep = (name: string, chats: Array<[string, string]>) => {
      const there = openedIn(of(name));
      const global = new MemoryStore(path.join(dir, GLOBAL_CONFIG_DIR, GLOBAL_RUNTIME_DB_FILE));
      const mine = store;
      const time = new Date(5_000).toISOString();
      for (const [id, folder] of chats) {
        store = there;
        chat(id, folder, 5_000);
        global.upsertRuntimeSession({ sessionId: id, title: id, workspacePath: folder, status: 'COMPLETED', startedAt: time, updatedAt: time });
      }
      store = mine;
      return { there, global };
    };
    const a = keep('shop', [['s1', of('shop')], ['s2', of('other')]]);
    const b = keep('other', [['o1', of('shop')], ['o2', of('other')]]);
    await settle();
    // Its folder may be gone from the disk by now.
    fs.rmSync(of('shop'), { recursive: true });
    const [status, said] = await ask('/projects', JSON.stringify({ folder: of('shop') }));
    expect([status, (said['ids'] as string[]).sort()]).toEqual([200, ['o1', 's1']]);
    expect([a.there.chatsIn(() => true), b.there.chatsIn(() => true), a.global.chatsIn(() => true).sort()]).toEqual([['s2'], ['o2'], ['o2', 's2']]);
    expect(left()).toEqual(['a1', 'a2', 'b1', 'none']);
    for (const s of [a.there, a.global, b.there, b.global]) s.close();
  });

  it('deletes nothing where chats of the project are kept in a place that can\'t be opened, whosever it is', async () => {
    // Another project's, by its name, which cannot be opened now.
    const kept = path.join(globalDir(), 'projects', 'other-0123456789ab');
    fs.mkdirSync(path.join(kept, STATE.memoryDb), { recursive: true });
    fs.writeFileSync(path.join(kept, 'project.json'), JSON.stringify({ path: '/work/other' }));
    const global = new MemoryStore(path.join(dir, GLOBAL_CONFIG_DIR, GLOBAL_RUNTIME_DB_FILE));
    const list = (id: string) => { const time = new Date(5_000).toISOString(); global.upsertRuntimeSession({ sessionId: id, title: id, workspacePath: '/work/shop', status: 'COMPLETED', startedAt: time, updatedAt: time }); };
    list('a1'); list('there');
    await settle();
    const [status, said] = await ask('/projects', JSON.stringify({ folder: '/work/shop' }));
    expect([status, said['error']]).toEqual([500, expect.stringMatching(/kept with \/work\/other could not be opened.*Nothing was deleted/)]);
    expect([left(), global.chatsIn(() => true).sort()]).toEqual([['a1', 'a2', 'b1', 'none'], ['a1', 'there']]);
    // Where every chat this computer knows of is found, another project's broken history is in nobody's way.
    global.deleteRuntimeSession('there');
    await settle();
    expect((await ask('/projects', JSON.stringify({ folder: '/work/shop' })))[0]).toBe(200);
    global.close();
    fs.rmSync(kept, { recursive: true, force: true });
  });
});
