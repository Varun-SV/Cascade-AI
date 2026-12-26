// A person's own GitHub Copilot plan on a server: real routes and a real database, with a stand-in for GitHub.

import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CopilotError, type ProviderConfig } from '#cascade-ai';
import { SESSION_COOKIE_NAME, createSessionToken } from './auth/session.js';
import { CopilotAccounts, clearKitFromData, kitFolder, registerCopilotRoutes, type CopilotGitHub } from './copilot.js';
import { CloudStore } from './db.js';
import type { CloudEnv } from './env.js';
import { parseChatRunPayload } from './runs.js';

const SECRET = 'x'.repeat(20);
const HOUR = 3_600_000;

describe('GitHub Copilot on a server', () => {
  let dir: string;
  let store: CloudStore;
  let server: http.Server;
  let base: string;
  let github: { [K in keyof CopilotGitHub]: ReturnType<typeof vi.fn> };
  let copilot: CopilotAccounts;
  const env = (over: Partial<CloudEnv> = {}): CloudEnv => ({
    SESSION_SECRET: SECRET, WEB_ORIGIN: 'https://web.example', OAUTH_REDIRECT_BASE_URL: 'https://web.example/', APP_PROVIDER_KEYS_SECRET: 's'.repeat(32),
    GITHUB_COPILOT_CLIENT_ID: 'Iv1', GITHUB_COPILOT_CLIENT_SECRET: 'the-secret', ...over,
  } as CloudEnv);
  const token = (accessToken: string, hours = 8) => ({ accessToken, refreshToken: `next-of-${accessToken}`, expiresAt: Date.now() + hours * HOUR });
  const user = (name: string) => {
    const u = store.upsertUser({ provider: 'dev', providerId: name, email: null, name, avatar: null });
    return { id: u.id, cookie: `${SESSION_COOKIE_NAME}=${createSessionToken({ userId: u.id }, SECRET)}` };
  };
  const call = (to: string, cookie: string, method = 'GET') => fetch(`${base}${to}`, { method, headers: { Cookie: cookie }, redirect: 'manual' });
  const start = async (cookie: string) => {
    const res = await call('/auth/copilot', cookie);
    const to = new URL(res.headers.get('location')!);
    return { to, state: to.searchParams.get('state')!, cookie: res.headers.get('set-cookie')!.split(';')[0]!, setCookie: res.headers.get('set-cookie')! };
  };

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-copilot-'));
    store = new CloudStore(path.join(dir, 'cloud.db'));
    github = { tokenForCode: vi.fn(async () => token('ghu_1')), renew: vi.fn(async () => token('ghu_2')), whoIs: vi.fn(async () => 'octo'), fetchKit: vi.fn(async () => {}), kitIsIn: vi.fn(() => true), fetch: vi.fn(async () => new Response(null, { status: 204 })) };
    copilot = new CopilotAccounts(env(), store, github as unknown as CopilotGitHub);
    const app = express();
    registerCopilotRoutes(app, env(), store, copilot);
    server = http.createServer(app);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    store.close();
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('connects through GitHub, and keeps the token where only that person\'s runs reach it', async () => {
    const ann = user('ann');
    expect(await (await call('/api/copilot', ann.cookie)).json()).toEqual({ offered: true, login: null, ready: false, preparing: false, failed: false });
    const { to, state, cookie, setCookie } = await start(ann.cookie);
    expect(to.origin + to.pathname).toBe('https://github.com/login/oauth/authorize');
    expect(Object.fromEntries(to.searchParams)).toMatchObject({ client_id: 'Iv1', redirect_uri: 'https://web.example/auth/copilot/callback', code_challenge_method: 'S256' });
    expect(setCookie).toMatch(/HttpOnly; Secure; SameSite=Lax/);
    const back = await call(`/auth/copilot/callback?code=abc&state=${state}`, `${ann.cookie}; ${cookie}`);
    expect(back.headers.get('location')).toBe('https://web.example/?copilot=connected');
    const [app, code, verifier] = github.tokenForCode.mock.calls[0]! as [Record<string, string>, string, string];
    expect([app, code]).toEqual([{ clientId: 'Iv1', clientSecret: 'the-secret', redirectUri: 'https://web.example/auth/copilot/callback' }, 'abc']);
    expect(createHash('sha256').update(verifier).digest('base64url')).toBe(to.searchParams.get('code_challenge'));
    const seen = await (await call('/api/copilot', ann.cookie)).text();
    expect(JSON.parse(seen)).toEqual({ offered: true, login: 'octo', ready: true, preparing: false, failed: false });
    expect(seen).not.toContain('ghu_');
    // In the database it can't be read, nor be used as another person's.
    const row = store.getCopilotAccount(ann.id)!;
    expect(row.blob).not.toContain('ghu_');
    const bob = user('bob');
    store.setCopilotAccount(bob.id, 'octo', row.blob, Date.now());
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(copilot.signIn(bob.id).token()).rejects.toMatchObject({ kind: 'sign_in_required' });
    expect((await copilot.signIn(ann.id).token()).accessToken).toBe('ghu_1');
  });

  it('is finished only by who began it, in the browser it was begun in, and once', async () => {
    const [ann, bob] = [user('ann'), user('bob')];
    const { state, cookie } = await start(ann.cookie);
    const failed = 'https://web.example/?copilot=failed';
    const tries: Array<[string, string, string]> = [
      ['another person', `code=a&state=${state}`, `${bob.cookie}; ${cookie}`], ['no cookie', `code=a&state=${state}`, ann.cookie], ['another state', 'code=a&state=other', `${ann.cookie}; ${cookie}`], ['no state', 'code=a', `${ann.cookie}; ${cookie}`],
    ];
    for (const [why, query, cookies] of tries) expect((await call(`/auth/copilot/callback?${query}`, cookies)).headers.get('location'), why).toBe(failed);
    expect((await call(`/auth/copilot/callback?error=access_denied&state=${state}`, `${ann.cookie}; ${cookie}`)).headers.get('location')).toBe('https://web.example/?copilot=cancelled');
    expect(github.tokenForCode).not.toHaveBeenCalled();
    expect((await fetch(`${base}/auth/copilot`, { redirect: 'manual' })).status).toBe(401);
  });

  it('never keeps the kit on the disk of the database, and removes the one that an earlier version left there', async () => {
    const tmp = path.join(dir, 'tmp'); const data = path.join(dir, 'data');
    await fs.mkdir(tmp); await fs.mkdir(path.join(data, 'copilot', 'kit-2.0.16', 'node_modules'), { recursive: true });
    await fs.mkdir(path.join(data, 'copilot', 'download')); await fs.writeFile(path.join(data, 'copilot', 'kit.lock'), 'x');
    await fs.writeFile(path.join(data, 'cloud.db'), 'the database');
    const at = { DATA_DIR: data, COPILOT_KIT_DIR: undefined };
    expect(kitFolder(at, tmp)).toBe(kitFolder(at, tmp)); // the same after a restart
    expect(path.dirname(kitFolder(at, tmp))).toBe(tmp);
    expect([clearKitFromData(at), clearKitFromData(at)]).toEqual([true, false]);
    expect(await fs.readdir(data)).toEqual(['cloud.db']);
    // Where the operator put it, it stays, and what else is in a folder of that name as well.
    await fs.mkdir(path.join(data, 'copilot', 'kit-2.0.16'), { recursive: true });
    expect([kitFolder({ COPILOT_KIT_DIR: data }), clearKitFromData({ DATA_DIR: data, COPILOT_KIT_DIR: data })]).toEqual([data, false]);
    await fs.writeFile(path.join(data, 'copilot', 'mine.txt'), 'mine');
    clearKitFromData(at);
    expect(await fs.readdir(path.join(data, 'copilot'))).toEqual(['mine.txt']);
  });

  it.runIf(process.platform !== 'win32')('takes no kit from a folder that somebody else could have filled', async () => {
    const own = kitFolder({ COPILOT_KIT_DIR: undefined }, dir);
    expect((await fs.stat(own)).mode & 0o777).toBe(0o700);
    await fs.chmod(own, 0o777);
    const other = kitFolder({ COPILOT_KIT_DIR: undefined }, dir);
    expect(other).not.toBe(own);
    await fs.rm(own, { recursive: true });
    await fs.symlink(other, own);
    expect(kitFolder({ COPILOT_KIT_DIR: undefined }, dir)).not.toBe(own);
  });

  it('says when the kit could not be fetched, and fetches it at the next start where somebody is connected', async () => {
    const ann = user('ann');
    github.kitIsIn.mockReturnValue(false);
    await copilot.prepareIfUsed();
    expect(github.fetchKit).not.toHaveBeenCalled(); // nobody uses it
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    github.fetchKit.mockRejectedValueOnce(new Error('no room'));
    await copilot.connect(ann.id, 'c', 'v');
    await vi.waitFor(() => expect(copilot.view(ann.id)).toMatchObject({ ready: false, preparing: false, failed: true }));
    const again = copilot.prepareIfUsed();
    expect(copilot.view(ann.id)).toMatchObject({ preparing: true, failed: false });
    await again;
    expect(github.fetchKit).toHaveBeenCalledTimes(2);
  });

  it('gives a run the Copilot of the person whose run it is, whatever the browser says, and only for that run', async () => {
    const [ann, bob] = [user('ann'), user('bob')];
    await copilot.connect(ann.id, 'c', 'v');
    const { providers } = parseChatRunPayload({ prompt: 'Hi', providers: [{ type: 'openai', apiKey: 'k' }, { type: 'copilot', apiKey: ann.id, authToken: 'lent-guess', label: 'x' }] });
    const mine = await copilot.lend(ann.id, providers as ProviderConfig[], true);
    expect(mine.providers).toEqual([expect.objectContaining({ type: 'openai' }), { type: 'copilot', label: 'GitHub Copilot', authToken: expect.stringMatching(/^lent-[\w-]{36}$/) as string }]);
    expect(JSON.stringify(mine.providers)).not.toMatch(/ghu_|guess/);
    // Bob has none: his other keys do, and without any he is told.
    expect((await copilot.lend(bob.id, providers as ProviderConfig[], true)).providers.map((p) => p.type)).toEqual(['openai']);
    await expect(copilot.lend(bob.id, [{ type: 'copilot' }], true)).rejects.toThrow(/not connected any more/);
    // Not for an app's run, or a scheduled one.
    await expect(copilot.lend(ann.id, [{ type: 'copilot' }], false)).rejects.toThrow(/a run you start yourself/);
    const without = [{ type: 'openai', apiKey: 'k' }] as ProviderConfig[];
    expect((await copilot.lend(ann.id, without, true)).providers).toBe(without);
  });

  it('renews the token once for all who ask together, and asks for a new sign-in when GitHub won\'t', async () => {
    const ann = user('ann');
    github.tokenForCode.mockResolvedValueOnce(token('ghu_1', 1));
    await copilot.connect(ann.id, 'c', 'v');
    const all = await Promise.all([1, 2, 3].map(() => copilot.signIn(ann.id).token()));
    expect(all.map((t) => t.accessToken)).toEqual(['ghu_2', 'ghu_2', 'ghu_2']);
    expect(github.renew.mock.calls).toEqual([['Iv1', 'next-of-ghu_1', 'the-secret']]);
    expect((await copilot.signIn(ann.id).token()).accessToken).toBe('ghu_2');

    github.tokenForCode.mockResolvedValueOnce(token('ghu_3', 0));
    await copilot.connect(ann.id, 'c', 'v');
    github.renew.mockRejectedValueOnce(new CopilotError('GitHub could not be asked', 'unavailable'));
    await expect(copilot.signIn(ann.id).token()).rejects.toMatchObject({ kind: 'unavailable' });
    expect(copilot.view(ann.id).ready).toBe(true);
    github.renew.mockRejectedValueOnce(new CopilotError('has run out', 'sign_in_required'));
    await expect(copilot.signIn(ann.id).token()).rejects.toMatchObject({ kind: 'sign_in_required' });
    expect(copilot.view(ann.id)).toEqual({ offered: true, login: 'octo', ready: false, preparing: false, failed: false });
    expect(store.getCopilotAccount(ann.id)!.blob).toBeNull();
    expect((await call('/api/copilot/left', ann.cookie)).status).toBe(409);
  });

  it.each([['renews', async () => token('ghu_2')], ['refuses', async () => { throw new CopilotError('has run out', 'sign_in_required'); }]])('keeps the account that was connected while GitHub %s the one before', async (_how, said) => {
    const ann = user('ann');
    github.tokenForCode.mockResolvedValueOnce(token('ghu_1', 1));
    await copilot.connect(ann.id, 'c', 'v');
    let answer!: () => void;
    const waits = new Promise<void>((done) => { answer = done; });
    github.renew.mockImplementationOnce(async () => { await waits; return said(); });
    const asked = copilot.signIn(ann.id).token().then((t) => t.accessToken, (e: CopilotError) => e.kind);
    await copilot.disconnect(ann.id);
    github.tokenForCode.mockResolvedValueOnce(token('ghu_9'));
    github.whoIs.mockResolvedValueOnce('hubot');
    await copilot.connect(ann.id, 'c', 'v');
    answer();
    expect(await asked).toBe('sign_in_required'); // that run began with the other account
    expect([copilot.view(ann.id).login, (await copilot.signIn(ann.id).token()).accessToken]).toEqual(['hubot', 'ghu_9']);
  });

  it('goes on for good with a token that doesn\'t run out', async () => {
    const ann = user('ann');
    github.tokenForCode.mockResolvedValueOnce({ accessToken: 'ghu_ever', expiresAt: null });
    await copilot.connect(ann.id, 'c', 'v');
    vi.useFakeTimers({ now: Date.now() + 400 * 24 * HOUR, toFake: ['Date'] });
    try { expect(await copilot.signIn(ann.id).token()).toEqual({ kind: 'token', accessToken: 'ghu_ever', expiresIn: 8 * 3600 }); } finally { vi.useRealTimers(); }
    expect(github.renew).not.toHaveBeenCalled();
    expect(copilot.view(ann.id).ready).toBe(true);
  });

  it('gives a run only the account it began with, however often that is renewed', async () => {
    const ann = user('ann');
    github.tokenForCode.mockResolvedValueOnce(token('ghu_1', 1));
    await copilot.connect(ann.id, 'c', 'v');
    const run = copilot.signIn(ann.id);
    expect((await run.token()).accessToken).toBe('ghu_2');
    expect(run.ready()).toBe(true);
    await copilot.disconnect(ann.id);
    await expect(run.token()).rejects.toMatchObject({ kind: 'sign_in_required' });
    // Another account, which has to be renewed while the old run asks again.
    github.tokenForCode.mockResolvedValueOnce(token('ghu_8', 1));
    await copilot.connect(ann.id, 'c', 'v');
    github.renew.mockResolvedValueOnce(token('ghu_9'));
    const next = copilot.signIn(ann.id);
    const both = await Promise.allSettled([next.token(), run.token()]);
    expect(both.map((one) => (one.status === 'fulfilled' ? one.value.accessToken : (one.reason as CopilotError).kind))).toEqual(['ghu_9', 'sign_in_required']);
    expect([run.ready(), next.ready()]).toEqual([false, true]);
  });

  it('takes it back here and at GitHub, and does not come back while a renewal is under way', async () => {
    const ann = user('ann');
    await copilot.connect(ann.id, 'c', 'v');
    expect(await (await call('/api/copilot', ann.cookie, 'DELETE')).json()).toMatchObject({ login: null, ready: false });
    const [url, init] = github.fetch.mock.calls[0]! as [string, RequestInit];
    expect([url, init.method, init.body]).toEqual(['https://api.github.com/applications/Iv1/grant', 'DELETE', '{"access_token":"ghu_1"}']);

    github.tokenForCode.mockResolvedValueOnce(token('ghu_4', 1));
    await copilot.connect(ann.id, 'c', 'v');
    let answer = (_: unknown): void => {};
    github.renew.mockReturnValueOnce(new Promise((r) => { answer = r; }));
    const waiting = copilot.signIn(ann.id).token();
    await copilot.disconnect(ann.id);
    answer(token('ghu_5'));
    await expect(waiting).rejects.toMatchObject({ kind: 'sign_in_required' });
    expect(store.getCopilotAccount(ann.id)).toBeNull();
  });

  it('is not there on a server that isn\'t set up for it', async () => {
    const ann = user('ann');
    await copilot.connect(ann.id, 'c', 'v');
    for (const missing of ['GITHUB_COPILOT_CLIENT_ID', 'GITHUB_COPILOT_CLIENT_SECRET', 'APP_PROVIDER_KEYS_SECRET'] as const) {
      expect(new CopilotAccounts(env({ [missing]: undefined }), store, github as unknown as CopilotGitHub).view(ann.id)).toEqual({ offered: false, login: null, ready: false, preparing: false, failed: false });
    }
  });

  it('fetches GitHub\'s kit when the first person connects, and once for all', async () => {
    const [ann, bob] = [user('ann'), user('bob')];
    let done = (): void => {};
    github.kitIsIn.mockReturnValue(false);
    github.fetchKit.mockReturnValue(new Promise<void>((r) => { done = r; }));
    await Promise.all([copilot.connect(ann.id, 'c', 'v'), copilot.connect(bob.id, 'c', 'v')]);
    expect(copilot.view(ann.id)).toMatchObject({ ready: false, preparing: true });
    const run = copilot.lend(ann.id, [{ type: 'copilot' }], true);
    github.kitIsIn.mockReturnValue(true);
    done();
    expect((await run).providers).toHaveLength(1);
    expect(github.fetchKit).toHaveBeenCalledOnce();
  });
});
