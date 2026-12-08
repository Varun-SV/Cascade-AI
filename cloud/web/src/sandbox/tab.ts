// This tab's sandboxes, one per chat: made on a chat's first sandbox run and kept while
// the tab is open, so a follow-up message finds the files the last one left, and no
// other chat does. A sandbox shared by the whole tab let one chat's files (an
// agents.md written for another task) into the next chat's run, which then edited them.
//
// A new chat has no id until its first run is named: its sandbox is held under '' until
// then, and handed to the id when it arrives (adoptNewChatSandbox).

import { createPythonSandbox, type BrowserSandbox, type SandboxRuntime } from './sandbox.js';

/** At most this many chats keep a sandbox: each is a Python of its own (tens of MB). The least recently used goes. */
export const MAX_SANDBOXES = 3;
const NEW_CHAT = '';

let make: () => BrowserSandbox = () => createPythonSandbox();
const sandboxes = new Map<string, BrowserSandbox>();

function touch(key: string, sandbox: BrowserSandbox): void {
  sandboxes.delete(key);
  sandboxes.set(key, sandbox);
  while (sandboxes.size > MAX_SANDBOXES) {
    const [oldest, gone] = sandboxes.entries().next().value as [string, BrowserSandbox];
    sandboxes.delete(oldest);
    gone.dispose();
  }
}

/**
 * The sandbox of a chat (undefined: a new chat not yet named), made when `create` is
 * set and there is none. Null for a runtime this tab cannot run.
 */
export function chatSandbox(runtime: SandboxRuntime, chat: string | undefined, create = true): BrowserSandbox | null {
  if (runtime !== 'python' || !browserCanSandbox()) return null;
  const key = chat ?? NEW_CHAT;
  const have = sandboxes.get(key);
  if (have) { touch(key, have); return have; }
  if (!create) return null;
  const made = make();
  touch(key, made);
  return made;
}

/** A new chat's first run was named: its sandbox is that chat's from now on. */
export function adoptNewChatSandbox(conversationId: string): void {
  const fresh = sandboxes.get(NEW_CHAT);
  if (!fresh || !conversationId) return;
  sandboxes.delete(NEW_CHAT);
  const had = sandboxes.get(conversationId);
  if (had && had !== fresh) had.dispose();
  touch(conversationId, fresh);
}

/** The user started another new chat: a sandbox left by one that never got an id is not its. */
export function dropNewChatSandbox(): void {
  const fresh = sandboxes.get(NEW_CHAT);
  if (!fresh) return;
  sandboxes.delete(NEW_CHAT);
  fresh.dispose();
}

/** Module workers and WebAssembly: every current browser, not some old or locked-down ones. */
export function browserCanSandbox(): boolean {
  return typeof Worker !== 'undefined' && typeof WebAssembly !== 'undefined';
}

/** Tests: make fakes instead of Pythons, and start empty. */
export function resetSandboxesForTest(factory: () => BrowserSandbox): void {
  for (const s of sandboxes.values()) s.dispose();
  sandboxes.clear();
  make = factory;
}
