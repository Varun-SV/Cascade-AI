// ─────────────────────────────────────────────
//  Cascade AI — proxy support
// ─────────────────────────────────────────────
//
//  What is pinned: the setting beats the environment and an empty setting
//  falls back to it; NO_PROXY and loopback bypass; and, against a real local
//  CONNECT proxy, that safeFetch, the OpenAI client, the Node-http path and
//  plain fetch really go through it, that the SSRF refusal still holds with a
//  proxy, and that the desktop's egress proxy chains through it.
//
//  Target hosts are `*.invalid` names the proxy maps onto a local backend, so
//  nothing leaves the machine and "went through the proxy" is observable.

import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import dns from 'node:dns/promises';
import http from 'node:http';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import {
  applyProxyConfig, connectViaProxy, installProxyDispatcher, matchesNoProxy, normalizeProxySettings,
  proxyFetch, proxyHttpAgentFor, redactProxyUrl, proxyEnvironment, resolveProxy, setProxySettings, upstreamProxyFor,
} from './proxy.js';
import { nodeHttpFetch } from './net.js';
import { SsrfBlockedError, safeFetch } from '../tools/utils/safe-fetch.js';
import { startEgressProxy } from '../browser/relay/egress-proxy.js';
import { OpenAIProvider } from '../providers/openai.js';
import { MODELS } from '../constants.js';

// ── The decision ──

describe('resolveProxy', () => {
  it('uses the setting, and the setting overrides the environment', () => {
    const env = { HTTPS_PROXY: 'http://env-proxy:3128' };
    expect(resolveProxy('https://api.openai.com/v1', env, { url: 'http://setting-proxy:8080' })?.url).toBe('http://setting-proxy:8080');
    expect(resolveProxy('https://api.openai.com/v1', env, { url: 'http://setting-proxy:8080' })?.source).toBe('setting');
  });

  it('falls back to the standard environment variables when the setting is empty', () => {
    expect(resolveProxy('https://x.example/', { HTTPS_PROXY: 'http://a:1' }, undefined)?.url).toBe('http://a:1');
    expect(resolveProxy('https://x.example/', { https_proxy: 'http://b:2' }, { url: '  ' })?.url).toBe('http://b:2');
    expect(resolveProxy('http://x.example/', { HTTP_PROXY: 'http://c:3' }, undefined)?.url).toBe('http://c:3');
    // https falls back to the http variable, as undici's EnvHttpProxyAgent does; http never uses HTTPS_PROXY.
    expect(resolveProxy('https://x.example/', { HTTP_PROXY: 'http://c:3' }, undefined)?.url).toBe('http://c:3');
    expect(resolveProxy('http://x.example/', { HTTPS_PROXY: 'http://a:1' }, undefined)).toBeUndefined();
    expect(resolveProxy('https://x.example/', {}, undefined)).toBeUndefined();
    expect(resolveProxy('https://x.example/', { HTTPS_PROXY: 'http://a:1' }, undefined)?.source).toBe('env');
  });

  it('reads a bare host:port as http', () => {
    expect(resolveProxy('https://x.example/', {}, { url: 'proxy.corp:3128' })?.url).toBe('http://proxy.corp:3128');
  });

  it('ignores a proxy address it cannot use', () => {
    expect(resolveProxy('https://x.example/', {}, { url: 'socks5://p:1080' })).toBeUndefined();
    expect(resolveProxy('https://x.example/', { HTTPS_PROXY: 'not a url ::' }, undefined)).toBeUndefined();
  });

  it('takes credentials from the fields, or from the address, fields first', () => {
    const basic = (u: string, p: string) => `Basic ${Buffer.from(`${u}:${p}`).toString('base64')}`;
    expect(resolveProxy('https://x.example/', {}, { url: 'http://p:1', username: 'ann', password: 's3' })?.authorization).toBe(basic('ann', 's3'));
    expect(resolveProxy('https://x.example/', { HTTPS_PROXY: 'http://bob:p%40ss@p:1' }, undefined)?.authorization).toBe(basic('bob', 'p@ss'));
    expect(resolveProxy('https://x.example/', {}, { url: 'http://bob:old@p:1', username: 'ann', password: 'new' })?.authorization).toBe(basic('ann', 'new'));
    // The address handed to a client never carries them.
    expect(resolveProxy('https://x.example/', {}, { url: 'http://bob:old@p:1' })?.url).toBe('http://p:1');
  });

  it('never proxies loopback, so Ollama and LM Studio keep working', () => {
    const config = { url: 'http://p:1' };
    for (const target of [
      'http://localhost:11434/api/tags', 'http://127.0.0.1:1234/v1/models', 'http://[::1]:8080/',
      'http://127.8.8.8/', 'http://ollama.localhost/', 'http://[::ffff:127.0.0.1]:80/',
    ]) {
      expect(resolveProxy(target, { HTTPS_PROXY: 'http://e:1' }, config), target).toBeUndefined();
    }
    expect(resolveProxy('http://192.168.1.20:1234/v1', {}, config)?.url).toBe('http://p:1');
  });

  it('honours the setting\'s no-proxy list, and NO_PROXY for an environment proxy', () => {
    const config = { url: 'http://p:1', noProxy: 'internal.corp, 10.0.0.0/8' };
    expect(resolveProxy('https://llm.internal.corp/v1', {}, config)).toBeUndefined();
    expect(resolveProxy('https://10.4.5.6/v1', {}, config)).toBeUndefined();
    expect(resolveProxy('https://api.openai.com/v1', {}, config)).toBeDefined();
    // With a setting, NO_PROXY from the environment is not mixed in.
    expect(resolveProxy('https://api.openai.com/v1', { NO_PROXY: 'api.openai.com' }, config)).toBeDefined();
    // Environment proxy: NO_PROXY applies, either case, and the setting's list adds to it.
    expect(resolveProxy('https://api.openai.com/v1', { HTTPS_PROXY: 'http://e:1', NO_PROXY: 'openai.com' }, undefined)).toBeUndefined();
    expect(resolveProxy('https://api.openai.com/v1', { HTTPS_PROXY: 'http://e:1', no_proxy: 'openai.com' }, undefined)).toBeUndefined();
    expect(resolveProxy('https://a.corp/', { HTTPS_PROXY: 'http://e:1' }, { noProxy: 'a.corp' })).toBeUndefined();
    expect(resolveProxy('https://b.corp/', { HTTPS_PROXY: 'http://e:1' }, { noProxy: 'a.corp' })?.url).toBe('http://e:1');
  });

  it('ignores schemes that are not http(s)/ws(s) and malformed targets', () => {
    expect(resolveProxy('ftp://x.example/', {}, { url: 'http://p:1' })).toBeUndefined();
    expect(resolveProxy('not a url', {}, { url: 'http://p:1' })).toBeUndefined();
    expect(resolveProxy('wss://x.example/', {}, { url: 'http://p:1' })?.url).toBe('http://p:1');
  });
});

describe('proxyEnvironment', () => {
  it('says to a program what Cascade itself would do', () => {
    expect(proxyEnvironment({}, undefined)).toEqual({});
    expect(proxyEnvironment({ NO_PROXY: 'x' }, { noProxy: 'y' })).toEqual({});
    expect(proxyEnvironment({ http_proxy: 'p:1', NO_PROXY: 'a.b, localhost' }, { noProxy: '*.c' })).toEqual({ HTTPS_PROXY: 'http://p:1', HTTP_PROXY: 'http://p:1', NO_PROXY: 'localhost,127.0.0.1,::1,a.b,.c' });
    expect(proxyEnvironment({ https_proxy: 'http://u:a%40b@p:1/' }, undefined)).toEqual({ HTTPS_PROXY: 'http://u:a%40b@p:1', NO_PROXY: 'localhost,127.0.0.1,::1' });
    // A proxy that is set in Cascade replaces the environment's, its exceptions included.
    expect(proxyEnvironment({ HTTPS_PROXY: 'http://other:1', NO_PROXY: 'a.b' }, { url: 'https://old:x@p:2', username: 'u', password: 'ü@' })).toEqual({ HTTPS_PROXY: 'https://u:%C3%BC%40@p:2', HTTP_PROXY: 'https://u:%C3%BC%40@p:2', NO_PROXY: 'localhost,127.0.0.1,::1' });
  });
});

describe('matchesNoProxy', () => {
  it('reads each entry form', () => {
    expect(matchesNoProxy('*', 'anything.example')).toBe(true);
    expect(matchesNoProxy('example.com', 'example.com')).toBe(true);
    expect(matchesNoProxy('example.com', 'api.example.com')).toBe(true);
    expect(matchesNoProxy('example.com', 'notexample.com')).toBe(false);
    expect(matchesNoProxy('.example.com', 'api.example.com')).toBe(true);
    expect(matchesNoProxy('*.example.com', 'api.example.com')).toBe(true);
    expect(matchesNoProxy('*.example.com', 'other.org')).toBe(false);
    expect(matchesNoProxy('10.0.0.0/8', '10.200.1.1')).toBe(true);
    expect(matchesNoProxy('10.0.0.0/8', '11.0.0.1')).toBe(false);
    expect(matchesNoProxy('192.168.1.0/24', '192.168.2.1')).toBe(false);
    expect(matchesNoProxy('10.1.2.3', '10.1.2.3')).toBe(true);
    expect(matchesNoProxy('::1', '::1')).toBe(true);
    expect(matchesNoProxy('example.com:8443', 'example.com', 8443)).toBe(true);
    expect(matchesNoProxy('example.com:8443', 'example.com', 443)).toBe(false);
    expect(matchesNoProxy('A.com  b.com', 'B.COM')).toBe(true);
    expect(matchesNoProxy('', 'x.com')).toBe(false);
    expect(matchesNoProxy(undefined, 'x.com')).toBe(false);
  });
});

describe('settings handling', () => {
  it('moves credentials out of the address and hides them', () => {
    expect(normalizeProxySettings({ url: 'http://ann:pw@p:1', noProxy: ' a.com ' }))
      .toEqual({ url: 'http://p:1', username: 'ann', password: 'pw', noProxy: 'a.com' });
    expect(normalizeProxySettings({ url: 'http://p:1', username: 'x', password: 'y' })).toEqual({ url: 'http://p:1', username: 'x', password: 'y' });
    expect(redactProxyUrl('http://ann:pw@p:1')).not.toContain('pw');
    expect(redactProxyUrl('http://p:1')).toBe('http://p:1');
    expect(redactProxyUrl(undefined)).toBe('');
  });

  it('applyProxyConfig installs the config the next request sees, and clears it', () => {
    applyProxyConfig({ proxy: { url: 'http://p:9' } });
    expect(resolveProxy('https://x.example/')?.url).toBe('http://p:9');
    applyProxyConfig({});
    expect(resolveProxy('https://x.example/')).toBeUndefined();
  });
});

// ── Against a real proxy ──

interface TestProxy { port: number; seen: string[]; auth: (string | undefined)[]; close(): Promise<void> }
interface Backend { port: number; hits: string[]; close(): Promise<void> }

const open: Array<{ close(): Promise<void> }> = [];
afterEach(async () => {
  setProxySettings(undefined);
  vi.restoreAllMocks();
  while (open.length) await open.pop()!.close();
});

async function startBackend(): Promise<Backend> {
  const hits: string[] = [];
  const server = http.createServer((req, res) => {
    hits.push(`${req.headers.host}${req.url}`);
    if (req.url?.startsWith('/v1/models')) {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'gpt-test', object: 'model', created: 0, owned_by: 'x' }] }));
      return;
    }
    res.end('hello from the backend');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const b = { port: (server.address() as AddressInfo).port, hits, close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }) };
  open.push(b);
  return b;
}

/**
 * A proxy that answers CONNECT and absolute-URI requests, and maps EVERY target onto
 * the backend, recording what it was asked for. It has no DNS and dials nothing else.
 */
async function startProxy(backendPort: number): Promise<TestProxy> {
  const seen: string[] = [];
  const auth: (string | undefined)[] = [];
  const server = http.createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    auth.push(req.headers['proxy-authorization']);
    const u = new URL(req.url ?? '');
    const out = http.request({ host: '127.0.0.1', port: backendPort, path: u.pathname + u.search, method: req.method, headers: { host: u.host } }, (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers);
      r.pipe(res);
    });
    req.pipe(out);
  });
  const sockets = new Set<net.Socket>();
  server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
  server.on('connect', (req, socket, head) => {
    seen.push(`CONNECT ${req.url}`);
    auth.push(req.headers['proxy-authorization']);
    const up = net.connect(backendPort, '127.0.0.1', () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) up.write(head);
      up.pipe(socket);
      socket.pipe(up);
    });
    up.on('error', () => socket.destroy());
    socket.on('error', () => up.destroy());
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const p: TestProxy = {
    port: (server.address() as AddressInfo).port, seen, auth,
    close: () => new Promise<void>((r) => { for (const s of sockets) s.destroy(); server.close(() => r()); }),
  };
  open.push(p);
  return p;
}

async function rig(): Promise<{ proxy: TestProxy; backend: Backend }> {
  const backend = await startBackend();
  const proxy = await startProxy(backend.port);
  return { proxy, backend };
}

beforeAll(() => { installProxyDispatcher(); });

describe('safeFetch through a proxy', () => {
  it('sends the request through the proxy, with credentials', async () => {
    const { proxy, backend } = await rig();
    setProxySettings({ url: `http://127.0.0.1:${proxy.port}`, username: 'ann', password: 'pw' });
    const res = await safeFetch('http://docs.example.invalid/page?q=1');
    expect(await res.text()).toBe('hello from the backend');
    expect(proxy.seen.join('\n')).toContain('docs.example.invalid');
    expect(backend.hits).toEqual(['docs.example.invalid/page?q=1']);
    expect(proxy.auth[0]).toBe(`Basic ${Buffer.from('ann:pw').toString('base64')}`);
  });

  it('uses the environment proxy when the setting is empty', async () => {
    const { proxy } = await rig();
    process.env['HTTP_PROXY'] = `http://127.0.0.1:${proxy.port}`;
    const res = await safeFetch('http://env.example.invalid/');
    expect(res.status).toBe(200);
    expect(proxy.seen.join('\n')).toContain('env.example.invalid');
  });

  it('skips the proxy for a no-proxy host and for loopback', async () => {
    const { proxy, backend } = await rig();
    setProxySettings({ url: `http://127.0.0.1:${proxy.port}`, noProxy: 'direct.example.invalid' });
    process.env['CASCADE_ALLOW_LOCAL_FETCH'] = '1';
    try {
      const res = await safeFetch(`http://127.0.0.1:${backend.port}/loop`);
      expect(await res.text()).toBe('hello from the backend');
    } finally { delete process.env['CASCADE_ALLOW_LOCAL_FETCH']; }
    expect(proxy.seen).toEqual([]);
  });

  it('still refuses private, loopback and link-local destinations, and the proxy never hears of them', async () => {
    const { proxy } = await rig();
    setProxySettings({ url: `http://127.0.0.1:${proxy.port}` });
    await expect(safeFetch('http://169.254.169.254/latest/meta-data/')).rejects.toBeInstanceOf(SsrfBlockedError);
    await expect(safeFetch('http://10.0.0.5/')).rejects.toBeInstanceOf(SsrfBlockedError);
    await expect(safeFetch('http://localhost:8080/')).rejects.toBeInstanceOf(SsrfBlockedError);
    await expect(safeFetch('http://[::1]/')).rejects.toBeInstanceOf(SsrfBlockedError);
    expect(proxy.seen).toEqual([]);
  });

  it('refuses a name that resolves to a private address, before the proxy', async () => {
    const { proxy } = await rig();
    setProxySettings({ url: `http://127.0.0.1:${proxy.port}` });
    vi.spyOn(dns, 'lookup').mockResolvedValue([{ address: '10.1.2.3', family: 4 }] as never);
    await expect(safeFetch('http://sneaky.example.invalid/')).rejects.toThrow(/non-public address/);
    vi.spyOn(dns, 'lookup').mockResolvedValue([{ address: '93.184.216.34', family: 4 }, { address: '169.254.169.254', family: 4 }] as never);
    await expect(safeFetch('http://sneaky2.example.invalid/')).rejects.toBeInstanceOf(SsrfBlockedError);
    expect(proxy.seen).toEqual([]);
  });

  it('refuses a redirect hop to a private address, still behind the proxy', async () => {
    const backend = await startBackend();
    const redirecting = http.createServer((_req, res) => { res.statusCode = 302; res.setHeader('location', 'http://169.254.169.254/x'); res.end(); });
    await new Promise<void>((r) => redirecting.listen(0, '127.0.0.1', r));
    open.push({ close: () => new Promise<void>((r) => { redirecting.closeAllConnections(); redirecting.close(() => r()); }) });
    const proxy = await startProxy((redirecting.address() as AddressInfo).port);
    void backend;
    setProxySettings({ url: `http://127.0.0.1:${proxy.port}` });
    await expect(safeFetch('http://hop.example.invalid/')).rejects.toBeInstanceOf(SsrfBlockedError);
    expect(proxy.seen.length).toBe(1);
  });

  it('a name this machine cannot resolve goes to the proxy; without one it is refused', async () => {
    const { proxy } = await rig();
    vi.spyOn(dns, 'lookup').mockRejectedValue(Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' }));
    await expect(safeFetch('http://nodns.example.invalid/')).rejects.toThrow(/Could not resolve/);
    setProxySettings({ url: `http://127.0.0.1:${proxy.port}` });
    const res = await safeFetch('http://nodns.example.invalid/');
    expect(res.status).toBe(200);
    expect(proxy.seen.join('\n')).toContain('nodns.example.invalid');
  });
});

describe('the clients', () => {
  it('the OpenAI client sends through the proxy (the v4 SDK ignores HTTPS_PROXY on its own)', async () => {
    const { proxy, backend } = await rig();
    process.env['HTTP_PROXY'] = `http://127.0.0.1:${proxy.port}`;
    const model = Object.values(MODELS).find((m) => m.provider === 'openai')!;
    const provider = new OpenAIProvider({ type: 'openai', apiKey: 'sk-test', baseUrl: 'http://openai-gw.example.invalid/v1' }, model);
    const list = await (provider as unknown as { client: { models: { list(): Promise<{ data: Array<{ id: string }> }> } } }).client.models.list();
    expect(list.data.map((m) => m.id)).toContain('gpt-test');
    expect(proxy.seen.join('\n')).toContain('openai-gw.example.invalid');
    expect(backend.hits[0]).toBe('openai-gw.example.invalid/v1/models');
  });

  it('proxyFetch and the process-wide fetch both honour the setting', async () => {
    const { proxy } = await rig();
    setProxySettings({ url: `http://127.0.0.1:${proxy.port}` });
    expect(await (await proxyFetch('http://explicit.example.invalid/')).text()).toBe('hello from the backend');
    expect(await (await fetch('http://plain.example.invalid/')).text()).toBe('hello from the backend');
    const text = proxy.seen.join('\n');
    expect(text).toContain('explicit.example.invalid');
    expect(text).toContain('plain.example.invalid');
  });

  it('plain fetch to loopback is left alone', async () => {
    const { proxy, backend } = await rig();
    setProxySettings({ url: `http://127.0.0.1:${proxy.port}` });
    const res = await fetch(`http://127.0.0.1:${backend.port}/models`);
    expect(res.status).toBe(200);
    expect(proxy.seen).toEqual([]);
  });

  it('the Node-http path (OpenAI-compatible endpoints) tunnels through it, and not for loopback', async () => {
    const { proxy, backend } = await rig();
    setProxySettings({ url: `http://127.0.0.1:${proxy.port}` });
    const res = await nodeHttpFetch('http://gateway.example.invalid/v1/chat');
    expect(await res.text()).toBe('hello from the backend');
    expect(proxy.seen.join('\n')).toContain('gateway.example.invalid');
    const before = proxy.seen.length;
    await nodeHttpFetch(`http://127.0.0.1:${backend.port}/local`);
    expect(proxy.seen.length).toBe(before);
    expect(proxyHttpAgentFor('http://127.0.0.1:11434/')).toBeUndefined();
    expect(proxyHttpAgentFor('https://api.example.com/')).toBeDefined();
  });
});

describe('the desktop egress proxy chains through the user\'s proxy', () => {
  it('dials the CHECKED address through it, and refuses a private one before it', async () => {
    const { proxy } = await rig();
    setProxySettings({ url: `http://127.0.0.1:${proxy.port}` });
    const egress = await startEgressProxy({
      consent: { origins: new Set(), privateOrigins: new Set() } as never,
      network: {
        resolve: async (name) => (name === 'private.example.invalid' ? ['10.9.9.9'] : ['93.184.216.34']),
        // A direct dial would be a bug here: it must not be reached.
        dial: () => { throw new Error('dialled directly'); },
      },
      upstream: upstreamProxyFor,
    });
    open.push(egress);
    egress.open();

    const tunnel = (host: string): Promise<string> => new Promise((resolve, reject) => {
      const s = net.connect(egress.port, '127.0.0.1', () => s.write(`CONNECT ${host}:80 HTTP/1.1\r\nHost: ${host}:80\r\n\r\n`));
      let buf = '';
      let sent = false;
      s.on('data', (d) => {
        buf += d.toString();
        if (!sent && buf.includes('\r\n\r\n') && buf.startsWith('HTTP/1.1 200')) { sent = true; s.write('GET /through HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n'); }
        if (buf.includes('hello from the backend')) { s.destroy(); resolve(buf); }
      });
      s.on('close', () => resolve(buf));
      s.on('error', reject);
    });

    expect(await tunnel('ok.example.invalid')).toContain('hello from the backend');
    // The user's proxy was told the exact address that passed the check, not the name.
    expect(proxy.seen).toEqual(['CONNECT 93.184.216.34:80']);
    expect(await tunnel('private.example.invalid')).toContain('403');
    expect(proxy.seen.length).toBe(1);
  });

  it('connectViaProxy reports a refused tunnel', async () => {
    const server = http.createServer();
    server.on('connect', (_req, socket) => socket.end('HTTP/1.1 403 Forbidden\r\n\r\n'));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    open.push({ close: () => new Promise<void>((r) => server.close(() => r())) });
    await expect(connectViaProxy({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, source: 'setting' }, '1.2.3.4', 80))
      .rejects.toThrow(/refused the tunnel \(403\)/);
  });
});
