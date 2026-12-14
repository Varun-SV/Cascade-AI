// The Python sandbox's runner site.
//
// Python (Pyodide) runs code the model wrote, and Pyodide hands that code the page's
// JavaScript: fetch, XHR, WebSocket. On the app's own origin that would be the user's
// session. So Python runs on a SEPARATE SITE (PYTHON_SANDBOX_ORIGIN), in a hidden iframe
// the app opens, and this server answers that site's host name with this middleware
// alone, mounted before everything else:
//
//   - only the runner page, its scripts and the pinned Pyodide files are served, from
//     cloud/web/dist-runner (vite.runner.config.ts); every other path is 404, and every
//     method but GET and HEAD is 405, so no API, login or socket is reachable there;
//   - no cookie is ever set or read on it;
//   - every response carries a CSP that lets the page run only its own scripts and
//     WebAssembly, connect only to its own (static) origin, and be framed only by the app.
//
// Hosted on the same service, routed by the Host header, so one deploy serves both.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { CloudEnv } from './env.js';
import { runnerOriginProblem, sandboxRuntimes } from './sandbox-runtimes.js';

export const RUNNER_DIST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../web/dist-runner');

type RunnerEnv = Pick<CloudEnv, 'BROWSER_SANDBOX' | 'PYTHON_SANDBOX' | 'LINUX_SANDBOX' | 'PYTHON_SANDBOX_ORIGIN' | 'WEB_ORIGIN'>;

/** The runner page's CSP: its own scripts and WebAssembly, its own origin, framed only by the app. */
export function runnerCsp(appOrigin: string): string {
  return [
    "default-src 'none'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "worker-src 'self'",
    "connect-src 'self'",
    `frame-ancestors ${new URL(appOrigin).origin}`,
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
}

/**
 * The runner's host (host[:port]) whenever PYTHON_SANDBOX_ORIGIN names a usable one, Python
 * on or off: requests for it are the runner's either way, and never reach the app.
 */
export function runnerHost(env: RunnerEnv): string | null {
  if (runnerOriginProblem(env.PYTHON_SANDBOX_ORIGIN, env.WEB_ORIGIN) !== null) return null;
  return new URL(env.PYTHON_SANDBOX_ORIGIN!.trim()).host.toLowerCase();
}

export function isRunnerRequest(env: RunnerEnv, hostHeader: string | undefined): boolean {
  const host = runnerHost(env);
  return host !== null && (hostHeader ?? '').trim().toLowerCase() === host;
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.wasm': 'application/wasm',
  '.zip': 'application/zip',
  '.whl': 'application/zip',
  '.json': 'application/json; charset=utf-8',
};

/**
 * The file under `dist` a runner URL path names, or null. Only three shapes exist: the page,
 * a built script, and a file of the pinned Pyodide folder; nothing else, and no way out of them.
 */
export function runnerFile(urlPath: string, dist: string = RUNNER_DIST): string | null {
  let p: string;
  try { p = decodeURIComponent(urlPath); } catch { return null; }
  if (p.includes('\0') || p.includes('\\') || p.split('/').some((seg) => seg === '..' || seg === '.')) return null;
  const ok = p === '/runner.html'
    || /^\/assets\/[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*\.js$/.test(p)
    || /^\/pyodide\/v\d+\.\d+\.\d+\/[A-Za-z0-9_+-]+(\.[A-Za-z0-9_+-]+)*\.(mjs|wasm|zip|whl|json)$/.test(p);
  return ok ? path.join(dist, p) : null;
}

/** The encodings an Accept-Encoding header allows (a q of 0 refuses one). */
export function acceptedEncodings(header: string | string[] | undefined): Set<string> {
  const out = new Set<string>();
  for (const part of String(header ?? '').split(',')) {
    const [name, ...params] = part.split(';').map((x) => x.trim().toLowerCase());
    if (!name) continue;
    const q = params.find((x) => x.startsWith('q='));
    if (q !== undefined && !(Number(q.slice(2)) > 0)) continue;
    out.add(name);
  }
  return out;
}

function escapeAttr(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Answers every request for the runner's host. Mount first: nothing after it sees one. */
export function runnerMiddleware(env: RunnerEnv, dist: string = RUNNER_DIST): RequestHandler {
  const appOrigin = new URL(env.WEB_ORIGIN).origin;
  const csp = runnerCsp(appOrigin);
  return (req: Request, res: Response, next: NextFunction) => {
    if (!isRunnerRequest(env, req.headers.host)) return next();
    res.set({
      'Content-Security-Policy': csp,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), usb=(), serial=(), hid=(), bluetooth=(), payment=(), clipboard-read=(), clipboard-write=(), display-capture=(), fullscreen=()',
    });
    const send = (status: number, text: string) => { res.status(status).type('text/plain').set('Cache-Control', 'no-store').send(text); };
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.set('Allow', 'GET, HEAD'); send(405, 'Not allowed here.'); return; }
    if (!sandboxRuntimes(env).python) { send(404, 'The Python sandbox is turned off on this server.'); return; }
    const file = runnerFile(req.path, dist);
    if (!file) { send(404, 'Not found.'); return; }
    if (!fs.existsSync(path.join(dist, 'runner.html'))) { send(503, 'The Python sandbox is not built on this server.'); return; }
    let body: Buffer;
    try { body = fs.readFileSync(file); } catch { send(404, 'Not found.'); return; }
    const type = TYPES[path.extname(file)] ?? 'application/octet-stream';
    res.status(200).type(type);
    if (file.endsWith('.html')) {
      res.set('Cache-Control', 'no-cache');
      res.send(body.toString('utf8').replaceAll('__CASCADE_APP_ORIGIN__', escapeAttr(appOrigin)));
      return;
    }
    // The trimmed lock lists the packages this build ships, which changes with the build
    // (CASCADE_PYODIDE_PACKAGES) under the same versioned URL: revalidated on every load
    // (its ETag makes that a 304). The WebAssembly, scripts and wheels are pinned: immutable.
    res.set('Cache-Control', path.basename(file) === 'pyodide-lock.json' ? 'no-cache' : 'public, max-age=31536000, immutable');
    // A compressed copy from the build, when there is one and the browser takes it.
    const accepts = acceptedEncodings(req.headers['accept-encoding']);
    for (const [encoding, ext] of [['br', '.br'], ['gzip', '.gz']] as const) {
      if (!accepts.has(encoding)) continue;
      let packed: Buffer;
      try { packed = fs.readFileSync(file + ext); } catch { continue; }
      res.set({ 'Content-Encoding': encoding, Vary: 'Accept-Encoding' });
      res.send(packed);
      return;
    }
    res.set('Vary', 'Accept-Encoding');
    res.send(body);
  };
}
