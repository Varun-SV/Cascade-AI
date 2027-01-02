import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WORK_SERVICES, workService, type WorkService } from './catalog.js';
import { clientFor } from './oauth.js';
import { catalogSummary, WorkConsent, WORK_CALLBACK, workPage, type WorkResult } from './consent.js';

async function body(req: IncomingMessage) {
  if (!req.headers['content-type']?.startsWith('application/x-www-form-urlencoded')) return new URLSearchParams();
  let data = '';
  req.setEncoding('utf8');
  for await (const chunk of req) {
    data += chunk;
    if (data.length > 4096) throw new Error('Form too large.');
  }
  return new URLSearchParams(data);
}

/** Safe to send to renderers. Registration data stays on the host. */
export function unregisteredWork(env: NodeJS.ProcessEnv = process.env): string[] {
  return WORK_SERVICES.filter(s => !clientFor(s, env, true)).map(s => s.kind === 'model' ? s.id : s.id + '-read');
}

type Complete = Exclude<WorkResult, { page: unknown }>;
export async function startWorkHere(
  service: WorkService, open: (url: string) => void | Promise<void>, signal?: AbortSignal,
  env: NodeJS.ProcessEnv = process.env, ask?: typeof fetch,
): Promise<Complete> {
  const client = clientFor(service, env, true);
  if (!client) throw new Error(service.name + ' needs registration on this computer. See docs/work-connections.md.');
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    let flow: WorkConsent, origin: string;
    let done = false;
    const stop = (result?: Complete) => {
      if (done) return;
      done = true;
      signal?.removeEventListener('abort', cancel);
      clearTimeout(timer);
      server.close();
      if (result) resolve(result);
      else reject(new Error('Sign-in cancelled, expired or unavailable. Try again in Connections.'));
    };
    const cancel = () => stop();
    const server = createServer(async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Referrer-Policy', 'no-referrer');
      try {
        const url = new URL(req.url ?? '/', origin);
        if (done || req.headers.host !== url.host || url.origin !== origin || url.pathname !== WORK_CALLBACK) {
          res.writeHead(404).end(); return;
        }
        let result: WorkResult;
        if (req.method === 'GET') {
          const state = url.searchParams.get('state');
          if (!state || state !== flow.flow.state || flow.flow.used) { res.writeHead(400).end(); return; }
          result = await flow.callback(url.searchParams.get('error') ? '' : url.searchParams.get('code') ?? '', state);
        } else if (req.method === 'POST' && req.headers.origin === origin) {
          const form = await body(req);
          const key = form.get('choice') ?? '';
          if (!flow.matches(key)) { res.writeHead(400).end(); return; }
          result = await flow.choose(key, form.get('item') || '');
        } else { res.writeHead(400).end(); return; }
        if (done || Date.now() >= flow.flow.until) throw new Error('Expired.');
        if ('page' in result) { res.writeHead(200, result.page.headers).end(result.page.body); return; }
        const message = 'check' in result
          ? 'Model catalog accessible. Found ' + catalogSummary(result.check)
          : 'Return to Cascade to check the connection.';
        const page = workPage(service.name + ' sign-in complete', '<p>' + message + ' You can close this tab.</p>');
        res.writeHead(200, page.headers).end(page.body);
        stop(result);
      } catch {
        res.writeHead(400).end('Connection failed. Return to Cascade and try again.');
        cancel();
      }
    });
    const timer = setTimeout(cancel, 600_000);
    signal?.addEventListener('abort', cancel, { once: true });
    server.on('error', cancel);
    server.listen(0, '127.0.0.1', () => {
      if (done) { server.close(); return; }
      origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
      flow = new WorkConsent(service, client, origin + WORK_CALLBACK, ask);
      void Promise.resolve().then(() => open(flow.flow.url)).catch(cancel);
    });
  });
}

export async function checkModelHere(id: string, open: (url: string) => void | Promise<void>, signal?: AbortSignal) {
  const service = workService(id);
  if (service?.kind !== 'model') throw new Error('Unknown model sign-in.');
  const result = await startWorkHere(service, open, signal);
  if (!('check' in result)) throw new Error('Model check failed.');
  return service.name + ' · ' + result.check.target + ' · ' + catalogSummary(result.check);
}
