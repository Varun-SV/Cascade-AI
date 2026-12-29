'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { mkdtemp, readdir, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { account, authorize, keyName, sessionName } = require('../auth');

const tokens = {
  access_token: 'cat_example', refresh_token: 'crt_example', expires_in: 3600, scope: 'v1',
};

function memory() {
  const map = new Map();
  return {
    get: key => map.get(key),
    store: (key, value) => map.set(key, value),
    update: (key, value) => map.set(key, value),
    delete: key => map.delete(key),
  };
}

async function context(t) {
  const fsPath = await mkdtemp(join(tmpdir(), 'cascade-login-'));
  t.after(() => rm(fsPath, { recursive: true, force: true }));
  return { secrets: memory(), globalState: memory(), globalStorageUri: { fsPath } };
}

// Use a real loopback HTTP client/server, but never open an actual identity
// provider, contact Cascade or use a credential from the test machine.
for (const provider of ['cascade', 'google', 'github']) {
  test('OAuth callback, state and PKCE for ' + provider, async () => {
    let params;
    let response;
    const registered = [];
    const send = async (url, opts) => {
      assert.equal(opts.redirect, 'error');
      if (url === 'https://cascadeai.in/oauth/register') {
        const body = JSON.parse(opts.body);
        assert.deepEqual(body.redirect_uris, ['http://127.0.0.1/cascade/callback']);
        assert.equal(body.token_endpoint_auth_method, 'none');
        registered.push(body);
        return Response.json({ client_id: 'test-client' });
      }
      assert.equal(url, 'https://cascadeai.in/oauth/token');
      const form = new URLSearchParams(opts.body);
      assert.equal(form.get('client_id'), 'test-client');
      assert.equal(form.get('grant_type'), 'authorization_code');
      assert.equal(form.get('code'), 'one-time');
      assert.equal(form.get('redirect_uri'), params.get('redirect_uri'));
      const hash = createHash('sha256').update(form.get('code_verifier')).digest('base64url');
      assert.equal(hash, params.get('code_challenge'));
      return Response.json(tokens);
    };
    const open = async raw => {
      const url = new URL(raw);
      assert.equal(url.origin + url.pathname, 'https://cascadeai.in/oauth/authorize');
      params = url.searchParams;
      assert.equal(params.get('provider'), provider === 'cascade' ? null : provider);
      assert.equal(params.get('scope'), 'v1');
      assert.equal(params.get('code_challenge_method'), 'S256');
      assert.equal(params.get('response_type'), 'code');
      const redirect = params.get('redirect_uri');
      assert.match(redirect, /^http:\/\/127\.0\.0\.1:\d+\/cascade\/callback$/);
      const state = params.get('state');
      assert.equal((await fetch(redirect + '?code=bad&state=wrong')).status, 400);
      assert.equal((await fetch(redirect + '?code=bad&state=' + state + '&state=other')).status, 400);
      response = fetch(redirect + '?state=' + state + '&code=one-time');
      return true;
    };
    const result = await authorize({ provider, send, open, signal: AbortSignal.timeout(10000) });
    assert.equal(registered.length, 1);
    assert.equal(result.access, tokens.access_token);
    assert.equal(result.refresh, tokens.refresh_token);
    const html = await (await response).text();
    assert.match(html, /Return to VS Code/);
    assert.doesNotMatch(html, /one-time|cat_example/);
  });
}

test('decline, cancellation and browser failures never exchange a code', async () => {
  const send = async url => {
    assert.equal(url, 'https://cascadeai.in/oauth/register');
    return Response.json({ client_id: 'test-client' });
  };
  const provider = 'cascade';
  const controller = new AbortController();
  const opts = { signal: controller.signal, provider, send };
  await assert.rejects(authorize({ ...opts, open: () => false }), /open your browser/);
  const decline = raw => {
    const params = new URL(raw).searchParams;
    void fetch(params.get('redirect_uri') + '?error=access_denied&state=' + params.get('state')).catch(() => {});
    return true;
  };
  await assert.rejects(authorize({ ...opts, open: decline }), /cancelled/);
  await assert.rejects(authorize({ ...opts, open: () => { controller.abort(); return true; } }), { name: 'AbortError' });
  await assert.rejects(authorize({ ...opts, provider: 'https://example.org' }), /Unknown/);
});

test('refresh is single-use across windows, rotated credentials stay in secrets and sign-out revokes', async t => {
  const ctx = await context(t);
  const initial = { expires: 0, refresh: 'crt_old', access: 'cat_old', clientId: 'app', id: 'profile' };
  ctx.secrets.store(sessionName, JSON.stringify(initial));
  let calls = 0;
  const send = async (url, opts) => {
    const params = new URLSearchParams(opts.body);
    if (++calls === 1) {
      assert.equal(url, 'https://cascadeai.in/oauth/token');
      assert.equal(params.get('refresh_token'), initial.refresh);
      assert.equal(params.get('grant_type'), 'refresh_token');
      return Response.json(tokens);
    }
    assert.equal(url, 'https://cascadeai.in/oauth/revoke');
    assert.equal(params.get('token'), tokens.refresh_token);
    return new Response();
  };
  const client = account(ctx, send);
  const [a, b] = await Promise.all([client.current(), account(ctx, send).current()]);
  assert.deepEqual(a, b);
  assert.equal(a.access, tokens.access_token);
  assert.equal(a.id, initial.id);
  assert.equal(calls, 1);
  assert.deepEqual(await readdir(ctx.globalStorageUri.fsPath), []);
  await client.logout();
  assert.equal(await client.read(), null);
  assert.equal(calls, 2);
});

test('expired grants can be replaced and existing app keys need no login', async t => {
  const ctx = await context(t);
  ctx.secrets.store(sessionName, JSON.stringify({ expires: 0, refresh: 'crt_old', clientId: 'app' }));
  const client = account(ctx, async () => Response.json({ error: 'invalid_grant' }, { status: 400 }));
  await assert.rejects(client.current(), /expired/);
  assert.equal(await client.read(), null);
  ctx.secrets.store(keyName, 'csk_saved');
  assert.equal((await client.current()).kind, 'key');
  assert.equal((await client.current()).access, 'csk_saved');
  await client.logout();
  assert.equal(await client.read(), null);
});
