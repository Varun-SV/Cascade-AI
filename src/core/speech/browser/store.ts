// The speech model's files, kept in the browser's Cache Storage once downloaded.

import { SPEECH_MODEL, SPEECH_MODEL_BYTES, type SpeechModelFile, type SpeechModelFileKey } from '../model.js';

const CACHE = 'cascade-speech-model';
/** How often a dropped connection is picked up again before the download gives up. */
const RETRIES = 5;

const urlOf = (file: SpeechModelFile) => SPEECH_MODEL.baseUrl + file.path;
const files = Object.values(SPEECH_MODEL.files) as SpeechModelFile[];

/** Whether every file is here, so that using the model needs no network. */
export async function isModelDownloaded(): Promise<boolean> {
  try {
    const cache = await caches.open(CACHE);
    const found = await Promise.all(files.map((f) => cache.match(urlOf(f))));
    return found.every(Boolean);
  } catch {
    return false;
  }
}

/** Whether any of it is here and takes up space: a download given up on leaves what it had. */
export async function hasModelFiles(): Promise<boolean> {
  try {
    return (await caches.has(CACHE)) && (await (await caches.open(CACHE)).keys()).length > 0;
  } catch {
    return false;
  }
}

export async function removeModel(): Promise<void> {
  await caches.delete(CACHE);
}

export async function readModelFile(key: SpeechModelFileKey): Promise<Uint8Array> {
  const file = SPEECH_MODEL.files[key];
  const hit = await (await caches.open(CACHE)).match(urlOf(file));
  if (!hit) throw new Error('The speech model is not on this device any more. Download it again.');
  return new Uint8Array(await hit.arrayBuffer());
}

/** Downloads what is missing, checking each file against its SHA-256 before keeping it. */
export async function downloadModel(onProgress: (share: number) => void): Promise<void> {
  const cache = await caches.open(CACHE);
  const wanted = new Set(files.map(urlOf));
  // An older version of the model is of no more use, and it is big.
  for (const old of await cache.keys()) if (!wanted.has(old.url)) await cache.delete(old);

  let before = 0;
  for (const file of files) {
    if (!(await cache.match(urlOf(file)))) {
      const bytes = await fetchFile(file, (got) => onProgress((before + got) / SPEECH_MODEL_BYTES));
      await cache.put(urlOf(file), new Response(bytes, { headers: { 'content-length': String(file.bytes) } }));
    }
    before += file.bytes;
    onProgress(before / SPEECH_MODEL_BYTES);
  }
}

async function fetchFile(file: SpeechModelFile, onBytes: (got: number) => void): Promise<Uint8Array<ArrayBuffer>> {
  const bytes = new Uint8Array(file.bytes);
  let got = 0;
  let furthest = 0;
  for (let attempt = 0; got < file.bytes; attempt++) {
    try {
      const res = await fetch(urlOf(file), got > 0 ? { headers: { Range: `bytes=${got}-` } } : {});
      if (!res.ok || !res.body) throw new Error(`Hugging Face answered ${res.status}`);
      if (got > 0 && res.status !== 206) got = 0; // the whole file again, not the rest of it
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (got + value.length > file.bytes) throw new Error('more arrived than the file holds');
        bytes.set(value, got);
        got += value.length;
        // It is moving: only stalls in a row count. The same bytes over again are one.
        if (got > furthest) { furthest = got; attempt = 0; }
        onBytes(got);
      }
      if (got < file.bytes) throw new Error('the connection closed early');
    } catch (e) {
      if (attempt >= RETRIES) throw new Error(`The speech model could not be downloaded: ${e instanceof Error ? e.message : String(e)}.`);
      await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
    }
  }
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const hex = Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
  if (hex !== file.sha256) throw new Error('The speech model arrived damaged, so it was not kept. Try again.');
  return bytes;
}
