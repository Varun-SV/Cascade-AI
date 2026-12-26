// The speech model on this computer: ~/.cascade-ai/speech/<version>/, shared by every project.

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { GLOBAL_CONFIG_DIR } from '../../constants.js';
import { SPEECH_MODEL, SPEECH_MODEL_BYTES, type SpeechModelFile } from '../../core/speech/model.js';
import { alone, fetchPinned, sizeOf } from '../../utils/fetch-file.js';

const root = () => path.join(os.homedir(), GLOBAL_CONFIG_DIR, 'speech');
export const speechModelDir = (): string => path.join(root(), SPEECH_MODEL.id.replace(/[^\w.-]/g, '-'));
/** Every file sits in one folder: the encoder's graph looks for its weights beside it. */
export const speechFilePath = (file: SpeechModelFile): string => path.join(speechModelDir(), path.basename(file.path));

const files = Object.values(SPEECH_MODEL.files) as SpeechModelFile[];

/** Whether every file is here. A file only gets its real name once its hash was checked. */
export async function isSpeechModelHere(): Promise<boolean> {
  const sizes = await Promise.all(files.map((f) => sizeOf(speechFilePath(f))));
  return sizes.every((size, i) => size === files[i]!.bytes);
}

const lockFile = () => path.join(root(), 'download.lock');

const aloneHere = <T>(work: () => Promise<T>, waitMs: number): Promise<T> =>
  alone(lockFile(), work, waitMs, 'Another Cascade on this computer is downloading the speech model. Wait for it to finish, then try again.');

export async function removeSpeechModel(): Promise<void> {
  if (!(await fs.stat(root()).catch(() => null))) return;
  await aloneHere(() => fs.rm(root(), { recursive: true, force: true }), 3000);
}

export async function downloadSpeechModel(onProgress: (share: number) => void, signal?: AbortSignal): Promise<void> {
  await aloneHere(() => downloadAll(onProgress, signal), 1000);
}

async function downloadAll(onProgress: (share: number) => void, signal?: AbortSignal): Promise<void> {
  const dir = speechModelDir();
  await fs.mkdir(dir, { recursive: true });
  let before = 0;
  for (const file of files) {
    if (await sizeOf(speechFilePath(file)) !== file.bytes) {
      await fetchPinned({
        url: SPEECH_MODEL.baseUrl + file.path, target: speechFilePath(file), bytes: file.bytes,
        checksum: { algorithm: 'sha256', encoding: 'hex', value: file.sha256 }, what: 'The speech model', from: 'Hugging Face',
      }, (got) => onProgress((before + got) / SPEECH_MODEL_BYTES), signal);
    }
    before += file.bytes;
    onProgress(before / SPEECH_MODEL_BYTES);
  }
  // An older version of the model is of no more use, and it is big.
  for (const name of await fs.readdir(root())) {
    if (path.join(root(), name) !== dir && name !== path.basename(lockFile())) await fs.rm(path.join(root(), name), { recursive: true, force: true });
  }
}
