// Which listed sandbox file a path names, exactly. Previews (snapshot.ts) and downloads
// (openFile.ts) both resolve through this: a suffix match picked `chart.png` for
// `images/chart.png` when both were there, so a run could check, or a person download,
// the wrong file.

import type { SandboxFile } from './sandbox.js';

/** The sandbox's home folder, where listed paths are relative to (the runner's worker.ts, vm/agent.py). */
export const SANDBOX_HOME = '/home/sandbox/';

/**
 * The path as the listing writes it: relative to the home folder, without `./` or `/home/sandbox/`
 * in front, and with `.` segments and repeated slashes gone. Null for a path the listing cannot
 * hold: empty, outside the home folder, or climbing out of it with `..`.
 */
export function normalizeSandboxPath(path: string): string | null {
  let p = path.trim().replace(/\\/g, '/');
  if (p.startsWith(SANDBOX_HOME)) p = p.slice(SANDBOX_HOME.length);
  else if (p === SANDBOX_HOME.slice(0, -1)) return null;
  else if (p.startsWith('/')) return null;
  const parts: string[] = [];
  for (const seg of p.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') return null;
    parts.push(seg);
  }
  return parts.length ? parts.join('/') : null;
}

/** The listed file `path` names, exactly, or undefined when there is none. */
export function resolveSandboxFile(files: readonly SandboxFile[], path: string): SandboxFile | undefined {
  const want = normalizeSandboxPath(path);
  return want === null ? undefined : files.find((f) => f.path === want);
}
