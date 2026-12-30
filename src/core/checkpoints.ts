// ─────────────────────────────────────────────
//  Cascade AI — Checkpoints: undo a run
// ─────────────────────────────────────────────
//
//  Before each run, and again after it, the project's files are recorded in
//  a git repository of Cascade's own, kept in the project's state folder,
//  outside the project. The project's own git, if it has one, is never
//  touched: no commit, no stash, no change to its index. `/undo` puts back
//  just the files the last run (or the last n) changed, as they were before
//  it, and removes the files it made. A file the person changed by hand after
//  the run is left alone and named, unless they ask for it anyway.
//
//  What the project's .gitignore leaves out (node_modules, build output…) is
//  not recorded, and so not put back either. A run whose checkpoint could not
//  be taken (no git, a folder too big to record in time) is not undoable, and
//  auto mode then asks about its changes as it did before.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { insideNestedRepo } from './permissions/risk.js';
import { openAuthorship, closeAuthorship, changedDuringCommands, stillAsLeft, type AuthorshipRecorder } from './checkpoints-authorship.js';

export interface Checkpoint {
  /** 1, 2, 3… in the order runs started. */
  n: number;
  /** What the run was asked, cut short. */
  label: string;
  /** When the run started (ISO). */
  at: string;
  /** The project as it was before the run. */
  before: string;
  /** …and after it, once it has ended. */
  after?: string;
  /** How many files the run changed, made or deleted, once it has ended. */
  changed?: number;
  /** Put back by /undo. */
  undone?: boolean;
  /** Put back by /undo except for files changed by hand since; /undo --force finishes it. */
  partial?: boolean;
  /**
   * What was in the project but left out of the snapshot when the run began
   * (files, and folders ending in /, the .gitignore excluded then). A run can
   * change the .gitignore: these were never recorded, whatever it says later.
   */
  ignored?: string[];
  /**
   * Those of them that nobody chose to leave out: they could not be read (a database in use, a folder
   * that is closed). A person has to hear of them, as a build may change them and /undo can't help then.
   */
  missed?: string[];
  /**
   * The files this run itself wrote, made or removed (project paths, with /),
   * as the run board recorded them (see checkpoints-authorship.ts). When
   * present, /undo touches only these: anything else that changed while the
   * run was going was another program's doing.
   */
  wrote?: string[];
  /**
   * Files that changed while one of the run's commands was running, but that
   * no tool of the run named: the run may have written them (a script's
   * output) or someone else may have (an editor's save meanwhile). Only time
   * says either, so /undo leaves them unless forced, and says which.
   */
  ambiguous?: string[];
  /** Files the run may have written that could not be read when it ended: /undo leaves them, and says so. */
  unread?: string[];
}

export interface UndoResult {
  /** The runs undone, newest first. */
  runs: Checkpoint[];
  /** Files put back as they were. */
  restored: string[];
  /** Files the runs made, now removed. */
  removed: string[];
  /** Files changed since the run by someone else, or that can't be read, so that nobody can tell: left as they are. */
  skipped: string[];
  /** Repositories nested in the project, which a checkpoint records only as a pointer: not touched. */
  nested?: string[];
  /** Files there before the run but left out of its snapshot (.gitignore then): not removed. */
  unrecorded?: string[];
  /** Runs whose end was never recorded (Cascade stopped mid-run): not undone unless forced. */
  incomplete?: Checkpoint[];
  /**
   * Files that changed while the run was going but that the run did not
   * write — another program working in the same folder: left as they are,
   * even with --force. Say "left N files another program changed".
   */
  foreign?: string[];
  /**
   * Files that changed while the run's own commands were running but that no
   * tool of the run named, so it can't be told who wrote them: left as they
   * are unless forced.
   */
  ambiguous?: string[];
}

/**
 * What a run in auto mode leaves unrecorded without anybody's choice, to be told as it begins: once
 * in a chat, and again when it is something else. With a file that is always in use it would be said
 * before every single message otherwise, and read by nobody.
 */
export class MissedNotice {
  private readonly told = new Map<string, string>();

  /** The files to tell of now, for this chat. Null where there are none, or they have been told. */
  of(chat: string, cp: Pick<Checkpoint, 'missed'> | null): string[] | null {
    const missed = [...(cp?.missed ?? [])].sort();
    const key = missed.join('\0');
    if (key === (this.told.get(chat) ?? '')) return null;
    if (key) this.told.set(chat, key); else this.told.delete(chat);
    return key ? missed : null;
  }

  forget(chat?: string): void { if (chat === undefined) this.told.clear(); else this.told.delete(chat); }
}

/** Whether a project path (with /) is one of these left-out paths, inside one, or a folder holding one. */
function among(rel: string, left: string[]): boolean {
  return left.some((e) => e === rel || e === `${rel}/` || (e.endsWith('/') && rel.startsWith(e)) || e.startsWith(`${rel}/`));
}

const KEEP = 50;
/** Folders that are never worth recording, whatever the project's .gitignore says. */
const ALWAYS_LEFT_OUT = ['node_modules/', '.venv/', 'venv/', '__pycache__/', '.next/', '.turbo/', '.cache/', '.gradle/', 'target/debug/', 'target/release/', '*.pyc', '.DS_Store', 'Thumbs.db'];

export class Checkpoints {
  private readonly gitDir: string;
  private readonly indexFile: string;
  private ready?: Promise<boolean>;
  /** What each open run (by checkpoint n) is writing, kept until its end. */
  private readonly authorship = new Map<number, AuthorshipRecorder>();
  /** Removing expired checkpoints and reclaiming their space, done in the background. */
  private upkeep: Promise<unknown> = Promise.resolve();

  /**
   * @param root the project folder
   * @param dir a folder of Cascade's own for it, outside the project (STATE.checkpoints)
   * @param timeoutMs how long recording may take before the run goes ahead without a checkpoint
   * @param retention how many checkpoints are kept, how often (in expired checkpoints) their
   *   space is reclaimed, and how old an unreferenced object must be to go (git's --prune)
   */
  constructor(
    private readonly root: string,
    private readonly dir: string,
    private readonly timeoutMs = 60_000,
    private readonly retention: { keep?: number; reclaimEvery?: number; pruneOlderThan?: string } = {},
  ) {
    this.gitDir = path.join(dir, 'repo.git');
    this.indexFile = path.join(dir, 'checkpoints.json');
  }

  private whyNot?: string;
  /**
   * Why the last run could not be recorded, to be said after "Cascade could not record this
   * folder:". Undefined where it was. Nobody can guess it from a run that asks about everything.
   */
  get problem(): string | undefined { return this.whyNot; }

  /** Every checkpoint, oldest first. */
  list(): Checkpoint[] {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.indexFile, 'utf8')) as unknown;
      return Array.isArray(parsed) ? (parsed as Checkpoint[]) : [];
    } catch { return []; }
  }

  /** Record the project before a run. Null when it can't be: the run is then not undoable. */
  async begin(label: string): Promise<Checkpoint | null> {
    if (!(await this.prepare())) return null;
    // Never while space is being reclaimed: a snapshot's objects are named by
    // no ref until it is done, and must not be taken for expired ones.
    await this.upkeep;
    // Kept from before the snapshot: nothing the run writes can come before it.
    const rec = openAuthorship(this.root);
    const missed: string[] = [];
    const before = await this.snapshot('before a run', missed, true).catch((e: unknown) => { this.whyNot = reasonOf(e); return null; });
    if (!before) { closeAuthorship(rec); return null; }
    this.whyNot = undefined;
    const all = this.list();
    // What the snapshot left out, as the rules are now: folders collapsed.
    const ignored = (await this.git(['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z']).catch(() => ''))
      .split('\0').filter(Boolean);
    // What could not be read is not in it either: a write to it asks, and /undo leaves it be.
    const unforeseen = missed.filter((p) => !ignored.includes(p));
    ignored.push(...unforeseen);
    const cp: Checkpoint = {
      n: (all.at(-1)?.n ?? 0) + 1, label: oneLine(label, 80), at: new Date().toISOString(), before,
      ...(ignored.length ? { ignored } : {}),
      ...(unforeseen.length ? { missed: unforeseen } : {}),
    };
    await this.git(['update-ref', `refs/cascade/${cp.n}`, before]);
    this.save([...all, cp]);
    const stale = this.authorship.get(cp.n);
    if (stale) closeAuthorship(stale);
    this.authorship.set(cp.n, rec);
    return cp;
  }

  /** Record the project after the run that `begin` returned `cp` for. */
  async end(cp: Checkpoint): Promise<Checkpoint> {
    await this.upkeep;
    const rec = this.authorship.get(cp.n);
    this.authorship.delete(cp.n);
    const authored = rec ? closeAuthorship(rec) : null;
    const missed: string[] = [];
    const after = await this.snapshot('after a run', missed).catch(() => null);
    if (!after) return cp;
    // With the run's own writes known, it changed only those; the rest of the
    // difference is another program's — unless one of the run's own commands
    // (a script, a test) was running when it changed. A file the run wrote
    // that is no longer as the run left it (an editor saved over it before the
    // run ended) is another program's too: /undo would put the pre-run file
    // over that person's change.
    const all = await this.diff(cp.before, after);
    let wrote: string[] | undefined;
    let ambiguous: string[] | undefined;
    if (authored?.tracked) {
      // A file the run wrote is the run's while it is still as the run left
      // it, and only then: a command running at the same moment does not make
      // someone else's save the run's (a command that names the file it writes
      // updates the record itself, through the board). A file no tool of the
      // run named but that changed during one of its commands has only time
      // for evidence: kept apart, out of a plain /undo.
      const own: string[] = [];
      const unsure: string[] = [];
      for (const [, p] of all) {
        if (p in authored.states) { if (stillAsLeft(this.root, p, authored.states[p])) own.push(p); }
        else if (changedDuringCommands(this.root, p, authored.commands)) unsure.push(p);
      }
      wrote = own.sort();
      ambiguous = unsure.sort();
    }
    const counted = wrote ? new Set([...wrote, ...(ambiguous ?? [])]) : null;
    const changed = all.filter(([, p]) => !counted || counted.has(p)).length;
    await this.git(['update-ref', `refs/cascade/${cp.n}-after`, after]).catch(() => undefined);
    // What the run may have written but can't be read now: the snapshot does not say what it left there, so
    // /undo can't put it back by itself, and has to say that. Not a file it had nothing to do with.
    const unread = missed.filter((p) => !(cp.ignored ?? []).includes(p)
      && (!authored?.tracked || p in authored.states || changedDuringCommands(this.root, p, authored.commands)));
    const done: Checkpoint = { ...cp, after, changed, ...(unread.length ? { unread } : {}), ...(wrote ? { wrote } : {}), ...(ambiguous?.length ? { ambiguous } : {}) };
    this.save(this.list().map((c) => (c.n === cp.n ? done : c)));
    return done;
  }

  /**
   * Whether a checkpoint records every one of these files (absolute paths):
   * none outside the project, none the project's .gitignore (or the
   * folders always left out) excludes. False when it can't tell.
   */
  async covers(paths: string[]): Promise<boolean> {
    if (!(await this.prepare())) return false;
    // Judged where a write would really land: a symlink in the project to a
    // file outside it is recorded as the link, and the file it points to is
    // not (Codex: `printf x > linked.txt` overwrote an outside file).
    const root = realPath(path.resolve(this.root));
    const real = paths.map((p) => realPath(path.resolve(this.root, p)));
    const rel = real.map((p) => path.relative(root, p));
    if (rel.some((r) => !r || r === '..' || r.startsWith(`..${path.sep}`) || path.isAbsolute(r))) return false;
    // A repository nested in the project (a submodule, a clone) is recorded
    // only as a pointer to its commit: its files, and work not committed
    // there, are not in the checkpoint.
    if (real.some((p) => insideNestedRepo(p, root) || (isDir(p) && hasNestedRepo(p)))) return false;
    // The project's own .git is never recorded (git keeps it out of any
    // snapshot), so a write to its config or refs could not be put back.
    if (rel.some((r) => r.split(path.sep).includes('.git'))) return false;
    // Nor a file left out when the run began: a run that removes its
    // .gitignore line first would otherwise find it "covered", though its
    // contents then were never recorded.
    const left = this.list().at(-1)?.ignored ?? [];
    if (left.length && rel.some((r) => among(r.split(path.sep).join('/'), left))) return false;
    try {
      // Exit 0 names the ignored ones; exit 1 means none is.
      const ignored = await this.git(['check-ignore', '-z', '--stdin'], rel.join('\0'), [0, 1]);
      if (ignored.replace(/\0/g, '') !== '') return false;
      // A folder is covered only if nothing in it is left out: `cp a.txt
      // dest/` writes into it, and a file there the .gitignore names would be
      // overwritten with nothing to put it back.
      const folders = rel.filter((r, i) => { try { return fs.statSync(real[i]!).isDirectory(); } catch { return false; } });
      if (folders.length) {
        const inside = await this.git(['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z', '--', ...folders]);
        if (inside.replace(/\0/g, '') !== '') return false;
      }
      return true;
    } catch {
      return false;
    }
  }

  /** The nested repositories' pointers (gitlinks) a snapshot holds: one listing of it, its paths only. */
  private async gitlinks(rev: string): Promise<string[]> {
    const out = await this.git(['ls-tree', '-r', '-z', '--full-tree', rev]).catch(() => '');
    return out.split('\0').filter((e) => e.startsWith('160000 ')).map((e) => e.slice(e.indexOf('\t') + 1));
  }

  /** The files a run changed, made or deleted: [status, path], status A (made), D (deleted) or M. */
  async changedBy(cp: Checkpoint): Promise<Array<[string, string]>> {
    const after = cp.after ?? (await this.snapshot('now', []));
    return this.diff(cp.before, after);
  }

  /**
   * Put back what the last `count` runs not yet undone changed. A file
   * changed again since by someone else is left as it is (`skipped`), unless
   * `force`. Taken back as a whole: the state before it is recorded first.
   */
  async undo(count = 1, force = false): Promise<UndoResult> {
    if (!(await this.prepare())) throw new Error('Checkpoints need git, and git could not be run here.');
    await this.upkeep;
    const all = this.list();
    const runs = all.filter((c) => !c.undone).slice(-Math.max(1, count)).reverse();
    if (!runs.length) return { runs: [], restored: [], removed: [], skipped: [] };
    // A run whose end was never recorded (Cascade stopped, or the last
    // snapshot failed): which changes since are its own, and which were made
    // by hand later, can't be told. Only when forced.
    const incomplete = runs.filter((r) => !r.after);
    if (incomplete.length && !force) return { runs: [], restored: [], removed: [], skipped: [], incomplete };
    // Files that can't be read now: whether somebody changed them since can't be told, so they are left as they are.
    const locked: string[] = [];
    const now = await this.snapshot('before /undo', locked);
    // Each path the runs touched: what it was before the FIRST of them that
    // changed it, and what the last of them left it as. A file made by hand
    // between two runs and then edited by the later one goes back to the
    // hand-made version, not away with the earlier run's snapshot.
    //
    // Only what each run itself wrote, when that is known: a file another
    // program made or changed in the same folder while the run was going is
    // in the difference too, and is not the run's to take back.
    const touched = new Map<string, { source: string; leftBy: string }>();
    const foreign = new Set<string>();
    const ambiguous = new Set<string>();
    const left = new Set<string>();
    for (const run of [...runs].reverse()) {
      const own = run.wrote ? new Set(run.wrote) : null;
      // Only time says who wrote these: taken back when forced, else left and listed.
      const unsure = new Set(run.ambiguous ?? []);
      for (const [, p] of await this.diff(run.before, run.after ?? now)) {
        if (own && !own.has(p) && !(force && unsure.has(p))) {
          if (!touched.has(p)) (unsure.has(p) ? ambiguous : foreign).add(p);
          continue;
        }
        foreign.delete(p);
        ambiguous.delete(p);
        touched.set(p, { source: touched.get(p)?.source ?? run.before, leftBy: run.after ?? now });
      }
      // What couldn't be read when the run ended: what the run left there, and what was changed since, can't be
      // told apart. Left while it differs, and put back when forced, like any other file changed again since.
      for (const u of run.unread ?? []) {
        if (among(u, locked)) { left.add(u); continue; }
        for (const [status, p] of await this.diff(run.before, now, [u])) {
          // Made in a folder that was closed to us: by the run, or by anyone.
          if (status === 'A' && u.endsWith('/')) foreign.add(p);
          else if (!force) left.add(p);
          else touched.set(p, { source: touched.get(p)?.source ?? run.before, leftBy: now });
        }
      }
    }
    const skipped: string[] = [...left];
    const bySource = new Map<string, string[]>();
    const kept: Array<[string, string]> = [];
    // A nested repository is recorded as a pointer, not its files: putting
    // "it" back would give an empty folder. Left as it is, and said so.
    const links = new Set<string>();
    for (const rev of [...runs.map((r) => r.before), now]) for (const l of await this.gitlinks(rev)) links.add(l);
    const nested = [...touched.keys()].filter((p) => links.has(p));
    for (const [p, { source, leftBy }] of touched) {
      if (nested.includes(p) || skipped.includes(p)) continue;
      if (among(p, locked)) { skipped.push(p); continue; }
      if (!force && leftBy !== now && !(await this.same(leftBy, now, p))) { skipped.push(p); continue; }
      kept.push([p, source]);
    }
    // A path inside, or around, one left alone is left alone too: putting
    // back a/original.txt would turn the file `a` edited since into a folder.
    const related = (p: string, s: string) => p.startsWith(`${s}/`) || s.startsWith(`${p}/`);
    for (const [p, source] of kept) {
      if (skipped.some((s) => related(p, s))) { skipped.push(p); continue; }
      bySource.set(source, [...(bySource.get(source) ?? []), p]);
    }
    const restored: string[] = [];
    const removed: string[] = [];
    const unrecorded: string[] = [];
    const never = [...new Set(runs.flatMap((r) => r.ignored ?? []))];
    // A folder about to be replaced (by the file it was before, or removed as
    // made by the run) may hold files the checkpoint never recorded, made
    // since and left out by .gitignore: those would go with it. Left alone,
    // unless forced.
    if (!force) {
      for (const [source, paths] of [...bySource]) {
        const held: string[] = [];
        for (const p of paths) {
          if (!isDir(path.join(this.root, p))) continue;
          const inside = await this.git(['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z', '--', p]).catch(() => 'x');
          if (inside.replace(/\0/g, '') !== '') held.push(p);
        }
        if (!held.length) continue;
        const related = (p: string) => held.some((h) => p === h || p.startsWith(`${h}/`) || h.startsWith(`${p}/`));
        skipped.push(...paths.filter(related));
        bySource.set(source, paths.filter((p) => !related(p)));
      }
    }
    for (const [source, paths] of bySource) {
      if (!paths.length) continue;
      const status = new Map((await this.diff(source, now, paths)).map(([s, p]) => [p, s]));
      const back = paths.filter((p) => status.has(p) && status.get(p) !== 'A');
      if (back.length) await this.git(['restore', `--source=${source}`, '--worktree', '--pathspec-from-file=-', '--pathspec-file-nul'], back.join('\0'));
      restored.push(...back);
      for (const p of paths.filter((x) => status.get(x) === 'A')) {
        // Not in the snapshot only because the .gitignore left it out then:
        // it was there before the run, so it stays.
        if (among(p, never)) { unrecorded.push(p); continue; }
        this.removeFile(p);
        removed.push(p);
      }
    }
    // With files left alone, the runs stay open: /undo --force can still
    // put those back, as the reply says it can.
    const done = new Set(runs.map((r) => r.n));
    // Partly undone while something it may have changed was left (a conflict, or
    // a file only time ties to it): /undo --force can still take that back.
    const leftSome = skipped.length > 0 || ambiguous.size > 0;
    this.save(all.map((c) => (!done.has(c.n) ? c : leftSome ? { ...c, partial: true } : { ...c, undone: true, partial: false })));
    return {
      runs, restored, removed, skipped,
      ...(nested.length ? { nested } : {}),
      ...(unrecorded.length ? { unrecorded } : {}),
      ...(foreign.size ? { foreign: [...foreign].sort() } : {}),
      ...(ambiguous.size ? { ambiguous: [...ambiguous].sort() } : {}),
    };
  }

  // ── git ─────────────────────────────────────

  private prepare(): Promise<boolean> {
    this.ready ??= (async () => {
      const home = path.resolve(os.homedir());
      const root = path.resolve(this.root);
      // The home folder or a drive's root would take too long to record and
      // is rarely what a run works in: no checkpoints there.
      if (root === home || root === path.parse(root).root) {
        this.whyNot = `it is ${root === home ? 'your home folder' : 'a whole drive'}, which is too large. Open the folder of your project instead`;
        return false;
      }
      try {
        fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
        if (!fs.existsSync(path.join(this.gitDir, 'HEAD'))) {
          await this.git(['init', '--quiet']);
        }
        fs.mkdirSync(path.join(this.gitDir, 'info'), { recursive: true });
        fs.writeFileSync(path.join(this.gitDir, 'info', 'exclude'), `${ALWAYS_LEFT_OUT.join('\n')}\n`);
        // Files are kept byte for byte: the project's .gitattributes (text=auto,
        // eol, filters) would otherwise turn CRLF into LF on the way in, and
        // /undo would give back a different file. info/attributes wins over it.
        fs.writeFileSync(path.join(this.gitDir, 'info', 'attributes'), '* -text -eol -filter -ident -working-tree-encoding\n');
        fs.writeFileSync(path.join(this.dir, 'gitconfig'), '');
        return true;
      } catch (e) { this.whyNot = reasonOf(e); return false; }
    })();
    return this.ready;
  }

  /**
   * A commit of the project as it is now. A file that can't be read (a database in use on
   * Windows, a new repository without a commit) does not keep the others from being
   * recorded: git goes on past it, and says so with exit code 1. Taken for a failure, that
   * left the whole run without a checkpoint, and auto mode asked about everything.
   *
   * What was missed is added to `missed`, and every caller has to heed it: the commit holds
   * such a file as it was the last time, which is not what is there. With `without`, it does
   * not hold it at all.
   */
  private async snapshot(message: string, missed: string[], without = false): Promise<string> {
    let whole = true;
    let said = '';
    await this.git(['add', '--all', '--ignore-errors', '.'], undefined, [0, 1], (code, err) => { whole = code === 0; said = err; });
    // A folder that can't be opened is passed over with a warning alone, exit code 0 as well, and is in none
    // of git's lists: what was in it before the run would be taken for made by it. (In English: see LC_ALL.)
    const closed = [...said.matchAll(/could not open directory '(.+?)\/?':/g)].map((m) => `${m[1]}/`);
    if (!whole || closed.length) {
      const list = async (...what: string[]) => (await this.git(['ls-files', ...what, '-z'])).split('\0').filter(Boolean);
      const stale = await list('--modified');
      const never = await list('--others', '--exclude-standard');
      if (without && stale.length) await this.git(['update-index', '--force-remove', '-z', '--stdin'], stale.join('\0'));
      missed.push(...new Set([...closed, ...stale, ...never]));
    }
    const tree = (await this.git(['write-tree'])).trim();
    return (await this.git(['commit-tree', tree, '-m', message])).trim();
  }

  /** [status, path] for each file that differs between two snapshots, renames as a delete and a make. */
  private async diff(from: string, to: string, paths?: string[]): Promise<Array<[string, string]>> {
    // diff takes no pathspec file: the paths go on the command line, a few
    // hundred at a time (Windows caps a command line at 32k characters).
    const batches = paths ? chunk(paths, 200) : [undefined];
    const rows: Array<[string, string]> = [];
    for (const batch of batches) {
      if (batch && !batch.length) continue;
      const out = await this.git(['diff', '--name-status', '--no-renames', '-z', from, to, ...(batch ? ['--', ...batch] : [])]);
      const parts = out.split('\0').filter(Boolean);
      for (let i = 0; i + 1 < parts.length; i += 2) rows.push([parts[i]![0]!, parts[i + 1]!]);
    }
    return rows;
  }

  private async same(a: string, b: string, p: string): Promise<boolean> {
    return (await this.diff(a, b, [p])).length === 0;
  }

  private removeFile(rel: string): void {
    const abs = path.resolve(this.root, rel);
    if (!abs.startsWith(path.resolve(this.root) + path.sep)) return;
    try { fs.rmSync(abs, { force: true }); } catch { return; }
    // Folders the run made that are now empty go too.
    let dir = path.dirname(abs);
    while (dir.startsWith(path.resolve(this.root) + path.sep)) {
      try { fs.rmdirSync(dir); } catch { break; }
      dir = path.dirname(dir);
    }
  }

  /** Settles once expired checkpoints are removed and their space reclaimed. */
  idle(): Promise<void> {
    return this.upkeep.then(() => undefined);
  }

  private save(list: Checkpoint[]): void {
    const keep = this.retention.keep ?? KEEP;
    const kept = list.slice(-keep);
    const expired = list.slice(0, -keep);
    if (expired.length) {
      const every = this.retention.reclaimEvery ?? 10;
      this.upkeep = this.upkeep.then(async () => {
        for (const old of expired) {
          await this.git(['update-ref', '-d', `refs/cascade/${old.n}`]).catch(() => undefined);
          await this.git(['update-ref', '-d', `refs/cascade/${old.n}-after`]).catch(() => undefined);
        }
        // Every so often, the files only expired checkpoints held go too, or
        // the store would grow for as long as the project is worked on. Only
        // objects older than an hour: one a snapshot being taken right now has
        // just written, and no ref names yet, is kept.
        if (expired.some((old) => old.n % every === 0)) {
          await this.git(['gc', '--quiet', `--prune=${this.retention.pruneOlderThan ?? '1.hour.ago'}`]).catch(() => undefined);
        }
      }).catch(() => undefined);
    }
    const tmp = `${this.indexFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(kept, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.indexFile);
  }

  private git(args: string[], input?: string, okCodes: number[] = [0], ended?: (code: number, err: string) => void): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = spawn('git', [
        '-c', 'core.autocrlf=false', '-c', 'core.safecrlf=false', '-c', 'core.fsmonitor=false',
        '-c', 'core.quotepath=false', '-c', 'commit.gpgsign=false', '-c', 'core.longpaths=true', '-c', 'gc.autoDetach=false',
        ...args,
      ], {
        cwd: this.root,
        windowsHide: true,
        // stdin only for a command given input: git that exits without
        // reading it made the write fail with EPIPE, an error nobody caught.
        stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
        env: {
          ...process.env,
          GIT_DIR: this.gitDir,
          GIT_WORK_TREE: this.root,
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_CONFIG_GLOBAL: path.join(this.dir, 'gitconfig'),
          GIT_AUTHOR_NAME: 'Cascade', GIT_AUTHOR_EMAIL: 'checkpoints@cascade.local',
          GIT_COMMITTER_NAME: 'Cascade', GIT_COMMITTER_EMAIL: 'checkpoints@cascade.local',
          LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0',
          // A path is a path, never a pattern: a file named `*.ts` is that file.
          // Not for check-ignore, which refuses it and reads plain paths anyway.
          ...(args[0] === 'check-ignore' ? {} : { GIT_LITERAL_PATHSPECS: '1' }),
        },
      });
      const out: Buffer[] = [];
      const err: Buffer[] = [];
      child.stdout?.on('data', (c: Buffer) => out.push(c));
      child.stderr?.on('data', (c: Buffer) => err.push(c));
      const timer = setTimeout(() => { child.kill(); reject(new Error(`git ${args[0]} took longer than ${this.timeoutMs / 1000}s`)); }, this.timeoutMs);
      child.on('error', (e) => { clearTimeout(timer); reject(e); });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (code !== null) ended?.(code, Buffer.concat(err).toString('utf8'));
        if (okCodes.includes(code ?? -1)) resolve(Buffer.concat(out).toString('utf8'));
        else reject(new Error(`git ${args[0]} failed: ${Buffer.concat(err).toString('utf8').trim().slice(0, 300)}`));
      });
      if (child.stdin) {
        child.stdin.on('error', () => { /* git exited first; its exit code says what happened */ });
        child.stdin.end(input);
      }
    });
  }
}

/** What kept git from recording, in words for the person. */
function reasonOf(e: unknown): string {
  const text = e instanceof Error ? e.message : String(e);
  if ((e as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') return 'Git was not found on this computer. Install it from git-scm.com and start Cascade again';
  if (/took longer than/.test(text)) return 'it took longer than a minute. A .gitignore that leaves out large folders helps';
  return oneLine(text, 200);
}

function isDir(p: string): boolean {
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
}

/** Whether a folder holds a repository of its own anywhere inside it (bounded: it stops at the first). */
function hasNestedRepo(dir: string): boolean {
  const stack = [dir];
  let seen = 0;
  while (stack.length && seen < 5000) {
    const d = stack.pop()!;
    seen += 1;
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (e.name === '.git') return true;
      if (e.isDirectory() && e.name !== 'node_modules') stack.push(path.join(d, e.name));
    }
  }
  return false;
}

/**
 * Where a path really is: through every symlink on the way, its own last
 * one included. A path not made yet is resolved through the nearest folder
 * on the way that does exist.
 */
function realPath(p: string): string {
  try { return fs.realpathSync.native(p); } catch { /* not there yet */ }
  const parent = path.dirname(p);
  return parent === p ? p : path.join(realPath(parent), path.basename(p));
}

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

function oneLine(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}
