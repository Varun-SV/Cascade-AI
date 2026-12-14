import { describe, expect, it } from 'vitest';
import { loadEnv } from './env.js';
import { runnerOriginProblem, sandboxRuntimes, siteOf } from './sandbox-runtimes.js';

const base = { PORT: '8787', SESSION_SECRET: 'x'.repeat(20), DATA_DIR: '/tmp/x', OAUTH_REDIRECT_BASE_URL: 'http://localhost:8787', MAX_COST_PER_RUN_USD: '1' };

describe('which sandboxes in the browser are offered', () => {
  it('groups hosts by site the way a browser does, shared hosting suffixes included', () => {
    expect(siteOf('cascadeai.in')).toBe('cascadeai.in');
    expect(siteOf('www.cascadeai.in')).toBe('cascadeai.in');
    expect(siteOf('runner.cascadeai.in')).toBe('cascadeai.in');
    expect(siteOf('cascade-runner.up.railway.app')).toBe('cascade-runner.up.railway.app');
    expect(siteOf('a.b.up.railway.app')).toBe('b.up.railway.app');
    expect(siteOf('example.co.uk')).toBe('example.co.uk');
    expect(siteOf('127.0.0.1')).toBe('127.0.0.1');
    expect(siteOf('sandbox.localhost')).toBe('localhost');
  });

  it('takes a runner origin only on another site, as an origin, over https or on loopback', () => {
    const app = 'https://cascadeai.in';
    expect(runnerOriginProblem('https://cascade-runner.up.railway.app', app)).toBeNull();
    expect(runnerOriginProblem('https://cascade-runner.up.railway.app/', app)).toBeNull();
    expect(runnerOriginProblem(undefined, app)).toMatch(/not set/);
    expect(runnerOriginProblem('  ', app)).toMatch(/not set/);
    expect(runnerOriginProblem('nope', app)).toMatch(/not a URL/);
    expect(runnerOriginProblem('https://cascade-runner.up.railway.app/runner.html', app)).toMatch(/no path/);
    expect(runnerOriginProblem('http://cascade-runner.up.railway.app', app)).toMatch(/https/);
    expect(runnerOriginProblem('https://cascadeai.in', app)).toMatch(/own origin/);
    expect(runnerOriginProblem('https://runner.cascadeai.in', app)).toMatch(/own site/);
    expect(runnerOriginProblem('http://127.0.0.1:5174', 'http://localhost:5173')).toBeNull();
    expect(runnerOriginProblem('http://sandbox.localhost:5173', 'http://localhost:5173')).toMatch(/own site/);
  });

  it('keeps BROWSER_SANDBOX as the master switch, with Python and Linux each off on their own', () => {
    const on = { ...base, WEB_ORIGIN: 'https://cascadeai.in', PYTHON_SANDBOX_ORIGIN: 'https://cascade-runner.up.railway.app' };
    expect(sandboxRuntimes(loadEnv(on))).toEqual({ python: true, linux: true, pythonOrigin: 'https://cascade-runner.up.railway.app' });
    expect(sandboxRuntimes(loadEnv({ ...on, BROWSER_SANDBOX: 'off' }))).toEqual({ python: false, linux: false, pythonOrigin: null });
    expect(sandboxRuntimes(loadEnv({ ...on, PYTHON_SANDBOX: 'off' }))).toEqual({ python: false, linux: true, pythonOrigin: null });
    expect(sandboxRuntimes(loadEnv({ ...on, LINUX_SANDBOX: 'off' }))).toMatchObject({ python: true, linux: false });
    // No runner on its own site: Python is off, never on the app's origin; Linux is unaffected.
    const { PYTHON_SANDBOX_ORIGIN: _, ...noRunner } = on;
    expect(sandboxRuntimes(loadEnv(noRunner))).toEqual({ python: false, linux: true, pythonOrigin: null });
    expect(sandboxRuntimes(loadEnv({ ...on, PYTHON_SANDBOX_ORIGIN: 'https://www.cascadeai.in' }))).toMatchObject({ python: false });
  });
});
