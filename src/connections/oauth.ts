import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { proxyFetch } from '../utils/proxy.js';
import { workService, type WorkId, type WorkService } from './catalog.js';

export type WorkClient = {
  id: string;
  secret?: string;
  tenant?: string;
  pickerKey?: string;
  project?: string;
  resource?: string;
  deployment?: string;
};
export interface WorkGrant {
  service: WorkId;
  id: string;
  clientId: string;
  tenant?: string;
  access: string;
  refresh?: string;
  expires: number;
  file?: { id: string; drive?: string; name: string; format: 'text' | 'doc' };
  project?: string;
  resource?: string;
  deployment?: string;
}
const random = () => randomBytes(32).toString('base64url');
const again = () => new Error('Reconnect this account in Connections.');
export function clientFor(s: WorkService, env: Record<string, unknown>, native: boolean): WorkClient | undefined {
  const group = s.id === 'gemini-oauth' ? 'GEMINI' : s.id === 'azure-openai' ? 'AZURE_OPENAI'
    : s.brand === 'Google' ? 'GOOGLE' : 'MICROSOFT';
  const prefix = (native ? 'CASCADE_' : '') + 'CONNECT_' + group + '_';
  const get = (suffix: string) => {
    const raw = env[prefix + suffix];
    return typeof raw === 'string' ? raw.trim() || undefined : undefined;
  };
  const id = get('CLIENT_ID');
  const secret = native && s.brand === 'Microsoft' ? undefined : get('CLIENT_SECRET');
  if (!id || (!native && !secret)) return;
  const client: WorkClient = { id, secret };
  if (s.brand === 'Microsoft') {
    const tenant = get('TENANT') ?? 'common';
    if (!/^(?:[a-z0-9-]+\.)*[a-z0-9-]+$/i.test(tenant)) return;
    client.tenant = tenant;
  }
  if (s.id === 'google-drive') {
    client.pickerKey = get('PICKER_KEY');
    client.project = get('PROJECT_NUMBER');
    if (!client.pickerKey || !client.project || !/^\d+$/.test(client.project)) return;
  }
  if (s.id === 'gemini-oauth') {
    client.project = get('PROJECT_ID');
    if (!client.project || !/^[a-z0-9-]+$/i.test(client.project)) return;
  }
  if (s.id === 'azure-openai') {
    client.resource = get('RESOURCE');
    client.deployment = get('DEPLOYMENT');
    if (!client.resource || !/^[a-z0-9][a-z0-9-]{0,62}$/i.test(client.resource)
      || !client.deployment || !/^[a-z0-9][a-z0-9_.-]{0,127}$/i.test(client.deployment)) return;
  }
  return client;
}
function endpoints(s: WorkService, c: WorkClient) {
  if (s.brand === 'Google') return {
    authorize: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token',
  };
  if (!c.tenant || !/^(?:[a-z0-9-]+\.)*[a-z0-9-]+$/i.test(c.tenant)) throw again();
  const base = 'https://login.microsoftonline.com/' + c.tenant + '/oauth2/v2.0/';
  return { authorize: base + 'authorize', token: base + 'token' };
}

export function beginWork(s: WorkService, c: WorkClient, redirect: string) {
  const state = random(), verifier = random();
  const params = new URLSearchParams({
    client_id: c.id, redirect_uri: redirect, response_type: 'code', state,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
    scope: s.scope + (s.brand === 'Microsoft' && s.kind !== 'model' ? ' offline_access' : ''),
    prompt: s.brand === 'Google' ? 'consent select_account' : 'select_account',
  });
  if (s.brand === 'Google' && s.kind !== 'model') params.set('access_type', 'offline');
  return { service: s, client: c, verifier, redirect, state, until: Date.now() + 600_000,
    url: endpoints(s, c).authorize + '?' + params.toString(), used: false };
}

async function exchange(s: WorkService, c: WorkClient, fields: Record<string, string>, ask: typeof fetch, old?: WorkGrant): Promise<WorkGrant> {
  const result = await ask(endpoints(s, c).token, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20_000),
    body: new URLSearchParams({ client_id: c.id, ...(c.secret ? { client_secret: c.secret } : {}), ...fields }),
  });
  if (!result.ok) throw again();
  const data = await result.json() as Record<string, unknown>;
  const access = data['access_token'], refresh = data['refresh_token'], ttl = Number(data['expires_in']);
  if (typeof access !== 'string' || !access || !Number.isFinite(ttl) || ttl <= 0 || ttl > 31_536_000
    || (data['token_type'] && String(data['token_type']).toLowerCase() !== 'bearer')) throw again();
  if (typeof data['scope'] === 'string' && s.id !== 'azure-openai') {
    const granted = data['scope'].split(/\s+/);
    if (!granted.includes(s.scope) && !(s.brand === 'Microsoft' && granted.includes(s.scope.slice(s.scope.lastIndexOf('/') + 1)))) {
      throw new Error('The requested permission was declined.');
    }
  }
  return { id: old?.id ?? randomUUID(), service: s.id, clientId: c.id, tenant: c.tenant, access,
    refresh: typeof refresh === 'string' && refresh ? refresh : old?.refresh, expires: Date.now() + ttl * 1000,
    file: old?.file, project: c.project, resource: c.resource, deployment: c.deployment };
}

export async function finishWork(flow: ReturnType<typeof beginWork>, code: string, state: string, ask: typeof fetch = proxyFetch) {
  if (!code || state !== flow.state || flow.used || Date.now() >= flow.until) throw again();
  flow.used = true;
  return exchange(flow.service, flow.client, { grant_type: 'authorization_code', redirect_uri: flow.redirect,
    code, code_verifier: flow.verifier }, ask);
}

export async function renewWork(g: WorkGrant, c: WorkClient | undefined, ask: typeof fetch = proxyFetch) {
  const s = workService(g.service);
  if (!s || !c || c.id !== g.clientId || c.tenant !== g.tenant || c.project !== g.project
    || c.resource !== g.resource || c.deployment !== g.deployment) throw again();
  if (g.expires > Date.now() + 60_000) return g;
  if (!g.refresh) throw again();
  return exchange(s, c, { grant_type: 'refresh_token', refresh_token: g.refresh }, ask, g);
}
