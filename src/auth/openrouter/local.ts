// Sign in with OpenRouter on a computer of one's own: the browser comes back to an address only this
// computer has.

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { proxyFetch } from '../../utils/proxy.js';
import { beginOpenRouterSignIn, openRouterAccount as accountOf, openRouterKeyFor as keyFor, type OpenRouterSignIn } from './flow.js';

// On a computer, unlike in a browser, Cascade itself sees to the proxy it was given.
export const openRouterKeyFor = (code: string, verifier: string, signal?: AbortSignal, ask: typeof fetch = proxyFetch) => keyFor(code, verifier, signal, ask);
export const openRouterAccount = (key: string, ask: typeof fetch = proxyFetch) => accountOf(key, ask);

const WAIT_MS = 10 * 60_000;
const PATH = '/callback';

const page = (title: string): string =>
  `<!doctype html><meta charset="utf-8"><title>${title}</title><body style="font:16px system-ui;margin:15vh auto;max-width:28rem;text-align:center;color:#222"><h2>${title}</h2><p>You can close this tab and return to Cascade.</p></body>`;

export interface LocalSignIn extends Pick<OpenRouterSignIn, 'url'> {
  /** The key, once the person has allowed it. Rejects when they don't, after ten minutes, or when `signal` stops it. */
  key: Promise<string>;
}

/** Waits at `http://localhost:<free port>/callback`, on this computer alone. The caller opens `url`. */
export async function signInToOpenRouterHere(signal?: AbortSignal, ask: typeof fetch = proxyFetch): Promise<LocalSignIn> {
  signal?.throwIfAborted();
  let signIn: OpenRouterSignIn | undefined;
  let settle!: { code: (code: string) => void; fail: (why: Error) => void };
  const code = new Promise<string>((resolve, reject) => { settle = { code: resolve, fail: reject }; });
  let port = 0;

  const answer: http.RequestListener = (req, res) => {
    const url = new URL(req.url ?? '/', `http://localhost:${port}`);
    if (req.method !== 'GET' || url.pathname !== PATH || req.headers.host !== `localhost:${port}`) { res.writeHead(404).end(); return; }
    const say = (title: string): void => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' }).end(page(title)); };
    // OpenRouter sends no state along when somebody says no.
    if (url.searchParams.has('error')) { say('Sign-in was not completed'); settle.fail(new Error('OpenRouter was not allowed to connect.')); return; }
    const got = url.searchParams.get('code');
    // Not from the sign-in that was begun here. Whoever sent it doesn't end the wait for the real one.
    if (!got || url.searchParams.get('state') !== signIn?.state) { res.writeHead(400, { 'content-type': 'text/html; charset=utf-8' }).end(page('This sign-in did not start here')); return; }
    say('OpenRouter is connected');
    settle.code(got);
  };
  const listen = (host: string, at: number): Promise<http.Server> => new Promise((resolve, reject) => {
    const server = http.createServer(answer);
    server.once('error', reject);
    server.listen(at, host, () => resolve(server));
  });
  const servers = [await listen('127.0.0.1', 0)];
  port = (servers[0]!.address() as AddressInfo).port;
  // Some browsers try ::1 for localhost first; where there is no such address, 127.0.0.1 is enough.
  await listen('::1', port).then((server) => servers.push(server), () => undefined);

  const timer = setTimeout(() => settle.fail(new Error('Nobody came back from OpenRouter in ten minutes. Start again.')), WAIT_MS);
  const stop = (): void => settle.fail(new Error('Stopped.'));
  signal?.addEventListener('abort', stop, { once: true });
  const done = (): void => {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
    for (const server of servers) { server.close(); server.closeIdleConnections(); }
  };
  code.catch(() => undefined); // it may fail before anybody waits for it
  try {
    // Somebody may have stopped it while the address was being taken, which no listener was there to hear.
    signal?.throwIfAborted();
    signIn = await beginOpenRouterSignIn(`http://localhost:${port}${PATH}`);
    signal?.throwIfAborted();
  } catch (e) { done(); throw e; }
  const { verifier, url } = signIn;
  const key = code.finally(done).then((got) => openRouterKeyFor(got, verifier, signal, ask));
  key.catch(() => undefined); // told to whoever waits for it
  return { url, key };
}
