/**
 * A file of the project that Cascade reads by itself, to put it into a prompt, and not through the
 * file tools and their checks. It has the same checks: inside the workspace, and nothing that is
 * protected or that nobody can say is not. A link is not followed. What was opened has to be what
 * was checked, so a file swapped in between is not read either.
 */
import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import type { GuardedWriteHost } from './guarded-write.js';
import { resolveInWorkspace } from './workspace-path.js';

export interface GuardedFile {
  bytes: number;
  /** What is in it, when that is not longer than asked for. */
  text?: string;
}

/** The file, or null when it is not to be read (or named), or not there. */
export async function readGuardedWorkspaceFile(host: GuardedWriteHost, relPath: string, maxBytes: number): Promise<GuardedFile | null> {
  const root = host.getWorkspaceRoot?.();
  if (!root || host.getTool?.('file_read')?.remote) return null;
  const allowed = () => {
    const abs = resolveInWorkspace(root, relPath);
    return host.isProtected?.(abs) === false ? abs : null;
  };
  let handle: fs.FileHandle | undefined;
  try {
    const abs = allowed();
    if (!abs) return null;
    handle = await fs.open(abs, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    const opened = await handle.stat();
    const named = await fs.lstat(abs);
    if (!opened.isFile() || !named.isFile() || opened.ino !== named.ino || opened.dev !== named.dev || allowed() !== abs) return null;
    if (opened.size > maxBytes) return { bytes: opened.size };
    if (!opened.size) return { bytes: 0, text: '' }; // Nothing can be read into a buffer of no length.
    const data = Buffer.alloc(opened.size);
    const { bytesRead } = await handle.read(data, 0, opened.size, 0);
    return { bytes: opened.size, text: data.toString('utf8', 0, bytesRead) };
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}
