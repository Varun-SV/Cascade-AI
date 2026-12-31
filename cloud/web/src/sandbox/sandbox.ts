// A sandbox in the user's browser tab: where a run's shell, file and code tools run
// when the user picks "Sandbox in this browser". Nothing here reaches the user's
// computer; the files live in the tab and go when it closes (or when a call that
// ran too long has to be stopped, see CALL_LIMIT_MS).
//
// One sandbox per tab and runtime, booted on first use and kept for later runs in the
// tab, so a follow-up message finds the files the last run left.

import { isGiven } from '../../../../src/core/given-files.js';
import { digest } from '../../../../src/preview/browser/digest.js';
import { LINUX_SANDBOX_TOOLS, PYTHON_SANDBOX_TOOLS, type SandboxToolDefinition } from './tools.js';
import { makeRunnerWorker } from './runnerFrame.js';
export { PYODIDE_VERSION } from './pyodideVersion.js';

export type SandboxRuntime = 'python' | 'linux';
export type SandboxStatus = 'idle' | 'booting' | 'ready' | 'failed';
export type SandboxCallResult = { ok: true; output: string } | { ok: false; error: string };
export interface SandboxFile { path: string; size: number }

/** Booting fetches ~10 MB the first time (then cached): allowed a while. */
export const BOOT_LIMIT_MS = 180_000;
/** The longest one call may run. A worker cannot be interrupted, only stopped: past this it is, files and all. */
export const CALL_LIMIT_MS = 300_000;

/** What the sandbox needs of a worker: a Worker, or a fake in tests. */
export interface WorkerLike {
  postMessage(msg: unknown): void;
  terminate(): void;
  onmessage: ((e: MessageEvent) => void) | null;
  onerror: ((e: ErrorEvent | Event) => void) | null;
}

export interface BrowserSandbox {
  readonly runtime: SandboxRuntime;
  /** What the run and the user are told this sandbox is. */
  readonly label: string;
  readonly tools: SandboxToolDefinition[];
  readonly status: SandboxStatus;
  boot(): Promise<void>;
  call(tool: string, input: Record<string, unknown>): Promise<SandboxCallResult>;
  files(): Promise<SandboxFile[]>;
  read(path: string): Promise<Uint8Array>;
  onStatus(fn: (s: SandboxStatus, detail?: string) => void): () => void;
  /**
   * The files that the user gave, by their fingerprint, with the path they came at: to know one again wherever a run
   * puts it, also when the first is gone.
   */
  given?(): Promise<ReadonlyMap<string, string>>;
  /** Counts up when it starts anew, without its files. */
  readonly life?: number;
  /** Told after each call that can have changed files: a script or a command does, as well as file_write. */
  onWork?(fn: () => void): () => void;
  dispose(): void;
}

const linuxWorker = (): WorkerLike => new Worker(new URL('./linuxWorker.ts', import.meta.url), { type: 'module' }) as unknown as WorkerLike;

/**
 * Python, run by the runner page on a site of its own (`runnerOrigin`, from the server's
 * PYTHON_SANDBOX_ORIGIN) in a hidden iframe (runnerFrame.ts): never on the app's origin,
 * where the code it runs would hold the user's session. No runner, no Python.
 */
export function createPythonSandbox(opts: {
  runnerOrigin: string;
  /** What the place is called in its label. */
  where?: string;
  makeWorker?: () => WorkerLike;
  callLimitMs?: number;
  bootLimitMs?: number;
}): BrowserSandbox {
  return createWorkerSandbox({
    runtime: 'python',
    label: `Python sandbox in ${opts.where ?? 'this browser'}`,
    tools: PYTHON_SANDBOX_TOOLS,
    makeWorker: opts.makeWorker ?? (() => makeRunnerWorker(opts.runnerOrigin)),
    bootMessage: { type: 'boot' },
    callLimitMs: opts.callLimitMs ?? CALL_LIMIT_MS,
    bootLimitMs: opts.bootLimitMs ?? BOOT_LIMIT_MS,
  });
}

/** Where the Linux VM's files are served (vite.config.ts downloads them into the build). */
export interface LinuxVmImage { wasm: string; bios: string; vgaBios: string; bzimage: string; initrd: string }
/** The VM's memory. Enough for Python and a few files; the tab needs about this much more. */
export const LINUX_VM_MEMORY_MB = 512;
/** The first start downloads ~24 MB and boots the kernel (about 25 s on a laptop): allowed longer. */
export const LINUX_BOOT_LIMIT_MS = 300_000;

/** A Linux VM in the tab: v86 running a small Alpine with bash, coreutils and Python 3 (linuxWorker.ts). */
export function createLinuxSandbox(opts: { image: LinuxVmImage; where?: string; makeWorker?: () => WorkerLike; callLimitMs?: number; bootLimitMs?: number }): BrowserSandbox {
  return createWorkerSandbox({
    runtime: 'linux',
    label: `Linux VM in ${opts.where ?? 'this browser'}`,
    tools: LINUX_SANDBOX_TOOLS,
    makeWorker: opts.makeWorker ?? linuxWorker,
    bootMessage: { type: 'boot', image: opts.image, memoryMB: LINUX_VM_MEMORY_MB },
    callLimitMs: opts.callLimitMs ?? CALL_LIMIT_MS,
    bootLimitMs: opts.bootLimitMs ?? LINUX_BOOT_LIMIT_MS,
    readLimitMs: opts.callLimitMs ?? CALL_LIMIT_MS,
  });
}

/** A sandbox run by a worker that speaks boot / call / files / read (the runner's worker.ts through runnerFrame.ts, linuxWorker.ts). */
function createWorkerSandbox(spec: {
  runtime: SandboxRuntime;
  label: string;
  tools: SandboxToolDefinition[];
  makeWorker: () => WorkerLike;
  bootMessage: Record<string, unknown>;
  callLimitMs: number;
  bootLimitMs: number;
  /** For one file to be read. The VM's serial port carries about 1 MB a second, so a large one takes a minute or more. */
  readLimitMs?: number;
}): BrowserSandbox {
  const makeWorker = spec.makeWorker;
  const callLimit = spec.callLimitMs;
  const bootLimit = spec.bootLimitMs;
  let worker: WorkerLike | null = null;
  let status: SandboxStatus = 'idle';
  let booting: Promise<void> | null = null;
  let seq = 0;
  let life = 0;
  const given = new Map<string, string>();
  let noting: Promise<unknown> = Promise.resolve();
  /** They all come this way: the documents and pictures of a message are written by the run's server. */
  const note = (input: Record<string, unknown>): void => {
    const { path, content, encoding } = input;
    if (typeof path !== 'string' || typeof content !== 'string' || !isGiven(path)) return;
    noting = noting.then(async () => {
      const bytes = encoding === 'base64' ? Uint8Array.from(atob(content), (c) => c.charCodeAt(0)) : new TextEncoder().encode(content);
      given.set(await digest(bytes), path);
    }).catch(() => undefined);
  };
  const pending = new Map<string, { resolve(v: unknown): void; reject(e: Error): void }>();
  const listeners = new Set<(s: SandboxStatus, detail?: string) => void>();
  const workers = new Set<() => void>();
  // One call at a time: the worker runs one thing at once anyway, and order matters to a shell.
  let queue: Promise<unknown> = Promise.resolve();

  const setStatus = (s: SandboxStatus, detail?: string) => { status = s; for (const fn of listeners) fn(s, detail); };

  const stop = (why: string) => {
    if (worker) life++;
    worker?.terminate();
    worker = null;
    booting = null;
    for (const p of pending.values()) p.reject(new Error(why));
    pending.clear();
  };

  const boot = (): Promise<void> => {
    if (booting) return booting;
    booting = new Promise<void>((resolve, reject) => {
      setStatus('booting');
      const w = makeWorker();
      worker = w;
      const timer = setTimeout(() => { stop('The sandbox took too long to start.'); setStatus('failed', 'took too long to start'); reject(new Error('The sandbox took too long to start.')); }, bootLimit);
      w.onmessage = (e: MessageEvent) => {
        const m = e.data as { type: string; id?: string; json?: string; bytes?: Uint8Array; error?: string };
        if (m.type === 'booted') { clearTimeout(timer); setStatus('ready'); resolve(); return; }
        if (m.type === 'boot-failed') { clearTimeout(timer); stop(m.error ?? 'failed'); setStatus('failed', m.error); reject(new Error(`The sandbox could not start: ${m.error}`)); return; }
        const p = m.id ? pending.get(m.id) : undefined;
        if (!p || !m.id) return;
        pending.delete(m.id);
        if (m.type === 'failed') p.reject(new Error(m.error ?? 'failed'));
        else p.resolve(m.type === 'read' ? m.bytes : m.json);
      };
      w.onerror = () => { clearTimeout(timer); stop('The sandbox stopped unexpectedly.'); setStatus('failed', 'stopped unexpectedly'); reject(new Error('The sandbox stopped unexpectedly.')); };
      w.postMessage(spec.bootMessage);
    });
    booting.catch(() => { booting = null; });
    return booting;
  };

  const ask = <T>(message: Record<string, unknown>, limitMs: number): Promise<T> => {
    const id = `c${++seq}`;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        stop('restarted');
        setStatus('idle');
        reject(new Error(`It ran past ${Math.round(limitMs / 1000)} s, so the sandbox was stopped and restarted. Its files are gone: write them again if they are still needed.`));
      }, limitMs);
      pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v as T); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      // A request the worker refuses to send (the runner bridge checks every message) fails
      // alone: its timer goes too, or it would restart the sandbox, files and all, later.
      try {
        worker!.postMessage({ ...message, id });
      } catch (err) {
        clearTimeout(timer);
        pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  };

  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = queue.then(fn, fn);
    queue = next.catch(() => undefined);
    return next;
  };

  return {
    runtime: spec.runtime,
    label: spec.label,
    tools: spec.tools,
    get status() { return status; },
    get life() { return life; },
    given: async () => { await noting; return given; },
    boot,
    call: (tool, input) => serial(async () => {
      if (tool === 'file_write') note(input);
      try {
        await boot();
        const json = await ask<string>({ type: 'call', tool, input: JSON.stringify(input) }, callLimit);
        const r = JSON.parse(json) as SandboxCallResult;
        return r.ok ? { ok: true, output: String(r.output) } : { ok: false, error: String(r.error) };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      } finally {
        // One that failed can have written something before it did.
        if (tool !== 'file_read' && tool !== 'file_list') for (const fn of workers) fn();
      }
    }),
    files: () => serial(async () => {
      if (status !== 'ready') return [];
      return JSON.parse(await ask<string>({ type: 'files' }, 30_000)) as SandboxFile[];
    }),
    read: (path) => serial(async () => {
      await boot();
      return ask<Uint8Array>({ type: 'read', path }, spec.readLimitMs ?? 30_000);
    }),
    onStatus: (fn) => { listeners.add(fn); return () => { listeners.delete(fn); }; },
    onWork: (fn) => { workers.add(fn); return () => { workers.delete(fn); }; },
    dispose: () => { stop('The sandbox was closed.'); setStatus('idle'); },
  };
}
