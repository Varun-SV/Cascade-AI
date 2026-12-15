import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { CloudStore } from './db.js';
import { loadEnv } from './env.js';
import { RUNNER_DIST, acceptedEncodings, isRunnerRequest, runnerCsp, runnerFile, runnerIndex, runnerMiddleware, runnerRateLimit } from './runner.js';
import { attachSocket } from './socket.js';

const cleanup: Array<() => unknown> = [];
afterEach(async () => { for (const fn of cleanup.splice(0).reverse()) await fn(); });

const APP = 'https://cascadeai.in';
const RUNNER = 'https://cascade-runner.up.railway.app';
const RUNNER_HOST = 'cascade-runner.up.railway.app';

function env(over: Record<string, string> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-runner-'));
  cleanup.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  return loadEnv({
    PORT: '8787', SESSION_SECRET: 'x'.repeat(20), DATA_DIR: dir, WEB_ORIGIN: APP,
    OAUTH_REDIRECT_BASE_URL: 'http://localhost:8787', MAX_COST_PER_RUN_USD: '1', PYTHON_SANDBOX_ORIGIN: RUNNER, ...over,
  });
}

/** A built runner, as vite.runner.config.ts lays it out. */
function fixtureDist(): string {
  const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-runner-dist-'));
  cleanup.push(() => fs.rmSync(dist, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dist, 'assets'));
  fs.mkdirSync(path.join(dist, 'pyodide/v314.0.8'), { recursive: true });
  fs.writeFileSync(path.join(dist, 'runner.html'), '<meta name="cascade-app-origin" content="__CASCADE_APP_ORIGIN__"><script type="module" src="/assets/frame-abc.js"></script>');
  fs.writeFileSync(path.join(dist, 'assets/frame-abc.js'), 'console.log(1)');
  fs.writeFileSync(path.join(dist, 'pyodide/v314.0.8/pyodide.asm.wasm'), Buffer.from([0, 97, 115, 109]));
  fs.writeFileSync(path.join(dist, 'pyodide/v314.0.8/pyodide.asm.wasm.br'), 'BROTLI');
  fs.writeFileSync(path.join(dist, 'pyodide/v314.0.8/pyodide-lock.json'), '{"packages":{}}');
  fs.writeFileSync(path.join(dist, 'pyodide/v314.0.8/pyodide.asm.wasm.gz'), 'GZIP');
  fs.writeFileSync(path.join(dist, 'pyodide/v314.0.8/numpy-2.4.6-cp314-cp314-pyemscripten_2026_0_wasm32.whl'), 'PK');
  return dist;
}

async function listen(handler: http.RequestListener | http.Server): Promise<{ port: number; server: http.Server }> {
  const server = handler instanceof http.Server ? handler : http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanup.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return { port: (server.address() as AddressInfo).port, server };
}

function request(port: number, host: string, p: string, method = 'GET', extra: Record<string, string> = {}): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: p, method, headers: { host, ...extra } }, (res) => {
      let body = '';
      res.setEncoding('latin1');
      res.on('data', (c: string) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

describe('the Python sandbox\'s runner site', () => {
  it('serves the runner page with its CSP and the app\'s origin, and never a cookie', async () => {
    const e = env();
    const app = express();
    const appEnv = e;
    app.use(runnerRateLimit(appEnv), runnerMiddleware(appEnv, fixtureDist()));
    const { port } = await listen(app);
    const page = await request(port, RUNNER_HOST, '/runner.html');
    expect(page.status).toBe(200);
    expect(page.body).toContain(`content="${APP}"`);
    expect(page.headers['content-security-policy']).toBe(runnerCsp(APP));
    expect(page.headers['content-security-policy']).toBe(
      `default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self'; frame-ancestors ${APP}; base-uri 'none'; form-action 'none'`,
    );
    expect(page.headers['x-content-type-options']).toBe('nosniff');
    expect(page.headers['referrer-policy']).toBe('no-referrer');
    expect(page.headers['cross-origin-resource-policy']).toBe('same-origin');
    expect(page.headers['cache-control']).toBe('no-cache');
    expect(page.headers['set-cookie']).toBeUndefined();
    const wasm = await request(port, RUNNER_HOST, '/pyodide/v314.0.8/pyodide.asm.wasm');
    expect(wasm.status).toBe(200);
    expect(wasm.headers['content-type']).toBe('application/wasm');
    expect(wasm.headers['cache-control']).toContain('immutable');
    expect(wasm.headers['content-security-policy']).toBe(runnerCsp(APP));
    expect((await request(port, RUNNER_HOST, '/pyodide/v314.0.8/numpy-2.4.6-cp314-cp314-pyemscripten_2026_0_wasm32.whl')).status).toBe(200);
    expect((await request(port, RUNNER_HOST, '/assets/frame-abc.js')).headers['content-type']).toContain('text/javascript');
  });

  it('answers nothing of the app on its host: no API, login, page or socket, and no other method', async () => {
    const e = env({ CLOUD_DEV_BYPASS: '1' });
    const store = new CloudStore(path.join(e.DATA_DIR, 'cloud.db'));
    cleanup.push(() => store.close());
    const server = http.createServer(createApp(e, store));
    attachSocket(server, e, store);
    const { port } = await listen(server);
    for (const p of ['/', '/index.html', '/api/config', '/api/me', '/auth/dev-login', '/runner.html/../api/me', '/%2e%2e/api/me', '/pyodide/../api/config']) {
      const r = await request(port, RUNNER_HOST, p);
      expect([404, 503], p).toContain(r.status);
      expect(r.headers['content-security-policy'], p).toBe(runnerCsp(APP));
      expect(r.headers['set-cookie'], p).toBeUndefined();
    }
    expect((await request(port, RUNNER_HOST, '/auth/dev-login', 'POST')).status).toBe(405);
    expect((await request(port, RUNNER_HOST, '/api/runs', 'PUT')).status).toBe(405);
    // The app's own host is unchanged.
    const config = await request(port, 'cascadeai.in', '/api/config');
    expect(config.status).toBe(200);
    expect(JSON.parse(config.body)).toMatchObject({ sandboxRuntimes: { python: true, linux: true }, pythonSandboxOrigin: RUNNER });
    // Only the app's own frame protection: none of the runner's policy.
    expect(config.headers['content-security-policy']).toBe("frame-ancestors 'self'");
    expect(config.headers['x-frame-options']).toBe('SAMEORIGIN');
    // socket.io: refused on the runner's host, answered on the app's.
    expect((await request(port, RUNNER_HOST, '/socket.io/?EIO=4&transport=polling')).status).toBe(403);
    expect((await request(port, 'cascadeai.in', '/socket.io/?EIO=4&transport=polling')).status).toBe(200);
  });

  it('says it is not built when the runner files are missing, and serves nothing when Python is off', async () => {
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-runner-empty-'));
    cleanup.push(() => fs.rmSync(empty, { recursive: true, force: true }));
    const a = express();
    const aEnv = env();
    a.use(runnerRateLimit(aEnv), runnerMiddleware(aEnv, empty));
    const { port } = await listen(a);
    expect((await request(port, RUNNER_HOST, '/runner.html')).status).toBe(503);
    const b = express();
    const bEnv = env({ PYTHON_SANDBOX: 'off' });
    b.use(runnerRateLimit(bEnv), runnerMiddleware(bEnv, fixtureDist()));
    b.use((_req, res) => { res.status(200).send('the app'); });
    const off = await listen(b);
    const r = await request(off.port, RUNNER_HOST, '/runner.html');
    expect(r.status).toBe(404);
    expect(r.body).toMatch(/turned off/);
    // Still the runner's host, never the app's.
    expect((await request(off.port, RUNNER_HOST, '/')).body).not.toContain('the app');
  });

  it('sends the build\'s compressed copy to a browser that takes it, and never serves the copies by name', async () => {
    const app = express();
    const appEnv = env();
    app.use(runnerRateLimit(appEnv), runnerMiddleware(appEnv, fixtureDist()));
    const { port } = await listen(app);
    const wasm = '/pyodide/v314.0.8/pyodide.asm.wasm';
    const br = await request(port, RUNNER_HOST, wasm, 'GET', { 'accept-encoding': 'gzip, deflate, br' });
    expect([br.headers['content-encoding'], br.body, br.headers['content-type'], br.headers.vary]).toEqual(['br', 'BROTLI', 'application/wasm', 'Accept-Encoding']);
    const gz = await request(port, RUNNER_HOST, wasm, 'GET', { 'accept-encoding': 'br;q=0, gzip' });
    expect([gz.headers['content-encoding'], gz.body]).toEqual(['gzip', 'GZIP']);
    const plain = await request(port, RUNNER_HOST, wasm, 'GET', { 'accept-encoding': 'identity' });
    expect(plain.headers['content-encoding']).toBeUndefined();
    expect(plain.body).toBe('\0asm');
    // A file the build left uncompressed (a wheel) goes as it is.
    const whl = await request(port, RUNNER_HOST, '/pyodide/v314.0.8/numpy-2.4.6-cp314-cp314-pyemscripten_2026_0_wasm32.whl', 'GET', { 'accept-encoding': 'br' });
    expect([whl.status, whl.headers['content-encoding'], whl.body]).toEqual([200, undefined, 'PK']);
    expect((await request(port, RUNNER_HOST, `${wasm}.br`)).status).toBe(404);
    expect([...acceptedEncodings('gzip;q=0.5, BR, x;q=0, ;')]).toEqual(['gzip', 'br']);
  });

  it('has the browser revalidate the package lock, which changes with the build, and keeps the pinned files immutable', async () => {
    const app = express();
    const appEnv = env();
    app.use(runnerRateLimit(appEnv), runnerMiddleware(appEnv, fixtureDist()));
    const { port } = await listen(app);
    const lock = await request(port, RUNNER_HOST, '/pyodide/v314.0.8/pyodide-lock.json');
    expect([lock.status, lock.headers['cache-control']]).toEqual([200, 'no-cache']);
    expect(lock.headers.etag).toBeTruthy();
    const again = await request(port, RUNNER_HOST, '/pyodide/v314.0.8/pyodide-lock.json', 'GET', { 'if-none-match': String(lock.headers.etag) });
    expect(again.status).toBe(304);
    expect((await request(port, RUNNER_HOST, '/pyodide/v314.0.8/pyodide.asm.wasm')).headers['cache-control']).toContain('immutable');
  });

  it('limits how often one address can fetch from the runner, and leaves the app\'s own host alone', async () => {
    const e = env();
    const app = express();
    app.use(runnerRateLimit(e, { limit: 3 }), runnerMiddleware(e, fixtureDist()));
    app.use((_req, res) => { res.status(200).send('the app'); });
    const { port } = await listen(app);
    const codes: number[] = [];
    for (let i = 0; i < 4; i++) codes.push((await request(port, RUNNER_HOST, '/runner.html')).status);
    expect(codes).toEqual([200, 200, 200, 429]);
    for (let i = 0; i < 5; i++) expect((await request(port, 'cascadeai.in', '/')).status).toBe(200);
  });

  it('lists the build\'s own files, by URL path, and nothing outside it', () => {
    const dist = fixtureDist();
    fs.writeFileSync(path.join(dist, '.hidden'), 'x');
    const index = runnerIndex(dist);
    expect([...index.keys()].sort()).toEqual([
      '/assets/frame-abc.js', '/pyodide/v314.0.8/numpy-2.4.6-cp314-cp314-pyemscripten_2026_0_wasm32.whl', '/pyodide/v314.0.8/pyodide-lock.json',
      '/pyodide/v314.0.8/pyodide.asm.wasm', '/pyodide/v314.0.8/pyodide.asm.wasm.br', '/pyodide/v314.0.8/pyodide.asm.wasm.gz', '/runner.html',
    ]);
    expect(index.get('/runner.html')).toBe(path.join(dist, 'runner.html'));
    expect(runnerIndex(path.join(dist, 'nope')).size).toBe(0);
  });

  it('routes only the runner origin\'s exact host to it', () => {
    const e = env();
    expect(isRunnerRequest(e, RUNNER_HOST)).toBe(true);
    expect(isRunnerRequest(e, 'Cascade-Runner.up.railway.app')).toBe(true);
    expect(isRunnerRequest(e, 'cascadeai.in')).toBe(false);
    expect(isRunnerRequest(e, undefined)).toBe(false);
    expect(isRunnerRequest(e, `${RUNNER_HOST}:8080`)).toBe(false);
    expect(isRunnerRequest(env({ PYTHON_SANDBOX_ORIGIN: 'https://runner.cascadeai.in' }), 'runner.cascadeai.in')).toBe(false);
  });

  it('maps only the page, built scripts and pinned Pyodide files, with no way out of them', () => {
    const d = '/dist';
    expect(runnerFile('/runner.html', d)).toBe('/dist/runner.html');
    expect(runnerFile('/assets/worker-Ab_9.js', d)).toBe('/dist/assets/worker-Ab_9.js');
    expect(runnerFile('/pyodide/v314.0.8/python_stdlib.zip', d)).toBe('/dist/pyodide/v314.0.8/python_stdlib.zip');
    expect(runnerFile('/pyodide/v314.0.8/pyodide-lock.json', d)).toBe('/dist/pyodide/v314.0.8/pyodide-lock.json');
    for (const bad of ['/', '/index.html', '/api/me', '/assets/x.css', '/assets/../runner.html', '/pyodide/v314.0.8/../../etc/passwd',
      '/pyodide/v314.0.8/%2e%2e/x.json', '/pyodide/v314.0.8/a%00.json', '/pyodide/v314.0.8/a%5c..%5cb.json', '/pyodide/latest/x.json',
      '/pyodide/v314.0.8/sub/x.json', '/runner.html%', '/assets/./x.js']) {
      expect(runnerFile(bad, d), bad).toBeNull();
    }
    expect(RUNNER_DIST.endsWith(path.join('web', 'dist-runner'))).toBe(true);
  });
});
