// ─────────────────────────────────────────────
//  Cascade AI — outbound proxy support
// ─────────────────────────────────────────────
//
//  One place that answers "does this request go through a proxy, and which?"
//  and hands every client the matching transport:
//
//    - undici `Dispatcher`s, for `fetch` (Gemini, the Anthropic and OpenAI
//      SDKs given a `fetch`, web search, plain fetch calls, safe-fetch);
//    - a Node http `Agent`, for the code that talks through `http.request`
//      (`nodeHttpFetch`, which OpenAI-compatible endpoints use);
//    - a raw CONNECT tunnel, for the desktop's egress proxy, which chains
//      through the user's proxy.
//
//  WHERE THE PROXY COMES FROM, in order:
//    1. Cascade's own Proxy setting (`config.proxy`): CLI /settings, the desktop
//       Settings panel, or the config file.
//    2. The standard environment: HTTPS_PROXY / https_proxy for https targets,
//       HTTP_PROXY / http_proxy for http targets (and as the fallback for https,
//       as undici's EnvHttpProxyAgent does), minus NO_PROXY / no_proxy.
//    A setting that names a proxy REPLACES the environment, NO_PROXY included:
//    the setting's own "no proxy" list is then the list. A setting with only a
//    "no proxy" list adds to the environment's.
//
//  WHAT NEVER GOES THROUGH A PROXY: loopback (localhost, 127.0.0.0/8, ::1).
//  Ollama on localhost:11434 and LM Studio are on this machine; a corporate
//  proxy cannot reach them and would only break them. LAN addresses are NOT
//  bypassed by default (a proxy is sometimes how a private gateway is reached);
//  list them in "no proxy".
//
//  The decision is made per request, not per client, so changing the setting or
//  the environment takes effect on the next request without rebuilding anything.

import http from 'node:http';
import net from 'node:net';
import tls from 'node:tls';
import { Agent, Dispatcher, ProxyAgent, getGlobalDispatcher, setGlobalDispatcher } from 'undici';
import { HttpsProxyAgent } from 'https-proxy-agent';

/** Cascade's Proxy setting (`config.proxy`). Every field optional; empty means unset. */
export interface ProxySettings {
  /** `http://host:port` or `https://host:port`; may carry `user:password@`. */
  url?: string;
  username?: string;
  password?: string;
  /** Comma- or space-separated hosts the proxy is skipped for. See {@link matchesNoProxy}. */
  noProxy?: string;
}

/** A proxy to use for one request. */
export interface ResolvedProxy {
  /** The proxy's address, without credentials. */
  url: string;
  /** `Basic …` header value for Proxy-Authorization, when credentials exist. */
  authorization?: string;
  /** Where it came from. */
  source: 'setting' | 'env';
}

let settings: ProxySettings | undefined;

/** Install (or clear, with undefined) the Proxy setting. Called wherever config loads or changes. */
export function setProxySettings(next: ProxySettings | undefined): void {
  const clean: ProxySettings = {};
  for (const key of ['url', 'username', 'password', 'noProxy'] as const) {
    // A password is kept exactly as entered: leading or trailing spaces can be part of it.
    const v = key === 'password' ? next?.[key] : next?.[key]?.trim();
    if (v) clean[key] = v;
  }
  settings = Object.keys(clean).length ? clean : undefined;
}

export function getProxySettings(): ProxySettings | undefined {
  return settings;
}

/**
 * Apply a config's proxy and make sure plain `fetch` honours it. The one call
 * a config load / save / settings commit needs.
 */
export function applyProxyConfig(config: { proxy?: ProxySettings } | undefined | null): void {
  setProxySettings(config?.proxy);
  installProxyDispatcher();
}

// ── Reading a proxy address ──

/** `host:port` with no scheme is read as http, as curl does. */
function parseProxyUrl(raw: string): URL | null {
  const text = raw.trim();
  if (!text) return null;
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `http://${text}`);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url;
  } catch {
    return null;
  }
}

function toResolved(url: URL, extra: { username?: string; password?: string } | undefined, source: ResolvedProxy['source']): ResolvedProxy {
  // Separate fields win over userinfo in the URL: they are what the person
  // typed into the dedicated boxes.
  const user = extra?.username || safeDecode(url.username);
  const pass = extra?.password || safeDecode(url.password);
  const bare = new URL(url.href);
  bare.username = '';
  bare.password = '';
  return {
    url: bare.href.replace(/\/$/, ''),
    ...(user ? { authorization: `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}` } : {}),
    source,
  };
}

function safeDecode(s: string): string {
  try { return decodeURIComponent(s); } catch { return s; }
}

function envFirst(env: NodeJS.ProcessEnv, names: string[]): string | undefined {
  for (const n of names) {
    const v = env[n]?.trim();
    if (v) return v;
  }
  return undefined;
}

// ── No-proxy matching ──

/** Loopback: always direct. */
export function isLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h.endsWith('.localhost')) return true;
  if (net.isIPv4(h)) return h.startsWith('127.');
  if (net.isIPv6(h)) return h === '::1' || /^::ffff:(127\.|7f)/i.test(h);
  return false;
}

function ipv4ToInt(ip: string): number | null {
  const p = ip.split('.').map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return ((p[0]! << 24) | (p[1]! << 16) | (p[2]! << 8) | p[3]!) >>> 0;
}

/**
 * Whether `hostname:port` is excluded by a no-proxy list.
 *
 * Entries (comma or whitespace separated), as curl and Go read NO_PROXY:
 *   `*`                 everything
 *   `example.com`       that host and every subdomain
 *   `.example.com`      the same; a leading `*.` is read the same way
 *   `example.com:8443`  only on that port
 *   `10.1.2.3`          an address
 *   `10.0.0.0/8`        an IPv4 range
 */
export function matchesNoProxy(noProxy: string | undefined, hostname: string, port?: string | number): boolean {
  if (!noProxy) return false;
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const targetPort = port === undefined || port === '' ? undefined : String(port);
  for (const rawEntry of noProxy.split(/[\s,]+/)) {
    let entry = rawEntry.trim().toLowerCase();
    if (!entry) continue;
    if (entry === '*') return true;

    // A trailing :port, but not an IPv6 literal's colons.
    let entryPort: string | undefined;
    const portMatch = /^(.*):(\d+)$/.exec(entry);
    if (portMatch && !(net.isIPv6(entry))) {
      entry = portMatch[1]!.replace(/^\[|\]$/g, '');
      entryPort = portMatch[2];
    } else {
      entry = entry.replace(/^\[|\]$/g, '');
    }
    if (entryPort !== undefined && targetPort !== undefined && entryPort !== targetPort) continue;

    const cidr = /^(\d{1,3}(?:\.\d{1,3}){3})\/(\d{1,2})$/.exec(entry);
    if (cidr) {
      const base = ipv4ToInt(cidr[1]!);
      const bits = Number(cidr[2]);
      const ip = net.isIPv4(host) ? ipv4ToInt(host) : null;
      if (base === null || ip === null || bits > 32) continue;
      const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
      if (((base & mask) >>> 0) === ((ip & mask) >>> 0)) return true;
      continue;
    }

    if (entry.startsWith('*.')) entry = entry.slice(1);
    if (entry.startsWith('.')) {
      if (host.endsWith(entry) || host === entry.slice(1)) return true;
      continue;
    }
    if (host === entry || host.endsWith(`.${entry}`)) return true;
  }
  return false;
}

// ── The decision ──

/**
 * The proxy a request to `target` goes through, or undefined for a direct
 * connection. Pure of side effects; `env` is injectable for tests.
 */
export function resolveProxy(
  target: string | URL,
  env: NodeJS.ProcessEnv = process.env,
  config: ProxySettings | undefined = settings,
): ResolvedProxy | undefined {
  let url: URL;
  try { url = typeof target === 'string' ? new URL(target) : target; } catch { return undefined; }
  const secure = url.protocol === 'https:' || url.protocol === 'wss:';
  if (!secure && url.protocol !== 'http:' && url.protocol !== 'ws:') return undefined;
  if (isLoopbackHost(url.hostname)) return undefined;

  const port = url.port || (secure ? '443' : '80');
  const fromSetting = config?.url ? parseProxyUrl(config.url) : null;

  let chosen: ResolvedProxy | undefined;
  let noProxy: string | undefined;
  if (fromSetting) {
    chosen = toResolved(fromSetting, config, 'setting');
    noProxy = config?.noProxy;
  } else {
    const raw = secure
      ? envFirst(env, ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy'])
      : envFirst(env, ['HTTP_PROXY', 'http_proxy']);
    const parsed = raw ? parseProxyUrl(raw) : null;
    if (parsed) chosen = toResolved(parsed, undefined, 'env');
    noProxy = [envFirst(env, ['NO_PROXY', 'no_proxy']), config?.noProxy].filter(Boolean).join(',');
  }
  if (!chosen) return undefined;
  if (matchesNoProxy(noProxy, url.hostname, port)) return undefined;
  return chosen;
}

/**
 * The same decision for a program that Cascade starts and that only knows the environment: the
 * variables it needs, with the login in the address. Loopback stays direct there too.
 */
export function proxyEnvironment(env: NodeJS.ProcessEnv = process.env, config: ProxySettings | undefined = settings): Record<string, string> {
  const set = config?.url ? parseProxyUrl(config.url) : null;
  const address = (url: URL | null, login?: ProxySettings): string | undefined => {
    if (!url) return undefined;
    const whole = new URL(url.href);
    whole.username = encodeURIComponent(login?.username || safeDecode(url.username));
    whole.password = encodeURIComponent(login?.password || safeDecode(url.password));
    return whole.href.replace(/\/$/, '');
  };
  const from = (...names: string[]): string | undefined => address(parseProxyUrl(envFirst(env, names) ?? ''));
  const https = set ? address(set, config) : from('HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy');
  const http = set ? address(set, config) : from('HTTP_PROXY', 'http_proxy');
  if (!https && !http) return {};
  const direct = ['localhost', '127.0.0.1', '::1', set ? '' : envFirst(env, ['NO_PROXY', 'no_proxy']) ?? '', config?.noProxy ?? '']
    .flatMap((list) => list.split(/[\s,]+/)).filter(Boolean).map((entry) => entry.replace(/^\*\./, '.'));
  return { ...(https ? { HTTPS_PROXY: https } : {}), ...(http ? { HTTP_PROXY: http } : {}), NO_PROXY: [...new Set(direct)].join(',') };
}

// ── Transports ──

const dispatchers = new Map<string, ProxyAgent>();

/** A cached undici ProxyAgent for one proxy (and its credentials). */
function proxyAgentFor(proxy: ResolvedProxy): ProxyAgent {
  const key = `${proxy.url}|${proxy.authorization ?? ''}`;
  let agent = dispatchers.get(key);
  if (!agent) {
    agent = new ProxyAgent({
      uri: proxy.url,
      ...(proxy.authorization ? { token: proxy.authorization } : {}),
    });
    dispatchers.set(key, agent);
  }
  return agent;
}

/** The undici dispatcher that sends a request to `target` through its proxy, or undefined for direct. */
export function proxyDispatcherFor(target: string | URL): Dispatcher | undefined {
  const proxy = resolveProxy(target);
  return proxy ? proxyAgentFor(proxy) : undefined;
}

const agents = new Map<string, HttpsProxyAgent<string>>();

/** A Node http(s) Agent that tunnels through the proxy for `target`, or undefined for direct. */
export function proxyHttpAgentFor(target: string | URL): http.Agent | undefined {
  const proxy = resolveProxy(target);
  if (!proxy) return undefined;
  const key = `${proxy.url}|${proxy.authorization ?? ''}`;
  let agent = agents.get(key);
  if (!agent) {
    agent = new HttpsProxyAgent(proxy.url, {
      ...(proxy.authorization ? { headers: { 'Proxy-Authorization': proxy.authorization } } : {}),
    });
    agents.set(key, agent);
  }
  return agent;
}

/**
 * Options for a `ws` connection to a Cascade server (the relay's control and run sockets).
 * `ws` is Node's http stack, so neither the undici dispatcher nor Electron's session proxy
 * reaches it: it needs the tunnelling agent, chosen per URL like every other request
 * (no-proxy list and loopback respected).
 */
export function relaySocketOptions(url: string): { perMessageDeflate: false; agent?: http.Agent } {
  const agent = proxyHttpAgentFor(url);
  return { perMessageDeflate: false, ...(agent ? { agent } : {}) };
}

/** `fetch`, through the proxy that applies to the URL. For SDKs that take a `fetch` option. */
export const proxyFetch = ((input: string | URL | Request, init?: RequestInit): Promise<Response> => {
  // A ROUTING dispatcher for the whole fetch, not the proxy chosen for the first URL: a
  // redirect to a host the no-proxy list covers (or to loopback) must go direct, and a
  // fixed ProxyAgent would carry it through the proxy anyway. Each hop is decided afresh.
  // `dispatcher` is undici's, which Node's own fetch is built on. DOM-typed builds
  // (the desktop's Electron tests) have no such field on RequestInit.
  const own = (init as { dispatcher?: unknown } | undefined)?.dispatcher;
  return fetch(input as never, own ? init : ({ ...init, dispatcher: routingDispatcher() } as unknown as RequestInit));
}) as typeof fetch;

let routing: Dispatcher | undefined;
function routingDispatcher(): Dispatcher {
  return routing ??= new RoutingDispatcher(new Agent());
}

/** Marks the dispatcher this module installed, so installing twice does nothing. */
const INSTALLED = Symbol.for('cascade.proxyDispatcher');

class RoutingDispatcher extends Dispatcher {
  readonly [INSTALLED] = true;
  constructor(private readonly direct: Dispatcher) { super(); }

  dispatch(opts: Dispatcher.DispatchOptions, handler: Dispatcher.DispatchHandlers): boolean {
    const origin = typeof opts.origin === 'string' ? opts.origin : opts.origin?.toString();
    const proxy = origin ? resolveProxy(origin) : undefined;
    return (proxy ? proxyAgentFor(proxy) : this.direct).dispatch(opts, handler);
  }

  async close(): Promise<void> { await this.direct.close(); }
  async destroy(): Promise<void> { await this.direct.destroy(); }
}

/**
 * Make the process-wide `fetch` honour the Proxy setting and the proxy
 * environment. Idempotent. Anything that passes its own `dispatcher` (safe-fetch
 * direct, the SSRF agent) is unaffected; they decide for themselves.
 */
export function installProxyDispatcher(): void {
  const current = getGlobalDispatcher();
  if ((current as unknown as Record<symbol, unknown>)[INSTALLED]) return;
  setGlobalDispatcher(new RoutingDispatcher(current ?? new Agent()));
}

/** A proxy's login, for the app's `login` event: Chromium takes no credentials in its rules. */
export interface ChromiumLogin { host: string; port: number; username: string; password: string }

/** A proxy as Chromium (Electron sessions) is told about it. */
export interface ChromiumProxy {
  /** Everything is excluded: go direct, not through the system's proxy. */
  direct?: true;
  proxyRules: string;
  proxyBypassRules: string;
  /** One per proxy that has a login (the environment can name a different proxy per scheme). */
  logins: ChromiumLogin[];
}

/**
 * The Proxy setting, or else the environment, as `session.setProxy` wants it;
 * null when neither names one (the caller then restores the system's own).
 * A setting is one proxy for http and https. The environment can name a proxy per
 * scheme (HTTP_PROXY, HTTPS_PROXY), so the rules are per scheme too (`http=…;https=…`),
 * each with its own login, and a scheme with no proxy of its own goes direct, as
 * `resolveProxy` has it. The no-proxy list becomes Chromium bypass rules: `example.com`
 * also covers its subdomains here, as it does everywhere else in Cascade.
 */
export function chromiumProxyConfig(env: NodeJS.ProcessEnv = process.env, config: ProxySettings | undefined = settings): ChromiumProxy | null {
  const noProxy = config?.url
    ? config.noProxy
    : [envFirst(env, ['NO_PROXY', 'no_proxy']), config?.noProxy].filter(Boolean).join(',');
  // "No proxy for anything" means DIRECT, said outright: leaving it to the system would
  // bring back an OS-level proxy the person has just excluded everything from.
  if (noProxy?.split(/[\s,]+/).includes('*')) {
    return { direct: true, proxyRules: '', proxyBypassRules: '*', logins: [] };
  }
  // Probe names no exclusion names (a lone `*` was handled above); Chromium applies the
  // list itself, through the bypass rules below.
  const forHttp = resolveProxy('http://cascade-probe.invalid/', env, config);
  const forHttps = resolveProxy('https://cascade-probe.invalid/', env, config);
  if (!forHttp && !forHttps) return null;
  const bypass: string[] = [];
  for (const raw of (noProxy ?? '').split(/[\s,]+/)) {
    const e = raw.trim();
    if (!e) continue;
    if (e === '*') { bypass.push('*'); continue; }
    if (/^\d{1,3}(\.\d{1,3}){3}(\/\d{1,2})?(:\d+)?$/.test(e) || (e.includes(':') && net.isIPv6(e))) { bypass.push(e); continue; }
    const bare = e.replace(/^\*?\./, '');
    bypass.push(bare, `*.${bare}`);
  }
  const logins: ChromiumLogin[] = [];
  const rule = (proxy: ResolvedProxy): string => {
    const url = new URL(proxy.url);
    if (proxy.authorization) {
      const [u, ...rest] = Buffer.from(proxy.authorization.slice('Basic '.length), 'base64').toString().split(':');
      const login = { host: url.hostname.replace(/^\[|\]$/g, ''), port: Number(url.port || (url.protocol === 'https:' ? 443 : 80)), username: u ?? '', password: rest.join(':') };
      if (!logins.some((l) => l.host === login.host && l.port === login.port)) logins.push(login);
    }
    return `${url.protocol === 'https:' ? 'https' : 'http'}://${url.host}`;
  };
  const sameProxy = forHttp && forHttps && forHttp.url === forHttps.url && forHttp.authorization === forHttps.authorization;
  const proxyRules = sameProxy
    ? rule(forHttp!)
    : [forHttp ? `http=${rule(forHttp)}` : '', forHttps ? `https=${rule(forHttps)}` : ''].filter(Boolean).join(';');
  return {
    proxyRules,
    // Loopback is bypassed by Chromium itself; named so that stays true when a list is given.
    proxyBypassRules: ['localhost', '127.0.0.1', '[::1]', ...bypass].join(','),
    logins,
  };
}

/**
 * The user's proxy for a connection the desktop's egress proxy is about to open to
 * `host:port`: the ORIGINAL name and port the browser asked for, so a no-proxy entry
 * for a name (or for a name with a port) is honoured, though the connection itself
 * is made to the address that was checked.
 */
export function upstreamProxyFor(host: string, port: number, scheme: 'http' | 'https' = 'https'): ResolvedProxy | undefined {
  const bare = host.replace(/^\[|\]$/g, '');
  // The destination's own scheme, so a plain-http request picks HTTP_PROXY and a tunnel HTTPS_PROXY.
  return resolveProxy(`${scheme}://${net.isIPv6(bare) ? `[${bare}]` : bare}:${port}`);
}

/**
 * A plain TCP tunnel to `host:port` through `proxy`, for the desktop's egress
 * proxy chaining upstream. Resolves with a connected socket once the proxy has
 * answered 200 to CONNECT.
 */
export function connectViaProxy(proxy: ResolvedProxy, host: string, port: number, timeoutMs = 15_000): Promise<net.Socket> {
  const url = new URL(proxy.url);
  const proxyPort = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
  const proxyHost = url.hostname.replace(/^\[|\]$/g, '');
  return new Promise<net.Socket>((resolve, reject) => {
    const socket: net.Socket = url.protocol === 'https:'
      ? tls.connect({ host: proxyHost, port: proxyPort, servername: net.isIP(proxyHost) ? undefined : proxyHost })
      : net.connect({ host: proxyHost, port: proxyPort });
    let settled = false;
    const fail = (err: Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      reject(err);
    };
    const timer = setTimeout(() => fail(new Error('The proxy did not answer in time.')), timeoutMs);
    socket.once('error', fail);
    socket.once(url.protocol === 'https:' ? 'secureConnect' : 'connect', () => {
      const target = net.isIPv6(host) ? `[${host}]:${port}` : `${host}:${port}`;
      socket.write(
        `CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n`
        + (proxy.authorization ? `Proxy-Authorization: ${proxy.authorization}\r\n` : '')
        + '\r\n',
      );
      let buf = Buffer.alloc(0);
      const onData = (chunk: Buffer): void => {
        buf = Buffer.concat([buf, chunk]);
        const end = buf.indexOf('\r\n\r\n');
        if (end === -1) {
          if (buf.length > 16_384) fail(new Error('The proxy sent an oversized reply.'));
          return;
        }
        // Paused first: removing the listener does not stop a flowing stream, and the tunnel's
        // first bytes may be in this very chunk. The consumer resumes it once it is reading.
        socket.pause();
        socket.off('data', onData);
        const status = /^HTTP\/1\.[01] (\d{3})/.exec(buf.subarray(0, end).toString('latin1'));
        if (!status || status[1] !== '200') {
          fail(new Error(`The proxy refused the tunnel (${status?.[1] ?? 'no status'}).`));
          return;
        }
        settled = true;
        clearTimeout(timer);
        socket.off('error', fail);
        // Anything after the header already belongs to the tunnel.
        const rest = buf.subarray(end + 4);
        if (rest.length) socket.unshift(rest);
        resolve(socket);
      };
      socket.on('data', onData);
    });
  });
}

/**
 * Move credentials written into the address (`http://user:pass@host`) into the
 * separate fields, so what is stored, shown and round-tripped through a panel
 * never carries a password inside a string that gets displayed. Fields already
 * set win.
 */
export function normalizeProxySettings(p: ProxySettings | undefined): ProxySettings {
  const out: ProxySettings = {};
  for (const key of ['url', 'username', 'password', 'noProxy'] as const) {
    const v = key === 'password' ? p?.[key] : p?.[key]?.trim();
    if (v) out[key] = v;
  }
  const parsed = out.url ? parseProxyUrl(out.url) : null;
  if (parsed && (parsed.username || parsed.password)) {
    if (!out.username && parsed.username) out.username = safeDecode(parsed.username);
    if (!out.password && parsed.password) out.password = safeDecode(parsed.password);
    parsed.username = '';
    parsed.password = '';
    out.url = parsed.href.replace(/\/$/, '');
  }
  return out;
}

/** What the proxy environment alone would use for https, with the password hidden; '' when unset. */
export function envProxyForDisplay(env: NodeJS.ProcessEnv = process.env): string {
  return redactProxyUrl(envFirst(env, ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy']));
}

/** A proxy address with its password hidden, for logs and the settings screens. */
export function redactProxyUrl(raw: string | undefined): string {
  if (!raw) return '';
  const url = parseProxyUrl(raw);
  if (!url) return raw.replace(/\/\/[^@/]*@/, '//••••@');
  if (url.password) url.password = '••••';
  return url.href.replace(/\/$/, '');
}

/** Whether two configs send their requests the same way. */
export function sameProxy(a: { proxy?: ProxySettings } | undefined, b: { proxy?: ProxySettings } | undefined): boolean {
  return JSON.stringify(normalizeProxySettings(a?.proxy)) === JSON.stringify(normalizeProxySettings(b?.proxy));
}
