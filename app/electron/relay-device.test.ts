// ─────────────────────────────────────────────
//  Cascade Desktop — a run's window, policed in the main process
// ─────────────────────────────────────────────
//
//  Electron is faked; the rules and the proxy are the SDK's own, so what is tested is
//  what ships: which requests the run session lets out, that nothing opens until the
//  proxy is proven in use, and how a run ends.

import http from 'node:http';
import { EventEmitter } from 'node:events';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeConsent, onConsentedSite, requestVerdict } from '../../src/browser/relay/egress-rules.js';
import { startEgressProxy } from '../../src/browser/relay/egress-proxy.js';
import { settlesWithin } from '../../src/browser/relay/settles.js';
import {
  debuggerCdp, openRunBrowser, policeSession, removeRunPartition, ruleType, runPartitionDir, runPartitionName, sweepRunPartitions,
  type ElectronDebugger, type RelayCore, type RunSession, type RunStorageFs, type RunWindow,
} from './relay-device.js';

const core: RelayCore = { startEgressProxy, requestVerdict, onConsentedSite, settlesWithin } as unknown as RelayCore;
const closers: (() => unknown)[] = [];
afterEach(async () => { for (const c of closers.splice(0).reverse()) await c(); });

/** A session that records what the policy installed, and can be fed requests. */
function fakeSession(fetchVia?: (url: string, proxyPort: number) => Promise<void>) {
  let before: ((d: { url: string; resourceType: string }, cb: (r: { cancel?: boolean }) => void) => void) | null = null;
  let permission: ((wc: unknown, p: string, cb: (g: boolean) => void) => void) | null = null;
  let check: (() => boolean) | null = null;
  const downloads = new EventEmitter();
  let proxyPort = 0;
  const session: RunSession = {
    setProxy: async (c) => { proxyPort = Number(/:(\d+)$/.exec(c.proxyRules)![1]); },
    fetch: async (url) => { if (fetchVia) await fetchVia(url, proxyPort); },
    webRequest: { onBeforeRequest: (l) => { before = l; } },
    setPermissionRequestHandler: (h) => { permission = h; },
    setPermissionCheckHandler: (h) => { check = h; },
    on: (_e, fn) => downloads.on('will-download', fn),
    clearStorageData: vi.fn(async () => {}),
    clearCache: vi.fn(async () => {}),
  };
  const request = (url: string, resourceType: string) => new Promise<boolean>((r) => before!({ url, resourceType }, (res) => r(!res.cancel)));
  const download = (url: string) => {
    const item = { cancel: vi.fn(), getURL: () => url };
    const event = { preventDefault: vi.fn() };
    downloads.emit('will-download', event, item);
    return { item, event };
  };
  return { session, request, download, asks: (p: string) => new Promise<boolean>((r) => permission!(null, p, r)), check: () => check!(), get installed() { return before !== null; } };
}

/** Plain http to the canary through the proxy, as the session's own request would be. */
const throughProxy = (url: string, port: number) => new Promise<void>((resolve) => {
  const u = new URL(url);
  const req = http.request({ host: '127.0.0.1', port, method: 'GET', path: url, headers: { host: u.host } }, (res) => { res.resume(); res.on('end', () => resolve()); });
  req.on('error', () => resolve());
  req.end();
});

/** A debugger that answers the commands a run's window gets, and can emit events. */
function fakeDebugger(answers: Record<string, unknown> = {}) {
  const ee = new EventEmitter();
  const sent: Array<{ method: string; sessionId?: string }> = [];
  let attached = false;
  const dbg: ElectronDebugger & { emit(e: string, ...a: unknown[]): void } = {
    attach: () => { attached = true; },
    detach: () => { attached = false; ee.emit('detach', {}, 'target closed'); },
    isAttached: () => attached,
    sendCommand: async (method: string, _params?: object, sessionId?: string) => {
      sent.push({ method, ...(sessionId ? { sessionId } : {}) });
      return answers[method] ?? {};
    },
    on: ((event: string, fn: (...a: never[]) => void) => { ee.on(event, fn as (...a: unknown[]) => void); return dbg; }) as ElectronDebugger['on'],
    removeListener: (event: string, fn: (...a: never[]) => void) => { ee.removeListener(event, fn as (...a: unknown[]) => void); return dbg; },
    emit: (e: string, ...a: unknown[]) => { ee.emit(e, ...a); },
  };
  return { dbg, sent };
}

function fakeWindow(dbg: ElectronDebugger) {
  const ee = new EventEmitter();
  let destroyed = false;
  const opened: string[] = [];
  const win: RunWindow & { emit(e: string): void } = {
    webContents: {
      debugger: dbg,
      loadURL: async (u: string) => { opened.push(u); },
      setWindowOpenHandler: vi.fn(),
      setWebRTCIPHandlingPolicy: vi.fn(),
      isDestroyed: () => destroyed,
    },
    on: (e: string, fn: () => void) => ee.on(e, fn),
    isDestroyed: () => destroyed,
    destroy: () => { if (!destroyed) { destroyed = true; ee.emit('closed'); } },
    focus: vi.fn(),
    emit: (e: string) => { ee.emit(e); },
  };
  return { win, opened };
}

describe("the run session's rules", () => {
  const consent = makeConsent(['https://allowed.test'], ['http://localhost:3000']);

  it('documents load only from consented sites, in any frame; subresources from public sites do', async () => {
    const s = fakeSession();
    policeSession(s.session, consent, core, () => {});
    expect(await s.request('https://allowed.test/a', 'mainFrame')).toBe(true);
    expect(await s.request('https://elsewhere.test/', 'mainFrame')).toBe(false);
    expect(await s.request('https://elsewhere.test/frame', 'subFrame')).toBe(false);
    expect(await s.request('https://cdn.elsewhere.test/lib.js', 'script')).toBe(true);
    expect(ruleType('webSocket')).toBe('WebSocket');
  });

  it('file: and private addresses are refused, but for the private origin the user named', async () => {
    const s = fakeSession();
    policeSession(s.session, consent, core, () => {});
    expect(await s.request('file:///etc/passwd', 'other')).toBe(false);
    expect(await s.request('file:///etc/passwd', 'mainFrame')).toBe(false);
    expect(await s.request('http://192.168.1.1/admin', 'xhr')).toBe(false);
    expect(await s.request('http://127.0.0.1:9222/json', 'xhr')).toBe(false);
    expect(await s.request('http://localhost:3000/api', 'xhr')).toBe(true);
  });

  it("Electron's own PDF viewer loads, no other extension does, and web requests still go to the verdict", async () => {
    const s = fakeSession();
    const verdict = vi.fn(requestVerdict);
    policeSession(s.session, consent, { requestVerdict: verdict }, () => {});
    const viewer = 'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/';
    expect(await s.request(`${viewer}index.html`, 'subFrame')).toBe(true);
    expect(await s.request(`${viewer}pdf_embedder.css`, 'stylesheet')).toBe(true);
    expect(verdict).not.toHaveBeenCalled();
    expect(await s.request('chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/index.html', 'subFrame')).toBe(false);
    expect(await s.request('chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjaiX/index.html', 'subFrame')).toBe(false);
    expect(await s.request('http://192.168.1.1/admin', 'xhr')).toBe(false);
    expect(await s.request('https://allowed.test/a', 'mainFrame')).toBe(true);
    expect(verdict).toHaveBeenCalledWith('https://allowed.test/a', 'Document', consent);
  });

  it('every download is cancelled, and every permission refused', async () => {
    const s = fakeSession();
    const seen: string[] = [];
    policeSession(s.session, consent, core, (u) => seen.push(u));
    const { item, event } = s.download('https://allowed.test/report.pdf');
    expect(event.preventDefault).toHaveBeenCalled();
    expect(item.cancel).toHaveBeenCalled();
    expect(seen).toEqual(['https://allowed.test/report.pdf']);
    expect(await s.asks('geolocation')).toBe(false);
    expect(s.check()).toBe(false);
  });
});

describe("a run's window", () => {
  const consent = makeConsent(['https://allowed.test']);
  const answers = { 'Target.getTargetInfo': { targetInfo: { targetId: 'T1' } }, 'Page.getFrameTree': { frameTree: { frame: { url: 'about:blank' } } } };

  it('is not opened when the session does not go through its proxy, and nothing is left behind', async () => {
    const s = fakeSession(async () => { /* goes straight out: the proxy never sees it */ });
    const createWindow = vi.fn();
    await expect(openRunBrowser(consent, core, { sessionFromPartition: () => s.session, createWindow })).rejects.toThrow(/proxy/);
    expect(createWindow).not.toHaveBeenCalled();
    expect(s.session.clearStorageData).toHaveBeenCalled();
  });

  it('opens on a fresh persistent session once the proxy is proven, blank, with pop-ups and UDP off', async () => {
    const s = fakeSession(throughProxy);
    const { dbg, sent } = fakeDebugger(answers);
    const { win, opened } = fakeWindow(dbg);
    const partitions: string[] = [];
    const run = await openRunBrowser(consent, core, {
      sessionFromPartition: (p) => { partitions.push(p); return s.session; },
      createWindow: (p) => { partitions.push(p); return win; },
    });
    closers.push(() => run.close());
    // persist: because the PDF viewer does not render in an in-memory partition.
    expect(partitions[0]).toMatch(/^persist:cascade-run-[0-9a-f-]{36}$/);
    expect(partitions[1]).toBe(partitions[0]);
    expect(s.installed).toBe(true);
    expect(opened).toEqual(['about:blank']);
    expect(win.webContents.setWebRTCIPHandlingPolicy).toHaveBeenCalledWith('disable_non_proxied_udp');
    expect((win.webContents.setWindowOpenHandler as ReturnType<typeof vi.fn>).mock.calls[0]![0]()).toEqual({ action: 'deny' });
    expect(run.tabTargetId).toBe('T1');
    expect(await run.enforcer.checkTabBeforeLease()).toEqual({ ok: true });
    expect(sent.map((c) => c.method)).toEqual(expect.arrayContaining(['Page.enable', 'Target.getTargetInfo']));
  });

  it('dismisses dialogs; another site in the main frame, a detach or the window closing ends the run', async () => {
    const s = fakeSession(throughProxy);
    const { dbg, sent } = fakeDebugger(answers);
    const { win } = fakeWindow(dbg);
    const run = await openRunBrowser(consent, core, { sessionFromPartition: () => s.session, createWindow: () => win });
    closers.push(() => run.close());
    const foreign = vi.fn();
    const lost = vi.fn();
    run.enforcer.onForeignDocument(foreign);
    run.enforcer.onPolicyLost(lost);
    dbg.emit('message', {}, 'Page.javascriptDialogOpening', { type: 'alert' });
    await vi.waitFor(() => expect(sent.map((c) => c.method)).toContain('Page.handleJavaScriptDialog'));
    // A frame, or the main frame on a consented site or an error page: the run goes on.
    dbg.emit('message', {}, 'Page.frameNavigated', { frame: { parentId: 'p', url: 'https://elsewhere.test/' } });
    dbg.emit('message', {}, 'Page.frameNavigated', { frame: { url: 'https://allowed.test/x' } });
    dbg.emit('message', {}, 'Page.frameNavigated', { frame: { url: 'chrome-error://chromewebdata/', unreachableUrl: 'https://elsewhere.test/' } });
    expect(foreign).not.toHaveBeenCalled();
    dbg.emit('message', {}, 'Page.frameNavigated', { frame: { url: 'https://elsewhere.test/' } });
    expect(foreign).toHaveBeenCalledTimes(1);
    dbg.detach();
    expect(lost).toHaveBeenCalled();
  });

  it('ending the page closes the window and shuts the proxy; closing wipes the session', async () => {
    const s = fakeSession(throughProxy);
    const { dbg } = fakeDebugger(answers);
    const { win } = fakeWindow(dbg);
    const run = await openRunBrowser(consent, core, { sessionFromPartition: () => s.session, createWindow: () => win });
    expect(await run.enforcer.endPageActivity('close')).toBe(true);
    expect(win.isDestroyed()).toBe(true);
    await run.close();
    expect(s.session.clearStorageData).toHaveBeenCalled();
  });
});

describe("a run's partition on disk", () => {
  const userData = join('/home/u/.config/Cascade');
  const memFs = (dirs: string[]) => {
    const removed: string[] = [];
    const fs: RunStorageFs = {
      rm: async (p) => { removed.push(p); },
      readdir: async () => dirs,
    };
    return { fs, removed };
  };

  it('names a fresh persistent partition each run, and finds its folder the way Electron names it', () => {
    const a = runPartitionName();
    expect(a).toMatch(/^persist:cascade-run-[0-9a-f-]{36}$/);
    expect(runPartitionName()).not.toBe(a);
    expect(runPartitionDir(userData, a)).toBe(join(userData, 'Partitions', a.slice('persist:'.length)));
    // Electron lower-cases it (checked on Electron 41).
    expect(runPartitionDir(userData, 'persist:cascade-run-ABC-1')).toBe(join(userData, 'Partitions', 'cascade-run-abc-1'));
  });

  it('only ever maps one of its own partitions to a folder', () => {
    for (const bad of ['cascade-run-x', 'persist:cascade-browser', 'persist:cascade-run-../../x', 'persist:cascade-run-a/b', 'persist:other', 'persist:']) {
      expect(runPartitionDir(userData, bad), bad).toBeNull();
    }
  });

  it('removes the folder of the run, and reports a failure rather than throwing', async () => {
    const { fs, removed } = memFs([]);
    const p = runPartitionName('11111111-2222-3333-4444-555555555555');
    expect(await removeRunPartition(userData, p, fs)).toEqual({ removed: true });
    expect(removed).toEqual([join(userData, 'Partitions', 'cascade-run-11111111-2222-3333-4444-555555555555')]);
    expect(await removeRunPartition(userData, 'persist:cascade-browser', fs)).toMatchObject({ removed: false });
    const failing: RunStorageFs = { rm: async () => { throw new Error('EBUSY'); }, readdir: async () => [] };
    expect(await removeRunPartition(userData, p, failing)).toEqual({ removed: false, error: 'EBUSY' });
  });

  it('the startup sweep deletes leftover run folders and nothing else', async () => {
    const { fs, removed } = memFs(['cascade-run-aaa-1', 'cascade-browser', 'cascade-run-bbb-2', 'cascade-run-..x', 'other', 'cascade-run-ccc-3']);
    const gone = await sweepRunPartitions(userData, fs);
    expect(gone).toEqual(['cascade-run-aaa-1', 'cascade-run-bbb-2', 'cascade-run-ccc-3']);
    expect(removed.map((r) => r.split('/').pop())).toEqual(gone);
    // No Partitions folder yet: nothing to do.
    expect(await sweepRunPartitions(userData, { rm: async () => {}, readdir: async () => { throw new Error('ENOENT'); } })).toEqual([]);
    // A folder that will not go is left for the next start; the rest still go.
    const stubborn: RunStorageFs = { rm: async (p) => { if (p.endsWith('aaa-1')) throw new Error('EBUSY'); }, readdir: async () => ['cascade-run-aaa-1', 'cascade-run-bbb-2'] };
    expect(await sweepRunPartitions(userData, stubborn)).toEqual(['cascade-run-bbb-2']);
  });

  it('closing a run clears storage and cache, then deletes the folder, after the window is gone', async () => {
    const s = fakeSession(throughProxy);
    const { dbg } = fakeDebugger({ 'Target.getTargetInfo': { targetInfo: { targetId: 'T1' } }, 'Page.getFrameTree': { frameTree: { frame: { url: 'about:blank' } } } });
    const { win } = fakeWindow(dbg);
    const order: string[] = [];
    (s.session.clearStorageData as ReturnType<typeof vi.fn>).mockImplementation(async () => { order.push(`storage(window destroyed: ${win.isDestroyed()})`); });
    (s.session.clearCache as ReturnType<typeof vi.fn>).mockImplementation(async () => { order.push('cache'); });
    const removed: string[] = [];
    const partitions: string[] = [];
    const run = await openRunBrowser(makeConsent(['https://allowed.test']), core, {
      sessionFromPartition: (p) => { partitions.push(p); return s.session; },
      createWindow: () => win,
      removePartitionData: async (p) => { order.push(`folder(window destroyed: ${win.isDestroyed()})`); removed.push(p); },
    });
    await run.close();
    await run.close(); // a second close is a no-op
    expect(order).toEqual(['storage(window destroyed: true)', 'cache', 'folder(window destroyed: true)']);
    expect(removed).toEqual([partitions[0]]);
  });

  it('a run that fails to open still deletes its folder', async () => {
    const s = fakeSession(async () => { /* never reaches the proxy */ });
    const removed: string[] = [];
    await expect(openRunBrowser(makeConsent(['https://allowed.test']), core, {
      sessionFromPartition: () => s.session, createWindow: vi.fn(), removePartitionData: async (p) => { removed.push(p); },
    })).rejects.toThrow(/proxy/);
    expect(removed).toHaveLength(1);
    expect(removed[0]).toMatch(/^persist:cascade-run-/);
  });
});

describe('CDP over webContents.debugger', () => {
  it('sends with child sessions, passes events on with theirs, and closes on detach', async () => {
    const { dbg, sent } = fakeDebugger({ 'Runtime.evaluate': { result: { value: 2 } } });
    const cdp = debuggerCdp(dbg);
    expect(await cdp.send('Runtime.evaluate', { expression: '1+1' }, 'child-1')).toEqual({ result: { value: 2 } });
    expect(sent).toEqual([{ method: 'Runtime.evaluate', sessionId: 'child-1' }]);
    const got: unknown[] = [];
    cdp.on((m) => got.push(m));
    dbg.emit('message', {}, 'Page.loadEventFired', { timestamp: 1 }, 'child-1');
    expect(got).toEqual([{ method: 'Page.loadEventFired', params: { timestamp: 1 }, sessionId: 'child-1' }]);
    const closed = vi.fn();
    cdp.onClose(closed);
    dbg.emit('detach', {}, 'target closed');
    expect(closed).toHaveBeenCalled();
    expect(cdp.closed).toBe(true);
    await expect(cdp.send('Page.enable')).rejects.toThrow(/closed/);
  });
});
