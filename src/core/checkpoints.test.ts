import { describe, it, expect, beforeEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Checkpoints } from './checkpoints.js';
import { noteRunStarted } from './checkpoints-authorship.js';
import { RunMemory } from './knowledge/run-memory.js';

let root: string;
let state: string;
const write = (p: string, s: string) => { fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true }); fs.writeFileSync(path.join(root, p), s); };
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8');
const exists = (p: string) => fs.existsSync(path.join(root, p));

beforeEach(() => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-'));
  root = path.join(base, 'project');
  state = path.join(base, 'state');
  fs.mkdirSync(root);
  write('a.txt', 'one');
  write('src/b.ts', 'two');
  write('.gitignore', 'out/\n');
  write('out/build.js', 'built');
});

describe('Checkpoints', () => {
  it('undoes a run: changed files back, made ones gone, deleted ones back, ignored ones untouched', async () => {
    const cp = new Checkpoints(root, state);
    const run = await cp.begin('Refactor the thing');
    expect(run?.n).toBe(1);
    write('a.txt', 'changed');
    write('src/new/c.ts', 'made');
    fs.rmSync(path.join(root, 'src/b.ts'));
    write('out/build.js', 'rebuilt');
    const done = await cp.end(run!);
    expect(done.changed).toBe(3);

    const r = await cp.undo();
    expect(r.runs.map((x) => x.n)).toEqual([1]);
    expect(read('a.txt')).toBe('one');
    expect(read('src/b.ts')).toBe('two');
    expect(exists('src/new/c.ts')).toBe(false);
    expect(exists('src/new')).toBe(false);
    expect(read('out/build.js')).toBe('rebuilt');
    expect(cp.list()[0]!.undone).toBe(true);
    expect((await cp.undo()).runs).toEqual([]);
  });

  it('records the project though something in it can\'t be read, and never touches that itself', async () => {
    // A repository somebody has just begun, without a commit: git can't take it in.
    fs.mkdirSync(path.join(root, 'begun'));
    execFileSync('git', ['init', '--quiet'], { cwd: path.join(root, 'begun') });
    write('begun/draft.txt', 'mine');
    const cp = new Checkpoints(root, state);
    const run = (await cp.begin('x'))!;
    expect(run).not.toBeNull();
    expect(cp.problem).toBeUndefined();
    expect([await cp.covers([path.join(root, 'a.txt')]), await cp.covers([path.join(root, 'begun/draft.txt')])]).toEqual([true, false]);
    write('a.txt', 'changed');
    write('begun/draft.txt', 'changed');
    execFileSync('git', ['-c', 'user.name=x', '-c', 'user.email=x@x', 'commit', '--quiet', '--allow-empty', '-m', 'first'], { cwd: path.join(root, 'begun') });
    await cp.end(run);
    await cp.undo();
    // It was there before the run, so it is not taken away as something the run made.
    expect([read('a.txt'), read('begun/draft.txt')]).toEqual(['one', 'changed']);
  });

  // Root reads everything; Windows says no in other ways.
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('does not take what a locked file held the last time for what is in it now', async () => {
    write('in-use.db', 'old');
    const cp = new Checkpoints(root, state);
    await cp.end((await cp.begin('first'))!);
    write('in-use.db', 'newer');
    fs.chmodSync(path.join(root, 'in-use.db'), 0o000);
    const run = (await cp.begin('second'))!;
    expect(run).not.toBeNull();
    expect(await cp.covers([path.join(root, 'in-use.db')])).toBe(false);
    fs.chmodSync(path.join(root, 'in-use.db'), 0o600);
    write('a.txt', 'changed');
    await cp.end(run);
    await cp.undo(1, true);
    expect([read('a.txt'), read('in-use.db')]).toEqual(['one', 'newer']);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('never puts a file back over a change nobody can see, because the file can\'t be read just now', async () => {
    const lock = (p: string, mode: number) => fs.chmodSync(path.join(root, p), mode);
    const cp = new Checkpoints(root, state);
    const run = (await cp.begin('x'))!;
    write('a.txt', 'by the run');
    write('src/b.ts', 'by the run');
    await cp.end(run);
    write('a.txt', 'by hand');
    lock('a.txt', 0o000);
    const first = await cp.undo();
    lock('a.txt', 0o600);
    expect([first.skipped, read('a.txt'), read('src/b.ts')]).toEqual([['a.txt'], 'by hand', 'two']);
    // It can be read again, and was changed by hand: still left, until that is wanted.
    expect((await cp.undo()).skipped).toContain('a.txt');
    expect(read('a.txt')).toBe('by hand');
    await cp.undo(1, true);
    expect(read('a.txt')).toBe('one');
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('says of a file it wrote that it can\'t put it back, where that could not be read at the end', async () => {
    const cp = new Checkpoints(root, state);
    const run = (await cp.begin('x'))!;
    write('a.txt', 'by the run');
    write('src/b.ts', 'by the run');
    fs.chmodSync(path.join(root, 'a.txt'), 0o000);
    await cp.end(run);
    fs.chmodSync(path.join(root, 'a.txt'), 0o600);
    const undone = await cp.undo();
    expect([undone.skipped, undone.restored, read('a.txt')]).toEqual([['a.txt'], ['src/b.ts'], 'by the run']);
    // Forced, it is put back, and that run is done with.
    expect((await cp.undo(1, true)).restored).toContain('a.txt');
    expect([read('a.txt'), cp.list().at(-1)!.undone]).toEqual(['one', true]);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('knows a folder it could not open, and never takes what is in it for made by the run', async () => {
    write('closed/valuable.txt', 'mine');
    const lock = (mode: number) => fs.chmodSync(path.join(root, 'closed'), mode);
    const cp = new Checkpoints(root, state);
    lock(0o000);
    const run = (await cp.begin('x'))!;
    lock(0o700);
    expect(await cp.covers([path.join(root, 'closed/valuable.txt')])).toBe(false);
    write('closed/valuable.txt', 'by the run');
    write('a.txt', 'by the run');
    await cp.end(run);
    const undone = await cp.undo();
    expect([undone.removed, read('closed/valuable.txt'), read('a.txt')]).toEqual([[], 'by the run', 'one']);
    expect(undone.unrecorded).toEqual(['closed/valuable.txt']);
  });

  it('says why a folder can\'t be recorded', async () => {
    const at = async (folder: string) => { const cp = new Checkpoints(folder, state); expect(await cp.begin('x')).toBeNull(); return cp.problem; };
    expect(await at(os.homedir())).toMatch(/^it is your home folder/);
    expect(await at(path.parse(root).root)).toMatch(/^it is a whole drive/);
    const before = process.env['PATH'];
    process.env['PATH'] = '';
    try { expect(await at(root)).toMatch(/^Git was not found/); } finally { process.env['PATH'] = before; }
  });

  it('leaves a file the person changed after the run alone, unless forced', async () => {
    const cp = new Checkpoints(root, state);
    const run = (await cp.begin('x'))!;
    write('a.txt', 'by the run');
    write('src/b.ts', 'by the run');
    await cp.end(run);
    write('a.txt', 'by hand');
    const r = await cp.undo();
    expect(r.skipped).toEqual(['a.txt']);
    expect(read('a.txt')).toBe('by hand');
    expect(read('src/b.ts')).toBe('two');
  });

  it('a forced retry finishes a run whose files were left alone (Codex on 53bc237)', async () => {
    const cp = new Checkpoints(root, state);
    const run = (await cp.begin('x'))!;
    write('a.txt', 'by the run');
    await cp.end(run);
    write('a.txt', 'by hand');
    expect((await cp.undo()).skipped).toEqual(['a.txt']);
    expect(cp.list()[0]).toMatchObject({ partial: true });
    expect(cp.list()[0]!.undone).toBeFalsy();
    const forced = await cp.undo(1, true);
    expect(forced.runs.map((r) => r.n)).toEqual([1]);
    expect(read('a.txt')).toBe('one');
    expect(cp.list()[0]).toMatchObject({ undone: true });
  });

  it('several runs: each file goes back to before the first run that changed it, keeping work done between them (Codex on 53bc237)', async () => {
    const cp = new Checkpoints(root, state);
    const one = (await cp.begin('one'))!;
    write('a.txt', 'run one');
    await cp.end(one);
    write('b.txt', 'made by hand between runs');
    const two = (await cp.begin('two'))!;
    write('b.txt', 'run two');
    await cp.end(two);
    const r = await cp.undo(2);
    expect(read('a.txt')).toBe('one');
    expect(read('b.txt')).toBe('made by hand between runs');
    expect(r.removed).toEqual([]);
  });

  it('undoes the last n runs together, and leaves the project\'s own git alone', async () => {
    execFileSync('git', ['init', '-q'], { cwd: root });
    const head = () => { try { return execFileSync('git', ['status', '--porcelain'], { cwd: root }).toString(); } catch { return 'err'; } };
    const statusBefore = head();
    const cp = new Checkpoints(root, state);
    const one = (await cp.begin('one'))!;
    write('a.txt', 'run one');
    await cp.end(one);
    const two = (await cp.begin('two'))!;
    write('a.txt', 'run two');
    write('d.txt', 'run two made');
    await cp.end(two);
    const r = await cp.undo(2);
    expect(r.runs.map((x) => x.n)).toEqual([2, 1]);
    expect(read('a.txt')).toBe('one');
    expect(exists('d.txt')).toBe(false);
    expect(head()).toBe(statusBefore);
    expect(fs.existsSync(path.join(root, '.git', 'refs', 'cascade'))).toBe(false);
  });

  it('a run that never ended is undone only when forced, against the files as they are now (Codex on c194786)', async () => {
    const cp = new Checkpoints(root, state);
    await cp.begin('crashed');
    write('a.txt', 'half done');
    write('later.txt', 'made by hand after Cascade stopped');
    const r = await cp.undo();
    expect(r.runs).toEqual([]);
    expect(r.incomplete?.map((c) => c.n)).toEqual([1]);
    expect(read('a.txt')).toBe('half done');
    expect(read('later.txt')).toBe('made by hand after Cascade stopped');
    expect(cp.list()[0]!.undone).toBeFalsy();
    await cp.undo(1, true);
    expect(read('a.txt')).toBe('one');
    expect(exists('later.txt')).toBe(false);
  });

  it('a file left out when the run began stays uncovered, and kept, whatever the run does to .gitignore (Codex on c194786)', async () => {
    write('.gitignore', 'out/\nlocal.txt\n');
    write('local.txt', 'mine, never recorded');
    const cp = new Checkpoints(root, state);
    const run = (await cp.begin('x'))!;
    write('.gitignore', 'out/\n');
    expect(await cp.covers([path.join(root, 'local.txt')])).toBe(false);
    expect(await cp.covers([path.join(root, 'out', 'build.js')])).toBe(false);
    expect(await cp.covers([path.join(root, 'a.txt')])).toBe(true);
    write('local.txt', 'overwritten by the run');
    await cp.end(run);
    const r = await cp.undo();
    expect(exists('local.txt')).toBe(true);
    expect(r.unrecorded).toEqual(['local.txt']);
    expect(r.removed).not.toContain('local.txt');
    expect(read('.gitignore')).toBe('out/\nlocal.txt\n');
  });

  it('says whether it records a file: not one the .gitignore leaves out, nor one outside (Codex on f8f4a10)', async () => {
    const cp = new Checkpoints(root, state);
    write('.gitignore', 'out/\nlocal-data/\n');
    expect(await cp.covers([path.join(root, 'src/b.ts'), path.join(root, 'new-file.txt')])).toBe(true);
    expect(await cp.covers([path.join(root, 'local-data/notes.txt')])).toBe(false);
    expect(await cp.covers([path.join(root, 'src/b.ts'), path.join(root, 'out/build.js')])).toBe(false);
    expect(await cp.covers([path.join(root, 'node_modules/x/index.js')])).toBe(false);
    expect(await cp.covers([path.join(path.dirname(root), 'elsewhere.txt')])).toBe(false);
  });

  it('a symlink is judged by where it points: not covered when that is outside (Codex on 806c9af)', async () => {
    const cp = new Checkpoints(root, state);
    const outsideFile = path.join(path.dirname(root), 'outside.txt');
    fs.writeFileSync(outsideFile, 'theirs');
    fs.symlinkSync(outsideFile, path.join(root, 'linked.txt'));
    fs.symlinkSync(path.join(root, 'a.txt'), path.join(root, 'inside-link.txt'));
    fs.symlinkSync(path.dirname(root), path.join(root, 'up'));
    expect(await cp.covers([path.join(root, 'linked.txt')])).toBe(false);
    expect(await cp.covers([path.join(root, 'up', 'new.txt')])).toBe(false);
    expect(await cp.covers([path.join(root, 'inside-link.txt')])).toBe(true);
  });

  it('leaves alone what is inside or around a file left alone (Codex on 4daf87b)', async () => {
    write('a/original.txt', 'first');
    const cp = new Checkpoints(root, state);
    const run = (await cp.begin('x'))!;
    fs.rmSync(path.join(root, 'a'), { recursive: true });
    write('a', 'a file now');
    await cp.end(run);
    write('a', 'edited by hand');
    const r = await cp.undo();
    expect(read('a')).toBe('edited by hand');
    expect(r.skipped).toEqual(expect.arrayContaining(['a', 'a/original.txt']));
    expect(r.restored).toEqual([]);
  });

  it("a repository nested in the project: not covered, and /undo doesn't empty it (Codex on 680b34e)", async () => {
    const nestedDir = path.join(root, 'vendor', 'lib');
    fs.mkdirSync(nestedDir, { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd: nestedDir });
    fs.writeFileSync(path.join(nestedDir, 'base.txt'), 'committed');
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '.'], { cwd: nestedDir });
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'base'], { cwd: nestedDir });
    fs.writeFileSync(path.join(nestedDir, 'work.txt'), 'uncommitted');
    const cp = new Checkpoints(root, state);
    expect(await cp.covers([path.join(nestedDir, 'work.txt')])).toBe(false);
    expect(await cp.covers([path.join(root, 'vendor')])).toBe(false);
    expect(await cp.covers([path.join(root, 'a.txt')])).toBe(true);
    const run = (await cp.begin('x'))!;
    fs.rmSync(nestedDir, { recursive: true });
    await cp.end(run);
    const r = await cp.undo();
    expect(r.nested).toEqual(['vendor/lib']);
    expect(r.restored).not.toContain('vendor/lib');
  });

  it('does not replace a folder holding files it never recorded (Codex on f470f73)', async () => {
    write('.gitignore', 'a/private\n');
    write('a', 'a file');
    const cp = new Checkpoints(root, state);
    const run = (await cp.begin('x'))!;
    fs.rmSync(path.join(root, 'a'));
    write('a/b', 'made by the run');
    await cp.end(run);
    write('a/private', 'made by hand, ignored');
    const r = await cp.undo();
    expect(read('a/private')).toBe('made by hand, ignored');
    expect(r.skipped).toEqual(expect.arrayContaining(['a']));
    expect(r.restored).not.toContain('a');
  });

  it("the project's own .git is never covered (Codex on f470f73)", async () => {
    execFileSync('git', ['init', '-q'], { cwd: root });
    const cp = new Checkpoints(root, state);
    expect(await cp.covers([path.join(root, '.git', 'config')])).toBe(false);
    expect(await cp.covers([path.join(root, 'src', 'b.ts')])).toBe(true);
  });

  it('a folder is covered only if nothing inside it is left out (Codex on 8c4090e)', async () => {
    const cp = new Checkpoints(root, state);
    write('.gitignore', 'dest/a.txt\n');
    write('dest/a.txt', 'kept by hand');
    write('dest/b.txt', 'tracked');
    write('clean/c.txt', 'tracked');
    expect(await cp.covers([path.join(root, 'dest')])).toBe(false);
    expect(await cp.covers([path.join(root, 'clean')])).toBe(true);
  });

  it('gives back a CRLF file byte for byte, whatever the .gitattributes says (Codex on 8c4090e)', async () => {
    write('.gitattributes', '* text=auto\n');
    fs.writeFileSync(path.join(root, 'win.txt'), 'one\r\ntwo\r\n');
    const cp = new Checkpoints(root, state);
    const run = (await cp.begin('x'))!;
    fs.writeFileSync(path.join(root, 'win.txt'), 'changed\r\n');
    await cp.end(run);
    await cp.undo();
    expect(fs.readFileSync(path.join(root, 'win.txt'), 'utf8')).toBe('one\r\ntwo\r\n');
  });

  it('reclaims the space of expired checkpoints (Codex on 16905ac)', async () => {
    const cp = new Checkpoints(root, state, 60_000, { keep: 2, reclaimEvery: 1, pruneOlderThan: 'now' });
    const objects = (): string[] => execFileSync('git', ['cat-file', '--batch-all-objects', '--batch-check=%(objectname)'], {
      env: { ...process.env, GIT_DIR: path.join(state, 'repo.git') },
    }).toString().split('\n').filter(Boolean);
    const blobOf = (s: string) => execFileSync('git', ['hash-object', '--stdin'], { input: s }).toString().trim();
    for (let i = 1; i <= 5; i++) {
      const run = (await cp.begin(`run ${i}`))!;
      write('big.bin', `version ${i}`);
      await cp.end(run);
    }
    await cp.idle();
    expect(cp.list().map((c) => c.n)).toEqual([4, 5]);
    const left = objects();
    // What only the expired runs held is gone; what the kept ones need is there.
    expect(left).not.toContain(blobOf('version 1'));
    expect(left).not.toContain(blobOf('version 2'));
    expect(left).toContain(blobOf('version 3'));
    expect(left).toContain(blobOf('version 5'));
    await cp.undo(2);
    expect(read('big.bin')).toBe('version 3');
  });

  it('takes no checkpoint of the home folder', async () => {
    expect(await new Checkpoints(os.homedir(), state).begin('x')).toBeNull();
  });
});

// Checkpoints diff the whole folder, so anything another program wrote there
// during the run was credited to it: an interactive run made c.txt while a
// separate `cascade run` made d.txt, and /undo removed both. The run board
// records which files THIS run wrote (noteAuthor / noteRemoved), and /undo now
// takes back only those.
describe('Checkpoints — only what this run wrote', () => {
  const board = () => new RunMemory(root, undefined, () => false, () => undefined, {
    current: () => '', bump: () => undefined, enter: () => () => undefined, busy: () => false,
  });

  it('a file another program made during the run survives /undo; the run’s own file is removed', async () => {
    const cp = new Checkpoints(root, state);
    const run = (await cp.begin('Create c.txt'))!;
    noteRunStarted(); // the router's beginRun
    const memory = board();
    write('c.txt', 'ours');
    memory.noteAuthor('t3-1', path.join(root, 'c.txt'), true);
    write('d.txt', 'another cascade process'); // never noted: not this run's
    const done = await cp.end(run);
    expect(done.wrote).toEqual(['c.txt']);
    expect(done.changed).toBe(1);

    const r = await cp.undo();
    expect(r.removed).toEqual(['c.txt']);
    expect(exists('c.txt')).toBe(false);
    expect(read('d.txt')).toBe('another cascade process');
    expect(r.foreign).toEqual(['d.txt']);
    expect(r.skipped).toEqual([]);
    expect(cp.list()[0]!.undone).toBe(true);
  });

  it('still puts a file this run modified back to its pre-run content, and leaves one another program modified', async () => {
    const cp = new Checkpoints(root, state);
    const run = (await cp.begin('Edit a.txt'))!;
    noteRunStarted();
    const memory = board();
    write('a.txt', 'edited by the run');
    memory.noteAuthor('t3-1', path.join(root, 'a.txt'), false);
    write('src/b.ts', 'edited by someone else');
    await cp.end(run);

    const r = await cp.undo(1, true); // not even --force touches another program's file
    expect(r.restored).toEqual(['a.txt']);
    expect(read('a.txt')).toBe('one');
    expect(read('src/b.ts')).toBe('edited by someone else');
    expect(r.foreign).toEqual(['src/b.ts']);
  });

  it('puts back a file the run removed', async () => {
    const cp = new Checkpoints(root, state);
    const run = (await cp.begin('Remove b'))!;
    noteRunStarted();
    const memory = board();
    fs.rmSync(path.join(root, 'src/b.ts'));
    memory.noteRemoved(path.join(root, 'src/b.ts'));
    await cp.end(run);
    const r = await cp.undo();
    expect(r.restored).toEqual(['src/b.ts']);
    expect(read('src/b.ts')).toBe('two');
  });

  it('with no Cascade run seen in this process, keeps the whole-folder behaviour', async () => {
    // A checkpoint around writes the board never sees (a run served to
    // Cascade Cloud): its own writes can't be told apart, so all are its.
    const cp = new Checkpoints(root, state);
    const run = (await cp.begin('served run'))!;
    write('e.txt', 'served write');
    const done = await cp.end(run);
    expect(done.wrote).toBeUndefined();
    const r = await cp.undo();
    expect(r.removed).toEqual(['e.txt']);
    expect(r.foreign).toBeUndefined();
  });

  it('a file only a command window can account for is ambiguous: kept out of a plain /undo, taken back with --force', async () => {
    const { noteRunCommand } = await import('./checkpoints-authorship.js');
    const cp = new Checkpoints(root, state);
    const run = (await cp.begin('Run a script'))!;
    noteRunStarted();
    board();
    const ended = noteRunCommand();
    write('data/report.csv', 'made by the script'); // a script's output: no tool named it
    ended();
    await new Promise((r) => setTimeout(r, 2_100)); // past the mtime slack
    write('later.txt', 'another program, after the command');
    const done = await cp.end(run);
    expect(done.wrote).toEqual([]);
    expect(done.ambiguous).toEqual(['data/report.csv']);
    const r = await cp.undo();
    expect(read('data/report.csv')).toBe('made by the script');
    expect(r.ambiguous).toEqual(['data/report.csv']);
    expect(r.foreign).toEqual(['later.txt']);
    const forced = await cp.undo(1, true);
    expect(forced.removed).toEqual(['data/report.csv']);
    expect(read('later.txt')).toBe('another program, after the command');
  }, 10_000);

  it('an editor save to an unrelated file during a write-capable command is not taken back', async () => {
    const { noteRunCommand } = await import('./checkpoints-authorship.js');
    const cp = new Checkpoints(root, state);
    const run = (await cp.begin('Build'))!;
    noteRunStarted();
    board();
    const ended = noteRunCommand(); // the run's build, still going
    write('notes.md', 'saved in the editor during the build');
    ended();
    await cp.end(run);
    const r = await cp.undo();
    expect(read('notes.md')).toBe('saved in the editor during the build');
    expect(r.restored).toEqual([]);
    expect(r.removed).toEqual([]);
    expect(r.ambiguous).toEqual(['notes.md']);
  });

  it('a file the run wrote and an editor then changed is left as the editor saved it', async () => {
    const cp = new Checkpoints(root, state);
    const run = (await cp.begin('Edit a.txt'))!;
    noteRunStarted();
    const memory = board();
    write('a.txt', 'edited by the run');
    memory.noteAuthor('t3-1', path.join(root, 'a.txt'), false);
    write('a.txt', 'then saved by the editor'); // before the run ended
    const done = await cp.end(run);
    expect(done.wrote).toEqual([]);
    const r = await cp.undo();
    expect(read('a.txt')).toBe('then saved by the editor');
    expect(r.foreign).toEqual(['a.txt']);
    expect(r.restored).toEqual([]);
  });

  it('an editor save to a file the run wrote stays the editor\'s even while one of the run\'s commands is running', async () => {
    const { noteRunCommand } = await import('./checkpoints-authorship.js');
    const cp = new Checkpoints(root, state);
    const run = (await cp.begin('Edit a.txt, then check'))!;
    noteRunStarted();
    const memory = board();
    write('a.txt', 'edited by the run');
    memory.noteAuthor('t3-1', path.join(root, 'a.txt'), false);
    const ended = noteRunCommand(); // e.g. the run's `npm test`, still going
    write('a.txt', 'saved by the editor meanwhile');
    ended();
    const done = await cp.end(run);
    expect(done.wrote).toEqual([]);
    const r = await cp.undo();
    expect(read('a.txt')).toBe('saved by the editor meanwhile');
    expect(r.foreign).toEqual(['a.txt']);
  });
});
