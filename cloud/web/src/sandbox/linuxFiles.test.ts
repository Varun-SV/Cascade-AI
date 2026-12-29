// @vitest-environment node
// The script that runs in the VM, with the VM's own agent (vm/agent.py) as a process here.
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { filesInVm, writeInPieces, type AskAgent } from './linuxFiles';

const agent = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../vm');
const canRun = (() => { try { execFileSync('python3', ['--version']); return process.platform === 'linux'; } catch { return false; } })();

describe.skipIf(!canRun)('the files in the Linux VM', () => {
  let home = '';
  let vm: ChildProcess;
  let asked: string[] = [];
  let files: ReturnType<typeof filesInVm>;
  let ask: AskAgent;
  const write = (name: string, data: string | Buffer) => { fs.mkdirSync(path.dirname(path.join(home, name)), { recursive: true }); fs.writeFileSync(path.join(home, name), data); };

  beforeEach(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-files-'));
    vm = spawn('python3', ['-c', `import sys; sys.path.insert(0, ${JSON.stringify(agent)}); sys.dont_write_bytecode = True; import agent; agent.HOME = agent.ENV["HOME"] = ${JSON.stringify(home)}; agent.main()`], { stdio: ['pipe', 'pipe', 'inherit'] });
    const waiting = new Map<string, (r: Awaited<ReturnType<AskAgent>>) => void>();
    const up = new Promise<void>((ready) => {
      readline.createInterface({ input: vm.stdout! }).on('line', (line) => {
        const r = JSON.parse(Buffer.from(line.slice(1), 'base64').toString('utf8')) as Awaited<ReturnType<AskAgent>> & { id?: string; ready?: boolean };
        if (r.ready) ready(); else waiting.get(r.id!)?.(r);
      });
    });
    asked = [];
    ask = (tool, input) => new Promise((resolve) => {
      asked.push(tool);
      const id = `t${asked.length}`;
      waiting.set(id, resolve);
      vm.stdin!.write(`${Buffer.from(JSON.stringify({ id, tool, input })).toString('base64')}\n`);
    });
    files = filesInVm(ask);
    await up;
  });
  afterEach(() => { vm.kill(); fs.rmSync(home, { recursive: true, force: true }); });

  it('are the ordinary ones: a pipe nobody writes to is not among them, and is not waited for', async () => {
    write('out/sum.csv', 'total\n1234\n');
    // A module of the run's with the name of one of Python's own.
    write('json.py', 'raise SystemExit("not this one")');
    execFileSync('mkfifo', [path.join(home, 'pipe')]);
    fs.symlinkSync('/nowhere', path.join(home, 'broken'));
    expect(JSON.parse(await files.list())).toEqual([{ path: 'json.py', size: 32 }, { path: 'out/sum.csv', size: 11 }]);
    await expect(files.read('pipe')).rejects.toThrow('not an ordinary file');
    await expect(files.read('gone.txt')).rejects.toThrow('No such file');
    await expect(files.read('out')).rejects.toThrow(/directory/);
    // The others are still to be had.
    expect(new TextDecoder().decode(await files.read('out/sum.csv'))).toBe('total\n1234\n');
    // What the script left for its answers is gone: two went over.
    expect([asked.filter((t) => t === '_read').length, asked.filter((t) => t === 'file_delete').length]).toEqual([2, 2]);
  });

  it('come over in pieces where they are large, and together where they are small', async () => {
    const large = Buffer.alloc(9 * 1024 * 1024, 'abcdefg');
    write('large.bin', large);
    write('empty', '');
    for (let i = 0; i < 50; i++) write(`many/${i}.txt`, `file ${i}`);
    expect(Buffer.from(await files.read('large.bin')).equals(large)).toBe(true);
    expect(asked.filter((t) => t === 'run_code')).toHaveLength(3);
    asked = [];
    for (let i = 0; i < 50; i++) expect(new TextDecoder().decode(await files.read(`many/${i}.txt`))).toBe(`file ${i}`);
    expect((await files.read('empty')).length).toBe(0);
    expect(asked.filter((t) => t === 'run_code')).toHaveLength(1);
    // Not what they were before something ran.
    await files.read('many/7.txt');
    write('many/8.txt', 'changed');
    files.forget();
    expect(new TextDecoder().decode(await files.read('many/8.txt'))).toBe('changed');
  }, 20_000);

  it('are not taken where one is larger than can be saved', async () => {
    write('huge.bin', '');
    fs.truncateSync(path.join(home, 'huge.bin'), 65 * 1024 * 1024);
    await expect(files.read('huge.bin')).rejects.toThrow('huge.bin is 65 MB, more than the 64 MB');
  });

  it('are written whole or not at all', async () => {
    const text = 'é'.repeat(150_000);
    write('real/report.txt', 'before');
    fs.chmodSync(path.join(home, 'real/report.txt'), 0o640);
    // One of the run's own, whose name looks like a part of the other. It is nobody else's to use.
    write('real/report.txt.cascade-part', 'mine');
    fs.symlinkSync('real/report.txt', path.join(home, 'link.txt'));
    let pieces = 0;
    // The third piece does not arrive.
    const breaks: AskAgent = (tool, input) => (tool === '_write_chunk' && ++pieces === 3 ? Promise.resolve({ ok: false, error: 'No space left on device' }) : ask(tool, input));
    expect(await writeInPieces(breaks, { path: 'real/report.txt', content: text })).toEqual({ ok: false, error: 'No space left on device' });
    expect([fs.readFileSync(path.join(home, 'real/report.txt'), 'utf8'), fs.readdirSync(path.join(home, 'real'))]).toEqual(['before', ['report.txt', 'report.txt.cascade-part']]);
    // One that arrives goes where the name leads, as in one write, and into folders that are not there yet.
    expect(await writeInPieces(ask, { path: 'link.txt', content: text })).toEqual({ ok: true, output: 'Wrote 150000 characters to link.txt' });
    expect([fs.readFileSync(path.join(home, 'real/report.txt'), 'utf8') === text, fs.statSync(path.join(home, 'real/report.txt')).mode & 0o777, fs.lstatSync(path.join(home, 'link.txt')).isSymbolicLink()]).toEqual([true, 0o640, true]);
    expect((await writeInPieces(ask, { path: 'new/deep/a b.txt', content: text }))?.ok).toBe(true);
    // A folder is there already: said, and nothing left beside it.
    fs.mkdirSync(path.join(home, 'folder'));
    expect((await writeInPieces(ask, { path: 'folder', content: text }))?.ok).toBe(false);
    expect(fs.readdirSync(home).sort()).toEqual(['folder', 'link.txt', 'new', 'real']);
    expect([fs.readdirSync(path.join(home, 'real')).length, fs.readFileSync(path.join(home, 'real/report.txt.cascade-part'), 'utf8')]).toEqual([2, 'mine']);
    expect(await writeInPieces(ask, { path: 'small.txt', content: 'x' })).toBeNull();
  }, 20_000);
});
