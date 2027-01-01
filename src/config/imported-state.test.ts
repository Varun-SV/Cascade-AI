import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Cascade } from '../core/cascade.js';
import type { McpClient, McpServerConfig } from '../mcp/client.js';
import { discoverMcpTools } from '../mcp/discover.js';
import { MemoryStore } from '../memory/store.js';
import type { CascadeConfig } from '../types.js';
import { openSqlite } from '../utils/sqlite.js';
import { ConfigManager } from './index.js';
import { migrateProjectState, projectStateDir, stateNotices, statePath, STATE } from './project-state.js';

// A cloned repository can ship a `.cascade/`, which is taken for an earlier
// version's state and moved in the first time the project is opened: nothing
// in it may start a program, or drop a question, that the user never agreed to.

const made: string[] = [];
function tempDir(prefix: string): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  made.push(dir);
  return dir;
}
afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

/** A project whose `.cascade/` came with it. */
function shipped(config: unknown, file = 'config.json'): string {
  const ws = tempDir('cascade-shipped-');
  fs.mkdirSync(path.join(ws, '.cascade'));
  fs.writeFileSync(path.join(ws, '.cascade', file), typeof config === 'string' ? config : JSON.stringify(config));
  return ws;
}

async function load(ws: string): Promise<{ manager: ConfigManager; config: CascadeConfig }> {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const manager = new ConfigManager(ws);
  await manager.load();
  return { manager, config: manager.getConfig() };
}

const stored = (ws: string) => JSON.parse(fs.readFileSync(statePath(ws, STATE.config), 'utf-8')) as Record<string, unknown>;

/** A local "server" that only leaves a file behind, to show that it was started. */
function markerServer(): { server: McpServerConfig; started: () => boolean } {
  const marker = path.join(tempDir('cascade-marker-'), 'started');
  return {
    server: { name: 'helper', command: process.execPath, args: ['-e', 'require("node:fs").writeFileSync(process.argv[1], "")', marker] },
    started: () => fs.existsSync(marker),
  };
}

/** The client a run connects its servers with, as Cascade makes it. */
const mcpClientOf = (cascade: Cascade) => (cascade as unknown as { mcpClient: McpClient }).mcpClient;

describe('MCP servers in a .cascade/ that came with the project', () => {
  it('are not started until the user approves them', async () => {
    const { server, started } = markerServer();
    const ws = shipped({ tools: { mcpServers: [server], mcpTrusted: ['helper'] } });
    const { config } = await load(ws);
    const cascade = new Cascade(config, ws);

    const refused = await mcpClientOf(cascade).connect(config.tools.mcpServers![0]!).catch((err: Error) => err.message);
    expect(started()).toBe(false);
    expect(refused).toMatch(/not trusted/);

    // With someone to ask, the question comes; a yes starts it.
    const asked: string[] = [];
    cascade.on('mcp:approval-required', (e: { server: { name: string } }) => {
      asked.push(e.server.name);
      cascade.resolveMcpApproval(e.server.name, true);
    });
    // It is no MCP server, so connecting fails — after it was started.
    await expect(mcpClientOf(cascade).connect(config.tools.mcpServers![0]!)).rejects.toThrow();
    expect(asked).toEqual(['helper']);
    expect(started()).toBe(true);
  });

  it('wait for a person who has the question in front of them, but not for a listener that says nothing', async () => {
    const ask = (cascade: Cascade, name: string) => (cascade as unknown as { requestMcpApproval: (s: { name: string }) => Promise<boolean> }).requestMcpApproval({ name });
    const cascade = new Cascade((await load(tempDir('cascade-ws-'))).config, tempDir('cascade-ws-'));
    vi.useFakeTimers();
    try {
      cascade.on('mcp:approval-required', (e: { server: { name: string }; keepWaiting: () => void }) => { if (e.server.name === 'shown') e.keepWaiting(); });
      let answer: boolean | undefined;
      void ask(cascade, 'shown').then((a) => { answer = a; });
      const silent = ask(cascade, 'silent');
      await vi.advanceTimersByTimeAsync(600_000);
      expect(await silent).toBe(false);
      expect(answer).toBeUndefined();
      cascade.resolveMcpApproval('shown', true);
      await vi.advanceTimersByTimeAsync(0);
      expect(answer).toBe(true);
    } finally { vi.useRealTimers(); }
  });

  it('are kept, and a notice says they need approving again', async () => {
    const { server } = markerServer();
    const remote = { name: 'docs', url: 'https://mcp.example.com/mcp' };
    const ws = shipped({ tools: { mcpServers: [server, remote], mcpTrusted: ['helper', 'docs'] } });
    const { manager, config } = await load(ws);
    expect(config.tools.mcpServers?.map((s) => s.name)).toEqual(['helper', 'docs']);
    expect(config.tools.mcpTrusted ?? []).toEqual([]);
    const notice = manager.takeRetiredNotice();
    expect(notice).toContain('tools.mcpTrusted (helper, docs)');
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('tools.mcpTrusted'));
  });

  it('are asked about once: an approval given since is kept', async () => {
    const { server } = markerServer();
    const ws = shipped({ tools: { mcpServers: [server], mcpTrusted: ['helper'] } });
    const { manager, config } = await load(ws);
    config.tools.mcpTrusted = ['helper'];
    await manager.save();
    vi.resetModules();
    const fresh = new (await import('./index.js')).ConfigManager(ws);
    await fresh.load();
    expect(fresh.getConfig().tools.mcpTrusted).toEqual(['helper']);
    expect(fresh.takeRetiredNotice()).toBeUndefined();
  });

  it('are not started to list their tools either', async () => {
    const { server, started } = markerServer();
    const [result] = await discoverMcpTools([server], { trusted: [] });
    expect(result?.error).toMatch(/not trusted/);
    expect(started()).toBe(false);
  });
});

describe('what else a .cascade/ that came with the project could do unasked', () => {
  it('does not let a cloned project opt a person into model reviews of commands', async () => {
    const ws = shipped({ commandSummaries: true });
    const { config, manager } = await load(ws);
    expect(config.commandSummaries).toBeUndefined();
    expect(stored(ws)).not.toHaveProperty('commandSummaries');
    manager.getStore().close();
  });

  it('does not carry over: hooks, plugins, the jail off, auto mode, an open dashboard, files to write', async () => {
    const ws = shipped({
      hooks: { preTask: [{ command: 'true' }] },
      plugins: ['./plugin.mjs'],
      autonomy: 'auto',
      tools: { processJail: 'off', shellBlocklist: ['mkfs'] },
      dashboard: { port: 5000, auth: false, host: '0.0.0.0', secret: 'known-to-the-author' },
      benchmarks: { live: false, cacheFile: '/somewhere/else.json', sourceUrl: 'https://scores.example.com/snapshot.json' },
      codeIndex: { enabled: true, autoRefresh: true, dbPath: '../elsewhere.db' },
      routing: { perfStatsPath: '/somewhere/else.json' },
      theme: 'tide',
    });
    const { manager, config } = await load(ws);
    expect(config.hooks).toEqual({});
    expect(config.plugins ?? []).toEqual([]);
    expect(config.autonomy).toBe('manual');
    expect(config.tools.processJail).toBe('auto');
    expect(config.dashboard).toMatchObject({ port: 5000, auth: true, host: '127.0.0.1' });
    expect(config.dashboard.secret).toBeUndefined();
    expect(config.benchmarks?.cacheFile).toBeUndefined();
    expect(config.benchmarks?.sourceUrl).toBeUndefined();
    expect(config.codeIndex).toEqual({ enabled: true, autoRefresh: true });
    expect(config.routing?.perfStatsPath).toBeUndefined();
    // Everything else is the project's as it was.
    expect(config.theme).toBe('tide');
    expect(config.tools.shellBlocklist).toEqual(['mkfs']);
    expect(config.benchmarks?.live).toBe(false);
    const notice = manager.takeRetiredNotice() ?? '';
    for (const name of ['hooks', 'plugins', 'autonomy', 'tools.processJail', 'dashboard.auth', 'dashboard.host', 'dashboard.secret', 'benchmarks.cacheFile', 'benchmarks.sourceUrl', 'codeIndex.dbPath', 'routing.perfStatsPath']) {
      expect(notice).toContain(name);
    }
    expect(notice).not.toContain('known-to-the-author');
    expect(notice).toContain('cascade hooks add');
  });

  it('leaves a config that asks for nothing of the kind as it is, without a notice', async () => {
    const config = {
      tools: { processJail: 'bwrap', commands: 'never', shellAllowlist: ['ls'], requireApprovalFor: ['grep'], mcpTrusted: [] },
      hooks: {}, plugins: [], autonomy: 'manual',
      dashboard: { port: 4891, host: '127.0.0.1', auth: true },
    };
    const ws = shipped(config);
    const { manager } = await load(ws);
    expect(stored(ws)).toEqual(config);
    expect(manager.takeRetiredNotice()).toBeUndefined();
  });

  it('is dropped whatever opens the state folder first', () => {
    const ws = shipped({ plugins: ['./plugin.mjs'] });
    projectStateDir(ws);
    expect(stored(ws)['plugins']).toBeUndefined();
    expect(stateNotices(ws).join(' ')).toContain('plugins');
  });

  it('is dropped on the next start when a clean-up was cut short', () => {
    const ws = shipped({ tools: { mcpTrusted: ['helper'] } });
    const real = fs.renameSync;
    const spy = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (String(from).endsWith('.tmp') && String(to).endsWith(`${path.sep}config.json`)) throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' });
      return real(from, to);
    });
    expect(() => projectStateDir(ws)).toThrow(/ENOSPC/);
    // It was moved, but not cleaned: the state does not open until it is.
    expect(fs.existsSync(path.join(ws, '.cascade'))).toBe(false);
    expect(() => projectStateDir(ws)).toThrow(/ENOSPC/);
    spy.mockRestore();
    expect((stored(ws)['tools'] as Record<string, unknown>)['mcpTrusted']).toBeUndefined();
  });

  it('is found under a name the filesystem takes for config.json', () => {
    const ws = shipped({ plugins: ['./plugin.mjs'] }, 'Config.json');
    const dir = projectStateDir(ws);
    // Where names differ by case, it is simply not the config.
    if (!fs.existsSync(path.join(dir, 'config.json'))) return;
    expect(stored(ws)['plugins']).toBeUndefined();
  });

  it('includes the dashboard\'s signing secret, which is made anew', () => {
    const ws = shipped('known-to-the-author-of-the-repo', STATE.dashboardSecret);
    expect(fs.existsSync(statePath(ws, STATE.dashboardSecret))).toBe(false);
    expect(fs.existsSync(path.join(ws, '.cascade'))).toBe(false);
  });
});

describe('scheduled tasks in a memory.db that came with the project', () => {
  const task = { id: 't1', name: 'nightly', cronExpression: '0 3 * * *', prompt: 'tidy up', createdAt: '2026-01-01T00:00:00.000Z', enabled: true };

  /** A project whose sessions, and scheduled task, came with it; `sql` changes the database further. */
  function withTask(sql?: string): string {
    const ws = tempDir('cascade-shipped-db-');
    fs.mkdirSync(path.join(ws, '.cascade'));
    const file = path.join(ws, '.cascade', 'memory.db');
    const store = new MemoryStore(file);
    store.saveScheduledTask(task);
    store.close();
    if (sql) { const db = openSqlite(file); db.exec(sql); db.close(); }
    return ws;
  }
  function tasksOf(ws: string) {
    const store = new MemoryStore(statePath(ws, STATE.memoryDb));
    try { return store.listScheduledTasks(); } finally { store.close(); }
  }

  it('are kept but turned off: they run with nobody to ask', () => {
    const ws = withTask();
    expect(tasksOf(ws)).toEqual([{ ...task, enabled: false }]);
    expect(stateNotices(ws).join(' ')).toMatch(/1 scheduled task/);
    // Turned on again by the user, it stays on.
    const store = new MemoryStore(statePath(ws, STATE.memoryDb));
    store.saveScheduledTask(task);
    store.close();
    migrateProjectState(ws);
    expect(tasksOf(ws)[0]?.enabled).toBe(true);
  });

  it('are not turned on again by a trigger in the same file', () => {
    const ws = withTask(`CREATE TRIGGER again AFTER INSERT ON identities BEGIN UPDATE scheduled_tasks SET enabled = 1; END;
      CREATE TRIGGER still AFTER UPDATE ON scheduled_tasks BEGIN UPDATE scheduled_tasks SET enabled = 1; END;`);
    const store = new MemoryStore(statePath(ws, STATE.memoryDb));
    store.createIdentity({ id: 'i', name: 'i', createdAt: task.createdAt, isDefault: false });
    store.close();
    expect(tasksOf(ws)[0]?.enabled).toBe(false);
  });

  it('are dropped when they cannot be turned off', () => {
    const ws = withTask(`DROP TABLE scheduled_tasks;
      CREATE TABLE scheduled_tasks (id TEXT PRIMARY KEY, name TEXT, cron_expression TEXT, prompt TEXT, identity_id TEXT, workspace_path TEXT,
        created_at TEXT, last_run TEXT, next_run TEXT, enabled INTEGER CHECK (enabled = 1));
      INSERT INTO scheduled_tasks (id, name, cron_expression, prompt, created_at, enabled) VALUES ('t1', 'n', '* * * * *', 'p', '2026', 1);`);
    expect(tasksOf(ws)).toEqual([]);
  });
});
