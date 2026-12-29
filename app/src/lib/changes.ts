// What the runs of a chat did to the files (src/dashboard/changes.ts): read, kept, undone.

import { useEffect } from 'react';
import { changesCame, store, useAppSelector } from '../store/index.js';

export interface FileChange {
  filePath: string;
  added: number;
  removed: number;
  parts: Array<{ was: number; is: number; lines: string[] }>;
  more?: boolean;
  made?: boolean;
  gone?: boolean;
  noText?: boolean;
  byCommand?: boolean;
  edited?: boolean;
  unsure?: boolean;
  lost?: boolean;
  moved?: boolean;
  linked?: boolean;
  mode?: [string, string];
}

/** A file by its name, and by its path in the project. */
export const nameOf = (filePath: string): string => filePath.split(/[/\\]/).at(-1) || filePath;
export function pathIn(folder: string, filePath: string): string {
  const [f, p] = [folder.replace(/\\/g, '/').replace(/\/+$/, ''), filePath.replace(/\\/g, '/')];
  return f && p.toLowerCase().startsWith(`${f.toLowerCase()}/`) ? p.slice(f.length + 1) : p;
}

/** What became of a file, where lines don't tell. */
export function kindOf(c: FileChange): string | null {
  if (c.gone) return 'deleted';
  if (c.byCommand) return 'by a command';
  if (c.moved) return 'moved';
  if (c.mode && !c.parts.length && !c.noText) return 'permissions';
  if (c.noText) return c.made ? 'new' : 'changed';
  return c.made ? 'new' : null;
}
/** Whether it can be put back as it was, and why not. */
export const canUndo = (c: FileChange): boolean => !c.byCommand && !c.lost && !c.moved && !c.linked;
export function whyNot(c: FileChange): string | null {
  if (c.byCommand) return `A command ${c.gone ? 'deleted' : 'changed'} this file. Cascade did not keep what was in it before, so it can’t be shown or undone here.`;
  if (c.moved) return 'This file’s place leads somewhere else now, over a link that was not there before. It is neither read nor undone there.';
  if (c.lost) return 'This file was too large to keep as it was, so it can’t be undone here.';
  if (c.noText) return 'This file can’t be compared line by line. It can be undone all the same.';
  return c.mode && !c.parts.length ? `What is in it is the same. Who may read, change or run it is not: ${c.mode[0]} before, ${c.mode[1]} now.` : null;
}
export const sumOf = (files: readonly FileChange[]): { added: number; removed: number } =>
  files.reduce((sum, c) => ({ added: sum.added + c.added, removed: sum.removed + c.removed }), { added: 0, removed: 0 });

/** The lines of a change, each with its number before and now. */
export function numbered({ was, is, lines }: FileChange['parts'][number]): Array<{ was?: number; is?: number; sign: string; text: string }> {
  return lines.map((line) => {
    const sign = line[0] ?? ' ';
    return { sign, text: line.slice(1), ...(sign === '+' ? {} : { was: was++ }), ...(sign === '-' ? {} : { is: is++ }) };
  });
}

function call(sessionId: string, what: string, body?: object): Promise<Response> {
  const { backendPort, authToken } = store.getState().app;
  return fetch(`http://localhost:${backendPort}/api/sessions/${encodeURIComponent(sessionId)}/${what}`, {
    headers: { Authorization: `Bearer ${authToken}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
  });
}

/** Reads them anew, for the chat on screen alone. */
export async function readChanges(sessionId: string): Promise<void> {
  try {
    const res = await call(sessionId, 'changes');
    if (!res.ok) return;
    const { folder = '', changes = [] } = (await res.json()) as { folder?: string; changes?: FileChange[] };
    const { activeSessionId, sessionId: shown } = store.getState().app;
    if ((activeSessionId ?? shown) === sessionId) store.dispatch(changesCame({ sessionId, folder, files: changes }));
  } catch { /* not connected: read again once it is */ }
}

/** Does something with them, and says how that went where it is not to be seen by itself. */
async function change(sessionId: string, what: string, body: object): Promise<string> {
  try {
    const res = await call(sessionId, what, body);
    const { error, message } = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
    await readChanges(sessionId);
    return res.ok ? message ?? '' : error ?? 'That did not work.';
  } catch { return 'Cascade is not connected.'; }
}
export const undoFile = (sessionId: string, filePath: string, force = false): Promise<string> => change(sessionId, 'revert-file', { filePath, force });
export const undoAll = (sessionId: string): Promise<string> => change(sessionId, 'rollback', {});
export const keepChanges = (sessionId: string, filePath?: string): Promise<string> => change(sessionId, 'keep-changes', filePath ? { filePath } : {});

/** Keeps those of the chat on screen up to date: when it is opened, when a run of it is over, and while one goes on and they are looked at. */
export function useChanges(): void {
  const { activeSessionId, sessionId, runActive, runSessionId, connected, backendPort, beside, besideTab, view } = useAppSelector((s) => s.app);
  const here = activeSessionId ?? sessionId;
  const running = runActive && runSessionId === here;
  const looking = view === 'chat' && besideTab === 'changes' && (beside === 'open' || beside === 'wide');
  useEffect(() => {
    if (!here || !connected || (running && !looking)) return;
    void readChanges(here);
    if (!running) return;
    const often = setInterval(() => void readChanges(here), 3_000);
    return () => clearInterval(often);
  }, [here, connected, backendPort, running, looking]);
}
