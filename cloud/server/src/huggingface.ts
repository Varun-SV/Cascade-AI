// An interactive run can borrow only the signed-in user's connection.
// Neither the browser nor the chat payload receives any provider credentials.
import type { Express } from 'express';
import {
  beginHuggingFace, finishHuggingFace, HF_NATIVE_CLIENT, HuggingFaceAccount,
  HuggingFaceProvider, lendHuggingFace, type HuggingFaceGrant, type ModelInfo,
} from '#cascade-ai';
import { sessionMiddleware, type AuthedRequest } from './auth/session.js';
import { decryptAtRest, encryptAtRest } from './secrets.js';
import type { CloudEnv } from './env.js';
import type { CloudStore } from './db.js';

const PURPOSE = 'cascade-huggingface-v1';
const COOKIE = 'cascade_hf_state';
const TTL = 10 * 60 * 1000;
const WEB_APP = '/.well-known/oauth-cimd/huggingface-web';
const base = (env: CloudEnv) => env.OAUTH_REDIRECT_BASE_URL.replace(/\/$/, '');
export function huggingFaceOffered(env: CloudEnv) {
  return !!env.APP_PROVIDER_KEYS_SECRET && (!!env.HUGGINGFACE_CLIENT_ID || base(env).startsWith('https://'));
}

// Serialize refresh for a user's rotating grant across concurrent chat routers.
const locks = new WeakMap<CloudStore, Map<string, Promise<unknown>>>();
export function accountFor(env: CloudEnv, store: CloudStore, user: string, ask?: typeof fetch) {
  let byUser = locks.get(store);
  if (!byUser) { byUser = new Map(); locks.set(store, byUser); }
  const queues = byUser;
  const key = env.APP_PROVIDER_KEYS_SECRET;
  const context = 'huggingface:' + user;
  return new HuggingFaceAccount(() => {
    if (!key) return undefined;
    const blob = store.huggingFaceBlob(user);
    if (!blob) return undefined;
    try { return JSON.parse(decryptAtRest(blob, key, PURPOSE, context)) as HuggingFaceGrant; }
    catch { return undefined; }
  }, grant => {
    if (grant && !key) throw new Error('Hugging Face is unavailable.');
    store.setHuggingFaceBlob(user, grant && encryptAtRest(JSON.stringify(grant), key!, PURPOSE, context));
  }, ask, async work => {
    const prev = queues.get(user) ?? Promise.resolve();
    const next = prev.then(work, work);
    queues.set(user, next);
    try { return await next; } finally { if (queues.get(user) === next) queues.delete(user); }
  });
}

export function borrowHuggingFace(env: CloudEnv, store: CloudStore, user: string, interactive: boolean) {
  if (!interactive || !huggingFaceOffered(env)) throw new Error('Hugging Face requires an interactive chat and a connected account.');
  const account = accountFor(env, store, user);
  const view = account.view();
  if (!view?.ready) throw new Error('Reconnect Hugging Face in Connections.');
  return lendHuggingFace(account, view.id);
}

export function registerHuggingFace(app: Express, env: CloudEnv, store: CloudStore, ask?: typeof fetch) {
  const auth = sessionMiddleware(env.SESSION_SECRET);
  const offered = huggingFaceOffered(env);
  const root = base(env);
  const clientId = env.HUGGINGFACE_CLIENT_ID || root + WEB_APP;
  const redirect = root + '/auth/huggingface/callback';
  const cookie = { path: '/auth/huggingface', httpOnly: true, sameSite: 'lax' as const, secure: root.startsWith('https://') };
  const id = (req: AuthedRequest) => req.session!.userId;
  const get = (req: AuthedRequest) => accountFor(env, store, id(req), ask);
  const pending = new Map<string, { flow: ReturnType<typeof beginHuggingFace>; until: number; consumed?: boolean; before: string | null }>();

  // Public OAuth client metadata for Hugging Face's automatic registration.
  // The web client and the installed apps have different client IDs and redirects.
  app.get('/.well-known/oauth-cimd', (_req, res) => {
    const client_id = root === 'https://cascadeai.in' ? HF_NATIVE_CLIENT : root + '/.well-known/oauth-cimd';
    res.json({ client_id, client_name: 'Cascade AI on this computer', redirect_uris: ['http://127.0.0.1/auth/callback'], token_endpoint_auth_method: 'none' });
  });
  app.get(WEB_APP, (_req, res) => {
    res.json({ client_id: root + WEB_APP, client_name: 'Cascade AI web', redirect_uris: [redirect], token_endpoint_auth_method: 'none' });
  });
  app.get('/api/huggingface', auth, (req: AuthedRequest, res) => {
    const view = offered ? get(req).view() : null;
    res.set('Cache-Control', 'no-store').json({ offered, login: view?.login ?? null, ready: !!view?.ready });
  });
  app.get('/auth/huggingface', auth, (req: AuthedRequest, res) => {
    if (!offered) { res.status(503).json({ error: 'Hugging Face is unavailable on this server.' }); return; }
    for (const [user, item] of pending) if (item.until <= Date.now()) pending.delete(user);
    const flow = beginHuggingFace(clientId, redirect);
    pending.set(id(req), { flow, until: Date.now() + TTL, before: get(req).view()?.id ?? null });
    res.cookie(COOKIE, flow.state, { ...cookie, maxAge: TTL });
    res.set('Cache-Control','no-store').redirect(flow.url);
  });
  app.get('/auth/huggingface/callback', auth, async (req: AuthedRequest, res) => {
    res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
    const back = (status: string) => res.redirect(env.WEB_ORIGIN.replace(/\/$/, '') + '/?huggingface=' + status);
    const user = id(req);
    const p = pending.get(user);
    const { code, state, error } = req.query;
    const from = /(?:^|;\s*)cascade_hf_state=([^;]+)/.exec(req.headers.cookie ?? '')?.[1];
    if (!p || p.consumed || state !== p.flow.state || from !== state || p.until <= Date.now()) { back('failed'); return; }
    p.consumed = true;
    res.clearCookie(COOKIE, cookie);
    if (error || typeof code !== 'string' || !code) { pending.delete(user); back('cancelled'); return; }
    try {
      const grant = await finishHuggingFace(p.flow, code, state, ask);
      if (pending.get(user) !== p || p.until <= Date.now()) throw new Error('Connection was cancelled.');
      await get(req).connect(grant, p.before);
      back('connected');
    } catch { back('failed'); }
    finally { if (pending.get(user) === p) pending.delete(user); }
  });
  app.delete('/api/huggingface', auth, async (req: AuthedRequest, res) => {
    pending.delete(id(req));
    res.json({ revoked: await get(req).disconnect() });
  });
  app.get('/api/huggingface/models', auth, async (req: AuthedRequest, res) => {
    try {
      const lent = borrowHuggingFace(env, store, id(req), true);
      try {
        const provider = new HuggingFaceProvider(lent.row, { id: 'huggingface', provider: 'huggingface' } as ModelInfo, ask);
        res.set('Cache-Control','no-store').json({ models: await provider.listModels() });
      } finally { lent.release(); }
    } catch { res.status(409).json({ error: 'Could not list Hugging Face models. Check the connected account.' }); }
  });
}
