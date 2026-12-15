// ─────────────────────────────────────────────
//  Cascade Cloud Server — Sign in with Cascade
// ─────────────────────────────────────────────
//
// OAuth 2.0 for outside apps (Open WebUI, a desktop tool, a script), so a user
// connects one with a sign-in instead of pasting a key, the way apps let people
// sign in with an existing account to use their plan.
//
//   • Apps register themselves (RFC 7591, public clients, no secret) with a name
//     and the exact addresses a sign-in may return to: https, or loopback http
//     for a desktop app (RFC 8252).
//   • Authorization code with PKCE S256 (RFC 7636), always. The consent page is
//     the web app's /oauth/authorize; it calls /api/oauth/* here.
//   • Access tokens last an hour; refresh tokens last 60 days and are single
//     use. Exchanging one twice revokes the grant: someone else has a copy.
//   • What a token reaches is an app key's: /v1 only, and runs that leave out
//     the account's memories, connectors and own skills (see app-access.ts).
//     Both are opaque random strings stored as SHA-256, so neither can pass the
//     session check the rest of the API and the socket use.
//   • Discovery (RFC 8414) at /.well-known/oauth-authorization-server, and
//     revocation (RFC 7009) at /oauth/revoke.

import { randomBytes } from 'node:crypto';
import express, { type Express, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import type { CloudEnv } from './env.js';
import type { AppClient, CloudStore } from './db.js';
import { sessionMiddleware, type AuthedRequest } from './auth/session.js';
import { APP_ACCESS_PREFIX, APP_REFRESH_PREFIX, hashAppKey } from './app-access.js';
import { isLoopbackRedirect, verifyPkce } from './native-auth.js';

export const APP_ACCESS_TTL_MS = 60 * 60 * 1000;
export const APP_REFRESH_TTL_MS = 60 * 24 * 60 * 60 * 1000;
export const APP_CODE_TTL_MS = 60 * 1000;
/** An app nobody signed in to is forgotten after this long. */
export const APP_CLIENT_STALE_MS = 30 * 24 * 60 * 60 * 1000;
export const APP_SCOPE = 'v1';
const MAX_REDIRECT_URIS = 5;
const MAX_CLIENT_NAME = 60;
const CODE_FLOW = 'app_code';

/** An address a sign-in may return to: https without a fragment or credentials, or loopback http. */
export function isAllowedRedirect(raw: string): boolean {
  if (typeof raw !== 'string' || raw.length > 2000) return false;
  let u: URL;
  try { u = new URL(raw); } catch { return false; }
  if (u.hash || u.username || u.password) return false;
  if (u.protocol === 'https:') return true;
  return isLoopbackRedirect(raw);
}

/**
 * Whether a requested address is one the app registered. Exact, except that a
 * loopback address may use any port (RFC 8252 §7.3): a desktop app picks a free
 * one each time.
 */
export function redirectMatches(registered: readonly string[], requested: string): boolean {
  if (registered.includes(requested)) return true;
  if (!isLoopbackRedirect(requested)) return false;
  let want: URL;
  try { want = new URL(requested); } catch { return false; }
  return registered.some((r) => {
    if (!isLoopbackRedirect(r)) return false;
    const have = new URL(r);
    return have.hostname === want.hostname && have.pathname === want.pathname && have.search === want.search;
  });
}

const token = (prefix: string) => `${prefix}${randomBytes(32).toString('base64url')}`;

/** An authorization request the consent page shows, checked. */
type AuthorizeCheck =
  | { ok: true; client: AppClient; redirectUri: string; state: string; challenge: string }
  /** Never sent back to the app: its address is not one it registered. */
  | { ok: false; error: string; redirect: null }
  /** Sent back to the app's (registered) address. */
  | { ok: false; error: string; redirect: string };

function withParams(uri: string, params: Record<string, string>): string {
  const u = new URL(uri);
  for (const [k, v] of Object.entries(params)) if (v) u.searchParams.set(k, v);
  return u.toString();
}

export function checkAuthorizeRequest(q: Record<string, unknown>, store: CloudStore): AuthorizeCheck {
  const str = (k: string) => (typeof q[k] === 'string' ? (q[k] as string) : '');
  const client = store.getAppClient(str('client_id'));
  if (!client) return { ok: false, error: 'This app is not registered with Cascade.', redirect: null };
  const redirectUri = str('redirect_uri') || (client.redirectUris.length === 1 ? client.redirectUris[0]! : '');
  if (!redirectUri || !redirectMatches(client.redirectUris, redirectUri)) {
    return { ok: false, error: 'This app asked to return to an address it did not register.', redirect: null };
  }
  const state = str('state');
  const back = (error: string, description: string) => ({
    ok: false as const, error: description, redirect: withParams(redirectUri, { error, error_description: description, state }),
  });
  if (str('response_type') !== 'code') return back('unsupported_response_type', 'Only response_type=code is supported.');
  if (str('code_challenge_method') !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(str('code_challenge'))) {
    return back('invalid_request', 'PKCE is required: code_challenge with code_challenge_method=S256.');
  }
  const scope = str('scope');
  if (scope && scope.split(' ').some((s) => s !== APP_SCOPE)) return back('invalid_scope', `The only scope is "${APP_SCOPE}".`);
  return { ok: true, client, redirectUri, state, challenge: str('code_challenge') };
}

function issueTokens(store: CloudStore, grantId: string, now: number) {
  const access = token(APP_ACCESS_PREFIX);
  const refresh = token(APP_REFRESH_PREFIX);
  store.addAppToken({ grantId, kind: 'access', tokenHash: hashAppKey(access), expiresAt: now + APP_ACCESS_TTL_MS }, now);
  store.addAppToken({ grantId, kind: 'refresh', tokenHash: hashAppKey(refresh), expiresAt: now + APP_REFRESH_TTL_MS }, now);
  return {
    access_token: access, token_type: 'Bearer', expires_in: APP_ACCESS_TTL_MS / 1000,
    refresh_token: refresh, scope: APP_SCOPE,
  };
}

/** RFC 6749 §5.2 error. */
function oauthError(res: Response, status: number, error: string, description: string): void {
  res.status(status).set('Cache-Control', 'no-store').json({ error, error_description: description });
}

export function registerAppOAuthRoutes(app: Express, env: CloudEnv, store: CloudStore): void {
  const base = env.OAUTH_REDIRECT_BASE_URL.replace(/\/$/, '');
  const web = env.WEB_ORIGIN.replace(/\/$/, '');
  const form = express.urlencoded({ extended: false, limit: '16kb' });
  const auth = sessionMiddleware(env.SESSION_SECRET);

  app.get('/.well-known/oauth-authorization-server', (_req, res) => {
    res.json({
      issuer: base,
      authorization_endpoint: `${web}/oauth/authorize`,
      token_endpoint: `${base}/oauth/token`,
      registration_endpoint: `${base}/oauth/register`,
      revocation_endpoint: `${base}/oauth/revoke`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      revocation_endpoint_auth_methods_supported: ['none'],
      scopes_supported: [APP_SCOPE],
    });
  });

  // Open registration, as RFC 7591 and MCP clients expect; rate-limited, and an
  // app nobody signs in to is forgotten after APP_CLIENT_STALE_MS.
  const registerLimit = rateLimit({ windowMs: 60 * 60 * 1000, limit: 20, standardHeaders: 'draft-7', legacyHeaders: false });
  app.post('/oauth/register', registerLimit, (req: Request, res: Response) => {
    const body = (req.body ?? {}) as { client_name?: unknown; redirect_uris?: unknown; token_endpoint_auth_method?: unknown };
    const name = typeof body.client_name === 'string' ? body.client_name.trim() : '';
    const uris = Array.isArray(body.redirect_uris) ? body.redirect_uris : [];
    if (!name || name.length > MAX_CLIENT_NAME) {
      oauthError(res, 400, 'invalid_client_metadata', `client_name is required, at most ${MAX_CLIENT_NAME} characters.`);
      return;
    }
    if (!uris.length || uris.length > MAX_REDIRECT_URIS || !uris.every((u) => typeof u === 'string' && isAllowedRedirect(u))) {
      oauthError(res, 400, 'invalid_redirect_uri', `redirect_uris needs 1 to ${MAX_REDIRECT_URIS} addresses: https, or http on 127.0.0.1, [::1] or localhost, without a fragment.`);
      return;
    }
    if (body.token_endpoint_auth_method !== undefined && body.token_endpoint_auth_method !== 'none') {
      oauthError(res, 400, 'invalid_client_metadata', 'Only public clients are supported: token_endpoint_auth_method "none", with PKCE.');
      return;
    }
    const client = store.registerAppClient({ name, redirectUris: uris as string[] }, Date.now(), APP_CLIENT_STALE_MS);
    res.status(201).set('Cache-Control', 'no-store').json({
      client_id: client.id,
      client_id_issued_at: Math.floor(client.createdAt / 1000),
      client_name: client.name,
      redirect_uris: client.redirectUris,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      scope: APP_SCOPE,
    });
  });

  // The consent page reads what it is asked to show. Signed in, so a stranger
  // can't probe; the answer has nothing secret in it either way.
  app.get('/api/oauth/authorize', auth, (req: AuthedRequest, res: Response) => {
    const check = checkAuthorizeRequest(req.query as Record<string, unknown>, store);
    if (!check.ok) { res.status(400).json({ error: check.error, redirect: check.redirect }); return; }
    res.json({ client: { name: check.client.name }, host: new URL(check.redirectUri).host, redirectUri: check.redirectUri });
  });

  app.post('/api/oauth/authorize', auth, (req: AuthedRequest, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const check = checkAuthorizeRequest(body, store);
    if (!check.ok) { res.status(400).json({ error: check.error, redirect: check.redirect }); return; }
    if (body['decision'] !== 'allow') {
      res.json({ redirect: withParams(check.redirectUri, { error: 'access_denied', error_description: 'The user did not allow it.', state: check.state }) });
      return;
    }
    const now = Date.now();
    const grantId = store.grantForAppClient(req.session!.userId, check.client, now);
    const code = randomBytes(32).toString('base64url');
    store.saveAuthFlow(CODE_FLOW, hashAppKey(code), JSON.stringify({
      grantId, clientId: check.client.id, redirectUri: check.redirectUri, challenge: check.challenge,
    }), now + APP_CODE_TTL_MS);
    res.json({ redirect: withParams(check.redirectUri, { code, state: check.state }) });
  });

  const tokenLimit = rateLimit({ windowMs: 60 * 1000, limit: 60, standardHeaders: 'draft-7', legacyHeaders: false });
  app.post('/oauth/token', tokenLimit, form, (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const str = (k: string) => (typeof body[k] === 'string' ? (body[k] as string) : '');
    const now = Date.now();
    const grantType = str('grant_type');

    if (grantType === 'authorization_code') {
      const raw = store.takeAuthFlow(CODE_FLOW, hashAppKey(str('code')));
      if (!raw) { oauthError(res, 400, 'invalid_grant', 'The code is unknown, used or expired.'); return; }
      const code = JSON.parse(raw) as { grantId: string; clientId: string; redirectUri: string; challenge: string };
      if (str('client_id') !== code.clientId) { oauthError(res, 400, 'invalid_grant', 'The code was issued to another app.'); return; }
      if (str('redirect_uri') && str('redirect_uri') !== code.redirectUri) { oauthError(res, 400, 'invalid_grant', 'redirect_uri does not match the sign-in.'); return; }
      if (!verifyPkce(str('code_verifier'), code.challenge)) { oauthError(res, 400, 'invalid_grant', 'code_verifier does not match the code_challenge.'); return; }
      if (!store.getLiveAppGrant(code.grantId)) { oauthError(res, 400, 'invalid_grant', 'Access was revoked.'); return; }
      res.set('Cache-Control', 'no-store').json(issueTokens(store, code.grantId, now));
      return;
    }

    if (grantType === 'refresh_token') {
      const used = store.useAppRefresh(hashAppKey(str('refresh_token')), now);
      if (!used) { oauthError(res, 400, 'invalid_grant', 'The refresh token is unknown, revoked or expired.'); return; }
      if (used.clientId !== str('client_id')) { oauthError(res, 400, 'invalid_grant', 'The refresh token was issued to another app.'); return; }
      if (used.status === 'reused') {
        // Exchanged before: whoever holds the other copy must lose access too.
        store.revokeAppGrantById(used.grantId, now);
        oauthError(res, 400, 'invalid_grant', 'This refresh token was already used, so access was revoked. Sign in again.');
        return;
      }
      res.set('Cache-Control', 'no-store').json(issueTokens(store, used.grantId, now));
      return;
    }

    oauthError(res, 400, 'unsupported_grant_type', 'grant_type must be authorization_code or refresh_token.');
  });

  // RFC 7009: revoking either token ends the app's access. Unknown tokens are not an error.
  app.post('/oauth/revoke', tokenLimit, form, (req: Request, res: Response) => {
    const t = (req.body as { token?: unknown } | undefined)?.token;
    if (typeof t === 'string' && (t.startsWith(APP_ACCESS_PREFIX) || t.startsWith(APP_REFRESH_PREFIX))) {
      const found = store.appTokenGrant(hashAppKey(t));
      if (found) store.revokeAppGrantById(found.grantId, Date.now());
    }
    res.status(200).end();
  });
}
