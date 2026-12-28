import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MemoryStore } from '../memory/store.js';
import { FileDeleteTool, FileEditTool, FileWriteTool } from '../tools/file.js';
import type { CascadeConfig, CascadeRunResult, ToolExecuteOptions } from '../types.js';
import { openSqlite } from '../utils/sqlite.js';
import { Changes } from './changes.js';
import { DashboardServer } from './server.js';
import { start } from '../core/test-support/engine.js';

const hasSqlite = (() => { try { openSqlite(':memory:').close(); return true; } catch { return false; } })();
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

describe.skipIf(!hasSqlite)('what the runs of a chat did to the files', () => {
  let dir = '';
  let store: MemoryStore;
  let changes: Changes;
  const file = (name: string): string => path.join(dir, 'project', name);
  /** A run's tools, with what they change kept under its task. */
  const run = (task: string) => {
    const options = { saveSnapshot: async (p, before) => { store.addFileSnapshot(task, p, before); } } as Partial<ToolExecuteOptions> as ToolExecuteOptions;
    const tool = <T extends FileWriteTool | FileEditTool | FileDeleteTool>(t: T): T => { Object.assign(t, { workspaceRoot: path.join(dir, 'project') }); return t; };
    return {
      write: (name: string, content: string) => tool(new FileWriteTool()).execute({ path: name, content }, options),
      edit: (name: string, old_string: string, new_string: string) => tool(new FileEditTool()).execute({ path: name, old_string, new_string }, options),
      remove: (name: string) => tool(new FileDeleteTool()).execute({ path: name }, options),
    };
  };
  const settle = () => new Promise((r) => setTimeout(r, 40));
  /** Each change in short: its lines come as `-one +two`. */
  const listed = async () => {
    await settle();
    return (await changes.list('chat')).changes.map(({ filePath, parts, ...c }) => [path.basename(filePath), { ...c, lines: parts.flatMap((p) => p.lines).filter((l) => !l.startsWith(' ')).join(' ') }]);
  };
  const project = () => path.join(dir, 'project');
  const begin = (task: string) => { changes.began('chat', task, project()); return run(task); };

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-changes-'));
    await fs.mkdir(path.join(dir, 'project'));
    store = new MemoryStore(path.join(dir, 'memory.db'));
    changes = new Changes(() => store);
    await fs.writeFile(file('a.ts'), 'one\n');
    await fs.writeFile(file('logo.png'), PNG);
  });
  afterEach(async () => { store.close(); await fs.rm(dir, { recursive: true, force: true }); });

  it('is each file as it was before the first of them, and is now, line by line', async () => {
    const [one, two] = [begin('t1'), begin('t2')];
    await one.edit('a.ts', 'one', 'two');
    await one.write('new.ts', 'made\n');
    await two.edit('a.ts', 'two', 'three');
    await two.edit('new.ts', 'made', 'made and changed');
    await settle();
    await changes.ended('chat');
    expect(await listed()).toEqual([
      ['a.ts', { added: 1, removed: 1, lines: '-one +three' }],
      ['new.ts', { added: 1, removed: 0, lines: '+made and changed', made: true }],
    ]);
    const { folder, changes: [a] } = await changes.list('chat');
    expect([folder, a!.parts]).toEqual([project(), [{ was: 1, is: 1, lines: ['-one', '+three'] }]]);
  });

  it('is undone to the byte: a picture comes back whole, and what was made is taken away', async () => {
    const one = begin('t1');
    await one.remove('logo.png');
    await one.write('new.ts', 'made\n');
    await one.edit('a.ts', 'one', 'two');
    await settle();
    await changes.ended('chat');
    expect(await listed()).toEqual([['a.ts', expect.anything()], ['logo.png', { added: 0, removed: 0, lines: '', gone: true, noText: true }], ['new.ts', expect.anything()]]);
    expect(await changes.undo('chat', { only: file('new.ts') })).toEqual({ restored: 1, failed: [], edited: [] });
    expect((await listed()).map(([name]) => name)).toEqual(['a.ts', 'logo.png']);
    expect(await changes.undo('chat')).toEqual({ restored: 2, failed: [], edited: [] });
    expect((await fs.readFile(file('logo.png'))).equals(PNG)).toBe(true);
    expect(await fs.readFile(file('a.ts'), 'utf-8')).toBe('one\n');
    await expect(fs.stat(file('new.ts'))).rejects.toThrow();
    // What the person does with them after that is theirs.
    await fs.writeFile(file('a.ts'), 'by hand\n');
    expect(await listed()).toEqual([]);
  });

  it('is no change any more once it was kept, and a later one counts from there', async () => {
    const one = begin('t1');
    await one.edit('a.ts', 'one', 'two');
    await one.write('new.ts', 'made\n');
    await settle();
    await changes.ended('chat');
    changes.keep('chat', file('a.ts'));
    expect((await listed()).map(([name]) => name)).toEqual(['new.ts']);
    await begin('t2').edit('a.ts', 'two', 'three');
    await settle();
    await changes.ended('chat');
    expect(await listed()).toEqual([['a.ts', { added: 1, removed: 1, lines: '-two +three' }], ['new.ts', expect.anything()]]);
    changes.keep('chat');
    expect(await listed()).toEqual([]);
    expect(await changes.undo('chat')).toEqual({ restored: 0, failed: [], edited: [] });
    expect(await fs.readFile(file('a.ts'), 'utf-8')).toBe('three\n');
  });

  it('names what a command changed, which cannot be undone, and nothing else can be written to', async () => {
    await begin('t1').edit('a.ts', 'one', 'two');
    await fs.writeFile(file('out.js'), 'built');
    await fs.mkdir(file('.cascade'));
    await fs.writeFile(file('.cascade/rules.md'), 'its own');
    await settle();
    await changes.ended('chat', { t2Results: [{ t3Results: [{ wrote: ['a.ts', 'out.js', 'gone.js', '.cascade/rules.md'] }] }] } as unknown as CascadeRunResult);
    expect(await listed()).toEqual([['a.ts', { added: 1, removed: 1, lines: '-one +two' }], ['out.js', { added: 0, removed: 0, lines: '', noText: true, byCommand: true }]]);
    expect(changes.has('chat', file('out.js'))).toBe(false);
    expect(await changes.undo('chat', { only: file('out.js') })).toEqual({ restored: 0, failed: [], edited: [] });
    expect(await fs.readFile(file('out.js'), 'utf-8')).toBe('built');
    changes.keep('chat', file('out.js'));
    expect((await listed()).map(([name]) => name)).toEqual(['a.ts']);
  });

  it('leaves alone what was changed by hand since, unless that is to go too', async () => {
    const one = begin('t1');
    await one.edit('a.ts', 'one', 'two');
    await one.write('new.ts', 'made\n');
    await settle();
    await changes.ended('chat');
    await fs.appendFile(file('a.ts'), 'by hand\n');
    expect(await listed()).toEqual([['a.ts', { added: 2, removed: 1, lines: '-one +two +by hand', edited: true }], ['new.ts', { added: 1, removed: 0, lines: '+made', made: true }]]);
    expect(await changes.undo('chat')).toEqual({ restored: 1, failed: [], edited: [file('a.ts')] });
    expect(await fs.readFile(file('a.ts'), 'utf-8')).toBe('two\nby hand\n');
    expect(await changes.undo('chat', { only: file('a.ts'), force: true })).toEqual({ restored: 1, failed: [], edited: [] });
    expect(await fs.readFile(file('a.ts'), 'utf-8')).toBe('one\n');
  });

  it('never goes back past what the person made of a file between two runs', async () => {
    await begin('t1').edit('a.ts', 'one', 'two');
    await settle();
    await changes.ended('chat');
    await fs.appendFile(file('a.ts'), 'by hand\n');
    await begin('t2').edit('a.ts', 'two', 'three');
    await settle();
    await changes.ended('chat');
    expect(await listed()).toEqual([['a.ts', { added: 1, removed: 1, lines: '-two +three' }]]);
    expect(await changes.undo('chat')).toMatchObject({ restored: 1 });
    expect(await fs.readFile(file('a.ts'), 'utf-8')).toBe('two\nby hand\n');
  });

  it('is there when Cascade was closed meanwhile; of a run cut off by that, a file may have been changed since', async () => {
    await begin('t1').edit('a.ts', 'one', 'two');
    await settle();
    await changes.ended('chat');
    changes = new Changes(() => store);
    expect(await listed()).toEqual([['a.ts', { added: 1, removed: 1, lines: '-one +two' }]]);
    await begin('t2').edit('a.ts', 'two', 'three');
    expect(await listed()).toEqual([['a.ts', { added: 1, removed: 1, lines: '-one +three', edited: true }]]);
  });

  it('is sent in part where it is long, and not line by line where the two have nothing in common', async () => {
    const one = begin('t1');
    await one.write('long.txt', 'line\n'.repeat(5_000));
    await settle();
    await changes.ended('chat');
    const [long] = (await changes.list('chat')).changes;
    expect([long!.added, long!.more, long!.parts.flatMap((p) => p.lines).length]).toEqual([5_000, true, 3_000]);
    const words = (n: number) => Array.from({ length: 20_000 }, (_, i) => `${(i * n) % 9_973}`).join('\n');
    await fs.writeFile(file('a.ts'), words(7));
    await one.write('a.ts', words(11));
    await settle();
    const began = Date.now();
    expect((await changes.list('chat')).changes[0]).toMatchObject({ noText: true });
    expect(Date.now() - began).toBeLessThan(2_500);
  });

  it('is kept and undone over the desktop\'s own routes, but not while a run is at work on it', async () => {
    const config = { version: '1.0', defaultIdentityId: 'default', providers: [], models: {}, tools: {}, hooks: {}, dashboard: { port: 0, auth: false, teamMode: 'single' }, telemetry: { enabled: false }, memory: {}, workspace: {} } as unknown as CascadeConfig;
    const server = new DashboardServer(config, store, project());
    const inside = server as unknown as { app: http.RequestListener; activeSessions: Map<string, unknown>; changes: Changes };
    const listening = http.createServer(inside.app);
    await new Promise<void>((r) => { listening.listen(0, '127.0.0.1', r); });
    const at = `http://127.0.0.1:${(listening.address() as AddressInfo).port}/api/sessions/chat`;
    const ask = async (what: string, body?: object) => {
      const res = await fetch(`${at}/${what}`, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
      return [res.status, await res.json()] as [number, Record<string, unknown>];
    };
    try {
      inside.changes.began('chat', 't1', project());
      await run('t1').edit('a.ts', 'one', 'two');
      await run('t1').write('new.ts', 'made\n');
      await settle();
      await inside.changes.ended('chat');
      expect(await ask('changes')).toMatchObject([200, { sessionId: 'chat', folder: project(), changes: [{ filePath: file('a.ts'), added: 1, removed: 1 }, { filePath: file('new.ts'), made: true }] }]);

      inside.activeSessions.set('chat', {});
      for (const what of ['rollback', 'revert-file']) expect(await ask(what, { filePath: file('a.ts') })).toMatchObject([409, { error: expect.stringContaining('still working') }]);
      inside.activeSessions.clear();

      expect(await ask('revert-file', { filePath: path.join(dir, 'memory.db') })).toMatchObject([404, {}]);
      await fs.appendFile(file('a.ts'), 'by hand\n');
      expect(await ask('revert-file', { filePath: file('a.ts') })).toMatchObject([409, { edited: [file('a.ts')] }]);
      expect(await ask('rollback', {})).toMatchObject([200, { restored: 1, message: '1 file put back. Left as you changed them since: a.ts.' }]);
      expect(await ask('keep-changes', { filePath: 3 })).toMatchObject([400, {}]);
      expect(await ask('keep-changes', { filePath: file('a.ts') })).toEqual([200, { ok: true }]);
      expect(await ask('changes')).toMatchObject([200, { changes: [] }]);
      expect(await fs.readFile(file('a.ts'), 'utf-8')).toBe('two\nby hand\n');
    } finally {
      await new Promise((r) => { listening.close(r); });
      await server.stop().catch(() => undefined);
    }
  });

  it('is there after a whole run, whose id is no chat\'s, and only where it is asked for', async () => {
    for (const asked of [false, true]) {
      if (asked) store.keepFiles();
      const { cascade, dir: folder } = await start('T3', { work: (a) => (a.nth === 1 ? { toolCalls: [{ id: '1', name: 'file_write', input: { path: 'made.txt', content: 'hello\n' } }] } : 'Wrote made.txt.') }, { hold: true, config: { tools: { shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false } } });
      cascade.setStore(store);
      let task = '';
      cascade.on('run:started', (e: { taskId: string }) => { task = e.taskId; });
      await cascade.run({ prompt: 'Write hello into made.txt', approvalCallback: async () => ({ approved: true, always: true }) });
      expect(await fs.readFile(path.join(folder, 'made.txt'), 'utf-8')).toBe('hello\n');
      changes = new Changes(() => store);
      changes.began('chat', task, folder);
      await settle();
      await changes.ended('chat');
      expect(await listed()).toEqual(asked ? [['made.txt', { added: 1, removed: 0, lines: '+hello', made: true }]] : []);
    }
  });
});
