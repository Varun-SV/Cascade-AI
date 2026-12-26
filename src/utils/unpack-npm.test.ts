import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { unpackNpm } from './unpack-npm.js';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unpack-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

function entry(name: string, body: string | Buffer = '', { kind = '0', mode = '644', prefix = '' } = {}): Buffer {
  const content = Buffer.from(body);
  const head = Buffer.alloc(512);
  head.write(name, 0); head.write(mode.padStart(7, '0'), 100); head.write(content.length.toString(8).padStart(11, '0'), 124);
  head.fill(' ', 148, 156); head.write(kind, 156); head.write('ustar\0' + '00', 257); head.write(prefix, 345);
  head.write(`${head.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, '0')}\0 `, 148);
  return Buffer.concat([head, content, Buffer.alloc((512 - (content.length % 512)) % 512)]);
}
const pax = (name: string): Buffer => { const line = (n: number): string => `${n} path=${name}\n`; let n = line(0).length; while (Buffer.byteLength(line(n)) !== n) n = Buffer.byteLength(line(n)); return entry('PaxHeader', line(n), { kind: 'x' }); };
async function unpack(...entries: Buffer[]): Promise<string> {
  const file = path.join(dir, 'a.tgz');
  fs.writeFileSync(file, gzipSync(Buffer.concat([...entries, Buffer.alloc(1024)])));
  await unpackNpm(file, path.join(dir, 'out'));
  return path.join(dir, 'out');
}

describe('unpackNpm', () => {
  it('puts the files where they belong, long names and big files too, and keeps what can be run', async () => {
    const long = `package/${'deep/'.repeat(30)}ä.txt`;
    const big = Buffer.alloc(300_000, 'x');
    const out = await unpack(entry('package/', '', { kind: '5' }), entry('package/index.js', 'one'), entry('package/bin/run', '#!', { mode: '755' }), pax(long), entry('short', 'long'), entry('c.txt', 'by prefix', { prefix: 'package/a/b' }), entry('package/big', big), entry('package/empty'));
    expect(fs.readFileSync(path.join(out, 'index.js'), 'utf8')).toBe('one');
    expect(fs.readFileSync(path.join(out, 'deep/'.repeat(30), 'ä.txt'), 'utf8')).toBe('long');
    expect(fs.readFileSync(path.join(out, 'a/b/c.txt'), 'utf8')).toBe('by prefix');
    expect(fs.readFileSync(path.join(out, 'big')).equals(big)).toBe(true);
    expect(fs.statSync(path.join(out, 'empty')).size).toBe(0);
    if (process.platform !== 'win32') expect([fs.statSync(path.join(out, 'bin/run')).mode & 0o111, fs.statSync(path.join(out, 'index.js')).mode & 0o111]).toEqual([0o111, 0]);
  });

  it.each([
    ['a way out', [entry('package/../../evil', 'x')]], ['a way out in a long name', [pax('package/a/../../../evil'), entry('x', 'x')]], ['a Windows path', [entry('package/C:/evil', 'x')]], ['a backslash', [entry('package/..\\evil', 'x')]],
    ['a link', [entry('package/link', '', { kind: '2' })]], ['a hard link', [entry('package/link', '', { kind: '1' })]], ['the same file twice', [entry('package/a', '1'), entry('package/a', '2')]],
  ])('refuses %s', async (_, entries) => {
    await expect(unpack(...entries)).rejects.toThrow();
    expect(fs.readdirSync(path.dirname(dir)).includes('evil')).toBe(false);
  });

  it('refuses one that is damaged or ends too early', async () => {
    const odd = entry('package/a', 'x'); odd[0] = 0x71;
    await expect(unpack(odd)).rejects.toThrow(/damaged/);
    const file = path.join(dir, 'b.tgz');
    fs.writeFileSync(file, gzipSync(entry('package/a', Buffer.alloc(5000)).subarray(0, 2000)));
    await expect(unpackNpm(file, path.join(dir, 'b'))).rejects.toThrow(/too early/);
  });
});
