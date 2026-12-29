// The files open in the editor. Kept apart from the Code view, which goes when another one is opened, and with it
// went every tab and every edit that was not saved.

import { useSyncExternalStore } from 'react';
import { fileKind, type FileKind } from './file-kind.js';
import { nameOf } from './changes.js';

/** One that is no text keeps `content === saved === ''`: it is looked at, never saved. */
export interface OpenFile {
  path: string;
  content: string;
  /** As it was on disk when it was last read or written here. */
  saved: string;
  language: string;
  /** Only looked at: the next file looked at takes its tab. One at most. It is kept once it is asked for twice, or edited. */
  passing?: boolean;
  /** Markdown that is shown as its text, not as the page it makes. */
  asText?: boolean;
  kind: FileKind;
  mime: string | null;
  size: number;
  /** It was changed on disk while there are edits here: what is there now, or null where it is gone. */
  onDisk?: string | null;
  /** Why it could not be read again, or saved, the last time. What is here stays. */
  problem?: { doing: 'read' | 'save'; why: string };
}
interface Open { files: OpenFile[]; active: string | null }

const LANGUAGES: Record<string, string> = {
  ts: 'typescript', tsx: 'typescript', js: 'javascript', jsx: 'javascript',
  json: 'json', md: 'markdown', py: 'python', rs: 'rust', go: 'go',
  html: 'html', css: 'css', scss: 'scss', sh: 'shell', yaml: 'yaml', yml: 'yaml',
  java: 'java', c: 'c', cpp: 'cpp', cs: 'csharp', php: 'php', rb: 'ruby',
  sql: 'sql', xml: 'xml', toml: 'ini', ini: 'ini',
};
const languageOf = (path: string): string => LANGUAGES[nameOf(path).split('.').pop()?.toLowerCase() ?? ''] ?? 'plaintext';

let now: Open = { files: [], active: null };
const watching = new Set<() => void>();
const set = (next: Partial<Open>): void => { now = { ...now, ...next }; for (const tell of watching) tell(); };
const change = (path: string, some: Partial<OpenFile>): void => set({ files: now.files.map((f) => (f.path === path ? { ...f, ...some } : f)) });
const find = (path: string): OpenFile | undefined => now.files.find((f) => f.path === path);

export const openFiles = (): Open => now;
export const useOpenFiles = (): Open => useSyncExternalStore((tell) => { watching.add(tell); return () => { watching.delete(tell); }; }, openFiles);
export const isEdited = (f: OpenFile): boolean => f.content !== f.saved;

export const showFile = (path: string): void => set({ active: path });
export const editFile = (path: string, content: string): void => change(path, { content, ...(find(path)?.content !== content ? { passing: undefined } : {}) });
/** Its tab stays, whatever is looked at next. */
export const keepFile = (path: string): void => { if (find(path)?.passing) change(path, { passing: undefined }); };
export const showAsText = (path: string, asText: boolean): void => change(path, { asText });

/** Which file was asked for last: one that takes longer to read does not come over it. */
let asked = 0;
/** Opens a file in a tab of its own, or, only to be looked at (`passing`), in the one that is there for that. */
export async function openFile(path: string, how: { passing?: boolean; asText?: boolean } = {}): Promise<void> {
  if (!window.cascade) return;
  const mine = ++asked;
  const had = (): boolean => {
    if (!find(path)) return false;
    if (!how.passing) keepFile(path);
    if (how.asText) showAsText(path, true);
    if (mine === asked) showFile(path);
    return true;
  };
  if (had()) { await refreshFiles(); return; }
  try {
    const info = await window.cascade.fs.fileInfo(path);
    const { kind, mime } = fileKind(nameOf(path), info.head);
    // Only text ever reaches the editor; everything else is previewed or shown as a placeholder.
    const content = kind === 'text' ? await inTurn(path, () => window.cascade!.fs.readFile(path)) : '';
    if (had()) return; // asked for twice, as with a double click
    if (how.passing && mine !== asked) return; // passed over meanwhile
    const file: OpenFile = { path, content, saved: content, language: languageOf(path), kind, mime, size: info.size, ...(how.passing ? { passing: true } : {}), ...(how.asText ? { asText: true } : {}) };
    const place = how.passing ? now.files.findIndex((f) => f.passing) : -1;
    set({ files: place < 0 ? [...now.files, file] : now.files.map((f, i) => (i === place ? file : f)), ...(mine === asked ? { active: path } : {}) });
  } catch { /* unreadable: nothing to show */ }
}

/** Closes a tab, edits and all: whoever asks for that has asked the person first (isEdited). */
export function closeFile(path: string): void {
  const at = now.files.findIndex((f) => f.path === path);
  if (at < 0) return;
  const files = now.files.filter((f) => f.path !== path);
  set({ files, active: now.active === path ? files[Math.min(at, files.length - 1)]?.path ?? null : now.active });
}

/** What an error says, without the words that Electron puts in front: "Error invoking remote method 'fs:readFile': Error: …" */
const reasonOf = (err: unknown): string => (err instanceof Error ? err.message : String(err)).replace(/^Error invoking remote method '[^']*': (Error: )?/, '');

/** What is on the disk: null where the file is not there any more. Throws where that can't be told, as with one that is locked. */
async function read(path: string): Promise<string | null> {
  try { return await window.cascade!.fs.readFile(path); } catch (err) {
    if (/^ENOENT\b/.test(reasonOf(err))) return null;
    throw err;
  }
}

const turns = new Map<string, Promise<unknown>>();
/** One thing at a time for each file: of two saves, the later one is written last, and no reading comes from before one. */
function inTurn<T>(path: string, work: () => Promise<T>): Promise<T> {
  const mine = (turns.get(path) ?? Promise.resolve()).then(work);
  const settled = mine.catch(() => undefined).then(() => { if (turns.get(path) === settled) turns.delete(path); });
  turns.set(path, settled);
  return mine;
}

/**
 * Looks at the disk again: a run, or another program, may have changed what is open. A file without
 * edits shows what is there now, and goes when that is gone. One with edits keeps them, and says so.
 */
export async function refreshFiles(): Promise<void> {
  if (!window.cascade) return;
  for (const { path } of now.files.filter((f) => f.kind === 'text')) await inTurn(path, () => refresh(path));
}

async function refresh(path: string): Promise<void> {
  if (!find(path)) return;
  let disk: string | null;
  try { disk = await read(path); } catch (err) {
    change(path, { problem: { doing: 'read', why: reasonOf(err) } });
    return;
  }
  const f = find(path); // as it is now: the person may have typed, or closed it, meanwhile
  if (!f) return;
  if (f.problem?.doing === 'read') change(path, { problem: undefined });
  if (disk === f.saved) { if (f.onDisk !== undefined) change(path, { onDisk: undefined }); return; }
  if (!isEdited(f)) { if (disk === null) closeFile(path); else change(path, { content: disk, saved: disk, onDisk: undefined }); }
  else if (disk === f.content) change(path, { saved: disk, onDisk: undefined });
  else if (disk !== f.onDisk) change(path, { onDisk: disk });
}

async function write(path: string, over: boolean): Promise<boolean> {
  const f = find(path); // what is in it when its turn comes
  if (!f || f.kind !== 'text' || !window.cascade || (!isEdited(f) && !over)) return true;
  try {
    if (!over) {
      const disk = await read(path);
      if (disk !== f.saved && disk !== f.content) { change(path, { onDisk: disk, problem: undefined }); return false; }
    }
    await window.cascade.fs.writeFile(path, f.content);
  } catch (err) {
    change(path, { problem: { doing: 'save', why: reasonOf(err) } });
    return false;
  }
  change(path, { saved: f.content, onDisk: undefined, problem: undefined });
  return true;
}

/** Writes the edits. Not over what somebody else wrote there meanwhile, unless `over`: false then, and where it can't be written. */
export const saveFile = (path: string, over = false): Promise<boolean> => inTurn(path, () => write(path, over));

/** Saves a file and closes it. It stays where that can't be, or where the person has typed on meanwhile. */
export const saveAndClose = (path: string): Promise<void> => inTurn(path, async () => {
  if (!await write(path, false)) return;
  const f = find(path);
  if (f && !isEdited(f)) closeFile(path);
});

/** The window is not closed over edits without a question (`will-prevent-unload` in electron/main.ts). */
export function guardEdits(): () => void {
  const hold = (e: BeforeUnloadEvent) => { if (now.files.some(isEdited)) e.preventDefault(); };
  window.addEventListener('beforeunload', hold);
  return () => window.removeEventListener('beforeunload', hold);
}

/** Leaves the edits for what is on disk. */
export function takeDisk(path: string): void {
  const f = find(path);
  if (!f || f.onDisk === undefined) return;
  if (f.onDisk === null) closeFile(path);
  else change(path, { content: f.onDisk, saved: f.onDisk, onDisk: undefined });
}
