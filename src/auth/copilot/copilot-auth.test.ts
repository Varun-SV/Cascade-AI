import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { withPlans } from '../../config/index.js';
import { CascadeRouter } from '../../core/router/index.js';
import { copilotKitDir } from '../../providers/copilot/kit.js';
import { CopilotAccount, copilotReady, readCopilotAccount } from './account.js';
import { askForDeviceCode, awaitDevice, renew, tokenForCode, type FetchLike } from './github.js';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'copilot-auth-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
/** Answers one after another, and keeps what it was asked. */
function github(...answers: Array<unknown>) {
  const asked: Array<[string, Record<string, string>]> = [];
  const fetchIt: FetchLike = async (url, init) => {
    asked.push([String(url), init?.body ? JSON.parse(String(init.body)) as Record<string, string> : {}]);
    const next = answers.shift();
    if (next instanceof Error) throw next;
    return next instanceof Response ? next : json(next);
  };
  return { fetchIt, asked };
}
const token = { access_token: 'ghu_1', expires_in: 28_800, refresh_token: 'ghr_1', refresh_token_expires_in: 15_897_600, token_type: 'bearer', scope: '' };
const HOUR = 3_600_000;

describe('signing in with a code', () => {
  it('shows a code, waits as long as GitHub asks for, and gets a token without any secret', async () => {
    const { fetchIt, asked } = github({ device_code: 'dev', user_code: 'WDJB-MJHT', verification_uri: 'https://github.com/login/device', expires_in: 900, interval: 5 },
      { error: 'authorization_pending' }, new Error('no network'), { error: 'slow_down', interval: 10 }, token);
    const code = await askForDeviceCode('Iv1', fetchIt, undefined, 0);
    expect(code).toEqual({ deviceCode: 'dev', userCode: 'WDJB-MJHT', url: 'https://github.com/login/device', expiresAt: 900_000, intervalMs: 5_000 });
    const pauses: number[] = [];
    const got = await awaitDevice('Iv1', code, { fetch: fetchIt, sleep: async (ms) => { pauses.push(ms); }, now: () => 1_000 });
    expect(got).toEqual({ accessToken: 'ghu_1', refreshToken: 'ghr_1', expiresAt: 1_000 + 8 * HOUR });
    expect(pauses).toEqual([5_000, 5_000, 5_000, 10_000]);
    expect(asked[1]).toEqual(['https://github.com/login/oauth/access_token', { client_id: 'Iv1', device_code: 'dev', grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }]);
    expect(JSON.stringify(asked)).not.toContain('secret');
  });

  it.each([
    [{ error: 'access_denied' }, 'cancelled', /cancelled at GitHub/], [{ error: 'expired_token' }, 'cancelled', /not used in time/], [{ error: 'device_flow_disabled', error_description: 'Device Flow must be enabled' }, 'failed', /must be enabled/],
  ])('ends with %j', async (answer, kind, words) => {
    const { fetchIt } = github(answer);
    await expect(awaitDevice('Iv1', { deviceCode: 'd', userCode: 'u', url: '', expiresAt: 9e15, intervalMs: 1 }, { fetch: fetchIt, sleep: async () => {} })).rejects.toMatchObject({ kind, message: expect.stringMatching(words) as string });
  });

  it('ends when its time is up, or when it is stopped, and only ever opens a page of GitHub', async () => {
    let now = 0;
    const late = github(...Array.from({ length: 9 }, () => ({ error: 'authorization_pending' })));
    await expect(awaitDevice('Iv1', { deviceCode: 'd', userCode: 'u', url: '', expiresAt: 10_000, intervalMs: 5_000 }, { fetch: late.fetchIt, sleep: async (ms) => { now += ms; }, now: () => now })).rejects.toMatchObject({ kind: 'cancelled' });
    expect(late.asked).toHaveLength(2);
    const stop = new AbortController();
    const waiting = awaitDevice('Iv1', { deviceCode: 'd', userCode: 'u', url: '', expiresAt: 9e15, intervalMs: 60_000 }, { signal: stop.signal });
    stop.abort();
    await expect(waiting).rejects.toMatchObject({ name: 'AbortError' });
    expect((await askForDeviceCode('Iv1', github({ device_code: 'd', user_code: 'u', verification_uri: 'https://evil.example/login' }).fetchIt)).url).toBe('https://github.com/login/device');
  });

  it('changes what a web app was sent back with for a token', async () => {
    const { fetchIt, asked } = github(token);
    await tokenForCode({ clientId: 'Iv1', clientSecret: 's3', redirectUri: 'https://x/cb' }, 'the-code', 'the-verifier', fetchIt);
    expect(asked[0]![1]).toEqual({ client_id: 'Iv1', client_secret: 's3', code: 'the-code', redirect_uri: 'https://x/cb', code_verifier: 'the-verifier' });
    await expect(tokenForCode({ clientId: 'Iv1', clientSecret: 's3', redirectUri: 'x' }, 'c', 'v', github({ error: 'bad_verification_code' }).fetchIt)).rejects.toMatchObject({ kind: 'failed' });
    await expect(renew('Iv1', 'ghr', undefined, github(json({}, 502)).fetchIt)).rejects.toMatchObject({ kind: 'unavailable' });
    // A firewall in between answers for GitHub.
    await expect(askForDeviceCode('Iv1', github(json({ message: 'Blocked by your company' }, 403)).fetchIt)).rejects.toMatchObject({ kind: 'unavailable', message: expect.stringContaining('HTTP 403: Blocked by your company') as string });
  });
});

describe('the account of this computer', () => {
  const signedIn = async (answers: unknown[] = [], at = { now: 0 }) => {
    const { fetchIt, asked } = github({ login: 'octo' }, ...answers);
    const account = new CopilotAccount(dir, { fetch: fetchIt, now: () => at.now });
    expect(await account.signIn('Iv1', { accessToken: 'ghu_1', refreshToken: 'ghr_1', expiresAt: 8 * HOUR })).toBe('octo');
    return { account, asked, at };
  };
  const renewed = { ...token, access_token: 'ghu_2', refresh_token: 'ghr_2' };

  it('is kept for its owner only, and makes Copilot one of the providers while it lasts', async () => {
    expect(withPlans([{ type: 'copilot' }, { type: 'openai', apiKey: 'k' }], dir)).toEqual([{ type: 'openai', apiKey: 'k' }]);
    const { account } = await signedIn();
    // Signed in, but GitHub's kit has not arrived: no request could go there yet.
    expect([withPlans([], dir), account.ready(), copilotReady(dir, 0)]).toEqual([[], false, true]);
    fs.mkdirSync(copilotKitDir(dir), { recursive: true });
    fs.writeFileSync(path.join(copilotKitDir(dir), 'complete'), 'now');
    if (process.platform !== 'win32') expect(fs.statSync(path.join(dir, 'copilot-account.json')).mode & 0o777).toBe(0o600);
    expect(withPlans([{ type: 'openai', apiKey: 'k' }], dir)).toEqual([{ type: 'openai', apiKey: 'k' }, { type: 'copilot', label: 'GitHub Copilot' }]);
    expect(await account.token()).toEqual({ kind: 'token', accessToken: 'ghu_1', expiresIn: 8 * 3600 });
    expect(await account.signOut()).toBe(true);
    expect([copilotReady(dir), await account.signOut(), readCopilotAccount(dir)]).toEqual([false, false, undefined]);
    await expect(account.token()).rejects.toMatchObject({ kind: 'sign_in_required' });
  });

  it('is renewed before an hour is left, once for all who ask together', async () => {
    const { account, asked, at } = await signedIn([renewed]);
    at.now = 7 * HOUR;
    const all = await Promise.all([account.token(), account.token(), new CopilotAccount(dir, { fetch: async () => { throw new Error('must not ask'); }, now: () => at.now }).token()]);
    expect(all.map((one) => one.accessToken)).toEqual(['ghu_2', 'ghu_2', 'ghu_2']);
    expect(asked.slice(1)).toEqual([['https://github.com/login/oauth/access_token', { client_id: 'Iv1', grant_type: 'refresh_token', refresh_token: 'ghr_1' }]]);
    expect(readCopilotAccount(dir)).toMatchObject({ login: 'octo', accessToken: 'ghu_2', refreshToken: 'ghr_2', expiresAt: 15 * HOUR });
  });

  it('takes a renewed token as it is, also one that is not good for long', async () => {
    const { account, at } = await signedIn([{ ...renewed, expires_in: 1800 }]);
    at.now = 8 * HOUR;
    expect(await account.token()).toEqual({ kind: 'token', accessToken: 'ghu_2', expiresIn: 1800 });
  });

  it('asks for a new sign-in where GitHub renews no more, and keeps it where GitHub just can\'t be reached', async () => {
    const { account, at } = await signedIn([new Error('offline'), { error: 'bad_refresh_token' }]);
    at.now = 9 * HOUR;
    await expect(account.token()).rejects.toMatchObject({ kind: 'unavailable' });
    expect(copilotReady(dir, at.now)).toBe(true);
    await expect(account.token()).rejects.toMatchObject({ kind: 'sign_in_required' });
    expect(copilotReady(dir, at.now)).toBe(false);
    // No token stays behind, only whose it was.
    expect(JSON.stringify(readCopilotAccount(dir))).not.toMatch(/ghu_|ghr_/);
    expect(withPlans([], dir)).toEqual([]);
  });

  /** An account whose renewal waits at GitHub until `answer`, and another Cascade on the same computer. */
  const renewing = async () => {
    const at = { now: 0 };
    let answer!: (with_: unknown) => void;
    const waits = new Promise<unknown>((done) => { answer = done; });
    let asked!: () => void;
    const begun = new Promise<void>((done) => { asked = done; });
    const account = new CopilotAccount(dir, { now: () => at.now, fetch: async (url) => { if (String(url).endsWith('/user')) return json({ login: 'octo' }); asked(); return json(await waits); } });
    await account.signIn('Iv1', { accessToken: 'ghu_1', refreshToken: 'ghr_1', expiresAt: 8 * HOUR });
    at.now = 7.5 * HOUR;
    const renewal = account.token().then((one) => one.accessToken, (e: { kind?: string }) => e.kind);
    await begun;
    return { renewal, answer, other: new CopilotAccount(dir, { now: () => at.now, fetch: async () => json({ login: 'hubot' }) }) };
  };

  it.each([['renewed', renewed], ['refused', { error: 'bad_refresh_token' }]])('stays signed out when a renewal that was under way is %s', async (_how, said) => {
    const { renewal, answer, other } = await renewing();
    expect(await other.signOut()).toBe(true); // without waiting for GitHub
    answer(said);
    expect(await renewal).toBe('sign_in_required');
    expect(readCopilotAccount(dir)).toBeUndefined();
  });

  it.each([['renewed', renewed], ['refused', { error: 'bad_refresh_token' }]])('keeps another account that signed in while a renewal of the one before was under way and is %s', async (_how, said) => {
    const { renewal, answer, other } = await renewing();
    await other.signOut();
    await other.signIn('Iv1', { accessToken: 'ghu_9', refreshToken: 'ghr_9', expiresAt: 20 * HOUR });
    answer(said);
    expect(await renewal).toBe('sign_in_required'); // whoever asked had begun with the other account
    expect((await other.token()).accessToken).toBe('ghu_9');
    expect(readCopilotAccount(dir)).toMatchObject({ login: 'hubot', accessToken: 'ghu_9', refreshToken: 'ghr_9' });
    expect(fs.readdirSync(dir)).toEqual(['copilot-account.json']);
  });

  it('goes on for good with a token that doesn\'t run out, and asks for nothing to renew it', async () => {
    const forGood = github({ access_token: 'ghu_ever', token_type: 'bearer', scope: '' }, { login: 'octo' });
    const got = await awaitDevice('Iv1', { deviceCode: 'd', userCode: 'u', url: '', expiresAt: 9e15, intervalMs: 1 }, { fetch: forGood.fetchIt, sleep: async () => {}, now: () => 0 });
    const at = { now: 0 };
    const account = new CopilotAccount(dir, { fetch: forGood.fetchIt, now: () => at.now });
    await account.signIn('Iv1', got);
    at.now = 400 * 24 * HOUR;
    expect(await account.token()).toEqual({ kind: 'token', accessToken: 'ghu_ever', expiresIn: 8 * 3600 });
    expect(copilotReady(dir, at.now)).toBe(true);
    expect(forGood.asked).toHaveLength(2);
  });

  it('is not there any more once a token that can\'t be renewed is too short for the kit, so that connecting again helps', async () => {
    const { fetchIt } = github({ login: 'octo' });
    const at = { now: 0 };
    const account = new CopilotAccount(dir, { fetch: fetchIt, now: () => at.now });
    await account.signIn('Iv1', { accessToken: 'ghu_1', expiresAt: 8 * HOUR });
    expect(copilotReady(dir, 6 * HOUR)).toBe(true);
    at.now = 7 * HOUR;
    expect(copilotReady(dir, at.now)).toBe(false);
    await expect(account.token()).rejects.toMatchObject({ kind: 'sign_in_required' });
  });

  it('stays with a run for as long as it is the same sign-in, renewed or not, and never becomes another', async () => {
    const { account, at } = await signedIn([renewed, { login: 'hubot' }]);
    const run = account.hold();
    expect(account.hold()).toBe(run);
    at.now = 7.5 * HOUR;
    expect((await run.token()).accessToken).toBe('ghu_2');
    expect(account.hold()).toBe(run);
    await account.signOut();
    await expect(run.token()).rejects.toMatchObject({ kind: 'sign_in_required', message: expect.stringContaining('disconnected') as string });
    await account.signIn('Iv1', { accessToken: 'ghu_9', refreshToken: 'ghr_9', expiresAt: 20 * HOUR });
    await expect(run.token()).rejects.toMatchObject({ kind: 'sign_in_required', message: expect.stringContaining('another GitHub account') as string });
    expect((await account.hold().token()).accessToken).toBe('ghu_9');
  });

  it('is held by a router from the start of each run', async () => {
    const { account } = await signedIn([{ login: 'hubot' }]);
    const router = new CascadeRouter() as unknown as { config: unknown; beginRun(): void; ensureProvider(m: unknown, c: unknown[]): void; getProvider(m: unknown): { deps: { signIn: { token(): Promise<{ accessToken: string }> } } } };
    vi.stubEnv('CASCADE_GLOBAL_DIR', dir);
    vi.setSystemTime(0);
    try {
      const [rows, model, later] = [[{ type: 'copilot' }], { provider: 'copilot', id: 'copilot:x' }, { provider: 'copilot', id: 'copilot:y' }];
      Object.assign(router, { config: { providers: rows }, failover: { clearPermanentVerdicts: () => {}, snapshot: () => new Map() } });
      router.beginRun();
      router.ensureProvider(model, rows);
      const token = (of: unknown) => router.getProvider(of).deps.signIn.token().then((one) => one.accessToken, (e: { kind?: string }) => e.kind);
      expect(await token(model)).toBe('ghu_1');
      await account.signIn('Iv1', { accessToken: 'ghu_9', refreshToken: 'ghr_9', expiresAt: 20 * HOUR });
      router.ensureProvider(later, rows); // a model that this run only comes to now
      expect([await token(model), await token(later)]).toEqual(['sign_in_required', 'sign_in_required']);
      router.beginRun();
      expect([await token(model), await token(later)]).toEqual(['ghu_9', 'ghu_9']);
    } finally { vi.unstubAllEnvs(); vi.useRealTimers(); }
  });

  it('takes a damaged file for nobody', () => {
    fs.writeFileSync(path.join(dir, 'copilot-account.json'), '{ "login": ');
    expect(copilotReady(dir)).toBe(false);
    vi.restoreAllMocks();
  });
});
