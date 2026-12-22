import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fromPcm16, recordMicrophone, recorders, wavData, type Recorder } from './record.js';

const events = () => ({ onLevel: vi.fn(), onLost: vi.fn() });
/** A program standing in for the recorder. */
const program = (code: string, more: Partial<Recorder> = {}): Recorder => ({ cmd: process.execPath, args: ['-e', code], ...more });
const missing: Recorder = { cmd: 'cascade-no-such-recorder', args: [] };
/** Two samples, half and minus half of full scale, again and again. */
const TALKING = 'setInterval(() => process.stdout.write(Buffer.from([0, 64, 0, 192])), 20)';

describe('recordMicrophone', () => {
  it('takes the first program that is installed and works, and gives what it hears while it runs', async () => {
    const e = events();
    const recording = await recordMicrophone(e, () => [missing, program('console.error("no such device"); process.exit(1)'), program(TALKING)]);
    await vi.waitFor(() => expect(e.onLevel).toHaveBeenCalled());
    const heard = await recording.read(0);
    expect(Array.from(heard.slice(0, 2))).toEqual([0.5, -0.5]);
    expect((await recording.read(1))[0]).toBe(-0.5);
    await recording.stop();
    expect((await recording.read(0)).length).toBeGreaterThanOrEqual(heard.length);
    expect(e.onLost).not.toHaveBeenCalled();
  });

  it('says why when none works, and what to install when there is none', async () => {
    await expect(recordMicrophone(events(), () => [missing, program('console.error("no such device"); process.exit(1)')])).rejects.toThrow('no such device');
    await expect(recordMicrophone(events(), () => [missing])).rejects.toThrow('No program that can record');
  });

  it('would be stopped with Cascade from the moment it is started, and only while it runs', async () => {
    const before = process.listeners('exit');
    const pid = path.join(os.tmpdir(), `cascade-rec-${process.pid}.pid`);
    const starting = recordMicrophone(events(), () => [program('process.exit(1)'), program('', { args: ['-e', `require('fs').writeFileSync(process.argv[1], String(process.pid)); ${TALKING}`, pid] })]);
    const refused = expect(starting).rejects.toThrow('stopped at once'); // awaited below; it may come sooner
    try {
      const started = await vi.waitFor(async () => Number(await readFile(pid, 'utf8')) || Promise.reject(new Error('not yet')), { timeout: 3000 });
      const added = process.listeners('exit').filter((l) => !before.includes(l));
      expect(added).toHaveLength(1); // still in its startup check, and the one before it is let go
      added[0]!.call(process, 0);
      await vi.waitFor(() => expect(() => process.kill(started, 0)).toThrow(), { timeout: 3000 });
      await refused;
      expect(process.listeners('exit')).toEqual(before);
    } finally { await rm(pid, { force: true }); }
  });

  it('tells when the program ends by itself', async () => {
    const e = events();
    await recordMicrophone(e, () => [program(`${TALKING}; setTimeout(() => process.exit(0), 900)`)]);
    await vi.waitFor(() => expect(e.onLost).toHaveBeenCalledTimes(1), { timeout: 3000 });
  });
});

describe('a recorder that writes a file', () => {
  let dir: string;
  beforeEach(async () => { dir = await mkdtemp(path.join(os.tmpdir(), 'cascade-rec-')); vi.spyOn(os, 'tmpdir').mockReturnValue(dir); });
  afterEach(async () => { vi.restoreAllMocks(); await rm(dir, { recursive: true, force: true }); });

  it('is asked to stop on its input, then read, and its file is deleted', async () => {
    const wav = Buffer.concat([Buffer.from('RIFF....WAVE'), Buffer.from('LIST\x02\0\0\0ab'), Buffer.from('data\x04\0\0\0'), Buffer.from([0, 64, 0, 192])]);
    const save = "process.stdin.once('data', () => { require('fs').writeFileSync(process.argv[1], Buffer.from(process.argv[2], 'base64')); process.exit(0); })";
    const recording = await recordMicrophone(events(), (file) => [program('', { args: ['-e', save, file, wav.toString('base64')], toFile: true })]);
    expect(await recording.read(0)).toHaveLength(0);
    await recording.stop();
    expect(Array.from(await recording.read(0))).toEqual([0.5, -0.5]);
    expect(await readdir(dir)).toEqual([]);
  });
});

it('asks each system for what it has', () => {
  const [windows] = recorders('win32', 'C:\\temp\\a.wav');
  const script = Buffer.from(windows!.args.at(-1)!, 'base64').toString('utf16le');
  expect(windows).toMatchObject({ cmd: 'powershell.exe', toFile: true });
  expect(script).toContain('save cascade "C:\\temp\\a.wav"');
  expect(recorders('darwin', '').map((r) => r.cmd)).toEqual(['rec', 'sox', 'ffmpeg']);
  expect(recorders('linux', '').map((r) => r.cmd)).toEqual(['parecord', 'arecord', 'rec', 'sox', 'ffmpeg']);
});

it('reads samples and WAV files', () => {
  expect(Array.from(fromPcm16(Buffer.from([0, 128, 255])))).toEqual([-1]); // half a sample at the end is left out
  expect(() => wavData(Buffer.from('not a recording'))).toThrow('not a WAV file');
});
