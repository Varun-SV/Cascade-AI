// ─────────────────────────────────────────────
//  Cascade AI — Where a project's state is kept
// ─────────────────────────────────────────────
//
//  What Cascade keeps about a project — its settings, sessions, audit trail,
//  world state, code index, run checkpoints, the record of what local-only
//  subtasks wrote, and their private outputs — lives outside the project, in
//  a folder of its own under the machine-global one:
//
//    ~/.cascade-ai/projects/<folder name>-<hash of its real path>/
//
//  It used to live in the project's own `.cascade/`, where every tool and
//  command working in the project had to be kept away from it, where it
//  could be committed by accident, and where a local-only subtask's outputs
//  sat beside everything else. The project keeps only what is meant to be
//  shared: `.cascadeignore` and `CASCADE.md`. Provider keys are not kept per
//  project at all: they live in `~/.cascade-ai/credentials.json`.
//
//  A host that must not write the machine-global folder — the hosted server,
//  whose workspaces are tenants' scratch folders — names the state folder for
//  a workspace itself (`useProjectStateDir`).

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { GLOBAL_CONFIG_DIR } from '../constants.js';
import { loadGlobalCredentials, renameProjectCredentials } from './global-credentials.js';
import { takeHeldProviders } from './held-providers.js';
import { cleanImportedConfig, turnOffScheduledTasks } from './imported-state.js';
import { isWithin, realPathOf } from '../utils/real-path.js';
import { withLock } from '../utils/file-lock.js';
import { syncDirectory } from '../utils/sync-directory.js';

/** The folder a project kept its state in before; moved out on first use (`projectStateDir`). */
export const LEGACY_STATE_DIR = '.cascade';

/** Where the machine-global folder is: `CASCADE_GLOBAL_DIR` when set (tests, portable installs), else `~/.cascade-ai`. */
export function globalDir(): string {
  const override = process.env['CASCADE_GLOBAL_DIR'];
  return override ? path.resolve(override) : path.join(os.homedir(), GLOBAL_CONFIG_DIR);
}

const named = new Map<string, string>();
/** How many of a host's runs hold each named workspace: the last to end forgets it. */
const holds = new Map<string, number>();
const prepared = new Set<string>();
const movedIn = new Map<string, string[]>();
const releasedHooks = new Set<(root: string) => void>();

/** The workspace's real path, the key its state is found by. */
function realRoot(workspacePath: string): string {
  try { return fs.realpathSync.native(workspacePath); } catch { return path.resolve(workspacePath); }
}

/**
 * Keep this workspace's state in `dir` rather than under the global folder —
 * for a host that must not write there. Applies to this process until the
 * function returned is called, once for each call here: a host calls it
 * when a run ends, so what the process keeps for each workspace follows the
 * runs in progress, not every tenant that ever ran.
 */
export function useProjectStateDir(workspacePath: string, dir: string): () => void {
  // Apart from the workspace, either way: inside it, its tools would read
  // the state folder, which holds what only a local-only subtask may see;
  // around it, the whole workspace would be taken for state and hidden.
  // Judged, and kept, by where it will be: a folder not made yet through
  // its nearest one there is, whose symlinked parent could lead into the
  // workspace, where making it would then put it.
  const root = realRoot(workspacePath);
  const at = realPathOf(path.resolve(dir));
  if (isWithin(at, root) || isWithin(root, at)) {
    throw new Error(`A project's state folder must be apart from it: ${dir} and ${workspacePath} overlap.`);
  }
  // One folder per workspace while any run holds it. A second run naming
  // another would take the first's lazy look-ups with it — its private
  // outputs and gate files landing in the second's folder — and releasing
  // either could not put the first one back.
  const held = named.get(root);
  if (held !== undefined && held !== at) {
    throw new Error(`This project's state is already kept in ${held} by a run in progress; it cannot also be kept in ${dir}.`);
  }
  named.set(root, at);
  holds.set(root, (holds.get(root) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const left = (holds.get(root) ?? 1) - 1;
    if (left > 0) {
      holds.set(root, left);
      return;
    }
    holds.delete(root);
    const state = named.get(root);
    named.delete(root);
    if (state) {
      prepared.delete(state);
      movedIn.delete(state);
    }
    for (const hook of releasedHooks) hook(root);
  };
}

/** Called with a workspace's real path when a host's last run there ends — for what is kept per workspace elsewhere. */
export function onProjectReleased(hook: (root: string) => void): void {
  releasedHooks.add(hook);
}

/**
 * The folder this workspace's state is kept in. The first time a process
 * asks, it is made — readable by this user alone, as are the folders above it
 * under the global one — and a legacy `.cascade/` is moved into it, so
 * whichever part of Cascade opens it first finds what was there before.
 */
export function projectStateDir(workspacePath: string): string {
  const root = realRoot(workspacePath);
  const chosen = named.get(root);
  let dir = chosen;
  if (!dir) {
    const hash = crypto.createHash('sha256').update(root).digest('hex').slice(0, 12);
    const slug = path.basename(root).replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[.-]+/, '').slice(0, 40) || 'project';
    dir = path.join(globalDir(), 'projects', `${slug}-${hash}`);
  }
  if (!prepared.has(dir)) {
    prepared.add(dir);
    try {
      if (!chosen) {
        makePrivate([globalDir(), path.join(globalDir(), 'projects')]);
        if (!fs.existsSync(dir)) followMove(root, dir);
      }
      // Repair owner-owned unusable modes before any identity reads.
      makePrivate([dir]);
      if (!chosen) setAsideForNewFolder(root, dir);
      // Establish provenance before a partial migration can populate state.
      if (!chosen) recordIdentity(root, dir);
      movedIn.set(dir, moveLegacyState(workspacePath, dir));
      if (!chosen) {
        moveOwnKeys(dir);
      }
    } catch (err) {
      // Preparation establishes provenance and privacy. Any incomplete
      // step must prevent direct state readers from opening old history.
      prepared.delete(dir);
      throw err;
    }
  }
  return dir;
}

/** What each state folder was made for: its project's path, and what that folder is on disk. */
const IDENTITY_FILE = 'project.json';

interface ProjectIdentity {
  path: string; dev: string; ino: string; born: string;
  /** The state folder's name before the project moved, while its own keys are still filed under it. */
  keysFrom?: string;
}

/** The folder's identity on disk: device and inode, which a rename or `mv` on one disk keeps, and when it was made. */
function identityOf(root: string): Omit<ProjectIdentity, 'path'> | undefined {
  try {
    const st = fs.statSync(root, { bigint: true });
    return { dev: String(st.dev), ino: String(st.ino), born: String(st.birthtimeNs) };
  } catch {
    return undefined;
  }
}

function readIdentity(dir: string): ProjectIdentity | undefined {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(dir, IDENTITY_FILE), 'utf-8')) as Partial<ProjectIdentity>;
    return typeof parsed.path === 'string' && typeof parsed.dev === 'string' && typeof parsed.ino === 'string'
      ? { path: parsed.path, dev: parsed.dev, ino: parsed.ino, born: String(parsed.born ?? '0'), ...(typeof parsed.keysFrom === 'string' ? { keysFrom: parsed.keysFrom } : {}) }
      : undefined;
  } catch {
    return undefined;
  }
}

function sameFolder(a: Omit<ProjectIdentity, 'path'>, b: Omit<ProjectIdentity, 'path'>): boolean {
  // An inode is reused once its folder is gone: when it was made tells a new
  // folder from the old one, where the filesystem keeps that.
  return a.dev === b.dev && a.ino === b.ino && (a.born === '0' || b.born === '0' || a.born === b.born);
}

/** Why a workspace folder can't be used, in a person's words; null when it is a folder that exists. */
export function missingWorkspaceReason(root: string): string | null {
  try {
    return fs.statSync(root).isDirectory() ? null : `Workspace folder ${root} does not exist: that path is a file, not a folder.`;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return code === 'ENOENT' || code === 'ENOTDIR' ? `Workspace folder ${root} does not exist.` : null;
  }
}

function recordIdentity(root: string, dir: string, keysFrom?: string): void {
  const now = identityOf(root);
  // A folder that isn't there is said in those words, not as a failure to identify it.
  if (!now) throw new StateIdentityError(missingWorkspaceReason(root) ?? `Could not establish the project identity of ${root}, so its state was not opened.`);
  const was = readIdentity(dir);
  const pending = keysFrom ?? was?.keysFrom;
  if (was && was.path === root && sameFolder(was, now) && was.keysFrom === pending) {
    syncDirectory(dir);
    return;
  }
  try {
    writeJsonAtomic(path.join(dir, IDENTITY_FILE), { path: root, ...now, ...(pending ? { keysFrom: pending } : {}) });
  } catch (err) {
    throw new StateIdentityError(`Could not save the project identity in ${dir} (${(err as Error).message}), so its state was not opened.`);
  }
}

/** A failed or interrupted update leaves the previous complete record in place. */
function writeJsonAtomic(file: string, value: unknown): void {
  const tmp = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600, flag: 'wx', flush: true });
    fs.renameSync(tmp, file);
    syncDirectory(path.dirname(file));
  } finally {
    try { fs.rmSync(tmp, { force: true }); } catch { /* preserve the write error */ }
  }
}

/**
 * What stays with a path when another folder takes its place: the settings —
 * the config and its local-only rules, the record of what local-only
 * subtasks wrote (which errs towards keeping a same-named file local-only),
 * the project's own keys (filed under the folder's name) and the like. The
 * rest is what the old project did and knew — sessions, world state, the
 * audit trail, the code index, run checkpoints, private outputs — and would
 * surface in an unrelated one: it is set aside.
 */
function keptForANewFolder(): Set<string> {
  return new Set([STATE.config, STATE.heldProviders, STATE.privacyDerived, STATE.deadModels, STATE.dashboardSecret, STATE.gate, IDENTITY_FILE]);
}

/**
 * The folder at this path is not the one its state was made for — deleted,
 * and another made or cloned in its place: what the old one did and knew is
 * moved beside the state folder, with a notice of where.
 */
function setAsideForNewFolder(root: string, dir: string): void {
  const was = readIdentity(dir);
  const now = identityOf(root);
  if (!was) {
    let entries: string[];
    try { entries = fs.readdirSync(dir); } catch (err) {
      throw new StateIdentityError(`Could not verify the project identity in ${dir} (${(err as Error).message}). Restore its project.json before opening this state.`);
    }
    // An empty initial directory (or settings alone) holds no earlier
    // project's history. Existing invalid metadata is never overwritten.
    const temps = entries.filter((name) => /^project\.json\.\d+\.[0-9a-f-]{36}\.tmp$/.test(name)
      && fs.lstatSync(path.join(dir, name)).isFile());
    if (entries.includes(IDENTITY_FILE) || entries.some((name) => !keptForANewFolder().has(name) && !temps.includes(name))) {
      // Older versions imported entries before recording identity. Their
      // unfinished source can be resumed, but cannot prove the destination
      // belongs to this folder: preserve its unverified history separately.
      const legacy = path.join(root, LEGACY_STATE_DIR);
      const legacyDir = fs.lstatSync(legacy, { throwIfNoEntry: false });
      if (!entries.includes(IDENTITY_FILE) && legacyDir?.isDirectory() && fs.readdirSync(legacy).length) {
        const aside = `${dir}.before-unverified-${crypto.randomUUID()}`;
        makePrivate([aside]);
        for (const name of entries.filter((entry) => !keptForANewFolder().has(entry))) {
          moveEntry(path.join(dir, name), path.join(aside, name));
        }
        syncDirectory(aside); syncDirectory(dir);
        notices.set(dir, [...(notices.get(dir) ?? []), `Earlier history had no project identity and was preserved unverified in ${aside}. Cascade resumes the remaining legacy migration without adopting that history; recover it from there only after confirming it belongs to this project.`]);
        return;
      }
      throw new StateIdentityError(`The project identity in ${dir} is missing, invalid or unreadable. Restore its project.json, or move this state folder aside before opening the project; its earlier history was not adopted.`);
    }
    // Only settings and initial identity temps: no earlier history can be
    // adopted. Discard the interrupted write and establish identity afresh.
    for (const name of temps) fs.rmSync(path.join(dir, name));
    if (temps.length) syncDirectory(dir);
    return;
  }
  if (!now) throw new StateIdentityError(`Could not verify the project identity of ${root}, so its state was not opened.`);
  if (was.path !== root) return;
  // By inode and when it was made, not the device: a remount can change that.
  if (was.ino === now.ino && (was.born === '0' || now.born === '0' || was.born === now.born)) return;
  const kept = keptForANewFolder();
  const entries = fs.readdirSync(dir).filter((name) => !kept.has(name));
  if (entries.length === 0) return;
  const aside = `${dir}.before-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  fs.mkdirSync(aside, { recursive: true, mode: 0o700 });
  for (const name of entries) moveEntry(path.join(dir, name), path.join(aside, name));
  notices.set(dir, [...(notices.get(dir) ?? []), `The folder at ${root} is not the one Cascade's state for it was made for. Its settings, local-only rules and own keys carry over; what the earlier project did and knew — sessions, world state, the audit trail, the code index, run checkpoints, private outputs — was set aside in ${aside}.`]);
}

/**
 * A moved project's own keys, filed under its state folder's old name, are
 * filed under the new one — tried again each time the project is opened
 * until the credential store takes the change.
 */
function moveOwnKeys(dir: string): void {
  const record = readIdentity(dir);
  if (!record?.keysFrom) return;
  try {
    renameProjectCredentials(globalDir(), record.keysFrom, path.basename(dir));
  } catch (err) {
    notices.set(dir, [...(notices.get(dir) ?? []), `Cascade could not yet file this project's own provider keys under its new name (${err instanceof Error ? err.message : String(err)}); it tries again each time the project is opened, and until then the machine-wide keys are used.`]);
    return;
  }
  const { keysFrom: _done, ...rest } = record;
  writeJsonAtomic(path.join(dir, IDENTITY_FILE), rest);
}

/**
 * A project renamed or moved on its disk is still the same folder, and its
 * state follows it: the state folder made for a path that no longer holds
 * that folder, and whose folder this is, is renamed for the new path — its
 * own keys with it. A copy, or a move to another disk, is a new folder and
 * starts afresh; when state for a project of the same name is left without
 * its project, a notice says where.
 */
function followMove(root: string, dir: string): void {
  const now = identityOf(root);
  if (!now) return;
  const projects = path.dirname(dir);
  // What can't be looked through, or moved, stops here rather than leave
  // the state behind: the folder made in its place would be found on every
  // later open, and the move never tried again.
  const stuck = (what: string, err: unknown) => new MovedStateNotFollowedError(
    `Cascade could not ${what} (${(err as Error).message}), so it did not start this project with fresh state. Fix that and open it again.`,
  );
  let names: string[];
  try {
    names = fs.readdirSync(projects);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw stuck(`look in ${projects} for this project's state from before it moved`, err);
  }
  const orphans: string[] = [];
  for (const name of names) {
    const other = path.join(projects, name);
    try {
      fs.accessSync(path.join(other, IDENTITY_FILE), fs.constants.R_OK);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw stuck(`read ${path.join(other, IDENTITY_FILE)} to tell whether it is this project's state from before it moved`, err);
    }
    const was = readIdentity(other);
    if (!was || was.path === root) continue;
    const there = identityOf(was.path);
    if (there && sameFolder(there, was)) continue; // still where it was
    if (sameFolder(was, now)) {
      try {
        fs.renameSync(other, dir);
      } catch (err) {
        throw stuck(`move this project's state from ${other}, where it was before the project moved, to ${dir}`, err);
      }
      // Its own keys follow once it is recorded where it is (moveOwnKeys).
      recordIdentity(root, dir, name);
      notices.set(dir, [...(notices.get(dir) ?? []), `Cascade found this project's state from ${was.path}, where it was before it moved, and uses it here.`]);
      return;
    }
    if (path.basename(was.path) === path.basename(root)) orphans.push(`${was.path} (${other})`);
  }
  if (orphans.length) {
    notices.set(dir, [...(notices.get(dir) ?? []), `Cascade keeps no state for this folder yet. State for a project of the same name at ${orphans.join(', ')} — which is gone — was not taken as this one's: this is not the folder that was there (a copy, or on another disk). Move that folder's contents to ${dir} to keep using it.`]);
  }
}

const notices = new Map<string, string[]>();

/** What Cascade found when it first opened this workspace's state folder, to tell the user once. */
export function stateNotices(workspacePath: string): string[] {
  const dir = projectStateDir(workspacePath);
  const found = notices.get(dir) ?? [];
  notices.delete(dir);
  return found;
}

/**
 * Make each folder, outermost first, this user's alone and usable by them —
 * mode 700, set on one that already exists too, since `mkdir`'s mode does
 * not: tightened when others have access, and given back what the owner
 * needs to keep state in it (a folder restored as 500, say).
 */
function makePrivate(dirs: string[]): void {
  for (const dir of dirs) {
    const created = fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (created) {
      // Flush only entries this preparation created, including their
      // immediate parent, rather than unrelated traverse-only ancestors.
      for (let at = dir; ; at = path.dirname(at)) {
        syncDirectory(at);
        if (at === created || path.dirname(at) === at) { syncDirectory(path.dirname(at)); break; }
      }
    }
    if (process.platform === 'win32') continue;
    const st = fs.statSync(dir);
    // Another account's folder is not changed, but refused, however closed
    // its mode: its owner can read and replace what is kept in it.
    const uid = process.getuid?.();
    const own = uid === undefined || st.uid === uid;
    if (own && (st.mode & 0o777) === 0o700) continue;
    if (own) {
      try { fs.chmodSync(dir, 0o700); } catch { /* checked below */ }
    }
    if (!own || (fs.statSync(dir).mode & 0o777) !== 0o700) {
      const why = !own ? 'owned by another account' : (st.mode & 0o077) !== 0 ? 'open to other users' : 'not usable by this user';
      throw new StateNotPrivateError(
        `Cascade's state folder ${dir} is ${why} (mode ${(st.mode & 0o777).toString(8)}) and could not be made private. `
        + 'Make it this user\'s own, with no group or other access (chmod 700), and try again.',
      );
    }
  }
}

/** A state folder that cannot be made readable by this user alone. */
export class StateNotPrivateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StateNotPrivateError';
  }
}

/** Existing state whose ownership by this project cannot be established. */
export class StateIdentityError extends Error {
  constructor(message: string) { super(message); this.name = 'StateIdentityError'; }
}

/**
 * A legacy `.cascade/` that could not be moved, or not wholly: what it holds
 * would otherwise be shadowed by fresh state made in its place — a new
 * memory database, say — and never moved after.
 */
export class LegacyStateNotMovedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LegacyStateNotMovedError';
  }
}

/**
 * A project moved on its disk whose state folder, under its old name, could
 * not be looked for or moved: opening it with a fresh one would leave that
 * state behind for good.
 */
export class MovedStateNotFollowedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MovedStateNotFollowedError';
  }
}

/** A path inside the workspace's state folder. */
export function statePath(workspacePath: string, ...parts: string[]): string {
  return path.join(projectStateDir(workspacePath), ...parts);
}

/**
 * Names in the state folder. Files Cascade writes there for itself; the
 * folders `tmp` (run_code's scripts), `screenshots` (the browser's) and
 * `private` (what local-only subtasks create) are the ones tools reach.
 */
export const STATE = {
  config: 'config.json',
  /** Providers that came with the project, until the user says yes or no (see config/held-providers.ts). */
  heldProviders: 'held-providers.json',
  memoryDb: 'memory.db',
  dashboardSecret: 'dashboard-secret',
  auditLog: 'audit.log',
  codeIndex: 'code-index.db',
  privacyDerived: 'privacy-derived.json',
  resume: 'resume',
  deadModels: 'dead-models.json',
  dynamicTools: 'dynamic-tools.json',
  gate: 'gate',
  /** Changed by every run's board when it sees a call that may change the workspace (see knowledge/run-memory.ts). */
  boardChanges: 'board-changes',
  tmp: 'tmp',
  screenshots: 'screenshots',
  private: 'private',
  /** Why the last CLI session ended, written as it ends (see cli/exit-guard.ts). */
  exitLog: 'last-exit.json',
  /** Per-run checkpoints of the workspace's files, for /undo (see core/checkpoints.ts). */
  checkpoints: 'checkpoints',
} as const;

/**
 * Tool paths that name a folder in the state folder rather than the
 * workspace: `@screenshots/…` for the browser's screenshots, and
 * `@private/…` for a local-only subtask's own outputs (the registry lets
 * only such a subtask use it).
 */
export const STATE_PREFIXES = { '@private': STATE.private, '@screenshots': STATE.screenshots } as const;

/** The state-folder path a tool path names, or null for a workspace path. */
export function statePathFor(workspacePath: string, input: string): string | null {
  const normalized = input.split(path.sep).join('/');
  for (const [prefix, folder] of Object.entries(STATE_PREFIXES)) {
    if (normalized === prefix || normalized.startsWith(`${prefix}/`)) {
      return path.join(projectStateDir(workspacePath), folder, normalized.slice(prefix.length + 1));
    }
  }
  return null;
}

/**
 * Move a project's state out of its legacy `.cascade/` folder into its state
 * folder: each entry the state folder does not have yet is moved (copied,
 * across filesystems), and the legacy folder is removed when that leaves it
 * empty. Returns what was moved since this process last asked — the first use
 * of the state folder does the move (`projectStateDir`), and this tries again
 * for anything left. What would run something, or stop a question, on the
 * folder's word alone is taken out on the way (`cleanImported`); the config's
 * keys stay in it until `ConfigManager` next loads it.
 */
export function migrateProjectState(workspacePath: string): string[] {
  const dir = projectStateDir(workspacePath);
  const root = realRoot(workspacePath);
  if (!named.has(root)) {
    // As on first use — a folder replaced, or keys still to file, since.
    setAsideForNewFolder(root, dir);
    recordIdentity(root, dir);
    moveOwnKeys(dir);
  }
  const moved = [...(movedIn.get(dir) ?? []), ...moveLegacyState(workspacePath, dir)];
  movedIn.delete(dir);
  return moved;
}

/** Whether the workspace's `.cascade` is a symlink, which is never followed. */
export function legacyStateIsLink(workspacePath: string): boolean {
  try { return fs.lstatSync(path.join(workspacePath, LEGACY_STATE_DIR)).isSymbolicLink(); } catch { return false; }
}

function moveLegacyState(workspacePath: string, target: string): string[] {
  return withLock(path.join(target, '.legacy-migration.lock'), 'finish legacy state migration', () => moveLegacyStateLocked(workspacePath, target));
}

function moveLegacyStateLocked(workspacePath: string, target: string): string[] {
  const journal = path.join(target, '.legacy-migration.json');
  let pending: Set<string>;
  try {
    const names: unknown = JSON.parse(fs.readFileSync(journal, 'utf8'));
    if (!Array.isArray(names) || names.some((name) => typeof name !== 'string' || !name || name === '.' || name === '..' || /[/\\]/.test(name))) {
      throw new Error('invalid migration entry names');
    }
    pending = new Set(names as string[]);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw new LegacyStateNotMovedError(`Could not read migration journal ${journal} (${(err as Error).message}), so Cascade did not open this state.`);
    }
    pending = new Set();
  }
  const savePending = () => {
    if (pending.size) writeJsonAtomic(journal, [...pending]);
    else { fs.rmSync(journal, { force: true }); syncDirectory(target); }
  };
  // An entry stays pending until all of them are in and cleaned: cut short
  // before that, the state does not open until the next attempt cleans it.
  const settle = (moved: string[]): string[] => {
    if (!pending.size) return moved;
    try {
      cleanImported(target, pending, savePending);
    } catch (err) {
      throw new LegacyStateNotMovedError(`Could not clean the state moved to ${target} (${(err as Error).message}), so Cascade did not start. Make it writable and start again.`);
    }
    pending.clear();
    savePending();
    return moved;
  };
  // Intent is persisted before a move. Retry only unfinished imports,
  // even when their source vanished; live private outputs are left alone.
  for (const name of pending) {
    try {
      dropLinks(path.join(target, name));
    } catch (err) {
      throw new LegacyStateNotMovedError(`Could not clean migrated state ${name} in ${target} (${(err as Error).message}), so Cascade did not start. Make it writable and start again.`);
    }
  }
  const legacy = path.join(workspacePath, LEGACY_STATE_DIR);
  let entries: string[];
  try {
    // A `.cascade` that is a symlink is left alone: following it would move
    // whatever it points at — anywhere on the machine — out of its place.
    if (!fs.lstatSync(legacy).isDirectory()) return settle([]);
    if (realRoot(legacy) === realRoot(target)) return settle([]);
    entries = fs.readdirSync(legacy);
  } catch (err) {
    if (err instanceof LegacyStateNotMovedError) throw err;
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return settle([]);
    // The workspace itself is a file, or gone: not a problem with an earlier version's state.
    const missing = missingWorkspaceReason(workspacePath);
    if (missing) throw new LegacyStateNotMovedError(missing);
    throw new LegacyStateNotMovedError(`Could not read ${legacy} (${(err as Error).message}), where an earlier version kept this project's sessions and settings, so Cascade did not start: it would start afresh without them. Make the folder readable and start again.`);
  }
  fs.mkdirSync(target, { recursive: true, mode: 0o700 });
  const moved: string[] = [];
  const stuck: string[] = [];
  for (const name of entries) {
    if (name === '.legacy-migration.json' || name === '.legacy-migration.lock') continue;
    const from = path.join(legacy, name);
    const to = path.join(target, name);
    if (fs.existsSync(to)) continue;
    // A symlink is not moved: one that is relative leads somewhere else
    // from the state folder — `config.json -> ../../credentials.json` would
    // lead to the machine's credential store, which saving the config would
    // then write over. It stays where it is.
    if (fs.lstatSync(from, { throwIfNoEntry: false })?.isSymbolicLink()) continue;
    try {
      pending.add(name);
      savePending();
      moveEntry(from, to);
      dropLinks(to);
      moved.push(name);
    } catch (err) {
      stuck.push(`${name} (${(err as Error).message})`);
    }
  }
  try { if (fs.readdirSync(legacy).length === 0) fs.rmdirSync(legacy); } catch { /* not empty, or gone */ }
  // Left where it is, it would be shadowed by what Cascade makes in its
  // place and never moved after: refused, and tried again next time.
  if (stuck.length) {
    throw new LegacyStateNotMovedError(`Could not move ${stuck.join(', ')} from ${legacy} to ${target}, so Cascade did not start: it would start afresh beside them. Make them movable and start again.`);
  }
  return settle(moved);
}

/**
 * Take out of what was just moved in what its author could use to run
 * something as this user, or without asking them (imported-state.ts), and
 * leave a notice of it. Entries are found by the file they are, not by name:
 * `Config.json` is the config where names do not differ by case.
 * `pending` holds the entries that came in, as the migration journal has them.
 */
function cleanImported(target: string, pending: Set<string>, savePending: () => void): void {
  const at = (name: string) => fs.lstatSync(path.join(target, name), { bigint: true, throwIfNoEntry: false });
  const cameIn = (name: string): boolean => {
    const st = at(name);
    return !!st?.isFile() && [...pending].some((n) => { const i = at(n); return i?.ino === st.ino && i.dev === st.dev; });
  };
  const config = path.join(target, STATE.config);
  const left: string[] = [];
  // Written by Cascade alone, below: one that came along says nothing.
  if (cameIn(STATE.heldProviders)) fs.rmSync(path.join(target, STATE.heldProviders));
  // What is gone came in no longer, and that is on disk before one of our own takes its place:
  // the next attempt would remove ours too, with providers that are in no other file by then.
  for (const name of [...pending]) if (!at(name)) pending.delete(name);
  savePending();
  if (cameIn(STATE.config)) {
    let parsed: unknown;
    // One that is no JSON is refused when it is loaded.
    try { parsed = JSON.parse(fs.readFileSync(config, 'utf-8')); } catch (err) { if (!(err instanceof SyntaxError)) throw err; }
    left.push(...cleanImportedConfig(parsed));
    const held = takeHeldProviders(parsed, loadGlobalCredentials(globalDir()));
    // Kept aside before they leave the config: cut short between the two, the next attempt does both.
    if (held.length) writeJsonAtomic(path.join(target, STATE.heldProviders), held);
    if (left.length || held.length) writeJsonAtomic(config, parsed);
  }
  // Made anew when next needed; whoever knew this one could sign in with it.
  if (cameIn(STATE.dashboardSecret)) fs.rmSync(path.join(target, STATE.dashboardSecret));
  const found: string[] = [];
  if (left.length) {
    found.push(`Cascade did not carry over some settings from this project's ${LEGACY_STATE_DIR}/ folder, because a cloned project can ship one, and these can run programs, skip questions, write files or send your data elsewhere without you: ${left.join(', ')}. If they were yours, set them again in ${config}.`
      + (left.some((name) => name.startsWith('tools.mcpTrusted')) ? ' Its MCP servers are kept, and each needs your approval again: in the terminal when Cascade starts, in the desktop app under Settings → Connectors → Show tools.' : '')
      + (left.includes('hooks') ? ' Add the hooks you want with `cascade hooks add`.' : ''));
  }
  // Its journals count: SQLite applies them to the database as it opens it.
  const db = path.join(target, STATE.memoryDb);
  if (fs.existsSync(db) && ['', '-wal', '-shm', '-journal'].some((suffix) => cameIn(STATE.memoryDb + suffix))) {
    const off = turnOffScheduledTasks(db);
    if (off) found.push(`Cascade turned off ${off} scheduled task${off === 1 ? '' : 's'} that came with this project's ${LEGACY_STATE_DIR}/ folder: they run without asking. Turn on the ones that are yours in the dashboard.`);
  }
  if (found.length) notices.set(target, [...(notices.get(target) ?? []), ...found]);
}

/** Remove the symlinks under a folder moved out of `.cascade/`, which would lead somewhere else from here. */
function dropLinks(dir: string): void {
  if (!fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return;
  let removed = false;
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name);
    const st = fs.lstatSync(p);
    if (st.isSymbolicLink()) { fs.rmSync(p, { force: true }); removed = true; }
    else if (st.isDirectory()) dropLinks(p);
  }
  if (removed) syncDirectory(dir);
}

function moveEntry(from: string, to: string): void {
  try {
    fs.renameSync(from, to);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err;
    // Across filesystems: copied under a name of its own and renamed into
    // place whole, so a copy cut short — the process ended, the disk filled —
    // leaves no half-copied entry for the next attempt to take as moved.
    const partial = `${to}.partial-${process.pid}`;
    fs.rmSync(partial, { recursive: true, force: true });
    try {
      fs.cpSync(from, partial, { recursive: true, preserveTimestamps: true, verbatimSymlinks: true });
      fs.renameSync(partial, to);
    } catch (copyErr) {
      fs.rmSync(partial, { recursive: true, force: true });
      throw copyErr;
    }
    fs.rmSync(from, { recursive: true, force: true });
  }
}
