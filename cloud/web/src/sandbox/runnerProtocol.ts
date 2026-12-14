// The messages between the app and the Python runner (a page on a site of its own, in
// a hidden iframe: runnerFrame.ts and runner/). The two talk over one MessagePort that
// the app hands the runner in a hello it sends only to the runner's origin; the runner
// accepts that hello only from the app's origin and its own parent window, once.
//
// Both sides take only what this file parses: the exact message types and keys, ids of
// one shape, a tool from the sandbox's own list, sizes under a limit. Anything else is
// dropped. The bridge carries run control, output and files the app asked for: no
// cookie, token, URL or network request crosses it.

export const RUNNER_HELLO = 'cascade-python-runner-hello';
export const RUNNER_PROTOCOL = 1;

/** A reply's JSON (a call's output is capped at 100,000 characters by sandbox.py; a file list can be longer). */
export const MAX_JSON_CHARS = 4 * 1024 * 1024;
/** A call's input JSON: a file the run writes travels in it. */
export const MAX_INPUT_CHARS = 16 * 1024 * 1024;
/** One file read out of the sandbox. */
export const MAX_FILE_BYTES = 64 * 1024 * 1024;
const MAX_PATH_CHARS = 4096;
const MAX_ERROR_CHARS = 4000;
const MAX_PACKAGES = 1000;

export type AppToRunner =
  | { type: 'boot' }
  | { type: 'call'; id: string; tool: string; input: string }
  | { type: 'files'; id: string }
  | { type: 'read'; id: string; path: string };

export type RunnerToApp =
  | { type: 'ready'; protocol: number }
  | { type: 'booted'; packages: string[] }
  | { type: 'boot-failed'; error: string }
  | { type: 'result'; id: string; json: string }
  | { type: 'files'; id: string; json: string }
  | { type: 'read'; id: string; bytes: Uint8Array }
  | { type: 'failed'; id: string; error: string }
  | { type: 'stopped'; error: string };

const ID = /^c\d{1,12}$/;

function record(x: unknown): Record<string, unknown> | null {
  return typeof x === 'object' && x !== null && !Array.isArray(x) && Object.getPrototypeOf(x) === Object.prototype
    ? x as Record<string, unknown>
    : null;
}

function keysAre(o: Record<string, unknown>, keys: readonly string[]): boolean {
  const own = Object.keys(o);
  return own.length === keys.length && keys.every((k) => Object.prototype.hasOwnProperty.call(o, k));
}

const isId = (v: unknown): v is string => typeof v === 'string' && ID.test(v);
const isText = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max;

/** A sandbox path: relative, under the sandbox's home, with no way out of it. */
export function isSandboxPath(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0 && v.length <= MAX_PATH_CHARS && !v.includes('\0') && !v.includes('\\')
    && !v.startsWith('/') && v.split('/').every((seg) => seg !== '..');
}

/** What the runner takes from the app, or null. `tools` are the sandbox's own tool names. */
export function parseAppToRunner(x: unknown, tools: readonly string[]): AppToRunner | null {
  const o = record(x);
  if (!o) return null;
  switch (o['type']) {
    case 'boot':
      return keysAre(o, ['type']) ? { type: 'boot' } : null;
    case 'call':
      return keysAre(o, ['type', 'id', 'tool', 'input']) && isId(o['id']) && typeof o['tool'] === 'string' && tools.includes(o['tool'])
        && isText(o['input'], MAX_INPUT_CHARS)
        ? { type: 'call', id: o['id'], tool: o['tool'], input: o['input'] } : null;
    case 'files':
      return keysAre(o, ['type', 'id']) && isId(o['id']) ? { type: 'files', id: o['id'] } : null;
    case 'read':
      return keysAre(o, ['type', 'id', 'path']) && isId(o['id']) && isSandboxPath(o['path'])
        ? { type: 'read', id: o['id'], path: o['path'] } : null;
    default:
      return null;
  }
}

const clip = (s: string) => s.slice(0, MAX_ERROR_CHARS);

/** What the app takes from the runner, or null. Errors are clipped, never refused for length. */
export function parseRunnerToApp(x: unknown): RunnerToApp | null {
  const o = record(x);
  if (!o) return null;
  switch (o['type']) {
    case 'ready':
      return keysAre(o, ['type', 'protocol']) && o['protocol'] === RUNNER_PROTOCOL ? { type: 'ready', protocol: RUNNER_PROTOCOL } : null;
    case 'booted': {
      const p = o['packages'];
      return keysAre(o, ['type', 'packages']) && Array.isArray(p) && p.length <= MAX_PACKAGES && p.every((n) => isText(n, 200))
        ? { type: 'booted', packages: [...p] as string[] } : null;
    }
    case 'boot-failed':
    case 'stopped':
      return keysAre(o, ['type', 'error']) && typeof o['error'] === 'string' ? { type: o['type'], error: clip(o['error']) } : null;
    case 'result':
    case 'files':
      return keysAre(o, ['type', 'id', 'json']) && isId(o['id']) && isText(o['json'], MAX_JSON_CHARS)
        ? { type: o['type'], id: o['id'], json: o['json'] } : null;
    case 'read':
      return keysAre(o, ['type', 'id', 'bytes']) && isId(o['id']) && o['bytes'] instanceof Uint8Array && o['bytes'].byteLength <= MAX_FILE_BYTES
        ? { type: 'read', id: o['id'], bytes: o['bytes'] } : null;
    case 'failed':
      return keysAre(o, ['type', 'id', 'error']) && isId(o['id']) && typeof o['error'] === 'string'
        ? { type: 'failed', id: o['id'], error: clip(o['error']) } : null;
    default:
      return null;
  }
}

/**
 * The id of a reply that did not parse, when it has a well-formed one: that call is then
 * failed at once, with a reason, rather than left to time out (a timeout restarts the
 * sandbox, and its files go with it).
 */
export function replyId(x: unknown): string | null {
  const o = record(x);
  return o && isId(o['id']) ? o['id'] as string : null;
}

/** Why a file cannot be downloaded: over MAX_FILE_BYTES. The sandbox and its other files stay. */
export function tooLargeToDownload(path: string, size: number): string {
  const mb = (n: number) => (n / (1024 * 1024)).toFixed(1).replace(/\.0$/, '');
  return `${path} is ${mb(size)} MB, more than the ${mb(MAX_FILE_BYTES)} MB a file can be downloaded from the sandbox. `
    + 'The sandbox and its other files are unchanged. Split or compress it in the sandbox (for example with zipfile), then download the parts.';
}

/** The hello the app sends the runner, with the port, and the runner's check of it. */
export function runnerHello(): { type: typeof RUNNER_HELLO; protocol: number } {
  return { type: RUNNER_HELLO, protocol: RUNNER_PROTOCOL };
}

export function isRunnerHello(x: unknown): boolean {
  const o = record(x);
  return !!o && keysAre(o, ['type', 'protocol']) && o['type'] === RUNNER_HELLO && o['protocol'] === RUNNER_PROTOCOL;
}
