// What the runs of a chat did to the files: to be looked at, kept or undone, for a week.

import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { structuredPatch } from 'diff';
import type { MemoryStore } from '../memory/store.js';
import type { CascadeRunResult, FileBefore } from '../types.js';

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
  /** Changed by a command, not a tool that kept what was there: it can be looked at, not undone. */
  byCommand?: boolean;
  /** Changed since the run by someone else, the person most likely: undoing it would take that away too. */
  edited?: boolean;
}

const MOST_TEXT = 2 * 1024 * 1024;
const MOST_LINES = 3_000;
/** One comparison may take this long; what takes longer has next to nothing in common. */
const MOST_MS = 400;

async function now(filePath: string): Promise<FileBefore> {
  try {
    const bytes = await fs.readFile(filePath);
    const text = bytes.toString('utf-8');
    return Buffer.from(text, 'utf-8').equals(bytes) ? text : new Uint8Array(bytes);
  } catch { return null; }
}
const mark = (of: FileBefore): string => (of === null ? 'none' : createHash('sha256').update(of).digest('hex'));
const comparable = (of: FileBefore): of is string | null => of === null || (typeof of === 'string' && of.length <= MOST_TEXT);

type Compared = Pick<FileChange, 'added' | 'removed' | 'parts' | 'more' | 'noText'>;
function compare(before: FileBefore, after: FileBefore): Compared {
  const patch = comparable(before) && comparable(after) ? structuredPatch('', '', before ?? '', after ?? '', '', '', { context: 3, timeout: MOST_MS } as { context: number }) as ReturnType<typeof structuredPatch> | undefined : undefined;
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

type Store = Pick<MemoryStore, 'getLatestFileSnapshots' | 'forgetFileSnapshots' | 'addChatRun' | 'chatRuns' | 'chatRunLeft' | 'forgetChatRuns'>;

export class Changes {
  /** By chat: how its last run left the files being written down. */
  private readonly noting = new Map<string, Promise<void>>();
  private readonly compared = new Map<string, Compared>();

  constructor(private readonly store: () => Store, private readonly isBusy: (sessionId: string) => boolean = () => false) {}

  began(sessionId: string, runId: string, folder: string): void { this.store().addChatRun(sessionId, runId, folder); }

  /** A run is over: how it left the files, and what it wrote besides, as its agents tell of it. */
  ended(sessionId: string, result?: Pick<CascadeRunResult, 't2Results'>): Promise<void> {
    const done = (async () => {
      // What its tools kept is written in turn, the last of it perhaps only now.
      await new Promise((r) => setTimeout(r, 0));
      const run = this.store().chatRuns(sessionId).at(-1);
      if (!run) return;
      const left: Record<string, string> = {};
      for (const filePath of this.kept(sessionId).before.keys()) left[filePath] = mark(await now(filePath));
      const wrote = (result?.t2Results ?? []).flatMap((section) => section.t3Results ?? []).flatMap((worker) => worker.wrote ?? [])
        .filter((file) => !file.startsWith('.cascade/')); // its own notes and checks
      this.store().chatRunLeft(run.runId, left, [...new Set(wrote.map((file) => path.resolve(run.folder, file)))].filter((file) => !(file in left)));
    })().catch(() => undefined);
    this.noting.set(sessionId, done);
    return done;
  }

  /**
   * Each file as it was before the first run that changed it, or since it was last kept, and as the
   * last run left it. One the person changed between two runs counts from what they made of it: to go
   * back further would take that away.
   */
  private kept(sessionId: string): { before: Map<string, FileBefore>; left: Record<string, string> | null } {
    const before = new Map<string, FileBefore>();
    let left: Record<string, string> | null = {};
    for (const run of this.store().chatRuns(sessionId)) {
      for (const { filePath, content } of this.store().getLatestFileSnapshots(run.runId)) {
        if (!before.has(filePath) || (left?.[filePath] !== undefined && left[filePath] !== mark(content))) before.set(filePath, content);
      }
      left = run.left;
    }
    return { before, left };
  }

  /** Whether the file is not as the last run left it. Of a run that never told (Cascade was closed meanwhile), nobody can say: then it may be. */
  private edited(sessionId: string, left: Record<string, string> | null, filePath: string, is: FileBefore): boolean {
    return !this.isBusy(sessionId) && left?.[filePath] !== mark(is);
  }

  async list(sessionId: string): Promise<{ folder: string; changes: FileChange[] }> {
    await this.noting.get(sessionId);
    const runs = this.store().chatRuns(sessionId);
    const { before, left } = this.kept(sessionId);
    const changes: FileChange[] = [];
    for (const [filePath, was] of before) {
      const is = await now(filePath);
      const key = `${mark(was)} ${mark(is)}`;
      if (mark(was) === mark(is)) continue;
      const found = this.compared.get(key) ?? compare(was, is);
      if (this.compared.size > 300) this.compared.clear();
      this.compared.set(key, found);
      changes.push({ filePath, ...found, ...(was === null ? { made: true } : {}), ...(is === null ? { gone: true } : {}), ...(this.edited(sessionId, left, filePath, is) ? { edited: true } : {}) });
    }
    for (const filePath of new Set(runs.flatMap((run) => run.besides))) {
      if (!before.has(filePath) && (await now(filePath)) !== null) changes.push({ filePath, added: 0, removed: 0, parts: [], noText: true, byCommand: true });
    }
    return { folder: runs.at(-1)?.folder ?? '', changes: changes.sort((a, b) => a.filePath.localeCompare(b.filePath)) };
  }

  /**
   * Puts files back as they were: all, or one. Only those of which that was kept: no way to write to any
   * other. A file a run made is taken away. One changed since by someone else is left as it is, unless
   * `force`. Those, and those that could not be put back, are named.
   */
  async undo(sessionId: string, { only, force = false }: { only?: string; force?: boolean } = {}): Promise<{ restored: number; failed: string[]; edited: string[] }> {
    await this.noting.get(sessionId);
    const { before, left } = this.kept(sessionId);
    const failed: string[] = [];
    const edited: string[] = [];
    let restored = 0;
    for (const [filePath, was] of before) {
      if (only !== undefined && filePath !== only) continue;
      const is = await now(filePath);
      if (mark(was) === mark(is)) continue;
      if (!force && this.edited(sessionId, left, filePath, is)) { edited.push(filePath); continue; }
      try {
        if (was === null) await fs.rm(filePath);
        else { await fs.mkdir(path.dirname(filePath), { recursive: true }); await fs.writeFile(filePath, was); }
        restored++;
        // From here on it is as it was: what the person makes of it is no change of a run's.
        this.keep(sessionId, filePath);
      } catch { failed.push(filePath); }
    }
    return { restored, failed, edited };
  }

  has(sessionId: string, filePath: string): boolean { return this.kept(sessionId).before.has(filePath); }

  /** They are right as they are: no longer a change, and what they were before is forgotten. */
  keep(sessionId: string, only?: string): void {
    for (const { runId, left, besides } of this.store().chatRuns(sessionId)) {
      this.store().forgetFileSnapshots(runId, only);
      if (only !== undefined && besides.includes(only)) this.store().chatRunLeft(runId, left, besides.filter((file) => file !== only));
    }
    if (only === undefined) this.store().forgetChatRuns(sessionId);
  }
}
