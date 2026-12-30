// Where a run works: in the open folder on this computer, or in a sandbox in this window that
// reaches nothing of it. The sandboxes are the website's (cloud/web/src/sandbox): Python in a
// frame of its own, and a small Linux in an emulator. One of each for a chat, kept while the
// app is open, so a later message finds the files of the last one.

import { useSyncExternalStore } from 'react';
import type { Socket } from 'socket.io-client';
import { attachSandboxBridge } from '@cascade/sandbox/bridge.js';
import type { FilesFrom } from '@cascade/sandbox/kept.js';
import type { SandboxRuntime } from '@cascade/sandbox/sandbox.js';
import { holdSandbox, keptFilesOf, linuxVmImage, ownedSandbox, sandboxesInApp } from '@cascade/sandbox/tab.js';

export type Place = 'here' | SandboxRuntime;

export const PLACES: Record<Place, { label: string; help: string }> = {
  here: { label: 'This computer', help: 'Works in the open folder. You are asked before anything risky.' },
  python: { label: 'Python sandbox', help: 'Python and a small shell inside the app, for calculations, data and charts. Code there has no internet and can’t reach your files. The models you set up are used as always.' },
  linux: { label: 'Linux VM', help: 'A small Linux inside the app, with bash and Python. Code there has no internet and can’t reach your files. The models you set up are used as always. Starting it takes about half a minute and 600 MB of memory.' },
};

let there: readonly Place[] = ['here'];
/** The chat whose sandbox is being started, and which. */
let starting: { chat: string; place: SandboxRuntime } | null = null;
const watching = new Set<() => void>();
const tell = (): void => { for (const fn of watching) fn(); };
const watch = (fn: () => void): (() => void) => { watching.add(fn); return () => { watching.delete(fn); }; };

/** The places this app has: a build may lack one. */
export const usePlaces = (): readonly Place[] => useSyncExternalStore(watch, () => there);
/** What is said while a chat's sandbox starts, or null. */
export function useStarting(chat: string): string | null {
  const now = useSyncExternalStore(watch, () => starting);
  if (now?.chat !== chat) return null;
  return now.place === 'linux' ? 'Starting the Linux VM. This takes about half a minute' : 'Starting the Python sandbox';
}

/** What a chat has in its sandboxes, also in one that was closed to make room for another chat's. */
export const filesOf = (chat: string): Array<{ place: SandboxRuntime; from: FilesFrom }> =>
  (['python', 'linux'] as const).flatMap((place) => [ownedSandbox(place, { chat }, false) as FilesFrom | null, keptFilesOf(place, chat)].flatMap((from) => (from ? [{ place, from }] : [])));

let ready: Promise<void> | undefined;
/** Looks once which sandboxes this build has. */
const look = (): Promise<void> => (ready ??= (async () => {
  const python = (await window.cascade?.sandbox?.python().catch(() => null)) ?? null;
  sandboxesInApp(python);
  there = ['here', ...(python ? ['python' as const] : []), ...(linuxVmImage() ? ['linux' as const] : [])];
  tell();
})());

/** Lets the runs of this window use its sandboxes. Returns the way to stop that. */
export function servePlaces(socket: Socket): () => void {
  void look();
  return attachSandboxBridge(socket, (runtime, owner) => {
    const sandbox = ownedSandbox(runtime, owner);
    if (sandbox && owner.chat && sandbox.status !== 'ready') {
      const mine = { chat: owner.chat, place: runtime };
      starting = mine; tell();
      const over = sandbox.onStatus((s) => { if (s === 'booting') return; over(); if (starting === mine) { starting = null; tell(); } });
    }
    return sandbox;
  }, { hold: holdSandbox });
}
