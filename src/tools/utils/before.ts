import fs from 'node:fs/promises';
import type { FileBefore } from '../../types.js';

/** A file of more bytes than this is not kept: it could not be put back, and says so. */
const MOST = 32 * 1024 * 1024;

/**
 * Keeps what a file is before a tool changes, makes or deletes it, so that this can be undone: its text; its
 * bytes where they are no text, as those of a picture or a Word file, which came back broken when they were
 * kept as one; or that it is not there.
 */
export async function keepBefore(absPath: string, save?: (filePath: string, before: FileBefore) => Promise<void>): Promise<void> {
  if (!save) return;
  let bytes: Buffer;
  try {
    const { size } = await fs.stat(absPath);
    if (size > MOST) return;
    bytes = await fs.readFile(absPath);
  } catch (err) {
    // Not a file that could be read (a folder, one without leave): not one to be put back either.
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') await save(absPath, null);
    return;
  }
  const text = bytes.toString('utf-8');
  await save(absPath, Buffer.from(text, 'utf-8').equals(bytes) ? text : new Uint8Array(bytes));
}
