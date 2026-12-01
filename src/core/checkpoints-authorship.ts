// ─────────────────────────────────────────────
//  Cascade AI — Which files a checkpointed run wrote
// ─────────────────────────────────────────────
//
//  A checkpoint records the whole project before and after a run, so the
//  difference between the two is everything that changed while the run was
//  going — including what another program wrote in the same folder at the
//  same time. Undoing that difference deleted files a separate `cascade run`
//  had just made (c.txt and d.txt both went on /undo).
//
//  The run board (knowledge/run-memory.ts) already knows which files this
//  run's workers wrote or removed (noteAuthor / noteRemoved). It forwards each
//  one here, and a checkpoint open for that folder in this process keeps it,
//  so /undo can put back only what the run itself did.
//
//  "Tracked" is whether a Cascade run started in this process while the
//  checkpoint was open (the router's beginRun). Only then is the list the
//  run's whole story; a checkpoint around writes made some other way (a run
//  served to Cascade Cloud, whose calls the board never sees) keeps the
//  whole-folder behaviour.

import fs from 'node:fs';
import path from 'node:path';

export interface AuthorshipRecorder {
  readonly root: string;
  readonly realRoot: string;
  readonly wrote: Set<string>;
  tracked: boolean;
}

const open = new Set<AuthorshipRecorder>();

function real(p: string): string {
  try { return fs.realpathSync.native(p); } catch { /* not there (any more) */ }
  const parent = path.dirname(p);
  return parent === p ? p : path.join(real(parent), path.basename(p));
}

/** A project path (with /) for `abs`, when it is inside `root`. */
function inside(root: string, abs: string): string | null {
  const rel = path.relative(root, abs);
  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return null;
  return rel.split(path.sep).join('/');
}

/** Start keeping what runs in this process write under `root`. */
export function openAuthorship(root: string): AuthorshipRecorder {
  const abs = path.resolve(root);
  const rec: AuthorshipRecorder = { root: abs, realRoot: real(abs), wrote: new Set(), tracked: false };
  open.add(rec);
  return rec;
}

/** Stop keeping, and say what was kept: the paths (relative, with /) and whether a run was seen at all. */
export function closeAuthorship(rec: AuthorshipRecorder): { tracked: boolean; wrote: string[] } {
  open.delete(rec);
  return { tracked: rec.tracked, wrote: [...rec.wrote].sort() };
}

/** A Cascade run started in this process: what open checkpoints keep from now on is its whole story. */
export function noteRunStarted(): void {
  for (const rec of open) rec.tracked = true;
}

/** A run in this process wrote, made or removed this file. */
export function noteRunWrote(abs: string): void {
  if (!open.size) return;
  const resolved = path.resolve(abs);
  let realAbs: string | undefined;
  for (const rec of open) {
    const rel = inside(rec.root, resolved) ?? inside(rec.realRoot, (realAbs ??= real(resolved)));
    if (rel) rec.wrote.add(rel);
  }
}
