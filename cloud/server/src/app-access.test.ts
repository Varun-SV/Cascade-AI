// Keys an outside app uses for /v1: made, listed and revoked from a signed-in
// session, and good for /v1 only. Real routes and a real database file.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApp } from './app.js';
import { CloudStore } from './db.js';
import { SESSION_COOKIE_NAME, createNativeAccessToken, createSessionToken } from './auth/session.js';
import type { CloudEnv } from './env.js';
import { APP_KEY_PREFIX, MAX_APP_KEYS_PER_USER, hashAppKey } from './app-access.js';

const SECRET = 'x'.repeat(20);

describe('app access keys', () => {
  let dir: string;
  let store: CloudStore;
  let server: http.Server;
  let base: string;

  let extraEnv: Partial<CloudEnv> = {};
  const env = (): CloudEnv => ({
    PORT: 0, SESSION_SECRET: SECRET, DATA_DIR: dir, WEB_ORIGIN: 'http://localhost:5173',
    OAUTH_REDIRECT_BASE_URL: 'http://localhost:8787', CLOUD_DEV_BYPASS: false, MAX_COST_PER_RUN_USD: 1, RAZORPAY_PRICE_LABEL: 'n/a',
    ...extraEnv,
  } as CloudEnv);
  const restart = async (over: Partial<CloudEnv>) => {
    await new Promise<void>((r) => server.close(() => r()));
    extraEnv = over;
    server = http.createServer(createApp(env(), store));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  };

  const user = (name: string) => {
    const u = store.upsertUser({ provider: 'dev', providerId: name, email: null, name, avatar: null });
    return { id: u.id, cookie: `${SESSION_COOKIE_NAME}=${createSessionToken({ userId: u.id }, SECRET)}` };
  };

  const call = (pathname: string, init: { method?: string; cookie?: string; bearer?: string; body?: unknown } = {}) => fetch(`${base}${pathname}`, {
    method: init.method ?? 'GET',
    headers: {
      ...(init.cookie ? { Cookie: init.cookie } : {}),
      ...(init.bearer ? { Authorization: `Bearer ${init.bearer}` } : {}),
      ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });

  const makeKey = async (cookie: string, name = 'Open WebUI') => {
    const res = await call('/api/apps/keys', { method: 'POST', cookie, body: { name } });
    return { res, body: (await res.json()) as { key?: string; grant?: { id: string; name: string; hint: string }; error?: string } };
  };

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-app-access-'));
    store = new CloudStore(path.join(dir, 'cloud.db'));
    server = http.createServer(createApp(env(), store));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    extraEnv = {};
    await new Promise<void>((r) => server.close(() => r()));
    store.close();
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('shows a new key once, and lists it afterwards only by name and last four characters', async () => {
    const alice = user('alice');
    const { res, body } = await makeKey(alice.cookie);
    expect(res.status).toBe(201);
    expect(body.key!.startsWith(APP_KEY_PREFIX)).toBe(true);
    expect(body.grant).toMatchObject({ name: 'Open WebUI', hint: body.key!.slice(-4) });

    const listed = await (await call('/api/apps', { cookie: alice.cookie })).text();
    expect(listed).toContain('Open WebUI');
    expect(listed).not.toContain(body.key!);
    expect(listed).not.toContain(hashAppKey(body.key!));
  });

  it('opens /v1 and nothing else', async () => {
    const alice = user('alice');
    const { body } = await makeKey(alice.cookie);
    const key = body.key!;

    expect((await call('/v1/models', { bearer: key })).status).toBe(200);
    // The account API: chats, and the key list itself (so a key can't mint or revoke keys).
    expect((await call('/api/conversations', { bearer: key })).status).toBe(401);
    expect((await call('/api/apps', { bearer: key })).status).toBe(401);
    expect((await call('/api/apps/keys', { method: 'POST', bearer: key, body: { name: 'more' } })).status).toBe(401);
  });

  it('stops working once revoked, and only its owner can revoke it', async () => {
    const alice = user('alice');
    const bob = user('bob');
    const { body } = await makeKey(alice.cookie);

    expect((await call(`/api/apps/${body.grant!.id}`, { method: 'DELETE', cookie: bob.cookie })).status).toBe(404);
    expect((await call('/v1/models', { bearer: body.key! })).status).toBe(200);

    expect((await call(`/api/apps/${body.grant!.id}`, { method: 'DELETE', cookie: alice.cookie })).status).toBe(200);
    const after = await call('/v1/models', { bearer: body.key! });
    expect(after.status).toBe(401);
    expect(((await after.json()) as { error: { code: string } }).error.code).toBe('invalid_api_key');
    expect(((await (await call('/api/apps', { cookie: alice.cookie })).json()) as { grants: unknown[] }).grants).toEqual([]);
  });

  it('refuses a made-up or tampered key', async () => {
    const alice = user('alice');
    const { body } = await makeKey(alice.cookie);
    const tampered = `${body.key!.slice(0, -1)}${body.key!.endsWith('A') ? 'B' : 'A'}`;
    expect((await call('/v1/models', { bearer: tampered })).status).toBe(401);
    expect((await call('/v1/models', { bearer: `${APP_KEY_PREFIX}nope` })).status).toBe(401);
  });

  it('still takes a signed-in Cascade token on /v1', async () => {
    const alice = user('alice');
    expect((await call('/v1/models', { bearer: createNativeAccessToken(alice.id, SECRET) })).status).toBe(200);
  });

  it('can be made from the CLI\'s token as well as the web session', async () => {
    const alice = user('alice');
    const res = await call('/api/apps/keys', { method: 'POST', bearer: createNativeAccessToken(alice.id, SECRET), body: { name: 'script' } });
    expect(res.status).toBe(201);
  });

  it('needs a name, and caps how many live keys one account holds', async () => {
    const alice = user('alice');
    expect((await makeKey(alice.cookie, '   ')).res.status).toBe(400);
    expect((await makeKey(alice.cookie, 'x'.repeat(61))).res.status).toBe(400);
    expect((await call('/api/apps/keys', { method: 'POST', body: { name: 'x' } })).status).toBe(401);

    for (let i = 0; i < MAX_APP_KEYS_PER_USER; i++) expect((await makeKey(alice.cookie, `k${i}`)).res.status).toBe(201);
    const over = await makeKey(alice.cookie, 'one too many');
    expect(over.res.status).toBe(409);
    // Revoking one makes room again.
    const first = ((await (await call('/api/apps', { cookie: alice.cookie })).json()) as { grants: { id: string }[] }).grants[0]!;
    await call(`/api/apps/${first.id}`, { method: 'DELETE', cookie: alice.cookie });
    expect((await makeKey(alice.cookie, 'now fits')).res.status).toBe(201);
  });

  it('records when a key was last used', async () => {
    const alice = user('alice');
    const { body } = await makeKey(alice.cookie);
    const lastUsed = async () => ((await (await call('/api/apps', { cookie: alice.cookie })).json()) as { grants: { lastUsedAt: number | null }[] }).grants[0]!.lastUsedAt;
    expect(await lastUsed()).toBeNull();
    await call('/v1/models', { bearer: body.key! });
    expect(await lastUsed()).toEqual(expect.any(Number));
  });

  describe('provider keys for apps', () => {
    const saved = (cookie: string) => call('/api/apps', { cookie }).then((r) => r.json()) as Promise<{ providerKeys: { enabled: boolean; saved: unknown } }>;

    it('is off unless the server has its own secret for them', async () => {
      const alice = user('alice');
      expect((await saved(alice.cookie)).providerKeys).toEqual({ enabled: false, saved: null, updatedAt: null });
      const res = await call('/api/apps/provider-keys', { method: 'PUT', cookie: alice.cookie, body: { providers: [{ type: 'openai', apiKey: 'sk-test-12345678' }] } });
      expect(res.status).toBe(409);
    });

    it('keeps them encrypted, and shows only each provider and its last four characters', async () => {
      await restart({ APP_PROVIDER_KEYS_SECRET: 'k'.repeat(32) });
      const alice = user('alice');
      const res = await call('/api/apps/provider-keys', {
        method: 'PUT', cookie: alice.cookie,
        body: { providers: [{ type: 'openai', apiKey: 'sk-test-abcdefgh1234' }, { type: 'openai-compatible', baseUrl: 'https://api.groq.com/openai/v1', apiKey: 'gsk_zzzzzzzz9876' }] },
      });
      expect(res.status).toBe(200);
      const text = JSON.stringify(await res.json()) + JSON.stringify(await saved(alice.cookie));
      expect(text).not.toContain('sk-test-abcdefgh1234');
      expect(text).not.toContain('gsk_zzzzzzzz9876');
      expect((await saved(alice.cookie)).providerKeys.saved).toEqual([
        { type: 'openai', label: null, hint: '1234', host: null },
        { type: 'openai-compatible', label: null, hint: '9876', host: 'api.groq.com' },
      ]);
      const row = store.getAppProviderKeys(alice.id)!;
      expect(row.blob).not.toContain('sk-test-abcdefgh1234');
      expect(row.summary).not.toContain('sk-test-abcdefgh1234');
    });

    it('refuses keys a run would refuse, and can be removed', async () => {
      await restart({ APP_PROVIDER_KEYS_SECRET: 'k'.repeat(32) });
      const alice = user('alice');
      expect((await call('/api/apps/provider-keys', { method: 'PUT', cookie: alice.cookie, body: { providers: [] } })).status).toBe(400);
      expect((await call('/api/apps/provider-keys', { method: 'PUT', cookie: alice.cookie, body: { providers: [{ type: 'nope' }] } })).status).toBe(400);
      await call('/api/apps/provider-keys', { method: 'PUT', cookie: alice.cookie, body: { providers: [{ type: 'openai', apiKey: 'sk-test-12345678' }] } });
      expect((await call('/api/apps/provider-keys', { method: 'DELETE', cookie: alice.cookie })).status).toBe(200);
      expect((await saved(alice.cookie)).providerKeys.saved).toBeNull();
      expect(store.getAppProviderKeys(alice.id)).toBeNull();
    });

    it('can\'t be saved or read with an app key', async () => {
      await restart({ APP_PROVIDER_KEYS_SECRET: 'k'.repeat(32) });
      const alice = user('alice');
      const { body } = await makeKey(alice.cookie);
      expect((await call('/api/apps/provider-keys', { method: 'PUT', bearer: body.key!, body: { providers: [{ type: 'openai', apiKey: 'sk-test-12345678' }] } })).status).toBe(401);
      expect((await call('/api/apps/provider-keys', { method: 'DELETE', bearer: body.key! })).status).toBe(401);
    });
  });
});
