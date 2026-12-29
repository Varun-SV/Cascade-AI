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
  kind: FileKind;
  mime: string | null;
  size: number;
  /** It was changed on disk while there are edits here: what is there now, or null where it is gone. */
  onDisk?: string | null;
  /** Why it could not be saved, the last time. */
  problem?: string;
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
export const editFile = (path: string, content: string): void => change(path, { content });

export async function openFile(path: string): Promise<void> {
  if (!window.cascade) return;
  if (find(path)) { showFile(path); await refreshFiles(); return; }
  try {
    const info = await window.cascade.fs.fileInfo(path);
    const { kind, mime } = fileKind(nameOf(path), info.head);
    // Only text ever reaches the editor; everything else is previewed or shown as a placeholder.
    const content = kind === 'text' ? await window.cascade.fs.readFile(path) : '';
    if (!find(path)) set({ files: [...now.files, { path, content, saved: content, language: languageOf(path), kind, mime, size: info.size }] });
    showFile(path);
  } catch { /* unreadable: nothing to show */ }
}

/** Closes a tab, edits and all: whoever asks for that has asked the person first (isEdited). */
export function closeFile(path: string): void {
  const at = now.files.findIndex((f) => f.path === path);
  if (at < 0) return;
  const files = now.files.filter((f) => f.path !== path);
  set({ files, active: now.active === path ? files[Math.min(at, files.length - 1)]?.path ?? null : now.active });
}

const read = async (path: string): Promise<string | null> => { try { return await window.cascade!.fs.readFile(path); } catch { return null; } };

/**
 * Looks at the disk again: a run, or another program, may have changed what is open. A file without
 * edits shows what is there now, and goes when that is gone. One with edits keeps them, and says so.
 */
export async function refreshFiles(): Promise<void> {
  if (!window.cascade) return;
  for (const { path } of now.files.filter((f) => f.kind === 'text')) {
    const disk = await read(path);
    const f = find(path); // as it is now: the person may have typed, or closed it, meanwhile
    if (!f || disk === f.saved) { if (f?.onDisk !== undefined && disk === f.saved) change(path, { onDisk: undefined }); continue; }
    if (!isEdited(f)) { if (disk === null) closeFile(path); else change(path, { content: disk, saved: disk, onDisk: undefined }); }
    else if (disk === f.content) change(path, { saved: disk, onDisk: undefined });
    else if (disk !== f.onDisk) change(path, { onDisk: disk });
  }
}

/** Writes the edits. Not over what somebody else wrote there meanwhile, unless `over`: false then, and where it can't be written. */
export async function saveFile(path: string, over = false): Promise<boolean> {
  const f = find(path);
  if (!f || f.kind !== 'text' || !window.cascade || (!isEdited(f) && !over)) return true;
  if (!over) {
    const disk = await read(path);
    if (disk !== f.saved && disk !== f.content) { change(path, { onDisk: disk }); return false; }
  }
  try { await window.cascade.fs.writeFile(path, f.content); } catch (err) {
    // Electron puts its own words in front: "Error invoking remote method 'fs:writeFile': Error: EACCES: …"
    change(path, { problem: (err instanceof Error ? err.message : String(err)).replace(/^Error invoking remote method '[^']*': (Error: )?/, '') });
    return false;
  }
  change(path, { saved: f.content, onDisk: undefined, problem: undefined });
  return true;
}

/** Saves a file and closes it. It stays where that can't be, or where the person has typed on meanwhile. */
export async function saveAndClose(path: string): Promise<void> {
  if (!await saveFile(path)) return;
  const f = find(path);
  if (f && !isEdited(f)) closeFile(path);
}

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
