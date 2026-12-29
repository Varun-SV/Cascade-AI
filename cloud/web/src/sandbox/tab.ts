// This tab's sandboxes, one per chat: made on a chat's first sandbox run and kept while
// the tab is open, so a follow-up message finds the files the last one left, and no
// other chat does. A sandbox shared by the whole tab let one chat's files (an
// agents.md written for another task) into the next chat's run, which then edited them.
//
// A new chat has no id until its first run is named. Its sandbox is held under that
// run's id (the client mints it; the server stamps it on sandbox:open), never under
// whichever chat is on screen, which the user may have changed by then. When the run
// is named, the sandbox becomes that chat's (adoptRunSandbox).

import v86Wasm from 'v86/build/v86.wasm?url';
import { createLinuxSandbox, createPythonSandbox, type BrowserSandbox, type LinuxVmImage, type SandboxRuntime } from './sandbox.js';
import { KeptFiles } from './kept.js';
import { runnerOrigin } from './runnerFrame.js';

/**
 * At most this many keep a sandbox: each is a Python of its own (tens of MB). The least
 * recently used idle one goes; one a run is using (held, see holdSandbox) never does, so
 * with every sandbox in use the tab keeps more for a while, until a run lets go.
 */
export const MAX_SANDBOXES = 3;
/** A Linux VM takes about 512 MB: at most one idle in a tab (one in use is never closed). */
export const MAX_LINUX_VMS = 1;
const CAP: Record<SandboxRuntime, number> = { python: MAX_SANDBOXES, linux: MAX_LINUX_VMS };

/** Where this build serves the Linux VM's files (vite.config.ts), or null when it has none. */
export function linuxVmImage(): LinuxVmImage | null {
  // Defined by vite.config.ts; absent under a runner that skips the plugin (tests).
  const base = typeof __LINUX_VM_BASE__ === 'string' ? __LINUX_VM_BASE__ : null;
  if (!base) return null;
  return { wasm: v86Wasm, bios: `${base}seabios.bin`, vgaBios: `${base}vgabios.bin`, bzimage: `${base}bzImage`, initrd: `${base}initramfs.cpio.gz` };
}

/** Where Python runs: the server's runner site (PYTHON_SANDBOX_ORIGIN), or null when it has none. */
let pythonRunner: string | null = null;

/** Set from the server's config. Without a runner there is no Python sandbox, never one on this origin. */
export function setPythonRunnerOrigin(origin: string | null | undefined): void {
  pythonRunner = runnerOrigin(origin, globalThis.location?.origin ?? 'http://localhost');
}

let where = 'this browser';
/** Where the files of a sandbox closed to make room go: null in a browser tab, where they go with it. */
let kept: KeptFiles | null = null;
/** The desktop app's window: Python's address is one the app itself serves, on a scheme of its own (app/electron/python-runner.ts). */
export function sandboxesInApp(python: string | null): void {
  pythonRunner = python;
  where = 'the Cascade app';
  kept = new KeptFiles();
}

function defaultMake(runtime: SandboxRuntime): BrowserSandbox | null {
  if (runtime === 'python') return pythonRunner ? createPythonSandbox({ runnerOrigin: pythonRunner, where }) : null;
  const image = linuxVmImage();
  return image ? createLinuxSandbox({ image, where }) : null;
}

/** Who a sandbox is for: its chat, or, before the chat has an id, the run that will create it. */
export interface SandboxOwner { chat?: string | undefined; run?: string | undefined }

let make: (runtime: SandboxRuntime) => BrowserSandbox | null = defaultMake;
const sandboxes = new Map<string, BrowserSandbox>();
/** How many open runs use each sandbox (bridge.ts holds one from sandbox:open to close or disconnect). */
const holds = new Map<BrowserSandbox, number>();

// A chat can have one of each: a Python sandbox and a Linux VM.
const runKey = (runtime: SandboxRuntime, run: string): string => `${runtime}|run:${run}`;
const chatKey = (runtime: SandboxRuntime, chat: string): string => `${runtime}|chat:${chat}`;
const runtimeOf = (key: string): SandboxRuntime => key.slice(0, key.indexOf('|')) as SandboxRuntime;
/** The key a new sandbox for this owner is made under: the chat's, else the run's. Null: no owner known. */
const keyFor = (runtime: SandboxRuntime, o: SandboxOwner): string | null => (o.chat ? chatKey(runtime, o.chat) : o.run ? runKey(runtime, o.run) : null);

function touch(key: string, sandbox: BrowserSandbox): void {
  sandboxes.delete(key);
  sandboxes.set(key, sandbox);
  trim(sandbox);
}

/**
 * Over the cap, close the least recently used sandboxes no run is using. Never `keep`: the
 * one just asked for, which a run is about to hold (bridge.ts holds it right after).
 */
function trim(keep?: BrowserSandbox): void {
  const count = (runtime: SandboxRuntime) => [...sandboxes.keys()].filter((k) => runtimeOf(k) === runtime).length;
  for (const [key, sandbox] of sandboxes) {
    const runtime = runtimeOf(key);
    if (count(runtime) <= CAP[runtime]) continue;
    if (holds.has(sandbox) || sandbox === keep) continue;
    sandboxes.delete(key);
    if (kept) kept.take(key, sandbox); else sandbox.dispose();
  }
}

/**
 * A run is using this sandbox: it is not closed to make room until the returned release
 * is called (once; later calls do nothing). Closing it under a live run lost its files
 * mid-run, and its next call restarted an empty Python.
 */
export function holdSandbox(sandbox: BrowserSandbox): () => void {
  holds.set(sandbox, (holds.get(sandbox) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const left = (holds.get(sandbox) ?? 1) - 1;
    if (left > 0) { holds.set(sandbox, left); return; }
    holds.delete(sandbox);
    // Replaced while in use (adoptRunSandbox): closed now that its last run is done.
    if (![...sandboxes.values()].includes(sandbox)) sandbox.dispose();
    trim();
  };
}

/**
 * The sandbox for a run or a chat: the chat's if it has one, else the run's provisional
 * one; made (under the chat, else the run) when `create` is set and there is none. Null
 * for a runtime this tab cannot run, or with no owner to keep it under.
 */
export function ownedSandbox(runtime: SandboxRuntime, owner: SandboxOwner, create = true): BrowserSandbox | null {
  if (!browserCanSandbox()) return null;
  for (const key of [owner.chat ? chatKey(runtime, owner.chat) : null, owner.run ? runKey(runtime, owner.run) : null]) {
    const have = key ? sandboxes.get(key) : undefined;
    if (key && have) { touch(key, have); return have; }
  }
  const key = keyFor(runtime, owner);
  if (!create || !key) return null;
  const fresh = make(runtime);
  if (!fresh) return null;
  const made = kept?.into(key, fresh) ?? fresh;
  touch(key, made);
  return made;
}

/** The files of a chat's sandbox that was closed to make room, where the host keeps them. */
export const keptFilesOf = (runtime: SandboxRuntime, chat: string): Pick<BrowserSandbox, 'files' | 'read'> | null => kept?.of(chatKey(runtime, chat)) ?? null;

/** A first-turn run was named: its provisional sandbox is that chat's from now on. */
export function adoptRunSandbox(runId: string, conversationId: string): void {
  if (!conversationId) return;
  for (const runtime of Object.keys(CAP) as SandboxRuntime[]) {
    const provisional = sandboxes.get(runKey(runtime, runId));
    if (!provisional) continue;
    sandboxes.delete(runKey(runtime, runId));
    const had = sandboxes.get(chatKey(runtime, conversationId));
    // One a run is still using is closed when that run lets go (holdSandbox), not under it.
    if (had && had !== provisional && !holds.has(had)) had.dispose();
    touch(chatKey(runtime, conversationId), provisional);
  }
}

/** Module workers and WebAssembly: every current browser, not some old or locked-down ones. */
export function browserCanSandbox(): boolean {
  return typeof Worker !== 'undefined' && typeof WebAssembly !== 'undefined';
}

/** Tests: make fakes instead of Pythons, and start empty. */
export function resetSandboxesForTest(factory: (runtime: SandboxRuntime) => BrowserSandbox | null): void {
  for (const s of sandboxes.values()) s.dispose();
  sandboxes.clear();
  holds.clear();
  kept = null;
  make = factory;
}
