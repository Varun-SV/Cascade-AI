/// <reference lib="webworker" />
// The Python sandbox's worker: Pyodide and sandbox.py, off the page's thread, so a
// long script never freezes the app. The page terminates this worker to stop a call
// that runs too long (sandbox.ts); its files go with it.

import sandboxSource from './sandbox.py?raw';

interface PyodideLike {
  runPython(code: string): unknown;
  loadPackage(names: string | string[]): Promise<unknown>;
  globals: { get(name: string): (...args: unknown[]) => unknown };
  FS: { readFile(path: string): Uint8Array };
}

type Inbound =
  | { type: 'boot'; indexURL: string; packageBaseUrl: string }
  | { type: 'call'; id: string; tool: string; input: string }
  | { type: 'files'; id: string }
  | { type: 'read'; id: string; path: string };

const scope = self as unknown as DedicatedWorkerGlobalScope;
let py: PyodideLike | null = null;

async function boot(indexURL: string, packageBaseUrl: string): Promise<void> {
  const mod = await import(/* @vite-ignore */ `${indexURL}pyodide.mjs`) as { loadPyodide(opts: Record<string, unknown>): Promise<PyodideLike> };
  py = await mod.loadPyodide({ indexURL, packageBaseUrl });
  // pip install; fetched from the package CDN like any package. A failure only disables pip.
  await py.loadPackage('micropip').catch(() => undefined);
  py.runPython(sandboxSource);
}

scope.onmessage = async (event: MessageEvent<Inbound>) => {
  const msg = event.data;
  try {
    if (msg.type === 'boot') {
      await boot(msg.indexURL, msg.packageBaseUrl);
      scope.postMessage({ type: 'booted' });
      return;
    }
    if (!py) throw new Error('The sandbox is not running.');
    if (msg.type === 'call') {
      const result = await (py.globals.get('call')(msg.tool, msg.input) as Promise<string>);
      scope.postMessage({ type: 'result', id: msg.id, json: String(result) });
    } else if (msg.type === 'files') {
      scope.postMessage({ type: 'files', id: msg.id, json: String(py.globals.get('list_files')()) });
    } else if (msg.type === 'read') {
      const bytes = py.FS.readFile(`/home/sandbox/${msg.path}`);
      scope.postMessage({ type: 'read', id: msg.id, bytes }, [bytes.buffer]);
    }
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    scope.postMessage(msg.type === 'boot' ? { type: 'boot-failed', error } : { type: 'failed', id: (msg as { id?: string }).id, error });
  }
};
