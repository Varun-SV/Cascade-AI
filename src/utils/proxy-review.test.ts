// ─────────────────────────────────────────────
//  Cascade AI — proxy: review findings
// ─────────────────────────────────────────────
//
//  Each case fails without its fix: the lease ending during an upstream
//  negotiation, a redirect out of a proxied URL, a proxy set only through the
//  merged config of runCascade, and a wildcard no-proxy on a desktop with an
//  OS proxy.

import { afterEach, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import net from 'node:net';
import { PassThrough } from 'node:stream';
import type { AddressInfo } from 'node:net';
import { chromiumProxyConfig, proxyFetch, resolveProxy, setProxySettings } from './proxy.js';
import { startEgressProxy } from '../browser/relay/egress-proxy.js';

const open: Array<{ close(): Promise<void> }> = [];
afterEach(async () => {
  setProxySettings(undefined);
  while (open.length) await open.pop()!.close();
});

async function listen(handler: http.RequestListener): Promise<{ port: number; hits: string[]; close(): Promise<void> }> {
  const hits: string[] = [];
  const server = http.createServer((req, res) => { hits.push(req.url ?? ''); handler(req, res); });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const s = { port: (server.address() as AddressInfo).port, hits, close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }) };
  open.push(s);
  return s;
}

describe('the egress proxy when the lease ends during an upstream negotiation', () => {
  /**
   * A network whose dial the test releases by hand, after the lease has been shut. What it
   * hands back is an already-connected stand-in (a tunnel through the user's proxy arrives
   * that way), recording whatever is written to it.
   */
  function slowNetwork() {
    let release!: () => void;
    let dialled!: () => void;
    const started = new Promise<void>((r) => { dialled = r; });
    const gate = new Promise<void>((r) => { release = r; });
    const tunnel = new PassThrough();
    const written: string[] = [];
    tunnel.on('data', (d: Buffer) => written.push(d.toString()));
    return {
      started, release, tunnel, written,
      network: {
        resolve: async () => ['93.184.216.34'],
        dial: async () => { dialled(); await gate; return tunnel as unknown as net.Socket; },
      },
    };
  }

  it('CONNECT: nothing is forwarded, and the late tunnel is dropped', async () => {
    const slow = slowNetwork();
    const egress = await startEgressProxy({ consent: { origins: new Set(), privateOrigins: new Set() } as never, network: slow.network });
    open.push(egress);
    egress.open();
    const client = net.connect(egress.port, '127.0.0.1');
    client.on('error', () => {});
    // The request body rides in the same packet as CONNECT, as `head`.
    client.write('CONNECT ok.example.invalid:80 HTTP/1.1\r\nHost: ok.example.invalid:80\r\n\r\nSECRET-AFTER-SHUT');
    await slow.started;
    egress.shut();
    slow.release();
    await new Promise((r) => setTimeout(r, 200));
    expect(slow.written.join('')).toBe('');
    expect(slow.tunnel.destroyed).toBe(true);
  });

  it('plain http: the request is not sent, and the late connection is dropped', async () => {
    const slow = slowNetwork();
    const egress = await startEgressProxy({ consent: { origins: new Set(), privateOrigins: new Set() } as never, network: slow.network });
    open.push(egress);
    egress.open();
    const client = net.connect(egress.port, '127.0.0.1');
    client.on('error', () => {});
    client.write('GET http://ok.example.invalid/x HTTP/1.1\r\nHost: ok.example.invalid\r\n\r\n');
    await slow.started;
    egress.shut();
    slow.release();
    await new Promise((r) => setTimeout(r, 200));
    expect(slow.written.join('')).toBe('');
    expect(slow.tunnel.destroyed).toBe(true);
  });
});

describe('a redirect out of a proxied URL', () => {
  it('is routed afresh: a host the no-proxy list covers, and loopback, go direct', async () => {
    const elsewhere = await listen((_q, res) => res.end('direct answer'));
    const origin = await listen((_q, res) => { res.statusCode = 302; res.setHeader('location', `http://127.0.0.1:${elsewhere.port}/landed`); res.end(); });
    // A proxy mapping every name onto `origin`, and recording what it was asked for.
    const seen: string[] = [];
    const proxy = http.createServer((req, res) => {
      seen.push(`${req.method} ${req.url}`);
      const out = http.request({ host: '127.0.0.1', port: origin.port, path: '/', method: 'GET' }, (r) => { res.writeHead(r.statusCode ?? 502, r.headers); r.pipe(res); });
      out.end();
    });
    proxy.on('connect', (req, socket) => {
      seen.push(`CONNECT ${req.url}`);
      const up = net.connect(origin.port, '127.0.0.1', () => { socket.write('HTTP/1.1 200 OK\r\n\r\n'); up.pipe(socket); socket.pipe(up); });
      up.on('error', () => socket.destroy());
      socket.on('error', () => up.destroy());
    });
    await new Promise<void>((r) => proxy.listen(0, '127.0.0.1', r));
    open.push({ close: () => new Promise<void>((r) => { proxy.closeAllConnections(); proxy.close(() => r()); }) });

    setProxySettings({ url: `http://127.0.0.1:${(proxy.address() as AddressInfo).port}` });
    const res = await proxyFetch('http://first.example.invalid/start');
    expect(await res.text()).toBe('direct answer');
    expect(elsewhere.hits).toEqual(['/landed']);
    // The proxy heard of the first hop only; the loopback hop never went through it.
    expect(seen).toHaveLength(1);
    expect(seen[0]).toContain('first.example.invalid');
  });
});

describe('chromiumProxyConfig with everything excluded', () => {
  it('a lone * in the no-proxy list means direct, not the system proxy', () => {
    expect(chromiumProxyConfig({}, { url: 'http://p.corp:1', noProxy: '*' })).toMatchObject({ direct: true });
    expect(chromiumProxyConfig({ HTTPS_PROXY: 'http://p.corp:1', NO_PROXY: 'a.corp, *' }, undefined)).toMatchObject({ direct: true });
    // Without it, the proxy is still chosen even though one host is excluded.
    expect(chromiumProxyConfig({}, { url: 'http://p.corp:1', noProxy: 'a.corp' })).toMatchObject({ proxyRules: 'http://p.corp:1' });
    expect(resolveProxy('https://x.example/', {}, { url: 'http://p.corp:1', noProxy: '*' })).toBeUndefined();
  });
});

describe('runCascade applies the merged config\'s proxy', () => {
  it('reaches the transports when it comes from options.config', async () => {
    vi.resetModules();
    vi.doMock('../config/index.js', () => ({
      ConfigManager: class { async load() { /* the workspace config has no proxy */ } getConfig() { return { providers: [], models: {}, tools: {} }; } },
    }));
    vi.doMock('../core/cascade.js', () => ({
      Cascade: class { async init() {} async run() { return { output: 'ok' }; } async close() {} },
    }));
    const { runCascade } = await import('../sdk/index.js');
    const proxy = await import('./proxy.js');
    await runCascade('hi', { config: { proxy: { url: 'http://override.corp:3128' } } as never });
    expect(proxy.resolveProxy('https://api.openai.com/')?.url).toBe('http://override.corp:3128');
    vi.doUnmock('../config/index.js');
    vi.doUnmock('../core/cascade.js');
    vi.resetModules();
  });
});
