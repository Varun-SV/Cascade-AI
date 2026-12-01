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
import { chromiumProxyConfig, relaySocketOptions, connectViaProxy, getProxySettings, normalizeProxySettings, proxyFetch, resolveProxy, setProxySettings, upstreamProxyFor } from './proxy.js';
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

describe('the egress proxy decides the user\'s proxy on the name and port the browser asked for', () => {
  it('honours a hostname exclusion and a port-qualified one, and still dials the checked address', async () => {
    // A user proxy nobody listens on: a connection attempted through it fails.
    setProxySettings({ url: 'http://127.0.0.1:9', noProxy: 'internal.example.invalid, odd.example.invalid:8443' });
    const dialled: string[] = [];
    const egress = await startEgressProxy({
      consent: { origins: new Set(), privateOrigins: new Set() } as never,
      network: {
        resolve: async () => ['93.184.216.34'],
        dial: async (address, port, host) => { dialled.push(`${host}->${address}:${port}`); return new PassThrough() as unknown as net.Socket; },
      },
      upstream: upstreamProxyFor,
    });
    open.push(egress);
    egress.open();
    const connect = (target: string): Promise<string> => new Promise((resolve) => {
      const s = net.connect(egress.port, '127.0.0.1', () => s.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`));
      let buf = '';
      s.on('data', (d) => { buf += d.toString(); if (buf.includes('\r\n\r\n')) { s.destroy(); resolve(buf); } });
      s.on('close', () => resolve(buf));
      s.on('error', () => resolve(buf));
    });
    expect(await connect('internal.example.invalid:443')).toContain('200');
    expect(await connect('odd.example.invalid:8443')).toContain('200');
    expect(dialled).toEqual(['internal.example.invalid->93.184.216.34:443', 'odd.example.invalid->93.184.216.34:8443']);
    // Another port of the same name, and an unlisted name, are sent through the user's proxy (which is down here).
    expect(await connect('odd.example.invalid:443')).not.toContain('200');
    expect(await connect('other.example.invalid:443')).not.toContain('200');
    expect(dialled).toHaveLength(2);
  });
});

describe('a proxy password is kept exactly as entered', () => {
  it('does not trim the Basic auth, the stored setting or a settings round trip', () => {
    const basic = (u: string, p: string) => `Basic ${Buffer.from(`${u}:${p}`).toString('base64')}`;
    expect(resolveProxy('https://x.example/', {}, { url: 'http://p:1', username: 'ann', password: ' pw ' })?.authorization).toBe(basic('ann', ' pw '));
    setProxySettings({ url: 'http://p:1', username: ' ann ', password: ' pw ' });
    expect(getProxySettings()).toEqual({ url: 'http://p:1', username: 'ann', password: ' pw ' });
    expect(normalizeProxySettings({ url: 'http://p:1', username: 'ann', password: ' pw ' }).password).toBe(' pw ');
    // Spaces alone are still a password; an empty string is none.
    expect(normalizeProxySettings({ url: 'http://p:1', password: '   ' }).password).toBe('   ');
    expect(normalizeProxySettings({ url: 'http://p:1', password: '' }).password).toBeUndefined();
  });
});

describe('connectViaProxy keeps the first tunnelled bytes', () => {
  it('delivers bytes that arrive in the same chunk as the CONNECT reply', async () => {
    const conns = new Set<net.Socket>();
    const server = net.createServer((s) => {
      conns.add(s);
      s.once('data', () => s.write('HTTP/1.1 200 OK\r\n\r\nHELLO'));
      s.on('error', () => {});
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    open.push({ close: () => new Promise<void>((r) => { for (const c of conns) c.destroy(); server.close(() => r()); }) });
    const tunnel = await connectViaProxy({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, source: 'setting' }, '1.2.3.4', 80);
    // Attached AFTER the await, as a consumer does.
    const got = await new Promise<string>((resolve) => {
      let buf = '';
      tunnel.on('data', (d) => { buf += d.toString(); if (buf.length >= 5) resolve(buf); });
      tunnel.resume();
    });
    expect(got).toBe('HELLO');
    tunnel.destroy();
  });
});

describe('the relay sockets to a Cascade server go through the proxy', () => {
  it('a ws connection tunnels through a CONNECT proxy, and loopback and no-proxy hosts go direct', async () => {
    const { WebSocketServer, WebSocket } = await import('ws');
    const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await new Promise<void>((r) => wss.on('listening', () => r()));
    wss.on('connection', (s) => s.send('welcome'));
    const wssPort = (wss.address() as AddressInfo).port;
    open.push({ close: () => new Promise<void>((r) => { for (const c of wss.clients) c.terminate(); wss.close(() => r()); }) });

    const seen: string[] = [];
    const proxy = http.createServer();
    proxy.on('connect', (req, socket) => {
      seen.push(`CONNECT ${req.url}`);
      const up = net.connect(wssPort, '127.0.0.1', () => { socket.write('HTTP/1.1 200 OK\r\n\r\n'); up.pipe(socket); socket.pipe(up); });
      up.on('error', () => socket.destroy());
      socket.on('error', () => up.destroy());
    });
    await new Promise<void>((r) => proxy.listen(0, '127.0.0.1', r));
    open.push({ close: () => new Promise<void>((r) => { proxy.closeAllConnections(); proxy.close(() => r()); }) });
    setProxySettings({ url: `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`, noProxy: 'direct.example.invalid' });

    const hello = (url: string): Promise<string> => new Promise((resolve, reject) => {
      const ws = new WebSocket(url, relaySocketOptions(url));
      ws.on('message', (m) => { resolve(m.toString()); ws.close(); });
      ws.on('error', reject);
    });
    expect(await hello('ws://relay.example.invalid/control')).toBe('welcome');
    expect(seen).toEqual(['CONNECT relay.example.invalid:80']);
    // Loopback is never proxied.
    expect(await hello(`ws://127.0.0.1:${wssPort}/x`)).toBe('welcome');
    expect(seen).toHaveLength(1);
    expect(relaySocketOptions('ws://direct.example.invalid/x').agent).toBeUndefined();
  });

  it('both relay clients build their sockets with it', async () => {
    const { readFileSync } = await import('node:fs');
    const read = (f: string) => readFileSync(new URL(f, import.meta.url), 'utf-8');
    // The workspace device (Node only) uses it directly.
    const ws = read('../workspace/device.ts');
    expect(ws).toContain('new WebSocket(opts.controlUrl, relaySocketOptions(opts.controlUrl))');
    expect(ws).toContain('new WebSocket(opts.runUrl, relaySocketOptions(opts.runUrl))');
    // The browser relay device is also bundled into the extension, so it takes the
    // options from its host and imports nothing Node-only; serve.ts (CLI, desktop)
    // passes this helper.
    const device = read('../browser/relay/device.ts');
    expect(device).not.toMatch(/from '\.\.\/\.\.\/utils\/proxy\.js'/);
    expect(device).toContain('new WebSocket(opts.controlUrl, opts.socketOptions?.(opts.controlUrl) ?? {})');
    expect(device).toContain('new WebSocket(opts.runUrl, opts.socketOptions?.(opts.runUrl) ?? {})');
    expect(read('../browser/relay/serve.ts')).toContain('socketOptions: relaySocketOptions');
  });
});

describe('the egress proxy picks HTTP_PROXY for plain http and HTTPS_PROXY for tunnels', () => {
  it('asks the upstream selector with the destination\'s own scheme', async () => {
    const asked: string[] = [];
    const egress = await startEgressProxy({
      consent: { origins: new Set(), privateOrigins: new Set() } as never,
      network: { resolve: async () => ['93.184.216.34'], dial: async () => new PassThrough() as unknown as net.Socket },
      upstream: (host, port, scheme) => { asked.push(`${scheme}://${host}:${port}`); return undefined; },
    });
    open.push(egress);
    egress.open();
    const send = (raw: string): Promise<void> => new Promise((resolve) => {
      const s = net.connect(egress.port, '127.0.0.1', () => s.write(raw));
      s.on('data', () => { s.destroy(); });
      s.on('close', () => resolve());
      s.on('error', () => resolve());
      setTimeout(() => { s.destroy(); resolve(); }, 300);
    });
    await send('GET http://plain.example.invalid/x HTTP/1.1\r\nHost: plain.example.invalid\r\n\r\n');
    await send('CONNECT tunnel.example.invalid:443 HTTP/1.1\r\nHost: tunnel.example.invalid:443\r\n\r\n');
    expect(asked).toEqual(['http://plain.example.invalid:80', 'https://tunnel.example.invalid:443']);
  });

  it('upstreamProxyFor follows the scheme: different HTTP_PROXY and HTTPS_PROXY are each used', () => {
    process.env['HTTP_PROXY'] = 'http://plain-proxy.corp:3128';
    process.env['HTTPS_PROXY'] = 'http://tls-proxy.corp:3128';
    expect(upstreamProxyFor('a.example.invalid', 80, 'http')?.url).toBe('http://plain-proxy.corp:3128');
    expect(upstreamProxyFor('a.example.invalid', 443, 'https')?.url).toBe('http://tls-proxy.corp:3128');
    expect(upstreamProxyFor('a.example.invalid', 443)?.url).toBe('http://tls-proxy.corp:3128');
  });
});

describe('Chromium rules per scheme from the environment', () => {
  it('uses a different proxy for http and https, each with its own login', () => {
    const c = chromiumProxyConfig({ HTTP_PROXY: 'http://ann:a@plain.corp:3128', HTTPS_PROXY: 'http://bob:b@tls.corp:8080' }, undefined);
    expect(c?.proxyRules).toBe('http=http://plain.corp:3128;https=http://tls.corp:8080');
    expect(c?.logins).toEqual([
      { host: 'plain.corp', port: 3128, username: 'ann', password: 'a' },
      { host: 'tls.corp', port: 8080, username: 'bob', password: 'b' },
    ]);
  });

  it('only HTTPS_PROXY: http stays direct (no http rule), as resolveProxy has it', () => {
    expect(chromiumProxyConfig({ HTTPS_PROXY: 'http://tls.corp:8080' }, undefined)?.proxyRules).toBe('https=http://tls.corp:8080');
    expect(resolveProxy('http://x.example/', { HTTPS_PROXY: 'http://tls.corp:8080' }, undefined)).toBeUndefined();
  });

  it('one proxy for both, or a setting, stays a single rule', () => {
    expect(chromiumProxyConfig({ HTTP_PROXY: 'http://one.corp:1' }, undefined)?.proxyRules).toBe('http://one.corp:1');
    expect(chromiumProxyConfig({ HTTP_PROXY: 'http://env.corp:1', HTTPS_PROXY: 'http://env2.corp:1' }, { url: 'http://set.corp:2' })?.proxyRules).toBe('http://set.corp:2');
  });
});

describe('the CLI run browser goes out through the user\'s proxy', () => {
  it('its egress proxy chains to the proxy setting', async () => {
    // Both from the same module graph: an earlier test resets modules, so the top-level
    // setProxySettings may belong to another copy of proxy.ts than the one the browser reads.
    const { startDedicatedBrowser } = await import('../browser/relay/dedicated-browser.js');
    const proxyModule = await import('./proxy.js');
    open.push({ close: async () => proxyModule.setProxySettings(undefined) });
    // The user's proxy: records the CONNECT it is asked for.
    const seen: string[] = [];
    const upstream = net.createServer((s) => s.once('data', (d) => { seen.push(d.toString().split('\r\n')[0]!); s.end('HTTP/1.1 200 OK\r\n\r\n'); }));
    await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', r));
    open.push({ close: () => new Promise<void>((r) => upstream.close(() => r())) });
    proxyModule.setProxySettings({ url: `http://127.0.0.1:${(upstream.address() as AddressInfo).port}` });
    // The launch seam stands in for Chromium: it sends one tunnel through the egress proxy, then stops.
    const reply = await new Promise<string>((resolve) => {
      startDedicatedBrowser({
        consent: { origins: new Set(), privateOrigins: new Set() } as never,
        chromiumPath: '/nonexistent',
        launch: async (egress) => {
          egress.open();
          const got = await new Promise<string>((done) => {
            const s = net.connect(egress.port, '127.0.0.1', () => s.write('CONNECT 93.184.216.34:443 HTTP/1.1\r\nHost: 93.184.216.34:443\r\n\r\n'));
            let buf = '';
            s.on('data', (d) => { buf += d.toString(); if (buf.includes('\r\n\r\n')) { s.destroy(); done(buf); } });
            s.on('close', () => done(buf));
            s.on('error', () => done(buf));
          });
          resolve(got);
          throw new Error('stop here');
        },
      }).catch(() => {});
    });
    expect(reply).toContain('200');
    expect(seen).toEqual(['CONNECT 93.184.216.34:443 HTTP/1.1']);
  });
});

describe('/settings proxyUser and proxyPassword with a login inside the address', () => {
  it('clearing a field clears it, instead of the address\'s login coming back', async () => {
    const { SETTINGS } = await import('../cli/settings/spec.js');
    const item = (id: string) => SETTINGS.find((s) => s.id === id)!;
    const c = { proxy: { url: 'http://ann:pw@proxy.corp:3128' } } as never as Parameters<NonNullable<ReturnType<typeof item>['set']>>[0];
    item('proxyPassword').set!(c, '');
    expect(c.proxy).toEqual({ url: 'http://proxy.corp:3128', username: 'ann' });
    expect(item('proxyPassword').get!(c)).toBeUndefined();
    item('proxyUser').set!(c, '');
    expect(c.proxy).toEqual({ url: 'http://proxy.corp:3128' });
    // Setting one keeps the other, and the address stays bare.
    const d = { proxy: { url: 'http://ann:pw@proxy.corp:3128' } } as never as typeof c;
    item('proxyUser').set!(d, 'bob');
    expect(d.proxy).toEqual({ url: 'http://proxy.corp:3128', username: 'bob', password: 'pw' });
    item('proxyPassword').set!(d, ' new ');
    expect(d.proxy?.password).toBe(' new ');
  });
});
