// Where the Python sandbox runs in the desktop app: a page of its own, under a scheme of its own.
//
// Python (Pyodide) runs code a model wrote, and hands that code the page's JavaScript. In the
// app's own page that would be the app's bridge to this computer. So it runs in a hidden frame
// under sandbox://python, which is another origin: it has no preload, no bridge, and a policy
// that lets it load only the files served here. The website does the same with a site of its
// own (cloud/server/src/runner.ts).

import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';

export const RUNNER_SCHEME = 'sandbox';
export const RUNNER_ORIGIN = 'sandbox://python';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.wasm': 'application/wasm', '.zip': 'application/zip', '.whl': 'application/zip', '.json': 'application/json; charset=utf-8',
};

/** The file a path names, or null. Only three shapes exist: the page, a built script, and a file of the Pyodide folder. */
export function runnerFile(path: string): string | null {
  return path === '/runner.html'
    || /^\/assets\/[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*\.js$/.test(path)
    || /^\/pyodide\/v\d+\.\d+\.\d+\/[A-Za-z0-9_+-]+(\.[A-Za-z0-9_+-]+)*\.(mjs|wasm|zip|whl|json)$/.test(path) ? path : null;
}

/** Its own scripts and WebAssembly, its own files, framed only by the app. */
export const runnerPolicy = (appOrigin: string): string => [
  "default-src 'none'", "script-src 'self' 'wasm-unsafe-eval'", "worker-src 'self'", "connect-src 'self'",
  // A scheme of the app's own can be named only as a whole. Nothing but the app's page is under it.
  `frame-ancestors ${appOrigin.startsWith('http') ? appOrigin : `${appOrigin.split(':')[0]}:`}`, "base-uri 'none'", "form-action 'none'",
].join('; ');

export const hasRunner = (dir: string): boolean => existsSync(join(dir, 'runner.html'));

/** Answers a request under the scheme from the build in `dir`. */
export async function serveRunner(request: { url: string; method: string }, dir: string, appOrigin: string): Promise<Response> {
  const headers = { 'Content-Security-Policy': runnerPolicy(appOrigin), 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
  const no = (status: number): Response => new Response('Not found.', { status, headers });
  if (request.method !== 'GET') return no(405);
  const url = new URL(request.url);
  const path = url.host === 'python' ? runnerFile(url.pathname) : null;
  if (!path) return no(404);
  try {
    const file = await readFile(join(dir, path));
    const body = path === '/runner.html' ? file.toString('utf8').replaceAll('__CASCADE_APP_ORIGIN__', appOrigin) : new Uint8Array(file);
    return new Response(body, { headers: { ...headers, 'Content-Type': TYPES[extname(path)] ?? 'application/octet-stream' } });
  } catch { return no(404); }
}

/** Whether a frame of the sandbox may go to an address: only its own page. Going elsewhere could carry something out in the address. */
export const leavesRunner = (from: string, to: string): boolean => from.startsWith(`${RUNNER_ORIGIN}/`) && !to.startsWith(`${RUNNER_ORIGIN}/`);
