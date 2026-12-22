// The speech model on this computer: ~/.cascade-ai/speech/<version>/, shared by every project.

import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ChatGptAuthError } from '../../auth/chatgpt/errors.js';
import { withAsyncLock } from '../../auth/chatgpt/lock.js';
import { GLOBAL_CONFIG_DIR } from '../../constants.js';
import { SPEECH_MODEL, SPEECH_MODEL_BYTES, type SpeechModelFile } from '../../core/speech/model.js';

/** How many failures in a row, with nothing received in between, end the download. */
const RETRIES = 5;

const root = () => path.join(os.homedir(), GLOBAL_CONFIG_DIR, 'speech');
export const speechModelDir = (): string => path.join(root(), SPEECH_MODEL.id.replace(/[^\w.-]/g, '-'));
/** Every file sits in one folder: the encoder's graph looks for its weights beside it. */
export const speechFilePath = (file: SpeechModelFile): string => path.join(speechModelDir(), path.basename(file.path));

const files = Object.values(SPEECH_MODEL.files) as SpeechModelFile[];
const sizeOf = async (p: string): Promise<number> => (await fs.stat(p).catch(() => null))?.size ?? 0;

/** Whether every file is here. A file only gets its real name once its hash was checked. */
export async function isSpeechModelHere(): Promise<boolean> {
  const sizes = await Promise.all(files.map((f) => sizeOf(speechFilePath(f))));
  return sizes.every((size, i) => size === files[i]!.bytes);
}

const lockFile = () => path.join(root(), 'download.lock');

/**
 * Runs with these files to itself: every Cascade on this computer shares them, and two downloads
 * would write into each other's parts. A download that was going on in this one has a moment to end.
 */
async function alone<T>(work: () => Promise<T>, waitMs: number): Promise<T> {
  await fs.mkdir(root(), { recursive: true });
  let begun = false;
  // Not every system can tell that a lock's owner still runs: there, one not touched for a while is taken over.
  const alive = setInterval(() => { if (begun) { const now = new Date(); fs.utimes(lockFile(), now, now).catch(() => {}); } }, 20_000);
  alive.unref();
  try {
    return await withAsyncLock(lockFile(), () => { begun = true; return work(); }, { waitMs });
  } catch (e) {
    if (begun || !(e instanceof ChatGptAuthError)) throw e; // the lock's own way of saying it waited long enough
    throw new Error('Another Cascade on this computer is downloading the speech model. Wait for it to finish, then try again.');
  } finally {
    clearInterval(alive);
  }
}

export async function removeSpeechModel(): Promise<void> {
  if (!(await fs.stat(root()).catch(() => null))) return;
  await alone(() => fs.rm(root(), { recursive: true, force: true }), 3000);
}

export async function downloadSpeechModel(onProgress: (share: number) => void, signal?: AbortSignal): Promise<void> {
  await alone(() => downloadAll(onProgress, signal), 1000);
}

async function downloadAll(onProgress: (share: number) => void, signal?: AbortSignal): Promise<void> {
  const dir = speechModelDir();
  await fs.mkdir(dir, { recursive: true });
  let before = 0;
  for (const file of files) {
    if (await sizeOf(speechFilePath(file)) !== file.bytes) {
      await fetchFile(file, (got) => onProgress((before + got) / SPEECH_MODEL_BYTES), signal);
    }
    before += file.bytes;
    onProgress(before / SPEECH_MODEL_BYTES);
  }
  // An older version of the model is of no more use, and it is big.
  for (const name of await fs.readdir(root())) {
    if (path.join(root(), name) !== dir && name !== path.basename(lockFile())) await fs.rm(path.join(root(), name), { recursive: true, force: true });
  }
}

/** Fetches into `<name>.part`, which a later attempt (or a later run of Cascade) carries on from. */
async function fetchFile(file: SpeechModelFile, onBytes: (got: number) => void, signal?: AbortSignal): Promise<void> {
  const target = speechFilePath(file);
  const part = `${target}.part`;
  let got = await sizeOf(part);
  if (got > file.bytes) got = 0;
  for (let failures = 0; got < file.bytes;) {
    const from = got;
    const out = await fs.open(part, got > 0 ? 'a' : 'w');
    try {
      const res = await fetch(SPEECH_MODEL.baseUrl + file.path, {
        ...(got > 0 ? { headers: { Range: `bytes=${got}-` } } : {}),
        ...(signal ? { signal } : {}),
      });
      if (!res.ok || !res.body) throw new Error(`Hugging Face answered ${res.status}`);
      if (got > 0 && res.status !== 206) { await out.truncate(0); got = 0; } // the whole file again
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        if (got + chunk.length > file.bytes) throw new Error('more arrived than the file holds');
        await out.appendFile(chunk);
        got += chunk.length;
        onBytes(got);
      }
      if (got < file.bytes) throw new Error('the connection closed early');
    } catch (e) {
      signal?.throwIfAborted();
      failures = got > from ? 1 : failures + 1;
      if (failures > RETRIES) throw new Error(`The speech model could not be downloaded: ${e instanceof Error ? e.message : String(e)}.`);
      await new Promise((r) => setTimeout(r, 1000 * 2 ** (failures - 1)));
    } finally {
      await out.close();
    }
  }
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(part)) hash.update(chunk as Buffer);
  if (hash.digest('hex') !== file.sha256) {
    await fs.rm(part, { force: true });
    throw new Error('The speech model arrived damaged, so it was not kept. Try again.');
  }
  await fs.rename(part, target);
}
