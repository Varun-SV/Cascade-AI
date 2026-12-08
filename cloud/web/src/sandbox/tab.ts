// This tab's sandboxes, one per chat: made on a chat's first sandbox run and kept while
// the tab is open, so a follow-up message finds the files the last one left, and no
// other chat does. A sandbox shared by the whole tab let one chat's files (an
// agents.md written for another task) into the next chat's run, which then edited them.
//
// A new chat has no id until its first run is named. Its sandbox is held under that
// run's id (the client mints it; the server stamps it on sandbox:open), never under
// whichever chat is on screen, which the user may have changed by then. When the run
// is named, the sandbox becomes that chat's (adoptRunSandbox).

import { createPythonSandbox, type BrowserSandbox, type SandboxRuntime } from './sandbox.js';

/** At most this many keep a sandbox: each is a Python of its own (tens of MB). The least recently used goes. */
export const MAX_SANDBOXES = 3;

/** Who a sandbox is for: its chat, or, before the chat has an id, the run that will create it. */
export interface SandboxOwner { chat?: string | undefined; run?: string | undefined }

let make: () => BrowserSandbox = () => createPythonSandbox();
const sandboxes = new Map<string, BrowserSandbox>();

const runKey = (run: string): string => `run:${run}`;
const chatKey = (chat: string): string => `chat:${chat}`;
/** The key a new sandbox for this owner is made under: the chat's, else the run's. Null: no owner known. */
const keyFor = (o: SandboxOwner): string | null => (o.chat ? chatKey(o.chat) : o.run ? runKey(o.run) : null);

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
 * The sandbox for a run or a chat: the chat's if it has one, else the run's provisional
 * one; made (under the chat, else the run) when `create` is set and there is none. Null
 * for a runtime this tab cannot run, or with no owner to keep it under.
 */
export function ownedSandbox(runtime: SandboxRuntime, owner: SandboxOwner, create = true): BrowserSandbox | null {
  if (runtime !== 'python' || !browserCanSandbox()) return null;
  for (const key of [owner.chat ? chatKey(owner.chat) : null, owner.run ? runKey(owner.run) : null]) {
    const have = key ? sandboxes.get(key) : undefined;
    if (key && have) { touch(key, have); return have; }
  }
  const key = keyFor(owner);
  if (!create || !key) return null;
  const made = make();
  touch(key, made);
  return made;
}

/** A first-turn run was named: its provisional sandbox is that chat's from now on. */
export function adoptRunSandbox(runId: string, conversationId: string): void {
  const provisional = sandboxes.get(runKey(runId));
  if (!provisional || !conversationId) return;
  sandboxes.delete(runKey(runId));
  const had = sandboxes.get(chatKey(conversationId));
  if (had && had !== provisional) had.dispose();
  touch(chatKey(conversationId), provisional);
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
