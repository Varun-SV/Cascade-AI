import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import type { FileBefore, FileContent } from '../../types.js';
import { realPathOf } from '../../utils/real-path.js';

/** A file of more bytes than this is not kept: that it was there is, and that it can't be put back. */
const MOST = 32 * 1024 * 1024;

/** What is at a path: a file and what it is, one too large to read, nothing (`content: null`), or something that is no file. */
export type Found = { content: FileContent; mode?: number; lost?: true } | { large: string; mode: number } | { other: true };

/** Reads a file as its text, or as its bytes where they are no text: a picture came back broken when it was kept as one. */
export async function lookAt(absPath: string): Promise<Found> {
  try {
    const at = await fs.stat(absPath);
    if (!at.isFile()) return { other: true };
    if (at.size > MOST) return { large: `${at.size} ${at.mtimeMs}`, mode: at.mode };
    const bytes = await fs.readFile(absPath);
    const text = bytes.toString('utf-8');
    return { content: Buffer.from(text, 'utf-8').equals(bytes) ? text : new Uint8Array(bytes), mode: at.mode };
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? { content: null } : { other: true };
  }
}

/** Two of the same mark are the same. */
export function markOf(found: Found): string {
  if ('other' in found) return 'other';
  if ('large' in found) return `large ${found.large}`;
  if (found.lost) return 'lost';
  return found.content === null ? 'none' : createHash('sha256').update(found.content).digest('hex');
}

/**
 * Keeps what a file is before a tool changes, makes or deletes it, so that this can be undone: what is in it,
 * or that it is not there, and where it really is, with every link on the way followed.
 */
export async function keepBefore(absPath: string, save?: (filePath: string, before: FileBefore) => Promise<void>): Promise<void> {
  if (!save) return;
  const found = await lookAt(absPath);
  if ('content' in found) await save(absPath, { ...found, real: realPathOf(absPath) });
  else if ('large' in found) await save(absPath, { content: '', lost: true, real: realPathOf(absPath) });
}
