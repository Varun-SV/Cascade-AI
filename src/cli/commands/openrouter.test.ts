import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfigManager } from '../../config/index.js';
import { loadGlobalCredentials, saveGlobalCredentials } from '../../config/global-credentials.js';
import { browserIsHere, openRouterStatusText, signInOpenRouter, signOutOpenRouter } from './openrouter.js';

const opened = vi.hoisted(() => ({ url: '' }));
vi.mock('../../auth/chatgpt/index.js', async (original) => ({ ...(await original<object>()), openSystemBrowser: (url: string) => { opened.url = url; return true; } }));

let dir: string;
let work: string;
let account: Record<string, unknown>;
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status });
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openrouter-cli-'));
  work = path.join(dir, 'work');
  fs.mkdirSync(work);
  vi.stubEnv('CASCADE_GLOBAL_DIR', path.join(dir, 'global'));
  account = { is_free_tier: true, limit_remaining: null, free_model_daily_requests: { used: 13, limit: 50, remaining: 37 } };
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    if (url.endsWith('/auth/keys')) return (JSON.parse(String(init.body)) as { code: string }).code === 'good' ? json({ key: 'sk-or-v1-new' }) : json({}, 403);
    if (url.endsWith('/key')) return new Headers(init.headers).get('authorization') === 'Bearer sk-or-v1-new' ? json({ data: account }) : json({}, 401);
    throw new Error(`asked ${url}`);
  });
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); fs.rmSync(dir, { recursive: true, force: true }); });

const keys = () => loadGlobalCredentials(path.join(dir, 'global'));

describe('cascade openrouter', () => {
  it('signs in with a code that is typed, and says what the account can do', async () => {
    const shown: string[] = [];
    const text = await signInOpenRouter((t) => shown.push(t), work, { askForCode: async () => 'good' });
    expect(text).toMatch(/^✓ OpenRouter is connected\.\n {2}Free account: Cascade uses free models only\.\n {2}Free models today: 37 of 50 requests left/);
    expect(shown[0]).toMatch(/free models may keep it and train on it/);
    expect(shown[1]).toMatch(/https:\/\/openrouter\.ai\/auth\?code_challenge=/);
    expect(keys().find((p) => p.type === 'openrouter')).toMatchObject({ apiKey: 'sk-or-v1-new' });
    expect(await openRouterStatusText(work)).toMatch(/^OpenRouter: connected\n {2}Free account/);
  });

  it('comes back from the browser of this computer', async () => {
    const done = signInOpenRouter(() => {}, work);
    await vi.waitFor(() => expect(opened.url).toContain('callback_url='));
    const { searchParams } = new URL(opened.url);
    const back = new URL(searchParams.get('callback_url')!);
    http.get({ host: '127.0.0.1', port: back.port, path: `${back.pathname}?code=good&state=${searchParams.get('state')}`, headers: { host: back.host } }).on('error', () => undefined);
    expect(await done).toMatch(/^✓/);
  });

  it('leaves the other providers as they are, a compatible endpoint above all, and takes only its own away', async () => {
    saveGlobalCredentials(path.join(dir, 'global'), [{ type: 'openai-compatible', baseUrl: 'https://api.groq.com/openai/v1', apiKey: 'gsk_1' }, { type: 'openai', apiKey: 'sk-1' }]);
    await signInOpenRouter(() => {}, work, { askForCode: async () => 'good' });
    expect(keys().map((p) => [p.type, p.apiKey]).sort()).toEqual([['openai', 'sk-1'], ['openai-compatible', 'gsk_1'], ['openrouter', 'sk-or-v1-new']]);
    expect(await signOutOpenRouter(work)).toMatch(/^✓.*still valid until you delete it at https:\/\/openrouter\.ai\/settings\/keys/);
    expect(keys().map((p) => p.type).sort()).toEqual(['openai', 'openai-compatible']);
    expect(await signOutOpenRouter(work)).toBe('OpenRouter was not connected.');
  });

  it('says what went wrong, and keeps the key there was', async () => {
    await signInOpenRouter(() => {}, work, { askForCode: async () => 'good' });
    expect(await signInOpenRouter(() => {}, work, { askForCode: async () => 'stale' })).toMatch(/^Couldn't connect OpenRouter: .*did not take the code/);
    expect(keys().find((p) => p.type === 'openrouter')?.apiKey).toBe('sk-or-v1-new');
  });

  it('says so when it is not connected, and when the key was deleted at OpenRouter', async () => {
    expect(await openRouterStatusText(work)).toMatch(/not connected.*cascade openrouter signin/);
    saveGlobalCredentials(path.join(dir, 'global'), [{ type: 'openrouter', apiKey: 'sk-or-v1-gone' }]);
    expect(await openRouterStatusText(work)).toMatch(/not accepted any more/);
  });

  it('takes a key from the environment on a fresh machine', async () => {
    vi.stubEnv('OPENROUTER_API_KEY', 'sk-or-v1-env');
    const cm = new ConfigManager(work);
    await cm.load();
    expect(cm.getConfig().providers).toContainEqual(expect.objectContaining({ type: 'openrouter', apiKey: 'sk-or-v1-env' }));
  });

  it('asks for a code over SSH, where the browser is on another computer', () => {
    expect(browserIsHere({})).toBe(true);
    expect(browserIsHere({ SSH_CONNECTION: '10.0.0.1 1 10.0.0.2 22' })).toBe(false);
  });
});
