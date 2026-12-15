// Sign in with Cascade: an outside app registers, the user allows it on the
// consent page, and the app trades the code (with PKCE) for tokens that open
// /v1 only. Real routes and a real database file.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { createApp } from './app.js';
import { CloudStore } from './db.js';
import { SESSION_COOKIE_NAME, createSessionToken } from './auth/session.js';
import type { CloudEnv } from './env.js';
import { pkceChallenge } from './native-auth.js';
import { isAllowedRedirect, redirectMatches } from './app-oauth.js';

const SECRET = 'x'.repeat(20);
const APP_URI = 'https://webui.example.com/oauth/cascade/callback';

describe('redirect addresses', () => {
  it('allows https and loopback http only, without fragments or credentials', () => {
    expect(isAllowedRedirect(APP_URI)).toBe(true);
    expect(isAllowedRedirect('http://127.0.0.1:8123/cb')).toBe(true);
    expect(isAllowedRedirect('http://localhost/cb')).toBe(true);
    expect(isAllowedRedirect('http://webui.example.com/cb')).toBe(false);
    expect(isAllowedRedirect('https://webui.example.com/cb#x')).toBe(false);
    expect(isAllowedRedirect('https://user:pw@webui.example.com/cb')).toBe(false);
    expect(isAllowedRedirect('javascript:alert(1)')).toBe(false);
    expect(isAllowedRedirect('not a url')).toBe(false);
  });

  it('matches exactly, except a loopback address may use any port', () => {
    expect(redirectMatches([APP_URI], APP_URI)).toBe(true);
    expect(redirectMatches([APP_URI], `${APP_URI}?x=1`)).toBe(false);
    expect(redirectMatches([APP_URI], 'https://webui.example.com:8443/oauth/cascade/callback')).toBe(false);
    expect(redirectMatches(['http://127.0.0.1/cb'], 'http://127.0.0.1:53123/cb')).toBe(true);
    expect(redirectMatches(['http://127.0.0.1/cb'], 'http://127.0.0.1:53123/other')).toBe(false);
    expect(redirectMatches(['http://127.0.0.1/cb'], 'http://localhost:53123/cb')).toBe(false);
  });
});

describe('Sign in with Cascade', () => {
  let dir: string;
  let store: CloudStore;
  let server: http.Server;
  let base: string;

  const env = (): CloudEnv => ({
    PORT: 0, SESSION_SECRET: SECRET, DATA_DIR: dir, WEB_ORIGIN: 'https://cascade.example',
    OAUTH_REDIRECT_BASE_URL: 'https://cascade.example', CLOUD_DEV_BYPASS: false, MAX_COST_PER_RUN_USD: 1, RAZORPAY_PRICE_LABEL: 'n/a',
  } as CloudEnv);

  const user = (name: string) => {
    const u = store.upsertUser({ provider: 'dev', providerId: name, email: null, name, avatar: null });
    return { id: u.id, cookie: `${SESSION_COOKIE_NAME}=${createSessionToken({ userId: u.id }, SECRET)}` };
  };

  const call = (pathname: string, init: { method?: string; cookie?: string; bearer?: string; json?: unknown; form?: Record<string, string> } = {}) =>
    fetch(`${base}${pathname}`, {
      method: init.method ?? (init.json !== undefined || init.form ? 'POST' : 'GET'),
      headers: {
        ...(init.cookie ? { Cookie: init.cookie } : {}),
        ...(init.bearer ? { Authorization: `Bearer ${init.bearer}` } : {}),
        ...(init.json !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(init.form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
      },
      ...(init.json !== undefined ? { body: JSON.stringify(init.json) } : {}),
      ...(init.form ? { body: new URLSearchParams(init.form).toString() } : {}),
    });

  const register = async (uris: string[] = [APP_URI], name = 'Open WebUI') => {
    const res = await call('/oauth/register', { json: { client_name: name, redirect_uris: uris } });
    return { res, body: (await res.json()) as { client_id?: string; error?: string } };
  };

  /** The app's side of one sign-in: register, send the user to consent, and get a code back. */
  const signIn = async (cookie: string, over: Record<string, string> = {}) => {
    const { body } = await register();
    const verifier = randomBytes(32).toString('base64url');
    const params = {
      client_id: body.client_id!, redirect_uri: APP_URI, response_type: 'code', state: 'st-123',
      code_challenge: pkceChallenge(verifier), code_challenge_method: 'S256', scope: 'v1', ...over,
    };
    const res = await call('/api/oauth/authorize', { cookie, json: { ...params, decision: 'allow' } });
    const out = (await res.json()) as { redirect?: string; error?: string };
    const back = out.redirect ? new URL(out.redirect) : null;
    return { clientId: body.client_id!, verifier, params, res, back, code: back?.searchParams.get('code') ?? '' };
  };

  const exchange = (form: Record<string, string>) => call('/oauth/token', { form });

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-app-oauth-'));
    store = new CloudStore(path.join(dir, 'cloud.db'));
    server = http.createServer(createApp(env(), store));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    store.close();
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('publishes where everything is', async () => {
    const meta = await (await call('/.well-known/oauth-authorization-server')).json();
    expect(meta).toMatchObject({
      issuer: 'https://cascade.example',
      authorization_endpoint: 'https://cascade.example/oauth/authorize',
      token_endpoint: 'https://cascade.example/oauth/token',
      registration_endpoint: 'https://cascade.example/oauth/register',
      revocation_endpoint: 'https://cascade.example/oauth/revoke',
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      scopes_supported: ['v1'],
    });
  });

  it('registers an app with a name and allowed return addresses only', async () => {
    expect((await register(['http://webui.example.com/cb'])).res.status).toBe(400);
    expect((await register([])).res.status).toBe(400);
    expect((await register([APP_URI], '')).res.status).toBe(400);
    const bad = await call('/oauth/register', { json: { client_name: 'x', redirect_uris: [APP_URI], token_endpoint_auth_method: 'client_secret_basic' } });
    expect(bad.status).toBe(400);
    const ok = await register();
    expect(ok.res.status).toBe(201);
    expect(ok.body.client_id).toMatch(/^client_/);
  });

  it('shows the consent page who is asking and where it returns, only to a signed-in user', async () => {
    const alice = user('alice');
    const { body } = await register();
    const q = new URLSearchParams({
      client_id: body.client_id!, redirect_uri: APP_URI, response_type: 'code', state: 's',
      code_challenge: pkceChallenge('v'.repeat(43)), code_challenge_method: 'S256',
    });
    expect((await call(`/api/oauth/authorize?${q}`)).status).toBe(401);
    const res = await call(`/api/oauth/authorize?${q}`, { cookie: alice.cookie });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ client: { name: 'Open WebUI' }, host: 'webui.example.com', redirectUri: APP_URI });
  });

  it('never sends the user to an address the app did not register', async () => {
    const alice = user('alice');
    const { res, back } = await signIn(alice.cookie, { redirect_uri: 'https://evil.example/steal' });
    expect(res.status).toBe(400);
    expect(back).toBeNull();
  });

  it('sends errors in the request itself back to the app', async () => {
    const alice = user('alice');
    const noPkce = await signIn(alice.cookie, { code_challenge: '', code_challenge_method: '' });
    expect(noPkce.res.status).toBe(400);
    expect(noPkce.back?.origin + noPkce.back!.pathname).toBe(APP_URI);
    expect(noPkce.back?.searchParams.get('error')).toBe('invalid_request');
    expect(noPkce.back?.searchParams.get('state')).toBe('st-123');
    expect((await signIn(alice.cookie, { scope: 'v1 memories' })).back?.searchParams.get('error')).toBe('invalid_scope');
  });

  it('returns access_denied with the state when the user says no, and makes no grant', async () => {
    const alice = user('alice');
    const { body } = await register();
    const res = await call('/api/oauth/authorize', {
      cookie: alice.cookie,
      json: { client_id: body.client_id, redirect_uri: APP_URI, response_type: 'code', state: 'abc', code_challenge: pkceChallenge('v'.repeat(43)), code_challenge_method: 'S256', decision: 'deny' },
    });
    const back = new URL(((await res.json()) as { redirect: string }).redirect);
    expect(back.searchParams.get('error')).toBe('access_denied');
    expect(back.searchParams.get('state')).toBe('abc');
    expect(store.listAppGrants(alice.id)).toEqual([]);
  });

  it('trades the code once, with the right verifier, for tokens that open /v1 and nothing else', async () => {
    const alice = user('alice');
    const s = await signIn(alice.cookie);
    expect(s.back?.searchParams.get('state')).toBe('st-123');
    expect(s.code).toBeTruthy();

    const res = await exchange({ grant_type: 'authorization_code', code: s.code, client_id: s.clientId, redirect_uri: APP_URI, code_verifier: s.verifier });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const tokens = (await res.json()) as { access_token: string; refresh_token: string; token_type: string; expires_in: number; scope: string };
    expect(tokens).toMatchObject({ token_type: 'Bearer', expires_in: 3600, scope: 'v1' });
    expect(tokens.access_token).toMatch(/^cat_/);
    expect(tokens.refresh_token).toMatch(/^crt_/);

    expect((await call('/v1/models', { bearer: tokens.access_token })).status).toBe(200);
    expect((await call('/api/conversations', { bearer: tokens.access_token })).status).toBe(401);
    expect((await call('/api/apps', { bearer: tokens.access_token })).status).toBe(401);
    // A refresh token is not an access token.
    expect((await call('/v1/models', { bearer: tokens.refresh_token })).status).toBe(401);

    // The code is spent.
    const again = await exchange({ grant_type: 'authorization_code', code: s.code, client_id: s.clientId, redirect_uri: APP_URI, code_verifier: s.verifier });
    expect(again.status).toBe(400);
    expect(((await again.json()) as { error: string }).error).toBe('invalid_grant');

    // Listed in Connected apps by its name and host.
    const grants = ((await (await call('/api/apps', { cookie: alice.cookie })).json()) as { grants: Array<{ kind: string; name: string; host: string }> }).grants;
    expect(grants).toEqual([expect.objectContaining({ kind: 'app', name: 'Open WebUI', host: 'webui.example.com' })]);
  });

  it('refuses a code with a wrong verifier, another app\'s id or another address, and spends it anyway', async () => {
    const alice = user('alice');
    for (const wrong of [{ code_verifier: 'w'.repeat(43) }, { client_id: 'client_other' }, { redirect_uri: 'https://webui.example.com/other' }]) {
      const s = await signIn(alice.cookie);
      const form = { grant_type: 'authorization_code', code: s.code, client_id: s.clientId, redirect_uri: APP_URI, code_verifier: s.verifier, ...wrong };
      const res = await exchange(form);
      expect(res.status, JSON.stringify(wrong)).toBe(400);
      expect((await exchange({ ...form, client_id: s.clientId, redirect_uri: APP_URI, code_verifier: s.verifier })).status).toBe(400);
    }
  });

  it('rotates refresh tokens, and revokes the grant when an old one is used again', async () => {
    const alice = user('alice');
    const s = await signIn(alice.cookie);
    const first = (await (await exchange({ grant_type: 'authorization_code', code: s.code, client_id: s.clientId, code_verifier: s.verifier })).json()) as { access_token: string; refresh_token: string };

    const rotated = await exchange({ grant_type: 'refresh_token', refresh_token: first.refresh_token, client_id: s.clientId });
    expect(rotated.status).toBe(200);
    const second = (await rotated.json()) as { access_token: string; refresh_token: string };
    expect(second.refresh_token).not.toBe(first.refresh_token);
    expect((await call('/v1/models', { bearer: second.access_token })).status).toBe(200);

    // Another app's id can't use it.
    expect((await exchange({ grant_type: 'refresh_token', refresh_token: second.refresh_token, client_id: 'client_other' })).status).toBe(400);

    // The first refresh token again: someone has a copy, so everything stops.
    const replay = await exchange({ grant_type: 'refresh_token', refresh_token: first.refresh_token, client_id: s.clientId });
    expect(replay.status).toBe(400);
    expect((await call('/v1/models', { bearer: second.access_token })).status).toBe(401);
    expect(store.listAppGrants(alice.id)).toEqual([]);
  });

  it('stops working once the user revokes the app, or the app revokes its token', async () => {
    const alice = user('alice');
    const s = await signIn(alice.cookie);
    const t = (await (await exchange({ grant_type: 'authorization_code', code: s.code, client_id: s.clientId, code_verifier: s.verifier })).json()) as { access_token: string; refresh_token: string };
    const grantId = store.listAppGrants(alice.id)[0]!.id;
    expect((await call(`/api/apps/${grantId}`, { method: 'DELETE', cookie: alice.cookie })).status).toBe(200);
    expect((await call('/v1/models', { bearer: t.access_token })).status).toBe(401);
    expect((await exchange({ grant_type: 'refresh_token', refresh_token: t.refresh_token, client_id: s.clientId })).status).toBe(400);

    const s2 = await signIn(alice.cookie);
    const t2 = (await (await exchange({ grant_type: 'authorization_code', code: s2.code, client_id: s2.clientId, code_verifier: s2.verifier })).json()) as { access_token: string; refresh_token: string };
    expect((await call('/oauth/revoke', { form: { token: t2.refresh_token } })).status).toBe(200);
    expect((await call('/v1/models', { bearer: t2.access_token })).status).toBe(401);
    // Unknown tokens are not an error (RFC 7009).
    expect((await call('/oauth/revoke', { form: { token: 'nope' } })).status).toBe(200);
  });

  it('keeps one grant per user and app however often they sign in', async () => {
    const alice = user('alice');
    const { body } = await register();
    for (let i = 0; i < 3; i++) {
      await call('/api/oauth/authorize', {
        cookie: alice.cookie,
        json: { client_id: body.client_id, redirect_uri: APP_URI, response_type: 'code', code_challenge: pkceChallenge('v'.repeat(43)), code_challenge_method: 'S256', decision: 'allow' },
      });
    }
    expect(store.listAppGrants(alice.id)).toHaveLength(1);
  });

  it('accepts a desktop app\'s loopback address on whatever port it picked', async () => {
    const alice = user('alice');
    const { body } = await register(['http://127.0.0.1/callback']);
    const res = await call('/api/oauth/authorize', {
      cookie: alice.cookie,
      json: { client_id: body.client_id, redirect_uri: 'http://127.0.0.1:53123/callback', response_type: 'code', code_challenge: pkceChallenge('v'.repeat(43)), code_challenge_method: 'S256', decision: 'allow' },
    });
    expect(new URL(((await res.json()) as { redirect: string }).redirect).port).toBe('53123');
  });

  it('refuses an unknown grant type', async () => {
    const res = await exchange({ grant_type: 'password', username: 'a', password: 'b' });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe('unsupported_grant_type');
  });
});
