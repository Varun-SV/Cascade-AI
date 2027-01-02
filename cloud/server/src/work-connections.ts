import express from 'express';
import { randomBytes } from 'node:crypto';
import {
  WORK_SERVICES, WORK_CALLBACK, workApp, workService, clientFor, WorkConsent, workPage,
  type WorkService,
} from '#cascade-ai';
import { type AuthedRequest, parseCookies, sessionMiddleware } from './auth/session.js';
import type { CloudEnv } from './env.js';
import type { CloudStore } from './db.js';
import { encryptAtRest } from './secrets.js';

interface Pending {
  user: string;
  browser: string;
  consent: WorkConsent;
  name: string;
  reconnectId?: string;
  version?: number;
}

const cookie = 'cascade_work_consent';
const field = (value: unknown) => typeof value === 'string' ? value : '';

/** Browser-bound, time-limited OAuth flows. Nothing goes in storage until the last confirmation. */
export function registerWorkConnections(app: express.Express, env: CloudEnv, store: CloudStore) {
  const flows = new Map<string, Pending>();
  const base = new URL(env.OAUTH_REDIRECT_BASE_URL);
  const redirect = new URL(WORK_CALLBACK, base).href;
  const back = new URL('/', env.WEB_ORIGIN).href;
  const options = { httpOnly: true, sameSite: 'lax' as const, path: WORK_CALLBACK, secure: base.protocol === 'https:' };
  const registered = (s: WorkService) => !!clientFor(s, env, false);

  function start(req: AuthedRequest, res: express.Response, service: WorkService, name: string, reconnectId?: string) {
    const user = req.session!.userId;
    if (!req.is('application/json') || (req.headers.origin && req.headers.origin !== new URL(env.WEB_ORIGIN).origin)) {
      res.status(403).json({ error: 'Open Connections on the Cascade website.' }); return;
    }
    const client = clientFor(service, env, false);
    if (!client) { res.status(503).json({ error: 'This pilot needs provider registration on this server.' }); return; }
    const version = reconnectId ? store.workGrantVersion(reconnectId, user, service.id + '-read') : undefined;
    if (reconnectId && version === undefined) { res.status(400).json({ error: 'Connection changed.' }); return; }
    for (const [key, f] of flows) {
      if (Date.now() >= f.consent.flow.until || (f.user === user && f.consent.flow.service.id === service.id)) flows.delete(key);
    }
    if (flows.size >= 1000) { res.status(429).json({ error: 'Try again later.' }); return; }
    const browser = randomBytes(32).toString('base64url');
    const consent = new WorkConsent(service, client, redirect);
    flows.set(consent.flow.state, { consent, user, browser, name, reconnectId, version });
    const state = consent.flow.state;
    setTimeout(() => flows.delete(state), 600_000).unref();
    res.set('Cache-Control', 'no-store');
    res.cookie(cookie, browser, { ...options, maxAge: 600_000 });
    res.json({ oauth: true, authorizeUrl: consent.flow.url });
  }

  app.post('/api/work/models', sessionMiddleware(env.SESSION_SECRET), (req: AuthedRequest, res) => {
    const service = workService(field(req.body?.service));
    if (service?.kind !== 'model') { res.status(400).json({ error: 'Unknown sign-in pilot.' }); return; }
    start(req, res, service, service.name);
  });

  async function finish(req: AuthedRequest, res: express.Response) {
    res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
    const browser = parseCookies(req.headers.cookie)[cookie];
    const user = req.session?.userId;
    const choice = field(req.body?.choice);
    const post = req.method === 'POST';
    const state = post ? [...flows].find(([, f]) => f.user === user && f.browser === browser &&
      f.consent.matches(choice))?.[0] ?? '' : field(req.query.state);
    const f = flows.get(state);
    const fail = () => res.redirect(303, back + '?mcp=error');
    if (!f || !user || f.user !== user || !browser || f.browser !== browser || Date.now() >= f.consent.flow.until ||
      (post ? req.headers.origin !== base.origin : f.consent.flow.used)) { fail(); return; }
    try {
      if (req.query.error) throw new Error('Declined.');
      const result = post ? await f.consent.choose(choice, field(req.body?.other).trim() || field(req.body?.item))
        : await f.consent.callback(field(req.query.code), state);
      if (flows.get(state) !== f || Date.now() >= f.consent.flow.until) { fail(); return; }
      if ('page' in result) { res.set(result.page.headers).send(result.page.body); return; }
      flows.delete(state);
      res.clearCookie(cookie, options);
      if ('check' in result) {
        const page = workPage(f.consent.flow.service.name + ' model catalog accessible',
          '<p>Found ' + result.check.count + ' entries on the first page. No generation or deployment test. ' +
          'No credentials saved.</p><a href="/?connections=open">Return to Connections</a>');
        res.set(page.headers).send(page.body); return;
      }
      const id = result.grant.service + '-read';
      const service = workApp(id);
      if (!service) { fail(); return; }
      const oauthJson = encryptAtRest(JSON.stringify(result.grant), env.SESSION_SECRET, 'cascade-work-v1', JSON.stringify([user, id]));
      if (f.reconnectId) {
        if (store.workGrantVersion(f.reconnectId, user, id) !== f.version ||
          !store.reconnectMcpServer(f.reconnectId, user, id, service.url, oauthJson)) { fail(); return; }
      } else {
        store.addMcpServer({ userId: user, name: f.name, url: service.url, connectorId: id, oauthJson });
      }
      res.redirect(303, back + '?mcp=connected');
    } catch {
      flows.delete(state);
      fail();
    }
  }

  app.get(WORK_CALLBACK, sessionMiddleware(env.SESSION_SECRET, false), finish);
  app.post(WORK_CALLBACK, sessionMiddleware(env.SESSION_SECRET, false),
    express.urlencoded({ extended: false, limit: '4kb' }), finish);

  return {
    start,
    availability(id: string) {
      const service = workApp(id);
      return service ? { requiresRegistration: !registered(service) } : {};
    },
    models: WORK_SERVICES.filter(s => s.kind === 'model').map(s => ({
      id: s.id, name: s.name, description: s.description, enabled: registered(s),
    })),
  };
}
