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
//  A command (shell, run_code) writes files no one names in advance: a script's
//  output, a test's fixtures. Its time window is kept instead, and at the end
//  a changed file whose modification time falls inside one of the run's
//  command windows, or a removed file when the run ran a command at all, is
//  taken as the run's own.
//
//  "Tracked" is whether a Cascade run started in this process while the
//  checkpoint was open (the router's beginRun). Only then is the list the
//  run's whole story; a checkpoint around writes made some other way (a run
//  served to Cascade Cloud, whose calls the board never sees) keeps the
//  whole-folder behaviour.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface AuthorshipRecorder {
  readonly root: string;
  readonly realRoot: string;
  /**
   * Each file the run wrote or removed, with what it left there (a content
   * hash, or 'gone'): a path the run touched and someone else changed after
   * is not the run's to take back.
   */
  readonly wrote: Map<string, string>;
  /** [start, end] (ms) of each command the run ran while this was open; end is Infinity while it runs. */
  readonly commands: Array<[number, number]>;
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
  const rec: AuthorshipRecorder = { root: abs, realRoot: real(abs), wrote: new Map(), commands: [], tracked: false };
  open.add(rec);
  return rec;
}

/** What closeAuthorship hands back: the paths, what the run left at each, its command windows, and whether a run was seen at all. */
export interface Authored {
  tracked: boolean;
  /** Project paths (with /), sorted. */
  wrote: string[];
  /** For each of `wrote`: the state the run left it in (fileState). */
  states: Record<string, string>;
  commands: Array<[number, number]>;
}

/** Stop keeping, and say what was kept. */
export function closeAuthorship(rec: AuthorshipRecorder): Authored {
  open.delete(rec);
  const now = Date.now();
  return {
    tracked: rec.tracked,
    wrote: [...rec.wrote.keys()].sort(),
    states: Object.fromEntries(rec.wrote),
    commands: rec.commands.map(([s, e]) => [s, Math.min(e, now)]),
  };
}

/** Past this a file is not read to fingerprint it: its size and time stand in. */
const HASH_LIMIT = 64 * 1024 * 1024;

/** A file's state, to tell whether it is still as someone left it: a content hash, 'gone', or 'dir'. */
export function fileState(abs: string): string {
  let st: fs.Stats;
  try { st = fs.statSync(abs); } catch { return 'gone'; }
  if (st.isDirectory()) return 'dir';
  if (st.size > HASH_LIMIT) return `size:${st.size}:${Math.floor(st.mtimeMs)}`;
  try { return crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex'); } catch { return 'unreadable'; }
}

/** Whether `rel` is still as the run left it (`state`, from fileState). */
export function stillAsLeft(root: string, rel: string, state: string | undefined): boolean {
  return state !== undefined && fileState(path.join(root, rel)) === state;
}

/**
 * A run in this process is starting a command whose writes are not named
 * (shell, run_code). Returns the function to call when it ends.
 */
export function noteRunCommand(): () => void {
  if (!open.size) return () => undefined;
  const windows = [...open].map((rec) => {
    const w: [number, number] = [Date.now(), Infinity];
    rec.commands.push(w);
    return w;
  });
  return () => { const end = Date.now(); for (const w of windows) w[1] = end; };
}

/** File times are coarse on some filesystems (FAT: 2 s): a window is widened by this much each side. */
const MTIME_SLACK_MS = 2_000;

/**
 * Whether a change at `rel` (relative to `root`) belongs to a run that ran
 * these commands: a file modified inside one of their windows, or a file now
 * gone when any command ran (its time can't be read, and putting a removed
 * file back is the safe side).
 */
export function changedDuringCommands(root: string, rel: string, commands: Array<[number, number]>): boolean {
  if (!commands.length) return false;
  let mtime: number;
  try { mtime = fs.statSync(path.join(root, rel)).mtimeMs; } catch { return true; }
  return commands.some(([s, e]) => mtime >= s - MTIME_SLACK_MS && mtime <= e + MTIME_SLACK_MS);
}

/** A Cascade run started in this process: what open checkpoints keep from now on is its whole story. */
export function noteRunStarted(): void {
  for (const rec of open) rec.tracked = true;
}

/** A run in this process wrote, made or removed this file: kept with what it left there. */
export function noteRunWrote(abs: string): void {
  if (!open.size) return;
  const resolved = path.resolve(abs);
  let realAbs: string | undefined;
  let state: string | undefined;
  for (const rec of open) {
    const rel = inside(rec.root, resolved) ?? inside(rec.realRoot, (realAbs ??= real(resolved)));
    if (rel) rec.wrote.set(rel, (state ??= fileState(resolved)));
  }
}
