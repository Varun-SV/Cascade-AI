// The chats in the sidebar, by the folder each works in: a folder is a project.

import type { RuntimeSession } from '../store/index.js';

export interface Project {
  /** The folder; empty for chats that say none. */
  folder: string;
  name: string;
  /** Newest first. */
  chats: RuntimeSession[];
  /** The one the app works in now. */
  open: boolean;
}

/** The same folder however it is written: a slash at its end, or either slash on Windows. */
const same = (folder: string): string => folder.replace(/[\\/]+/g, '/').replace(/(?<=.)\/$/, '');
export const sameFolder = (a: string, b: string): boolean => same(a) === same(b);
export const folderName = (folder: string): string => same(folder).split('/').pop() || folder || 'Other chats';

const newest = (a: RuntimeSession, b: RuntimeSession): number => Date.parse(b.updatedAt) - Date.parse(a.updatedAt);

/** The folder that is open comes first, then the others by their last chat, then those opened before that have none. */
export function projectsOf(chats: readonly RuntimeSession[], open: string, opened: readonly string[] = []): Project[] {
  const found = new Map<string, Project>();
  const add = (folder: string): Project => {
    const key = same(folder);
    const had = found.get(key);
    if (had) return had;
    const project = { folder, name: folderName(folder), chats: [], open: !!open && sameFolder(folder, open) };
    found.set(key, project);
    return project;
  };
  if (open) add(open);
  for (const chat of [...chats].sort(newest)) add(chat.workspacePath ?? '').chats.push(chat);
  for (const folder of opened) if (folder) add(folder);
  const all = [...found.values()];
  // Two of the same name are told apart by the folder they are in.
  const twins = all.filter((p) => p.folder && all.some((o) => o !== p && o.name === p.name));
  for (const p of twins) p.name = same(p.folder).split('/').slice(-2).join('/');
  return all;
}

/** When it was, as short as it can be said. */
export function ago(iso: string, now = Date.now()): string {
  const minutes = Math.floor((now - Date.parse(iso)) / 60_000);
  if (!Number.isFinite(minutes)) return '';
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  return days < 7 ? `${days}d` : days < 60 ? `${Math.floor(days / 7)}w` : `${Math.floor(days / 30)}mo`;
}

const KEY = 'cascade.recentFolders';
/** The folders opened last, on this computer. */
export function foldersOpened(): string[] {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(kept) ? kept.filter((f): f is string => typeof f === 'string') : [];
  } catch { return []; }
}
export function rememberFolder(folder: string): string[] {
  const next = [folder, ...foldersOpened().filter((f) => !sameFolder(f, folder))].slice(0, 6);
  try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* no room: only not remembered */ }
  return next;
}
/** Not listed any more until it is opened again. The folder itself is left alone. */
export function forgetFolder(folder: string): void {
  try { localStorage.setItem(KEY, JSON.stringify(foldersOpened().filter((f) => !sameFolder(f, folder)))); } catch { /* it stays listed */ }
}
