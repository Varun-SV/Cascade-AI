import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryStore } from '../memory/store.js';
import { FileDeleteTool, FileEditTool, FileWriteTool } from '../tools/file.js';
import type { CascadeConfig, ToolExecuteOptions } from '../types.js';
import { openSqlite } from '../utils/sqlite.js';
import { Changes } from './changes.js';
import { DashboardServer } from './server.js';
import { keepBefore, lookAt, stateOf } from '../tools/utils/before.js';
import { gate, piece, start } from '../core/test-support/engine.js';

const hasSqlite = (() => { try { openSqlite(':memory:').close(); return true; } catch { return false; } })();
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

describe.skipIf(!hasSqlite)('what the runs of a chat did to the files', () => {
  let dir = '';
  let store: MemoryStore;
  let changes: Changes;
  const file = (name: string): string => path.join(dir, 'project', name);
  /** A run's tools, with what they change kept under its task, and how they leave it: as a worker does it. */
  const run = (task: string) => {
    const use = async <T extends FileWriteTool | FileEditTool | FileDeleteTool>(tool: T, input: Record<string, unknown>) => {
      Object.assign(tool, { workspaceRoot: path.join(dir, 'project') });
      const kept: string[] = [];
      const options = { saveSnapshot: async (p, before) => { store.addFileSnapshot(task, p, before); kept.push(p); } } as Partial<ToolExecuteOptions> as ToolExecuteOptions;
      await tool.execute(input, options);
      for (const p of kept) store.fileLeft(task, p, stateOf(await lookAt(p)));
    };
    return {
      write: (name: string, content: string) => use(new FileWriteTool(), { path: name, content }),
      edit: (name: string, old_string: string, new_string: string) => use(new FileEditTool(), { path: name, old_string, new_string }),
      remove: (name: string) => use(new FileDeleteTool(), { path: name }),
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
  afterEach(async () => { vi.useRealTimers(); vi.restoreAllMocks(); store.close(); await fs.rm(dir, { recursive: true, force: true }); });

  it('is each file as it was before the first of them, and is now, line by line', async () => {
    const [one, two] = [begin('t1'), begin('t2')];
    await one.edit('a.ts', 'one', 'two');
    await one.write('new.ts', 'made\n');
    await two.edit('a.ts', 'two', 'three');
    await two.edit('new.ts', 'made', 'made and changed');
    await settle();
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
    changes.keep('chat', file('a.ts'));
    expect((await listed()).map(([name]) => name)).toEqual(['new.ts']);
    await begin('t2').edit('a.ts', 'two', 'three');
    await settle();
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
    changes.ended('chat', 't1', { wrote: ['a.ts', 'out.js', 'gone.js', '.cascade/rules.md'] });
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
    await fs.appendFile(file('a.ts'), 'by hand\n');
    await begin('t2').edit('a.ts', 'two', 'three');
    await settle();
    expect(await listed()).toEqual([['a.ts', { added: 1, removed: 1, lines: '-two +three' }]]);
    expect(await changes.undo('chat')).toMatchObject({ restored: 1 });
    expect(await fs.readFile(file('a.ts'), 'utf-8')).toBe('two\nby hand\n');
  });

  it('leaves alone what was changed by hand after one run, though another came that did not touch it', async () => {
    await begin('t1').edit('a.ts', 'one', 'two');
    await settle();
    await fs.appendFile(file('a.ts'), 'by hand\n');
    await begin('t2').write('b.ts', 'other\n');
    begin('t3'); // one that only answered, or failed
    changes.ended('chat', 't2'); changes.ended('chat', 't3');
    await settle();
    expect(await listed()).toEqual([['a.ts', { added: 2, removed: 1, lines: '-one +two +by hand', edited: true }], ['b.ts', { added: 1, removed: 0, lines: '+other', made: true }]]);
    expect(await changes.undo('chat')).toEqual({ restored: 1, failed: [], edited: [file('a.ts')] });
    expect(await fs.readFile(file('a.ts'), 'utf-8')).toBe('two\nby hand\n');
  });

  it('leaves alone, too, what was changed by hand between two writes of the same file by one run', async () => {
    const one = begin('t1');
    await one.edit('a.ts', 'one', 'two');
    await fs.appendFile(file('a.ts'), 'by hand\n');
    await one.edit('a.ts', 'two', 'three');
    // However often it writes it after that.
    await one.edit('a.ts', 'three', 'four');
    expect(await listed()).toEqual([['a.ts', { added: 2, removed: 1, lines: '-one +four +by hand', edited: true }]]);
    expect(await changes.undo('chat')).toEqual({ restored: 0, failed: [], edited: [file('a.ts')] });
    expect(await fs.readFile(file('a.ts'), 'utf-8')).toBe('four\nby hand\n');
    // A later run that writes it goes back to what that found, the line by hand in it.
    await begin('t2').edit('a.ts', 'four', 'five');
    await settle();
    expect(await changes.undo('chat')).toEqual({ restored: 1, failed: [], edited: [] });
    expect(await fs.readFile(file('a.ts'), 'utf-8')).toBe('four\nby hand\n');
  });

  it('takes a file for the run\'s own that it wrote again and again, also where that was too large to keep', async () => {
    const one = begin('t1');
    await one.write('a.ts', 'x'.repeat(33 * 1024 * 1024));
    await one.write('a.ts', 'two\n');
    expect(await listed()).toEqual([['a.ts', { added: 1, removed: 1, lines: '-one +two' }]]);
    await settle();
    expect(await changes.undo('chat')).toEqual({ restored: 1, failed: [], edited: [] });
  });

  it('can be undone for a week, also where Cascade is never closed in between', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const day = 86_400_000, first = Date.now();
    await begin('t1').edit('a.ts', 'one', 'two');
    vi.setSystemTime(first + 5 * day);
    await begin('t2').write('new.ts', 'made\n');
    vi.setSystemTime(first + 6.9 * day);
    store.dropOldFiles();
    expect((await listed()).map(([name]) => name)).toEqual(['a.ts', 'new.ts']);
    // Over, from that moment on.
    vi.setSystemTime(first + 7.1 * day);
    expect((await listed()).map(([name]) => name)).toEqual(['new.ts']);
    expect(await changes.undo('chat', { only: file('a.ts'), force: true })).toEqual({ restored: 0, failed: [], edited: [] });
    expect(await fs.readFile(file('a.ts'), 'utf-8')).toBe('two\n');
    // And gone from the disk with the next look at the clock: a run's files, and how it left them, all at once.
    expect(store.getLatestFileSnapshots('t1')).toHaveLength(1);
    store.dropOldFiles();
    expect([store.getLatestFileSnapshots('t1'), [...store.filesLeft('t1')], store.getLatestFileSnapshots('t2').length, store.filesLeft('t2').size]).toEqual([[], [], 1, 1]);
  });

  it('stays as it is when the next request of the chat fails before its run has begun', async () => {
    const config = { version: '1.0', defaultIdentityId: 'default', providers: [], models: {}, tools: {}, hooks: {}, dashboard: { port: 0, auth: false, teamMode: 'single' }, telemetry: { enabled: false }, memory: {}, workspace: {} } as unknown as CascadeConfig;
    const server = new DashboardServer(config, store, project()) as unknown as {
      persistRunStart(sessionId: string, prompt: string): string; recordSessionTask(sessionId: string, taskId: string, folder: string): void;
      persistRunEnd(...of: unknown[]): void; onRunEnded(hook: (ids: { taskId?: string }) => void): void;
    };
    // Nothing of this computer's own list of chats, and nobody to tell of it a moment later.
    Object.assign(server, { globalStore: store, throttledBroadcast: () => {} });
    const ended: Array<string | undefined> = [];
    server.onRunEnded(({ taskId }) => ended.push(taskId));
    await fs.writeFile(file('built.js'), 'built');
    server.persistRunStart('chat', 'Build it');
    server.recordSessionTask('chat', 't1', project());
    server.persistRunEnd('chat', 'title', 'Build it', 'Built.', 'COMPLETED', { taskId: 't1', wrote: ['built.js'], usage: { totalTokens: 1, estimatedCostUsd: 0 } });
    expect((await listed()).map(([name]) => name)).toEqual(['built.js']);
    // A hook refuses it, say, or there is no provider to ask.
    server.persistRunStart('chat', 'And now test it');
    server.persistRunEnd('chat', 'title', 'And now test it', undefined, 'FAILED');
    expect((await listed()).map(([name]) => name)).toEqual(['built.js']);
    // One that fails after it has begun is that very run.
    server.persistRunStart('chat', 'Once more');
    server.recordSessionTask('chat', 't3', project());
    await fs.writeFile(file('half.js'), 'half');
    server.persistRunEnd('chat', 'title', 'Once more', undefined, 'FAILED', undefined, { wrote: ['half.js'], took: [] });
    expect(ended).toEqual(['t1', undefined, 't3']);
    // What it had done by then is there, too.
    expect((await listed()).map(([name]) => name)).toEqual(['built.js', 'half.js']);
  });

  it('is gone from the disk after a week without Cascade being opened again', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    const config = { version: '1.0', defaultIdentityId: 'default', providers: [], models: {}, tools: {}, hooks: {}, dashboard: { port: 0, auth: false, teamMode: 'single' }, telemetry: { enabled: false }, memory: {}, workspace: {} } as unknown as CascadeConfig;
    const server = new DashboardServer(config, store, project());
    Object.assign(server, { port: 0 });
    await server.start();
    try {
      await begin('t1').edit('a.ts', 'one', 'two');
      await settle();
      const hour = 3_600_000;
      vi.advanceTimersByTime(hour);
      expect(store.getLatestFileSnapshots('t1')).toHaveLength(1);
      vi.setSystemTime(Date.now() + 7 * 24 * hour);
      vi.advanceTimersByTime(hour);
      expect(store.getLatestFileSnapshots('t1')).toEqual([]);
    } finally { await server.stop(); }
  });

  it('leaves alone, too, what was changed by hand while the run still went on', async () => {
    const one = begin('t1');
    await one.edit('a.ts', 'one', 'two');
    await settle();
    await fs.appendFile(file('a.ts'), 'by hand\n');
    await one.write('b.ts', 'other\n');
    await settle();
    changes.ended('chat', 't1');
    expect(await changes.undo('chat')).toEqual({ restored: 1, failed: [], edited: [file('a.ts')] });
  });

  it.skipIf(process.platform === 'win32')('is never undone through a link that has come in its place, whoever asks, nor read there', async () => {
    const elsewhere = path.join(dir, 'elsewhere');
    await fs.mkdir(elsewhere);
    await fs.mkdir(file('src'));
    await fs.writeFile(file('src/deep.ts'), 'deep\n');
    for (const name of ['a.ts', 'deep.ts', 'new.ts']) await fs.writeFile(path.join(elsewhere, name), 'not to be touched\n');
    const one = begin('t1');
    await one.edit('a.ts', 'one', 'two');
    await one.edit('src/deep.ts', 'deep', 'deeper');
    await one.write('new.ts', 'made\n');
    await settle();
    // The file itself, a folder on the way, and one that was made.
    for (const name of ['a.ts', 'new.ts']) { await fs.rm(file(name)); await fs.symlink(path.join(elsewhere, name), file(name)); }
    await fs.rm(file('src'), { recursive: true });
    await fs.symlink(elsewhere, file('src'));
    const [opened, read, asked] = [vi.spyOn(fs, 'open'), vi.spyOn(fs, 'readFile'), vi.spyOn(fs, 'stat')];
    expect((await listed()).map(([name, c]) => [name, c])).toEqual(['a.ts', 'new.ts', 'deep.ts'].map((name) => [name, { added: 0, removed: 0, lines: '', noText: true, moved: true }]));
    const all = [file('a.ts'), file('src/deep.ts'), file('new.ts')];
    expect(await changes.undo('chat', { force: true })).toEqual({ restored: 0, failed: all, edited: [] });
    // Not even looked into: only whether the project is there is asked.
    expect([opened.mock.calls, read.mock.calls, asked.mock.calls.filter(([p]) => p !== project())]).toEqual([[], [], []]);
    vi.restoreAllMocks();
    for (const name of ['a.ts', 'deep.ts', 'new.ts']) expect(await fs.readFile(path.join(elsewhere, name), 'utf-8')).toBe('not to be touched\n');
    expect(await fs.readdir(elsewhere)).toHaveLength(3);
  });

  it.skipIf(process.platform === 'win32')('is not written through a link that comes in its place while it is being undone', async () => {
    const elsewhere = path.join(dir, 'elsewhere');
    await fs.mkdir(elsewhere);
    await fs.mkdir(file('src'));
    await fs.writeFile(file('src/deep.ts'), 'deep\n');
    await fs.writeFile(path.join(elsewhere, 'deep.ts'), 'not to be touched\n');
    await begin('t1').edit('src/deep.ts', 'deep', 'deeper');
    await settle();
    const open = fs.open;
    vi.spyOn(fs, 'open').mockImplementationOnce(async (...of) => {
      const opened = await open(...of);
      await fs.rename(file('src'), file('moved'));
      await fs.symlink(elsewhere, file('src'));
      return opened;
    });
    expect(await changes.undo('chat')).toEqual({ restored: 0, failed: [file('src/deep.ts')], edited: [] });
    expect([await fs.readdir(elsewhere), await fs.readFile(path.join(elsewhere, 'deep.ts'), 'utf-8')]).toEqual([['deep.ts'], 'not to be touched\n']);
    // Nor is the last step of the way followed where it became one just before it is opened.
    await fs.symlink(path.join(elsewhere, 'deep.ts'), file('link.ts'));
    expect([await lookAt(file('link.ts'), { here: true }), await lookAt(file('link.ts'))]).toMatchObject([{ other: true }, { content: 'not to be touched\n' }]);
  });

  it('is not undone to a version in between, where the first was too large to keep', async () => {
    await fs.writeFile(file('big.txt'), Buffer.alloc(33 * 1024 * 1024, 'x'));
    const one = begin('t1');
    await one.write('big.txt', 'small\n');
    await one.write('big.txt', 'smaller\n');
    await begin('t2').write('big.txt', 'smallest\n');
    await settle();
    expect(await listed()).toEqual([['big.txt', { added: 0, removed: 0, lines: '', noText: true, lost: true }]]);
    expect(await changes.undo('chat', { force: true })).toEqual({ restored: 0, failed: [file('big.txt')], edited: [] });
    expect(await fs.readFile(file('big.txt'), 'utf-8')).toBe('smallest\n');
  });

  it.skipIf(process.platform === 'win32')('comes back as what it was: a script can still be run', async () => {
    await fs.writeFile(file('go.sh'), '#!/bin/sh\n', { mode: 0o755 });
    const one = begin('t1');
    await one.remove('go.sh');
    await one.edit('a.ts', 'one', 'two');
    await settle();
    await changes.undo('chat');
    expect((await fs.stat(file('go.sh'))).mode & 0o777).toBe(0o755);
    expect((await fs.readdir(project())).sort()).toEqual(['a.ts', 'go.sh', 'logo.png']);
  });

  it.skipIf(process.platform === 'win32')('is one of its permissions alone, too, and those are given back', async () => {
    await fs.chmod(file('a.ts'), 0o644);
    const one = begin('t1');
    await one.write('a.ts', 'one\n');
    await fs.chmod(file('a.ts'), 0o755);
    store.fileLeft('t1', file('a.ts'), stateOf(await lookAt(file('a.ts')))); // as after a command of the run
    expect(await listed()).toEqual([['a.ts', { added: 0, removed: 0, lines: '', mode: ['644', '755'] }]]);
    expect(await changes.undo('chat')).toEqual({ restored: 1, failed: [], edited: [] });
    expect([(await fs.stat(file('a.ts'))).mode & 0o777, await fs.readFile(file('a.ts'), 'utf-8')]).toEqual([0o644, 'one\n']);
    expect(await listed()).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')('puts a private file back without it being open to others in between', async () => {
    await fs.chmod(file('a.ts'), 0o600);
    await begin('t1').edit('a.ts', 'one', 'two');
    const chmod = fs.chmod.bind(fs);
    const before: string[] = [];
    const spy = vi.spyOn(fs, 'chmod').mockImplementation(async (at, mode) => { before.push(((await fs.stat(at)).mode & 0o777).toString(8)); await chmod(at, mode); });
    try { expect(await changes.undo('chat')).toMatchObject({ restored: 1 }); } finally { spy.mockRestore(); }
    expect(before).toEqual(['600']);
    expect([(await fs.stat(file('a.ts'))).mode & 0o777, await fs.readFile(file('a.ts'), 'utf-8')]).toEqual([0o600, 'one\n']);
  });

  it.skipIf(process.platform === 'win32')('asks before it gives a file back the permissions that somebody has taken from it since', async () => {
    await fs.chmod(file('a.ts'), 0o644);
    await begin('t1').edit('a.ts', 'one', 'two');
    await fs.chmod(file('a.ts'), 0o600);
    expect(await listed()).toEqual([['a.ts', { added: 1, removed: 1, lines: '-one +two', edited: true, mode: ['644', '600'] }]]);
    expect(await changes.undo('chat')).toEqual({ restored: 0, failed: [], edited: [file('a.ts')] });
    expect((await fs.stat(file('a.ts'))).mode & 0o777).toBe(0o600);
    expect((await changes.undo('chat', { force: true })).restored).toBe(1);
    expect((await fs.stat(file('a.ts'))).mode & 0o777).toBe(0o644);
  });

  it('is there when Cascade was closed meanwhile; of a write that was cut off by that, the file may have been changed since', async () => {
    await begin('t1').edit('a.ts', 'one', 'two');
    await settle();
    changes = new Changes(() => store);
    expect(await listed()).toEqual([['a.ts', { added: 1, removed: 1, lines: '-one +two' }]]);
    begin('t2');
    await keepBefore(file('a.ts'), async (p, before) => store.addFileSnapshot('t2', p, before));
    await fs.writeFile(file('a.ts'), 'three\n');
    expect(await listed()).toEqual([['a.ts', { added: 1, removed: 1, lines: '-one +three', edited: true }]]);
  });

  it('is sent in part where it is long, and not line by line where the two have nothing in common', async () => {
    const one = begin('t1');
    await one.write('long.txt', 'line\n'.repeat(5_000));
    await settle();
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
    const inside = server as unknown as { app: http.RequestListener; activeSessions: Map<string, unknown>; changes: Changes; undoing: Promise<unknown> | null };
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
      expect(await ask('changes')).toMatchObject([200, { sessionId: 'chat', folder: project(), changes: [{ filePath: file('a.ts'), added: 1, removed: 1 }, { filePath: file('new.ts'), made: true }] }]);

      inside.activeSessions.set('chat', {});
      for (const what of ['rollback', 'revert-file']) expect(await ask(what, { filePath: file('a.ts') })).toMatchObject([409, { error: expect.stringContaining('still working') }]);
      inside.activeSessions.clear();
      // Another chat's run works in the same folder.
      inside.activeSessions.set('another', {});
      for (const what of ['rollback', 'revert-file']) expect((await ask(what, { filePath: file('a.ts') }))[0]).toBe(409);
      inside.activeSessions.clear();

      // One at a time, and a run that is asked for meanwhile waits for it (`await this.undoing` before each).
      const undo = inside.changes.undo.bind(inside.changes);
      let go = (): void => {};
      inside.changes.undo = async (...how) => { await new Promise<void>((done) => { go = done; }); return undo(...how); };
      const first = ask('revert-file', { filePath: file('new.ts') });
      await expect.poll(() => inside.undoing !== null).toBe(true);
      let began = false;
      const run2 = (async () => { await inside.undoing; began = true; })();
      expect((await ask('rollback', {}))[0]).toBe(409);
      expect((await ask('keep-changes', {}))[0]).toBe(409);
      expect(began).toBe(false);
      go();
      expect((await first)[0]).toBe(200);
      await run2;
      expect([inside.undoing, await fs.stat(file('new.ts')).catch(() => null)]).toEqual([null, null]);
      inside.changes.undo = undo;
      await run('t1').write('new.ts', 'made\n');
      await settle();

      expect(await ask('revert-file', { filePath: path.join(dir, 'memory.db') })).toMatchObject([404, {}]);
      await fs.appendFile(file('a.ts'), 'by hand\n');
      expect(await ask('revert-file', { filePath: file('a.ts') })).toMatchObject([409, { edited: [file('a.ts')] }]);
      expect(await ask('rollback', {})).toMatchObject([200, { restored: 1, message: '1 file put back. Left, as you may have changed it since: a.ts.' }]);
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
      changes.ended('chat', task);
      await settle();
      expect(await listed()).toEqual(asked ? [['made.txt', { added: 1, removed: 0, lines: '+hello', made: true }]] : []);
    }
  });

  it('has what a command of the run made of its file for the run\'s own work, and what came after that not', async () => {
    store.keepFiles();
    const calls = [{ name: 'file_write', input: { path: 'made.txt', content: 'hello\n' } }, { name: 'shell', input: { command: 'echo more >> made.txt' } }];
    const { cascade, dir: folder } = await start('T3', { work: (a) => (calls[a.nth - 1] ? { toolCalls: [{ id: `${a.nth}`, ...calls[a.nth - 1]! }] } : 'Wrote made.txt.') }, { hold: true, config: { tools: { shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false } } });
    cascade.setStore(store);
    let task = '';
    cascade.on('run:started', (e: { taskId: string }) => { task = e.taskId; changes.began('chat', task, folder); });
    await cascade.run({ prompt: 'Write hello into made.txt', approvalCallback: async () => ({ approved: true, always: true }) });
    await settle();
    changes.ended('chat', task);
    const made = path.join(folder, 'made.txt');
    expect((await fs.readFile(made, 'utf-8')).split(/\r?\n/).map((l) => l.trim())).toEqual(['hello', 'more', '']);
    expect((await listed()).map(([name, c]) => [name, (c as { edited?: boolean }).edited])).toEqual([['made.txt', undefined]]);
    await fs.appendFile(made, 'by hand\n');
    expect(await changes.undo('chat')).toEqual({ restored: 0, failed: [], edited: [made] });
  });

  it('has a file that a command of the run took away for the run\'s own work, and puts it back', async () => {
    store.keepFiles();
    let folder = '';
    const { cascade, dir: at } = await start('T3', { work: (a) => {
      if (a.nth === 1) return { toolCalls: [{ id: '1', name: 'file_edit', input: { path: 'old.txt', old_string: 'one', new_string: 'two' } }] };
      return a.nth === 2 ? { toolCalls: [{ id: '2', name: 'shell', input: { command: process.platform === 'win32' ? 'del old.txt' : 'unlink old.txt' } }] } : 'Took old.txt away.';
    } }, { hold: true, config: { tools: { shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false } } });
    folder = at;
    const old = path.join(folder, 'old.txt');
    await fs.writeFile(old, 'one\n');
    cascade.setStore(store);
    cascade.on('run:started', (e: { taskId: string }) => changes.began('chat', e.taskId, folder));
    await cascade.run({ prompt: 'Change old.txt, then take it away', approvalCallback: async () => ({ approved: true, always: true }) });
    expect(await listed()).toEqual([['old.txt', { added: 0, removed: 1, lines: '-one', gone: true }]]);
    expect(await changes.undo('chat')).toEqual({ restored: 1, failed: [], edited: [] });
    expect(await fs.readFile(old, 'utf-8')).toBe('one\n');
  });

  it('names what a worker that works alone wrote by a command only', async () => {
    store.keepFiles();
    let folder = '';
    const { cascade, dir: at } = await start('T3', { work: (a) => (a.nth === 1 ? { toolCalls: [{ id: '1', name: 'shell', input: { command: 'echo hello > made.txt' } }] } : 'Wrote made.txt.') }, { hold: true, config: { tools: { shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false } } });
    folder = at;
    cascade.setStore(store);
    cascade.on('run:started', (e: { taskId: string }) => changes.began('chat', e.taskId, folder));
    const result = await cascade.run({ prompt: 'Write hello into made.txt', approvalCallback: async () => ({ approved: true, always: true }) });
    expect(result.wrote).toEqual(['made.txt']);
    changes.ended('chat', result.taskId, result);
    expect((await listed()).map(([name, c]) => [name, (c as { byCommand?: boolean }).byCommand])).toEqual([['made.txt', true]]);
  });

  it('names what commands of the run took away, but not what they had made themselves', async () => {
    store.keepFiles();
    let folder = '';
    const commands = ['echo more >> changed.txt', 'rm changed.txt', 'rm old.txt', 'echo x > scratch.txt', 'rm scratch.txt', 'mv back.txt away.txt', 'mv away.txt back.txt'];
    const { cascade, dir: at } = await start('T3', { work: (a) => (commands[a.nth - 1] ? { toolCalls: [{ id: `${a.nth}`, name: 'shell', input: { command: commands[a.nth - 1]! } }] } : 'Done.') }, { hold: true, config: { tools: { shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false } } });
    folder = at;
    for (const name of ['changed.txt', 'old.txt', 'back.txt', 'by-hand.txt']) await fs.writeFile(path.join(folder, name), 'one\n');
    cascade.setStore(store);
    cascade.on('run:started', (e: { taskId: string }) => changes.began('chat', e.taskId, folder));
    const result = await cascade.run({ prompt: 'Tidy up', approvalCallback: async () => ({ approved: true, always: true }) });
    changes.ended('chat', result.taskId, result);
    await fs.rm(path.join(folder, 'by-hand.txt'));
    const gone = { added: 0, removed: 0, lines: '', noText: true, byCommand: true, gone: true };
    expect((await listed()).filter(([name]) => name !== 'back.txt')).toEqual([['changed.txt', gone], ['old.txt', gone]]);
    expect(await changes.undo('chat')).toEqual({ restored: 0, failed: [], edited: [] });

    // There again, and it is none.
    await fs.writeFile(path.join(folder, 'old.txt'), 'one\n');
    expect((await listed()).map(([name]) => name)).not.toContain('old.txt');
    changes.keep('chat', path.join(folder, 'changed.txt'));
    expect((await listed()).map(([name]) => name)).not.toContain('changed.txt');
  });

  it('has a file for changed by hand that was so while a command of the run only read', async () => {
    store.keepFiles();
    let folder = '';
    const { cascade, dir: at } = await start('T3', { work: (a) => {
      if (a.nth === 1) return { toolCalls: [{ id: '1', name: 'file_write', input: { path: 'made.txt', content: 'hello\n' } }] };
      return a.nth === 2 ? { toolCalls: [{ id: '2', name: 'shell', input: { command: 'ls' } }] } : 'Wrote made.txt.';
    } }, { hold: true, config: { tools: { shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false } } });
    folder = at;
    const made = path.join(folder, 'made.txt');
    // Between what is looked at before the command and after it: while it goes on.
    const tools = (cascade as unknown as { toolRegistry: { execute(name: string, ...of: unknown[]): Promise<unknown> } }).toolRegistry;
    const execute = tools.execute.bind(tools);
    tools.execute = async (name, ...of) => { const said = await execute(name, ...of); if (name === 'shell') appendFileSync(made, 'by hand\n'); return said; };
    cascade.setStore(store);
    cascade.on('run:started', (e: { taskId: string }) => changes.began('chat', e.taskId, folder));
    await cascade.run({ prompt: 'Write hello into made.txt', approvalCallback: async () => ({ approved: true, always: true }) });
    expect((await listed()).map(([name, c]) => [name, (c as { edited?: boolean }).edited])).toEqual([['made.txt', true]]);
    expect(await changes.undo('chat')).toEqual({ restored: 0, failed: [], edited: [made] });
  });

  it('is not sure of a file that changes while a command goes on that does not name it, and asks, also in later runs', async () => {
    store.keepFiles();
    let folder = '';
    const next = async (tools: Array<{ name: string; input: Record<string, unknown> }>, meanwhile?: () => void) => {
      const { cascade, dir: at } = await start('T3', { work: (a) => (tools[a.nth - 1] ? { toolCalls: [{ id: `${a.nth}`, ...tools[a.nth - 1]! }] } : 'Done.') }, { hold: true, ...(folder ? { dir: folder } : {}), config: { tools: { shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false } } });
      if (!folder) { folder = at; await fs.writeFile(path.join(folder, 'a.txt'), 'one\n'); const build = path.join(folder, 'build.js'); await fs.writeFile(build, 'require("fs").writeFileSync("out.js", "built");'); await fs.utimes(build, 1, 1); /* long there: what is as new as the command counts as its work */ }
      const tools_ = (cascade as unknown as { toolRegistry: { execute(name: string, ...of: unknown[]): Promise<unknown> } }).toolRegistry;
      const execute = tools_.execute.bind(tools_);
      tools_.execute = async (name, ...of) => { const said = await execute(name, ...of); if (name === 'shell') meanwhile?.(); return said; };
      cascade.setStore(store);
      cascade.on('run:started', (e: { taskId: string }) => changes.began('chat', e.taskId, folder));
      const result = await cascade.run({ prompt: 'Change a.txt and build', approvalCallback: async () => ({ approved: true, always: true }) });
      await settle();
      changes.ended('chat', result.taskId, result);
    };
    const a = () => path.join(folder, 'a.txt');
    const told = async () => Object.fromEntries((await listed()).map(([name, c]) => { const { edited, unsure } = c as { edited?: boolean; unsure?: boolean }; return [name, [edited, unsure]]; }));
    await next([{ name: 'file_edit', input: { path: 'a.txt', old_string: 'one', new_string: 'two' } }, { name: 'shell', input: { command: 'node build.js' } }], () => appendFileSync(a(), 'by hand\n'));
    expect(await told()).toEqual({ 'a.txt': [true, true], 'out.js': [undefined, undefined] });
    expect(await changes.undo('chat')).toEqual({ restored: 0, failed: [], edited: [a()] });
    expect(await fs.readFile(a(), 'utf-8')).toBe('two\nby hand\n');

    // A later run goes on with it: the doubt stays, and so does the way back to the first state.
    await next([{ name: 'file_edit', input: { path: 'a.txt', old_string: 'two', new_string: 'three' } }]);
    expect((await told())['a.txt']).toEqual([true, true]);
    expect(await changes.undo('chat')).toMatchObject({ restored: 0, edited: [a()] });
    expect(await changes.undo('chat', { force: true })).toMatchObject({ restored: 1 });
    expect(await fs.readFile(a(), 'utf-8')).toBe('one\n');
  });

  it('goes back to the first run where a later one changes the file by a command, and asks where somebody else did in between', async () => {
    store.keepFiles();
    let folder = '';
    const next = async (tools: Array<{ name: string; input: Record<string, unknown> }>) => {
      const { cascade, dir: at } = await start('T3', { work: (a) => (tools[a.nth - 1] ? { toolCalls: [{ id: `${a.nth}`, ...tools[a.nth - 1]! }] } : 'Done.') }, { hold: true, ...(folder ? { dir: folder } : {}), config: { tools: { shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false } } });
      if (!folder) { folder = at; await fs.writeFile(path.join(folder, 'a.txt'), 'one\n'); }
      cascade.setStore(store);
      cascade.on('run:started', (e: { taskId: string }) => changes.began('chat', e.taskId, folder));
      await cascade.run({ prompt: 'Change a.txt', approvalCallback: async () => ({ approved: true, always: true }) });
      await settle();
    };
    const a = () => fs.readFile(path.join(folder, 'a.txt'), 'utf-8');
    await next([{ name: 'file_edit', input: { path: 'a.txt', old_string: 'one', new_string: 'two' } }]);
    const add = (word: string) => ({ name: 'shell', input: { command: `echo ${word} >> a.txt` } });
    await next([add('three'), add('four')]);
    expect((await a()).split(/\s+/).filter(Boolean)).toEqual(['two', 'three', 'four']);
    expect(await listed()).toMatchObject([['a.txt', { added: 3, removed: 1 }]]);
    expect((await listed())[0]![1]).not.toHaveProperty('edited');

    // By hand, and then once more by a command: that has both in it.
    await fs.appendFile(path.join(folder, 'a.txt'), 'by hand\n');
    await next([add('five')]);
    expect(await listed()).toMatchObject([['a.txt', { edited: true }]]);
    expect(await changes.undo('chat')).toMatchObject({ restored: 0, edited: [path.join(folder, 'a.txt')] });
    expect(await changes.undo('chat', { force: true })).toMatchObject({ restored: 1 });
    expect(await a()).toBe('one\n');
  });

  it('has for the run\'s own what git made of its file', async () => {
    store.keepFiles();
    let folder = '';
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: folder });
    const { cascade, dir: at } = await start('T3', { work: (a) => {
      if (a.nth === 1) return { toolCalls: [{ id: '1', name: 'file_edit', input: { path: 'a.txt', old_string: 'second', new_string: 'edited' } }] };
      return a.nth === 2 ? { toolCalls: [{ id: '2', name: 'git', input: { operation: 'checkout', args: ['HEAD~1', '--', 'a.txt'] } }] } : 'Done.';
    } }, { hold: true, config: { tools: { shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false } } });
    folder = at;
    git('init', '-q');
    for (const words of ['first\n', 'second\n']) { await fs.writeFile(path.join(folder, 'a.txt'), words); git('add', 'a.txt'); git('commit', '-q', '-m', words.trim()); }
    cascade.setStore(store);
    cascade.on('run:started', (e: { taskId: string }) => changes.began('chat', e.taskId, folder));
    await cascade.run({ prompt: 'Bring back the first a.txt', approvalCallback: async () => ({ approved: true, always: true }) });
    expect(await fs.readFile(path.join(folder, 'a.txt'), 'utf-8')).toBe('first\n');
    expect(await listed()).toEqual([['a.txt', { added: 1, removed: 1, lines: '-second +first' }]]);
    expect(await changes.undo('chat')).toEqual({ restored: 1, failed: [], edited: [] });
  });

  it('has for the run\'s own what git made of its file from the folder that is in', async () => {
    store.keepFiles();
    let folder = '';
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: folder });
    const { cascade, dir: at } = await start('T3', { work: (a) => {
      if (a.nth === 1) return { toolCalls: [{ id: '1', name: 'file_edit', input: { path: 'src/a.txt', old_string: 'second', new_string: 'edited' } }] };
      return a.nth === 2 ? { toolCalls: [{ id: '2', name: 'git', input: { operation: 'checkout', cwd: 'src', args: ['HEAD~1', '--', 'a.txt'] } }] } : 'Done.';
    } }, { hold: true, config: { tools: { shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false } } });
    folder = at;
    git('init', '-q');
    await fs.mkdir(path.join(folder, 'src'));
    for (const words of ['first\n', 'second\n']) { await fs.writeFile(path.join(folder, 'src', 'a.txt'), words); git('add', '.'); git('commit', '-q', '-m', words.trim()); }
    cascade.setStore(store);
    cascade.on('run:started', (e: { taskId: string }) => changes.began('chat', e.taskId, folder));
    await cascade.run({ prompt: 'Bring back the first a.txt', approvalCallback: async () => ({ approved: true, always: true }) });
    expect(await listed()).toEqual([['a.txt', { added: 1, removed: 1, lines: '-second +first' }]]);
  });

  it.each([
    ['git add of everything', { name: 'git', input: { operation: 'add', args: ['.'] } }],
    ['git add of that file', { name: 'git', input: { operation: 'add', args: ['src/a.txt'] } }],
    ['git checkout of its folder', { name: 'git', input: { operation: 'checkout', args: ['--', 'src'] } }],
    ['git checkout of one with that name in another folder', { name: 'git', input: { operation: 'checkout', cwd: 'other', args: ['--', 'src/a.txt'] } }],
    ['git checkout of a new branch with its name', { name: 'git', input: { operation: 'checkout', args: ['-b', 'src/a.txt'] } }],
    ['git stash with its name for a message', { name: 'git', input: { operation: 'stash', args: ['push', '-m', 'src/a.txt'] } }],
    ['a command that names its folder', { name: 'shell', input: { command: 'mkdir -p src' } }],
    ['a command for one with that name in another folder', { name: 'shell', input: { command: 'touch src/a.txt', cwd: 'other' } }],
  ])('asks before it undoes what somebody saved in a file of the run while it did something else: %s', async (_, call) => {
    store.keepFiles();
    let folder = '';
    const a = () => path.join(folder, 'src', 'a.txt');
    const { cascade, dir: at } = await start('T3', { work: (w) => {
      if (w.nth === 1) return { toolCalls: [{ id: '1', name: 'file_edit', input: { path: 'src/a.txt', old_string: 'one', new_string: 'two' } }] };
      return w.nth === 2 ? { toolCalls: [{ id: '2', ...call }] } : 'Done.';
    } }, { hold: true, config: { tools: { shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false } } });
    folder = at;
    for (const at of ['src', 'other/src']) {
      await fs.mkdir(path.join(folder, at), { recursive: true });
      await fs.writeFile(path.join(folder, at, 'a.txt'), 'one\n');
    }
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: folder });
    git('init', '-q'); git('add', '.'); git('commit', '-q', '-m', 'one');
    const tools = (cascade as unknown as { toolRegistry: { execute(name: string, ...of: unknown[]): Promise<unknown> } }).toolRegistry;
    const execute = tools.execute.bind(tools);
    tools.execute = async (name, ...of) => { const said = await execute(name, ...of); if (name === call.name) appendFileSync(a(), 'by hand\n'); return said; };
    cascade.setStore(store);
    cascade.on('run:started', (e: { taskId: string }) => changes.began('chat', e.taskId, folder));
    await cascade.run({ prompt: 'Change a.txt', approvalCallback: async () => ({ approved: true, always: true }) });
    await settle();
    const now = await fs.readFile(a(), 'utf-8');
    expect(now).toContain('by hand');
    expect((await listed()).map(([name, c]) => [name, (c as { edited?: boolean }).edited])).toEqual([['a.txt', true]]);
    expect(await changes.undo('chat')).toEqual({ restored: 0, failed: [], edited: [a()] });
    expect(await fs.readFile(a(), 'utf-8')).toBe(now);
  });

  it('leaves a file alone that has a second name, whoever asks: that one would keep what the run wrote', async () => {
    await fs.link(file('a.ts'), file('twin.ts'));
    const one = begin('t1');
    await one.edit('a.ts', 'one', 'two');
    await one.write('new.ts', 'made\n');
    await fs.link(file('new.ts'), file('copy.ts'));
    await settle();
    expect((await listed())[0]).toEqual(['a.ts', { added: 1, removed: 1, lines: '-one +two', linked: true }]);
    // What a run made can still be taken away: there was nothing of that name.
    expect(await changes.undo('chat', { force: true })).toEqual({ restored: 1, failed: [file('a.ts')], edited: [] });
    expect(await Promise.all(['a.ts', 'twin.ts', 'copy.ts'].map((name) => fs.readFile(file(name), 'utf-8')))).toEqual(['two\n', 'two\n', 'made\n']);
    // Nor when its own name is gone, or stands for another file by now: the other one still has it.
    await one.remove('a.ts');
    expect((await listed())[0]).toEqual(['a.ts', { added: 0, removed: 1, lines: '-one', gone: true, linked: true }]);
    for (const force of [false, true]) expect(await changes.undo('chat', { force })).toEqual({ restored: 0, failed: [file('a.ts')], edited: [] });
    await fs.writeFile(file('a.ts'), 'another\n');
    expect(await changes.undo('chat', { force: true })).toEqual({ restored: 0, failed: [file('a.ts')], edited: [] });
    expect(await Promise.all(['a.ts', 'twin.ts'].map((name) => fs.readFile(file(name), 'utf-8')))).toEqual(['another\n', 'two\n']);
  });

  it('can be undone again once a second name that a file was given since is gone', async () => {
    await begin('t1').edit('a.ts', 'one', 'two');
    await fs.link(file('a.ts'), file('twin.ts'));
    await settle();
    expect(await changes.undo('chat')).toEqual({ restored: 0, failed: [file('a.ts')], edited: [] });
    await fs.rm(file('twin.ts'));
    expect(await changes.undo('chat')).toEqual({ restored: 1, failed: [], edited: [] });
    expect(await fs.readFile(file('a.ts'), 'utf-8')).toBe('one\n');
  });

  it.skipIf(process.platform === 'win32')('is one change where a run comes by one file by several names, and goes back to how it was before the first', async () => {
    store.keepFiles();
    let folder = '';
    const edits = [['a.txt', 'one', 'two'], ['link.txt', 'two', 'three'], ['there/deep.txt', 'one', 'two'], ['src/deep.txt', 'two', 'three']];
    const { cascade, dir: at } = await start('T3', { work: (w) => {
      const [name, old_string, new_string] = edits[w.nth - 1] ?? [];
      if (name) return { toolCalls: [{ id: `${w.nth}`, name: 'file_edit', input: { path: name, old_string, new_string } }] };
      return w.nth === edits.length + 1 ? { toolCalls: [{ id: 'last', name: 'shell', input: { command: 'echo four >> there/deep.txt' } }] } : 'Done.';
    } }, { hold: true, config: { tools: { shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false } } });
    folder = at;
    await fs.mkdir(path.join(folder, 'src'));
    for (const name of ['a.txt', 'src/deep.txt']) await fs.writeFile(path.join(folder, name), 'one\n');
    await fs.symlink('a.txt', path.join(folder, 'link.txt'));
    await fs.symlink('src', path.join(folder, 'there'));
    cascade.setStore(store);
    cascade.on('run:started', (e: { taskId: string }) => changes.began('chat', e.taskId, folder));
    const result = await cascade.run({ prompt: 'Change them', approvalCallback: async () => ({ approved: true, always: true }) });
    changes.ended('chat', result.taskId, result);
    expect(await listed()).toEqual([['a.txt', { added: 1, removed: 1, lines: '-one +three' }], ['deep.txt', { added: 2, removed: 1, lines: '-one +three +four' }]]);
    expect(await changes.undo('chat')).toEqual({ restored: 2, failed: [], edited: [] });
    expect(await Promise.all(['link.txt', 'there/deep.txt'].map((name) => fs.readFile(path.join(folder, name), 'utf-8')))).toEqual(['one\n', 'one\n']);
    expect((await fs.lstat(path.join(folder, 'link.txt'))).isSymbolicLink()).toBe(true);
  });

  it('knows the edit of one worker that a command of another waited for', async () => {
    store.keepFiles();
    let folder = '';
    const editing = gate(), waiting = gate();
    const change = (id: string, old_string: string, new_string: string) => ({ toolCalls: [{ id, name: 'file_edit', input: { path: 'a.txt', old_string, new_string } }] });
    const calls = { one: 0, two: 0 };
    const { cascade, dir: at } = await start('T2', {
      split: () => JSON.stringify([piece('one'), piece('two')]),
      work: async (w) => {
        if (w.all.includes('Do one')) return [change('1', 'one', 'two'), change('2', 'two', 'three')][calls.one++] ?? 'draft one';
        await editing.passed;
        return calls.two++ ? 'draft two' : { toolCalls: [{ id: '3', name: 'shell', input: { command: 'echo x > other.txt' } }] };
      },
    }, { hold: true, config: { tools: { shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false } } });
    folder = at;
    await fs.writeFile(path.join(folder, 'a.txt'), 'one\n');
    const tools = (cascade as unknown as { toolRegistry: { execute(name: string, ...of: unknown[]): Promise<unknown>; getTool(name: string): FileEditTool } }).toolRegistry;
    // The second edit has its turn, and is not done before the command has come for its own.
    const tool = tools.getTool('file_edit');
    const write = tool.execute.bind(tool);
    tool.execute = async (input, options) => { if (input['new_string'] === 'three') { editing.open(); await waiting.passed; } return write(input, options); };
    const execute = tools.execute.bind(tools);
    tools.execute = (name, ...of) => { if (name === 'shell') setTimeout(waiting.open, 30); return execute(name, ...of); };
    cascade.setStore(store);
    cascade.on('run:started', (e: { taskId: string }) => changes.began('chat', e.taskId, folder));
    await cascade.run({ prompt: 'Change a.txt and make another', approvalCallback: async () => ({ approved: true, always: true }) });
    expect(await fs.readFile(path.join(folder, 'other.txt'), 'utf-8')).toMatch(/^x/);
    expect(await listed()).toEqual([['a.txt', { added: 1, removed: 1, lines: '-one +three' }]]);
    expect(await changes.undo('chat')).toEqual({ restored: 1, failed: [], edited: [] });
  });

  it('is in no doubt when the one that wrote it says so a moment after a command has asked itself', async () => {
    const one = begin('t1');
    await one.edit('a.ts', 'one', 'two');
    await fs.writeFile(file('a.ts'), 'three\n');
    const three = stateOf(await lookAt(file('a.ts')));
    store.fileUnsure('t1', file('a.ts'), null, three);
    expect(await listed()).toMatchObject([['a.ts', { edited: true, unsure: true }]]);
    store.fileLeft('t1', file('a.ts'), three);
    expect(await listed()).toEqual([['a.ts', { added: 1, removed: 1, lines: '-one +three' }]]);
    // Said of something else, it is what came of it after that, and the doubt stays.
    store.fileUnsure('t1', file('a.ts'), null, stateOf(await lookAt(file('a.ts'))));
    await one.edit('a.ts', 'three', 'four');
    expect(await listed()).toMatchObject([['a.ts', { edited: true, unsure: true }]]);
  });

  it.skipIf(process.platform === 'win32')('has what a command wrote before it was stopped', async () => {
    let folder = '';
    const { cascade, dir: at } = await start('T3', { work: (w) => (w.nth === 1 ? { toolCalls: [{ id: '1', name: 'shell', input: { command: 'echo x > made.txt; sleep 20' } }] } : 'Done.') }, { hold: true, config: { tools: { shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false } } });
    folder = at;
    cascade.setStore(store);
    const stop = new AbortController();
    let task = '';
    cascade.on('run:started', (e: { taskId: string }) => { task = e.taskId; changes.began('chat', e.taskId, folder); });
    const looking = setInterval(() => { fs.access(path.join(folder, 'made.txt')).then(() => setTimeout(() => stop.abort(), 50), () => {}); }, 20);
    try { await cascade.run({ prompt: 'Make a file', signal: stop.signal, approvalCallback: async () => ({ approved: true, always: true }) }).catch(() => {}); } finally { clearInterval(looking); }
    await settle();
    changes.ended('chat', task, cascade.filesOfRun());
    expect((await listed()).map(([name]) => name)).toEqual(['made.txt']);
  });

  it('has what a command wrote in a section that was done once more after that', async () => {
    let folder = '';
    let asked = 0;
    const { cascade, dir: at } = await start('T2', {
      split: () => JSON.stringify([piece('one')]),
      work: (w) => {
        if (w.nth === 1) return { toolCalls: [{ id: '1', name: 'shell', input: { command: 'echo x > made.txt' } }] };
        if (!asked) throw new Error('the connection broke off');
        return `draft ${w.nth}`;
      },
    }, { hold: true, config: { tools: { shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false } } });
    folder = at;
    cascade.setStore(store);
    cascade.on('escalation:decision-required', (e: { requestId: string }) => { setTimeout(() => cascade.resolveEscalation(asked++ ? 'skip' : 'retry', undefined, e.requestId), 0); });
    cascade.on('run:started', (e: { taskId: string }) => changes.began('chat', e.taskId, folder));
    const result = await cascade.run({ prompt: 'Make a file', approvalCallback: async () => ({ approved: true, always: true }) });
    // Nobody of those whose results are here wrote it.
    expect([asked, result.output, result.t2Results.flatMap((section) => section.t3Results).flatMap((w) => w.wrote ?? [])]).toEqual([1, expect.stringContaining('draft'), []]);
    changes.ended('chat', result.taskId, result);
    expect((await listed()).map(([name]) => name)).toEqual(['made.txt']);
  });

  it('takes back a folder that the run removed', async () => {
    store.keepFiles();
    let folder = '';
    const { cascade, dir: at } = await start('T3', { work: (w) => {
      if (w.nth === 1) return { toolCalls: [{ id: '1', name: 'file_edit', input: { path: 'src/a.txt', old_string: 'one', new_string: 'two' } }] };
      return w.nth === 2 ? { toolCalls: [{ id: '2', name: 'shell', input: { command: 'rm -r src' } }] } : 'Done.';
    } }, { hold: true, config: { tools: { shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false } } });
    folder = at;
    await fs.mkdir(path.join(folder, 'src'));
    await fs.writeFile(path.join(folder, 'src', 'a.txt'), 'one\n');
    cascade.setStore(store);
    cascade.on('run:started', (e: { taskId: string }) => changes.began('chat', e.taskId, folder));
    await cascade.run({ prompt: 'Remove src', approvalCallback: async () => ({ approved: true, always: true }) });
    await settle();
    expect(await changes.undo('chat')).toEqual({ restored: 1, failed: [], edited: [] });
    expect(await fs.readFile(path.join(folder, 'src', 'a.txt'), 'utf-8')).toBe('one\n');
  });

  it('has a file for changed by hand that a command of the run wrote after that, too', async () => {
    store.keepFiles();
    let folder = '';
    const { cascade, dir: at } = await start('T3', { work: (a) => {
      if (a.nth === 1) return { toolCalls: [{ id: '1', name: 'file_write', input: { path: 'made.txt', content: 'hello\n' } }] };
      if (a.nth === 2) { appendFileSync(path.join(folder, 'made.txt'), 'by hand\n'); return { toolCalls: [{ id: '2', name: 'shell', input: { command: 'echo more >> made.txt' } }] }; }
      return 'Wrote made.txt.';
    } }, { hold: true, config: { tools: { shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false } } });
    folder = at;
    cascade.setStore(store);
    cascade.on('run:started', (e: { taskId: string }) => changes.began('chat', e.taskId, folder));
    await cascade.run({ prompt: 'Write hello into made.txt', approvalCallback: async () => ({ approved: true, always: true }) });
    const made = path.join(folder, 'made.txt');
    expect((await listed()).map(([name, c]) => [name, (c as { edited?: boolean }).edited])).toEqual([['made.txt', true]]);
    expect(await changes.undo('chat')).toEqual({ restored: 0, failed: [], edited: [made] });
    expect((await fs.readFile(made, 'utf-8')).split(/\r?\n/).map((l) => l.trim())).toEqual(['hello', 'by hand', 'more', '']);
  });

  it.skipIf(process.platform === 'win32')('is not looked for behind a link by what the run does next, a command that has nothing to do with it', async () => {
    store.keepFiles();
    const elsewhere = path.join(dir, 'elsewhere');
    await fs.mkdir(elsewhere);
    await fs.writeFile(path.join(elsewhere, 'made.txt'), 'private\n');
    const real = await fs.realpath(elsewhere);
    let folder = '';
    const opened: string[] = [];
    const { cascade, dir: at } = await start('T3', { work: async (a) => {
      if (a.nth === 1) return { toolCalls: [{ id: '1', name: 'file_write', input: { path: 'src/made.txt', content: 'hello\n' } }] };
      if (a.nth === 2) {
        await fs.rename(path.join(folder, 'src'), path.join(folder, 'moved'));
        await fs.symlink(elsewhere, path.join(folder, 'src'));
        const open = fs.open;
        vi.spyOn(fs, 'open').mockImplementation(async (...of) => { opened.push(await fs.realpath(String(of[0])).catch(() => String(of[0]))); return open(...of); });
        return { toolCalls: [{ id: '2', name: 'shell', input: { command: 'touch other.txt' } }] };
      }
      return 'Wrote made.txt.';
    } }, { hold: true, config: { tools: { shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false } } });
    folder = at;
    cascade.setStore(store);
    let task = '';
    cascade.on('run:started', (e: { taskId: string }) => { task = e.taskId; changes.began('chat', e.taskId, folder); });
    await cascade.run({ prompt: 'Write hello into src/made.txt', approvalCallback: async () => ({ approved: true, always: true }) });
    expect(opened.filter((f) => f.startsWith(real))).toEqual([]);
    vi.restoreAllMocks();
    // It is not the run's alone any more, and is told of as moved.
    expect([...store.filesLeft(task).values()]).toEqual([{}]);
    expect((await listed()).map(([name, c]) => [name, (c as { moved?: boolean }).moved])).toEqual([['made.txt', true]]);
    expect(await changes.undo('chat', { force: true })).toMatchObject({ restored: 0, failed: [path.join(folder, 'src/made.txt')] });
    expect(await fs.readFile(path.join(elsewhere, 'made.txt'), 'utf-8')).toBe('private\n');
  });
});
