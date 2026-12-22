import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SPEECH_MODEL, type SpeechModelFile } from '../../core/speech/model.js';
import { downloadSpeechModel, isSpeechModelHere, removeSpeechModel, speechFilePath, speechModelDir } from './model-files.js';

const files = Object.values(SPEECH_MODEL.files) as SpeechModelFile[];
const content = (f: SpeechModelFile) => Buffer.from(`contents of ${f.path}`);
let home: string;
let ranges: Array<string | undefined>;
/** What the site sends for a file; the tests bend it. */
let send: (body: Buffer, from: number) => Response;

beforeEach(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), 'cascade-speech-'));
  vi.spyOn(os, 'homedir').mockReturnValue(home);
  for (const f of files) {
    vi.spyOn(f, 'bytes', 'get' as never).mockReturnValue(content(f).length as never);
    vi.spyOn(f, 'sha256', 'get' as never).mockReturnValue(createHash('sha256').update(content(f)).digest('hex') as never);
  }
  ranges = [];
  send = (body, from) => new Response(body.subarray(from), { status: from > 0 ? 206 : 200 });
  vi.stubGlobal('fetch', async (url: string, init: { headers?: { Range?: string } }) => {
    const file = files.find((f) => url === SPEECH_MODEL.baseUrl + f.path)!;
    ranges.push(init.headers?.Range);
    return send(content(file), Number(/bytes=(\d+)-/.exec(init.headers?.Range ?? '')?.[1] ?? 0));
  });
});
afterEach(async () => { vi.unstubAllGlobals(); vi.restoreAllMocks(); await rm(home, { recursive: true, force: true }); });

it('downloads every file once, and removes them', async () => {
  expect(await isSpeechModelHere()).toBe(false);
  await mkdir(path.join(path.dirname(speechModelDir()), 'an-older-model'), { recursive: true });
  await downloadSpeechModel(() => {});
  expect(await isSpeechModelHere()).toBe(true);
  expect(await readFile(speechFilePath(files[0]!))).toEqual(content(files[0]!));
  expect(await readdir(path.dirname(speechModelDir()))).toEqual([path.basename(speechModelDir())]);
  await downloadSpeechModel(() => {});
  expect(ranges).toHaveLength(files.length);
  await removeSpeechModel();
  expect(await isSpeechModelHere()).toBe(false);
});

it('carries on from what an interrupted download left', async () => {
  await mkdir(speechModelDir(), { recursive: true });
  await writeFile(`${speechFilePath(files[0]!)}.part`, content(files[0]!).subarray(0, 5));
  await downloadSpeechModel(() => {});
  expect(ranges[0]).toBe('bytes=5-');
  expect(await isSpeechModelHere()).toBe(true);
});

it('does not keep a file that is not the one it asked for', async () => {
  send = (body) => new Response(Buffer.from(body).fill(0));
  await expect(downloadSpeechModel(() => {})).rejects.toThrow('damaged');
  expect(await readdir(speechModelDir())).toEqual([]);
});
