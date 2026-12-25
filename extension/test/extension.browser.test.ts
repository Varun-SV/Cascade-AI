// ─────────────────────────────────────────────
//  The Chrome extension, built and loaded into a real Chromium
// ─────────────────────────────────────────────
//
//  Not a stand-in for chrome.debugger: the extension as a user installs it, its MV3
//  service worker connected to a relay hub, the run's tab driven by Playwright through
//  the relay as the server drives it. Every "nothing was sent" is counted at the
//  destination server.

import { execFileSync } from 'node:child_process';
import dgram from 'node:dgram';
import fs from 'node:fs';
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { type WebSocket, WebSocketServer } from 'ws';
import { createIdentity, createMemoryNonceStore, generateStoredKey, publicKeyFromText, publicKeyToText } from '../../src/browser/relay/capability.js';
import { SERVER_RESTART_CLOSE, authenticateControl, createRelayHub, type RelayHub } from '../../src/browser/relay/hub.js';
import { connectCdp } from '../../src/browser/relay/cdp-client.js';

interface PwPage { goto(u: string, o?: object): Promise<unknown>; evaluate<T>(fn: string): Promise<T>; url(): string; fill(s: string, v: string): Promise<void>; click(s: string): Promise<void>; waitForURL?(u: string): Promise<void>; isClosed(): boolean; close(): Promise<void> }
interface PwContext { pages(): PwPage[]; serviceWorkers(): { evaluate<T>(fn: (arg: never) => unknown, arg?: unknown): Promise<T>; url(): string }[]; waitForEvent(e: string, o?: object): Promise<never>; close(): Promise<void> }
interface PwBrowser { contexts(): { pages(): PwPage[]; waitForEvent(e: string, o: object): Promise<PwPage> }[]; close(): Promise<void> }
const pw = await import('playwright') as unknown as {
  chromium: { connectOverCDP(u: string): Promise<PwBrowser>; launchPersistentContext(dir: string, o: object): Promise<PwContext>; executablePath(): string };
};

function browserPath(): string | null {
  if (process.env.CHROMIUM) return process.env.CHROMIUM;
  try { const p = pw.chromium.executablePath(); return fs.existsSync(p) ? p : null; } catch { return null; }
}
const CHROMIUM = browserPath();
if (!CHROMIUM && process.env.CI) throw new Error('The extension tests need a browser on CI: set CHROMIUM.');
const suite = CHROMIUM ? describe : describe.skip;

const here = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.join(here, '..', 'dist');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** A request the test awaits later: its refusal may come while the test is still answering. */
const handled = <T>(p: Promise<T>): Promise<T> => { p.catch(() => {}); return p; };
const closers: (() => unknown)[] = [];
afterEach(async () => { for (const c of closers.splice(0).reverse()) await Promise.resolve(c()).catch(() => {}); });

beforeAll(() => {
  if (!CHROMIUM) return;
  execFileSync(process.execPath, [path.join(here, '..', 'build.mjs')], { stdio: 'pipe' });
}, 120_000);
afterAll(() => {});

interface Site { hits: string[]; port: number }
async function site(handler?: (req: http.IncomingMessage, res: http.ServerResponse) => boolean): Promise<Site> {
  const hits: string[] = [];
  const server = http.createServer((req, res) => {
    hits.push(`${req.method} ${req.url}`);
    if (handler?.(req, res)) return;
    res.setHeader('content-type', 'text/html');
    res.end('<!doctype html><title>page</title><body>page</body>');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  closers.push(() => { server.closeAllConnections(); server.close(); });
  return { hits, port: (server.address() as AddressInfo).port };
}

/** A shared worker that fetches whatever URL it's sent, and says whether that got out. */
const WORKER_JS = "onconnect = (e) => { const port = e.ports[0]; port.onmessage = (m) => { fetch(m.data, { mode: 'no-cors' }).then(() => port.postMessage('reached'), () => port.postMessage('blocked')); }; };";
function workerScript(req: http.IncomingMessage, res: http.ServerResponse): boolean {
  if (req.url !== '/worker.js') return false;
  res.setHeader('content-type', 'text/javascript');
  res.end(WORKER_JS);
  return true;
}

/** Sockets on loopback that count what reaches them: a private STUN/TURN server. */
function udpCounter(): Promise<{ count(): number; port: number; close(): void }> {
  let n = 0;
  const s = dgram.createSocket('udp4');
  s.on('message', () => { n += 1; });
  return new Promise((res) => s.bind(0, '127.0.0.1', () => res({ count: () => n, port: s.address().port, close: () => s.close() })));
}
function tcpCounter(): Promise<{ count(): number; port: number; close(): void }> {
  let n = 0;
  const s = net.createServer((c) => { n += 1; c.on('error', () => {}); c.destroy(); });
  return new Promise((res) => s.listen(0, '127.0.0.1', () => res({ count: () => n, port: (s.address() as AddressInfo).port, close: () => s.close() })));
}
/** Asks a page for a WebRTC connection through `url`; 'none' if it has no RTCPeerConnection. */
function iceProbe(page: PwPage, url: string, relayOnly: boolean): Promise<string> {
  return page.evaluate(`(async () => {
    if (typeof RTCPeerConnection !== 'function') return 'none';
    const pc = new RTCPeerConnection({ iceServers: [{ urls: ${JSON.stringify(url)}, username: 'u', credential: 'c' }]${relayOnly ? ", iceTransportPolicy: 'relay'" : ''} });
    pc.createDataChannel('x');
    await pc.setLocalDescription(await pc.createOffer());
    await new Promise((r) => setTimeout(r, 1500));
    pc.close();
    return 'tried';
  })()`) as Promise<string>;
}

async function rig() {
  const offlist = await site(workerScript);
  // Stands in for a private-network service: reached by its literal loopback address.
  const lan = await site();
  const allowed = await site((req, res) => {
    const html = (body: string) => { res.setHeader('content-type', 'text/html'); res.end(`<!doctype html><body>${body}</body>`); return true; };
    if (workerScript(req, res)) return true;
    switch (req.url) {
      case '/links': return html('<a id=off href="http://offlist.test/link">off</a>');
      case '/redirect': res.statusCode = 302; res.setHeader('location', 'http://offlist.test/from-redirect'); res.end(); return true;
      case '/attachment': res.setHeader('content-type', 'application/octet-stream'); res.setHeader('content-disposition', 'attachment; filename="report.bin"'); res.end('BYTES'); return true;
      case '/form': return html('<label for=q>Name</label><input id=q><button id=go onclick="document.getElementById(\'out\').textContent=\'SENT:\'+q.value">Send</button><p id=out></p>');
      default: return false;
    }
  });

  const server = createIdentity('server-1');
  const key = generateStoredKey();
  const deviceKey = publicKeyFromText(key.publicKey)!;
  /** Control connections the extension has opened, authenticated or not. */
  let controls = 0;
  /** The control sockets, newest last, so a test can close one as a restarting server would. */
  const controlSockets: WebSocket[] = [];
  /** The user has removed this browser on the server: it is not one of their devices any more. */
  const known = { device: true };
  const hub: RelayHub = createRelayHub({ server, store: createMemoryNonceStore(Date.now), deviceKey: (id) => (id === 'dev-ext' ? deviceKey : null) });
  const httpServer = http.createServer();
  const wss = new WebSocketServer({ server: httpServer });
  wss.on('connection', (ws, req) => {
    const p = (req.url ?? '').split('?')[0]!;
    if (p === '/control') {
      controls++;
      controlSockets.push(ws);
      void authenticateControl(ws, { serverId: server.id, device: (id) => (id === 'dev-ext' && known.device ? { userId: 'user-a', key: deviceKey } : null) })
        .then((who) => { if (who) hub.attachDevice(who, ws); });
    } else if (p === '/run') hub.attachRun(ws);
    else if (p.startsWith('/agent/')) hub.attachAgent(p.slice('/agent/'.length), ws);
    else ws.close();
  });
  await new Promise<void>((r) => httpServer.listen(0, '127.0.0.1', r));
  closers.push(() => { hub.close(); httpServer.closeAllConnections(); httpServer.close(); });
  const port = (httpServer.address() as AddressInfo).port;

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-ext-'));
  const downloads = path.join(profile, 'Downloads');
  fs.mkdirSync(downloads);
  const ctx = await pw.chromium.launchPersistentContext(profile, {
    executablePath: CHROMIUM!, headless: true, acceptDownloads: true, downloadsPath: downloads,
    args: [
      `--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`,
      `--host-resolver-rules=MAP allowed.test 127.0.0.1:${allowed.port}, MAP offlist.test 127.0.0.1:${offlist.port}`,
      // A second way in, for a test that stops the extension's worker as Chrome would.
      '--remote-debugging-port=0',
    ],
  });
  const browserCdp = async () => {
    const [portLine] = fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf-8').split('\n');
    const list = await (await fetch(`http://127.0.0.1:${portLine}/json/version`)).json() as { webSocketDebuggerUrl: string };
    const c = await connectCdp(list.webSocketDebuggerUrl);
    closers.push(() => c.close());
    return c;
  };
  closers.push(async () => { await ctx.close(); fs.rmSync(profile, { recursive: true, force: true }); });
  const sw = ctx.serviceWorkers().find((w) => w.url().endsWith('/background.js')) ?? await ctx.waitForEvent('serviceworker');

  const device = {
    serverUrl: `http://127.0.0.1:${port}`, deviceId: 'dev-ext', name: 'Test Chrome', privateKeyPem: key.privateKeyPem,
    serverId: server.id, serverKey: publicKeyToText(server.publicKey), controlPath: '/control', runPath: '/run',
  };
  await sw.evaluate((d) => chrome.storage.local.set({ device: d }), device as never);
  await vi.waitFor(() => expect(hub.deviceOnline('user-a', 'dev-ext')).toBe(true), { timeout: 15_000 });

  /** Waits for the extension's question, and answers it in its own window as a person would. */
  const answer = async (sites: string | null) => {
    let consent: PwPage | undefined;
    await vi.waitFor(() => { consent = ctx.pages().find((p) => p.url().includes('consent.html')); expect(consent).toBeTruthy(); }, { timeout: 10_000 });
    await vi.waitFor(async () => expect(await consent!.evaluate<string>('document.getElementById("who").textContent')).not.toBe('Loading…'));
    // The window closes itself once the extension confirms the answer, and with a
    // quick answer that can land before Playwright's click returns, which then
    // throws "Target closed". The window going is the expected result, so that
    // alone is not a failure; whether the answer counted is what callers assert.
    const press = (selector: string) => consent!.click(selector).catch((e: unknown) => { if (!consent!.isClosed()) throw e; });
    if (sites === null) await press('#decline');
    else { await consent!.fill('#sites', sites); await press('#allow'); }
    return consent!;
  };

  /** A run asks for the browser; the user answers; the run drives it through the relay. */
  const run = async (runId: string, sites = 'http://allowed.test') => {
    const asked = hub.requestBrowser({ userId: 'user-a', deviceId: 'dev-ext', runId });
    await answer(sites);
    const relayed = await asked;
    const agent = await pw.chromium.connectOverCDP(`ws://127.0.0.1:${port}/agent/${relayed.token}`);
    closers.push(() => agent.close());
    const c = agent.contexts()[0]!;
    const page = c.pages()[0] ?? await c.waitForEvent('page', { timeout: 10_000 });
    return { relayed, agent, page };
  };
  /** The worker's own state and recent log, as DevTools on it would show. */
  const status = () => sw.evaluate<{ status: { run?: { runId: string; sites: string[] }; connection: string; notice?: string }; recent: string[] }>(
    () => JSON.parse(JSON.stringify((globalThis as unknown as { cascade: object }).cascade)) as never);
  /** As Chrome does to an idle MV3 worker: stop it, from outside. */
  const stopWorker = async () => {
    const cdp = await browserCdp();
    const targets = (await cdp.send('Target.getTargets')).targetInfos as { targetId: string; type: string; url: string }[];
    await cdp.send('Target.closeTarget', { targetId: targets.find((t) => t.type === 'service_worker' && t.url.endsWith('/background.js'))!.targetId });
    return cdp;
  };
  return { hub, ctx, sw, allowed, offlist, lan, downloads, answer, run, status, browserCdp, stopWorker, device, controls: () => controls, controlSockets, known };
}

suite('the extension in a real Chromium', { timeout: 90_000 }, () => {
  it('connects as the paired device, and a run it allows reaches the consented site', async () => {
    const r = await rig();
    const { page } = await r.run('run-1').catch(async (e: Error) => { throw new Error(`${e.message}\n${(await r.status()).recent.join('\n')}`); });
    await page.goto('http://allowed.test/hello');
    expect(await page.evaluate<string>('document.body.textContent')).toBe('page');
    expect(r.allowed.hits).toContain('GET /hello');
  });

  it('P2: agent navigation, a link, script, a redirect and an iframe send nothing to a site without consent', async () => {
    const r = await rig();
    const { page } = await r.run('run-1');
    await expect(page.goto('http://offlist.test/agent', { timeout: 5000 })).rejects.toThrow();
    await page.goto('http://allowed.test/links');
    await page.click('#off').catch(() => {});
    await page.evaluate("location.href = 'http://offlist.test/script'").catch(() => {});
    // Back to an allowed page: setup, not what is checked. The blocked navigations
    // the page itself started (the link, the script) can still be settling, and on
    // a loaded machine one that lands late aborts this goto, as a navigation would
    // abort any other; it is asked again once that one is over.
    const back = async (): Promise<void> => {
      await page.goto('http://allowed.test/links').catch(async (e: Error) => {
        if (!/ERR_ABORTED/.test(e.message)) throw e;
        await sleep(300);
        await page.goto('http://allowed.test/links');
      });
    };
    await back();
    await page.goto('http://allowed.test/redirect').catch(() => {});
    await back();
    await page.evaluate("(() => { const f = document.createElement('iframe'); f.src = 'http://offlist.test/frame'; document.body.append(f); return 1; })()");
    await sleep(1500);
    expect(r.allowed.hits).toContain('GET /redirect');
    expect(r.offlist.hits).toEqual([]);
    // Still the run's: none of that ended it.
    expect(page.url()).toContain('allowed.test');
  });

  it("a run's second tab: given under the same answer, policed the same, in the run's window, and not closed as a popup", async () => {
    const r = await rig();
    const first = await r.run('run-1');
    await first.page.goto('http://allowed.test/hello');
    const pagesBefore = r.ctx.pages().filter((p) => p.url().includes('consent.html')).length;
    // No question this time: the run already has the person's answer.
    const second = await r.hub.requestBrowser({ userId: 'user-a', deviceId: 'dev-ext', runId: 'run-1' });
    expect(r.ctx.pages().filter((p) => p.url().includes('consent.html')).length).toBe(pagesBefore);
    const agent = await pw.chromium.connectOverCDP(`ws://127.0.0.1:${r.device.serverUrl.split(':').pop()}/agent/${second.token}`);
    closers.push(() => agent.close());
    const c = agent.contexts()[0]!;
    const page = c.pages()[0] ?? await c.waitForEvent('page', { timeout: 10_000 });
    await page.goto('http://allowed.test/form');
    expect(await page.evaluate<string>('document.title || document.body.textContent')).toBeTruthy();
    await expect(page.goto('http://offlist.test/second', { timeout: 5000 })).rejects.toThrow();
    expect(r.offlist.hits).toEqual([]);
    await sleep(1000);
    // Both open, side by side in one window.
    const run = (await r.status()).status.run as { runId: string; tabs?: number; windowId?: number } | undefined;
    expect(run).toMatchObject({ runId: 'run-1', tabs: 2 });
    const inWindow = await r.sw.evaluate((w) => chrome.tabs.query({ windowId: w }), run!.windowId as never) as unknown[];
    expect(inWindow).toHaveLength(2);
    // The first tab still works alongside.
    await first.page.goto('http://allowed.test/links');
    expect(first.page.url()).toContain('/links');
    // The popup says so, and its Stop ends both, and the window with them.
    const extId = new URL(r.sw.url()).host;
    const popup = await r.ctx.newPage();
    await popup.goto(`chrome-extension://${extId}/popup.html`);
    await vi.waitFor(async () => expect(await popup.evaluate<string>("document.getElementById('run-tabs').textContent")).toBe(', in 2 tabs'));
    await popup.click('#stop');
    const stopped = (p: Promise<string>) => Promise.race([p, sleep(8000).then(() => { throw new Error('a tab did not stop'); })]);
    await stopped(first.relayed.closed);
    await stopped(second.closed);
    await vi.waitFor(async () => expect(await r.sw.evaluate((w) => chrome.windows.get(w).then(() => true, () => false), run!.windowId as never)).toBe(false), { timeout: 8000 });
  });

  it('fill and click work in the run tab', async () => {
    const r = await rig();
    const { page } = await r.run('run-1');
    await page.goto('http://allowed.test/form');
    await page.fill('#q', 'from the agent');
    await page.click('#go');
    expect(await page.evaluate<string>("document.getElementById('out').textContent")).toBe('SENT:from the agent');
  });

  it('a user who says no: the run is refused and no window is opened for it', async () => {
    const r = await rig();
    const before = r.ctx.pages().length;
    const asked = handled(r.hub.requestBrowser({ userId: 'user-a', deviceId: 'dev-ext', runId: 'run-1' }));
    await r.answer(null);
    await expect(asked).rejects.toThrow(/declined/);
    await sleep(300);
    expect(r.ctx.pages().filter((p) => !p.url().includes('consent.html')).length).toBeLessThanOrEqual(before);
  });

  it('a private-network site is not accepted as an answer: the user is told why and asked again', async () => {
    const r = await rig();
    const asked = handled(r.hub.requestBrowser({ userId: 'user-a', deviceId: 'dev-ext', runId: 'run-1' }));
    const consent = await r.answer('http://localhost:3000');
    await vi.waitFor(async () => expect(await consent.evaluate<string>("document.getElementById('error').textContent")).toMatch(/private network/));
    expect(consent.isClosed()).toBe(false);
    await consent.fill('#sites', 'http://allowed.test');
    // As the rig's answer() does: the window closes itself once the answer is
    // taken, which can land before the click returns ("Target closed").
    await consent.click('#allow').catch((e: unknown) => { if (!consent.isClosed()) throw e; });
    const relayed = await asked;
    relayed.close('done');
  });

  it("P4: a download from the run tab stops the run, and isn't cancelled; the user's own download is untouched", async () => {
    const r = await rig();
    const { page, relayed } = await r.run('run-1', 'http://allowed.test');
    await page.goto('http://allowed.test/links');
    // The user's own tab, downloading at the same time.
    const mine = r.ctx.pages()[0]!;
    const own = (mine as unknown as { waitForEvent(e: string): Promise<{ path(): Promise<string | null> }> }).waitForEvent('download');
    await mine.goto('http://allowed.test/attachment').catch(() => {});
    const started = Date.now();
    await page.evaluate("(() => { const a = document.createElement('a'); a.href = '/attachment'; document.body.append(a); a.click(); return 1; })()").catch(() => {});
    await Promise.race([relayed.closed, sleep(5000).then(() => { throw new Error('the run did not stop'); })]);
    expect(Date.now() - started).toBeLessThan(3000);
    await vi.waitFor(async () => {
      const st = await r.status();
      expect(st.status.notice).toMatch(/download/);
      expect(st.status.run).toBeUndefined();
    }, { timeout: 5000 });
    // Neither download was cancelled: the user's completes.
    expect(await (await own).path()).toBeTruthy();
  });

  it("a page the run tab opens is closed, and the opener's script carries on", async () => {
    const r = await rig();
    const { page } = await r.run('run-1');
    await page.goto('http://allowed.test/links');
    const before = r.ctx.pages().length;
    // Synchronous, as a page's own script or a target=_blank click does it.
    const answered = await Promise.race([page.evaluate<number>("window.open('http://allowed.test/popup'); 1"), sleep(5000).then(() => 'stalled')]);
    expect(answered).toBe(1);
    // Gone, not just off /popup: a popup still at about:blank has no /popup in its
    // address yet, and the extension closes it only once Chrome has finished making it.
    await vi.waitFor(() => {
      expect(r.ctx.pages().some((p) => p.url().includes('/popup'))).toBe(false);
      expect(r.ctx.pages().length).toBeLessThanOrEqual(before);
    }, { timeout: 5000 });
    expect(await page.evaluate<number>('1 + 1')).toBe(2);
  });

  it('popups opened at once all stay blocked until they close', async () => {
    const r = await rig();
    const { page } = await r.run('run-1');
    await page.goto('http://allowed.test/links');
    const before = r.ctx.pages().length;
    // All before any has loaded: an earlier one must not lose its block to a later one.
    const answered = await Promise.race([
      page.evaluate<number>("for (const n of ['first', 'second', 'third']) window.open('http://offlist.test/' + n); 1"),
      sleep(5000).then(() => 'stalled'),
    ]);
    expect(answered).toBe(1);
    await vi.waitFor(() => expect(r.ctx.pages().length).toBeLessThanOrEqual(before), { timeout: 8000 });
    expect(r.offlist.hits).toEqual([]);
    expect(await page.evaluate<number>('1 + 1')).toBe(2);
  });

  it('R-A3: the service worker stopping mid-run ends the run, its window goes, and nothing reattaches without a new yes', async () => {
    const r = await rig();
    const { page, relayed } = await r.run('run-1');
    await page.goto('http://allowed.test/hello');
    const cdp = await r.stopWorker();
    await Promise.race([relayed.closed, sleep(10_000).then(() => { throw new Error('the run did not end'); })]);
    await expect(page.goto('http://allowed.test/again', { timeout: 3000 })).rejects.toThrow();
    // Woken again, as an alarm or the toolbar button would: what the last worker left goes first.
    const extId = new URL(r.sw.url()).host;
    const popup = r.ctx.pages()[0]!;
    await popup.goto(`chrome-extension://${extId}/popup.html`);
    await vi.waitFor(() => expect(r.ctx.pages().some((p) => p.url().includes('/hello'))).toBe(false), { timeout: 10_000 });
    const after = (await cdp.send('Target.getTargets')).targetInfos as { attached: boolean; url: string; type: string }[];
    expect(after.filter((t) => t.type === 'page' && t.url.includes('allowed.test'))).toEqual([]);
    await vi.waitFor(() => expect(r.hub.deviceOnline('user-a', 'dev-ext')).toBe(true), { timeout: 15_000 });
    // A new run asks again, and only a new answer gives it a browser.
    const again = handled(r.hub.requestBrowser({ userId: 'user-a', deviceId: 'dev-ext', runId: 'run-2' }));
    await r.answer(null);
    await expect(again).rejects.toThrow(/declined/);
    expect(r.allowed.hits.filter((h) => h === 'GET /again')).toEqual([]);
  });

  it("a shared worker the consented page starts can't reach a private address; the user's own workers elsewhere can", async () => {
    const r = await rig();
    const { page } = await r.run('run-1');
    const viaWorker = `(url) => new Promise((done) => {
      const w = new SharedWorker('/worker.js');
      w.port.onmessage = (m) => done(m.data);
      w.port.postMessage(url);
      setTimeout(() => done('no answer'), 5000);
    })`;
    const lanUrl = `http://127.0.0.1:${r.lan.port}/from-worker`;
    await page.goto('http://allowed.test/hello');
    // The worker runs, and its public requests go out as before.
    expect(await page.evaluate(`(${viaWorker})('http://allowed.test/from-worker')`)).toBe('reached');
    expect(r.allowed.hits).toContain('GET /from-worker');
    // Its request to the private address is stopped before it's sent.
    expect(await page.evaluate(`(${viaWorker})(${JSON.stringify(lanUrl)})`)).toBe('blocked');
    expect(r.lan.hits).toEqual([]);
    // Control, during the same run: the user's own tab on a site the run wasn't
    // allowed starts the same worker, and it reaches the address.
    const mine = r.ctx.pages()[0]!;
    await mine.goto('http://offlist.test/mine');
    expect(await mine.evaluate(`(${viaWorker})(${JSON.stringify(lanUrl)})`)).toBe('reached');
    expect(r.lan.hits).toEqual(['GET /from-worker']);
  });

  it("a run's sites' workers stay off private addresses after the run, and after the extension restarts", async () => {
    const r = await rig();
    const { relayed } = await r.run('run-1');
    const viaWorker = `(url) => new Promise((done) => {
      const w = new SharedWorker('/worker.js');
      w.port.onmessage = (m) => done(m.data);
      w.port.postMessage(url);
      setTimeout(() => done('no answer'), 5000);
    })`;
    const lanUrl = JSON.stringify(`http://127.0.0.1:${r.lan.port}/from-worker`);
    // The run ends; a service worker its page left would carry on from here.
    const extId = new URL(r.sw.url()).host;
    const popup = r.ctx.pages()[0]!;
    await popup.goto(`chrome-extension://${extId}/popup.html`);
    await vi.waitFor(async () => expect(await popup.evaluate<boolean>("!document.getElementById('run').hidden")).toBe(true));
    await popup.click('#stop');
    await Promise.race([relayed.closed, sleep(5000).then(() => { throw new Error('the run did not stop'); })]);
    const mine = await r.ctx.newPage();
    await mine.goto('http://allowed.test/hello');
    expect(await mine.evaluate(`(${viaWorker})(${lanUrl})`)).toBe('blocked');
    // The extension's own worker stopped and woken, as Chrome does to an idle one:
    // its clean-up after a restart leaves these rules in place.
    const cdp = await r.browserCdp();
    const targets = (await cdp.send('Target.getTargets')).targetInfos as { targetId: string; type: string; url: string }[];
    const bg = targets.find((t) => t.type === 'service_worker' && t.url.endsWith('/background.js'))!;
    await cdp.send('Target.closeTarget', { targetId: bg.targetId });
    await popup.goto(`chrome-extension://${extId}/popup.html`);
    await vi.waitFor(() => expect(r.hub.deviceOnline('user-a', 'dev-ext')).toBe(true), { timeout: 15_000 });
    await mine.goto('http://allowed.test/hello');
    expect(await mine.evaluate(`(${viaWorker})(${lanUrl})`)).toBe('blocked');
    expect(r.lan.hits).toEqual([]);
    // Control: a site no run was allowed is untouched.
    await mine.goto('http://offlist.test/mine');
    expect(await mine.evaluate(`(${viaWorker})(${lanUrl})`)).toBe('reached');
    expect(r.lan.hits).toEqual(['GET /from-worker']);
  });

  it('WebRTC reaches no private address during a run, and the user has it back after', async () => {
    const r = await rig();
    const stun = await udpCounter(); const turnUdp = await udpCounter(); const turnTcp = await tcpCounter();
    closers.push(() => { stun.close(); turnUdp.close(); turnTcp.close(); });
    const mine = await r.ctx.newPage();
    await mine.goto('http://offlist.test/mine');
    // Control, before any run: the same probes from the user's own tab do get there.
    expect(await iceProbe(mine, `stun:127.0.0.1:${stun.port}`, false)).toBe('tried');
    expect(await iceProbe(mine, `turn:127.0.0.1:${turnTcp.port}?transport=tcp`, true)).toBe('tried');
    expect(stun.count()).toBeGreaterThan(0);
    expect(turnTcp.count()).toBeGreaterThan(0);
    const before = { stun: stun.count(), tcp: turnTcp.count() };

    const { page, relayed } = await r.run('run-1');
    await page.goto('http://allowed.test/hello');
    // The run's tab: no RTCPeerConnection, for the page or the agent.
    expect(await iceProbe(page, `turn:127.0.0.1:${turnTcp.port}?transport=tcp`, true)).toBe('none');
    // The user's other tabs while the run is open: no direct UDP.
    expect(await iceProbe(mine, `stun:127.0.0.1:${stun.port}`, false)).toBe('tried');
    expect(await iceProbe(mine, `turn:127.0.0.1:${turnUdp.port}?transport=udp`, true)).toBe('tried');
    expect(stun.count()).toBe(before.stun);
    expect(turnUdp.count()).toBe(0);

    // Once the run ends, the user's setting is back.
    const extId = new URL(r.sw.url()).host;
    const popup = r.ctx.pages()[0]!;
    await popup.goto(`chrome-extension://${extId}/popup.html`);
    await vi.waitFor(async () => expect(await popup.evaluate<boolean>("!document.getElementById('run').hidden")).toBe(true));
    await popup.click('#stop');
    await Promise.race([relayed.closed, sleep(5000).then(() => { throw new Error('the run did not stop'); })]);
    await vi.waitFor(async () => expect((await r.sw.evaluate(() => chrome.privacy.network.webRTCIPHandlingPolicy.get({}))).levelOfControl).not.toBe('controlled_by_this_extension'), { timeout: 5000 });
    expect(await iceProbe(mine, `stun:127.0.0.1:${stun.port}`, false)).toBe('tried');
    expect(stun.count()).toBeGreaterThan(before.stun);
  });

  it('attempts to connect that overlap make one client, not two that knock each other off', async () => {
    const r = await rig();
    const extId = new URL(r.sw.url()).host;
    const popup = r.ctx.pages()[0]!;
    await popup.goto(`chrome-extension://${extId}/popup.html`);
    await popup.evaluate(() => chrome.runtime.sendMessage({ type: 'forget' }));
    await vi.waitFor(() => expect(r.hub.deviceOnline('user-a', 'dev-ext')).toBe(false), { timeout: 5000 });
    const before = r.controls();
    // Pairing finishing (its storage change) and two quick Retries, all at once.
    await popup.evaluate((d) => Promise.all([
      chrome.storage.local.set({ device: d }),
      chrome.runtime.sendMessage({ type: 'retry' }),
      chrome.runtime.sendMessage({ type: 'retry' }),
    ]), r.device as never);
    await vi.waitFor(() => expect(r.hub.deviceOnline('user-a', 'dev-ext')).toBe(true), { timeout: 10_000 });
    await sleep(1500);
    expect(r.controls() - before).toBe(1);
    expect(r.hub.deviceOnline('user-a', 'dev-ext')).toBe(true);
  });

  it('a server restarting (a deploy): the extension waits for it rather than retrying into the gap, then comes back', async () => {
    const r = await rig();
    const before = r.controls();
    // What the hub sends every device when the server shuts down.
    r.controlSockets.at(-1)!.close(SERVER_RESTART_CLOSE, 'server restarting');
    await vi.waitFor(() => expect(r.hub.deviceOnline('user-a', 'dev-ext')).toBe(false), { timeout: 5000 });
    await sleep(4000);
    expect(r.controls() - before).toBe(0);
    await vi.waitFor(() => expect(r.hub.deviceOnline('user-a', 'dev-ext')).toBe(true), { timeout: 15_000 });
    expect(r.controls() - before).toBe(1);
  });

  it('offline, a saved pairing still shows, and it connects once the network is back (Codex on 7ecb40e)', async () => {
    const r = await rig();
    const extId = new URL(r.sw.url()).host;
    const popup = r.ctx.pages()[0]!;
    await popup.goto(`chrome-extension://${extId}/popup.html`);
    await popup.evaluate(() => chrome.runtime.sendMessage({ type: 'forget' }));
    await vi.waitFor(() => expect(r.hub.deviceOnline('user-a', 'dev-ext')).toBe(false), { timeout: 5000 });
    // The worker's view of the network, as Chrome gives it when the machine is offline.
    await r.sw.evaluate(() => { Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false }); });
    const before = r.controls();
    await r.sw.evaluate((d) => chrome.storage.local.set({ device: d }), r.device as never);
    await vi.waitFor(async () => expect((await r.status()).status).toMatchObject({ connection: 'offline', device: { name: 'Test Chrome' } }), { timeout: 5000 });
    expect(r.controls() - before).toBe(0);
    await r.sw.evaluate(() => { Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true }); dispatchEvent(new Event('online')); });
    await vi.waitFor(() => expect(r.hub.deviceOnline('user-a', 'dev-ext')).toBe(true), { timeout: 10_000 });
  });

  it('a browser the server has removed asks a few times and then stays quiet, also when Chrome wakes its worker, until the user tries again', async () => {
    const r = await rig();
    const extId = new URL(r.sw.url()).host;
    const popup = r.ctx.pages()[0]!;
    await popup.goto(`chrome-extension://${extId}/popup.html`);
    const connection = () => popup.evaluate<string>('chrome.runtime.sendMessage({ type: "status" }).then((s) => (s.status ?? s).connection)');
    const before = r.controls();
    r.known.device = false;
    r.controlSockets.at(-1)!.terminate();
    await vi.waitFor(async () => expect(await connection()).toBe('refused'), { timeout: 20_000 });
    expect(r.controls() - before).toBe(3);
    // The alarm that wakes the worker every minute, now and after Chrome has stopped it.
    const wake = () => popup.evaluate('chrome.alarms.create("wake", { when: Date.now() + 50 })');
    await wake();
    await sleep(1500);
    await r.stopWorker();
    await wake();
    await sleep(4000);
    expect(r.controls() - before).toBe(3);
    expect(await connection()).toBe('refused');
    // "Try again" in the popup asks once more, and a browser that is known again is back.
    r.known.device = true;
    await popup.evaluate('chrome.runtime.sendMessage({ type: "retry" })');
    await vi.waitFor(() => expect(r.hub.deviceOnline('user-a', 'dev-ext')).toBe(true), { timeout: 10_000 });
    await r.stopWorker();
    await vi.waitFor(() => expect(r.hub.deviceOnline('user-a', 'dev-ext')).toBe(false), { timeout: 5000 });
    await wake();
    await vi.waitFor(() => expect(r.hub.deviceOnline('user-a', 'dev-ext')).toBe(true), { timeout: 15_000 });
  });

  it('a dropped connection is retried at once, as before', async () => {
    const r = await rig();
    const before = r.controls();
    r.controlSockets.at(-1)!.terminate();
    await vi.waitFor(() => expect(r.controls() - before).toBe(1), { timeout: 4000 });
    await vi.waitFor(() => expect(r.hub.deviceOnline('user-a', 'dev-ext')).toBe(true), { timeout: 5000 });
  });

  it('Take over pauses the agent while the user has the tab; Hand back gives it back up to date', async () => {
    const r = await rig();
    const { page } = await r.run('run-1');
    await page.goto('http://allowed.test/hello');
    const extId = new URL(r.sw.url()).host;
    const popup = r.ctx.pages()[0]!;
    await popup.goto(`chrome-extension://${extId}/popup.html`);
    await vi.waitFor(async () => expect(await popup.evaluate<boolean>("!document.getElementById('take-over').hidden")).toBe(true));
    await popup.click('#take-over');
    await vi.waitFor(async () => expect(await popup.evaluate<boolean>("!document.getElementById('hand-back').hidden")).toBe(true));
    // The agent can't act while the user has the tab.
    await expect(Promise.race([page.evaluate<number>('1 + 1'), sleep(3000).then(() => { throw new Error('no answer'); })])).rejects.toThrow();
    // The user can: they move the run's tab on, in their own browser.
    const tab = r.ctx.pages().find((p) => p.url().includes('allowed.test/hello'))!;
    await tab.goto('http://allowed.test/form');
    await popup.click('#hand-back');
    await vi.waitFor(async () => expect(await popup.evaluate<boolean>("!document.getElementById('take-over').hidden")).toBe(true));
    // Back with the agent, which sees the page the user left it on.
    await vi.waitFor(async () => expect(await page.evaluate<string>('location.pathname')).toBe('/form'), { timeout: 10_000 });
  });

  it('a popup still open when the run stops is closed before its protections go', async () => {
    const r = await rig();
    const { page, relayed } = await r.run('run-1');
    await page.goto('http://allowed.test/links');
    // Closing a tab made slow, as a busy machine makes it, and a note of which tabs
    // still exist each time the run's rules are taken away.
    const runWindow = ((await r.status()).status.run as unknown as { windowId: number }).windowId;
    await r.sw.evaluate((runWin: number) => {
      const g = globalThis as unknown as { atRuleRemoval: number[][]; popups: number[] };
      g.atRuleRemoval = [];
      g.popups = [];
      chrome.tabs.onCreated.addListener((t) => { if (t.id !== undefined) g.popups.push(t.id); });
      const remove = chrome.tabs.remove.bind(chrome.tabs) as (id: number) => Promise<void>;
      // Slow only outside the run's window: the run itself ends at its usual pace, and a
      // popup's own close is still on its way when the run's teardown begins.
      const slow = (id: number): Promise<void> => chrome.tabs.get(id).then((t) => t.windowId === runWin
        ? remove(id)
        : new Promise<void>((res) => setTimeout(res, 3000)).then(() => remove(id)), () => remove(id));
      (chrome.tabs as unknown as { remove: (id: number) => Promise<void> }).remove = slow;
      (g as unknown as { patched: boolean }).patched = chrome.tabs.remove === (slow as unknown);
      const update = chrome.declarativeNetRequest.updateSessionRules.bind(chrome.declarativeNetRequest);
      (chrome.declarativeNetRequest as unknown as { updateSessionRules: typeof update }).updateSessionRules = (async (o: chrome.declarativeNetRequest.UpdateRuleOptions) => {
        if ((o.removeRuleIds?.length ?? 0) > 3 && !o.addRules?.length) {
          g.atRuleRemoval.push((await chrome.tabs.query({})).map((t) => t.id ?? -1).filter((id) => g.popups.includes(id)));
        }
        return update(o);
      }) as typeof update;
    }, runWindow as never);
    // A popup in a window of its own, left on about:blank where its opener could still
    // script it; then the run ends before the popup has been closed.
    await page.evaluate("window.open('', 'side', 'popup,width=320,height=240'); 1");
    await vi.waitFor(async () => expect((await r.sw.evaluate(() => chrome.tabs.query({}))).length).toBeGreaterThan(2));
    await r.sw.evaluate(() => chrome.runtime.sendMessage({ type: 'stop' }).catch(() => {}));
    const extId = new URL(r.sw.url()).host;
    const ctl = r.ctx.pages()[0]!;
    await ctl.goto(`chrome-extension://${extId}/popup.html`);
    await ctl.click('#stop').catch(() => {});
    await Promise.race([relayed.closed, sleep(8000).then(() => { throw new Error('the run did not stop'); })]);
    type Seen = { atRuleRemoval: number[][]; popups: number[]; patched: boolean };
    await vi.waitFor(async () => expect(await r.sw.evaluate(() => (globalThis as unknown as Seen).atRuleRemoval.length)).toBeGreaterThan(0), { timeout: 10_000 });
    const seen = await r.sw.evaluate(() => { const g = globalThis as unknown as Seen; return { atRuleRemoval: g.atRuleRemoval, popups: g.popups, patched: g.patched }; });
    expect(seen.patched).toBe(true);
    expect(seen.popups.length).toBeGreaterThan(0);
    // When the run's rules went, its popup had already gone.
    for (const stillOpen of seen.atRuleRemoval) expect(stillOpen).toEqual([]);
  });

  it('Stop in the toolbar popup ends the run', async () => {
    const r = await rig();
    const { relayed } = await r.run('run-1');
    const extId = new URL(r.sw.url()).host;
    const popup = r.ctx.pages()[0]!;
    await popup.goto(`chrome-extension://${extId}/popup.html`);
    await vi.waitFor(async () => expect(await popup.evaluate<boolean>("!document.getElementById('run').hidden")).toBe(true));
    await popup.click('#stop');
    await Promise.race([relayed.closed, sleep(5000).then(() => { throw new Error('the run did not stop'); })]);
  });

  it('closing the run window ends the run', async () => {
    const r = await rig();
    const { relayed } = await r.run('run-1');
    const st = await r.status();
    await r.sw.evaluate((id: never) => chrome.windows.remove(id), (st.status.run as { windowId: number }).windowId as never);
    await Promise.race([relayed.closed, sleep(5000).then(() => { throw new Error('the run did not end'); })]);
  });

  it("the user's other tabs are not policed: the rules are the run tab's alone", async () => {
    const r = await rig();
    await r.run('run-1');
    const mine = r.ctx.pages()[0]!;
    await mine.goto('http://offlist.test/mine');
    // Chromium may also ask for the site's icon, on its own schedule: also
    // unpoliced, and not the page's request, so it is left out of the count.
    expect(r.offlist.hits.filter((h) => h !== 'GET /favicon.ico')).toEqual(['GET /mine']);
  });
});
