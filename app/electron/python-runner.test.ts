import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hasRunner, leavesRunner, runnerPolicy, serveRunner } from './python-runner.js';

let dir = '';
beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-runner-'));
  fs.writeFileSync(path.join(dir, 'runner.html'), '<meta content="__CASCADE_APP_ORIGIN__">');
  fs.writeFileSync(path.join(dir, 'secret.txt'), 'no');
  fs.mkdirSync(path.join(dir, 'pyodide/v1.2.3'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'pyodide/v1.2.3/core.wasm'), 'wasm');
});
afterAll(() => { fs.rmSync(dir, { recursive: true, force: true }); });
const get = (at: string, method = 'GET') => serveRunner({ url: `sandbox://python${at}`, method }, dir, 'app://.');

describe('the page the Python sandbox runs in', () => {
  it('is told which page it answers, and may load only what is served beside it', async () => {
    const page = await get('/runner.html');
    expect(await page.text()).toBe('<meta content="app://.">');
    const policy = page.headers.get('Content-Security-Policy')!;
    for (const rule of ["default-src 'none'", "connect-src 'self'", 'frame-ancestors app:']) expect(policy).toContain(rule);
    expect(runnerPolicy('http://localhost:5173')).toContain('frame-ancestors http://localhost:5173');
    expect((await get('/pyodide/v1.2.3/core.wasm')).headers.get('Content-Type')).toBe('application/wasm');
  });

  it('serves nothing else', async () => {
    for (const at of ['/secret.txt', '/pyodide/v1.2.3/..%2f..%2fsecret.json', '/pyodide/v1.2.3/%2e%2e/x.json', '/', '/assets/gone.js']) expect([at, (await get(at)).status]).toEqual([at, 404]);
    expect((await get('/runner.html', 'POST')).status).toBe(405);
    expect((await serveRunner({ url: 'sandbox://other/runner.html', method: 'GET' }, dir, 'app://.')).status).toBe(404);
    expect([hasRunner(dir), hasRunner(path.join(dir, 'none'))]).toEqual([true, false]);
  });

  it('can\'t be left for another address, which could carry something out', () => {
    expect(leavesRunner('sandbox://python/runner.html', 'https://example.com/?what=it-knows')).toBe(true);
    expect(leavesRunner('sandbox://python/runner.html', 'app://./index.html')).toBe(true);
    expect(leavesRunner('sandbox://python/runner.html', 'sandbox://python/runner.html')).toBe(false);
    expect(leavesRunner('app://./index.html', 'https://cascadeai.in/')).toBe(false);
  });
});
