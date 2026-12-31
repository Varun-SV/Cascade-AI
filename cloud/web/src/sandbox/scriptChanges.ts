// The sandbox knows which files a command changed and whether a direct delete
// removed an existing dependency or only a temporary file made in this run.
import { isGiven } from '../../../../src/core/given-files.js';
import { digest } from '../../../../src/preview/browser/digest.js';
import type { BrowserSandbox } from './sandbox.js';
import { normalizeSandboxPath } from './paths.js';

interface Stamp { size: number; hash?: string }
type Listing = Map<string, Stamp | null>;

// A Linux VM sends files over a serial port. Use lengths for the whole listing,
// and check a bounded number of small files for edits that kept the same length.
async function listing(sandbox: BrowserSandbox, active: () => boolean, target: string | null): Promise<Listing | null> {
  if (!active()) return null;
  const files = await sandbox.files();
  const site = files.filter(({ path }) => (!target || path === target || path.startsWith(target + '/'))
    && /\.(html?|css|m?js|json|svg)$/i.test(path)
    && path.length <= 512 && normalizeSandboxPath(path) === path && !isGiven(path)
    && !/(^|\/)(\.|(?:node_modules|bower_components|vendor|site-packages|__pycache__|venv)\/)/.test(path));
  if (site.length > 4000) return null; // a partial listing could make an old page look new
  const stamps: Listing = new Map();
  let reads = 12;
  let left = 256 * 1024;
  for (const { path, size } of site) {
    if (!active() || !Number.isSafeInteger(size) || size < 0) return null;
    if (!size || !reads || size > left) { stamps.set(path, { size }); continue; }
    left -= size;
    reads--;
    try {
      const bytes = await sandbox.read(path);
      stamps.set(path, bytes.length === size ? { size, hash: await digest(bytes) } : null);
    } catch { stamps.set(path, null); } // unreadable is not evidence of a change
  }
  return active() ? stamps : null;
}

const differs = (a: Stamp | undefined, b: Stamp) => !a || a.size !== b.size || (a.hash !== undefined && b.hash !== undefined && a.hash !== b.hash);
const dependency = /\.(?:css|m?js|json|svg)$/i;

/** Belongs to one open bridge key, even when two runs use the same sandbox. */
export function scriptChanges(sandbox: BrowserSandbox) {
  let life = sandbox.life;
  const original = new Map<string, Stamp | undefined>();
  const createdByWrite = new Set<string>();
  const current = () => sandbox.life === life && sandbox.status === 'ready';
  return {
    paths: () => current() ? [...original.keys()].slice(0, 50) : [],
    async call(tool: string, input: Record<string, unknown>, pending: () => boolean) {
      // file_delete can remove a whole folder on Linux. Only inspect its subtree.
      const target = tool === 'file_delete' && typeof input.path === 'string' ? normalizeSandboxPath(input.path) : null;
      const track = tool === 'run_code' || tool === 'shell' || !!target;
      // After a timeout the next call would boot a new worker. Boot before
      // listing instead, so even its first script has a real baseline.
      if (track && pending() && sandbox.status !== 'ready') await sandbox.boot();
      if (life !== sandbox.life) {
        original.clear();
        createdByWrite.clear();
        life = sandbox.life;
      }
      const active = () => pending() && current();
      const before = track ? await listing(sandbox, active, target).catch(() => null) : null;
      // Remember temporary dependencies written directly, too. Removing one
      // later in a script must not count as deleting a pre-existing file.
      const write = tool === 'file_write' && typeof input.path === 'string' ? normalizeSandboxPath(input.path) : null;
      let existed = true;
      if (write && dependency.test(write) && !createdByWrite.has(write) && !original.has(write)) {
        const files = active() ? await sandbox.files().catch(() => []) : [];
        existed = files.some((f) => f.path === write);
      }
      if (!pending()) return;
      const result = await sandbox.call(tool, input);
      if (write && !existed && result.ok && active()) createdByWrite.add(write);
      if (before && (!target || before.size) && result.ok && active()) {
        const after = await listing(sandbox, active, target).catch(() => null);
        if (after && active()) {
          // Removed pages cannot be opened. Removed dependencies can still
          // break pages that reference them. Keep them until restored.
          for (const [path, old] of before) {
            if (old && !after.has(path) && dependency.test(path) && !createdByWrite.has(path) && !original.has(path)) original.set(path, old);
          }
          for (const [path, initial] of original) {
            if (target && !before.has(path)) continue;
            if (!after.has(path) && (!initial || !dependency.test(path) || createdByWrite.has(path))) original.delete(path);
          }
          for (const [path, stamp] of after) {
            const old = before.get(path);
            if (!stamp || old === null || !differs(old, stamp)) continue;
            if (!original.has(path)) original.set(path, old);
            if (!differs(original.get(path), stamp)) original.delete(path);
          }
        }
      }
      return result;
    },
  };
}
