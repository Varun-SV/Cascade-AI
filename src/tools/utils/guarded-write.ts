/**
 * A file Cascade itself writes into the workspace (acceptance tests, an image
 * the person attached), written as a file tool writes:
 *
 * - confined to the workspace, symlinks followed (resolveInWorkspace fails
 *   closed), checked again once the folder exists, where the file lands;
 * - never to a path the workspace protects (.cascadeignore, secrets, the
 *   project's state);
 * - never over a file that is already there ('wx');
 * - not at all when the workspace's files are on another machine (a cloud run
 *   working in a folder on the user's computer): a file written here would
 *   be one its tools cannot see.
 *
 * Every check comes before any disk side effect. Returns whether the file was
 * written; never throws, so a caller keeps what it has in memory.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { resolveInWorkspace } from './workspace-path.js';

/** What the write needs from the run's tool registry. */
export interface GuardedWriteHost {
  getWorkspaceRoot?(): string;
  isProtected?(absPath: string): boolean;
  getTool?(name: string): { remote?: boolean } | undefined;
}

export async function writeGuardedWorkspaceFile(host: GuardedWriteHost, relPath: string, data: string | Uint8Array): Promise<boolean> {
  try {
    if (host.getTool?.('file_write')?.remote) return false;
    const root = host.getWorkspaceRoot?.();
    if (!root) return false;
    const abs = resolveInWorkspace(root, relPath);
    if (host.isProtected?.(abs) !== false) return false;
    await fs.mkdir(path.dirname(abs), { recursive: true });
    if (resolveInWorkspace(root, relPath) !== abs) return false;
    await fs.writeFile(abs, data, { flag: 'wx' });
    return true;
  } catch {
    return false;
  }
}
