// Saving a file a reply names from this chat's sandbox (a link in the reply, Markdown.tsx).

import type { BrowserSandbox } from './sandbox.js';
import { resolveSandboxFile } from './paths.js';

type Readable = Pick<BrowserSandbox, 'files' | 'read'>;

/**
 * Finds `path` in the first of these sandboxes that has it (a chat can have a Python
 * sandbox and a Linux VM), reads it and saves it. False when none has it: the tab was
 * reloaded since (a sandbox lives only while its tab is open), or the run never made it.
 */
export async function openSandboxFile(sandboxes: Array<Readable | null>, path: string, save: (name: string, bytes: Uint8Array) => void): Promise<boolean> {
  for (const sandbox of sandboxes) {
    if (!sandbox) continue;
    // Exactly the listed file the path names (paths.ts): never another one whose path it ends with.
    const hit = resolveSandboxFile(await sandbox.files().catch(() => []), path);
    if (!hit) continue;
    save(hit.path, await sandbox.read(hit.path));
    return true;
  }
  return false;
}

/** Every file path in these sandboxes now, each once (a chat can have a Python sandbox and a Linux VM). */
export async function listSandboxFiles(sandboxes: Array<Pick<BrowserSandbox, 'files'> | null>): Promise<string[]> {
  const out = new Set<string>();
  for (const sandbox of sandboxes) {
    if (!sandbox) continue;
    for (const f of await sandbox.files().catch(() => [])) out.add(f.path);
  }
  return [...out];
}
