// ─────────────────────────────────────────────
//  Cascade AI — The workspace a command works in (-w / --workspace)
// ─────────────────────────────────────────────
//
//  `-w` is a program-level option, so `cascade -w ~/proj run "…"` and
//  `cascade run "…" -w ~/proj` both reach it; every command that works in a
//  project reads it from here rather than from process.cwd(). A folder that
//  isn't there (or is a file) is said in those words, before anything deeper
//  fails with a message about project identity or an earlier version's state.

import fs from 'node:fs';
import path from 'node:path';

export class WorkspaceArgError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WorkspaceArgError';
  }
}

/**
 * The absolute path of a workspace folder, checked: it must exist and be a
 * folder. Throws a WorkspaceArgError that says which, in one line.
 */
export function resolveWorkspace(raw: string | undefined, cwd = process.cwd()): string {
  const given = raw && raw.trim() ? raw : cwd;
  const abs = path.resolve(cwd, given);
  let st: fs.Stats;
  try {
    st = fs.statSync(abs);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') throw new WorkspaceArgError(`Workspace folder ${abs} does not exist.`);
    if (code === 'EACCES' || code === 'EPERM') throw new WorkspaceArgError(`Workspace folder ${abs} can't be opened: permission denied.`);
    throw new WorkspaceArgError(`Workspace folder ${abs} can't be opened: ${(err as Error).message}`);
  }
  if (!st.isDirectory()) throw new WorkspaceArgError(`Workspace folder ${abs} does not exist: that path is a file, not a folder.`);
  return abs;
}

/**
 * Whether Cascade can write files in `dir`: a temporary file is made and
 * removed again. False for a read-only folder or file system.
 */
export function isWritableFolder(dir: string): boolean {
  const probe = path.join(dir, `.cascade-write-check-${process.pid}-${Date.now()}`);
  try {
    fs.writeFileSync(probe, '', { flag: 'wx' });
  } catch {
    return false;
  }
  try { fs.rmSync(probe, { force: true }); } catch { /* made, so writable; leftover is harmless */ }
  return true;
}

/** The one line said about a read-only workspace before a run. */
export function readOnlyWorkspaceNotice(dir: string): string {
  return `The workspace ${dir} is read-only; Cascade can answer questions but can't write files there.`;
}

/** What the workers are told about it, so they answer in text instead of retrying writes. */
export const READ_ONLY_GUIDANCE =
  'The workspace folder is read-only: creating, editing or deleting files there will fail. '
  + 'Do not try to write files. Answer in text; if the task needs a file written, say that it cannot be done because the folder is read-only.';
