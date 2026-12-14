/// <reference lib="webworker" />
// The runner's worker: Pyodide and sandbox.py, off the page's thread, so a long script
// never freezes it (the app stops a call that runs too long by closing the runner).
// Pyodide and its packages come only from this runner's own origin, the pinned files
// vite.runner.config.ts verified against Pyodide's lock; its CSP lets it fetch nothing else.

import sandboxSource from '../src/sandbox/sandbox.py?raw';
import { PYODIDE_VERSION } from '../src/sandbox/pyodideVersion.js';
import { SANDBOX_HOME } from '../src/sandbox/paths.js';
import { MAX_FILE_BYTES, isSandboxPath, tooLargeToDownload, type AppToRunner } from '../src/sandbox/runnerProtocol.js';

interface PyodideLike {
  runPython(code: string): unknown;
  globals: { get(name: string): (...args: unknown[]) => unknown; set(name: string, value: unknown): void };
  toPy(value: unknown): unknown;
  FS: { readFile(path: string): Uint8Array; stat(path: string): { size: number } };
}

const scope = self as unknown as DedicatedWorkerGlobalScope;
const indexURL = `${scope.location.origin}/pyodide/v${PYODIDE_VERSION}/`;
let py: PyodideLike | null = null;

async function boot(): Promise<string[]> {
  const mod = await import(/* @vite-ignore */ `${indexURL}pyodide.mjs`) as { loadPyodide(opts: Record<string, unknown>): Promise<PyodideLike> };
  // The lock lists only the packages this runner ships, each with its sha256, which Pyodide checks as it loads one.
  py = await mod.loadPyodide({ indexURL, packageBaseUrl: indexURL, lockFileURL: `${indexURL}pyodide-lock.json` });
  const lock = await (await fetch(`${indexURL}pyodide-lock.json`)).json() as { packages: Record<string, { name: string; package_type?: string }> };
  const packages = Object.values(lock.packages).filter((p) => (p.package_type ?? 'package') === 'package').map((p) => p.name).sort();
  py.runPython(sandboxSource);
  py.globals.set('AVAILABLE_PACKAGES', py.toPy(packages));
  return packages;
}

scope.onmessage = async (event: MessageEvent<AppToRunner>) => {
  const msg = event.data;
  try {
    if (msg.type === 'boot') {
      if (py) throw new Error('The sandbox is already running.');
      scope.postMessage({ type: 'booted', packages: await boot() });
      return;
    }
    if (!py) throw new Error('The sandbox is not running.');
    if (msg.type === 'call') {
      const result = await (py.globals.get('call')(msg.tool, msg.input) as Promise<string>);
      scope.postMessage({ type: 'result', id: msg.id, json: String(result) });
    } else if (msg.type === 'files') {
      scope.postMessage({ type: 'files', id: msg.id, json: String(py.globals.get('list_files')()) });
    } else if (msg.type === 'read') {
      if (!isSandboxPath(msg.path)) throw new Error('Not a path in the sandbox.');
      // Checked before reading: a reply over the cap would be dropped on the way, and the
      // read would then time out and restart the whole sandbox.
      const full = `${SANDBOX_HOME}${msg.path}`;
      const { size } = py.FS.stat(full);
      if (size > MAX_FILE_BYTES) throw new Error(tooLargeToDownload(msg.path, size));
      const bytes = py.FS.readFile(full);
      scope.postMessage({ type: 'read', id: msg.id, bytes }, [bytes.buffer]);
    }
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    scope.postMessage(msg.type === 'boot' ? { type: 'boot-failed', error } : { type: 'failed', id: msg.id, error });
  }
};
