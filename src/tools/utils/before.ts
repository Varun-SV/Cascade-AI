import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { FileBefore, FileContent } from '../../types.js';
import { leavesBase, realPathOf } from '../../utils/real-path.js';

/** A file of more bytes than this is not kept: that it was there is, and that it can't be put back. */
const MOST = 32 * 1024 * 1024;

/** What is at a path: a file and what it is, one too large to read, nothing (`content: null`), or something that is no file. */
export type Found = { content: FileContent; mode?: number; lost?: string; /** It has another name, too: a hard link. */ linked?: true } | { large: string; mode: number } | { other: true };

/**
 * Reads a file as its text, or as its bytes where they are no text: a picture came back broken when it was
 * kept as one. `here`: that very path, and nothing that a link there leads to.
 */
export async function lookAt(absPath: string, { here = false } = {}): Promise<Found> {
  let file: fs.FileHandle | undefined;
  try {
    // Asked of what is opened, not of the path: another file may stand there a moment later.
    file = await fs.open(absPath, constants.O_RDONLY | (here ? constants.O_NOFOLLOW ?? 0 : 0) | (constants.O_NONBLOCK ?? 0));
    const at = await file.stat();
    // Where there is no such way to open (Windows), a link is told by looking.
    if (!at.isFile() || (here && constants.O_NOFOLLOW === undefined && (await fs.lstat(absPath)).isSymbolicLink())) return { other: true };
    if (at.size > MOST) return { large: `${at.size} ${at.mtimeMs}`, mode: at.mode };
    const bytes = await file.readFile();
    const text = bytes.toString('utf-8');
    return { content: Buffer.from(text, 'utf-8').equals(bytes) ? text : new Uint8Array(bytes), mode: at.mode, ...(at.nlink > 1 ? { linked: true as const } : {}) };
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? { content: null } : { other: true };
  } finally { await file?.close(); }
}

/** Whether a path still leads to where the file was kept, or a link has come in its place, or in that of a folder on the way. */
export const leadsTo = (absPath: string, real: string): boolean => realPathOf(absPath) === real;

/** A file that was kept, where it was then. Another one that its path leads to by now is not looked into. */
export async function lookWhereKept(absPath: string, real: string): Promise<Found> {
  return leadsTo(absPath, real) ? lookAt(real, { here: true }) : { other: true };
}

/**
 * The one name that a file at this place is kept by, whatever link it was come by. Under each of its names
 * it would be kept as it was at another time, and be put back as often. Outside of the project it is the place itself.
 */
export function oneNameOf(real: string, root: string): string {
  const inIt = path.relative(realPathOf(root), real);
  return leavesBase(inIt) ? real : path.join(root, inIt);
}

/** Two of the same mark have the same in them. */
export function markOf(found: Found): string {
  if ('other' in found) return 'other';
  if ('large' in found) return `large ${found.large}`;
  if (found.lost) return `large ${found.lost}`;
  return found.content === null ? 'none' : createHash('sha256').update(found.content).digest('hex');
}

/** That, and who may do what with it: undoing puts both back, so somebody else's change of either counts. */
export const stateOf = (found: Found): string => ('mode' in found && found.mode !== undefined ? `${markOf(found)} ${(found.mode & 0o777).toString(8)}` : markOf(found));

/**
 * Keeps what a file is before a tool changes, makes or deletes it, so that this can be undone: what is in it,
 * or that it is not there, and where it really is, with every link on the way followed.
 */
export async function keepBefore(absPath: string, save?: (filePath: string, before: FileBefore) => Promise<void>): Promise<void> {
  if (!save) return;
  const found = await lookAt(absPath);
  if ('content' in found) await save(absPath, { ...found, real: realPathOf(absPath) });
  else if ('large' in found) await save(absPath, { content: '', lost: found.large, mode: found.mode, real: realPathOf(absPath) });
}
