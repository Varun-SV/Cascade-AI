// Big files that Cascade fetches for itself when they are first needed: the speech model, and
// GitHub's Copilot kit. What arrives is checked against a checksum that Cascade brings along.

import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { ChatGptAuthError } from '../auth/chatgpt/errors.js';
import { withAsyncLock } from '../auth/chatgpt/lock.js';

/** How many failures in a row, with nothing received in between, end the download. */
const RETRIES = 5;

export const sizeOf = async (p: string): Promise<number> => (await fs.stat(p).catch(() => null))?.size ?? 0;

export interface PinnedFile {
  url: string;
  /** Where it goes. It only gets this name once its checksum was found right. */
  target: string;
  bytes: number;
  checksum: { algorithm: 'sha256' | 'sha512'; encoding: 'hex' | 'base64'; value: string };
  /** What it is, at the start of a sentence: `The speech model`. */
  what: string;
  /** Who it comes from: `Hugging Face`. */
  from: string;
}

/**
 * Runs with files to itself that every Cascade on this computer shares: two downloads would write
 * into each other's parts. One that was going on in this Cascade has a moment to end.
 */
export async function alone<T>(lock: string, work: () => Promise<T>, waitMs: number, busy: string): Promise<T> {
  await fs.mkdir(path.dirname(lock), { recursive: true });
  let begun = false;
  // Not every system can tell that a lock's owner still runs: there, one not touched for a while is taken over.
  const alive = setInterval(() => { if (begun) { const now = new Date(); fs.utimes(lock, now, now).catch(() => {}); } }, 20_000);
  alive.unref();
  try {
    return await withAsyncLock(lock, () => { begun = true; return work(); }, { waitMs });
  } catch (e) {
    if (begun || !(e instanceof ChatGptAuthError)) throw e; // the lock's own way of saying it waited long enough
    throw new Error(busy);
  } finally {
    clearInterval(alive);
  }
}

async function isRight(at: string, { checksum }: PinnedFile): Promise<boolean> {
  const hash = createHash(checksum.algorithm);
  for await (const chunk of createReadStream(at)) hash.update(chunk as Buffer);
  return hash.digest(checksum.encoding) === checksum.value;
}

/**
 * Fetches into `<name>.part`, which a later attempt (or a later run of Cascade) carries on from.
 * A file that is there already is taken for the right one only if its checksum says so.
 */
export async function fetchPinned(file: PinnedFile, onBytes: (got: number) => void, signal?: AbortSignal): Promise<void> {
  if (await sizeOf(file.target) === file.bytes && await isRight(file.target, file)) { onBytes(file.bytes); return; }
  const part = `${file.target}.part`;
  let got = await sizeOf(part);
  if (got > file.bytes) got = 0;
  for (let failures = 0; got < file.bytes;) {
    const from = got;
    const out = await fs.open(part, got > 0 ? 'a' : 'w');
    try {
      const res = await fetch(file.url, {
        ...(got > 0 ? { headers: { Range: `bytes=${got}-` } } : {}),
        ...(signal ? { signal } : {}),
      });
      if (!res.ok || !res.body) throw new Error(`${file.from} answered ${res.status}`);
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
      if (failures > RETRIES) throw new Error(`${file.what} could not be downloaded: ${e instanceof Error ? e.message : String(e)}.`);
      await new Promise((r) => setTimeout(r, 1000 * 2 ** (failures - 1)));
    } finally {
      await out.close();
    }
  }
  if (!(await isRight(part, file))) {
    await fs.rm(part, { force: true });
    throw new Error(`${file.what} arrived damaged, so it was not kept. Try again.`);
  }
  await fs.rename(part, file.target);
}
