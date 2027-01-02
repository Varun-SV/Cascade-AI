// Shared public-client OAuth. Only these fixed hosts see credentials. The
// renderer, project settings and run history only ever see an account handle.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { chatGptDir as accountDir, writeAtomic } from './chatgpt/store.js';
import { withAsyncLock } from './chatgpt/lock.js';
import { startLoopback } from './chatgpt/oauth.js';
import { proxyFetch } from '../utils/proxy.js';
import type { ProviderConfig } from '../types.js';

const HOST = 'https://huggingface.co';
const SCOPES = 'profile inference-api';
export const HF_NATIVE_CLIENT = 'https://cascadeai.in/.well-known/oauth-cimd';
const bytes = () => randomBytes(32).toString('base64url');
const again = () => new Error('Hugging Face is disconnected or the account changed. Reconnect and start a new run.');
export interface HuggingFaceGrant {
  id: string; login: string; clientId: string;
  access: string; refresh?: string; expires: number;
}

export function beginHuggingFace(clientId: string, redirect: string) {
  const state = bytes(), verifier = bytes();
  const params = new URLSearchParams({
    client_id: clientId, redirect_uri: redirect, scope: SCOPES, response_type: 'code', state,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
  });
  return { clientId, redirect, state, verifier, url: HOST + '/oauth/authorize?' + params.toString() };
}

async function post(ask: typeof fetch, endpoint: 'token' | 'device' | 'revoke', form: Record<string,string>, signal?: AbortSignal) {
  const deadline = AbortSignal.timeout(15_000);
  return ask(HOST + '/oauth/' + endpoint, {
    method: 'POST', body: new URLSearchParams(form), redirect: 'error',
    headers: { Accept: 'application/json' }, signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
  });
}

function readGrant(raw: Record<string, unknown>, clientId: string, previous?: HuggingFaceGrant): HuggingFaceGrant {
  const scope = raw['scope'];
  if (typeof scope === 'string' && !scope.split(/\s+/).includes('inference-api')) throw new Error('Allow inference access on Hugging Face to use its models.');
  const access = raw['access_token'], refresh = raw['refresh_token'], ttl = raw['expires_in'];
  if (typeof access !== 'string' || !access || typeof ttl !== 'number' || !Number.isFinite(ttl) || ttl <= 0
    || (raw['token_type'] && String(raw['token_type']).toLowerCase() !== 'bearer')) throw again();
  return {
    id: previous?.id ?? randomUUID(), clientId, login: previous?.login ?? '', access,
    refresh: typeof refresh === 'string' && refresh ? refresh : previous?.refresh, expires: Date.now() + 1000 * ttl,
  };
}

async function identify(grant: HuggingFaceGrant, ask: typeof fetch): Promise<HuggingFaceGrant> {
  const res = await ask(HOST + '/api/whoami-v2', {
    headers: { Authorization: 'Bearer ' + grant.access }, redirect: 'error', signal: AbortSignal.timeout(12_000),
  });
  const name = res.ok ? (await res.json() as { name?: unknown }).name : undefined;
  if (typeof name !== 'string' || !/^[\w.-]{1,128}$/.test(name)) throw new Error('Could not confirm this Hugging Face account.');
  return { ...grant, login: name };
}

export async function finishHuggingFace(flow: ReturnType<typeof beginHuggingFace>, code: string, state: string, ask: typeof fetch = proxyFetch) {
  if (!code || !state || state !== flow.state) throw new Error('This sign-in did not start here. Start again.');
  const res = await post(ask, 'token', {
    grant_type: 'authorization_code', client_id: flow.clientId, redirect_uri: flow.redirect, code_verifier: flow.verifier, code,
  });
  if (!res.ok) throw new Error('Hugging Face did not complete sign-in. Check the app registration and try again.');
  return identify(readGrant(await res.json() as Record<string,unknown>, flow.clientId), ask);
}

type Lock = <T>(work: () => Promise<T>) => Promise<T>;
export class HuggingFaceAccount {
  constructor(
    private read: () => HuggingFaceGrant | undefined,
    private save: (grant: HuggingFaceGrant | undefined) => void,
    private ask: typeof fetch = proxyFetch,
    private lock: Lock = work => work(),
  ) {}

  view(): { login: string; id: string; ready: boolean } | null {
    const g = this.read();
    return g ? { login: g.login, id: g.id, ready: !!g.refresh || g.expires > Date.now() + 60_000 } : null;
  }

  async connect(grant: HuggingFaceGrant, expected: string | null = this.view()?.id ?? null): Promise<void> {
    await this.lock(async () => {
      if ((this.read()?.id ?? null) !== expected) throw again();
      this.save(grant);
    });
  }

  private pending = new Map<string, Promise<string>>();
  async access(id: string): Promise<string> {
    const now = this.read();
    if (!now || now.id !== id) throw again();
    if (now.expires > Date.now() + 60_000) return now.access;
    const active = this.pending.get(id);
    if (active) return active;
    const renewed = this.lock(async () => {
      const g = this.read();
      if (!g || g.id !== id) throw again();
      if (g.expires > Date.now() + 60_000) return g.access;
      if (!g.refresh) throw again();
      const res = await post(this.ask, 'token', { client_id: g.clientId, grant_type: 'refresh_token', refresh_token: g.refresh });
      const raw = await res.json().catch(() => ({})) as Record<string,unknown>;
      const current = this.read();
      if (!current || current.id !== id || current.refresh !== g.refresh) throw again();
      if (!res.ok) {
        if (raw?.error === 'invalid_grant') this.save({ ...g, refresh: undefined, expires: 0 });
        throw again();
      }
      const fresh = readGrant(raw, g.clientId, g);
      this.save(fresh);
      return fresh.access;
    }).finally(() => this.pending.delete(id));
    this.pending.set(id, renewed);
    return renewed;
  }

  /** Remove first, even offline. Tell the user if upstream revocation still needs doing. */
  async disconnect(): Promise<boolean> {
    const old = await this.lock(async () => {
      const g = this.read();
      this.save(undefined);
      return g;
    });
    if (!old) return true;
    return post(this.ask, 'revoke', { client_id: old.clientId, token: old.refresh ?? old.access })
      .then(r => r.ok, () => false);
  }
}

export function nativeHuggingFace(dir = accountDir(), ask: typeof fetch = proxyFetch): HuggingFaceAccount {
  const file = path.join(dir, 'huggingface.json');
  return new HuggingFaceAccount(() => {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')) as HuggingFaceGrant; } catch { return undefined; }
  }, g => {
    if (g) writeAtomic(file, JSON.stringify(g));
    else fs.rmSync(file, { force: true });
  }, ask, work => {
    fs.mkdirSync(dir, { mode: 0o700, recursive: true });
    return withAsyncLock(file + '.lock', work);
  });
}

export function huggingFaceRow(dir?: string): ProviderConfig[] {
  const g = nativeHuggingFace(dir).view();
  return g?.ready ? [{ type: 'huggingface', label: 'Hugging Face', credentialSource: 'hf-local:' + g.id }] : [];
}

const borrowed = new Map<string, () => Promise<string>>();
export function lendHuggingFace(account: HuggingFaceAccount, id: string) {
  const name = 'hf-run:' + randomUUID();
  borrowed.set(name, () => account.access(id));
  const row: ProviderConfig = { type: 'huggingface', label: 'Hugging Face', authToken: name };
  return { row, release: () => { borrowed.delete(name); } };
}
export async function tokenForHuggingFace(row: ProviderConfig): Promise<string> {
  if (row.authToken !== undefined) {
    const get = borrowed.get(row.authToken);
    if (get) return get();
  } else if (row.credentialSource?.startsWith('hf-local:')) {
    return nativeHuggingFace().access(row.credentialSource.slice('hf-local:'.length));
  }
  throw again();
}


export type HuggingFaceSignIn = {
  open: (url: string) => Promise<void> | void;
  device?: (url: string, code: string) => void;
  signal?: AbortSignal;
};

async function onDevice(clientId: string, show: NonNullable<HuggingFaceSignIn['device']>, signal?: AbortSignal) {
  const res = await post(proxyFetch, 'device', { client_id: clientId, scope: SCOPES }, signal);
  if (!res.ok) throw new Error('Hugging Face could not start device sign-in. Try signing in with a browser.');
  const body = await res.json() as { verification_uri: string; user_code: string; device_code: string; interval?: number; expires_in: number };
  const url = new URL(body.verification_uri);
  if (url.origin !== HOST || !/^[A-Za-z0-9-]{3,32}$/.test(body.user_code) || !body.device_code) throw again();
  show(url.href, body.user_code);
  const end = Date.now() + Math.min(900, body.expires_in) * 1000;
  let wait = Math.max(1, body.interval || 5);
  while (Date.now() < end) {
    await sleep(wait * 1000, undefined, { signal });
    const next = await post(proxyFetch, 'token', { grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: body.device_code, client_id: clientId }, signal);
    const result = await next.json() as Record<string,unknown>;
    if (next.ok) return identify(readGrant(result, clientId), proxyFetch);
    if (result.error === 'slow_down') wait += 5;
    else if (result.error !== 'authorization_pending') break;
  }
  throw new Error('Hugging Face device login expired or was cancelled.');
}

export async function connectHuggingFaceHere(opts: HuggingFaceSignIn) {
  const account = nativeHuggingFace();
  const before = account.view()?.id ?? null;
  const clientId = process.env['CASCADE_HUGGINGFACE_CLIENT_ID'] || HF_NATIVE_CLIENT;
  const signal = opts.signal;
  signal?.throwIfAborted();
  let grant: HuggingFaceGrant;
  if (opts.device) grant = await onDevice(clientId, opts.device, signal);
  else {
    const loop = await startLoopback({ preferredPort: 0 });
    const cancel = () => loop.close();
    signal?.addEventListener('abort', cancel, { once: true });
    try {
      signal?.throwIfAborted();
      const flow = beginHuggingFace(clientId, loop.redirectUri);
      await opts.open(flow.url);
      const returned = await loop.callback;
      if (returned.has('error')) throw new Error('Hugging Face sign-in was cancelled.');
      grant = await finishHuggingFace(flow, returned.get('code') ?? '', returned.get('state') ?? '');
    } finally {
      signal?.removeEventListener('abort', cancel);
      loop.close();
    }
  }
  signal?.throwIfAborted();
  await account.connect(grant, before);
  return grant.login;
}
