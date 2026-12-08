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

/** What a write into a workspace on another machine needs from the run's tool registry. */
export interface RemoteWriteHost {
  getTool?(name: string): { remote?: boolean; inputSchema?: Record<string, unknown>; execute?(input: Record<string, unknown>, options: { tierId: string; sessionId: string; requireApproval: boolean; signal?: AbortSignal }): Promise<string> } | undefined;
}

/** Whether a file_write takes `encoding: "base64"`, so it can be handed bytes. */
function acceptsBase64(schema: Record<string, unknown> | undefined): boolean {
  const encoding = (schema?.['properties'] as Record<string, { enum?: unknown }> | undefined)?.['encoding'];
  return Array.isArray(encoding?.enum) && encoding.enum.includes('base64');
}

/**
 * A file Cascade itself puts in a workspace whose tools run elsewhere, through
 * that workspace's own file_write, which applies its own rules there. Only one
 * that says it takes base64 (the sandbox in the user's browser tab): a folder on
 * the user's computer gets nothing it did not ask for. Returns whether the file
 * was written; never throws, so a caller keeps what it has in memory.
 */
export async function writeRemoteWorkspaceFile(
  host: RemoteWriteHost,
  relPath: string,
  data: Uint8Array,
  opts: { sessionId?: string; signal?: AbortSignal } = {},
): Promise<boolean> {
  try {
    const tool = host.getTool?.('file_write');
    if (!tool?.remote || !tool.execute || !acceptsBase64(tool.inputSchema)) return false;
    await tool.execute(
      { path: relPath, content: Buffer.from(data).toString('base64'), encoding: 'base64' },
      { tierId: 'cascade', sessionId: opts.sessionId ?? '', requireApproval: false, ...(opts.signal ? { signal: opts.signal } : {}) },
    );
    return true;
  } catch {
    return false;
  }
}
