// Saving a file a reply names from this chat's sandbox (a link in the reply, Markdown.tsx).

import type { BrowserSandbox } from './sandbox.js';

type Readable = Pick<BrowserSandbox, 'files' | 'read'>;

/**
 * Finds `path` in the first of these sandboxes that has it (a chat can have a Python
 * sandbox and a Linux VM), reads it and saves it. False when none has it: the tab was
 * reloaded since (a sandbox lives only while its tab is open), or the run never made it.
 */
export async function openSandboxFile(sandboxes: Array<Readable | null>, path: string, save: (name: string, bytes: Uint8Array) => void): Promise<boolean> {
  for (const sandbox of sandboxes) {
    if (!sandbox) continue;
    const files = await sandbox.files().catch(() => []);
    // As listed (relative to its home folder), or an absolute path that ends with it.
    const hit = files.find((f) => f.path === path || path.endsWith(`/${f.path}`));
    if (!hit) continue;
    save(hit.path, await sandbox.read(hit.path));
    return true;
  }
  return false;
}
