// This tab's sandboxes: made on first use and kept while the tab is open, so a later
// run in the tab finds the files an earlier one left.

import { createPythonSandbox, type BrowserSandbox, type SandboxRuntime } from './sandbox.js';

let python: BrowserSandbox | null = null;

/** The sandbox for a runtime, or null for one this tab cannot run. */
export function tabSandbox(runtime: SandboxRuntime): BrowserSandbox | null {
  if (runtime !== 'python' || !browserCanSandbox()) return null;
  python ??= createPythonSandbox();
  return python;
}

/** Module workers and WebAssembly: every current browser, not some old or locked-down ones. */
export function browserCanSandbox(): boolean {
  return typeof Worker !== 'undefined' && typeof WebAssembly !== 'undefined';
}
