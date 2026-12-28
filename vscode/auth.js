'use strict';

const crypto = require('node:crypto');
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const { CascadeError } = require('./cascade');

const origin = 'https://cascadeai.in';
const callback = '/cascade/callback';
const clientName = 'Cascade AI for VS Code';
const keyName = 'cascadeAi.cascadeai.in.appKey'; // Keep existing 0.1 installations.
const sessionName = 'cascadeAi.cascadeai.in.oauth';
const registrationName = 'cascadeAi.cascadeai.in.client';
const newId = () => crypto.randomBytes(32).toString('base64url');
const expired = 'Your Cascade sign-in expired. Sign in again to continue.';

async function post(send, endpoint, params, signal) {
  const json = endpoint === 'register';
  const response = await send(origin + '/oauth/' + endpoint, {
    method: 'POST', redirect: 'error',
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000),
    headers: { 'Content-Type': json ? 'application/json' : 'application/x-www-form-urlencoded' },
    body: json ? JSON.stringify(params) : new URLSearchParams(params).toString(),
  });
  if (response.status === 429) throw new CascadeError('Cascade is limiting sign-in attempts. Try again later.');
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    if (error?.error === 'invalid_grant') throw new CascadeError(expired);
    throw new CascadeError('Cascade could not complete this sign-in request. Please try again.');
  }
  if (endpoint !== 'revoke') return response.json();
}

function session(data, clientId, id) {
  if (!data?.access_token?.startsWith('cat_') || !data.refresh_token?.startsWith('crt_') ||
      data.scope !== 'v1' || !Number.isFinite(data.expires_in) || data.expires_in <= 0) {
    throw new CascadeError('Cascade returned an unexpected session. Sign in again.');
  }
  return {
    clientId, id, access: data.access_token, refresh: data.refresh_token,
    expires: Date.now() + data.expires_in * 1000,
  };
}

async function clientForInstallation(send, signal, storage) {
  const saved = storage?.get(registrationName);
  // Cascade removes unused registrations after 30 days. The client ID is
  // public. Only cache it locally and never sync it between installations.
  if (saved?.id && saved.created > Date.now() - 28 * 86400000) return saved.id;
  const registration = await post(send, 'register', {
    client_name: clientName, redirect_uris: ['http://127.0.0.1' + callback], token_endpoint_auth_method: 'none',
  }, signal);
  const id = registration?.client_id;
  if (!id || typeof id !== 'string') throw new CascadeError('Could not register VS Code with Cascade.');
  await storage?.update(registrationName, { id, created: Date.now() });
  return id;
}

// RFC 8252. Bind only on IPv4 loopback and ignore stray requests without
// consuming the sign-in attempt.
async function authorize({ provider, send, open, signal, storage }) {
  if (!['cascade', 'google', 'github'].includes(provider)) throw new CascadeError('Unknown sign-in option.');
  const state = newId();
  const verifier = newId();
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  const clientId = await clientForInstallation(send, signal, storage);
  signal.throwIfAborted();
  const server = http.createServer({ requestTimeout: 10000 });
  let cancel;
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const host = '127.0.0.1:' + server.address().port;
    const redirect = 'http://' + host + callback;
    const url = new URL('/oauth/authorize', origin);
    url.search = new URLSearchParams({
      response_type: 'code', client_id: clientId, redirect_uri: redirect, scope: 'v1', state,
      code_challenge_method: 'S256', code_challenge: challenge,
      ...(provider === 'cascade' ? {} : { provider }),
    });
    const code = await new Promise((resolve, reject) => {
      cancel = () => reject(signal.reason);
      if (signal.aborted) return cancel();
      signal.addEventListener('abort', cancel, { once: true });
      server.on('request', (request, res) => {
        const deny = () => res.writeHead(400).end('Invalid sign-in response.');
        if (request.method !== 'GET' || request.headers.host !== host || !request.url?.startsWith(callback + '?')) return deny();
        const params = new URL(request.url, redirect).searchParams;
        if (params.get('state') !== state || params.getAll('state').length !== 1) return deny();
        const value = params.get('code');
        const ok = value && !params.has('error') && params.getAll('code').length === 1;
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
          'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
          Connection: 'close',
        });
        res.end('<!doctype html><title>Cascade AI</title><body style="color-scheme:light dark;font:16px system-ui;text-align:center;margin:18vh auto;max-width:440px"><h1>Cascade AI</h1><p>' +
          (ok ? 'Return to VS Code to finish signing in.' : 'Sign-in cancelled.') + '</p>You can close this window.</body>');
        if (ok) resolve(value);
        else reject(new CascadeError('Sign-in cancelled. No account was connected.'));
      });
      Promise.resolve(open(url.toString())).then(opened => {
        if (!opened) reject(new CascadeError('Could not open your browser. Try signing in again.'));
      }, reject);
    });
    const data = await post(send, 'token', {
      grant_type: 'authorization_code', client_id: clientId, redirect_uri: redirect, code, code_verifier: verifier,
    }, signal);
    return session(data, clientId, crypto.randomUUID());
  } finally {
    if (cancel) signal.removeEventListener('abort', cancel);
    server.close();
    server.closeAllConnections();
  }
}

// A refresh token may be redeemed only once, including across VS Code windows.
// Keep only a lock on disk. Credentials always stay in SecretStorage.
async function exclusive(context, fn) {
  const root = context.globalStorageUri.fsPath;
  await fs.mkdir(root, { recursive: true });
  const lock = path.join(root, 'session.lock');
  for (let i = 0; i < 200; i++) {
    let file;
    try { file = await fs.open(lock, 'wx', 0o600); }
    catch (err) {
      if (err.code !== 'EEXIST') throw err;
      const stat = await fs.stat(lock).catch(() => undefined);
      if (stat && Date.now() - stat.mtimeMs > 90000) await fs.unlink(lock).catch(() => {});
      await sleep(100);
      continue;
    }
    try { return await fn(); }
    finally { await file.close(); await fs.unlink(lock).catch(() => {}); }
  }
  throw new CascadeError('Another VS Code window is refreshing your sign-in. Try again shortly.');
}

function account(context, send) {
  const { secrets } = context;
  async function read() {
    const raw = await secrets.get(sessionName);
    if (raw) return { kind: 'oauth', ...JSON.parse(raw) };
    const key = await secrets.get(keyName);
    return key ? { kind: 'key', access: key, id: crypto.createHash('sha256').update(key).digest('hex') } : null;
  }
  async function current() {
    const saved = await read();
    if (saved?.kind !== 'oauth' || saved.expires > Date.now() + 60000) return saved;
    return exclusive(context, async () => {
      const latest = await read();
      if (latest?.kind !== 'oauth' || latest.expires > Date.now() + 60000) return latest;
      const data = await post(send, 'token', {
        grant_type: 'refresh_token', refresh_token: latest.refresh, client_id: latest.clientId,
      }).catch(async error => {
        if (error.message === expired) await secrets.delete(sessionName);
        throw error;
      });
      const next = session(data, latest.clientId, latest.id);
      await secrets.store(sessionName, JSON.stringify(next));
      return { kind: 'oauth', ...next };
    });
  }
  async function login(options) {
    const next = await authorize({ ...options, send, storage: context.globalState });
    options.signal.throwIfAborted();
    await exclusive(context, async () => {
      options.signal.throwIfAborted();
      await secrets.store(sessionName, JSON.stringify(next));
      await secrets.delete(keyName);
    });
  }
  async function logout() {
    return exclusive(context, async () => {
      const saved = await read();
      await secrets.delete(keyName);
      await secrets.delete(sessionName);
      if (saved?.kind === 'oauth') {
        try { await post(send, 'revoke', { token: saved.refresh }); }
        catch {
          throw new CascadeError('Signed out locally. Revoke VS Code in Cascade Settings → Connected apps to finish disconnecting.');
        }
      }
    });
  }
  return { read, current, login, logout };
}

module.exports = { account, authorize, keyName, sessionName };
