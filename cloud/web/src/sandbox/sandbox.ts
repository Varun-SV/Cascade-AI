// A sandbox in the user's browser tab: where a run's shell, file and code tools run
// when the user picks "Sandbox in this browser". Nothing here reaches the user's
// computer; the files live in the tab and go when it closes (or when a call that
// ran too long has to be stopped, see CALL_LIMIT_MS).
//
// One sandbox per tab and runtime, booted on first use and kept for later runs in the
// tab, so a follow-up message finds the files the last run left.

import { PYTHON_SANDBOX_TOOLS, type SandboxToolDefinition } from './tools.js';

export type SandboxRuntime = 'python';
export type SandboxStatus = 'idle' | 'booting' | 'ready' | 'failed';
export type SandboxCallResult = { ok: true; output: string } | { ok: false; error: string };
export interface SandboxFile { path: string; size: number }

/** Pyodide's version, pinned: its core is served by this site at /pyodide/v<version>/ (vite.config.ts checks it is the one installed), its packages from the Pyodide CDN. */
export const PYODIDE_VERSION = '314.0.8';
export const PYODIDE_PACKAGES_URL = `https://cdn.jsdelivr.net/pyodide/v${PYODIDE_VERSION}/full/`;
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
  dispose(): void;
}

const defaultWorker = (): WorkerLike => new Worker(new URL('./pythonWorker.ts', import.meta.url), { type: 'module' }) as unknown as WorkerLike;

export function createPythonSandbox(opts: {
  makeWorker?: () => WorkerLike;
  indexURL?: string;
  callLimitMs?: number;
  bootLimitMs?: number;
} = {}): BrowserSandbox {
  const makeWorker = opts.makeWorker ?? defaultWorker;
  const indexURL = opts.indexURL ?? new URL(`/pyodide/v${PYODIDE_VERSION}/`, globalThis.location?.href ?? 'http://localhost/').href;
  const callLimit = opts.callLimitMs ?? CALL_LIMIT_MS;
  const bootLimit = opts.bootLimitMs ?? BOOT_LIMIT_MS;
  let worker: WorkerLike | null = null;
  let status: SandboxStatus = 'idle';
  let booting: Promise<void> | null = null;
  let seq = 0;
  const pending = new Map<string, { resolve(v: unknown): void; reject(e: Error): void }>();
  const listeners = new Set<(s: SandboxStatus, detail?: string) => void>();
  // One call at a time: the worker runs one thing at once anyway, and order matters to a shell.
  let queue: Promise<unknown> = Promise.resolve();

  const setStatus = (s: SandboxStatus, detail?: string) => { status = s; for (const fn of listeners) fn(s, detail); };

  const stop = (why: string) => {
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
      w.postMessage({ type: 'boot', indexURL, packageBaseUrl: PYODIDE_PACKAGES_URL });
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
      worker!.postMessage({ ...message, id });
    });
  };

  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = queue.then(fn, fn);
    queue = next.catch(() => undefined);
    return next;
  };

  return {
    runtime: 'python',
    label: 'Python sandbox in this browser',
    tools: PYTHON_SANDBOX_TOOLS,
    get status() { return status; },
    boot,
    call: (tool, input) => serial(async () => {
      try {
        await boot();
        const json = await ask<string>({ type: 'call', tool, input: JSON.stringify(input) }, callLimit);
        const r = JSON.parse(json) as SandboxCallResult;
        return r.ok ? { ok: true, output: String(r.output) } : { ok: false, error: String(r.error) };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    }),
    files: () => serial(async () => {
      if (status !== 'ready') return [];
      return JSON.parse(await ask<string>({ type: 'files' }, 30_000)) as SandboxFile[];
    }),
    read: (path) => serial(async () => {
      await boot();
      return ask<Uint8Array>({ type: 'read', path }, 30_000);
    }),
    onStatus: (fn) => { listeners.add(fn); return () => { listeners.delete(fn); }; },
    dispose: () => { stop('The sandbox was closed.'); setStatus('idle'); },
  };
}
