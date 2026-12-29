// What the runs of a chat did to the files: to be looked at, kept or undone, for a week.

import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { structuredPatch } from 'diff';
import type { MemoryStore } from '../memory/store.js';
import { leadsTo, lookAt, markOf, oneNameOf, stateOf, type Found } from '../tools/utils/before.js';
import type { CascadeRunResult, FileBefore } from '../types.js';
import { realPathOf } from '../utils/real-path.js';

export interface FileChange {
  filePath: string;
  added: number;
  removed: number;
  /** Where it differs, each place with its first line before and now, and its lines: ' ' stayed, '-' went, '+' came. */
  parts: Array<{ was: number; is: number; lines: string[] }>;
  /** More lines than are sent. */
  more?: boolean;
  /** Made by a run: undoing it takes it away. */
  made?: boolean;
  /** Not there any more. */
  gone?: boolean;
  /** No text to compare: a picture, say, or too large. */
  noText?: boolean;
  /** Changed or taken away by a command, not a tool that kept what was there: it can't be undone. */
  byCommand?: boolean;
  /** Who may do what with it, where that has changed: as `chmod` has it, before and now. */
  mode?: [string, string];
  /** Too large to be kept as it was: not undone either. */
  lost?: boolean;
  /** Changed since the run by someone else, the person most likely: undoing it would take that away too. */
  edited?: boolean;
  /** With `edited`: it changed while a command of the run went on that does not name it, so it may be the command's work, or the person's. */
  unsure?: boolean;
  /** It has a second name, a hard link, or had one before the run: there it would stay as the run left it. Not undone, whoever asks. */
  linked?: boolean;
  /** Its place leads elsewhere now, over a link that was not there before: not read, and not undone, whoever asks. */
  moved?: boolean;
}

const MOST_TEXT = 2 * 1024 * 1024;
const MOST_LINES = 3_000;
/** One comparison may take this long; what takes longer has next to nothing in common. */
const MOST_MS = 400;

const textOf = (found: Found): string | null | undefined => ('content' in found && !found.lost && (found.content === null || (typeof found.content === 'string' && found.content.length <= MOST_TEXT)) ? found.content : undefined);

/** Their permissions, where they are not the same. */
function modesOf(before: Found, after: Found): [string, string] | undefined {
  const [was, is] = [before, after].map((f) => ('mode' in f && f.mode !== undefined ? (f.mode & 0o777).toString(8) : undefined));
  return was !== undefined && is !== undefined && was !== is ? [was, is] : undefined;
}

type Compared = Pick<FileChange, 'added' | 'removed' | 'parts' | 'more' | 'noText'>;
function compare(before: Found, after: Found): Compared {
  const [was, is] = [textOf(before), textOf(after)];
  const patch = was !== undefined && is !== undefined ? structuredPatch('', '', was ?? '', is ?? '', '', '', { context: 3, timeout: MOST_MS } as { context: number }) as ReturnType<typeof structuredPatch> | undefined : undefined;
  if (!patch) return { added: 0, removed: 0, parts: [], noText: true };
  const count = (sign: string): number => patch.hunks.reduce((n, h) => n + h.lines.filter((l) => l.startsWith(sign)).length, 0);
  const parts: FileChange['parts'] = [];
  let room = MOST_LINES;
  for (const h of patch.hunks) {
    if (room <= 0) break;
    // "\ No newline at end of file" is no line of it.
    const lines = h.lines.filter((l) => !l.startsWith('\\')).slice(0, room);
    parts.push({ was: h.oldStart, is: h.newStart, lines });
    room -= lines.length;
  }
  const [added, removed] = [count('+'), count('-')];
  return { added, removed, parts, ...(room <= 0 ? { more: true } : {}) };
}

type Store = Pick<MemoryStore, 'getLatestFileSnapshots' | 'forgetFileSnapshots' | 'filesLeft' | 'addChatRun' | 'chatRuns' | 'noteBesides' | 'forgetChatRuns'>;

/** A file as it is to go back to, as the runs left it (not known of one that was cut off), and the project it is in. */
interface Kept extends FileBefore { left?: string; /** Left so by the run, or by somebody else while a command of it went on. */ unsure?: string; folder: string }

export class Changes {
  private readonly compared = new Map<string, Compared>();

  constructor(private readonly store: () => Store, private readonly isBusy: (sessionId: string) => boolean = () => false) {}

  began(sessionId: string, runId: string, folder: string): void { this.store().addChatRun(sessionId, runId, folder); }

  /** A run is over: what it wrote, or took away, besides the files it kept, as its agents tell of it. */
  ended(sessionId: string, runId: string, result?: Pick<CascadeRunResult, 'wrote' | 'took'>): void {
    const run = this.store().chatRuns(sessionId).find((r) => r.runId === runId);
    if (!run) return;
    const kept = this.kept(sessionId);
    const took = new Set(result?.took);
    const files = [...new Set([...(result?.wrote ?? []), ...took])].filter((file) => !file.startsWith('.cascade/')); // its own notes and checks
    const named = files.map((file) => ({ file: oneNameOf(realPathOf(path.resolve(run.folder, file)), run.folder), ...(took.has(file) ? { gone: true as const } : {}) }));
    this.store().noteBesides(runId, named.filter(({ file }) => !kept.has(file)));
  }

  /**
   * Each file as it was before the first run that changed it, or since it was last kept, and as the
   * last of them that wrote it left it: a run that did not touch it says nothing of it. One the person
   * changed between two runs counts from what they made of it: to go back further would take that away.
   */
  private kept(sessionId: string): Map<string, Kept> {
    const files = new Map<string, Kept>();
    for (const { runId, folder } of this.store().chatRuns(sessionId)) {
      const left = this.store().filesLeft(runId);
      /** From how it was, on to how this run left it. A doubt about what is in it stays with it. */
      const on = (filePath: string, from: Kept): void => {
        const { mark, unsure } = left.get(filePath) ?? {};
        const doubt = from.unsure !== undefined;
        files.set(filePath, { ...from, left: doubt ? undefined : mark, unsure: doubt ? mark ?? unsure : unsure });
      };
      for (const { filePath, ...before } of this.store().getLatestFileSnapshots(runId)) {
        const had = files.get(filePath);
        // Found by a command of the run before it was kept: from then on it is the run's.
        const found = left.get(filePath)?.found ?? stateOf(before);
        on(filePath, had && (had.left ?? had.unsure) === found && had.real === before.real ? had : { ...before, folder });
        left.delete(filePath);
      }
      // Changed by a command of it, and kept by a run before.
      for (const [filePath, { found }] of [...left]) {
        const had = files.get(filePath);
        if (had && (had.left ?? had.unsure) === found) on(filePath, had);
        else if (had) files.set(filePath, { ...had, left: undefined, unsure: undefined });
      }
    }
    return files;
  }

  /**
   * Whether the path still leads to where the file was kept. A link put in its place, or in that of a
   * folder on the way, would have another file read here, and written over.
   */
  private async isThere(filePath: string, { real, folder }: Kept): Promise<boolean> {
    return leadsTo(filePath, real) && (await fs.stat(folder).then((at) => at.isDirectory(), () => false));
  }

  async list(sessionId: string): Promise<{ folder: string; changes: FileChange[] }> {
    const runs = this.store().chatRuns(sessionId);
    const kept = this.kept(sessionId);
    const changes: FileChange[] = [];
    for (const [filePath, was] of kept) {
      if (!await this.isThere(filePath, was)) { changes.push({ filePath, added: 0, removed: 0, parts: [], noText: true, moved: true }); continue; }
      const is = await lookAt(was.real, { here: true });
      const [before, after] = [markOf(was), markOf(is)];
      const mode = modesOf(was, is);
      if (before === after && !mode) continue;
      const found = this.compared.get(`${before} ${after}`) ?? compare(was, is);
      if (this.compared.size > 300) this.compared.clear();
      this.compared.set(`${before} ${after}`, found);
      changes.push({
        filePath, ...found,
        ...(was.content === null ? { made: true } : {}), ...(after === 'none' ? { gone: true } : {}), ...(was.lost ? { lost: true } : {}), ...(mode ? { mode } : {}), ...(hasTwin(was, is) ? { linked: true } : {}),
        ...(was.left !== stateOf(is) && !this.isBusy(sessionId) ? { edited: true, ...(was.unsure === stateOf(is) ? { unsure: true } : {}) } : {}),
      });
    }
    // As the last run that had to do with it left it. One that is gone, and was not taken away, was a scratch file, or somebody else took it.
    for (const [filePath, gone] of new Map(runs.flatMap((run) => run.besides).map((b) => [b.file, b.gone] as const))) {
      if (kept.has(filePath)) continue;
      const is = await fs.lstat(filePath).then((at) => (at.isFile() ? 'there' : 'other'), () => 'gone');
      if (is === (gone ? 'gone' : 'there')) changes.push({ filePath, added: 0, removed: 0, parts: [], noText: true, byCommand: true, ...(gone ? { gone } : {}) });
    }
    return { folder: runs.at(-1)?.folder ?? '', changes: changes.sort((a, b) => a.filePath.localeCompare(b.filePath)) };
  }

  /**
   * Puts files back as they were: all, or one. Only those of which that was kept, where they were then: no
   * way to write to any other. A file a run made is taken away. One changed since by someone else is left
   * as it is, unless `force`. Those, and those that could not be put back, are named.
   */
  async undo(sessionId: string, { only, force = false }: { only?: string; force?: boolean } = {}): Promise<{ restored: number; failed: string[]; edited: string[] }> {
    const failed: string[] = [];
    const edited: string[] = [];
    let restored = 0;
    for (const [filePath, was] of this.kept(sessionId)) {
      if (only !== undefined && filePath !== only) continue;
      // Its place first: what a link leads to that has come there is not even read.
      if (!await this.isThere(filePath, was)) { failed.push(filePath); continue; }
      const is = await lookAt(was.real, { here: true });
      if ('other' in is) { failed.push(filePath); continue; }
      if (markOf(was) === markOf(is) && !modesOf(was, is)) continue;
      if (was.lost || hasTwin(was, is)) { failed.push(filePath); continue; }
      if (!force && was.left !== stateOf(is)) { edited.push(filePath); continue; }
      try {
        if (!await this.isThere(filePath, was)) throw new Error('moved');
        await putBack(was, is);
        restored++;
        // From here on it is as it was: what the person makes of it is no change of a run's.
        this.keep(sessionId, filePath);
      } catch { failed.push(filePath); }
    }
    return { restored, failed, edited };
  }

  has(sessionId: string, filePath: string): boolean { return this.kept(sessionId).has(filePath); }

  /** They are right as they are: no longer a change, and what they were before is forgotten. */
  keep(sessionId: string, only?: string): void {
    for (const { runId, besides } of this.store().chatRuns(sessionId)) {
      this.store().forgetFileSnapshots(runId, only);
      if (only !== undefined && besides.some(({ file }) => file === only)) this.store().noteBesides(runId, besides.filter(({ file }) => file !== only));
    }
    if (only === undefined) this.store().forgetChatRuns(sessionId);
  }
}

/** Whether what is to go back was, or is, in a file with another name, too. Put in its place, this one alone would be as before, also when it has none of its own left. */
const hasTwin = (was: FileBefore, is: Found): boolean => was.content !== null && (was.linked === true || ('linked' in is && is.linked === true));

/** At its real place, and by taking the place of what is there: never through it, should it be a link by now. */
async function putBack({ content, real, mode }: FileBefore, is: Found): Promise<void> {
  if (content === null) { await fs.unlink(real); return; }
  const folder = path.dirname(real);
  await fs.mkdir(folder, { recursive: true });
  const beside = path.join(folder, `.cascade-undo-${randomUUID()}`);
  try {
    // For nobody else to read before it has the permissions it is to have.
    await fs.writeFile(beside, content, { flag: 'wx', mode: 0o600 });
    const as = mode ?? ('mode' in is ? is.mode : undefined) ?? 0o666 & ~process.umask();
    await fs.chmod(beside, as & 0o777);
    await fs.rename(beside, real);
  } catch (err) {
    await fs.rm(beside, { force: true });
    throw err;
  }
}
