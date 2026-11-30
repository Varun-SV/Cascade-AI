// ─────────────────────────────────────────────
//  Cascade AI — driving a remote browser
// ─────────────────────────────────────────────

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { RemoteBrowserProvider } from './provider.js';
import type { BrowserFrame } from './controller.js';

/**
 * A CDP session, modelled well enough to test flow control.
 *
 * `sent` is the record of protocol calls; `pushFrame` is Chrome delivering a
 * screencast frame. The ack matters as much as the frame does — Chrome sends
 * the next one only once the last is acknowledged — so the fake records both
 * in one ordered list and a test can prove the ack came AFTER delivery.
 */
function fakeCdp() {
  const handlers = new Map<string, (payload: unknown) => void>();
  const session = {
    sent: [] as string[],
    /** The same calls with their arguments, for the ones whose arguments are the point. */
    calls: [] as Array<{ method: string; params?: Record<string, unknown> }>,
    detached: false,
    /** A screencast that starts and never draws — a page that will not come back. */
    silentStart: false,
    /** Everything that happened, in order: deliveries and acks interleaved. */
    order: [] as string[],
    /**
     * What `Page.getLayoutMetrics` answers — the page's CSS-pixel viewport.
     *
     * Defaults to the same numbers the screencast metadata reports, because
     * that IS the ordinary desktop case and every existing assertion depends
     * on it. A test that wants the two spaces to differ says so.
     */
    layout: { clientWidth: 1280, clientHeight: 800 },
    /** Answer with the deprecated device-pixel field only. See below. */
    legacyOnly: false,
    /** What `DOM.getDocument` answers: the page's DOM, shadow roots included. */
    dom: { nodeId: 1, nodeType: 9, nodeName: '#document', children: [] } as unknown,
    /** `DOM.getBoxModel`'s border quad for each node; absent means not laid out. */
    boxes: new Map<number, number[]>(),
    async send(method: string, params?: Record<string, unknown>) {
      session.sent.push(method);
      session.calls.push({ method, ...(params ? { params } : {}) });
      if (method === 'DOM.getDocument') return { root: session.dom };
      if (method === 'DOM.getBoxModel') {
        const border = session.boxes.get(params?.['nodeId'] as number);
        if (!border) throw new Error('Protocol error (DOM.getBoxModel): Could not compute box model.');
        return { model: { border } };
      }
      // A STARTED SCREENCAST DRAWS AT ONCE. Chrome emits its first frame as
      // soon as capture begins, whatever the page is doing, and this PR relies
      // on that in three places — the unwatch/watch pair that recovers an idle
      // panel, and the agent's restore gate, which refuses to act until a
      // picture has actually come back. The fake did not model it, so every
      // test of those paths was passing against a stream that never drew
      // anything, and the restore gate could not be tested at all.
      //
      // Asynchronous, because Chrome's is: the caller must be able to await
      // `Page.startScreencast` and only then find a frame waiting.
      if (method === 'Page.startScreencast' && !session.silentStart) {
        queueMicrotask(() => session.pushFrame(1));
      }
      if (method === 'Page.getLayoutMetrics') {
        // `legacyOnly` models an older Chrome: the deprecated `visualViewport`
        // is present and `cssVisualViewport` is not. Its numbers are DEVICE
        // pixels, which is the whole point — they must not be read as CSS ones.
        return session.legacyOnly
          ? { visualViewport: { ...session.layout } }
          : { cssVisualViewport: { ...session.layout } };
      }
      if (method === 'Page.screencastFrameAck') session.order.push(`ack:${params?.['sessionId']}`);
      return {};
    },
    on(event: string, handler: (payload: never) => void) {
      handlers.set(event, handler as (p: unknown) => void);
    },
    async detach() { session.detached = true; },
    /**
     * Chrome producing a frame.
     *
     * `metadata` is overridable because the picture's geometry and the page's
     * coordinate space are DIFFERENT things — `deviceWidth`/`deviceHeight` are
     * the device screen in DIP, and `offsetTop` is the browser chrome above the
     * page. A fake that only ever reports the identity case cannot tell a
     * correct mapping from one that multiplies by the wrong numbers.
     */
    pushFrame(sessionId: number, data = 'BASE64JPEG', metadata: Record<string, number> = {}) {
      handlers.get('Page.screencastFrame')?.({
        data, sessionId, metadata: { deviceWidth: 1280, deviceHeight: 800, offsetTop: 0, ...metadata },
      });
    },
  };
  return session;
}
/** The CDP session the current test's context will hand out. */
let cdp = fakeCdp();
/** How many times anything asked the page for a CDP session. */
let cdpCreated = 0;
/**
 * When set, `newCDPSession` waits on this before resolving.
 *
 * The whole point: the attach race lives between asking for a session and
 * recording it, and a fake that resolves immediately never opens that window.
 */
let cdpGate: Promise<void> | null = null;
/** Make CDP session creation itself fail, before Page.startScreencast. */
let cdpFailure: Error | null = null;
/** A sub-frame's own CDP session, for one Chrome runs out of process. */
let frameCdp: ((frame: unknown) => Promise<unknown>) | null = null;
/**
 * Give each attach its OWN session, and keep them.
 *
 * Off by default, because almost every test attaches once and reads `cdp`.
 * But `Page.startScreencast` and `Page.stopScreencast` are PER-SESSION state,
 * and a fake that hands the same object to every attach cannot tell a stale
 * session reference from a live one at all — so the whole class was invisible
 * here. When this is on, `cdp` still points at the newest.
 */
let cdpPerAttach = false;
/** Make newly-created per-attach sessions start without producing a frame. */
let silentNewCdp = false;
const cdpSessions: Array<ReturnType<typeof fakeCdp>> = [];

/** A promise a test can settle by hand. */
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => { resolve = r; });
  return { promise, resolve };
}

/** Frame identities the fake reports, so main and sub can be told apart. */
const MAIN_FRAME = { id: 'main' };
const SUB_FRAME = { id: 'iframe-ad-slot' };

/** The fake page every test drives, and the record of what it was asked. */
const page = {
  closed: false,
  currentUrl: 'https://start.test/',
  navHandlers: [] as Array<(frame: unknown) => void>,
  /** A new document's load, which `pushState` and its kin do not fire. */
  loadHandlers: [] as Array<() => void>,
  /** Requests the page makes; a navigation's is the first sign of a new document. */
  requestHandlers: [] as Array<(request: unknown) => void>,
  calls: [] as string[],
  url() { return this.currentUrl; },
  async title() { return 'Title'; },
  async goto(u: string) {
    this.calls.push(`goto:${u}`);
    this.requestNavigation();
    this.currentUrl = u;
    // Playwright reports the frame that moved. A real top-level navigation
    // reports the main frame; see `navigateSubframe` for the other kind.
    this.navHandlers.forEach((h) => h(MAIN_FRAME));
    this.loadHandlers.forEach((h) => h());
  },
  /** A navigation asked for and not yet answered: the old document is still up. */
  requestNavigation(frame: unknown = MAIN_FRAME) {
    this.requestHandlers.forEach((h) => h({ isNavigationRequest: () => true, frame: () => frame }));
  },
  /** A history change: the main frame "navigates", the document stays. */
  replaceState(u: string) { this.currentUrl = u; this.navHandlers.forEach((h) => h(MAIN_FRAME)); },
  /** An ad slot or embedded widget re-navigating itself. Not the page. */
  navigateSubframe() { this.navHandlers.forEach((h) => h(SUB_FRAME)); },
  mainFrame() { return MAIN_FRAME; },
  // A trial click waits for the control and sends nothing, as in Playwright.
  async click(s: string, opts?: { trial?: boolean }) { if (!opts?.trial) this.calls.push(`click:${s}`); },
  async fill(s: string, v: string) { this.calls.push(`fill:${s}=${v}`); },
  async press(s: string, k: string) { this.calls.push(`press:${s}:${k}`); },
  keyboard: { press: async (k: string) => { page.calls.push(`key:${k}`); } },
  async waitForSelector(s: string) { this.calls.push(`wait:${s}`); },
  async innerText(s: string) { this.calls.push(`text:${s}`); return 'page text'; },
  on(event: string, handler: (frame: unknown) => void) {
    if (event === 'framenavigated') this.navHandlers.push(handler);
    if (event === 'domcontentloaded') this.loadHandlers.push(handler as () => void);
    if (event === 'request') this.requestHandlers.push(handler);
  },
  async close() { this.closed = true; this.closeCount += 1; },
  isClosed() { return this.closed; },
  context() { return pageContext; },
  /** How many times anything asked to close this page. See the leak test. */
  closeCount: 0,
};

/**
 * A context, modelled properly rather than as an object literal.
 *
 * `close()` is what stops one run's cookies and storage reaching the next on a
 * shared endpoint, so the fake has to be able to say whether it was called.
 */
function fakeContext(pageForThisContext: typeof page) {
  const c = {
    closed: false,
    pageList: [pageForThisContext] as Array<typeof page>,
    pages: () => c.pageList,
    newPage: async () => pageForThisContext,
    newCDPSession: async (target?: { goto?: unknown }) => {
      // A frame — no `goto` — has a session of its own only when Chrome runs
      // it in a process of its own. Playwright refuses the rest.
      if (target && typeof target.goto !== 'function') {
        if (frameCdp) return frameCdp(target);
        throw new Error('This frame does not have a separate CDP session, it is a part of the parent frame\'s session');
      }
      cdpCreated += 1;
      if (cdpGate) await cdpGate;
      if (cdpFailure) throw cdpFailure;
      if (cdpPerAttach) {
        cdp = fakeCdp();
        cdp.silentStart = silentNewCdp;
        cdpSessions.push(cdp);
      }
      return cdp;
    },
    close: async () => { c.closed = true; },
  };
  return c;
}

/** The context a shared endpoint already had. Belongs to the operator. */
const defaultContext = fakeContext(page);
/** What `page.context()` answers — the run's own context once it has one. */
let pageContext = defaultContext;
/** Every context a run asked the browser to make for itself. */
const createdContexts: Array<ReturnType<typeof fakeContext>> = [];

const browser = {
  closed: false,
  contexts: () => [defaultContext],
  newContext: async () => { const c = fakeContext(page); createdContexts.push(c); return c; },
  close: async () => { browser.closed = true; },
};

vi.mock('playwright', () => ({ chromium: { connectOverCDP: async () => browser } }));

const { RemoteBrowserController } = await import('./controller.js');

/** A provider that records its lifecycle calls. */
function fakeProvider(liveViewUrl?: string) {
  const created: string[] = [];
  const ended: string[] = [];
  let n = 0;
  const provider: RemoteBrowserProvider = {
    name: 'fake',
    async createSession() {
      const id = `sess-${++n}`;
      created.push(id);
      return { id, cdpUrl: 'ws://fake/cdp', ...(liveViewUrl ? { liveViewUrl } : {}) };
    },
    async endSession(id: string) { ended.push(id); },
  };
  return { provider, created, ended };
}

const ctx = (runId: string, actorId: string, signal?: AbortSignal) =>
  ({ sessionId: runId, actorId, ...(signal ? { signal } : {}) });

/** Restored per test: several tests swap a method, and `page` is shared. */
const pristineClick = page.click;

beforeEach(() => {
  page.click = pristineClick;
  page.closed = false;
  page.closeCount = 0;
  page.currentUrl = 'https://start.test/';
  page.calls = [];
  page.navHandlers = [];
  page.loadHandlers = [];
  page.requestHandlers = [];
  browser.closed = false;
  browser.contexts = () => [defaultContext];
  defaultContext.closed = false;
  defaultContext.pageList = [page];
  createdContexts.length = 0;
  cdp = fakeCdp();
  frameCdp = null;
  cdpCreated = 0;
  cdpPerAttach = false;
  silentNewCdp = false;
  cdpSessions.length = 0;
  cdpGate = null;
  cdpFailure = null;
  pageContext = defaultContext;
});

describe('the six actions reach the page', () => {
  it('maps each one onto Playwright', async () => {
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });

    await c.controller({ kind: 'navigate', url: 'https://a.test/' }, ctx('run', 'w1'));
    await c.controller({ kind: 'click', selector: '#go' }, ctx('run', 'w1'));
    await c.controller({ kind: 'fill', selector: '#q', value: 'hello' }, ctx('run', 'w1'));
    await c.controller({ kind: 'press', selector: '#q', key: 'Enter' }, ctx('run', 'w1'));
    await c.controller({ kind: 'wait_for', selector: '#done' }, ctx('run', 'w1'));
    await c.controller({ kind: 'extract_text' }, ctx('run', 'w1'));

    expect(page.calls).toEqual([
      // A press waits for its field first: a timeout there sent no key.
      'goto:https://a.test/', 'click:#go', 'fill:#q=hello', 'wait:#q', 'press:#q:Enter', 'wait:#done', 'text:body',
    ]);
  });

  it('tells the agent a PDF is a PDF, and to read it with web_fetch', async () => {
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    const spy = vi.spyOn(page, 'goto').mockImplementation(async function (this: typeof page, u: string) {
      this.calls.push(`goto:${u}`);
      this.currentUrl = u;
      return { headers: () => ({ 'content-type': 'application/pdf' }) } as never;
    });
    try {
      const out = await c.controller({ kind: 'navigate', url: 'https://paper.test/download?id=7' }, ctx('run', 'w1'));
      expect(out.ok).toBe(true);
      expect(out.detail).toBe("This is a PDF. The browser shows it to the user, but its text can't be read through the page; use web_fetch on the same address to read it.");
      expect(out.url).toBe('https://paper.test/download?id=7');
    } finally { spy.mockRestore(); }
  });

  it('answers a .pdf address whose navigation detached or became a download with the same guidance, not the raw error', async () => {
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    for (const message of ['page.goto: Frame has been detached.', 'page.goto: Download is starting']) {
      const spy = vi.spyOn(page, 'goto').mockRejectedValue(new Error(message));
      try {
        const out = await c.controller({ kind: 'navigate', url: 'https://paper.test/papers/a.PDF' }, ctx('run', 'w1'));
        expect(out.ok).toBe(false);
        expect(out.detail).toContain('This is a PDF.');
        expect(out.detail).toContain('use web_fetch on the same address');
        expect(out.detail).not.toMatch(/detached|Download is starting/);
      } finally { spy.mockRestore(); }
    }
  });

  it('leaves a detached frame on a page that is not a .pdf address as the error it is', async () => {
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    const spy = vi.spyOn(page, 'goto').mockRejectedValue(new Error('page.goto: Frame has been detached.'));
    try {
      const out = await c.controller({ kind: 'navigate', url: 'https://site.test/page' }, ctx('run', 'w1'));
      expect(out.ok).toBe(false);
      expect(out.detail ?? '').not.toContain('This is a PDF');
    } finally { spy.mockRestore(); }
  });

  it('presses to the focused element when no selector is given', async () => {
    // "Press Escape" usually means the page, not a particular field.
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await c.controller({ kind: 'press', key: 'Escape' }, ctx('run', 'w1'));
    expect(page.calls).toEqual(['key:Escape']);
  });

  it('clears a field rather than rejecting an empty value', async () => {
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await c.controller({ kind: 'fill', selector: '#q', value: '' }, ctx('run', 'w1'));
    expect(page.calls).toEqual(['fill:#q=']);
  });

  it('opens only http and https', async () => {
    // Same rule as the desktop: the agent must not reach a scheme the user
    // could not type into the address bar either.
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    const out = await c.controller({ kind: 'navigate', url: 'file:///etc/passwd' }, ctx('run', 'w1'));
    expect(out.ok).toBe(false);
    expect(page.calls).toEqual([]);
  });
});

describe('CDP handshake metadata', () => {
  it('forwards provider headers only to Playwright connectOverCDP', async () => {
    const provider: RemoteBrowserProvider = {
      name: 'headered',
      isolatesSessions: true,
      async createSession() {
        return {
          id: 'sess-header',
          cdpUrl: 'ws://steel.internal:3000/',
          cdpHeaders: { Host: 'localhost' },
        };
      },
      async endSession() {},
    };
    const { chromium } = await import('playwright') as unknown as {
      chromium: {
        connectOverCDP(
          url: string,
          opts?: { headers?: Record<string, string> },
        ): Promise<unknown>;
      };
    };
    const original = chromium.connectOverCDP;
    let seen: { url: string; opts?: { headers?: Record<string, string> } } | undefined;
    chromium.connectOverCDP = async (url, opts) => {
      seen = { url, ...(opts ? { opts } : {}) };
      return browser;
    };

    try {
      const controller = new RemoteBrowserController({ provider });
      const out = await controller.controller({ kind: 'click', selector: '#a' }, ctx('run-H', 'w1'));
      expect(out.ok).toBe(true);
      expect(seen).toEqual({
        url: 'ws://steel.internal:3000/',
        opts: { headers: { Host: 'localhost' } },
      });
    } finally {
      chromium.connectOverCDP = original;
    }
  });
});

describe('one browser, many workers', () => {
  it('makes a second worker wait rather than interleave', async () => {
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await c.controller({ kind: 'click', selector: '#a' }, ctx('run', 'w1'));

    let granted = false;
    const queued = c.controller({ kind: 'click', selector: '#b' }, ctx('run', 'w2'))
      .then((r) => { granted = r.ok; return r; });
    await new Promise((r) => setTimeout(r, 20));
    expect(granted, 'w1 holds it across its whole sequence').toBe(false);
    expect(page.calls).toEqual(['click:#a']);

    c.actorEnded('w1');
    expect((await queued).ok).toBe(true);
    expect(page.calls).toEqual(['click:#a', 'click:#b']);
  });

  it('refuses a queued action whose page changed while it waited', async () => {
    // The holder is deliberately free to navigate during its own sequence, so
    // what a queued worker finds may be a different document — on which its
    // selector is a different element entirely.
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await c.controller({ kind: 'click', selector: '#a' }, ctx('run', 'w1'));

    const queued = c.controller({ kind: 'click', selector: '#b' }, ctx('run', 'w2'));
    await new Promise((r) => setTimeout(r, 20));
    await c.controller({ kind: 'navigate', url: 'https://elsewhere.test/' }, ctx('run', 'w1'));
    c.actorEnded('w1');

    const out = await queued;
    expect(out.ok).toBe(false);
    expect(out.detail).toMatch(/page changed/i);
    expect(page.calls, 'and it never touched the new page').not.toContain('click:#b');
  });
});

describe('stopping and ending a run', () => {
  it('refuses every further action once the user stops the run', async () => {
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await c.controller({ kind: 'click', selector: '#a' }, ctx('run', 'w1'));
    c.stopRun('run');

    const out = await c.controller({ kind: 'click', selector: '#b' }, ctx('run', 'w1'));
    expect(out.ok).toBe(false);
    expect(out.detail).toMatch(/stopped/i);
    expect(page.calls).toEqual(['click:#a']);
  });

  it('refuses an already-cancelled run before touching the page', async () => {
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    const ac = new AbortController();
    ac.abort();
    const out = await c.controller({ kind: 'click', selector: '#a' }, ctx('run', 'w1', ac.signal));
    expect(out.ok).toBe(false);
    expect(page.calls).toEqual([]);
  });

  it('gives the session back when the run ends', async () => {
    // A session nobody is using is a session somebody is paying for.
    const { provider, created, ended } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await c.controller({ kind: 'click', selector: '#a' }, ctx('run', 'w1'));
    await c.endRun('run');

    expect(created).toEqual(['sess-1']);
    expect(ended).toEqual(['sess-1']);
    expect(browser.closed).toBe(true);
  });

  it('does not fail a finished run because the provider is unreachable', async () => {
    const { provider } = fakeProvider();
    provider.endSession = async () => { throw new Error('provider down'); };
    const c = new RemoteBrowserController({ provider });
    await c.controller({ kind: 'click', selector: '#a' }, ctx('run', 'w1'));
    await expect(c.endRun('run')).resolves.toBeUndefined();
  });
});

describe('Stop reaches an action already under way', () => {
  it('does not let a pending click land after Stop', async () => {
    // The dangerous case, and the reason racing alone is not enough:
    // Playwright's click is deliberately patient — it waits for the element to
    // become actionable and THEN clicks. Abandoning the promise would leave
    // that running, so the click would still happen on a run the user believed
    // they had halted. The page is closed instead, which makes it fail.
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await c.controller({ kind: 'click', selector: '#warmup' }, ctx('run-A', 'w1'));

    let landed = false;
    // Restored by beforeEach. Leaving it in place made every later test wait
    // five seconds on a click and time out — the fake page is module-level.
    page.click = async () => { await new Promise((r) => setTimeout(r, 5_000)); landed = true; };

    const pending = c.controller({ kind: 'click', selector: '#submit' }, ctx('run-A', 'w1'));
    await new Promise((r) => setTimeout(r, 20));
    c.stopRun('run-A');

    const out = await pending;
    expect(out.ok).toBe(false);
    expect(landed, 'the click must not complete after Stop').toBe(false);
    expect(page.closed, 'the page is closed so the pending call cannot finish').toBe(true);
  }, 10_000);
});

describe('Stop during the very first open', () => {
  it('does not let the first action land once the browser arrives', async () => {
    // The existing Stop test warms a session up first, so it only ever covered
    // the already-held branch. On FIRST use the run lives only in `opening`
    // while createSession and connectOverCDP await — Stop found no RunBrowser,
    // returned, and the click went ahead the moment the open finished.
    let landed = false;
    page.click = async () => { landed = true; };

    let releaseCreate!: () => void;
    const slowCreate = new Promise<void>((r) => { releaseCreate = r; });
    const ended: string[] = [];
    const provider = {
      name: 'slow',
      isolatesSessions: true,
      async createSession() {
        await slowCreate;
        return { id: 'sess-1', cdpUrl: 'ws://fake/cdp' };
      },
      async endSession(id: string) { ended.push(id); },
    };

    const c = new RemoteBrowserController({ provider });
    const pending = c.controller({ kind: 'click', selector: '#submit' }, ctx('run-A', 'w1'));

    // Stop while the session is still being created — no RunBrowser exists yet.
    await new Promise((r) => setTimeout(r, 20));
    c.stopRun('run-A');
    releaseCreate();

    const out = await pending;
    expect(out.ok).toBe(false);
    expect(landed, 'the action must not run after Stop').toBe(false);
    expect(ended, 'and the session it allocated is handed back').toEqual(['sess-1']);
  }, 10_000);

  it('keeps refusing after the interrupted open', async () => {
    let releaseCreate!: () => void;
    const slowCreate = new Promise<void>((r) => { releaseCreate = r; });
    const provider = {
      name: 'slow',
      isolatesSessions: true,
      async createSession() { await slowCreate; return { id: 'sess-1', cdpUrl: 'ws://fake/cdp' }; },
      async endSession() {},
    };

    const c = new RemoteBrowserController({ provider });
    const pending = c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));
    await new Promise((r) => setTimeout(r, 20));
    c.stopRun('run-A');
    releaseCreate();
    await pending;

    const next = await c.controller({ kind: 'click', selector: '#b' }, ctx('run-A', 'w1'));
    expect(next.ok, 'a stopped run stays stopped').toBe(false);
  }, 10_000);
});

describe('a normal completion does not close somebody else\'s page', () => {
  it('leaves no abort listener behind after a successful action', async () => {
    // stoppable() added a { once: true } abort listener per action and never
    // removed it when the work won. disposeRun aborts on ordinary completion,
    // so every listener a successful run accumulated fired then and called
    // page.close() — and on a persistent CDP endpoint that page belongs to the
    // operator, which is exactly why GenericCdpProvider.endSession does nothing.
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });

    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));
    await c.controller({ kind: 'click', selector: '#b' }, ctx('run-A', 'w1'));
    await c.controller({ kind: 'click', selector: '#c' }, ctx('run-A', 'w1'));
    expect(page.closeCount, 'no action closed the page while it was winning').toBe(0);

    // The abort has to actually FIRE, or this proves nothing: the leaked
    // listeners are armed on `held.abort.signal` and do nothing until something
    // aborts it. Asserting `page.closed` after three quiet successes was
    // vacuous — it was false whether or not a single listener was ever
    // removed. `stopRun` is the production path that aborts.
    c.stopRun('run-A');
    await new Promise((r) => setTimeout(r, 10));

    // Counted, not booleaned. Three leaked listeners would each call
    // `page.close()` here, and on a persistent CDP endpoint that page is the
    // operator's — which is why GenericCdpProvider.endSession deliberately does
    // nothing. Nothing was in flight when Stop landed, so nothing should have
    // been closed at all.
    expect(page.closeCount, 'a completed action must leave no listener to fire on abort').toBe(0);
  });
});

describe('a session that half-opened', () => {
  it('is released rather than left running and billed', async () => {
    // createSession succeeded, so the provider allocated a browser. If the CDP
    // connection then fails, nothing holds a reference to release it.
    const { provider, created, ended } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    const { chromium } = await import('playwright') as unknown as { chromium: { connectOverCDP: unknown } };
    const original = chromium.connectOverCDP;
    (chromium as { connectOverCDP: unknown }).connectOverCDP = async () => { throw new Error('cdp refused'); };

    try {
      const out = await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));
      expect(out.ok).toBe(false);
      expect(created).toEqual(['sess-1']);
      expect(ended, 'the allocated session is handed back').toEqual(['sess-1']);
    } finally {
      (chromium as { connectOverCDP: unknown }).connectOverCDP = original;
    }
  });

  it('never advertises a browser that failed to open', async () => {
    // This used to announce the URL the moment the session existed and then
    // withdraw it from the rollback. Announcing after the run is registered
    // means there is nothing to withdraw: the user is never pointed, even for
    // an instant, at a browser that will never be driven.
    const { provider } = fakeProvider('https://provider.test/live/abc');
    const seen: Array<string | undefined> = [];
    const c = new RemoteBrowserController({ provider });
    c.onLiveViewFor('run-A', (info) => seen.push(info.liveViewUrl));
    const { chromium } = await import('playwright') as unknown as { chromium: { connectOverCDP: unknown } };
    const original = chromium.connectOverCDP;
    (chromium as { connectOverCDP: unknown }).connectOverCDP = async () => { throw new Error('cdp refused'); };

    try {
      await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));
      expect(seen, 'no live view is ever announced for a browser that never opened')
        .not.toContain('https://provider.test/live/abc');
    } finally {
      (chromium as { connectOverCDP: unknown }).connectOverCDP = original;
    }
  });

  it('can be watched the instant its live view is announced', async () => {
    // The announcement IS the client's cue to watch: the URL arrives, the panel
    // mounts, and it sends `browser:watch` straight away. Announcing before the
    // run was registered meant that watch looked up a run that did not exist
    // yet and was answered "nothing to stream", with nothing to retry on — and
    // because CDP frames are adaptive, an idle page then produced no frame to
    // recover from, so the panel could stay blank for the life of the run.
    const { provider } = fakeProvider('https://provider.test/live/abc');
    const c = new RemoteBrowserController({ provider });
    let watched: Promise<boolean> | undefined;
    c.onLiveViewFor('run-A', (info) => {
      if (!info.liveViewUrl) return;
      // Exactly what the client does with the announcement, at exactly the
      // moment it gets it.
      watched = c.startWatching('run-A', () => {});
    });

    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));
    expect(watched, 'the live view was announced at all').toBeDefined();
    expect(await watched, 'the run is streamable by the time it is advertised').toBe(true);
  });
});

describe('replacing the shared controller', () => {
  it('opens nothing until the controller it replaced has let go', async () => {
    // A settings change builds a new controller and disposes the old one, and
    // disposal is not instant: it detaches CDP sessions and hands provider
    // sessions back over the network. Starting work immediately meant the first
    // action after the change could allocate while the outgoing controller was
    // still releasing — two controllers holding sessions against ONE provider's
    // cap, which neither pool can see, because each counts only its own.
    const { provider, created } = fakeProvider();
    const retiring = deferred();
    const c = new RemoteBrowserController({ provider, ready: retiring.promise });

    const acting = c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));
    await new Promise((r) => setTimeout(r, 20));
    expect(created, 'nothing is allocated while the previous one is still releasing').toEqual([]);

    retiring.resolve();
    expect((await acting).ok).toBe(true);
    expect(created, 'and then it opens normally').toEqual(['sess-1']);
  });

  it('is not held back by a predecessor that failed to tidy up', async () => {
    // The old controller's trouble is not a reason to refuse the new one work.
    // `dispose` already reports its own, and a rejection swallowed here would
    // otherwise become a browser that never opens again.
    const { provider, created } = fakeProvider();
    const c = new RemoteBrowserController({ provider, ready: Promise.reject(new Error('endSession failed')) });

    expect((await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'))).ok).toBe(true);
    expect(created).toEqual(['sess-1']);
  });
});

describe('retiring a controller mid-open', () => {
  it('waits for a run that was still opening when the settings changed', async () => {
    // `endRun` for a run inside `open()` finds no entry in `runs`, so it aborts
    // the signal, forgets it and returns AT ONCE — while `openReserved` is
    // still unwinding, and its rollback is what hands the allocated session
    // back. So `dispose()` resolved with a live session still held, and the
    // replacement controller's `ready` gate opened on that resolution: two
    // controllers against one provider's cap, in the exact case the gate was
    // built for — a credential rotation catching a run mid-open.
    const { provider, created, ended } = fakeProvider();
    const c = new RemoteBrowserController({ provider });

    // Held inside the open, after the session exists and before the page does.
    const connecting = deferred();
    const { chromium } = await import('playwright') as unknown as { chromium: { connectOverCDP: unknown } };
    const original = chromium.connectOverCDP;
    (chromium as { connectOverCDP: unknown }).connectOverCDP = async (...args: unknown[]) => {
      await connecting.promise;
      return (original as (...a: unknown[]) => unknown)(...args);
    };

    try {
      const acting = c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));
      await new Promise((r) => setTimeout(r, 20));
      expect(created, 'the session is allocated and the open is still in flight').toEqual(['sess-1']);
      expect(ended, 'and nothing has been handed back yet').toEqual([]);

      const disposing = c.dispose();
      // The open unwinds only once its own await lets go.
      await new Promise((r) => setTimeout(r, 20));
      connecting.resolve();
      await disposing;

      expect(ended, 'dispose does not resolve until the session is back').toEqual(['sess-1']);
      await acting;
    } finally {
      (chromium as { connectOverCDP: unknown }).connectOverCDP = original;
    }
  });
});

describe('a controller that has been retired', () => {
  it('waits for a teardown the user already started', async () => {
    // `stopRun` deletes the run, counts its slot in `closing` and fires the
    // teardown WITHOUT awaiting it — deliberately, because its callers do not
    // await `stopRun`. A rotation landing in that window found the run in
    // neither `runs` nor `opening`, so disposal resolved at once and the
    // replacement's `ready` barrier opened while the outgoing provider session
    // was still being handed back. The pool's own admission check counts all
    // three states; disposal waited for two of them.
    const { provider, ended } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));

    // Held inside the release, after the run has left `runs`.
    const releasing = deferred();
    const realEnd = provider.endSession;
    provider.endSession = async (id: string) => {
      await releasing.promise;
      return realEnd.call(provider, id);
    };

    c.stopRun('run-A');
    await new Promise((r) => setTimeout(r, 20));
    expect(ended, 'the session has not been handed back yet').toEqual([]);

    // WHETHER IT HAS SETTLED, not what is true once it has. Asserting `ended`
    // after `await disposing` passes either way: the release completes during
    // the ticks that await costs, so the first draft of this test went green
    // against the very thing it was written for.
    let settled = false;
    const disposing = c.dispose().then(() => { settled = true; });
    await new Promise((r) => setTimeout(r, 20));
    expect(settled, 'dispose is still waiting for a release it did not start').toBe(false);

    releasing.resolve();
    await disposing;
    expect(ended, 'and the session really is back').toEqual(['sess-1']);
  });

  it('does not allocate after being replaced while clearing a dead page', async () => {
    // The SECOND await before the reservation. A run whose page has closed is
    // torn down first, and `dispose` waits on that very teardown promise — with
    // this continuation registered on it FIRST, so `open` resumes before
    // `dispose` does. Reserving there allocates through a provider already
    // being retired, on a run the disposal snapshot has no way to include.
    const { provider, created } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));
    expect(created).toEqual(['sess-1']);

    // The page is gone, so the next action tears the stale run down first.
    page.closed = true;
    const releasing = deferred();
    const realEnd = provider.endSession;
    provider.endSession = async (id: string) => {
      await releasing.promise;
      return realEnd.call(provider, id);
    };

    const acting = c.controller({ kind: 'click', selector: '#b' }, ctx('run-A', 'w1'));
    await new Promise((r) => setTimeout(r, 20));

    // Replaced while that teardown is still running.
    const disposing = c.dispose();
    releasing.resolve();
    await disposing;

    const out = await acting;
    expect(out.ok, 'a replaced controller does not open a second session').toBe(false);
    expect(created, 'and nothing new was allocated').toEqual(['sess-1']);
  });

  it('does not allocate after being replaced, even from a wait it was already in', async () => {
    // A caller parked on the `ready` gate holds no run and has reserved no
    // slot, so it is invisible to `dispose()`. A SECOND settings change
    // arriving while the first retirement settles therefore found nothing to
    // wait for and let the newest controller start at once — and this parked
    // caller then woke on a controller nobody holds a reference to any more and
    // allocated against the superseded configuration.
    const { provider, created } = fakeProvider();
    const retiring = deferred();
    const c = new RemoteBrowserController({ provider, ready: retiring.promise });

    const acting = c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));
    await new Promise((r) => setTimeout(r, 20));
    expect(created, 'still waiting for its predecessor').toEqual([]);

    // Replaced while that action is still in the gate.
    await c.dispose();
    retiring.resolve();

    const out = await acting;
    expect(out.ok, 'a replaced controller does not act').toBe(false);
    expect(out.detail).toMatch(/settings changed/i);
    expect(created, 'and allocates nothing on the way out').toEqual([]);
  });
});

describe('the session pool', () => {
  it('refuses a second run when only one session is allowed', async () => {
    // Every session is billed, so the default is one and raising it is a
    // decision. The refusal has to say which, or it reads as a bug.
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider, maxSessions: 1 });
    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));

    const out = await c.controller({ kind: 'click', selector: '#b' }, ctx('run-B', 'w2'));
    expect(out.ok).toBe(false);
    expect(out.detail).toMatch(/session.*in use|raise the session limit/i);
  });

  it('tells the refused run, and only that run, that the browser is busy', async () => {
    // The refusal used to reach the model and nobody else, so the person who
    // could act on it (by waiting for the other run) never heard of it.
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider, maxSessions: 1 });
    const busyA: number[] = [];
    const busyB: number[] = [];
    c.onBusyFor('run-A', ({ limit }) => busyA.push(limit));
    c.onBusyFor('run-B', ({ limit }) => busyB.push(limit));
    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));

    const out = await c.controller({ kind: 'click', selector: '#b' }, ctx('run-B', 'w2'));
    expect(out.ok, 'still refused').toBe(false);
    expect(busyB, 'the refused run hears the limit it hit').toEqual([1]);
    expect(busyA, 'the run holding the browser was not refused anything').toEqual([]);
  });

  it('refuses the same way when the busy listener throws — telling the user must not change what the model is told', async () => {
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider, maxSessions: 1 });
    c.onBusyFor('run-B', () => { throw new Error('socket gone'); });
    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));

    const out = await c.controller({ kind: 'click', selector: '#b' }, ctx('run-B', 'w2'));
    expect(out.ok).toBe(false);
    expect(out.detail).toMatch(/session.*in use|raise the session limit/i);
    expect(out.detail).not.toMatch(/socket gone/);
  });

  it('stops telling a run once it detaches', async () => {
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider, maxSessions: 1 });
    const busy: number[] = [];
    c.onBusyFor('run-B', ({ limit }) => busy.push(limit));
    c.offBusyFor('run-B');
    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));

    await c.controller({ kind: 'click', selector: '#b' }, ctx('run-B', 'w2'));
    expect(busy).toEqual([]);
  });

  it('forgets a refused run\u2019s listener when the run ends, like the rest of its state', async () => {
    // The listener closes over the embedder's socket, and the controller
    // outlives every run on the deployment. A refused run never held a
    // browser, which is exactly the run whose state is easiest to leave behind.
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider, maxSessions: 1 });
    const busy: number[] = [];
    c.onBusyFor('run-B', ({ limit }) => busy.push(limit));
    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));
    await c.controller({ kind: 'click', selector: '#b' }, ctx('run-B', 'w2'));
    expect(busy, 'refused once, while it was running').toEqual([1]);

    await c.endRun('run-B');
    await c.controller({ kind: 'click', selector: '#b' }, ctx('run-B', 'w3'));
    expect(busy, 'nothing more once it has ended').toEqual([1]);
  });

  it('frees a slot when the run that held it ends', async () => {
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider, maxSessions: 1 });
    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));
    await c.endRun('run-A');

    const out = await c.controller({ kind: 'click', selector: '#b' }, ctx('run-B', 'w2'));
    expect(out.ok).toBe(true);
  });
});

describe('the embedder\u2019s allowance of new sessions', () => {
  // The deployment's pool says how many may be open at once. A plan's daily
  // allowance says whether this run may open one at all, and the provider
  // bills per session created, so that is where it has to be decided.

  /**
   * An allowance of `units`, claimed and returned the way the server's is: each
   * claim returns only itself, and only once.
   */
  function allowanceOf(units: number) {
    const state = { left: units, taken: 0, givenBack: 0, returned: [] as number[] };
    return {
      state,
      allowance: {
        take: () => {
          if (state.left <= 0) return { refusal: 'Today\u2019s browser sessions are used up.' };
          state.left--; state.taken++;
          const id = state.taken;
          let back = false;
          return {
            giveBack: () => {
              if (back) return;
              back = true;
              state.left++; state.givenBack++; state.returned.push(id);
            },
          };
        },
      },
    };
  }

  it('refuses a new session with the allowance\u2019s own words, before one is created', async () => {
    const { provider, created } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    c.setAllowanceFor('run-A', allowanceOf(0).allowance);

    const out = await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));

    expect(out.ok).toBe(false);
    expect(out.detail, 'the model hears the same words the person will').toContain('Today\u2019s browser sessions are used up.');
    expect(created, 'nothing was created, so nothing is billed').toEqual([]);
  });

  it('charges nothing for a provider that allocates nothing — a bare CDP endpoint', async () => {
    // The endpoint is the operator's own standing browser: createSession
    // returns it and endSession releases nothing. Counting it spent a Free
    // user's five sessions on a browser that costs nothing more per run.
    const { provider, created } = fakeProvider();
    (provider as { allocatesSessions?: boolean }).allocatesSessions = false;
    const c = new RemoteBrowserController({ provider });
    const { state, allowance } = allowanceOf(0);
    c.setAllowanceFor('run-A', allowance);

    const out = await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));

    expect(out.ok, 'not refused for an allowance it does not draw on').toBe(true);
    expect(state.taken, 'nothing claimed').toBe(0);
    expect(created).toHaveLength(1);
  });

  it('says which of the real providers allocate a session', async () => {
    const { GenericCdpProvider } = await import('./generic-cdp.js');
    const { SteelProvider } = await import('./steel.js');
    expect(new GenericCdpProvider('ws://browser.internal:9222').allocatesSessions).toBe(false);
    expect(new SteelProvider({ apiKey: 'k' }).allocatesSessions).toBe(true);
  });

  it('refuses when the allowance cannot answer — a claim that failed has not said yes', async () => {
    const { provider, created } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    c.setAllowanceFor('run-A', { take: () => { throw new Error('database is locked'); } });

    const out = await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));

    expect(out.ok).toBe(false);
    expect(out.detail).toMatch(/could not check this run's allowance/);
    expect(created).toEqual([]);
  });

  it('refuses an answer from the allowance that is neither a claim nor a refusal', async () => {
    const { provider, created } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    for (const answer of ['yes', {}, { refusal: '' }]) {
      c.setAllowanceFor('run-A', { take: () => answer as unknown as { refusal: string } });
      const out = await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));
      expect(out.ok, JSON.stringify(answer)).toBe(false);
      expect(out.detail).toMatch(/could not check this run's allowance/);
    }
    expect(created).toEqual([]);
  });

  it('returns each open\u2019s own claim, when two runs sharing an allowance open at once', async () => {
    // Two runs, one allowance, one slot: B is refused by the pool while A is
    // still opening, and A's session then fails to be created. Both claims
    // come back, each exactly once — a single "last claimed" slot returned B's
    // twice and A's never, and a session that never opened stayed charged.
    const { provider, created } = fakeProvider();
    (provider as { isolatesSessions: boolean }).isolatesSessions = true;
    let failA: (err: Error) => void = () => {};
    provider.createSession = () => new Promise((_, reject) => { failA = reject; });
    const c = new RemoteBrowserController({ provider, maxSessions: 1 });
    const shared = allowanceOf(5);
    c.setAllowanceFor('run-A', shared.allowance);
    c.setAllowanceFor('run-B', shared.allowance);

    const a = c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));
    await vi.waitFor(() => expect(shared.state.taken).toBe(1));
    const b = await c.controller({ kind: 'click', selector: '#b' }, ctx('run-B', 'w2'));
    expect(b.ok, 'the pool refused B').toBe(false);
    failA(new Error('provider down'));
    expect((await a).ok).toBe(false);

    expect(created).toEqual([]);
    expect(shared.state.returned.sort(), 'each claim returned, once').toEqual([1, 2]);
    expect(shared.state.left).toBe(5);
  });

  it('gives two concurrent runs the last unit once, not twice', async () => {
    // The reported overshoot: checking at admission and counting once the
    // session existed let every concurrent open see the same last unit.
    const { provider, created } = fakeProvider();
    (provider as { isolatesSessions: boolean }).isolatesSessions = true;
    const c = new RemoteBrowserController({ provider, maxSessions: 2 });
    const shared = allowanceOf(1);
    c.setAllowanceFor('run-A', shared.allowance);
    c.setAllowanceFor('run-B', shared.allowance);

    const [a, b] = await Promise.all([
      c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1')),
      c.controller({ kind: 'click', selector: '#b' }, ctx('run-B', 'w2')),
    ]);

    expect([a.ok, b.ok].filter(Boolean), 'one of them').toHaveLength(1);
    expect(created, 'and one billed session').toHaveLength(1);
  });

  it('claims one unit per new session, and nothing for reusing one', async () => {
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    const { state, allowance } = allowanceOf(5);
    c.setAllowanceFor('run-A', allowance);

    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));
    await c.controller({ kind: 'click', selector: '#b' }, ctx('run-A', 'w1'));

    expect(state.taken, 'one session, used twice').toBe(1);
    expect(state.givenBack).toBe(0);
  });

  it('gives the unit back when the pool then refuses the run', async () => {
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider, maxSessions: 1 });
    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));
    const { state, allowance } = allowanceOf(5);
    c.setAllowanceFor('run-B', allowance);

    const out = await c.controller({ kind: 'click', selector: '#b' }, ctx('run-B', 'w2'));

    expect(out.ok, 'busy').toBe(false);
    expect(state.left, 'the claim for a session it did not get is returned').toBe(5);
  });

  it('gives the unit back when no session could be created', async () => {
    const { provider } = fakeProvider();
    provider.createSession = async () => { throw new Error('provider down'); };
    const c = new RemoteBrowserController({ provider });
    const { state, allowance } = allowanceOf(5);
    c.setAllowanceFor('run-A', allowance);

    const out = await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));

    expect(out.ok).toBe(false);
    expect(state.left).toBe(5);
  });

  it('keeps the unit spent once a session exists, even when connecting to it fails', async () => {
    // The provider bills a session it created whether or not we could drive it.
    const { provider, created } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    const { state, allowance } = allowanceOf(5);
    c.setAllowanceFor('run-A', allowance);
    const { chromium } = await import('playwright') as unknown as { chromium: { connectOverCDP: unknown } };
    const original = chromium.connectOverCDP;
    (chromium as { connectOverCDP: unknown }).connectOverCDP = async () => { throw new Error('cdp refused'); };
    try {
      const out = await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));
      expect(out.ok).toBe(false);
    } finally {
      (chromium as { connectOverCDP: unknown }).connectOverCDP = original;
    }
    expect(created).toHaveLength(1);
    expect(state.left, 'spent').toBe(4);
  });

  it('holds no slot for a refused run, so the pool is not wedged by it', async () => {
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider, maxSessions: 1 });
    c.setAllowanceFor('run-A', allowanceOf(0).allowance);
    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));

    const out = await c.controller({ kind: 'click', selector: '#b' }, ctx('run-B', 'w2'));
    expect(out.ok, 'the one slot is still free for a run with allowance').toBe(true);
  });

  it('forgets the allowance with the rest of the run', async () => {
    // It closes over the embedder's store; the controller outlives every run.
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    const { state, allowance } = allowanceOf(5);
    c.setAllowanceFor('run-A', allowance);
    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));
    await c.endRun('run-A');

    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w2'));
    expect(state.taken, 'no longer consulted').toBe(1);
  });
});

describe('a provider that cannot isolate sessions', () => {
  it('is held to one run however high the limit is set', async () => {
    // A bare CDP endpoint IS one browser: two "sessions" against it are the
    // same browser and the same page. Honouring maxSessions: 4 there would not
    // buy concurrency, it would let two runs — two users on a shared
    // deployment — type into each other's forms.
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider, maxSessions: 4 });
    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));

    const out = await c.controller({ kind: 'click', selector: '#b' }, ctx('run-B', 'w2'));
    expect(out.ok, 'the limit cannot exceed what the provider can deliver').toBe(false);
  });

  it('lets an isolating provider honour the configured limit', async () => {
    const { provider } = fakeProvider();
    (provider as { isolatesSessions: boolean }).isolatesSessions = true;
    const c = new RemoteBrowserController({ provider, maxSessions: 2 });

    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));
    const out = await c.controller({ kind: 'click', selector: '#b' }, ctx('run-B', 'w2'));
    expect(out.ok).toBe(true);
  });
});

describe('one controller, several runs', () => {
  it('sends each run its own live view and no one else\'s', async () => {
    // The controller is shared across a deployment now, so a single callback
    // would send run A's URL to whichever run registered last — and that URL is
    // a bearer capability for a browser someone else is driving.
    const { provider } = fakeProvider('https://provider.test/live/abc');
    (provider as { isolatesSessions: boolean }).isolatesSessions = true;
    const c = new RemoteBrowserController({ provider, maxSessions: 2 });

    const seenA: Array<string | undefined> = [];
    const seenB: Array<string | undefined> = [];
    c.onLiveViewFor('run-A', (info) => seenA.push(info.liveViewUrl));
    c.onLiveViewFor('run-B', (info) => seenB.push(info.liveViewUrl));

    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));

    expect(seenA).toEqual(['https://provider.test/live/abc']);
    expect(seenB, 'run B is not driving anything yet').toEqual([]);
  });

  it('stops telling a run about a browser once it has detached', async () => {
    const { provider } = fakeProvider('https://provider.test/live/abc');
    const c = new RemoteBrowserController({ provider });
    const seen: Array<string | undefined> = [];
    c.onLiveViewFor('run-A', (info) => seen.push(info.liveViewUrl));
    c.offLiveViewFor('run-A');

    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));
    expect(seen).toEqual([]);
  });
});

describe('attached is not the same as watchable', () => {
  it('reports a browser as active even when it cannot be streamed', async () => {
    // A bare CDP endpoint offers no view. The listener has to learn that a
    // browser EXISTS anyway, or the UI drops the Stop control along with the
    // picture — leaving the agent driving something the user can neither see
    // nor halt.
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    const seen: Array<{ active: boolean; liveViewUrl?: string }> = [];
    c.onLiveViewFor('run-A', (info) => seen.push(info));

    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));

    expect(seen[0]).toEqual({ active: true });
  });

  it('reports it inactive once the run is finished with it', async () => {
    // Same absent URL, opposite meaning. Only `active` tells them apart.
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    const seen: Array<{ active: boolean; liveViewUrl?: string }> = [];
    c.onLiveViewFor('run-A', (info) => seen.push(info));

    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));
    await c.endRun('run-A');

    expect(seen.at(-1)).toEqual({ active: false });
  });

  it('says so when a provider session could not be handed back', async () => {
    // Release is best-effort and must stay that way — a finished run must not
    // be reported as failed because the provider was briefly unreachable — but
    // best-effort is not the same as unobservable. Both layers used to swallow
    // the rejection whole, so a release that never happened was indistinguish-
    // able from a clean handback, and the only evidence was a browser still
    // running on the provider's dashboard until its own timeout collected it.
    //
    // Found while trying to explain two Steel sessions that ended at exactly
    // 5:00 — the provider's default timeout — with no agent activity in the
    // last four minutes of either. Nothing in the system could answer whether
    // the release had failed, which is the gap this closes.
    const { provider } = fakeProvider();
    const boom = new Error('Steel POST /v1/sessions/sess-1/release failed: 503');
    provider.endSession = async () => { throw boom; };

    const failures: Array<{ runId: string; sessionId: string; err: unknown }> = [];
    const c = new RemoteBrowserController({
      provider,
      onReleaseFailed: (runId, sessionId, err) => failures.push({ runId, sessionId, err }),
    });

    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));
    // Not rejected. The run is over either way — that contract is unchanged.
    await expect(c.endRun('run-A')).resolves.toBeUndefined();

    expect(failures, 'the operator is told, once, which session is still running')
      .toEqual([{ runId: 'run-A', sessionId: 'sess-1', err: boom }]);
  });

  it('does not let a throwing observer become the failure it was told about', async () => {
    // The report runs inside the `.catch` on the release, so an observer that
    // throws — a logging or telemetry sink briefly unavailable is the ordinary
    // case — used to turn its own failure into a fresh rejection from
    // `disposeRun`. `endRun` would then reject before `forgetRun`, and the
    // fire-and-forget `stopRun` path would raise an unhandled rejection.
    //
    // Which is exactly the guarantee this change claims to keep: a release that
    // fails must never fail the run. Reporting it cannot be what breaks it.
    const { provider } = fakeProvider();
    provider.endSession = async () => { throw new Error('release 503'); };

    const c = new RemoteBrowserController({
      provider,
      onReleaseFailed: () => { throw new Error('the telemetry sink is down'); },
    });

    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));
    await expect(c.endRun('run-A'), 'the run still ends').resolves.toBeUndefined();
    // And the run is genuinely forgotten, not abandoned mid-teardown.
    expect(c.humanHolds('run-A')).toBe(false);
  });

  it('observes an async report that rejects, rather than letting it reach the process', async () => {
    // The same guarantee as the test above, through the door its `try` cannot
    // cover. A telemetry sink is usually `async`, and an async function does
    // not throw — it returns a REJECTED PROMISE. A `try` around a call that is
    // never awaited sees nothing, so Node raises an unhandled rejection and can
    // terminate the process: the observer would not merely have failed to
    // report the leak, it would have killed the run.
    //
    // Asserted against the PROCESS rather than against `endRun`, because
    // `endRun` resolving is exactly what it did before the fix — the failure
    // was invisible from inside the call.
    const { provider } = fakeProvider();
    provider.endSession = async () => { throw new Error('release 503'); };

    const escaped: unknown[] = [];
    const onUnhandled = (reason: unknown) => { escaped.push(reason); };
    process.on('unhandledRejection', onUnhandled);
    try {
      const c = new RemoteBrowserController({
        provider,
        onReleaseFailed: async () => { throw new Error('the telemetry sink is down'); },
      });

      await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));
      await expect(c.endRun('run-A'), 'the run still ends').resolves.toBeUndefined();
      // Node reports an unhandled rejection only once the microtask queue has
      // drained, so ask on the next macrotask rather than immediately.
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(escaped, 'the sink failing stays the sink\'s problem').toEqual([]);
      expect(c.humanHolds('run-A')).toBe(false);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('isolates every embedder callback, sync or async, not only the release report', async () => {
    // The rule was applied to these one at a time across three rounds, missing
    // the siblings each time — so it is one function now, and this asserts all
    // four doors at once rather than the one that was last reported.
    //
    // `announceControl` is the one that had NO guard, not even for a
    // synchronous throw, and it is the worst place to be missing one:
    // `announceLiveView` was guarded at source specifically to cover its four
    // call sites, and this has eighteen — including the lease's own `onChange`
    // and the paths that stop a screencast and hand a session back.
    const { provider } = fakeProvider('https://provider.test/live/abc');
    provider.endSession = async () => { throw new Error('release 503'); };

    const escaped: unknown[] = [];
    const onUnhandled = (reason: unknown) => { escaped.push(reason); };
    process.on('unhandledRejection', onUnhandled);
    try {
      const c = new RemoteBrowserController({
        provider,
        onLiveView: async () => { throw new Error('the global observer is down'); },
        onReleaseFailed: async () => { throw new Error('the telemetry sink is down'); },
      });
      c.onLiveViewFor('run-A', async () => { throw new Error('the panel transport is down'); });
      c.onControlFor('run-A', async () => { throw new Error('the control transport is down'); });

      // Every announcement happens across these: the live view on open, the
      // control state on each lease change, and the release report on teardown.
      await expect(
        c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1')),
        'a browser action is not a party to a listener failing',
      ).resolves.toBeDefined();
      await expect(c.endRun('run-A'), 'and the run still ends').resolves.toBeUndefined();

      // Node reports an unhandled rejection once the microtask queue drains.
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(escaped, 'four failing sinks, and none of them reaches the process').toEqual([]);
      expect(c.humanHolds('run-A')).toBe(false);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('keeps a synchronous throw in one listener off the others', () => {
    // Two separate deliveries, not one `try` around both: these are different
    // listeners — the per-run panel and the global observer — and one failing
    // must not cost the other its notification.
    const seen: string[] = [];
    const c = new RemoteBrowserController({
      provider: fakeProvider('https://provider.test/live/abc').provider,
      onLiveView: (runId) => { seen.push(`all:${runId}`); },
    });
    c.onLiveViewFor('run-A', () => { throw new Error('the panel is down'); });

    expect(
      () => (c as unknown as { announceLiveView(r: string, u: string | undefined, a: boolean): void })
        .announceLiveView('run-A', 'https://provider.test/live/abc', true),
    ).not.toThrow();
    expect(seen, 'the observer still heard it').toEqual(['all:run-A']);
  });

  it('reports a session that leaked while the browser was still opening', async () => {
    // `openReserved` allocates the session first and only then connects, makes
    // a context and opens a page. When one of those fails it rolls back — and
    // that rollback releases a session exactly like any other teardown does.
    //
    // A session allocated and then not handed back is billable whether or not
    // the run got as far as using it, and this path is reached precisely when
    // something has already gone wrong, so it is no less likely to fail. The
    // observer was wired to the ordinary teardown and not to this one: the rule
    // was written once and applied to one of its two doors.
    const { provider } = fakeProvider();
    provider.endSession = async () => { throw new Error('release 503'); };
    const failures: Array<{ runId: string; sessionId: string }> = [];
    const c = new RemoteBrowserController({
      provider,
      onReleaseFailed: (runId, sessionId) => failures.push({ runId, sessionId }),
    });

    // Fail AFTER `createSession` has already allocated one, so the rollback is
    // the path taken: the context is made once the session exists and the CDP
    // connection is up, which is exactly the window this is about.
    const realNewContext = browser.newContext;
    browser.newContext = async () => { throw new Error('no context for you'); };
    try {
      await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));
    } finally {
      browser.newContext = realNewContext;
    }

    expect(failures, 'the leaked session names itself here too')
      .toEqual([{ runId: 'run-A', sessionId: 'sess-1' }]);
  });

  it('tells the observer when the leaked session gets reaped', async () => {
    // "Billable until the provider times it out" leaves the operator without
    // the one number that decides what to do about it: whether this costs five
    // minutes or runs until somebody kills it by hand. The ceiling was read
    // from the provider and carried on the session, and then reached nothing —
    // parsed, typed, and used by no caller outside its own adapter test.
    //
    // Which is the same failure as a report that cannot be delivered: the fact
    // was captured and then not put anywhere a person would see it.
    const { provider } = fakeProvider();
    provider.createSession = async () => ({ id: 'sess-1', cdpUrl: 'ws://fake/cdp', expiresInMs: 300_000 });
    provider.endSession = async () => { throw new Error('release 503'); };

    const seen: Array<{ sessionId: string; expiresInMs?: number }> = [];
    const c = new RemoteBrowserController({
      provider,
      onReleaseFailed: (_runId, sessionId, _err, expiresInMs) => seen.push({ sessionId, expiresInMs }),
    });

    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));
    await c.endRun('run-A');

    expect(seen, 'the five minutes that explained the field incident')
      .toEqual([{ sessionId: 'sess-1', expiresInMs: 300_000 }]);
  });

  it('re-advertises the browser on every action, not only when it is created', async () => {
    // A browser is created ONCE per run, and this used to be the only moment it
    // was announced — so a client with no panel for this run never got another
    // chance at one. There is nothing on the client to retry with: the panel is
    // pure server state (`browserActive = browserView !== undefined`), so a view
    // entry that has gone stays gone for the life of the run, and the Stop
    // button and Take control go with it.
    //
    // Reported from the field: the panel appeared on the first browser action,
    // the person dismissed it, and every later action returned results with no
    // way left to watch or halt the page it had just driven.
    const { provider } = fakeProvider('https://view.example/session');
    const c = new RemoteBrowserController({ provider });
    const seen: Array<{ active: boolean; liveViewUrl?: string }> = [];
    c.onLiveViewFor('run-A', (info) => seen.push(info));

    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));
    expect(seen, 'announced when the browser is created').toHaveLength(1);

    // The SAME run acting again. One session throughout — `open()` returns the
    // one it already has — which is exactly why the announcement had to be
    // moved off the creation path to be made at all.
    await c.controller({ kind: 'click', selector: '#b' }, ctx('run-A', 'w1'));

    expect(seen, 'and again, so a client that lost the panel can get it back')
      .toHaveLength(2);
    expect(seen.at(-1), 'the same browser, still watchable')
      .toEqual({ active: true, liveViewUrl: 'https://view.example/session' });
  });

  it('does not let a throwing view listener fail the action it was announcing', async () => {
    // The re-announcement above is informational, and it sat directly in the
    // path of `open()`. A listener that threw — a transport that has gone away
    // is the ordinary case — propagated out, `act()` caught it as an action
    // failure, and every later action against a perfectly healthy browser was
    // skipped: the announcement took down the thing it was announcing.
    //
    // The fifth instance of that in this changeset, which is why the guard went
    // into `announceLiveView` itself rather than onto this call site. There are
    // four call sites; fixing the reported one would have left three.
    const { provider } = fakeProvider('https://view.example/session');
    const c = new RemoteBrowserController({ provider });
    c.onLiveViewFor('run-A', () => { throw new Error('the socket is gone'); });

    // `act` catches whatever escapes and reports it as a FAILED ACTION, so the
    // assertion has to be on `ok` — an outcome object is returned either way,
    // and a test that only checked for one would pass with the guard removed.
    const first = await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));
    expect(first.ok, 'the creation announcement cannot fail the action either').toBe(true);

    // The reuse path — the one the announcement was added to.
    const again = await c.controller({ kind: 'click', selector: '#b' }, ctx('run-A', 'w1'));
    expect(again.ok, 'and every later action against a healthy browser still runs').toBe(true);
  });

  it('still tears the session down when the view listener throws', async () => {
    // The worst of the four call sites, and not the one that was reported:
    // `disposeRun` announces `active: false` as its FIRST statement. A throwing
    // listener aborted teardown before the screencast was stopped, the context
    // closed, or the session handed back — so the report of a leak was skipped
    // by the very failure that caused one.
    const { provider, ended } = fakeProvider('https://view.example/session');
    const c = new RemoteBrowserController({ provider });
    c.onLiveViewFor('run-A', () => { throw new Error('the socket is gone'); });

    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));
    await expect(c.endRun('run-A')).resolves.toBeUndefined();

    expect(ended, 'the session is handed back, not leaked by its own farewell')
      .toEqual(['sess-1']);
  });
});

describe('two runs starting at the same moment', () => {
  it('cannot both allocate at a limit of one', async () => {
    // The sequential pool tests could never catch this: the cap was checked,
    // then four awaits ran (loadPlaywright, createSession, connectOverCDP, page
    // creation), and only then did the run enter the map. Two first-use calls
    // starting together both saw an empty map and both allocated — two billed
    // Steel sessions at maxSessions: 1, or two runs on one CDP page.
    //
    // The barrier is the point: createSession blocks until BOTH calls have
    // reached it, which is exactly the interleaving a sequential test cannot
    // produce.
    // Time-limited on purpose. A barrier that WAITS for two arrivals
    // deadlocks once the fix works, because the second call is now refused
    // before it ever reaches the provider — the first version of this test hung
    // for exactly that reason. Racing a short delay keeps it a barrier when
    // both arrive (the buggy shape) without requiring that they do.
    let reached = 0;
    let release!: () => void;
    const bothArrived = new Promise<void>((r) => { release = r; });
    const barrier = () => Promise.race([bothArrived, new Promise((r) => setTimeout(r, 50))]);

    const created: string[] = [];
    const provider = {
      name: 'barrier',
      isolatesSessions: true,
      async createSession() {
        created.push(`sess-${created.length + 1}`);
        if (++reached === 2) release();
        await barrier();
        return { id: `sess-${created.length}`, cdpUrl: 'ws://fake/cdp' };
      },
      async endSession() {},
    };

    const c = new RemoteBrowserController({ provider, maxSessions: 1 });
    const [a, b] = await Promise.all([
      c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1')),
      c.controller({ kind: 'click', selector: '#b' }, ctx('run-B', 'w2')),
    ]);

    // One succeeds, one is refused — and crucially only ONE session was ever
    // allocated, so the refusal happened before the provider was called.
    expect([a.ok, b.ok].filter(Boolean), 'exactly one run gets the browser').toHaveLength(1);
    expect(created, 'the loser must not have allocated a session').toHaveLength(1);
  }, 10_000);

  it('frees the reservation when opening fails', async () => {
    // A reservation that leaked would count against the cap forever and wedge
    // the deployment after a single transient provider error.
    let attempt = 0;
    const provider = {
      name: 'flaky',
      isolatesSessions: true,
      async createSession() {
        if (++attempt === 1) throw new Error('provider hiccup');
        return { id: 'sess-2', cdpUrl: 'ws://fake/cdp' };
      },
      async endSession() {},
    };

    const c = new RemoteBrowserController({ provider, maxSessions: 1 });
    const first = await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));
    expect(first.ok).toBe(false);

    const second = await c.controller({ kind: 'click', selector: '#b' }, ctx('run-B', 'w2'));
    expect(second.ok, 'the slot was given back').toBe(true);
  });
});

describe('a session mid-release still counts against the pool', () => {
  it('keeps a stopped run\'s slot reserved until the provider actually releases it', async () => {
    // `stopRun` deletes the run from `runs` and hands its session's release to
    // a fire-and-forget teardown. If the pool's admission check does not also
    // count that in-flight release, a second run can pass admission and call
    // `createSession` before the first run's session is actually given back —
    // at `maxSessions: 1` that is two live, billed sessions at once, which is
    // exactly what the cap exists to prevent.
    let releaseEnd!: () => void;
    const blockedEnd = new Promise<void>((r) => { releaseEnd = r; });
    // Resolved from inside `endSession`, so the test proceeds when the release
    // has actually started rather than when a sleep guesses it has.
    let releasing!: () => void;
    const releaseStarted = new Promise<void>((r) => { releasing = r; });
    const created: string[] = [];
    const ended: string[] = [];
    let n = 0;
    const provider = {
      name: 'slow-release',
      isolatesSessions: true,
      async createSession() {
        const id = `sess-${++n}`;
        created.push(id);
        return { id, cdpUrl: 'ws://fake/cdp' };
      },
      async endSession(id: string) {
        ended.push(id);
        releasing();
        await blockedEnd;
      },
    };

    const c = new RemoteBrowserController({ provider, maxSessions: 1 });
    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));
    c.stopRun('run-A');

    // A's fire-and-forget teardown has reached `endSession` and is blocked
    // there — well past the point where it deleted A from `runs`.
    await releaseStarted;
    expect(ended, 'A\'s release has started but not finished').toEqual(['sess-1']);

    const refused = await c.controller({ kind: 'click', selector: '#b' }, ctx('run-B', 'w2'));
    expect(refused.ok, 'B must not be admitted while A\'s release is still in flight').toBe(false);
    expect(created, 'and must never have reached the provider to prove it').toEqual(['sess-1']);

    releaseEnd();
    await new Promise((r) => setTimeout(r, 20));

    const out = await c.controller({ kind: 'click', selector: '#b' }, ctx('run-B', 'w2'));
    expect(out.ok, 'B proceeds once the slot is truly free').toBe(true);
    expect(created).toEqual(['sess-1', 'sess-2']);
  });
});

describe('Stop cancels the browser it is still waiting on', () => {
  it('aborts an in-flight session request rather than paying for it before giving it back', async () => {
    // `openReserved` used to hand the provider only the CASCADE run's
    // cancellation signal, never the per-run browser abort `stopRun` fires —
    // so a browser-only Stop pressed while `createSession` was in flight (a
    // real HTTP POST for Steel) went unheard: the request ran to completion
    // and allocated a session that was only released afterwards, by the
    // post-open revocation re-check. This provider blocks until ITS OWN
    // signal fires and never resolves otherwise, so the test only passes if
    // Stop actually reaches that signal — releasing the provider by hand
    // instead would prove nothing.
    let sawAbort = false;
    let entered!: () => void;
    // See `stalling()` below: waited on rather than slept past, because getting
    // here crosses loadPlaywright()'s dynamic import and a fixed sleep flakes.
    const reached = new Promise<void>((r) => { entered = r; });
    const cascadeSignal = new AbortController(); // present, but never fires
    const provider = {
      name: 'abortable',
      isolatesSessions: true,
      createSession(signal?: AbortSignal) {
        return new Promise<{ id: string; cdpUrl: string }>((_resolve, reject) => {
          signal?.addEventListener('abort', () => {
            sawAbort = true;
            reject(new Error('creation aborted'));
          });
          entered();
        });
      },
      async endSession() {},
    };

    const c = new RemoteBrowserController({ provider });
    const pending = c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1', cascadeSignal.signal));
    // Nothing else will ever settle it, so keep an unhandled rejection from
    // escaping if the assertions below fail.
    pending.catch(() => {});

    await reached;
    c.stopRun('run-A');

    // Raced rather than plainly awaited: without the fix this request is
    // uncancellable and `pending` never settles at all, and a suite timeout
    // five seconds later says only "timed out" — it does not say that Stop
    // failed to reach the signal, which is the actual property.
    const settled = await Promise.race([
      pending.then((r) => r, () => undefined),
      new Promise<'hung'>((r) => setTimeout(() => r('hung'), 250)),
    ]);

    expect(sawAbort, 'the signal handed to createSession must abort on Stop').toBe(true);
    expect(settled, 'Stop must end the wait, not leave the run hanging on a request it cannot cancel')
      .not.toBe('hung');
    expect((settled as { ok?: boolean } | undefined)?.ok ?? false).toBe(false);
  });
});

describe('the live view', () => {
  it('is handed to the owner as soon as the session exists', async () => {
    // Before the first action rather than after, or the user watches the
    // agent's opening move having missed it.
    const { provider } = fakeProvider('https://provider.test/live/abc');
    const seen: Array<[string, string | undefined]> = [];
    const c = new RemoteBrowserController({ provider, onLiveView: (r, u) => seen.push([r, u]) });

    await c.controller({ kind: 'click', selector: '#a' }, ctx('run', 'w1'));
    expect(seen[0]).toEqual(['run', 'https://provider.test/live/abc']);
  });

  it('is withdrawn when the run ends', async () => {
    const { provider } = fakeProvider('https://provider.test/live/abc');
    const seen: Array<[string, string | undefined]> = [];
    const c = new RemoteBrowserController({ provider, onLiveView: (r, u) => seen.push([r, u]) });
    await c.controller({ kind: 'click', selector: '#a' }, ctx('run', 'w1'));
    await c.endRun('run');
    expect(seen.at(-1)).toEqual(['run', undefined]);
  });

  it('reports its absence rather than inventing one', async () => {
    // The generic CDP endpoint has no live view. The caller has to know, so it
    // can tell the user this configuration cannot be watched.
    const { provider } = fakeProvider();
    const seen: Array<[string, string | undefined]> = [];
    const c = new RemoteBrowserController({ provider, onLiveView: (r, u) => seen.push([r, u]) });
    await c.controller({ kind: 'click', selector: '#a' }, ctx('run', 'w1'));
    expect(seen[0]).toEqual(['run', undefined]);
  });
});

// `maxSessions = 1` stops two runs sharing a page AT THE SAME TIME. It says
// nothing about the run that comes next, and on a shared endpoint the next run
// is usually a different person.
//
// Verified against a real `chromium --remote-debugging-port` before writing
// this: a second connection taking `contexts()[0].pages()[0]` landed on the
// first connection's page — same URL — and read back its localStorage value
// and its session cookie. The fake below models the mechanism that prevents
// that; the browser confirmed the mechanism is needed.
describe('a shared endpoint between two tenants', () => {
  it('drives a context of its own, not the one the endpoint already had', async () => {
    const { provider } = fakeProvider();          // isolatesSessions is falsy
    const c = new RemoteBrowserController({ provider });

    // A page nobody in this run should ever touch — the operator's own tab.
    const operatorPage = { ...page, calls: [] as string[], closed: false };
    const operatorContext = fakeContext(operatorPage as unknown as typeof page);
    browser.contexts = () => [operatorContext];

    const out = await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));

    expect(out.ok).toBe(true);
    expect(page.calls, 'the run drove its own page').toContain('click:#a');
    expect(operatorPage.calls, 'and never the endpoint\'s existing one').toEqual([]);
    expect(operatorContext.closed, 'the operator\'s context is not ours to close').toBe(false);
  });

  it('destroys that context when the run ends, taking its cookies with it', async () => {
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });

    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));
    expect(createdContexts, 'the run made itself a context').toHaveLength(1);
    expect(createdContexts[0]!.closed).toBe(false);

    await c.endRun('run-A');

    // Leaving it open is the leak: the endpoint keeps it, and it keeps the
    // storage and cookies this run wrote.
    expect(createdContexts[0]!.closed, 'closed on the way out').toBe(true);
    expect(defaultContext.closed, 'without touching the operator\'s').toBe(false);
  });

  it('gives the next tenant a different context from the last one', async () => {
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });

    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));
    await c.endRun('run-A');
    // The slot is free now — this is the sequential case the cap never covered.
    await c.controller({ kind: 'click', selector: '#b' }, ctx('run-B', 'w2'));

    expect(createdContexts).toHaveLength(2);
    expect(createdContexts[1], 'B is not handed A\'s context').not.toBe(createdContexts[0]);
    expect(createdContexts[0]!.closed, 'and A\'s is gone before B starts writing').toBe(true);
    expect(createdContexts[1]!.closed).toBe(false);
  });

  it('leaves a provider-owned session on the context its live view points at', async () => {
    // The opposite case, and it is not symmetry for its own sake: a provider
    // that isolates just made this browser for this run, and the live-view URL
    // shows its default context. A second context there would leave the user
    // watching an idle page while the agent worked out of sight.
    const { provider } = fakeProvider();
    (provider as { isolatesSessions: boolean }).isolatesSessions = true;
    const c = new RemoteBrowserController({ provider });

    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));

    expect(createdContexts, 'nothing to create — the session IS the context').toHaveLength(0);
    expect(page.calls).toContain('click:#a');

    await c.endRun('run-A');
    // endSession disposes the whole browser; closing its context by hand would
    // be reaching into something the provider owns.
    expect(defaultContext.closed).toBe(false);
  });
});

// The existing half-open tests fail `connectOverCDP()` itself, so they stop
// before any of this run's own state exists. The window that matters now is
// AFTER the connection: on a shared endpoint the browser outlives the run, so
// anything created and not cleaned up stays there.
describe('an open that fails after the run already owns something', () => {
  it('closes the context and the connection it had already made', async () => {
    const { provider, ended } = fakeProvider();          // non-isolating
    const c = new RemoteBrowserController({ provider });

    // newContext() succeeds; the page after it does not. `endSession` is a
    // no-op for this provider, so without an explicit teardown the context and
    // the CDP connection are simply abandoned on the operator's browser.
    const good = browser.newContext;
    browser.newContext = async () => {
      const ctxt = await good();
      ctxt.newPage = async () => { throw new Error('target closed'); };
      return ctxt;
    };

    try {
      const out = await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));
      expect(out.ok).toBe(false);
    } finally {
      browser.newContext = good;
    }

    expect(createdContexts, 'the context was created').toHaveLength(1);
    expect(createdContexts[0]!.closed, 'and not left on the endpoint').toBe(true);
    expect(browser.closed, 'the connection is dropped too').toBe(true);
    expect(ended, 'and the provider is still told, in case it owns anything').toEqual(['sess-1']);
  });

  it('does not wedge the pool after the failure', async () => {
    // A leaked reservation would cost the deployment its only session.
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });

    const good = browser.newContext;
    browser.newContext = async () => {
      const ctxt = await good();
      ctxt.newPage = async () => { throw new Error('target closed'); };
      return ctxt;
    };
    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));
    browser.newContext = good;

    const next = await c.controller({ kind: 'click', selector: '#b' }, ctx('run-B', 'w2'));
    expect(next.ok, 'the slot came back').toBe(true);
  });
});

// "The page changed while this action was waiting" has to mean the page, not
// something inside it. Playwright emits `framenavigated` for EVERY frame, and
// the handler that decides this used to count them all.
describe('an iframe navigating is not the page changing', () => {
  it('runs a queued action that only an ad slot moved under', async () => {
    // Deliberately the same shape as "refuses a queued action whose page
    // changed while it waited" above, because the generation is captured at
    // ENTRY: a frame navigating before the action starts is counted into the
    // plan and cannot disagree with it. The bug only shows while an action
    // WAITS — and waiting is ordinary here, for the lease or for a session
    // Steel can take a minute to create. An ad or chat widget re-navigating on
    // its own timer during that window is ordinary too, on exactly the sites
    // this feature gets pointed at.
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await c.controller({ kind: 'click', selector: '#a' }, ctx('run', 'w1'));

    const queued = c.controller({ kind: 'click', selector: '#buy' }, ctx('run', 'w2'));
    await new Promise((r) => setTimeout(r, 20));
    page.navigateSubframe();
    page.navigateSubframe();
    c.actorEnded('w1');

    const out = await queued;
    expect(out.ok, 'a sub-frame moving must not invalidate the plan').toBe(true);
    expect(page.calls).toContain('click:#buy');
  });
});

// A run that is still OPENING has a signal but no browser yet, and the paths
// that end a run looked only at the browsers. `stopRun` was fixed for this in
// an earlier round; `endRun` and `dispose` had the same hole.
describe('ending a run whose browser has not arrived yet', () => {
  /** A provider whose createSession only settles when its signal fires. */
  function stalling() {
    const created: string[] = [];
    let sawAbort = false;
    let entered!: () => void;
    /**
     * Resolves once the open has genuinely reached the provider AND registered
     * its abort listener.
     *
     * A fixed `setTimeout` used to stand in for this, and it flaked: getting
     * here goes through `loadPlaywright()`'s dynamic import, which on a loaded
     * machine takes longer than any sleep short enough to be worth writing. The
     * test then ended a run that had not started opening yet and saw no abort —
     * a red suite reporting a bug that was not there. Waiting for the condition
     * itself cannot guess wrong.
     */
    const reached = new Promise<void>((r) => { entered = r; });
    const provider = {
      name: 'stalling',
      isolatesSessions: true,
      createSession(signal?: AbortSignal) {
        created.push(`sess-${created.length + 1}`);
        return new Promise<{ id: string; cdpUrl: string }>((_res, rej) => {
          signal?.addEventListener('abort', () => { sawAbort = true; rej(new Error('aborted')); });
          // After the listener, never before: the test proceeds to fire the
          // abort the moment this resolves.
          entered();
        });
      },
      async endSession() {},
    };
    return { provider, created, sawAbort: () => sawAbort, reached };
  }

  it('stops the open instead of letting it finish unattended', async () => {
    const { provider, sawAbort, reached } = stalling();
    const c = new RemoteBrowserController({ provider });
    const pending = c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));
    pending.catch(() => {});
    await reached;

    await c.endRun('run-A');

    // Without this the open ran to completion on a run nothing was tracking
    // any more — no endRun would ever come for the session it allocated.
    expect(sawAbort(), 'endRun must reach a run that is still opening').toBe(true);
    const out = await Promise.race([
      pending,
      new Promise<'hung'>((r) => setTimeout(() => r('hung'), 250)),
    ]);
    expect(out, 'and the caller is not left waiting on it').not.toBe('hung');
  });

  it('disposes a deployment whose only run has not opened yet', async () => {
    // `dispose` is what a provider or credential change calls. It enumerated
    // open browsers only, so a session about to be allocated with the
    // credential being retired was invisible to it.
    const { provider, sawAbort, reached } = stalling();
    const c = new RemoteBrowserController({ provider });
    const pending = c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));
    pending.catch(() => {});
    await reached;

    await c.dispose();

    expect(sawAbort(), 'dispose must reach a run that is still opening').toBe(true);
  });
});

// Two hardening properties. Neither has a live trigger today; both pick the
// safe side of a failure that would otherwise cross a tenant boundary or hold
// a socket closure for the life of the process.
describe('the controller owns every scrap of a run\'s state', () => {
  it('refuses an action that cannot say which run it belongs to', async () => {
    // `sessionId` is a required string on the tool contract, so this should be
    // unreachable. The old fallback defaulted it to a shared 'unknown' bucket,
    // which on a deployment-wide controller means two tenants sharing a lease,
    // a browser and — on a non-isolating CDP endpoint — one page.
    const { provider, created } = fakeProvider();
    const c = new RemoteBrowserController({ provider });

    const out = await c.controller(
      { kind: 'click', selector: '#a' },
      { sessionId: '', actorId: 'w1' } as never,
    );

    expect(out.ok).toBe(false);
    expect(created, 'and no session was allocated for an unattributable call').toEqual([]);
  });

  it('drops a finished run\'s live-view listener without being asked twice', async () => {
    // The listener closes over the embedder's socket. The caller does remove
    // it today, but the controller cleans up everything else about a finished
    // run, and an embedder that threw between endRun and offLiveViewFor would
    // keep one closure per run forever.
    const { provider } = fakeProvider('https://provider.test/live/abc');
    const c = new RemoteBrowserController({ provider });

    const seen: Array<boolean> = [];
    c.onLiveViewFor('run-A', (info) => seen.push(info.active));
    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));
    await c.endRun('run-A');

    // The teardown's own "browser gone" announcement must still have arrived —
    // dropping the listener any earlier would take the panel down by silence
    // rather than by saying so.
    expect(seen, 'attached, then explicitly released').toEqual([true, false]);

    // Nothing further can reach it: a later announcement for a re-used run id
    // must not fire the old run's callback.
    seen.length = 0;
    await c.controller({ kind: 'click', selector: '#b' }, ctx('run-A', 'w2'));
    expect(seen, 'the finished run\'s listener is gone').toEqual([]);
  });
});

// Owning the pixel stream is what gives every provider a live view — a bare
// CDP endpoint has no viewer URL at all, so today that configuration ships a
// Stop button and a banner apologising that it cannot be watched.
describe('watching a run\'s browser', () => {
  it('streams nothing until somebody actually asks', async () => {
    // The reason this is a method rather than something open() does. An
    // unwatched run would otherwise pay to encode frames nobody sees, on every
    // run — and on a metered provider, pay to ship them too.
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));

    expect(cdp.sent, 'a browser that nobody is watching encodes nothing').toEqual([]);

    await c.startWatching('run-A', () => {});
    expect(cdp.sent).toContain('Page.startScreencast');
  });

  it('hands each frame on, then acknowledges it', async () => {
    // The ack IS the flow control: Chrome sends the next frame only once the
    // last is acknowledged. Acking before delivery would turn that into a
    // firehose bounded by nothing; never acking stops the stream dead.
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));

    const seen: string[] = [];
    await c.startWatching('run-A', (f) => {
      seen.push(f.data);
      cdp.order.push(`deliver:${f.data}`);
    });

    // The attach frame is real and arrives first — a started screencast draws
    // at once — but this test is about the ack ORDER, so it starts from a clean
    // record rather than pretending the stream was silent.
    cdp.order.length = 0;
    seen.length = 0;
    cdp.pushFrame(1, 'FRAME-ONE');
    cdp.pushFrame(2, 'FRAME-TWO');

    expect(seen).toEqual(['FRAME-ONE', 'FRAME-TWO']);
    // Delivery before its own ack, for each frame in turn.
    expect(cdp.order).toEqual([
      'deliver:FRAME-ONE', 'ack:1',
      'deliver:FRAME-TWO', 'ack:2',
    ]);
  });

  it('acks Chrome even when the frame consumer throws, and keeps streaming', async () => {
    // The fifth embedder callback, missed when the other four were swept into
    // one rule — and the one with the worst failure. Chrome sends the next
    // frame only once the previous is ACKED, and a synchronous throw here left
    // the CDP handler before the ack: one bad frame from one consumer would
    // darken the live view for the rest of the run, which is exactly the
    // never-ack failure the ack-ordering test above exists to prevent, reached
    // from the other side.
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));

    const seen: string[] = [];
    await c.startWatching('run-A', (f) => {
      seen.push(f.data);
      throw new Error('the viewer transport is down');
    });

    cdp.order.length = 0;
    seen.length = 0;
    expect(() => cdp.pushFrame(1, 'FRAME-ONE')).not.toThrow();
    expect(cdp.order, 'Chrome was told to send the next one').toEqual(['ack:1']);

    // And it does: the stream is still alive for the frame after the failure.
    cdp.pushFrame(2, 'FRAME-TWO');
    expect(seen, 'a failing consumer costs its own frame and nothing else').toEqual(['FRAME-ONE', 'FRAME-TWO']);
    expect(cdp.order).toEqual(['ack:1', 'ack:2']);
  });

  it('keeps an async frame consumer\'s rejection off the process', async () => {
    // The other shape, and one the `void` signature used to accept silently: an
    // `async` consumer does not throw, it returns a rejected promise that no
    // `try` around an un-awaited call can see.
    const escaped: unknown[] = [];
    const onUnhandled = (reason: unknown) => { escaped.push(reason); };
    process.on('unhandledRejection', onUnhandled);
    try {
      const { provider } = fakeProvider();
      const c = new RemoteBrowserController({ provider });
      await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));
      await c.startWatching('run-A', async () => { throw new Error('the viewer transport is down'); });

      cdp.order.length = 0;
      cdp.pushFrame(1, 'FRAME-ONE');
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(escaped, 'the consumer failing stays the consumer\'s problem').toEqual([]);
      expect(cdp.order, 'and Chrome is still being acked').toEqual(['ack:1']);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('reports the remote viewport, so a canvas need not guess', async () => {
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));

    let got: { width: number; height: number } | undefined;
    await c.startWatching('run-A', (f) => { got = { width: f.width, height: f.height }; });
    cdp.pushFrame(1);

    expect(got).toEqual({ width: 1280, height: 800 });
  });

  it('stops paying for frames the moment nobody is watching', async () => {
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));
    await c.startWatching('run-A', () => {});

    await c.stopWatching('run-A');

    expect(cdp.sent).toContain('Page.stopScreencast');
    expect(cdp.detached, 'and the session goes with it').toBe(true);
  });

  it('tears the stream down when the run ends, without being asked', async () => {
    // A screencast left attached keeps Chrome encoding for a run that is over,
    // into a session about to be detached underneath it.
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));
    await c.startWatching('run-A', () => {});

    await c.endRun('run-A');

    expect(cdp.sent).toContain('Page.stopScreencast');
    expect(cdp.detached).toBe(true);
  });

  it('refuses to promise a stream it cannot deliver', async () => {
    // A run with no browser has nothing to show. Saying so lets the caller
    // avoid telling a viewer to expect frames that will never come.
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });

    expect(await c.startWatching('never-opened', () => {})).toBe(false);

    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));
    expect(await c.startWatching('run-A', () => {}), 'the first watcher attaches').toBe(true);
    // The answer is "is this page streaming", not "did you cause it to". They
    // used to share `false`, which told a reconnecting client that a stream it
    // was in fact receiving did not exist.
    expect(await c.startWatching('run-A', () => {}), 'and so is the second').toBe(true);
  });

  it('leaves nothing attached when the stream will not start', async () => {
    // The page went away between opening the session and starting the stream.
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));

    const good = cdp.send;
    cdp.send = async (method: string) => {
      if (method === 'Page.startScreencast') throw new Error('target closed');
      return good.call(cdp, method);
    };

    expect(await c.startWatching('run-A', () => {})).toBe(false);
    expect(cdp.detached, 'the half-open session is not left behind').toBe(true);

    // And the run can still be watched later, rather than being wedged as
    // "already watching" by the attempt that failed.
    cdp.send = good;
    expect(await c.startWatching('run-A', () => {})).toBe(true);
  });
});

// The other half of watching. A person who can see the page but cannot touch it
// is stuck the moment the agent hits a login, a captcha, or a consent dialog
// only they can answer — and the alternative the provider offers, an interactive
// viewer, is a SECOND controller racing the agent on the same page.
describe('handing the browser to the person watching', () => {
  /** Open a run's browser, start its stream, and report one frame. */
  async function watched(c: InstanceType<typeof RemoteBrowserController>, runId = 'run-A') {
    await c.controller({ kind: 'click', selector: '#a' }, ctx(runId, 'w1'));
    let gen: number | undefined;
    await c.startWatching(runId, (f) => { gen = f.generation; });
    // The viewport is only ever learned from a frame, so a takeover test that
    // never delivers one is testing a page nobody has seen.
    cdp.pushFrame(1);
    // And the viewer confirming it HAS that picture, which is what hiding the
    // page is gated on. Frames go out lossy, so dispatching one establishes
    // nothing; a setup that skipped this would be modelling a client whose
    // frame was dropped, which is a different test and there is one below.
    if (gen !== undefined) c.frameSeen(runId, gen);
  }

  it('refuses the agent outright once a person has taken over', async () => {
    // Refused, not queued. A worker parked behind a person acts the moment they
    // look away — minutes later, on a page they have since changed.
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await watched(c);
    c.actorEnded('w1');

    expect(await c.takeOver('run-A')).toEqual({ ok: true });

    const out = await c.controller({ kind: 'click', selector: '#b' }, ctx('run-A', 'w2'));
    expect(out.ok).toBe(false);
    expect(out.detail).toMatch(/taken control/i);
    expect(page.calls, 'and it never reached the page').not.toContain('click:#b');
  });

  it('waits for the action already in flight before saying you have control', async () => {
    // The substance of the handoff. Playwright cannot be interrupted mid-call —
    // `click` waits for its element and then clicks — so a takeover that
    // returned immediately would put the person on a page an action was still
    // about to change.
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await watched(c);

    let finishClick = () => {};
    page.click = async (selector: string, opts?: { trial?: boolean }) => {
      if (opts?.trial) return;
      page.calls.push(`click:${selector}`);
      await new Promise<void>((r) => { finishClick = r; });
    };
    const acting = c.controller({ kind: 'click', selector: '#slow' }, ctx('run-A', 'w1'));
    await new Promise((r) => setTimeout(r, 20));

    let granted = false;
    const handoff = c.takeOver('run-A').then((r) => { granted = r.ok; return r; });
    await new Promise((r) => setTimeout(r, 50));
    expect(granted, 'not while the agent is still inside the page').toBe(false);

    finishClick();
    await acting;
    expect((await handoff).ok).toBe(true);
  });

  it('does not let a retry granted before the takeover act after it', async () => {
    // The lease is RE-ENTRANT for its holder — that is what makes a sequence of
    // actions a sequence — so a retry from the actor that already holds it is
    // granted instantly, whatever is queued behind it. If a takeover is ahead
    // of that retry in the slot queue, the takeover changes the holder to the
    // person and then hands the slot straight on to the retry, which is still
    // carrying a grant that was true when it was issued and is not any more.
    //
    // Before the slot was a queue this was a race the poll usually lost. Now
    // the handoff is direct, so without a re-check it is not a race at all: the
    // agent walks into `open()` and changes a page the user has just been told
    // is theirs.
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await watched(c);

    let finishClick = () => {};
    const realClick = page.click;
    page.click = async (selector: string) => {
      page.calls.push(`click:${selector}`);
      await new Promise<void>((r) => { finishClick = r; });
    };
    const acting = c.controller({ kind: 'click', selector: '#slow' }, ctx('run-A', 'w1'));
    await new Promise((r) => setTimeout(r, 20));

    // ORDER IS THE TEST. The takeover queues for the slot first; the retry —
    // same actor, so granted the lease on the spot — queues behind it.
    const handoff = c.takeOver('run-A');
    await new Promise((r) => setTimeout(r, 20));
    const retry = c.controller({ kind: 'click', selector: '#retry' }, ctx('run-A', 'w1'));
    await new Promise((r) => setTimeout(r, 20));

    finishClick();
    // Restored so that a retry which WRONGLY proceeds runs to completion and
    // fails the assertion below, rather than parking in the gate and failing as
    // a timeout — which says only that something hung, not what was wrong.
    page.click = realClick;
    expect((await acting).ok, 'the action already in flight still finishes').toBe(true);
    expect((await handoff).ok, 'and the person is given control').toBe(true);

    const out = await retry;
    expect(out.ok, 'the agent does not act after control was handed to the person').toBe(false);
    expect(out.detail).toMatch(/taken control/i);
    expect(page.calls, 'and it never reached the page').not.toContain('click:#retry');
  });

  it('bounds accepted human input without expiring the inputs already in line', async () => {
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await watched(c);
    c.actorEnded('w1');
    await c.takeOver('run-A');

    const blocked = deferred();
    const entered = deferred();
    const good = cdp.send;
    let first = true;
    cdp.send = async (method: string, params?: Record<string, unknown>) => {
      if (method === 'Input.insertText' && first) {
        first = false;
        entered.resolve();
        await blocked.promise;
      }
      return good.call(cdp, method, params);
    };

    const head = c.input('run-A', { kind: 'text', text: '0' });
    await entered.promise;
    // 64 may wait losslessly; anything beyond the finite admission bound is
    // refused immediately rather than retaining promises forever behind a
    // stalled endpoint.
    const tail = Array.from({ length: 70 }, (_, i) =>
      c.input('run-A', { kind: 'text', text: String((i + 1) % 10) }));
    const overflow = await Promise.race([
      tail.at(-1)!,
      new Promise<'hung'>((r) => setTimeout(() => r('hung'), 100)),
    ]);
    expect(overflow, 'queue overflow is refused rather than retained').not.toBe('hung');
    expect((overflow as { ok: boolean }).ok).toBe(false);
    expect((overflow as { detail?: string }).detail).toMatch(/too many browser inputs/i);

    blocked.resolve();
    const results = await Promise.all([head, ...tail]);
    expect(results.filter((r) => r.ok), 'active input plus the 64 admitted waiters all drain').toHaveLength(65);
    expect(results.filter((r) => !r.ok), 'only overflow is refused').toHaveLength(6);
    cdp.send = good;
  });

  it('moves control and the screencast to a page opened by the human click', async () => {
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    cdpPerAttach = true;
    await watched(c);
    c.actorEnded('w1');
    await c.takeOver('run-A');

    const openerCdp = cdp;
    const popup = {
      ...page,
      closed: false,
      currentUrl: 'https://login.test/popup',
      navHandlers: [] as Array<(frame: unknown) => void>,
      loadHandlers: [] as Array<() => void>,
      calls: [] as string[],
      closeCount: 0,
      keyboard: { press: async (k: string) => { popup.calls.push(`key:${k}`); } },
      context() { return pageContext; },
    };
    const send = openerCdp.send;
    let opened = false;
    openerCdp.send = async (method: string, params?: Record<string, unknown>) => {
      const out = await send.call(openerCdp, method, params);
      if (!opened && method === 'Input.dispatchMouseEvent' && params?.['type'] === 'mouseReleased') {
        opened = true;
        defaultContext.pageList.push(popup as typeof page);
      }
      return out;
    };

    expect((await c.input('run-A', { kind: 'click', x: 0.5, y: 0.5 })).ok).toBe(true);
    expect(openerCdp.detached, 'the opener stream is no longer the controlled view').toBe(true);
    expect(cdp, 'a new physical stream was attached to the popup').not.toBe(openerCdp);

    // The hold stays with the person, and subsequent human CDP input goes to
    // the replacement session rather than the opener.
    expect(c.humanHolds('run-A')).toBe(true);
    expect((await c.input('run-A', { kind: 'text', text: 'otp' })).ok).toBe(true);
    expect(cdp.calls.filter((x) => x.method === 'Input.insertText').map((x) => x.params?.['text']))
      .toContain('otp');
    expect(openerCdp.calls.filter((x) => x.method === 'Input.insertText').map((x) => x.params?.['text']))
      .not.toContain('otp');

    // And once control is returned, the agent works on that same popup.
    expect(c.handBack('run-A')).toBe(true);
    const agent = await c.controller({ kind: 'click', selector: '#continue' }, ctx('run-A', 'w2'));
    expect(agent.ok).toBe(true);
    expect(popup.calls).toContain('click:#continue');
    expect(page.calls).not.toContain('click:#continue');
  });

  it('places a click on the page it was clicked on', async () => {
    // The client sends a fraction of the picture; only this side knows the
    // viewport that picture was scaled down from.
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await watched(c);
    c.actorEnded('w1');
    await c.takeOver('run-A');

    expect(await c.input('run-A', { kind: 'click', x: 0.5, y: 0.25 })).toEqual({ ok: true });

    const mouse = cdp.calls.filter((call) => call.method === 'Input.dispatchMouseEvent');
    // Half of 1280, a quarter of 800 — the viewport the frame reported.
    expect(mouse.map((m) => [m.params?.['type'], m.params?.['x'], m.params?.['y']])).toEqual([
      ['mouseMoved', 640, 200],
      ['mousePressed', 640, 200],
      ['mouseReleased', 640, 200],
    ]);
  });

  it('maps into the page\'s space, not the picture\'s', async () => {
    // The identity case cannot tell these apart: `deviceWidth/Height` are the
    // DEVICE SCREEN in DIP, while `Input.dispatchMouseEvent` wants the main
    // frame's viewport in CSS pixels. Here a 1280x900 screen shows a 1024x600
    // page, and `offsetTop` is non-zero to prove it is NOT subtracted — the
    // screencast frame is the page render, so a fraction of that image is
    // already a fraction of the page.
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));
    cdp.layout = { clientWidth: 1024, clientHeight: 600 };
    await c.startWatching('run-A', () => {});
    cdp.pushFrame(1, 'JPEG', { deviceWidth: 1280, deviceHeight: 900, offsetTop: 100 });
    c.actorEnded('w1');
    await c.takeOver('run-A');

    // The middle of the picture is the middle of the page.
    await c.input('run-A', { kind: 'click', x: 0.5, y: 0.5 });
    const middle = cdp.calls.find((call) => call.params?.['type'] === 'mousePressed');
    expect([middle?.params?.['x'], middle?.params?.['y']], 'the viewport\'s centre, in its own pixels')
      .toEqual([512, 300]);

    // And the very top of the picture is the very top of the page, not a
    // rejected click in a gutter that this frame does not contain.
    expect((await c.input('run-A', { kind: 'click', x: 0, y: 0 })).ok).toBe(true);
    const top = cdp.calls.filter((call) => call.params?.['type'] === 'mousePressed').at(-1);
    expect([top?.params?.['x'], top?.params?.['y']]).toEqual([0, 0]);
  });

  it('re-measures the page whenever it has been repainted', async () => {
    // The signal has to be broader than the screencast metadata. Resizing the
    // window on one monitor changes the CSS viewport while `deviceWidth`,
    // `deviceHeight` and `offsetTop` all hold still — so a cache keyed on those
    // looked correct only because the test that exercised it moved both at once.
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));
    await c.startWatching('run-A', () => {});
    cdp.pushFrame(1);
    c.actorEnded('w1');
    await c.takeOver('run-A');

    await c.input('run-A', { kind: 'click', x: 1, y: 1 });
    const first = cdp.calls.filter((call) => call.params?.['type'] === 'mousePressed').at(-1);
    expect([first?.params?.['x'], first?.params?.['y']]).toEqual([1280, 800]);

    // The window was resized. The device screen did not move.
    cdp.layout = { clientWidth: 640, clientHeight: 480 };
    cdp.pushFrame(2, 'JPEG', { deviceWidth: 1280, deviceHeight: 800, offsetTop: 0 });

    await c.input('run-A', { kind: 'click', x: 1, y: 1 });
    const second = cdp.calls.filter((call) => call.params?.['type'] === 'mousePressed').at(-1);
    expect([second?.params?.['x'], second?.params?.['y']], 'the new viewport, not the old one')
      .toEqual([640, 480]);
  });

  it('refuses to place a click it could not re-measure for', async () => {
    // Once the measurement is known stale, falling back to it is how a click
    // lands on whatever moved into that position after a resize. A refused
    // click is recoverable; a misplaced one is not.
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));
    await c.startWatching('run-A', () => {});
    cdp.pushFrame(1);
    c.actorEnded('w1');
    await c.takeOver('run-A');
    await c.input('run-A', { kind: 'click', x: 0.5, y: 0.5 });

    // A fresh frame invalidates the measurement, and the page then refuses to
    // be measured.
    cdp.pushFrame(2);
    const good = cdp.send;
    cdp.send = async (method: string, params?: Record<string, unknown>) => {
      if (method === 'Page.getLayoutMetrics') throw new Error('target closed');
      return good.call(cdp, method, params);
    };

    const before = cdp.calls.filter((call) => call.params?.['type'] === 'mousePressed').length;
    const out = await c.input('run-A', { kind: 'click', x: 0.5, y: 0.5 });
    expect(out.ok).toBe(false);
    expect(out.detail).toMatch(/not been measured/i);
    expect(
      cdp.calls.filter((call) => call.params?.['type'] === 'mousePressed'),
      'and nothing was clicked on a guess',
    ).toHaveLength(before);
    cdp.send = good;
  });

  it('refuses rather than read device pixels as CSS pixels', async () => {
    // CDP's legacy `visualViewport` is documented as deprecated and in DEVICE
    // pixels; `cssVisualViewport` is the CSS-pixel replacement, and CSS pixels
    // are what `Input.dispatchMouseEvent` takes. Reading one as the other
    // reintroduces the wrong-coordinate bug at any device scale but 1 — on
    // precisely the old Chrome a fallback would be there to help. Converting
    // would need a scale valid for someone else's build; refusing is a fact
    // about ours.
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));
    cdp.legacyOnly = true;
    await c.startWatching('run-A', () => {});
    cdp.pushFrame(1);
    c.actorEnded('w1');
    await c.takeOver('run-A');

    const out = await c.input('run-A', { kind: 'click', x: 0.5, y: 0.5 });
    expect(out.ok).toBe(false);
    expect(out.detail).toMatch(/not been measured/i);
    expect(cdp.sent, 'nothing was clicked in the wrong units').not.toContain('Input.dispatchMouseEvent');
  });

  it('keeps a click inside the picture it claims to come from', async () => {
    // Coordinates arrive from a client. Out-of-range ones would otherwise be
    // dispatched at negative or off-screen positions.
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await watched(c);
    c.actorEnded('w1');
    await c.takeOver('run-A');

    await c.input('run-A', { kind: 'click', x: 4, y: -2 });

    const pressed = cdp.calls.find((call) => call.params?.['type'] === 'mousePressed');
    expect([pressed?.params?.['x'], pressed?.params?.['y']]).toEqual([1280, 0]);
  });

  it('types text in one piece and sends only keys that are commands', async () => {
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await watched(c);
    c.actorEnded('w1');
    await c.takeOver('run-A');

    expect(await c.input('run-A', { kind: 'text', text: 'hunter2' })).toEqual({ ok: true });
    expect(await c.input('run-A', { kind: 'key', key: 'Enter' })).toEqual({ ok: true });

    const refused = await c.input('run-A', { kind: 'key', key: 'F12' });
    expect(refused.ok, 'the key list is an allowlist, not a passthrough').toBe(false);

    expect(cdp.calls.filter((call) => call.method === 'Input.insertText').map((m) => m.params?.['text']))
      .toEqual(['hunter2']);
    expect(cdp.calls.filter((call) => call.method === 'Input.dispatchKeyEvent')
      .map((m) => [m.params?.['type'], m.params?.['windowsVirtualKeyCode']]))
      .toEqual([['keyDown', 13], ['keyUp', 13]]);
  });

  it('refuses a kind it does not know instead of clicking', async () => {
    // A mutation boundary reached from a socket. The old chain of ifs ended in
    // the click branch, so a version-skewed or malformed event — `drag`, or a
    // kind with no coordinates at all — pressed the mouse on a real page, at
    // the top-left corner when the coordinates were missing.
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await watched(c);
    c.actorEnded('w1');
    await c.takeOver('run-A');

    const out = await c.input('run-A', { kind: 'drag', x: 0.5, y: 0.5 } as never);
    expect(out.ok).toBe(false);
    expect(out.detail).toMatch(/not something that can be done/i);

    // A KNOWN kind with missing or malformed required fields is just as
    // malformed. An earlier version of this test asserted the opposite — that
    // a click with no coordinates was "still a click" — which codified the bug
    // rather than catching it: the coordinates were coerced to 0 and the mouse
    // was pressed at the top-left corner of a real page.
    for (const bad of [
      { kind: 'click' },
      { kind: 'click', x: 0.5 },
      { kind: 'move', x: 'left', y: 0.5 },
      { kind: 'click', x: Number.NaN, y: 0.5 },
      { kind: 'scroll', x: 0.5, y: 0.5 },
      // The same rule for the fields of the other kinds: a number where text
      // belongs would have typed "123" into the page, and a non-finite click
      // count reached CDP as `clickCount: NaN`.
      { kind: 'text', text: 123 },
      { kind: 'key' },
      { kind: 'click', x: 0.5, y: 0.5, clicks: 'lots' },
      // Present-but-invalid is not the same as absent: this used to fall
      // through to a real left click nobody asked for.
      { kind: 'click', x: 0.5, y: 0.5, button: 'primary' },
      // Inherited properties are not allowlist entries. `KEYS['__proto__']` is
      // Object.prototype and truthy; `'toString' in BUTTONS` is true and hands
      // back a function. An allowlist that answers for keys nobody put in it
      // is not an allowlist.
      { kind: 'key', key: '__proto__' },
      { kind: 'key', key: 'constructor' },
      { kind: 'click', x: 0.5, y: 0.5, button: 'toString' },
    ]) {
      const refused = await c.input('run-A', bad as never);
      expect(refused.ok, `${JSON.stringify(bad)} must not reach the page`).toBe(false);
    }

    expect(
      cdp.sent.filter((m) => m === 'Input.dispatchMouseEvent'),
      'not one of them touched the mouse',
    ).toHaveLength(0);
    expect(cdp.sent, 'and nothing was typed either').not.toContain('Input.insertText');

    // And the well-formed one still works, so this is a gate rather than a wall.
    expect((await c.input('run-A', { kind: 'click', x: 0.5, y: 0.5 })).ok).toBe(true);
    expect(
      cdp.calls.filter((call) => call.params?.['type'] === 'mousePressed'),
      'exactly one press, from the only valid click',
    ).toHaveLength(1);
  });

  it('refuses input from someone who has not taken control', async () => {
    // Per event, not per session: a socket that was allowed to click once is
    // not thereby allowed to click for the rest of the run.
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await watched(c);
    c.actorEnded('w1');

    const out = await c.input('run-A', { kind: 'click', x: 0.5, y: 0.5 });
    expect(out.ok).toBe(false);
    expect(out.detail).toMatch(/take control/i);
    expect(cdp.sent).not.toContain('Input.dispatchMouseEvent');
  });

  it('stops accepting input the moment the run is stopped', async () => {
    // Stop takes the browser away from EVERYONE, the person included. It is
    // the same kill switch it always was, and a takeover must not turn it into
    // one that only stops the agent.
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await watched(c);
    c.actorEnded('w1');
    await c.takeOver('run-A');

    c.stopRun('run-A');
    expect(c.humanHolds('run-A'), 'the hold goes with the run').toBe(false);

    const out = await c.input('run-A', { kind: 'click', x: 0.5, y: 0.5 });
    expect(out.ok).toBe(false);
    expect(cdp.sent).not.toContain('Input.dispatchMouseEvent');
  });

  it('will not drive a browser nobody is watching', async () => {
    // Input you cannot see the result of is not a takeover.
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await watched(c);
    c.actorEnded('w1');
    await c.takeOver('run-A');
    await c.stopWatching('run-A');

    const out = await c.input('run-A', { kind: 'click', x: 0.5, y: 0.5 });
    expect(out.ok).toBe(false);
    expect(out.detail).toMatch(/streaming/i);
  });

  it('does not let the agent start on top of a click still going in', async () => {
    // Handback is where the two sides are closest to touching. The person's
    // click is dispatched over CDP and awaited; if the hold can be released
    // while that is in flight, the agent acquires and acts on top of it —
    // exactly the concurrent control a takeover exists to prevent.
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await watched(c);
    c.actorEnded('w1');
    await c.takeOver('run-A');

    // Hold the person's dispatch open inside CDP.
    const gate = deferred();
    const realSend = cdp.send;
    cdp.send = async (method: string, params?: Record<string, unknown>) => {
      if (method === 'Input.dispatchMouseEvent' && params?.['type'] === 'mousePressed') await gate.promise;
      return realSend.call(cdp, method, params);
    };

    const clicking = c.input('run-A', { kind: 'click', x: 0.5, y: 0.5 });
    await new Promise((r) => setTimeout(r, 20));

    // The person lets go while their click is still landing.
    expect(c.handBack('run-A'), 'not while their event is in flight').toBe(false);

    let agentActed = false;
    const agent = c.controller({ kind: 'click', selector: '#agent' }, ctx('run-A', 'w2'))
      .then((r) => { agentActed = r.ok; return r; });
    await new Promise((r) => setTimeout(r, 30));
    expect(agentActed, 'and the agent is not in the page yet').toBe(false);
    expect(page.calls, 'nothing of the agent\'s has touched it').not.toContain('click:#agent');

    gate.resolve();
    cdp.send = realSend;
    expect((await clicking).ok).toBe(true);
    await agent;
  });

  it('gives the agent the browser back when the person is done', async () => {
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await watched(c);
    c.actorEnded('w1');
    await c.takeOver('run-A');

    expect(c.handBack('run-A')).toBe(true);
    expect(c.handBack('run-A'), 'and a second click is not a second handback').toBe(false);

    const out = await c.controller({ kind: 'click', selector: '#b' }, ctx('run-A', 'w2'));
    expect(out.ok).toBe(true);
    expect(page.calls).toContain('click:#b');
  });

  it('suspends the picture without giving up control', async () => {
    // Signing in: the password is dots, but the manager's dropdown, a one-time
    // code and the page afterwards are not.
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await watched(c);
    c.actorEnded('w1');
    await c.takeOver('run-A');

    expect(await c.setCapture('run-A', false)).toBe(false);
    expect(cdp.sent).toContain('Page.stopScreencast');
    expect(cdp.detached, 'the session stays, or the input channel would go with it').toBe(false);

    // Still theirs, and still able to type into the page they cannot see.
    expect(await c.input('run-A', { kind: 'text', text: 'hunter2' })).toEqual({ ok: true });

    expect(await c.setCapture('run-A', true)).toBe(true);
    expect(cdp.sent.filter((m) => m === 'Page.startScreencast')).toHaveLength(2);
  });

  it('will not let anyone but the holder hide the page', async () => {
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await watched(c);
    c.actorEnded('w1');

    // Nobody has taken over, so nobody may make the agent invisible.
    expect(await c.setCapture('run-A', false)).toBe(true);
    expect(cdp.sent).not.toContain('Page.stopScreencast');
  });

  it('will not hide a page that has never been shown', async () => {
    // The same invariant below the UI, because a client is an affordance and
    // this is the rule. `streaming` is announced the moment startScreencast
    // returns, so a takeover in the window before the first frame could ask for
    // the blind period on a page nobody had seen — and a hand-made or
    // version-skewed client is not stopped by hiding a button.
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));
    const shown: BrowserFrame[] = [];
    await c.startWatching('run-A', (f) => shown.push(f));
    c.actorEnded('w1');
    await c.takeOver('run-A');

    expect(await c.setCapture('run-A', false), 'still showing').toBe(true);
    expect(cdp.sent, 'the picture was never stopped').not.toContain('Page.stopScreencast');

    // A frame arrives, and only now is there a page they have seen to hide.
    cdp.pushFrame(1);
    expect(await c.setCapture('run-A', false), 'a dispatch is not a viewing').toBe(true);
    c.frameSeen('run-A', shown[0]!.generation);
    expect(await c.setCapture('run-A', false), 'now it is theirs to hide').toBe(false);
    expect(cdp.sent).toContain('Page.stopScreencast');
  });

  it('does not let a queued event land after its watcher has gone', async () => {
    // The sibling of the Hide race, in `input()`. A second event parks on the
    // action slot while the first is still inside CDP, and the watch queue does
    // not take that slot — so an unwatch can run underneath it. `stopWatching`
    // clears `held.screencast` synchronously and only THEN awaits
    // `Page.stopScreencast` and detach, so there is a window where the session
    // is no longer the current one and is still perfectly alive.
    //
    // Only the hold was re-read, and switching conversations does not hand the
    // browser back — so the queued key went into a page the viewer had already
    // navigated away from.
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));

    const frames: BrowserFrame[] = [];
    await c.startWatching('run-A', (f) => frames.push(f));
    cdp.pushFrame(1);
    c.frameSeen('run-A', frames[0]!.generation);
    c.actorEnded('w1');
    await c.takeOver('run-A');

    // The first event holds the slot open inside CDP, and the unwatch's own
    // stop is held open too — that is the window this is about.
    const typing = deferred();
    const stopping = deferred();
    const realSend = cdp.send;
    cdp.send = async (method: string, params?: Record<string, unknown>) => {
      if (method === 'Input.insertText') await typing.promise;
      if (method === 'Page.stopScreencast') await stopping.promise;
      return realSend.call(cdp, method, params);
    };

    const first = c.input('run-A', { kind: 'text', text: 'one' });
    await new Promise((r) => setTimeout(r, 10));

    // A second event arrives and parks on the slot.
    const second = c.input('run-A', { kind: 'text', text: 'two' });
    await new Promise((r) => setTimeout(r, 10));

    // The person switches conversation. The session is cleared at once; the
    // CDP stop is still pending.
    const unwatching = c.stopWatching('run-A');
    await new Promise((r) => setTimeout(r, 10));

    typing.resolve();
    expect((await first).ok, 'the first one was aimed at a view that existed').toBe(true);

    const out = await second;
    expect(out.ok, 'the second was not').toBe(false);
    expect(out.detail).toMatch(/view you were driving is gone/i);
    expect(
      cdp.sent.filter((m) => m === 'Input.insertText'),
      'exactly one reached the page, not two',
    ).toHaveLength(1);

    stopping.resolve();
    cdp.send = realSend;
    await unwatching;
  });

  it('does not let a queued event land in the view that replaced its own', async () => {
    // The other half. A reconnect KEEPS the session and bumps the watch, so the
    // session identity is unchanged and only the watch has moved — the mirror
    // of the unwatch case, and why both halves of the re-check are needed.
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));

    const frames: BrowserFrame[] = [];
    await c.startWatching('run-A', (f) => frames.push(f));
    cdp.pushFrame(1);
    c.frameSeen('run-A', frames[0]!.generation);
    c.actorEnded('w1');
    await c.takeOver('run-A');

    const typing = deferred();
    const realSend = cdp.send;
    cdp.send = async (method: string, params?: Record<string, unknown>) => {
      if (method === 'Input.insertText') await typing.promise;
      return realSend.call(cdp, method, params);
    };

    const first = c.input('run-A', { kind: 'text', text: 'one' });
    await new Promise((r) => setTimeout(r, 10));
    const second = c.input('run-A', { kind: 'text', text: 'two' });
    await new Promise((r) => setTimeout(r, 10));

    // A reconnect: same screencast, new watcher.
    await c.startWatching('run-A', () => {});

    typing.resolve();
    cdp.send = realSend;
    expect((await first).ok).toBe(true);

    const out = await second;
    expect(out.ok, 'the view it was aimed at has been replaced').toBe(false);
    expect(out.detail).toMatch(/view you were driving is gone/i);
    expect(cdp.sent.filter((m) => m === 'Input.insertText')).toHaveLength(1);
  });

  it('lands a burst of keystrokes in the order they were typed', async () => {
    // One event per keypress — `{ kind: 'text', text }` carries a single
    // character — so the order in which events take the action slot IS the
    // order the characters appear in the box.
    //
    // The slot used to be a 25ms poll, and a poll settles nothing about who
    // goes first: waiters check on their own phase, and two of them woken by
    // the same release both saw it free. One called `beginAction` and got it;
    // the rest were told "another action on this page is already running" and
    // dropped their character on the floor, for having asked first.
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));

    const frames: BrowserFrame[] = [];
    await c.startWatching('run-A', (f) => frames.push(f));
    cdp.pushFrame(1);
    c.frameSeen('run-A', frames[0]!.generation);
    c.actorEnded('w1');
    await c.takeOver('run-A');

    // Only the FIRST is held. That is what makes the rest queue rather than
    // arrive at an idle slot one at a time, which is the situation the poll
    // handled perfectly well and this one does not.
    const typing = deferred();
    const realSend = cdp.send;
    const typed: string[] = [];
    cdp.send = async (method: string, params?: Record<string, unknown>) => {
      if (method === 'Input.insertText') {
        if (typed.length === 0) await typing.promise;
        typed.push(String(params?.['text']));
      }
      return realSend.call(cdp, method, params);
    };

    const burst = [...'pass'].map((ch) => c.input('run-A', { kind: 'text', text: ch }));
    await new Promise((r) => setTimeout(r, 10));
    typing.resolve();
    const outcomes = await Promise.all(burst);
    cdp.send = realSend;

    expect(outcomes.map((o) => o.ok), 'nobody is refused for having asked first')
      .toEqual([true, true, true, true]);
    expect(typed, 'and the page gets them in the order they were typed')
      .toEqual(['p', 'a', 's', 's']);
  });

  it('does not detach after a long action-slot wait expires', async () => {
    vi.useFakeTimers();
    try {
      const { provider } = fakeProvider();
      const c = new RemoteBrowserController({ provider });
      const frames: BrowserFrame[] = [];
      await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));
      await c.startWatching('run-A', (f) => frames.push(f));
      cdp.pushFrame(1);
      c.frameSeen('run-A', frames[0]!.generation);
      c.actorEnded('w1');
      await c.takeOver('run-A');

      const pressed = deferred();
      const gate = deferred();
      const realSend = cdp.send;
      cdp.send = async (method: string, params?: Record<string, unknown>) => {
        if (method === 'Input.dispatchMouseEvent' && params?.['type'] === 'mousePressed') {
          pressed.resolve();
          await gate.promise;
        }
        return realSend.call(cdp, method, params);
      };

      const clicking = c.input('run-A', { kind: 'click', x: 0.5, y: 0.5 });
      await pressed.promise;
      const stopping = c.stopWatching('run-A');
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(31_000);
      expect(cdp.detached, 'teardown still waits after the old 30s bound').toBe(false);

      gate.resolve();
      expect((await clicking).ok).toBe(true);
      await stopping;
      cdp.send = realSend;
      expect(cdp.detached, 'detach happens only after the click really ends').toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not count watcher teardown as fresh human activity', async () => {
    vi.useFakeTimers();
    try {
      const { provider } = fakeProvider();
      const c = new RemoteBrowserController({ provider });
      const frames: BrowserFrame[] = [];
      await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));
      await c.startWatching('run-A', (f) => frames.push(f));
      cdp.pushFrame(1);
      c.frameSeen('run-A', frames[0]!.generation);
      c.actorEnded('w1');
      await c.takeOver('run-A');

      const stoppingStarted = deferred();
      const gate = deferred();
      const realSend = cdp.send;
      cdp.send = async (method: string, params?: Record<string, unknown>) => {
        if (method === 'Page.stopScreencast') {
          stoppingStarted.resolve();
          await gate.promise;
        }
        return realSend.call(cdp, method, params);
      };

      const stopping = c.stopWatching('run-A');
      await stoppingStarted.promise;
      await vi.advanceTimersByTimeAsync(120_000);
      expect(c.humanHolds('run-A'), 'framework cleanup does not earn another idle interval').toBe(false);

      gate.resolve();
      await stopping;
      cdp.send = realSend;
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not hide a session that stopped being the one on screen', async () => {
    cdpPerAttach = true;
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));
    const first: BrowserFrame[] = [];
    await c.startWatching('run-A', (f) => first.push(f));
    const one = cdpSessions[0]!;
    one.pushFrame(1);
    c.frameSeen('run-A', first[0]!.generation);
    c.actorEnded('w1');
    await c.takeOver('run-A');

    const gate = deferred();
    const realSend = one.send;
    one.send = async (method: string, params?: Record<string, unknown>) => {
      if (method === 'Input.dispatchMouseEvent') await gate.promise;
      return realSend.call(one, method, params);
    };
    const clicking = c.input('run-A', { kind: 'click', x: 0.5, y: 0.5 });
    await new Promise((r) => setTimeout(r, 10));
    const hiding = c.setCapture('run-A', false);
    await new Promise((r) => setTimeout(r, 10));

    const stopping = c.stopWatching('run-A');
    await new Promise((r) => setTimeout(r, 10));
    expect(one.detached, 'the active click still owns the old session').toBe(false);

    gate.resolve();
    one.send = realSend;
    expect((await clicking).ok).toBe(true);
    await hiding;
    await stopping;
    expect(one.detached, 'detach happens only after the click completes').toBe(true);

    const second: BrowserFrame[] = [];
    await c.startWatching('run-A', (f) => second.push(f));
    const two = cdpSessions[1]!;
    expect(two).not.toBe(one);
    expect(two.sent.filter((m) => m === 'Page.stopScreencast')).toHaveLength(0);
    two.pushFrame(2);
    c.frameSeen('run-A', second[0]!.generation);
    expect(await c.setCapture('run-A', false)).toBe(false);
  });

  it('does not hide against a watch that was replaced while it waited', async () => {
    // The same staleness by the other route. A reconnect KEEPS the session and
    // bumps the watch, so the session identity is unchanged and only the
    // receipt has gone stale — the page this view was shown belongs to a watch
    // that no longer exists.
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));

    const first: BrowserFrame[] = [];
    await c.startWatching('run-A', (f) => first.push(f));
    cdp.pushFrame(1);
    c.frameSeen('run-A', first[0]!.generation);
    c.actorEnded('w1');
    await c.takeOver('run-A');

    const gate = deferred();
    const realSend = cdp.send;
    cdp.send = async (method: string, params?: Record<string, unknown>) => {
      if (method === 'Input.dispatchMouseEvent') await gate.promise;
      return realSend.call(cdp, method, params);
    };
    const clicking = c.input('run-A', { kind: 'click', x: 0.5, y: 0.5 });
    await new Promise((r) => setTimeout(r, 10));

    const hiding = c.setCapture('run-A', false);
    await new Promise((r) => setTimeout(r, 10));

    // A reconnect: same screencast, new watcher, no receipt.
    await c.startWatching('run-A', () => {});

    gate.resolve();
    cdp.send = realSend;
    expect((await clicking).ok).toBe(true);
    expect(await hiding, 'the watch it checked has been replaced').toBe(true);
    expect(cdp.sent, 'so nothing was hidden').not.toContain('Page.stopScreencast');
  });

  it('does not let a watcher coming and going turn Hide back into Show', async () => {
    // Reachable with the ordinary client. The reconnect path is safe because it
    // REUSES the surviving session and keeps `capturing: false`, but an
    // explicit unwatch tears the session down — and the attach on the way back
    // used to start the stream unconditionally. So switching conversations and
    // switching back put a page somebody had hidden to type a password into
    // straight back on the wire, with nobody having pressed Show.
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));

    const first: BrowserFrame[] = [];
    await c.startWatching('run-A', (f) => first.push(f));
    cdp.pushFrame(1);
    c.frameSeen('run-A', first[0]!.generation);
    c.actorEnded('w1');
    await c.takeOver('run-A');
    expect(await c.setCapture('run-A', false), 'hidden on purpose').toBe(false);

    const started = cdp.sent.filter((m) => m === 'Page.startScreencast').length;

    // Switch away, and back.
    await c.stopWatching('run-A');
    const second: BrowserFrame[] = [];
    await c.startWatching('run-A', (f) => second.push(f));

    expect(
      cdp.sent.filter((m) => m === 'Page.startScreencast'),
      'the picture did not come back on its own',
    ).toHaveLength(started);
    expect(c.humanHolds('run-A'), 'and they still hold it').toBe(true);
    // The fresh watch has confirmed nothing, so the blind keyboard stays shut.
    expect((await c.input('run-A', { kind: 'text', text: 'secret' })).ok).toBe(false);

    // Show is theirs to press, and it is what turns the picture back on.
    expect(await c.setCapture('run-A', true), 'shown again, deliberately').toBe(true);
    expect(
      cdp.sent.filter((m) => m === 'Page.startScreencast'),
      'exactly one more, from the person asking',
    ).toHaveLength(started + 1);

    cdp.pushFrame(2);
    expect(second, 'and now they can see it').toHaveLength(2);
    c.frameSeen('run-A', second[0]!.generation);
    expect(await c.setCapture('run-A', false), 'so hiding it is a choice again').toBe(false);
    expect((await c.input('run-A', { kind: 'text', text: 'secret' })).ok).toBe(true);
  });

  it('restores a hidden page before acting after its watcher detached', async () => {
    cdpPerAttach = true;
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));

    const frames: BrowserFrame[] = [];
    await c.startWatching('run-A', (f) => frames.push(f));
    const first = cdpSessions[0]!;
    first.pushFrame(1);
    c.frameSeen('run-A', frames[0]!.generation);
    c.actorEnded('w1');
    await c.takeOver('run-A');
    expect(await c.setCapture('run-A', false)).toBe(false);
    expect(c.handBack('run-A')).toBe(true);
    await c.stopWatching('run-A');
    expect(first.detached).toBe(true);

    const out = await c.controller({ kind: 'click', selector: '#after-hidden-unwatch' }, ctx('run-A', 'w2'));
    expect(out.ok, 'the action runs only after a fresh restore frame').toBe(true);
    const restore = cdpSessions[1]!;
    expect(restore.sent).toContain('Page.startScreencast');
    expect(page.calls).toContain('click:#after-hidden-unwatch');
    expect(restore.detached, 'the no-viewer safety stream is temporary').toBe(true);
  });

  it('shares one CDP attachment when a watcher arrives during a detached restore', async () => {
    cdpPerAttach = true;
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));

    const firstFrames: BrowserFrame[] = [];
    expect(await c.startWatching('run-A', (f) => firstFrames.push(f))).toBe(true);
    const first = cdpSessions[0]!;
    if (firstFrames.length === 0) {
      first.pushFrame(10);
      await Promise.resolve();
    }
    c.frameSeen('run-A', firstFrames.at(-1)!.generation);
    c.actorEnded('w1');
    expect(await c.takeOver('run-A')).toEqual({ ok: true });
    expect(await c.setCapture('run-A', false)).toBe(false);
    expect(c.handBack('run-A')).toBe(true);
    await c.stopWatching('run-A');
    expect(first.detached).toBe(true);

    const before = cdpCreated;
    const gate = deferred();
    cdpGate = gate.promise;
    const acting = c.controller(
      { kind: 'click', selector: '#after-hidden-unwatch' },
      ctx('run-A', 'w2'),
    );
    await new Promise((r) => setTimeout(r, 20));
    expect(cdpCreated, 'the agent started one physical restore attachment').toBe(before + 1);

    const watcherFrames: BrowserFrame[] = [];
    const watching = c.startWatching('run-A', (f) => watcherFrames.push(f));
    await new Promise((r) => setTimeout(r, 20));
    expect(cdpCreated, 'the arriving watcher joins that attachment instead of opening another').toBe(before + 1);

    gate.resolve();
    cdpGate = null;
    expect(await watching).toBe(true);
    expect((await acting).ok).toBe(true);

    const shared = cdpSessions.at(-1)!;
    expect(shared.detached, 'the watcher adopted the shared session').toBe(false);
    expect(watcherFrames.length, 'the real watcher, not a temporary sink, receives the restore frame').toBeGreaterThan(0);
    expect(cdpCreated, 'there was exactly one replacement CDP session').toBe(before + 1);
  }, 10_000);

  it('restores provider fallback state when CDP session creation itself fails', async () => {
    const { provider } = fakeProvider('https://provider.test/live/abc');
    const c = new RemoteBrowserController({ provider });
    const states: Array<{ human: boolean; capturing: boolean; confirmed: boolean }> = [];
    c.onControlFor('run-A', (state) => states.push(state));

    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));
    expect(await c.startWatching('run-A', () => {})).toBe(true);
    await c.stopWatching('run-A');
    expect(states.at(-1)?.capturing, 'ordinary unwatch has no screencast').toBe(false);

    cdpFailure = new Error('CDP session unavailable');
    expect(await c.startWatching('run-A', () => {})).toBe(false);
    expect(states.at(-1)?.capturing,
      'transport failure is not advertised as a deliberate privacy pause').toBe(true);
  });

  it('keeps a failed detached restore paused and retryable', async () => {
    cdpPerAttach = true;
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));

    const frames: BrowserFrame[] = [];
    await c.startWatching('run-A', (f) => frames.push(f));
    const first = cdpSessions[0]!;
    first.pushFrame(1);
    c.frameSeen('run-A', frames[0]!.generation);
    c.actorEnded('w1');
    await c.takeOver('run-A');
    expect(await c.setCapture('run-A', false)).toBe(false);
    expect(c.handBack('run-A')).toBe(true);
    await c.stopWatching('run-A');

    vi.useFakeTimers();
    try {
      silentNewCdp = true;
      const acting = c.controller({ kind: 'click', selector: '#must-wait-for-picture' }, ctx('run-A', 'w2'));
      for (let i = 0; i < 10 && cdpSessions.length < 2; i++) await Promise.resolve();
      expect(cdpSessions).toHaveLength(2);
      const restore = cdpSessions[1]!;

      await vi.advanceTimersByTimeAsync(2_100);
      const refused = await acting;
      expect(refused.ok, 'no frame means no page mutation').toBe(false);
      expect(page.calls).not.toContain('click:#must-wait-for-picture');
      expect(restore.detached, 'a failed restore remains attached but stopped for retry').toBe(false);

      restore.silentStart = false;
      silentNewCdp = false;
      const retry = await c.controller({ kind: 'click', selector: '#after-picture' }, ctx('run-A', 'w2'));
      expect(retry.ok).toBe(true);
      expect(page.calls).toContain('click:#after-picture');
      expect(cdpSessions, 'retry reuses the paused session instead of bypassing it').toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps a deliberate pause private across handback and a later watch', async () => {
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));

    const first: BrowserFrame[] = [];
    await c.startWatching('run-A', (f) => first.push(f));
    cdp.pushFrame(1);
    c.frameSeen('run-A', first[0]!.generation);
    c.actorEnded('w1');
    await c.takeOver('run-A');
    await c.setCapture('run-A', false);

    expect(c.handBack('run-A')).toBe(true);
    await c.stopWatching('run-A');
    const started = cdp.sent.filter((m) => m === 'Page.startScreencast').length;
    await c.startWatching('run-A', () => {});

    expect(
      cdp.sent.filter((m) => m === 'Page.startScreencast'),
      'rewatching does not disclose a page hidden before handback',
    ).toHaveLength(started);
    expect(c.humanHolds('run-A')).toBe(false);
  });

  it('keeps provider fallback available when an ordinary screencast start fails', async () => {
    const { provider } = fakeProvider('https://provider.test/live/abc');
    const c = new RemoteBrowserController({ provider });
    const states: Array<{ capturing: boolean }> = [];
    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));
    c.onControlFor('run-A', (state) => states.push({ capturing: state.capturing }));

    await c.startWatching('run-A', () => {});
    await c.stopWatching('run-A');
    expect(states.at(-1)?.capturing).toBe(false);

    const realSend = cdp.send;
    cdp.send = async (method: string, params?: Record<string, unknown>) => {
      if (method === 'Page.startScreencast') throw new Error('screencast unavailable');
      return realSend.call(cdp, method, params);
    };
    try {
      expect(await c.startWatching('run-A', () => {})).toBe(false);
    } finally {
      cdp.send = realSend;
    }
    expect(
      states.at(-1)?.capturing,
      'a transport failure is not advertised as a deliberate privacy pause',
    ).toBe(true);
  });

  it('refuses hidden typing from a watcher that arrived after the page was hidden', async () => {
    // The full lifecycle, and the one path here reachable with the ordinary web
    // client rather than a stale or hand-made one. A takeover survives a reload
    // and `capturing: false` is replayed with it, so the fresh viewer is handed
    // a hidden page it has never been shown — and the placeholder would take
    // its keystrokes. The page can have changed while hidden, by timer, by
    // redirect, or by the last thing typed into it, so the viewer that has gone
    // having seen it is not this one seeing it.
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));

    // A sees the page, confirms it, takes control and hides it.
    const first: BrowserFrame[] = [];
    await c.startWatching('run-A', (f) => first.push(f));
    cdp.pushFrame(1);
    c.frameSeen('run-A', first[0]!.generation);
    c.actorEnded('w1');
    await c.takeOver('run-A');
    expect(await c.setCapture('run-A', false), 'hidden by somebody who saw it').toBe(false);
    expect((await c.input('run-A', { kind: 'text', text: 'secret' })).ok, 'and typed into').toBe(true);

    // The tab reloads. The screencast survives, the hold survives, and the
    // hidden state is replayed — but this is a new watcher.
    const second: BrowserFrame[] = [];
    await c.startWatching('run-A', (f) => second.push(f));

    const typed = cdp.sent.filter((m) => m === 'Input.insertText').length;
    const blind = await c.input('run-A', { kind: 'text', text: 'password' });
    expect(blind.ok, 'a page this view has never seen').toBe(false);
    expect(blind.detail).toMatch(/show the page/i);
    const keyed = await c.input('run-A', { kind: 'key', key: 'Enter' });
    expect(keyed.ok, 'and not a keystroke either').toBe(false);
    expect(
      cdp.sent.filter((m) => m === 'Input.insertText'),
      'nothing of theirs reached the page',
    ).toHaveLength(typed);
    expect(cdp.sent, 'nor as a key event').not.toContain('Input.dispatchKeyEvent');

    // Showing the page is the way out, and it is never refused. One frame and
    // one receipt later, hiding it is a choice this viewer made.
    expect(await c.setCapture('run-A', true), 'showing is never refused').toBe(true);
    cdp.pushFrame(2);
    expect(second, 'the new viewer is looking at it now').toHaveLength(2);
    c.frameSeen('run-A', second[0]!.generation);
    expect(await c.setCapture('run-A', false), 'hidden by somebody who saw it').toBe(false);
    expect((await c.input('run-A', { kind: 'text', text: 'password' })).ok).toBe(true);
    expect(cdp.sent.filter((m) => m === 'Input.insertText')).toHaveLength(typed + 1);
  });

  it('tells the viewer its new watch has not seen the page', async () => {
    // Pushed rather than inferred, for the same reason ownership is: with the
    // picture off there are no frames for a client to work it out from, and a
    // client left guessing would guess from the watch it had before the reload.
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    const seen: Array<{ capturing: boolean; confirmed: boolean }> = [];
    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));
    c.onControlFor('run-A', (st) => seen.push({ capturing: st.capturing, confirmed: st.confirmed }));

    const frames: BrowserFrame[] = [];
    await c.startWatching('run-A', (f) => frames.push(f));
    cdp.pushFrame(1);
    c.frameSeen('run-A', frames[0]!.generation);
    c.actorEnded('w1');
    await c.takeOver('run-A');
    await c.setCapture('run-A', false);
    expect(seen.at(-1), 'hidden, by somebody who had seen it').toEqual({ capturing: false, confirmed: true });

    await c.startWatching('run-A', () => {});
    expect(seen.at(-1), 'and the reloaded one is told it has not').toEqual({
      capturing: false, confirmed: false,
    });
  });

  it('refuses to hide a page whose picture the viewer never received', async () => {
    // The state the dispatch-based gate could not tell from a viewing. In
    // production the consumer ends at `socket.volatile.emit`, which DROPS
    // rather than queues when the transport is not writable — so a frame handed
    // on is not a frame that arrived. The client this protects is an honest
    // stale one whose Hide is still wired to `streaming`: it does not lie about
    // anything, it simply never gets the picture, so it never sends the
    // receipt and its Hide stays refused.
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));
    const sent: BrowserFrame[] = [];
    await c.startWatching('run-A', (f) => sent.push(f));
    cdp.pushFrame(1);
    c.actorEnded('w1');
    await c.takeOver('run-A');

    expect(sent, 'the server dispatched a frame').toHaveLength(2);
    expect(await c.setCapture('run-A', false), 'which is not one arriving').toBe(true);
    expect(cdp.sent).not.toContain('Page.stopScreencast');

    // A receipt naming some other watch is not a receipt for this one.
    c.frameSeen('run-A', sent[0]!.generation + 1);
    expect(await c.setCapture('run-A', false), 'a receipt for another watch').toBe(true);
    // Nor is one that is not a number at all — the same rule the rest of this
    // boundary follows, and this field is what opens the blind typing surface.
    c.frameSeen('run-A', Number.NaN);
    c.frameSeen('run-A', undefined as never);
    expect(await c.setCapture('run-A', false), 'nor a malformed one').toBe(true);
    expect(cdp.sent, 'none of them touched the picture').not.toContain('Page.stopScreencast');

    // The viewer's own, for the watch it actually saw, does.
    c.frameSeen('run-A', sent[0]!.generation);
    expect(await c.setCapture('run-A', false), 'confirmed, so it is theirs to hide').toBe(false);
    expect(cdp.sent).toContain('Page.stopScreencast');
  });

  it('does not let one watcher\'s picture vouch for the next', async () => {
    // `framed` belongs to the STREAM, not to the run. A remount tears the
    // screencast down and builds another, and the client that comes back has an
    // empty panel however much the last one saw — so the new stream earns the
    // claim again rather than inheriting it. The re-attach already resets
    // `capturing` for the same reason.
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await watched(c);
    await c.stopWatching('run-A');
    const fresh: BrowserFrame[] = [];
    await c.startWatching('run-A', (f) => fresh.push(f));
    c.actorEnded('w1');
    await c.takeOver('run-A');

    const stopped = cdp.sent.filter((m) => m === 'Page.stopScreencast').length;
    expect(await c.setCapture('run-A', false), 'the new stream has shown nothing').toBe(true);
    expect(
      cdp.sent.filter((m) => m === 'Page.stopScreencast'),
      'and nothing was stopped on its account',
    ).toHaveLength(stopped);

    cdp.pushFrame(1);
    c.frameSeen('run-A', fresh[0]!.generation);
    expect(await c.setCapture('run-A', false), 'once it has, hiding is theirs again').toBe(false);
  });

  it('keeps a frame that arrived while the stream was still starting', async () => {
    // A CDP event does not wait for the command response. Chrome emits the
    // first frame as soon as the screencast is running, which can be before
    // `Page.startScreencast` resolves — so clearing `framed` after that await
    // erased the one picture the person is actually looking at. On an idle page
    // no second frame comes to correct it, which made the failure stick: the
    // client offered Hide because it really had a frame, and the server refused
    // every request as a page never shown.
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));

    const realSend = cdp.send;
    cdp.send = async (method: string, params?: Record<string, unknown>) => {
      const out = await realSend.call(cdp, method, params);
      // Delivered before the caller ever sees the start resolve.
      if (method === 'Page.startScreencast') cdp.pushFrame(1);
      return out;
    };

    const seen: BrowserFrame[] = [];
    await c.startWatching('run-A', (f) => seen.push(f));
    cdp.send = realSend;
    expect(seen, 'the person is looking at a picture').toHaveLength(2);
    // It belongs to THIS watch, which is the property: a generation bumped
    // after the awaited start would have stamped the frame with the previous
    // one and the receipt below would name a watch that no longer exists.
    c.frameSeen('run-A', seen[0]!.generation);

    c.actorEnded('w1');
    await c.takeOver('run-A');

    // And nothing else arrives, because the page is idle.
    expect(await c.setCapture('run-A', false), 'so it is theirs to hide').toBe(false);
    expect(cdp.sent).toContain('Page.stopScreencast');
  });

  it('does not let the departed watcher\'s picture vouch for the one that reconnected', async () => {
    // A socket drop sends no unwatch, so the screencast deliberately survives
    // and the reconnected client only replaces the consumer. A record scoped to
    // the CDP SESSION therefore still said "a frame has been delivered" — from
    // the viewer that had gone. The page is idle, so nothing arrives to correct
    // it, and a hand-made client could ask for the blind period on a page this
    // viewer had never been shown. Which is the reason the gate is enforced
    // here rather than only by hiding a button.
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));

    const first: BrowserFrame[] = [];
    await c.startWatching('run-A', (f) => first.push(f));
    cdp.pushFrame(1);
    expect(first, 'the first viewer saw the page').toHaveLength(2);
    c.frameSeen('run-A', first[0]!.generation);

    const second: BrowserFrame[] = [];
    expect(await c.startWatching('run-A', (f) => second.push(f)), 'still streaming').toBe(true);
    expect(
      cdp.sent.filter((m) => m === 'Page.startScreencast'),
      'the same screencast, which is the whole point of the reconnect branch',
    ).toHaveLength(1);

    c.actorEnded('w1');
    await c.takeOver('run-A');

    expect(second, 'and the idle page has shown the new one nothing').toHaveLength(0);
    expect(await c.setCapture('run-A', false), 'so it is not theirs to hide').toBe(true);
    expect(cdp.sent).not.toContain('Page.stopScreencast');

    // Nor does the departed viewer's own receipt, replayed. It names a watch
    // that has been superseded, which is what the generation is for.
    c.frameSeen('run-A', first[0]!.generation);
    expect(await c.setCapture('run-A', false), 'a stale receipt vouches for nobody').toBe(true);

    cdp.pushFrame(2);
    expect(second).toHaveLength(1);
    c.frameSeen('run-A', second[0]!.generation);
    expect(await c.setCapture('run-A', false), 'once shown AND confirmed, it is').toBe(false);
    expect(cdp.sent).toContain('Page.stopScreencast');
  });

  it('brings the page back before the agent acts, after an explicit handback', async () => {
    // Hide the page, give it back, and the agent must not carry on against a
    // panel frozen on the last picture.
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await watched(c);
    c.actorEnded('w1');
    await c.takeOver('run-A');
    await c.setCapture('run-A', false);
    expect(cdp.sent).toContain('Page.stopScreencast');
    c.handBack('run-A');

    const out = await c.controller({ kind: 'click', selector: '#after' }, ctx('run-A', 'w2'));

    expect(out.ok).toBe(true);
    expect(page.calls).toContain('click:#after');
    // Restarted before the click, not after it.
    const restarted = cdp.sent.lastIndexOf('Page.startScreencast');
    expect(restarted, 'the picture came back').toBeGreaterThan(cdp.sent.indexOf('Page.stopScreencast'));
  });

  it('does not let a handback slip past a capture that is still being suspended', async () => {
    // The window the sequential tests cannot see. Hiding the page awaits CDP,
    // and nothing used to record that the transition was in flight — so a
    // handback landing inside it found no action, released the hold, and the
    // agent reached the visibility gate while `capturing` was still true. It
    // passed, and entered the page as the suspension completed behind it.
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await watched(c);
    c.actorEnded('w1');
    await c.takeOver('run-A');

    // Hold the suspension open inside CDP.
    const gate = deferred();
    const realSend = cdp.send;
    cdp.send = async (method: string, params?: Record<string, unknown>) => {
      if (method === 'Page.stopScreencast') await gate.promise;
      return realSend.call(cdp, method, params);
    };

    const hiding = c.setCapture('run-A', false);
    await new Promise((r) => setTimeout(r, 20));

    expect(c.handBack('run-A'), 'not while the picture is still going down').toBe(false);

    // The hold therefore still stands, so the agent is turned away rather than
    // slipping through the gate while `capturing` is mid-change.
    const during = await c.controller({ kind: 'click', selector: '#agent' }, ctx('run-A', 'w2'));
    expect(during.ok).toBe(false);
    expect(during.detail).toMatch(/taken control/i);
    expect(page.calls, 'nothing of the agent\'s reached the page').not.toContain('click:#agent');

    // Let the suspension land. The deferred handback then retries and releases.
    gate.resolve();
    cdp.send = realSend;
    expect(await hiding, 'the picture is off').toBe(false);
    // The handback was ASKED FOR, so the transition settling does not undo it —
    // even though hiding the page is itself activity that would otherwise
    // extend the hold.
    await new Promise((r) => setTimeout(r, 60));
    expect(c.humanHolds('run-A'), 'and only now does the hold end').toBe(false);

    // And when the agent finally does act, it acts with the picture back on.
    const after = await c.controller({ kind: 'click', selector: '#agent' }, ctx('run-A', 'w2'));
    expect(after.ok).toBe(true);
    expect(cdp.sent.filter((m) => m === 'Page.startScreencast'), 'hidden, then shown again')
      .toHaveLength(2);
    expect(page.calls).toContain('click:#agent');
  });

  it('brings the page back before the agent acts, after the hold lapses', async () => {
    // The same hole by the other route, and the one nobody clicks: the person
    // hides the page to type a password, then walks away.
    vi.useFakeTimers();
    try {
      const { provider } = fakeProvider();
      const c = new RemoteBrowserController({ provider });
      await watched(c);
      c.actorEnded('w1');
      await c.takeOver('run-A');
      await c.setCapture('run-A', false);

      await vi.advanceTimersByTimeAsync(150_000);
      expect(c.humanHolds('run-A'), 'the hold lapsed').toBe(false);

      const acting = c.controller({ kind: 'click', selector: '#after' }, ctx('run-A', 'w2'));
      await vi.advanceTimersByTimeAsync(100);
      expect((await acting).ok).toBe(true);

      expect(cdp.sent.filter((m) => m === 'Page.startScreencast'), 'hidden, then shown again')
        .toHaveLength(2);
      expect(page.calls).toContain('click:#after');
    } finally {
      vi.useRealTimers();
    }
  });

  it('drops pointer samples rather than making a click wait behind them', async () => {
    // Movement is a SAMPLE on the way somewhere; a click is a decision. The
    // client samples on a timer, so on an endpoint slower than that interval a
    // queued stream of positions grows without bound — and the click behind it
    // ages out against the slot's two-second deadline and is refused. Movement
    // would then cost the person the action they actually intended.
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await watched(c);
    c.actorEnded('w1');
    await c.takeOver('run-A');

    // The first sample takes the slot and stays in CDP; everything else arrives
    // while it is busy.
    const moving = deferred();
    const realSend = cdp.send;
    let held_ = false;
    cdp.send = async (method: string, params?: Record<string, unknown>) => {
      if (method === 'Input.dispatchMouseEvent' && params?.['type'] === 'mouseMoved' && !held_) {
        held_ = true;
        await moving.promise;
      }
      return realSend.call(cdp, method, params);
    };

    const first = c.input('run-A', { kind: 'move', x: 0.1, y: 0.1 });
    await new Promise((r) => setTimeout(r, 10));
    const behind = [0.2, 0.3, 0.4, 0.5].map((x) => c.input('run-A', { kind: 'move', x, y: 0.1 }));
    const click = c.input('run-A', { kind: 'click', x: 0.9, y: 0.9 });
    await new Promise((r) => setTimeout(r, 10));

    moving.resolve();
    cdp.send = realSend;
    await Promise.all([first, ...behind]);

    expect((await click).ok, 'the click was waiting behind at most one sample').toBe(true);
    const moves = cdp.calls.filter((m) =>
      m.method === 'Input.dispatchMouseEvent' && m.params?.['type'] === 'mouseMoved');
    // The one that got the slot, and the one `dispatch` synthesises for the
    // click itself. The four that arrived while it was busy are gone.
    expect(moves, 'the samples that could not be applied were dropped, not banked')
      .toHaveLength(2);
    expect(moves.at(-1)?.params?.['x'], 'and the click moved the pointer to itself')
      .toBe(0.9 * 1280);
  });

  it('does not report a dropped pointer sample as a refusal', async () => {
    // `ok: false` becomes a notice on the person's screen, and the ordinary
    // reason the slot is busy is that they are also clicking or typing — which
    // is the thing it is busy WITH. A live view that apologised every time a
    // mouse moved would be unusable.
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await watched(c);
    c.actorEnded('w1');
    await c.takeOver('run-A');

    const moving = deferred();
    const realSend = cdp.send;
    let held_ = false;
    cdp.send = async (method: string, params?: Record<string, unknown>) => {
      if (method === 'Input.dispatchMouseEvent' && !held_) { held_ = true; await moving.promise; }
      return realSend.call(cdp, method, params);
    };
    const first = c.input('run-A', { kind: 'move', x: 0.1, y: 0.1 });
    await new Promise((r) => setTimeout(r, 10));
    const dropped = await c.input('run-A', { kind: 'move', x: 0.2, y: 0.2 });

    moving.resolve();
    cdp.send = realSend;
    await first;
    expect(dropped, 'handled under the lossy rule, not refused').toEqual({ ok: true });
  });

  it('stops vouching for a view while there is no view', async () => {
    // A receipt vouches for a VIEW. `stopWatching` clears the session without
    // bumping the watch — deliberately, since replacing the consumer is what a
    // new watch is about — so the receipt stayed matched right across the
    // detach and re-attach that `beginWatching` performs on every reconnect and
    // every return to a conversation. Announced `confirmed` through that
    // window, the client mounts and FOCUSES the blind keyboard surface over a
    // page nothing is serving, and the keystrokes meant for the composer go to
    // a remote page that can only refuse them.
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await watched(c);
    c.actorEnded('w1');
    await c.takeOver('run-A');

    const seen: BrowserControlState[] = [];
    c.onControlFor('run-A', (s) => seen.push(s));
    await c.setCapture('run-A', false);
    expect(seen.at(-1), 'hidden, and this view has been shown the page')
      .toMatchObject({ human: true, capturing: false, confirmed: true });

    await c.stopWatching('run-A');
    expect(seen.at(-1)?.confirmed, 'nothing is serving the page now').toBe(false);
  });

  it('shows the page that is on screen now, not the one Show was aimed at', async () => {
    cdpPerAttach = true;
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await watched(c);
    c.actorEnded('w1');
    await c.takeOver('run-A');
    await c.setCapture('run-A', false);

    const typing = deferred();
    const first = cdpSessions.at(-1)!;
    const realSend = first.send;
    first.send = async (method: string, params?: Record<string, unknown>) => {
      if (method === 'Input.insertText') await typing.promise;
      return realSend.call(first, method, params);
    };
    const typed = c.input('run-A', { kind: 'text', text: 'x' });
    await new Promise((r) => setTimeout(r, 10));
    const showing = c.setCapture('run-A', true);
    await new Promise((r) => setTimeout(r, 10));
    const stopping = c.stopWatching('run-A');
    await new Promise((r) => setTimeout(r, 10));

    typing.resolve();
    first.send = realSend;
    await typed;
    await showing;
    await stopping;
    await c.startWatching('run-A', () => {});

    const replacement = cdpSessions.at(-1)!;
    expect(replacement).not.toBe(first);
    expect(replacement.sent, 'Show survives the no-session gap')
      .toContain('Page.startScreencast');
  });

  it('does not hand over a browser that closed while the person waited for it', async () => {
    // The wait is up to the full action ceiling, and the agent's action can END
    // the page — a site closing its own window during a navigation is ordinary.
    // Granting the hold anyway tells the person they have control of a dead
    // browser, and every input is then refused one at a time while the panel
    // goes on saying the page is theirs.
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await watched(c);
    c.actorEnded('w1');

    let finishClick = () => {};
    const realClick = page.click;
    page.click = async (selector: string) => {
      page.calls.push(`click:${selector}`);
      await new Promise<void>((r) => { finishClick = r; });
    };
    const acting = c.controller({ kind: 'click', selector: '#closes-it' }, ctx('run-A', 'w2'));
    await new Promise((r) => setTimeout(r, 10));
    const taking = c.takeOver('run-A');
    await new Promise((r) => setTimeout(r, 10));

    // The action takes the page with it.
    page.closed = true;
    finishClick();
    page.click = realClick;
    await acting;

    const out = await taking;
    expect(out.ok, 'there is nothing left to take control of').toBe(false);
    expect(out.detail).toMatch(/closed while you were waiting/i);
    expect(c.humanHolds('run-A'), 'and the hold was not granted').toBe(false);
  });

  it('waits for a picture, not just for the command that asks for one', async () => {
    // The gate says the page must be VISIBLE before anything changes it, and it
    // was satisfied by `Page.startScreencast` RESOLVING — which means Chrome
    // accepted the request, not that it drew anything. So the agent could click
    // while the panel still showed the page from before the hide, or showed
    // nothing at all on a provider with no viewer of its own.
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await watched(c);
    c.actorEnded('w1');
    await c.takeOver('run-A');
    await c.setCapture('run-A', false);
    c.handBack('run-A');

    // A screencast that starts and never draws: the page is not coming back.
    cdp.silentStart = true;
    const out = await c.controller({ kind: 'click', selector: '#blind' }, ctx('run-A', 'w2'));

    expect(out.ok, 'no picture, no action').toBe(false);
    expect(out.detail).toMatch(/did not come back on screen/i);
    expect(page.calls, 'and the page was never touched').not.toContain('click:#blind');
  });

  it('acts as soon as the restored picture actually arrives', async () => {
    // The other half: the gate must not become a wall. A screencast that draws
    // — which is every real one — lets the action straight through.
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await watched(c);
    c.actorEnded('w1');
    await c.takeOver('run-A');
    await c.setCapture('run-A', false);
    c.handBack('run-A');

    const out = await c.controller({ kind: 'click', selector: '#after' }, ctx('run-A', 'w2'));
    expect(out.ok).toBe(true);
    expect(page.calls).toContain('click:#after');
  });

  it('counts a restored frame that arrives before startScreencast resolves', async () => {
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await watched(c);
    c.actorEnded('w1');
    await c.takeOver('run-A');
    await c.setCapture('run-A', false);
    c.handBack('run-A');

    const states: Array<{ capturing: boolean }> = [];
    c.onControlFor('run-A', (state) => states.push({ capturing: state.capturing }));
    cdp.silentStart = true;
    const started = deferred();
    const realSend = cdp.send;
    cdp.send = async (method: string, params?: Record<string, unknown>) => {
      if (method === 'Page.startScreencast') {
        const result = realSend.call(cdp, method, params);
        cdp.pushFrame(77);
        await started.promise;
        return result;
      }
      return realSend.call(cdp, method, params);
    };

    const acting = c.controller({ kind: 'click', selector: '#after-early-frame' }, ctx('run-A', 'w2'));
    await new Promise((r) => setTimeout(r, 10));
    started.resolve();
    const out = await acting;
    cdp.send = realSend;

    expect(out.ok).toBe(true);
    expect(page.calls).toContain('click:#after-early-frame');
    expect(states.at(-1)?.capturing).toBe(true);
  });

  it('does not act on a page whose restore the user stopped', async () => {
    // Bringing the picture back is a CDP round trip, and watching a page come
    // back is exactly when somebody presses Stop. The revoked/abort checks in
    // `act()` all run BEFORE that await, so nothing looked again afterwards.
    //
    // Reaching `perform()` aborted is worse than merely doing something that
    // was cancelled: `stoppable(page.click(…))` evaluates its argument first,
    // so Playwright is already working when `stoppable` sees the aborted
    // signal — and that early throw never installs the listener that closes the
    // page, which is the only thing that actually stops Playwright. The click
    // would land after the user stopped the browser, with nothing able to
    // interrupt it.
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await watched(c);
    c.actorEnded('w1');
    await c.takeOver('run-A');
    await c.setCapture('run-A', false);
    c.handBack('run-A');

    // Stop lands while the restore is still in flight.
    const showing = deferred();
    const realSend = cdp.send;
    cdp.send = async (method: string, params?: Record<string, unknown>) => {
      if (method === 'Page.startScreencast') await showing.promise;
      return realSend.call(cdp, method, params);
    };
    const acting = c.controller({ kind: 'click', selector: '#after-stop' }, ctx('run-A', 'w2'));
    await new Promise((r) => setTimeout(r, 20));
    c.stopRun('run-A');
    showing.resolve();
    cdp.send = realSend;

    const out = await acting;
    expect(out.ok, 'the run was stopped while the picture was coming back').toBe(false);
    expect(out.detail).toMatch(/stopped browser control/i);
    expect(page.calls, 'and Playwright was never started at all').not.toContain('click:#after-stop');
  });

  it('refuses a takeover of a run with no browser, and of a stopped one', async () => {
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });

    expect((await c.takeOver('never-opened')).ok).toBe(false);

    await watched(c);
    c.actorEnded('w1');
    c.stopRun('run-A');
    const out = await c.takeOver('run-A');
    expect(out.ok).toBe(false);
    expect(out.detail).toMatch(/stopped/i);
  });

  it('says who has the browser, and stays quiet while nothing changes', async () => {
    // The lease reports every ownership change, and during ordinary work that
    // is one per action as workers take it and hand it back. A viewer does not
    // need a socket message on every click the agent makes.
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    const seen: Array<{ human: boolean; capturing: boolean; confirmed: boolean }> = [];
    c.onControlFor('run-A', (state) => seen.push(state));

    await watched(c);
    await c.controller({ kind: 'click', selector: '#b' }, ctx('run-A', 'w1'));
    await c.controller({ kind: 'click', selector: '#c' }, ctx('run-A', 'w1'));
    c.actorEnded('w1');
    // The stream starting and the viewer confirming it are two real changes.
    // The two agent clicks between them are not, and that is the property: a
    // viewer does not get a socket message per click.
    expect(seen, 'the stream started, then the viewer confirmed it').toEqual([
      { human: false, capturing: true, confirmed: false },
      { human: false, capturing: true, confirmed: true },
    ]);

    await c.takeOver('run-A');
    await c.setCapture('run-A', false);
    expect(seen.slice(2)).toEqual([
      { human: true, capturing: true, confirmed: true },
      { human: true, capturing: false, confirmed: true },
    ]);
  });

  it('answers Take control again for a page that came back not knowing', async () => {
    // After a reload the client believes the agent has the browser while the
    // server still has the person holding it. Take control is the button
    // somebody presses when the panel looks wrong, so a takeover by the
    // existing holder has to ANSWER rather than dedupe itself into silence and
    // leave them pressing it.
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await watched(c);
    c.actorEnded('w1');
    await c.takeOver('run-A');

    const seen: Array<{ human: boolean }> = [];
    c.onControlFor('run-A', (state) => seen.push({ human: state.human }));

    expect((await c.takeOver('run-A')).ok, 'still theirs').toBe(true);
    expect(seen, 'and it said so, unchanged though it is').toEqual([{ human: true }]);
  });

  it('tells the viewer when a hold lapses, rather than letting it find out', async () => {
    // A client left believing it still has control keeps sending input into a
    // lease it no longer holds: every event refused, nothing on screen saying
    // why, and the agent quietly driving again underneath.
    vi.useFakeTimers();
    try {
      const { provider } = fakeProvider();
      const c = new RemoteBrowserController({ provider });
      const seen: Array<{ human: boolean }> = [];
      c.onControlFor('run-A', (state) => seen.push({ human: state.human }));

      await watched(c);
      c.actorEnded('w1');
      await c.takeOver('run-A');
      await vi.advanceTimersByTimeAsync(180_000);

      // Consecutive duplicates collapsed: `human` is one field of a state that
      // also carries capture and confirmation, and repeating it while one of
      // THOSE changes is not the noise this guards against. What matters is
      // that the lapse is announced at all, rather than left to be discovered.
      const holders = seen.map((s) => s.human).filter((v, i, all) => v !== all[i - 1]);
      expect(holders).toEqual([false, true, false]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('counts hiding the page as being there', async () => {
    // Hide is an authorised action from the holder, so it extends the hold like
    // any other. Without that, the worst case is exact: hide at 119.9s to type
    // a password, the old deadline fires while CDP is still stopping capture,
    // and the hold lapses moments after a fresh interaction — with the picture
    // off, which is the worst moment for it to go.
    vi.useFakeTimers();
    try {
      const { provider } = fakeProvider();
      const c = new RemoteBrowserController({ provider });
      await watched(c);
      c.actorEnded('w1');
      await c.takeOver('run-A');

      await vi.advanceTimersByTimeAsync(119_000);
      expect(c.humanHolds('run-A')).toBe(true);

      await c.setCapture('run-A', false);

      // The old deadline comes and goes.
      await vi.advanceTimersByTimeAsync(5_000);
      expect(c.humanHolds('run-A'), 'hiding the page was them being there').toBe(true);

      // And a fresh full interval from the interaction, not from before it.
      await vi.advanceTimersByTimeAsync(120_000);
      expect(c.humanHolds('run-A')).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not let an idle deadline outrank the event it interrupted', async () => {
    // The ordering the test above cannot reach, and the reason it could not:
    // `await c.setCapture(...)` completes within the same tick, so `touch()`
    // runs BEFORE the old deadline and the transition is never actually held
    // across it. Both `input` and `setCapture` touch the lease only after their
    // awaited CDP call, so a real event that takes longer than the second it
    // has left is still in flight when the deadline fires.
    //
    // The lapse used to record itself as a wanted handback, which is a flag
    // `touch()` deliberately refuses to clear — so the completed interaction
    // bought nothing and the deferred retry released the hold 25ms later,
    // moments after the person had just used it. An explicit "Give it back"
    // must survive activity that was already under way; an idle expiry must
    // not, because the event it interrupted is proof the person was there.
    vi.useFakeTimers();
    try {
      const { provider } = fakeProvider();
      const c = new RemoteBrowserController({ provider });
      await watched(c);
      c.actorEnded('w1');
      await c.takeOver('run-A');

      // Hold the person's own event open, inside CDP, across the deadline.
      const gate = deferred();
      const realSend = cdp.send;
      cdp.send = async (method: string, params?: Record<string, unknown>) => {
        if (method === 'Input.dispatchMouseEvent') await gate.promise;
        return realSend.call(cdp, method, params);
      };

      await vi.advanceTimersByTimeAsync(119_000);
      const clicking = c.input('run-A', { kind: 'click', x: 0.5, y: 0.5 });
      await vi.advanceTimersByTimeAsync(1);

      // The old deadline comes round while the click is still going in.
      await vi.advanceTimersByTimeAsync(2_000);
      expect(c.humanHolds('run-A'), 'the deadline landed on their own event').toBe(true);

      gate.resolve();
      cdp.send = realSend;
      expect((await clicking).ok).toBe(true);

      // THIS is the assertion the old code failed: the deferred retry found no
      // action and released, a fifth of a second after a click the person made.
      await vi.advanceTimersByTimeAsync(100);
      expect(c.humanHolds('run-A'), 'the finished click is not the moment to let go').toBe(true);

      // And what it bought is a full fresh interval measured from the click,
      // not the one the interrupted lapse re-armed for itself.
      await vi.advanceTimersByTimeAsync(119_000);
      expect(c.humanHolds('run-A'), 'a full interval, from the interaction').toBe(true);

      await vi.advanceTimersByTimeAsync(2_000);
      expect(c.humanHolds('run-A'), 'and then the silence after it ends the hold').toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('lets go of a browser the person walked away from', async () => {
    // A person has no terminal signal — no worker end, no run completion. A
    // takeover nobody is using still holds a billed session and, at the default
    // of one, blocks every other run on the deployment.
    vi.useFakeTimers();
    try {
      const { provider } = fakeProvider();
      const c = new RemoteBrowserController({ provider });
      await watched(c);
      c.actorEnded('w1');
      await c.takeOver('run-A');
      expect(c.humanHolds('run-A')).toBe(true);

      await vi.advanceTimersByTimeAsync(60_000);
      await c.input('run-A', { kind: 'move', x: 0.1, y: 0.1 });
      await vi.advanceTimersByTimeAsync(90_000);
      expect(c.humanHolds('run-A'), 'using it keeps it').toBe(true);

      await vi.advanceTimersByTimeAsync(120_000);
      expect(c.humanHolds('run-A'), 'and not using it does not').toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

// Watching is started by a client effect, and effects do not queue: a mount
// that runs, cleans up and runs again emits watch, unwatch, watch with nothing
// in between. Every test above awaits each call in turn, which is exactly the
// ordering that hides what happens when they overlap.
describe('two watches racing each other', () => {
  it('opens one CDP session, not one per asker', async () => {
    // The second used to overwrite the first, leaving a session attached,
    // streaming and unreachable — Chrome encoding a page nobody can stop.
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));

    const gate = deferred();
    cdpGate = gate.promise;
    const first = c.startWatching('run-A', () => {});
    const second = c.startWatching('run-A', () => {});
    gate.resolve();

    expect([await first, await second], 'both are streaming').toEqual([true, true]);
    expect(cdpCreated, 'but only one session was opened').toBe(1);
    expect(cdp.sent.filter((m) => m === 'Page.startScreencast')).toHaveLength(1);
  });

  it('stops a stream that was still attaching when the panel closed', async () => {
    // The stop used to find no session and return, and the attach finished
    // behind it: a stream running for a panel already gone, which nothing
    // afterwards would ever stop.
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));

    const gate = deferred();
    cdpGate = gate.promise;
    const watching = c.startWatching('run-A', () => {});
    const stopping = c.stopWatching('run-A');
    gate.resolve();
    await watching;
    await stopping;

    expect(cdp.sent).toContain('Page.stopScreencast');
    expect(cdp.detached, 'and the session goes with it').toBe(true);
  });

  it('tells a reconnecting client the truth about a stream that never stopped', async () => {
    // A transient socket drop sends no unwatch: the run and its transport
    // survive, so the screencast stays attached and its frames follow the
    // rebind. The reloaded client then asks to watch. Answering "nothing to
    // stream" left the panel saying it could not be watched — and because CDP
    // frames are adaptive, an idle page sends nothing to correct it, so the
    // panel could sit wrong indefinitely.
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));

    const before: string[] = [];
    expect(await c.startWatching('run-A', (f) => before.push(f.data))).toBe(true);

    // The page is idle across the reconnect — deliberately no frame here.
    const after: string[] = [];
    expect(await c.startWatching('run-A', (f) => after.push(f.data)), 'still streaming').toBe(true);
    expect(cdp.sent.filter((m) => m === 'Page.startScreencast'), 'and not restarted').toHaveLength(1);

    // And the reconnected client is the one that receives, not the dead one.
    cdp.pushFrame(1, 'AFTER-RECONNECT');
    expect(after).toEqual(['AFTER-RECONNECT']);
    // Its own attach frame and nothing since: a watcher that has been replaced
    // stops receiving, which is not the same as never having received.
    expect(before, 'the connection that went away gets nothing more').toEqual(['BASE64JPEG']);
  });

  it('ends up watching after watch, unwatch, watch', async () => {
    // The sequence a StrictMode mount produces on its own, and the one the
    // pair-wise tests above cannot see. Treating an in-flight attach as a
    // failed second watch used to leave the panel mounted with no stream: the
    // second watch gave up, then the queued unwatch tore down the first.
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));

    const gate = deferred();
    cdpGate = gate.promise;
    const first = c.startWatching('run-A', () => {});
    const stopping = c.stopWatching('run-A');
    const second = c.startWatching('run-A', () => {});
    gate.resolve();

    expect(await first, 'the first watch attached').toBe(true);
    await stopping;
    expect(await second, 'and the last one asked for wins').toBe(true);

    // Attached, torn down, attached again — in the order they were asked for.
    expect(cdp.sent.filter((m) => m === 'Page.startScreencast')).toHaveLength(2);
    expect(cdp.sent.filter((m) => m === 'Page.stopScreencast')).toHaveLength(1);
    expect(cdpCreated, 'a session per attach, not one shared or one leaked').toBe(2);
  });

  it('lets the run end while a stream is still attaching', async () => {
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await c.controller({ kind: 'click', selector: '#a' }, ctx('run-A', 'w1'));

    const gate = deferred();
    cdpGate = gate.promise;
    const watching = c.startWatching('run-A', () => {});
    const ending = c.endRun('run-A');
    gate.resolve();
    await watching;
    await ending;

    expect(cdp.detached, 'a run that is over leaves nothing encoding').toBe(true);
  });
});


describe('round 30 review regressions', () => {
  async function openWatchedHuman(c: InstanceType<typeof RemoteBrowserController>, runId = 'run-r30') {
    await c.controller({ kind: 'click', selector: '#open' }, ctx(runId, 'worker-r30'));
    let generation: number | undefined;
    await c.startWatching(runId, (f) => { generation = f.generation; });
    await Promise.resolve();
    if (generation === undefined) {
      cdp.pushFrame(301);
      await Promise.resolve();
    }
    if (generation === undefined) throw new Error('watch produced no generation');
    c.frameSeen(runId, generation);
    c.actorEnded('worker-r30');
    expect((await c.takeOver(runId)).ok).toBe(true);
  }

  it('does not deadlock cancellation behind an unwatch waiting for the action slot', async () => {
    const { provider, ended } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await openWatchedHuman(c);
    expect(await c.setCapture('run-r30', false)).toBe(false);
    expect(c.handBack('run-r30')).toBe(true);

    const restoreStarted = deferred();
    const allowRestore = deferred();
    const realSend = cdp.send;
    cdp.send = async (method: string, params?: Record<string, unknown>) => {
      if (method === 'Page.startScreencast') {
        restoreStarted.resolve();
        await allowRestore.promise;
      }
      return realSend.call(cdp, method, params);
    };

    const abort = new AbortController();
    const acting = c.controller(
      { kind: 'click', selector: '#after-hidden' },
      ctx('run-r30', 'worker-after', abort.signal),
    );
    await restoreStarted.promise;

    // The unwatch invalidates the view and then waits for the action slot which
    // `acting` still owns. Cancellation must not await teardown/watchQueue from
    // inside that same slot, or the three promises form a permanent cycle.
    const unwatching = c.stopWatching('run-r30');
    await Promise.resolve();
    abort.abort();
    allowRestore.resolve();

    const settled = await Promise.race([
      acting,
      new Promise<'hung'>((resolve) => setTimeout(() => resolve('hung'), 500)),
    ]);
    expect(settled, 'cancellation releases its slot instead of waiting on its own unwatch').not.toBe('hung');
    expect((settled as { ok?: boolean }).ok).toBe(false);
    await unwatching;
    await c.dispose();
    expect(ended, 'the provider session is eventually returned').toContain('sess-1');
  });

  it('forwards safe editing chords and refuses clipboard chords explicitly', async () => {
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await openWatchedHuman(c);

    const selected = await c.input('run-r30', {
      kind: 'key', key: 'a', modifiers: ['Control'],
    });
    expect(selected.ok).toBe(true);
    const keyCalls = cdp.calls.filter((call) => call.method === 'Input.dispatchKeyEvent');
    expect(keyCalls.at(-2)?.params).toMatchObject({
      type: 'rawKeyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2,
    });
    expect(keyCalls.at(-1)?.params).toMatchObject({ type: 'keyUp', modifiers: 2 });

    const before = cdp.calls.length;
    const copy = await c.input('run-r30', {
      kind: 'key', key: 'c', modifiers: ['Control'],
    });
    expect(copy.ok, 'remote copy would target the remote clipboard, so it is refused rather than faked').toBe(false);
    expect(copy.detail).toMatch(/shortcut.*not supported/i);
    expect(cdp.calls.length, 'a refused editing chord sends no CDP key event').toBe(before);
  });

  it('lets one long human event defer idle once, then lapses as soon as that same event unwinds', async () => {
    vi.useFakeTimers();
    try {
      const { provider } = fakeProvider();
      const c = new RemoteBrowserController({ provider });
      await openWatchedHuman(c);

      const gate = deferred();
      const realSend = cdp.send;
      cdp.send = async (method: string, params?: Record<string, unknown>) => {
        if (method === 'Input.insertText') await gate.promise;
        return realSend.call(cdp, method, params);
      };

      const typing = c.input('run-r30', { kind: 'text', text: 'x' });
      await vi.advanceTimersByTimeAsync(120_000);
      expect(c.humanHolds('run-r30'), 'the event that crossed the first deadline gets one grace interval').toBe(true);
      await vi.advanceTimersByTimeAsync(120_000);
      expect(c.humanHolds('run-r30'), 'ownership is not torn away while the CDP event is still landing').toBe(true);

      gate.resolve();
      await typing;
      await Promise.resolve();
      expect(c.humanHolds('run-r30'), 'the second deadline was pending, not renewed for another two minutes').toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});


describe('round 33 review regressions', () => {
  async function openWatchedHuman(c: InstanceType<typeof RemoteBrowserController>, runId: string) {
    await c.controller({ kind: 'click', selector: '#open' }, ctx(runId, 'worker-r33'));
    const frames: BrowserFrame[] = [];
    await c.startWatching(runId, (f) => frames.push(f));
    await Promise.resolve();
    if (!frames.length) cdp.pushFrame(3301);
    if (!frames.length) throw new Error('watch produced no frame');
    c.frameSeen(runId, frames.at(-1)!.generation);
    c.actorEnded('worker-r33');
    expect((await c.takeOver(runId)).ok).toBe(true);
  }

  function popupPage(url = 'https://popup.test/') {
    const popup = {
      ...page,
      closed: false,
      currentUrl: url,
      navHandlers: [] as Array<(frame: unknown) => void>,
      loadHandlers: [] as Array<() => void>,
      calls: [] as string[],
      closeCount: 0,
      keyboard: { press: async (k: string) => { popup.calls.push(`key:${k}`); } },
      context() { return pageContext; },
    } as typeof page;
    return popup;
  }

  it('bounds accepted Hide transitions behind a stalled human input', async () => {
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await openWatchedHuman(c, 'run-cap-bound');

    const gate = deferred();
    const realSend = cdp.send;
    let blocked = false;
    cdp.send = async (method: string, params?: Record<string, unknown>) => {
      if (method === 'Input.insertText' && !blocked) {
        blocked = true;
        await gate.promise;
      }
      return realSend.call(cdp, method, params);
    };

    const active = c.input('run-cap-bound', { kind: 'text', text: 'hold' });
    while (!blocked) await Promise.resolve();
    let settled = 0;
    const hides = Array.from({ length: 40 }, () => c.setCapture('run-cap-bound', false)
      .then((value) => { settled += 1; return value; }));
    await Promise.resolve();
    await Promise.resolve();
    expect(settled, 'overflow Hide requests are refused immediately instead of retaining waiters').toBeGreaterThan(0);
    expect(settled, 'the bounded prefix is still waiting for the action slot').toBeLessThan(40);

    gate.resolve();
    await active;
    await Promise.all(hides);
    cdp.send = realSend;
  });

  it('bounds a stalled watch lifecycle and still applies the newest overflow request', async () => {
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await c.controller({ kind: 'click', selector: '#open' }, ctx('run-watch-bound', 'worker'));

    cdpPerAttach = true;
    const gate = deferred();
    cdpGate = gate.promise;
    const requests: Array<Promise<unknown>> = [];
    requests.push(c.startWatching('run-watch-bound', () => {}));
    // Far more than the retained prefix. End on WATCH so final-state semantics
    // are observable even though the middle of the flood is coalesced.
    for (let i = 0; i < 40; i++) {
      requests.push(i % 2 === 0
        ? c.stopWatching('run-watch-bound')
        : c.startWatching('run-watch-bound', () => {}));
    }
    requests.push(c.startWatching('run-watch-bound', () => {}));

    gate.resolve();
    await Promise.all(requests);
    expect(cdpCreated, 'the lifecycle flood is bounded instead of replayed in full').toBeLessThan(30);
    const driven = await c.takeOver('run-watch-bound');
    expect(driven.ok, 'the newest watch request really became the final state').toBe(true);
    expect((await c.input('run-watch-bound', { kind: 'text', text: 'still-visible' })).ok).toBe(true);
  });

  it('refuses queued input when an earlier accepted event navigated the main frame', async () => {
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await openWatchedHuman(c, 'run-nav-input');

    const gate = deferred();
    const realSend = cdp.send;
    let first = true;
    cdp.send = async (method: string, params?: Record<string, unknown>) => {
      if (method === 'Input.insertText' && first) {
        first = false;
        await gate.promise;
        page.currentUrl = 'https://destination.test/';
        page.navHandlers.forEach((h) => h(MAIN_FRAME));
      }
      return realSend.call(cdp, method, params);
    };

    const one = c.input('run-nav-input', { kind: 'text', text: 'first' });
    await Promise.resolve();
    const two = c.input('run-nav-input', { kind: 'text', text: 'second' });
    await Promise.resolve();
    gate.resolve();
    expect((await one).ok).toBe(true);
    const refused = await two;
    expect(refused.ok, 'input aimed at the old document does not land in the destination').toBe(false);
    expect(refused.detail).toMatch(/page changed/i);
    expect(cdp.calls.filter((x) => x.method === 'Input.insertText')).toHaveLength(1);
    cdp.send = realSend;
  });

  it('does not let an in-flight popup attachment resurrect a watcher after unwatch', async () => {
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    cdpPerAttach = true;
    await openWatchedHuman(c, 'run-popup-unwatch');
    const openerCdp = cdp;
    const popup = popupPage();
    const frames = vi.fn();
    await c.startWatching('run-popup-unwatch', frames);
    await Promise.resolve();
    frames.mockClear();

    const attachGate = deferred();
    cdpGate = attachGate.promise;
    const realSend = openerCdp.send;
    openerCdp.send = async (method: string, params?: Record<string, unknown>) => {
      const out = await realSend.call(openerCdp, method, params);
      if (method === 'Input.dispatchMouseEvent' && params?.['type'] === 'mouseReleased') {
        pageContext.pageList = [page, popup];
      }
      return out;
    };

    const clicking = c.input('run-popup-unwatch', { kind: 'click', x: 0.5, y: 0.5 });
    for (let i = 0; i < 20 && cdpCreated < 3; i++) await Promise.resolve();
    const unwatching = c.stopWatching('run-popup-unwatch');
    await unwatching;
    attachGate.resolve();
    await clicking;

    const popupCdp = cdpSessions.at(-1)!;
    expect(popupCdp.detached, 'the attachment invalidated by unwatch is torn back down').toBe(true);
    popupCdp.pushFrame(3302, 'LATE-POPUP');
    expect(frames, 'no old callback is resurrected after the panel left').not.toHaveBeenCalled();
    openerCdp.send = realSend;
  });

  it('falls back to a surviving page when a followed popup closes itself', async () => {
    const { provider, created, ended } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    cdpPerAttach = true;
    await openWatchedHuman(c, 'run-popup-close');
    const openerCdp = cdp;
    const popup = popupPage('https://login.test/');
    pageContext.pageList = [page];

    const realSend = openerCdp.send;
    openerCdp.send = async (method: string, params?: Record<string, unknown>) => {
      const out = await realSend.call(openerCdp, method, params);
      if (method === 'Input.dispatchMouseEvent' && params?.['type'] === 'mouseReleased') {
        pageContext.pageList = [page, popup];
      }
      return out;
    };
    expect((await c.input('run-popup-close', { kind: 'click', x: 0.5, y: 0.5 })).ok).toBe(true);
    expect(c.handBack('run-popup-close')).toBe(true);

    popup.closed = true;
    pageContext.pageList = [page, popup];
    const result = await c.controller({ kind: 'click', selector: '#after-login' }, ctx('run-popup-close', 'worker-after'));
    expect(result.ok, 'the surviving opener is usable').toBe(true);
    expect(page.calls).toContain('click:#after-login');
    expect(popup.calls).not.toContain('click:#after-login');
    expect(created, 'closing a popup does not allocate a replacement provider session').toEqual(['sess-1']);
    expect(ended, 'nor throw away the authenticated session').toEqual([]);
    openerCdp.send = realSend;
  });
});


describe('round 34 view-boundary regressions', () => {
  it('does not grant a queued takeover after the viewer has left', async () => {
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    await c.controller({ kind: 'click', selector: '#open' }, ctx('run-A', 'w1'));
    await c.startWatching('run-A', () => {});
    cdp.pushFrame(1);

    const entered = deferred();
    const release = deferred();
    const realClick = page.click;
    page.click = async (selector: string) => {
      page.calls.push(`click:${selector}`);
      if (selector === '#slow') {
        entered.resolve();
        await release.promise;
      }
    };

    const acting = c.controller({ kind: 'click', selector: '#slow' }, ctx('run-A', 'w1'));
    await entered.promise;
    const takeover = c.takeOver('run-A');
    await Promise.resolve();

    // The person switches conversations while Take control is still waiting.
    // stopWatching invalidates the consumer immediately, before its detach can
    // take the action slot behind the same slow action.
    const unwatch = c.stopWatching('run-A');
    await Promise.resolve();
    release.resolve();

    expect((await acting).ok).toBe(true);
    const out = await takeover;
    expect(out.ok, 'a button from a view that no longer exists cannot acquire the human lease').toBe(false);
    expect(out.detail).toMatch(/view changed|not being watched/i);
    expect(c.humanHolds('run-A'), 'the hidden run remains available to the agent').toBe(false);
    await unwatch;
    page.click = realClick;
  });

  it('requires a fresh sight receipt after main-frame navigation', async () => {
    const { provider } = fakeProvider();
    const c = new RemoteBrowserController({ provider });
    const frames: BrowserFrame[] = [];
    const states: Array<{ human: boolean; capturing: boolean; confirmed: boolean }> = [];

    await c.controller({ kind: 'click', selector: '#open' }, ctx('run-A', 'w1'));
    c.onControlFor('run-A', (state) => states.push(state));
    await c.startWatching('run-A', (frame) => frames.push(frame));
    cdp.pushFrame(7, 'LOGIN');
    const login = frames.at(-1)!;
    c.frameSeen('run-A', login.generation);
    c.actorEnded('w1');
    expect((await c.takeOver('run-A')).ok).toBe(true);
    expect(await c.setCapture('run-A', false), 'the confirmed login page can be hidden').toBe(false);

    // A password submission can navigate while capture is deliberately off.
    // The receipt for LOGIN must not vouch for the MFA document.
    await page.goto('https://mfa.test/');
    expect(states.at(-1)?.confirmed, 'navigation immediately invalidates sight').toBe(false);
    const blind = await c.input('run-A', { kind: 'text', text: '123456' });
    expect(blind.ok, 'blind input stays shut on a document this watch has never seen').toBe(false);
    expect(cdp.calls.filter((x) => x.method === 'Input.insertText').map((x) => x.params?.['text']))
      .not.toContain('123456');

    // Showing produces a frame under the NEW sight generation. Only its receipt
    // can reopen Hide/blind typing.
    expect(await c.setCapture('run-A', true)).toBe(true);
    await Promise.resolve();
    const mfa = frames.at(-1)!;
    expect(mfa.generation, 'navigation creates a new receipt namespace').not.toBe(login.generation);
    expect(states.at(-1)?.confirmed, 'a delivered frame is not yet a viewer receipt').toBe(false);
    c.frameSeen('run-A', mfa.generation);
    expect(states.at(-1)?.confirmed).toBe(true);
    expect(await c.setCapture('run-A', false)).toBe(false);
    expect((await c.input('run-A', { kind: 'text', text: '123456' })).ok).toBe(true);
  });
});

describe('page views and refs', () => {
  it('recognizes compound sensitive labels without matching ordinary shipping labels', async () => {
    const { PRIVATE_LABEL } = await import('./controller.js');
    for (const label of ['pinCode', 'userPinCode', 'cardNumber', 'cvvCode', 'cardCvvCode', 'cvcCode', 'securityCode', 'verificationCode', 'authCode', 'otpCode', 'signInCode']) {
      expect(PRIVATE_LABEL.test(label), label).toBe(true);
    }
    for (const label of ['Shipping info', 'Spinner size']) expect(PRIVATE_LABEL.test(label), label).toBe(false);
  });
  /** What the fake page's AI snapshot says the page holds. */
  let snapshot = '';
  let snapshotFails = false;
  /** What the privacy check finds in the page itself: a field on screen, an error, or no answer. */
  let privateOnScreen: boolean | null | 'throws' = false;
  /**
   * What each sub-frame's privacy check finds, and where its iframe sits (on
   * screen unless given). `gone` throws from a frame that has left the page;
   * `throws` from one still on it.
   */
  let subFrames: Array<boolean | null | 'throws' | 'gone' | { found: boolean; y: number }> = [];
  let shotFails = false;
  /** A private field found only by its label, not by any attribute. */
  let labelledOnly = false;
  /** One found only by its placeholder. */
  let placeholderOnly = false;
  let placeholderText = 'Card number';
  /** Refs the fake page can still resolve, whatever the last view listed. */
  let liveRefs = new Set<string>();
  let nativeOptionValues: string[] = [];
  const extra = page as unknown as Record<string, unknown>;

  /**
   * A JPEG's headers: enough for its size to be read, as a real one's is.
   * `shade` stands for what is in the picture: two of the same size and shade
   * are the same picture.
   */
  const jpeg = (width: number, height: number, shade = 0) => new Uint8Array([
    0xff, 0xd8,
    0xff, 0xe0, 0x00, 0x04, 0x00, shade,
    0xff, 0xc0, 0x00, 0x0b, 0x08, height >> 8, height & 0xff, width >> 8, width & 0xff, 0x01, 0x01, 0x11, 0x00,
    0xff, 0xd9,
  ]);
  let SHOT = jpeg(1280, 800);
  const SHOT64 = Buffer.from(jpeg(1280, 800)).toString('base64');
  /** What the marks come back as: the same size, other pixels. */
  const MARKED64 = Buffer.from(jpeg(1280, 800, 9)).toString('base64');

  const BOOKING = [
    '- main [ref=e1] [box=0,0,1280,1600]:',
    '  - button "Account" [ref=e5] [box=84,0,32,25]',
    '  - textbox "Password" [ref=e9] [box=189,96,185,21]: hunter2',
    '  - combobox "Party size" [ref=e11] [box=567,97,74,19]:',
    '    - option "2 people" [selected] [box=0,0,0,0]',
    '  - button "Reserve 7:30 pm" [ref=e14] [box=0,1200,118,21]',
  ].join('\n');

  beforeEach(() => {
    snapshot = BOOKING;
    nativeOptionValues = [];
    snapshotFails = false;
    privateOnScreen = false;
    subFrames = [];
    shotFails = false;
    labelledOnly = false;
    placeholderOnly = false;
    placeholderText = 'Card number';
    SHOT = jpeg(1280, 800);
    liveRefs = new Set(['e5', 'e9', 'e11', 'e14']);
    extra['ariaSnapshot'] = async (opts: unknown) => {
      page.calls.push(`snapshot:${JSON.stringify(opts)}`);
      if (snapshotFails) throw new Error('snapshot timed out');
      return snapshot;
    };
    /**
     * A frame as the privacy check reads it: through Playwright's queries,
     * never the page's own JavaScript. What it finds is boxed at `y`.
     */
    const scanned = (found: boolean | null | 'throws' | 'gone', y: number) => ({
      evaluate: async () => { throw new Error('the privacy check must not run in the page\'s own world'); },
      getByLabel: (label: RegExp) => ({
        count: async () => {
          if (!label.test('Verification code')) throw new Error(`unexpected label ${label}`);
          return found === true && labelledOnly ? 1 : 0;
        },
        nth: () => ({ boundingBox: async () => ({ x: 10, y: y + 5, width: 100, height: 20 }) }),
      }),
      getByPlaceholder: (text: RegExp) => ({
        count: async () => {
          if (!text.test('Card number')) throw new Error(`unexpected placeholder ${text}`);
          return found === true && placeholderOnly && text.test(placeholderText) ? 1 : 0;
        },
        nth: () => ({ boundingBox: async () => ({ x: 10, y: y + 5, width: 100, height: 20 }) }),
      }),
      locator: (selector: string) => ({
        count: async () => {
          page.calls.push('privacy');
          if (!selector.includes('one-time-code') || !selector.includes('iframe[src*="stripe" i]')) throw new Error(`unexpected query ${selector}`);
          if (found === 'throws' || found === 'gone' || found === null) throw new Error('Execution context was destroyed');
          return found && !labelledOnly && !placeholderOnly ? 1 : 0;
        },
        nth: () => ({ boundingBox: async () => ({ x: 10, y: y + 5, width: 100, height: 20 }) }),
      }),
    });
    extra['evaluate'] = async (expression: string) => {
      if (expression.startsWith('window.scrollBy')) { page.calls.push(`eval:${expression}`); return undefined; }
      return { width: 1280, height: 800, scrollX: 0, scrollY: 0, scrollHeight: 1600 };
    };
    extra['frames'] = () => [
      scanned(privateOnScreen, 0),
      ...subFrames.map((frame) => {
        const placed = frame !== null && typeof frame === 'object';
        const found = placed ? frame.found : frame;
        const y = placed ? frame.y : 100;
        return {
          ...scanned(found, y),
          frameElement: async () => ({ boundingBox: async () => ({ x: 0, y, width: 200, height: 40 }) }),
          isDetached: () => found === 'gone',
        };
      }),
    ];
    extra['screenshot'] = async (opts: unknown) => {
      page.calls.push(`shot:${JSON.stringify(opts)}`);
      if (shotFails) throw new Error('Target closed');
      return SHOT;
    };
    extra['waitForLoadState'] = async (state: string) => { page.calls.push(`settle:${state}`); };
    extra['locator'] = (selector: string) => {
      const record = (what: string) => async (...args: unknown[]) => {
        page.calls.push(`${selector} ${what}${args.length && typeof args[0] === 'string' ? `=${args[0]}` : ''}`);
        return what === 'innerText' ? 'located text' : undefined;
      };
      return {
        locator: () => ({
          count: async () => nativeOptionValues.length,
          nth: (index: number) => ({ getAttribute: async () => nativeOptionValues[index] ?? null, textContent: async () => `Choice ${index}` }),
        }),
        count: async () => {
          const ref = /^aria-ref=(.+)$/.exec(selector)?.[1];
          return ref === undefined || liveRefs.has(ref) ? 1 : 0;
        },
        click: async (opts?: { trial?: boolean }) => { if (!opts?.trial) await record('click')(); },
        fill: record('fill'),
        press: record('press'),
        hover: async (opts?: { trial?: boolean }) => { if (!opts?.trial) await record('hover')(); },
        evaluate: async (fn: (node: { nodeName: string }) => boolean) => fn({ nodeName: 'SELECT' }),
        selectOption: async (option: unknown) => {
          page.calls.push(`${selector} selectOption=${typeof option === 'string' ? option : `label:${(option as { label: string }).label}`}`);
        },
        scrollIntoViewIfNeeded: record('scrollIntoView'),
        waitFor: record('waitFor'),
        innerText: record('innerText'),
        async elementHandle() {
          const locator = this;
          const element: Record<string, unknown> = { dispose: async () => {}, waitForElementState: async (_state: string, opts: unknown) => locator.waitFor(opts) };
          for (const method of ['click', 'fill', 'press', 'hover', 'selectOption', 'scrollIntoViewIfNeeded', 'innerText', 'evaluate'] as const) {
            element[method] = (...args: unknown[]) => (locator[method] as (...a: unknown[]) => Promise<unknown>)(...args);
          }
          return element;
        },
      };
    };
  });

  afterEach(() => {
    for (const k of ['ariaSnapshot', 'evaluate', 'waitForLoadState', 'locator', 'screenshot', 'frames']) delete extra[k];
  });

  const controller = () => new RemoteBrowserController({ provider: fakeProvider().provider, settleQuietMs: 0 });

  it('offers page views only with a Playwright that can write them', async () => {
    const { pageViewsIn } = await import('./controller.js');
    for (const version of ['1.60.0', '1.62.1', '1.60.0-beta-1', '2.0.0']) expect(pageViewsIn(version), version).toBe(true);
    for (const version of ['1.59.3', '1.40.0', '0.99.0', 'next', '', undefined]) expect(pageViewsIn(version), String(version)).toBe(false);
  });

  it('says what it offers, so the tool can offer refs and screenshots', () => {
    expect(controller().features).toEqual({ pageView: true, screenshots: true, marked: true });
  });

  it('describes the page from Playwright\'s AI snapshot, with boxes', async () => {
    const c = controller();
    const out = await c.controller({ kind: 'observe' }, ctx('run', 'w1'));
    expect(out.ok).toBe(true);
    expect(page.calls).toContain('snapshot:{"mode":"ai","boxes":true,"timeout":5000}');
    expect(out.view!.text).toContain('[Page view 1]');
    expect(out.view!.text).toContain('[e5] button "Account"');
    expect(out.view!.text).toContain('[e11] combobox "Party size": "2 people"');
    expect(out.view!.text).toContain('Further down:\n[e14] button "Reserve 7:30 pm"');
    expect(out.view!.labels).toEqual({
      e5: 'button "Account"', e9: 'textbox "Password"', e11: 'combobox "Party size"', e14: 'button "Reserve 7:30 pm"',
    });
    // Never the value — the snapshot carries a password field's contents.
    expect(JSON.stringify(out)).not.toContain('hunter2');
  });

  it('numbers its views', async () => {
    const c = controller();
    await c.controller({ kind: 'observe' }, ctx('run', 'w1'));
    const second = await c.controller({ kind: 'observe' }, ctx('run', 'w1'));
    expect(second.view!.text.startsWith('[Page view 2]')).toBe(true);
  });

  it('acts on a ref through Playwright\'s own aria-ref locator, and names it', async () => {
    const c = controller();
    await c.controller({ kind: 'observe' }, ctx('run', 'w1'));
    page.calls = [];
    const out = await c.controller({ kind: 'click', ref: 'e14' }, ctx('run', 'w1'));
    expect(out.ok).toBe(true);
    // Described again first, to check e14 is still what the view called it.
    expect(page.calls).toEqual([expect.stringMatching(/^snapshot:/), 'aria-ref=e14 click']);
    expect(out.detail).toBe('Clicked button "Reserve 7:30 pm" (e14)');
  });

  it('refuses a ref whose control the page has renamed since the view, and shows the page as it is', async () => {
    // Playwright resolves a ref to its element whatever the element now says.
    const c = controller();
    await c.controller({ kind: 'observe' }, ctx('run', 'w1'));
    snapshot = BOOKING.replace('Reserve 7:30 pm', 'Cancel reservation');
    page.calls = [];
    const out = await c.controller({ kind: 'click', ref: 'e14' }, ctx('run', 'w1'));
    expect(out.ok).toBe(false);
    expect(out.detail).toContain('e14 is now button "Cancel reservation", not button "Reserve 7:30 pm"');
    expect(out.view!.text).toContain('[e14] button "Cancel reservation"');
    expect(page.calls).not.toContain('aria-ref=e14 click');
  });

  it('refuses a named link whose destination changed while retaining its label', async () => {
    snapshot = '- link "Continue" [ref=e5] [box=0,0,100,20]:\n  - /url: /next-step';
    const c = controller();
    await c.controller({ kind: 'observe' }, ctx('run', 'w1'));
    snapshot = snapshot.replace('/next-step', 'https://elsewhere.test/other-account');
    page.calls = [];
    expect((await c.controller({ kind: 'click', ref: 'e5' }, ctx('run', 'w1'))).ok).toBe(false);
    expect(page.calls).not.toContain('aria-ref=e5 click');
  });

  it('refuses navigation or reload landing during ref revalidation', async () => {
    const locate = extra['locator'] as (s: string) => Record<string, unknown>;
    const snap = extra['ariaSnapshot'] as (opts: unknown) => Promise<string>;
    for (const phase of ['count', 'snapshot', 'binding']) {
      for (const url of ['https://elsewhere.test/', 'https://start.test/']) {
        const c = controller();
        const session = `racing-${phase}-${url}`;
        const seen = await c.controller({ kind: 'observe' }, ctx(session, 'w1'));
        let moved = false;
        const move = async () => { if (!moved) { moved = true; await page.goto(url); } };
        if (phase === 'count') extra['locator'] = (selector: string) => ({ ...locate(selector), count: async () => { await move(); return 1; } });
        else if (phase === 'snapshot') extra['ariaSnapshot'] = async (opts: unknown) => { await move(); return snap(opts); };
        else extra['locator'] = (selector: string) => ({ ...locate(selector), async elementHandle() { await move(); return (locate(selector).elementHandle as () => Promise<unknown>).call(this); } });
        page.calls = [];
        const out = await c.controller({ kind: 'click', ref: 'e5', expectDocument: seen.document }, ctx(session, 'w1'));
        expect(out.ok, `${phase} ${url}`).toBe(false);
        expect(page.calls).not.toContain('aria-ref=e5 click');
        extra['locator'] = locate;
        extra['ariaSnapshot'] = snap;
      }
    }
  });

  it('refuses frame and history navigation during element binding', async () => {
    const locate = extra['locator'] as (s: string) => Record<string, unknown>;
    snapshot = `${BOOKING}\n  - iframe [ref=e20] [box=0,300,400,100]:\n    - button "Next" [ref=f1e2] [box=8,8,40,20]`;
    liveRefs.add('f1e2');
    const c = controller();
    await c.controller({ kind: 'observe' }, ctx('run', 'w1'));
    extra['locator'] = (selector: string) => ({ ...locate(selector), async elementHandle() {
      page.navigateSubframe();
      return (locate(selector).elementHandle as () => Promise<unknown>).call(this);
    } });
    page.calls = [];
    expect((await c.controller({ kind: 'click', ref: 'f1e2' }, ctx('run', 'w1'))).ok).toBe(false);
    expect(page.calls).not.toContain('aria-ref=f1e2 click');
    extra['locator'] = (selector: string) => ({ ...locate(selector), async elementHandle() {
      page.replaceState('https://start.test/#details');
      return (locate(selector).elementHandle as () => Promise<unknown>).call(this);
    } });
    expect((await c.controller({ kind: 'click', ref: 'e5' }, ctx('run', 'w1'))).ok).toBe(false);
  });

  it('refuses a ref renamed only past what its label shows', async () => {
    // Both names cut to the same label; the words that differ come after it.
    const start = 'Review the plan, the billing details and the terms of service before you choose to ';
    snapshot = BOOKING.replace('Reserve 7:30 pm', `${start}keep the subscription`);
    const c = controller();
    await c.controller({ kind: 'observe' }, ctx('run', 'w1'));
    snapshot = BOOKING.replace('Reserve 7:30 pm', `${start}cancel the subscription`);
    page.calls = [];
    const out = await c.controller({ kind: 'click', ref: 'e14' }, ctx('run', 'w1'));
    expect(out.ok).toBe(false);
    expect(out.detail).toMatch(/^e14 \(button "Review the plan.*…"\) has changed or gone since the page view, so it was not used/);
    expect(page.calls).not.toContain('aria-ref=e14 click');
  });

  it('refuses a ref inside a frame once a frame has loaded something else', async () => {
    // Playwright numbers a frame's refs within its document: the next
    // snapshot gives the new document's controls the old refs.
    // After its first document, the page's own refs carry a prefix too:
    // which are in a frame is told by the snapshot, not the ref.
    snapshot = `${BOOKING}\n  - button "Book" [ref=f4e30] [box=0,200,60,20]\n  - iframe [ref=e20] [box=0,300,400,100]:\n    - button "Pay" [ref=f1e2] [box=8,308,40,20]`;
    liveRefs.add('f1e2');
    liveRefs.add('f4e30');
    const c = controller();
    await c.controller({ kind: 'observe' }, ctx('run', 'w1'));
    page.navigateSubframe();
    page.calls = [];
    for (const kind of ['hover', 'click'] as const) {
      const out = await c.controller({ kind, ref: 'f1e2' }, ctx('run', 'w1'));
      expect(out.ok, kind).toBe(false);
      expect(out.detail, kind).toContain('A frame on the page has loaded something else since the page view, so f1e2 may not be what it was');
    }
    expect(page.calls.filter((x) => x.startsWith('aria-ref=f1e2'))).toEqual([]);
    // The page's own controls are in no frame.
    expect((await c.controller({ kind: 'click', ref: 'e5' }, ctx('run', 'w1'))).ok).toBe(true);
    expect((await c.controller({ kind: 'click', ref: 'f4e30' }, ctx('run', 'w1'))).ok).toBe(true);
  });

  it('refuses a ref inside a frame that loads something else while it is checked', async () => {
    snapshot = `${BOOKING}\n  - iframe [ref=e20] [box=0,300,400,100]:\n    - button "Pay" [ref=f1e2] [box=8,308,40,20]`;
    liveRefs.add('f1e2');
    const c = controller();
    await c.controller({ kind: 'observe' }, ctx('run', 'w1'));
    const look = extra['ariaSnapshot'] as (opts: unknown) => Promise<string>;
    extra['ariaSnapshot'] = async (opts: unknown) => { page.navigateSubframe(); return look(opts); };
    page.calls = [];
    const out = await c.controller({ kind: 'click', ref: 'f1e2' }, ctx('run', 'w1'));
    expect(out.ok).toBe(false);
    expect(out.detail).toContain('A frame on the page has loaded something else since the page view');
    expect(page.calls).not.toContain('aria-ref=f1e2 click');
  });

  it('looks again when an app changes its route while the page is described', async () => {
    const c = controller();
    const look = extra['ariaSnapshot'] as (opts: unknown) => Promise<string>;
    let moves = 1;
    extra['ariaSnapshot'] = async (opts: unknown) => {
      const said = await look(opts);
      // The cart was described; the app is at the account by the time it is done.
      if (moves-- > 0) {
        page.replaceState('https://start.test/account');
        snapshot = BOOKING.replace('Reserve 7:30 pm', 'Delete account');
      }
      return said;
    };
    const out = await c.controller({ kind: 'observe' }, ctx('run', 'w1'));
    expect(page.calls.filter((x) => x.startsWith('snapshot:'))).toHaveLength(2);
    expect(out.view!.text).toContain('https://start.test/account');
    expect(out.view!.text).toContain('[e14] button "Delete account"');
    // One that will not hold still is not described at all.
    extra['ariaSnapshot'] = async (opts: unknown) => {
      const said = await look(opts);
      page.replaceState(`https://start.test/step/${Math.random()}`);
      return said;
    };
    const moving = await c.controller({ kind: 'observe' }, ctx('run', 'w1'));
    expect(moving.ok).toBe(false);
    expect(moving.view).toBeUndefined();
  });

  it('chooses an option by the text the view showed, as the page labels it', async () => {
    const long = 'Join the waiting list and we will text you when a table is free';
    snapshot = BOOKING.replace('    - option "2 people" [selected] [box=0,0,0,0]', [
      '    - option "2 people" [selected] [box=0,0,0,0]',
      '    - option "Continue [recommended]" [box=0,0,0,0]',
      `    - option "${long}" [box=0,0,0,0]`,
    ].join('\n'));
    const c = controller();
    const seen = await c.controller({ kind: 'observe' }, ctx('run', 'w1'));
    const shown = /\[e11\][^\n]*\(options "2 people", "Continue \(recommended\)", "([^"]+)"\)/.exec(seen.view!.text);
    expect(shown?.[1]).toMatch(/^Join the waiting list.*…$/);
    page.calls = [];
    for (const value of ['Continue (recommended)', shown![1]!, '6 people']) {
      expect((await c.controller({ kind: 'select_option', ref: 'e11', value }, ctx('run', 'w1'))).ok, value).toBe(true);
    }
    // One the view did not show goes as it is: it can only be an option's text.
    expect(page.calls.filter((x) => x.includes('selectOption'))).toEqual([
      'aria-ref=e11 selectOption=label:Continue [recommended]',
      `aria-ref=e11 selectOption=label:${long}`,
      'aria-ref=e11 selectOption=label:6 people',
    ]);
  });

  it('chooses no option where two read the same in the view', async () => {
    snapshot = BOOKING.replace('    - option "2 people" [selected] [box=0,0,0,0]', [
      '    - option "Keep [all]" [selected] [box=0,0,0,0]',
      '    - option "Keep (all)" [box=0,0,0,0]',
    ].join('\n'));
    const c = controller();
    await c.controller({ kind: 'observe' }, ctx('run', 'w1'));
    page.calls = [];
    const out = await c.controller({ kind: 'select_option', ref: 'e11', value: 'Keep (all)' }, ctx('run', 'w1'));
    expect(out.ok).toBe(false);
    expect(out.detail).toContain('More than one option in combobox "Party size" (e11) reads "Keep (all)"');
    expect(page.calls.filter((x) => x.includes('selectOption'))).toEqual([]);
  });

  it('refuses two distinct options with the exact same original label', async () => {
    snapshot = BOOKING.replace('    - option "2 people" [selected] [box=0,0,0,0]', [
      '    - option "Continue" [selected] [box=0,0,0,0]',
      '    - option "Continue" [box=0,0,0,0]',
    ].join('\n'));
    const c = controller();
    await c.controller({ kind: 'observe' }, ctx('run', 'w1'));
    page.calls = [];
    const out = await c.controller({ kind: 'select_option', ref: 'e11', value: 'Continue' }, ctx('run', 'w1'));
    expect(out.ok).toBe(false);
    expect(out.detail).toContain('More than one option in combobox "Party size" (e11) reads "Continue"');
    expect(page.calls.filter((x) => x.includes('selectOption'))).toEqual([]);
  });

  it('checks the name only before an action that can set something off', async () => {
    // A hover is one: its mouse events can open a menu or load a page.
    const c = controller();
    await c.controller({ kind: 'observe' }, ctx('run', 'w1'));
    page.calls = [];
    await c.controller({ kind: 'extract_text', ref: 'e14' }, ctx('run', 'w1'));
    expect(page.calls.filter((x) => x.startsWith('snapshot:'))).toEqual([]);
    await c.controller({ kind: 'hover', ref: 'e5' }, ctx('run', 'w1'));
    expect(page.calls.filter((x) => x.startsWith('snapshot:'))).not.toEqual([]);
  });

  it('refuses a toggle whose state changed after the shown view', async () => {
    for (const [role, state] of [['checkbox', 'checked'], ['switch', 'checked'], ['button', 'pressed'], ['tab', 'selected'], ['button', 'expanded']]) {
      snapshot = `- ${role} "Toggle" [ref=e5] [box=84,0,32,25]`;
      const c = controller();
      await c.controller({ kind: 'observe' }, ctx(`state-${role}-${state}`, 'w1'));
      snapshot = `${snapshot} [${state}]`;
      page.calls = [];
      const out = await c.controller({ kind: 'click', ref: 'e5' }, ctx(`state-${role}-${state}`, 'w1'));
      expect(out.ok, `${role} ${state}`).toBe(false);
      expect(page.calls).not.toContain('aria-ref=e5 click');
    }
  });

  it('rechecks approved state after waiting for a ref click to become actionable', async () => {
    snapshot = '- checkbox "Remember" [disabled] [ref=e5] [box=84,0,32,25]';
    const c = controller();
    await c.controller({ kind: 'observe' }, ctx('run', 'w1'));
    const locate = extra['locator'] as (s: string) => Record<string, unknown>;
    let clicked = false;
    extra['locator'] = (selector: string) => ({ ...locate(selector),
      async click(opts: { trial?: boolean }) {
        // The browser waits for enablement. In that interval the page also
        // checks the box, changing what a real click would do.
        await Promise.resolve();
        snapshot = '- checkbox "Remember" [checked] [ref=e5] [box=84,0,32,25]';
        if (!opts.trial) clicked = true;
      },
    });
    const out = await c.controller({ kind: 'click', ref: 'e5' }, ctx('run', 'w1'));
    expect(out.ok).toBe(false);
    expect(clicked).toBe(false);
    expect(out.view?.text).toContain('checked');
  });

  it('does not wait again at length to send a ref click that was checked', async () => {
    // Ready for the first trial, then checked: by the time it is to be sent
    // the control has gone unready, and waiting it out would click whatever
    // it became. It is checked again only for a moment, then not used.
    snapshot = '- checkbox "Remember" [ref=e5] [box=84,0,32,25]';
    const c = controller();
    await c.controller({ kind: 'observe' }, ctx('run', 'w1'));
    const locate = extra['locator'] as (s: string) => Record<string, unknown>;
    let waited = 0;
    let clicked = false;
    let trials = 0;
    extra['locator'] = (selector: string) => ({ ...locate(selector),
      async click(opts: { trial?: boolean; timeout?: number }) {
        // The first trial is the check against the view; the second is the
        // wait just before sending. Told apart by order, not by its timeout:
        // the send wait grows with the measured link time, which is not 0 ms
        // on a busy machine even against this stub.
        if (opts.trial && trials++ === 0) return;
        if (!opts.trial) { clicked = true; return; }
        waited = opts.timeout ?? Infinity;
        const err = new Error(`elementHandle.click: Timeout ${waited}ms exceeded.`);
        err.name = 'TimeoutError';
        throw err;
      },
    });
    const out = await c.controller({ kind: 'click', ref: 'e5', timeoutMs: 30_000 }, ctx('run', 'w1'));
    expect(out.ok).toBe(false);
    expect(out.detail).toContain('stopped being ready to use after it was checked, so it was not used');
    // A moment (500 ms plus a few exchanges with the page), never the 30 s the
    // action allowed.
    expect(waited).toBeGreaterThan(0);
    expect(waited).toBeLessThan(2_000);
    expect(clicked).toBe(false);
  });

  it('gives a checked ref click time for a slow link to the browser, in exchanges rather than a fixed time', async () => {
    // The user's own Chrome through the relay: every exchange with the page
    // takes a while. A fixed 500 ms refused every click there as "not ready"
    // although nothing had changed; the moment it may wait grows with the link.
    snapshot = '- button "Go" [ref=e5] [box=84,0,32,25]';
    const c = controller();
    await c.controller({ kind: 'observe' }, ctx('run', 'w1'));
    const evaluate = extra['evaluate'] as (e: string) => Promise<unknown>;
    extra['evaluate'] = async (expression: string) => {
      if (expression === '0') await new Promise((r) => setTimeout(r, 60));
      return evaluate(expression);
    };
    const locate = extra['locator'] as (s: string) => Record<string, unknown>;
    const waits: number[] = [];
    let clicked = false;
    extra['locator'] = (selector: string) => ({ ...locate(selector),
      async click(opts: { trial?: boolean; timeout?: number }) {
        if (opts.trial) waits.push(opts.timeout ?? Infinity);
        else clicked = true;
      },
    });
    const out = await c.controller({ kind: 'click', ref: 'e5', timeoutMs: 30_000 }, ctx('run', 'w1'));
    expect(out.ok, out.detail).toBe(true);
    expect(clicked).toBe(true);
    // The second, short check: more than the fixed moment, far less than the action's own wait.
    expect(waits[1]).toBeGreaterThan(500 + 20 * 50);
    expect(waits[1]).toBeLessThan(500 + 20 * 1_000 + 1);
  });

  it('moves the pointer aside and waits once more when something it brought up covers the control', async () => {
    // A video preview the last action's hover left over the grid: the control
    // never "receives events" while it is there.
    snapshot = '- link "Video 2" [ref=e5] [box=84,0,32,25]';
    const c = controller();
    await c.controller({ kind: 'observe' }, ctx('run', 'w1'));
    const locate = extra['locator'] as (s: string) => Record<string, unknown>;
    const moves: Array<[number, number]> = [];
    extra['mouse'] = { move: async (x: number, y: number) => { moves.push([x, y]); } };
    let trials = 0;
    let clicked = false;
    extra['locator'] = (selector: string) => ({ ...locate(selector),
      async click(opts: { trial?: boolean }) {
        if (!opts.trial) { clicked = true; return; }
        trials += 1;
        if (trials === 1 && moves.length === 0) {
          const err = new Error('elementHandle.click: Timeout 10000ms exceeded.\nCall log:\n  - <ytd-video-preview id="p"> intercepts pointer events');
          err.name = 'TimeoutError';
          throw err;
        }
      },
    });
    const out = await c.controller({ kind: 'click', ref: 'e5' }, ctx('run', 'w1'));
    delete extra['mouse'];
    expect(out.ok, out.detail).toBe(true);
    expect(moves).toEqual([[0, 0]]);
    expect(clicked).toBe(true);
  });

  it('does not use a control that changed during that longer moment', async () => {
    // Disabled after the check, enabled again already checked: the longer
    // wait would let the click untick it. Its state is read just after the
    // check and again once it is ready; changed, it is not used.
    snapshot = '- checkbox "Remember me" [ref=e5] [box=84,0,32,25]';
    for (const [states, used] of [[['unchecked', 'checked'], false], [['unchecked', 'unchecked'], true]] as const) {
      const c = controller();
      await c.controller({ kind: 'observe' }, ctx('run', 'w1'));
      const evaluate = extra['evaluate'] as (e: string) => Promise<unknown>;
      extra['evaluate'] = async (expression: string) => {
        if (expression === '0') await new Promise((r) => setTimeout(r, 60));
        return evaluate(expression);
      };
      const locate = extra['locator'] as (s: string) => Record<string, unknown>;
      let read = 0;
      let clicked = false;
      extra['locator'] = (selector: string) => ({ ...locate(selector),
        async evaluate(fn: (node: Record<string, unknown>) => unknown) {
          const checked = states[Math.min(read++, 1)] === 'checked';
          return fn({ nodeName: 'INPUT', checked, getAttribute: () => null, textContent: '' });
        },
        async click(opts: { trial?: boolean }) { if (!opts.trial) clicked = true; },
      });
      const out = await c.controller({ kind: 'click', ref: 'e5', timeoutMs: 30_000 }, ctx('run', 'w1'));
      expect(out.ok, out.detail).toBe(used);
      expect(clicked).toBe(used);
      if (!used) expect(out.detail).toContain('changed while it was being made ready, so it was not used');
      extra['evaluate'] = evaluate;
      extra['locator'] = locate;
    }
  });

  it('sends a checked ref click without waiting for the page it loads', async () => {
    // A Pay button whose handler runs and starts a slow navigation: the
    // click went, and must be reported as done, not as not used.
    const c = controller();
    await c.controller({ kind: 'observe' }, ctx('run', 'w1'));
    const locate = extra['locator'] as (s: string) => Record<string, unknown>;
    const sent: Array<Record<string, unknown>> = [];
    extra['locator'] = (selector: string) => ({ ...locate(selector),
      async click(opts: { trial?: boolean; noWaitAfter?: boolean }) {
        if (!opts.trial) sent.push({ ...opts });
      },
    });
    const out = await c.controller({ kind: 'click', ref: 'e5' }, ctx('run', 'w1'));
    expect(sent).toEqual([expect.objectContaining({ noWaitAfter: true })]);
    expect(out.ok).toBe(true);
    expect(out.detail).toContain('Clicked');
  });

  it('reports a ref click that timed out while being sent as unknown, never as not used', async () => {
    const c = controller();
    await c.controller({ kind: 'observe' }, ctx('run', 'w1'));
    const locate = extra['locator'] as (s: string) => Record<string, unknown>;
    extra['locator'] = (selector: string) => ({ ...locate(selector),
      async click(opts: { trial?: boolean }) {
        if (opts.trial) return;
        // The handler ran; the browser did not confirm in time.
        const err = new Error('elementHandle.click: Timeout 500ms exceeded.');
        err.name = 'TimeoutError';
        throw err;
      },
    });
    const out = await c.controller({ kind: 'click', ref: 'e5' }, ctx('run', 'w1'));
    expect(out.ok).toBe(false);
    expect(out.detail).not.toContain('was not used');
    expect(out.detail).toContain('may or may not have been used');
    expect(out.detail).toContain('Do not repeat it');
  });

  it('does not let a key press whose outcome is unknown be sent again before observing', async () => {
    // Enter on a field whose handler pays, then keeps the page busy: the
    // browser cannot confirm the press in time, though the payment went.
    const c = controller();
    await c.controller({ kind: 'observe' }, ctx('run', 'w1'));
    const locate = extra['locator'] as (s: string) => Record<string, unknown>;
    let paid = 0;
    extra['locator'] = (selector: string) => ({ ...locate(selector),
      async press(_key: string, opts: { noWaitAfter?: boolean }) {
        expect(opts.noWaitAfter).toBe(true);
        paid++;
        const err = new Error('elementHandle.press: Timeout 500ms exceeded.');
        err.name = 'TimeoutError';
        throw err;
      },
    });
    const first = await c.controller({ kind: 'press', ref: 'e9', key: 'Enter' }, ctx('run', 'w1'));
    expect(first.ok).toBe(false);
    expect(first.indeterminate).toBe(true);
    expect(first.detail).toContain('Enter on');
    expect(first.detail).toContain('may or may not have been used');
    expect(first.detail).not.toContain('was not used');
    const again = await c.controller({ kind: 'press', ref: 'e9', key: 'Enter' }, ctx('run', 'w1'));
    expect(again.ok).toBe(false);
    expect(again.detail).toContain('Call observe first');
    expect(paid).toBe(1);
  });

  it('tells a selector action that never found its control from one that may have gone', async () => {
    const c = controller();
    await c.controller({ kind: 'observe' }, ctx('run', 'w1'));
    const timeout = (what: string) => Object.assign(new Error(`${what}: Timeout 10000ms exceeded.`), { name: 'TimeoutError' });
    const { press, waitForSelector } = page;
    let stage: 'ready' | 'send' = 'ready';
    let sentClicks = 0;
    page.click = async (_selector: string, opts?: { trial?: boolean; noWaitAfter?: boolean }) => {
      if (opts?.trial) { if (stage === 'ready') throw timeout('page.click'); return; }
      expect(opts?.noWaitAfter).toBe(true);
      sentClicks++;
      throw timeout('page.click');
    };
    page.waitForSelector = async () => { throw timeout('page.waitForSelector'); };
    try {
      // Not found in time: nothing was sent, an ordinary failure.
      const missing = await c.controller({ kind: 'click', selector: '#pay' }, ctx('run', 'w1'));
      expect(missing.ok).toBe(false);
      expect(missing.indeterminate).toBeUndefined();
      expect(sentClicks).toBe(0);
      const noField = await c.controller({ kind: 'press', selector: '#card', key: 'Enter' }, ctx('run', 'w1'));
      expect(noField.ok).toBe(false);
      expect(noField.indeterminate).toBeUndefined();
      // Found and clicked, then unconfirmed: unknown, and the view is dropped.
      stage = 'send';
      const sent = await c.controller({ kind: 'click', selector: '#pay' }, ctx('run', 'w1'));
      expect(sent.indeterminate).toBe(true);
      expect(sent.detail).toContain('may or may not have been used');
      expect(sentClicks).toBe(1);
      expect((await c.controller({ kind: 'click', ref: 'e5' }, ctx('run', 'w1'))).detail).toContain('Call observe first');
    } finally {
      page.press = press;
      page.waitForSelector = waitForSelector;
    }
  });

  it('does not let a ref click whose outcome is unknown be sent again before observing', async () => {
    // A same-page Pay handler: the click may have gone, the page has not moved.
    const c = controller();
    await c.controller({ kind: 'observe' }, ctx('run', 'w1'));
    const locate = extra['locator'] as (s: string) => Record<string, unknown>;
    let sent = 0;
    let stall = true;
    extra['locator'] = (selector: string) => ({ ...locate(selector),
      async click(opts: { trial?: boolean }) {
        if (opts.trial) return;
        sent++;
        if (!stall) return;
        const err = new Error('elementHandle.click: Timeout 500ms exceeded.');
        err.name = 'TimeoutError';
        throw err;
      },
    });
    const first = await c.controller({ kind: 'click', ref: 'e5' }, ctx('run', 'w1'));
    expect(first.indeterminate).toBe(true);
    expect(sent).toBe(1);
    const again = await c.controller({ kind: 'click', ref: 'e5' }, ctx('run', 'w1'));
    expect(again.ok).toBe(false);
    expect(again.detail).toContain('Call observe first');
    expect(sent).toBe(1);
    stall = false;
    await c.controller({ kind: 'observe' }, ctx('run', 'w1'));
    expect((await c.controller({ kind: 'click', ref: 'e5' }, ctx('run', 'w1'))).ok).toBe(true);
    expect(sent).toBe(2);
  });

  it('rechecks a ref before hovering over it', async () => {
    const c = controller();
    await c.controller({ kind: 'observe' }, ctx('run', 'w1'));
    page.calls = [];
    expect((await c.controller({ kind: 'hover', ref: 'e5' }, ctx('run', 'w1'))).ok).toBe(true);
    expect(page.calls).toContain('aria-ref=e5 hover');
    // Renamed since the view: its mouse events may open something else.
    snapshot = snapshot.replace(/"([^"]*)" \[ref=e5\]/, '"Delete account" [ref=e5]');
    page.calls = [];
    const out = await c.controller({ kind: 'hover', ref: 'e5' }, ctx('run', 'w1'));
    expect(out.ok).toBe(false);
    expect(page.calls).not.toContain('aria-ref=e5 hover');
  });

  it('reports the page\'s address without the name and password in it', async () => {
    const c = controller();
    await c.controller({ kind: 'observe' }, ctx('run', 'w1'));
    page.currentUrl = 'https://alice:secret@start.test/account';
    const out = await c.controller({ kind: 'extract_text', selector: 'body' }, ctx('run', 'w1'));
    expect(out.url).toBe('https://start.test/account');
    const opened = await c.controller({ kind: 'navigate', url: 'https://alice:secret@start.test/inbox' }, ctx('run', 'w1'));
    expect(opened.detail).toBe('Opened https://start.test/inbox');
    // What the model is shown. The document token stays opaque to it and
    // keeps the page's own address, which the checks compare against.
    expect(JSON.stringify([out.detail, out.url, out.title, out.view])).not.toMatch(/alice|secret/);
  });

  it.each(['fill', 'select_option'] as const)('rechecks approved state after %s readiness waits', async (kind) => {
    snapshot = kind === 'fill'
      ? '- textbox "Description" [disabled] [ref=e5] [box=84,0,200,25]'
      : '- combobox "Plan" [disabled] [ref=e5] [box=84,0,200,25]:\n  - option "First" [selected]\n  - option "Second"';
    const c = controller();
    await c.controller({ kind: 'observe' }, ctx('run', 'w1'));
    const locate = extra['locator'] as (s: string) => Record<string, unknown>;
    const ready = () => {
      snapshot = kind === 'fill'
        ? '- textbox "Description" [ref=e5] [box=84,0,200,25]: user draft'
        : '- combobox "Plan" [ref=e5] [box=84,0,200,25]:\n  - option "First"\n  - option "Second" [selected]';
    };
    let dispatched = false;
    extra['locator'] = (selector: string) => ({ ...locate(selector),
      async elementHandle() {
        const bound = await (locate(selector).elementHandle as () => Promise<Record<string, unknown>>)();
        return { ...bound,
          async waitForElementState() { ready(); },
          async fill() { ready(); dispatched = true; },
          async selectOption() { ready(); dispatched = true; },
        };
      },
    });
    const out = await c.controller({ kind, ref: 'e5', value: kind === 'fill' ? 'replacement' : 'First' }, ctx('run', 'w1'));
    expect(out.ok).toBe(false);
    expect(dispatched).toBe(false);
  });

  it('refuses navigation during a trial click and disposes the pinned element', async () => {
    const c = controller();
    await c.controller({ kind: 'observe' }, ctx('run', 'w1'));
    const locate = extra['locator'] as (s: string) => Record<string, unknown>;
    let clicked = false;
    let disposed = false;
    extra['locator'] = (selector: string) => ({ ...locate(selector),
      async elementHandle() {
        const bound = await (locate(selector).elementHandle as () => Promise<Record<string, unknown>>)();
        return { ...bound,
          async click(opts: { trial?: boolean }) {
            if (opts.trial) await page.goto('https://start.test/another-document');
            else clicked = true;
          },
          async dispose() { disposed = true; },
        };
      },
    });
    const out = await c.controller({ kind: 'click', ref: 'e5' }, ctx('run', 'w1'));
    expect(out.ok).toBe(false);
    expect(clicked).toBe(false);
    expect(disposed).toBe(true);
    expect(out.detail).not.toContain('undefined');
  });

  it('refuses a changed hidden recipient even when the scrubbed button label stays the same', async () => {
    const at = (recipient: string) => `- textbox "Recipient" [ref=e9] [box=0,0,200,25]: ${recipient}\n`
      + `- button "Send to ${recipient}" [ref=e5] [box=0,30,200,25]`;
    snapshot = at('alice@example.com');
    const c = controller();
    const observed = await c.controller({ kind: 'observe' }, ctx('run', 'w1'));
    snapshot = at('bobby@example.com');
    page.calls = [];
    const out = await c.controller({ kind: 'click', ref: 'e5' }, ctx('run', 'w1'));
    expect(out.ok).toBe(false);
    expect(out.view?.labels['e5']).toBe(observed.view?.labels['e5']);
    expect(page.calls).not.toContain('aria-ref=e5 click');
    expect(JSON.stringify(out)).not.toMatch(/alice@example|bobby@example/);
  });

  it('refuses changed native option values without exposing them', async () => {
    nativeOptionValues = ['basic-operation', 'other-operation'];
    const c = controller();
    const seen = await c.controller({ kind: 'observe' }, ctx('run', 'w1'));
    expect(JSON.stringify(seen)).not.toContain('basic-operation');
    nativeOptionValues[0] = 'delete-operation';
    page.calls = [];
    const out = await c.controller({ kind: 'select_option', ref: 'e11', value: '4 people' }, ctx('run', 'w1'));
    expect(out.ok).toBe(false);
    expect(page.calls.some((call) => call.includes('selectOption'))).toBe(false);
    expect(JSON.stringify(out)).not.toMatch(/basic-operation|delete-operation/);
  });

  it.each(['too many', 'unreadable'])('withholds refs when native values are %s', async (failure) => {
    const locate = extra['locator'] as (s: string) => Record<string, unknown>;
    extra['locator'] = (selector: string) => ({ ...locate(selector), locator: () => ({
      count: async () => failure === 'too many' ? 2_001 : 1,
      nth: () => ({ getAttribute: async () => { throw new Error('Cannot read option value'); }, textContent: async () => 'Basic' }),
    }) });
    const out = await controller().controller({ kind: 'observe' }, ctx('run', 'w1'));
    expect(out.ok).toBe(false);
    expect(out.view).toBeUndefined();
  });

  it('rejects ambiguous listbox and unselected combobox options', async () => {
    for (const role of ['listbox', 'combobox']) {
      snapshot = `- ${role} "Plans" [ref=e11] [box=10,10,200,200]:\n`
        + Array.from({ length: 11 }, (_, i) => `  - option "Plan ${i}" [box=0,0,0,0]`).join('\n')
        + '\n  - option "Same plan" [box=0,0,0,0]\n  - option "Same plan" [box=0,0,0,0]';
      const c = controller();
      await c.controller({ kind: 'observe' }, ctx(`options-${role}`, 'w1'));
      page.calls = [];
      const out = await c.controller({ kind: 'select_option', ref: 'e11', value: 'Same plan' }, ctx(`options-${role}`, 'w1'));
      expect(out.ok, role).toBe(false);
      expect(page.calls.some((call) => call.includes('selectOption'))).toBe(false);
    }
  });

  it('guides custom ARIA dropdowns without invoking the native selection API', async () => {
    snapshot = '- listbox "Choices" [ref=e11] [box=0,0,200,100]:\n  - option "First" [selected]\n  - option "Second"';
    const locate = extra['locator'] as (s: string) => Record<string, unknown>;
    let nativeCalls = 0;
    extra['locator'] = (selector: string) => ({ ...locate(selector), evaluate: async () => false,
      selectOption: async () => { nativeCalls++; throw new Error('Element is not a <select> element'); },
    });
    const c = controller();
    await c.controller({ kind: 'observe' }, ctx('run', 'w1'));
    const out = await c.controller({ kind: 'select_option', ref: 'e11', value: 'Second' }, ctx('run', 'w1'));
    expect(out.ok).toBe(false);
    expect(out.detail).toContain('Use click or press');
    expect(nativeCalls).toBe(0);
  });

  it('refuses duplicate options outside the displayed subset', async () => {
    const long = 'A choice whose full label extends beyond the displayed option name';
    for (const value of ['Hidden choice', long]) {
      snapshot = BOOKING.replace('    - option "2 people" [selected] [box=0,0,0,0]', [
        '    - option "2 people" [selected] [box=0,0,0,0]',
        ...Array.from({ length: 10 }, (_, i) => `    - option "Choice ${i}" [box=0,0,0,0]`),
        `    - option "${value}" [box=0,0,0,0]`,
        `    - option "${value}" [box=0,0,0,0]`,
      ].join('\n'));
      const c = controller();
      const seen = await c.controller({ kind: 'observe' }, ctx(`run-${value}`, 'w1'));
      expect(seen.view!.text).not.toContain(value);
      page.calls = [];
      const out = await c.controller({ kind: 'select_option', ref: 'e11', value }, ctx(`run-${value}`, 'w1'));
      expect(out.ok, value).toBe(false);
      expect(out.detail).toContain('More than one option');
      expect(page.calls.some((x) => x.includes('selectOption'))).toBe(false);
    }
  });

  it('refuses an option list changed after the approved page view', async () => {
    const c = controller();
    await c.controller({ kind: 'observe' }, ctx('run', 'w1'));
    snapshot = BOOKING.replace('    - option "2 people" [selected] [box=0,0,0,0]',
      '    - option "2 people" [selected] [box=0,0,0,0]\n    - option "2 people" [box=0,0,0,0]');
    page.calls = [];
    const out = await c.controller({ kind: 'select_option', ref: 'e11', value: '2 people' }, ctx('run', 'w1'));
    expect(out.ok).toBe(false);
    expect(page.calls.some((x) => x.includes('selectOption'))).toBe(false);
  });

  it('refuses aimed keys after select choices change without changing the selected label', async () => {
    for (const options of [
      '    - option "1 person" [box=0,0,0,0]\n    - option "Delete account" [box=0,0,0,0]',
      '    - option "Delete account" [box=0,0,0,0]\n    - option "1 person" [box=0,0,0,0]',
    ]) {
      snapshot = BOOKING.replace('    - option "2 people" [selected] [box=0,0,0,0]',
        '    - option "1 person" [box=0,0,0,0]\n    - option "2 people" [selected] [box=0,0,0,0]');
      const c = controller();
      await c.controller({ kind: 'observe' }, ctx('run', 'w1'));
      snapshot = snapshot.replace('    - option "1 person" [box=0,0,0,0]', options);
      page.calls = [];
      expect((await c.controller({ kind: 'press', ref: 'e11', key: 'ArrowDown' }, ctx('run', 'w1'))).ok).toBe(false);
      expect(page.calls.some((call) => call.includes('press ArrowDown'))).toBe(false);
    }
  });

  it('refuses overwriting or submitting fields whose visible fill state changed', async () => {
    for (const role of ['textbox', 'spinbutton', 'combobox', 'searchbox']) {
      for (const before of ['', ': "x"']) {
        snapshot = `- ${role} "Account" [ref=e5] [box=0,0,100,20]${before}`;
        const c = controller();
        await c.controller({ kind: 'observe' }, ctx('run', 'w1'));
        snapshot = `- ${role} "Account" [ref=e5] [box=0,0,100,20]: "秘密🔑"`;
        page.calls = [];
        const refused = await c.controller({ kind: before ? 'press' : 'fill', ref: 'e5', key: 'Enter', value: 'replacement' }, ctx('run', 'w1'));
        expect(refused.ok, `${role} ${before}`).toBe(false);
        expect(page.calls.some((call) => call.includes(' fill ') || call.includes(' press '))).toBe(false);
        expect(refused.view!.text).toContain('filled, 3 chars');
      }
    }
  });

  it('refuses same-length substituted field values without exposing them', async () => {
    for (const role of ['textbox', 'spinbutton', 'combobox', 'searchbox']) {
      for (const kind of ['fill', 'press'] as const) {
        snapshot = `- ${role} "Account" [ref=e5] [box=0,0,100,20]: "alpha9"`;
        const c = controller();
        const observed = await c.controller({ kind: 'observe' }, ctx('run', 'w1'));
        snapshot = snapshot.replace('alpha9', 'bravo9');
        page.calls = [];
        const refused = await c.controller({ kind, ref: 'e5', key: 'Enter', value: 'replacement' }, ctx('run', 'w1'));
        expect(refused.ok, `${role} ${kind}`).toBe(false);
        expect(page.calls.some((call) => call.includes(' fill ') || call.includes(' press '))).toBe(false);
        for (const secret of ['alpha9', 'bravo9']) expect(JSON.stringify([observed, refused])).not.toContain(secret);
      }
    }
  });

  it('can scroll to a ref wholly outside the viewport horizontally', async () => {
    snapshot = `${BOOKING}\n  - button "Carousel item" [ref=e30] [box=1500,20,100,20]`;
    liveRefs.add('e30');
    const c = controller();
    const observed = await c.controller({ kind: 'observe' }, ctx('run', 'w1'));
    expect(observed.view!.labels['e30']).toBe('button "Carousel item"');
    page.calls = [];
    expect((await c.controller({ kind: 'scroll', ref: 'e30' }, ctx('run', 'w1'))).ok).toBe(true);
    expect(page.calls).toContain('aria-ref=e30 scrollIntoView');
  });

  it('never passes Playwright a zero or unbounded ref-action timeout', async () => {
    const c = controller();
    await c.controller({ kind: 'observe' }, ctx('run', 'w1'));
    const locate = extra['locator'] as (s: string) => Record<string, unknown>;
    const timeouts: number[] = [];
    extra['locator'] = (selector: string) => ({ ...locate(selector),
      async elementHandle(opts: { timeout: number }) {
        timeouts.push(opts.timeout);
        return (locate(selector).elementHandle as (opts: unknown) => Promise<unknown>).call(this, opts);
      },
      async click(opts: { timeout: number }) { timeouts.push(opts.timeout); },
    });
    for (const timeoutMs of [0, -1, Infinity, 30_000]) {
      expect((await c.controller({ kind: 'click', ref: 'e5', timeoutMs }, ctx('run', 'w1'))).ok).toBe(true);
    }
    // The handle, the trial, the moment's recheck before sending, the click.
    expect(timeouts).toHaveLength(16);
    expect(timeouts.every((value) => Number.isFinite(value) && value > 0 && value <= 30_000)).toBe(true);
  });

  it('does not wait forever on a page too busy to say whether a ref is there', async () => {
    const c = controller();
    await c.controller({ kind: 'observe' }, ctx('run', 'w1'));
    const locate = extra['locator'] as (s: string) => Record<string, unknown>;
    extra['locator'] = (selector: string) => ({ ...locate(selector), count: () => new Promise(() => {}) });
    const started = Date.now();
    const out = await c.controller({ kind: 'click', ref: 'e14' }, ctx('run', 'w1'));
    expect(out.ok).toBe(false);
    expect(Date.now() - started).toBeLessThan(5_000);
  }, 10_000);

  it('requires fresh refs after hash state changes', async () => {
    const c = controller();
    await c.controller({ kind: 'observe' }, ctx('run', 'w1'));
    page.replaceState('https://start.test/#details');
    page.replaceState('https://start.test/#summary');
    const out = await c.controller({ kind: 'click', ref: 'e14' }, ctx('run', 'w1'));
    expect(out.ok).toBe(false);
  });

  it('reads a ref Playwright refuses as naming a gone frame as no longer on the page', async () => {
    const c = controller();
    await c.controller({ kind: 'observe' }, ctx('run', 'w1'));
    const locate = extra['locator'] as (s: string) => Record<string, unknown>;
    extra['locator'] = (selector: string) => ({
      ...locate(selector),
      count: async () => { throw new Error(`Invalid frame in aria-ref selector "${selector}"`); },
    });
    const out = await c.controller({ kind: 'click', ref: 'e14' }, ctx('run', 'w1'));
    expect(out).toMatchObject({ ok: false, detail: expect.stringContaining('no longer on the page') });
  });

  it('does not act once the page has left the site it was approved on', async () => {
    const c = controller();
    await c.controller({ kind: 'observe' }, ctx('run', 'w1'));
    page.currentUrl = 'https://elsewhere.test/pay';
    page.calls = [];
    const out = await c.controller({ kind: 'click', selector: '#go', expectSite: 'start.test' }, ctx('run', 'w1'));
    expect(out.ok).toBe(false);
    expect(out.detail).toContain('no longer on start.test');
    expect(page.calls).toEqual([]);
    page.currentUrl = 'https://start.test/';
    expect((await c.controller({ kind: 'click', selector: '#go', expectSite: 'start.test' }, ctx('run', 'w1'))).ok).toBe(true);
  });

  it('does not act on a page of the same site that loaded since it was planned and approved', async () => {
    // Approved on /cart; while the person decided, the site moved to /account,
    // where the same selector finds something else.
    const c = controller();
    const seen = await c.controller({ kind: 'observe' }, ctx('run', 'w1'));
    expect(seen.document).toEqual(expect.any(String));
    await page.goto('https://start.test/account');
    page.calls = [];
    const out = await c.controller(
      { kind: 'click', selector: '.primary-action', expectSite: 'start.test', expectDocument: seen.document }, ctx('run', 'w1'));
    expect(out.ok).toBe(false);
    expect(out.detail).toContain('The page has loaded something else since it was last looked at');
    expect(page.calls).toEqual([]);
    // Told where the page is, but not which document is up: the next try is
    // planned against it only once the page has been looked at.
    expect(out.url).toBe('https://start.test/account');
    expect(out).not.toHaveProperty('document');
    const looked = await c.controller({ kind: 'observe' }, ctx('run', 'w1'));
    expect(looked.document).not.toBe(seen.document);
    expect((await c.controller(
      { kind: 'click', selector: '.primary-action', expectDocument: looked.document }, ctx('run', 'w1'))).ok).toBe(true);
  });

  it('binds selector actions to the page when its controls could not be listed', async () => {
    // A snapshot that fails: the model is told to fall back to extract_text
    // and CSS selectors, and those must still be able to run on this page.
    const c = controller();
    extra['ariaSnapshot'] = async () => { throw new Error('snapshot timed out'); };
    const seen = await c.controller({ kind: 'observe' }, ctx('run', 'w1'));
    expect(seen.ok).toBe(false);
    expect(seen.detail).toContain('Use extract_text to read the page and CSS selectors to act on it.');
    expect(seen.document).toEqual(expect.any(String));
    expect((await c.controller(
      { kind: 'click', selector: '#go', expectDocument: seen.document }, ctx('run', 'w1'))).ok).toBe(true);
    await page.goto('https://start.test/account');
    expect((await c.controller(
      { kind: 'click', selector: '#go', expectDocument: seen.document }, ctx('run', 'w1'))).ok).toBe(false);
  });

  it('names the document an action ran on, not one it set off', async () => {
    // A region picker that loads another page as soon as it is changed: the
    // model has not seen that page, so what it plans next is not run there.
    const c = controller();
    const seen = await c.controller({ kind: 'observe' }, ctx('run', 'w1'));
    const locate = extra['locator'] as (s: string) => Record<string, unknown>;
    extra['locator'] = (selector: string) => ({
      ...locate(selector),
      selectOption: async () => { page.loadHandlers.forEach((h) => h()); },
    });
    const chose = await c.controller(
      { kind: 'select_option', selector: '#region', value: 'EU', expectDocument: seen.document }, ctx('run', 'w1'));
    expect(chose.ok).toBe(true);
    expect(chose.document).toBe(seen.document);
    const next = await c.controller({ kind: 'click', selector: '#go', expectDocument: chose.document }, ctx('run', 'w1'));
    expect(next.ok).toBe(false);
  });

  it('does not act while the page is on its way to another document', async () => {
    // Asked for, not yet loaded: the next page can be up, half built, any moment.
    const c = controller();
    const seen = await c.controller({ kind: 'observe' }, ctx('run', 'w1'));
    page.requestNavigation();
    page.calls = [];
    const out = await c.controller({ kind: 'fill', selector: '#q', value: 'x', expectDocument: seen.document }, ctx('run', 'w1'));
    expect(out.ok).toBe(false);
    expect(page.calls).toEqual([]);
  });

  it('acts when only a frame in the page loaded', async () => {
    const c = controller();
    const seen = await c.controller({ kind: 'observe' }, ctx('run', 'w1'));
    page.navigateSubframe();
    page.requestNavigation(SUB_FRAME);
    const out = await c.controller({ kind: 'click', selector: '#go', expectDocument: seen.document }, ctx('run', 'w1'));
    expect(out.ok).toBe(true);
  });

  it('does not act by selector or ref after an app moved to another route', async () => {
    // pushState from /cart to /account: no load, the same document, and a
    // selector that finds what the new route put there.
    const c = controller();
    const seen = await c.controller({ kind: 'observe' }, ctx('run', 'w1'));
    page.replaceState('https://start.test/account');
    page.calls = [];
    const bySelector = await c.controller(
      { kind: 'click', selector: '.primary-action', expectDocument: seen.document }, ctx('run', 'w1'));
    expect(bySelector.ok).toBe(false);
    expect(bySelector.detail).toContain('The page has moved to another address since it was last looked at, so this was not done. Call observe and act on a ref from it.');
    const unaimed = await c.controller({ kind: 'press', key: 'Enter', expectDocument: seen.document }, ctx('run', 'w1'));
    expect(unaimed.ok).toBe(false);
    expect(page.calls.filter((x) => !x.startsWith('snapshot:'))).toEqual([]);
    // Keeping the same DOM control and label does not prove its handler still
    // has the semantics approved on the previous route.
    const byRef = await c.controller({ kind: 'click', ref: 'e5', expectDocument: seen.document }, ctx('run', 'w1'));
    expect(byRef.ok).toBe(false);
    expect(page.calls).not.toContain('aria-ref=e5 click');
    expect((await c.controller({ kind: 'click', ref: 'e5' }, ctx('run', 'w1'))).ok).toBe(false);
    await c.controller({ kind: 'observe' }, ctx('run', 'w1'));
    expect((await c.controller({ kind: 'click', ref: 'e5' }, ctx('run', 'w1'))).ok).toBe(true);
  });

  it('refuses SPA route changes during ref checks, including after element binding', async () => {
    const locate = extra['locator'] as (s: string) => Record<string, unknown>;
    const snap = extra['ariaSnapshot'] as (opts: unknown) => Promise<string>;
    for (const phase of ['count', 'snapshot', 'binding']) {
      for (const route of ['https://start.test/account', 'https://start.test/#/account', 'https://start.test/?order=456', 'https://start.test/#order456']) {
        page.currentUrl = 'https://start.test/';
        const c = controller();
        const session = `route-${phase}-${route}`;
        const seen = await c.controller({ kind: 'observe' }, ctx(session, 'w1'));
        const move = () => page.replaceState(route);
        if (phase === 'snapshot') extra['ariaSnapshot'] = async (opts: unknown) => { move(); return snap(opts); };
        else extra['locator'] = (selector: string) => ({ ...locate(selector),
          ...(phase === 'count' ? { count: async () => { move(); return 1; } } : {
            async elementHandle() { move(); return (locate(selector).elementHandle as () => Promise<unknown>).call(this); },
          }),
        });
        page.calls = [];
        expect((await c.controller({ kind: 'click', ref: 'e5', expectDocument: seen.document }, ctx(session, 'w1'))).ok).toBe(false);
        expect(page.calls).not.toContain('aria-ref=e5 click');
        extra['locator'] = locate;
        extra['ariaSnapshot'] = snap;
        await c.endRun(session);
      }
    }
  });

  it('refuses a retained ref when query state changes after approval', async () => {
    const c = controller();
    page.currentUrl = 'https://start.test/checkout?order=123';
    const seen = await c.controller({ kind: 'observe' }, ctx('run', 'w1'));
    page.replaceState('https://start.test/checkout?order=456');
    page.calls = [];
    expect((await c.controller({ kind: 'click', ref: 'e5', expectDocument: seen.document }, ctx('run', 'w1'))).ok).toBe(false);
    expect((await c.controller({ kind: 'click', ref: 'e5' }, ctx('run', 'w1'))).ok).toBe(false);
    expect(page.calls).not.toContain('aria-ref=e5 click');
    await c.controller({ kind: 'observe' }, ctx('run', 'w1'));
    expect((await c.controller({ kind: 'click', ref: 'e5' }, ctx('run', 'w1'))).ok).toBe(true);
  });

  it('refuses slider input after its displayed value changed', async () => {
    snapshot = `${BOOKING}\n  - slider "Volume" [ref=e30] [box=0,300,120,20]: "40"`;
    liveRefs.add('e30');
    const c = controller();
    await c.controller({ kind: 'observe' }, ctx('run', 'w1'));
    snapshot = snapshot.replace(': "40"', ': "90"');
    page.calls = [];
    expect((await c.controller({ kind: 'press', ref: 'e30', key: 'ArrowRight' }, ctx('run', 'w1'))).ok).toBe(false);
    expect(page.calls).not.toContain('aria-ref=e30 press ArrowRight');
  });

  it('keeps the refs the model was shown when a check looked at the page again', async () => {
    // A fill by ref looks at the page first. Meanwhile e5 became "Pay". The
    // fill goes ahead and says nothing of the page, so the next step must
    // still be judged against "Account" — and refused for not being it.
    const c = controller();
    await c.controller({ kind: 'observe' }, ctx('run', 'w1'));
    snapshot = BOOKING.replace('button "Account"', 'button "Pay $42.00"');
    const filled = await c.controller({ kind: 'fill', ref: 'e9', value: 'x' }, ctx('run', 'w1'));
    expect(filled.ok).toBe(true);
    expect(filled.view).toBeUndefined();
    const clicked = await c.controller({ kind: 'click', ref: 'e5' }, ctx('run', 'w1'));
    expect(clicked.ok).toBe(false);
    expect(clicked.detail).toContain('e5 is now button "Pay $42.00", not button "Account"');
    // Shown now, so it is what the next step is judged by.
    expect(clicked.view!.text).toContain('[e5] button "Pay $42.00"');
    expect((await c.controller({ kind: 'click', ref: 'e5' }, ctx('run', 'w1'))).ok).toBe(true);
  });

  it('says which document a view was of, not one that loaded after it', async () => {
    // The model plans against the view; a load landing after the snapshot
    // must not lend the view the new document's name.
    const c = controller();
    const snap = extra['ariaSnapshot'] as (o: unknown) => Promise<string>;
    extra['ariaSnapshot'] = async (o: unknown) => {
      const text = await snap(o);
      page.loadHandlers.forEach((h) => h());
      return text;
    };
    const seen = await c.controller({ kind: 'observe' }, ctx('run', 'w1'));
    extra['ariaSnapshot'] = snap;
    const out = await c.controller({ kind: 'click', selector: '#go', expectDocument: seen.document }, ctx('run', 'w1'));
    expect(out.ok).toBe(false);
  });

  it('routes every ref action through the locator', async () => {
    const c = controller();
    await c.controller({ kind: 'observe' }, ctx('run', 'w1'));
    page.calls = [];
    await c.controller({ kind: 'fill', ref: 'e9', value: 'secret' }, ctx('run', 'w1'));
    await c.controller({ kind: 'press', ref: 'e9', key: 'Enter' }, ctx('run', 'w1'));
    await c.controller({ kind: 'wait_for', ref: 'e14' }, ctx('run', 'w1'));
    await c.controller({ kind: 'select_option', ref: 'e11', value: '4 people' }, ctx('run', 'w1'));
    await c.controller({ kind: 'hover', ref: 'e5' }, ctx('run', 'w1'));
    await c.controller({ kind: 'scroll', ref: 'e14' }, ctx('run', 'w1'));
    const text = await c.controller({ kind: 'extract_text', ref: 'e14' }, ctx('run', 'w1'));
    expect(page.calls.filter((x) => !x.startsWith('snapshot:'))).toEqual([
      // An option on a ref by its text alone: its value is not shown to anyone.
      // Ready, checked, ready again for a moment, then sent.
      'aria-ref=e9 waitFor', 'aria-ref=e9 waitFor', 'aria-ref=e9 waitFor', 'aria-ref=e9 waitFor',
      'aria-ref=e9 fill=secret', 'aria-ref=e9 press=Enter', 'aria-ref=e14 waitFor',
      'aria-ref=e11 waitFor', 'aria-ref=e11 waitFor', 'aria-ref=e11 waitFor', 'aria-ref=e11 waitFor',
      'aria-ref=e11 selectOption=label:4 people',
      'aria-ref=e5 hover', 'aria-ref=e14 scrollIntoView', 'aria-ref=e14 innerText',
    ]);
    expect(text.detail).toBe('located text');
  });

  it('refuses a ref before any view has been shown', async () => {
    const out = await controller().controller({ kind: 'click', ref: 'e14' }, ctx('run', 'w1'));
    expect(out.ok).toBe(false);
    expect(out.detail).toContain('Call observe first');
    expect(page.calls).toEqual([]);
  });

  it('refuses a ref the latest view did not list', async () => {
    // e1 is a real ref — the container — but it was never offered.
    const c = controller();
    await c.controller({ kind: 'observe' }, ctx('run', 'w1'));
    page.calls = [];
    const out = await c.controller({ kind: 'click', ref: 'e1' }, ctx('run', 'w1'));
    expect(out.ok).toBe(false);
    expect(out.detail).toContain('not in the latest page view');
    expect(page.calls).toEqual([]);
  });

  it('refuses a ref from before the page navigated, rather than re-matching it', async () => {
    const c = controller();
    await c.controller({ kind: 'observe' }, ctx('run', 'w1'));
    await c.controller({ kind: 'navigate', url: 'https://elsewhere.test/' }, ctx('run', 'w1'));
    page.calls = [];
    const out = await c.controller({ kind: 'click', ref: 'e14' }, ctx('run', 'w1'));
    expect(out.ok).toBe(false);
    expect(out.detail).toContain('from an earlier page');
    expect(page.calls).toEqual([]);
  });

  it('refuses a listed ref whose control has since gone from the page', async () => {
    const c = controller();
    await c.controller({ kind: 'observe' }, ctx('run', 'w1'));
    liveRefs.delete('e14');
    page.calls = [];
    const out = await c.controller({ kind: 'click', ref: 'e14' }, ctx('run', 'w1'));
    expect(out.ok).toBe(false);
    expect(out.detail).toContain('no longer on the page');
    expect(page.calls).toEqual([]);
  });

  it('describes the page after an action that asked for it, once the page has settled', async () => {
    const c = controller();
    const out = await c.controller({ kind: 'navigate', url: 'https://a.test/', pageView: true }, ctx('run', 'w1'));
    expect(page.calls.slice(0, 3)).toEqual(['goto:https://a.test/', 'settle:load', expect.stringMatching(/^snapshot:/)]);
    expect(out.view!.text).toContain('[e5] button "Account"');
    // The view's refs belong to the page as it is AFTER the navigation.
    page.calls = [];
    expect((await c.controller({ kind: 'click', ref: 'e5' }, ctx('run', 'w1'))).ok).toBe(true);
  });

  it('does not describe the page unless asked', async () => {
    const out = await controller().controller({ kind: 'click', selector: '#go' }, ctx('run', 'w1'));
    expect(out.view).toBeUndefined();
    expect(page.calls).toEqual(['click:#go']);
  });

  it('does not turn a done action into a failed one when the page cannot then be described', async () => {
    // The click happened. Saying it failed invites a second click.
    snapshotFails = true;
    const out = await controller().controller({ kind: 'click', selector: '#go', pageView: true }, ctx('run', 'w1'));
    expect(out.ok).toBe(true);
    expect(out.detail).toBe('Clicked #go');
    expect(out.view).toBeUndefined();
  });

  it('falls back to text and selectors where Playwright has no AI snapshot', async () => {
    delete extra['ariaSnapshot'];
    const c = controller();
    const observed = await c.controller({ kind: 'observe' }, ctx('run', 'w1'));
    expect(observed.ok).toBe(false);
    expect(observed.detail).toContain('Use extract_text');
    const clicked = await c.controller({ kind: 'click', selector: '#go', pageView: true }, ctx('run', 'w1'));
    expect(clicked.ok).toBe(true);
    expect(clicked.view).toBeUndefined();
  });

  it('treats a snapshot that names controls without refs as no view at all', async () => {
    // An older Playwright ignores `mode: 'ai'` and writes the plain snapshot.
    snapshot = '- main:\n  - button "Go"';
    const out = await controller().controller({ kind: 'observe' }, ctx('run', 'w1'));
    expect(out.ok).toBe(false);
  });

  it('describes, and pictures, a page with nothing to act on', async () => {
    // A chart drawn on a canvas, an image, a page still blank: what a picture
    // is most for.
    const c = controller();
    for (const nothing of ['', '- img "Sales by month" [ref=e1] [box=0,0,1280,800]']) {
      snapshot = nothing;
      const observed = await c.controller({ kind: 'observe', pageView: true, screenshot: true }, ctx('run', 'w1'));
      expect(observed.ok).toBe(true);
      expect(observed.view!.text).toContain('(no controls on screen)');
      expect(observed.image).toBeDefined();
    }
    SHOT = jpeg(1280, 800, 1);
    const opened = await c.controller(
      { kind: 'navigate', url: 'https://charts.test/', pageView: true, screenshot: true }, ctx('run', 'w1'));
    expect(opened.view!.text).toContain('(no controls on screen)');
    expect(opened.image).toBeDefined();
  });

  it('scrolls by a fixed expression the model cannot write into', async () => {
    const c = controller();
    await c.controller({ kind: 'scroll', direction: 'up', pageView: true }, ctx('run', 'w1'));
    await c.controller({ kind: 'scroll' }, ctx('run', 'w1'));
    expect(page.calls.filter((x) => x.startsWith('eval:'))).toEqual([
      'eval:window.scrollBy({ top: -1 * Math.round(innerHeight * 0.8), behavior: \'instant\' })',
      'eval:window.scrollBy({ top: 1 * Math.round(innerHeight * 0.8), behavior: \'instant\' })',
    ]);
  });

  it('says so when a scroll moved nothing, rather than that it scrolled', async () => {
    // At the bottom already, or an app whose window never scrolls.
    const evaluate = extra['evaluate'] as (e: string) => Promise<unknown>;
    extra['evaluate'] = async (expression: string) => (expression === 'scrollY' ? 400 : evaluate(expression));
    const out = await controller().controller({ kind: 'scroll' }, ctx('run', 'w1'));
    expect(out.detail).toContain('Nothing moved');
  });

  it('chooses and hovers by selector through a locator too', async () => {
    const c = controller();
    await c.controller({ kind: 'select_option', selector: '#size', value: 'Two' }, ctx('run', 'w1'));
    await c.controller({ kind: 'hover', selector: '#menu' }, ctx('run', 'w1'));
    expect(page.calls).toEqual(['#size selectOption=Two', '#menu hover']);
  });

  describe('screenshots', () => {
    const shots = () => page.calls.filter((x) => x.startsWith('shot:'));

    it('takes a clean JPEG of the screen, with the view, when asked', async () => {
      const out = await controller().controller({ kind: 'observe', pageView: true, screenshot: true }, ctx('run', 'w1'));
      expect(out.image).toEqual({ data: SHOT64, mimeType: 'image/jpeg', width: 1280, height: 800 });
      // CSS pixels, so a high-density screen does not double the bill; the
      // caret left alone, because hiding it means injecting a style.
      expect(shots()).toEqual(['shot:{"type":"jpeg","quality":80,"scale":"css","caret":"initial","timeout":5000,"clip":{"x":0,"y":0,"width":1280,"height":800}}']);
      expect(out.view!.text).toContain('[e5] button "Account"');
    });

    it('checks for private fields before taking one', async () => {
      await controller().controller({ kind: 'observe', screenshot: true }, ctx('run', 'w1'));
      expect(page.calls.indexOf('privacy')).toBeLessThan(page.calls.findIndex((x) => x.startsWith('shot:')));
    });

    it('takes none unless asked', async () => {
      const out = await controller().controller({ kind: 'click', ref: 'e5', pageView: true }, ctx('run', 'w1')).catch(() => null);
      const observed = await controller().controller({ kind: 'observe' }, ctx('run', 'w1'));
      expect(out?.image).toBeUndefined();
      expect(observed.image).toBeUndefined();
      expect(shots()).toEqual([]);
    });

    it('sends no second picture of a page that looks the same — unless asked by name', async () => {
      const c = controller();
      await c.controller({ kind: 'click', selector: '#a', pageView: true, screenshot: true }, ctx('run', 'w1'));
      const again = await c.controller({ kind: 'click', selector: '#b', pageView: true, screenshot: true }, ctx('run', 'w1'));
      expect(again.image).toBeUndefined();
      // Said in a way the tool can act on: the last picture still stands.
      expect(again.imageUnchanged).toBe(true);
      // Told, so the model does not wait for a picture or think it lost one.
      expect(again.view!.text).toContain('No new screenshot: the page looks as it did in the last one. Call observe for a fresh one.');
      const asked = await c.controller({ kind: 'observe', pageView: true, screenshot: true }, ctx('run', 'w1'));
      expect(asked.image).toBeDefined();
      snapshot = BOOKING.replace('Account', 'Signed in');
      SHOT = jpeg(1280, 800, 1);
      const changed = await c.controller({ kind: 'click', selector: '#c', pageView: true, screenshot: true }, ctx('run', 'w1'));
      expect(changed.image).toBeDefined();
      expect(shots()).toHaveLength(4);
    });

    it('sends a new picture when only the pixels changed — a chart, a map, a carousel', async () => {
      // Not a word of the page view changes: the same list, the same page.
      const c = controller();
      const first = await c.controller({ kind: 'click', selector: '#next', pageView: true, screenshot: true }, ctx('run', 'w1'));
      SHOT = jpeg(1280, 800, 7);
      const next = await c.controller({ kind: 'click', selector: '#next', pageView: true, screenshot: true }, ctx('run', 'w1'));
      const list = (text: string) => text.slice(text.indexOf('\n') + 1);
      expect(list(next.view!.text)).toBe(list(first.view!.text));
      expect(next.image).toBeDefined();
      expect(next.image!.data).not.toBe(first.image!.data);
    });

    it('drops a picture taken as a password field came on screen', async () => {
      // Checked clean, then the page put up a code form before the capture
      // finished: the picture is of the form.
      extra['screenshot'] = async () => { page.calls.push('shot:'); privateOnScreen = true; return SHOT; };
      const out = await controller().controller({ kind: 'observe', screenshot: true }, ctx('run', 'w1'));
      expect(out.image).toBeUndefined();
      expect(out.view!.text).toContain('No screenshot: a password, card or one-time-code field is on screen.');
    });

    it('drops a picture taken as the page loaded another document, or set off to', async () => {
      for (const meanwhile of [() => page.loadHandlers.forEach((h) => h()), () => page.requestNavigation()]) {
        extra['screenshot'] = async () => { meanwhile(); return SHOT; };
        const out = await controller().controller({ kind: 'observe', screenshot: true }, ctx('run', 'w1'));
        expect(out.image).toBeUndefined();
        expect(out.view!.text).toContain('No screenshot: the page changed while it was being looked at.');
      }
    });

    it('drops a picture of a document that loaded after the view was taken', async () => {
      // The picture goes with the view; of another document, it would show
      // a page the list does not describe.
      const snap = extra['ariaSnapshot'] as (o: unknown) => Promise<string>;
      extra['ariaSnapshot'] = async (o: unknown) => {
        const text = await snap(o);
        page.loadHandlers.forEach((h) => h());
        return text;
      };
      const out = await controller().controller({ kind: 'observe', screenshot: true }, ctx('run', 'w1'));
      expect(out.image).toBeUndefined();
      expect(out.view!.text).toContain('No screenshot: the page changed while it was being looked at.');
    });

    it('drops a picture taken as an app moved to another route', async () => {
      // /cart's controls with /account's pixels: a page the list does not describe.
      for (const route of ['https://start.test/account', 'https://start.test/#/account', 'https://start.test/?order=456', 'https://start.test/#order456']) {
        page.currentUrl = 'https://start.test/';
        extra['screenshot'] = async () => { page.replaceState(route); return SHOT; };
        const out = await controller().controller({ kind: 'observe', screenshot: true }, ctx('run', 'w1'));
        expect(out.image, route).toBeUndefined();
        expect(out.view!.text).toContain('No screenshot: the page changed while it was being looked at.');
      }
    });

    it('keeps a clean picture when only a frame loaded', async () => {
      for (const meanwhile of [
        () => page.requestNavigation(SUB_FRAME),
      ]) {
        extra['screenshot'] = async () => { meanwhile(); return SHOT; };
        const out = await controller().controller({ kind: 'observe', screenshot: true }, ctx('run', 'w1'));
        expect(out.image).toBeDefined();
      }
    });

    it('withholds it while a password, card or one-time-code field is on screen', async () => {
      privateOnScreen = true;
      const out = await controller().controller({ kind: 'observe', screenshot: true }, ctx('run', 'w1'));
      expect(out.image).toBeUndefined();
      expect(out.view!.text).toContain('No screenshot: a password, card or one-time-code field is on screen.');
      expect(shots()).toEqual([]);
    });

    it('looks in every frame, where a payment form usually lives', async () => {
      subFrames = [false, true];
      const out = await controller().controller({ kind: 'observe', screenshot: true }, ctx('run', 'w1'));
      expect(out.image).toBeUndefined();
      expect(out.view!.text).toContain('No screenshot');
    });

    it('does not count a frame whose iframe is off the screen, however its own check reads', async () => {
      // Inside its own 40px viewport, a login iframe 1,000px down "shows" its
      // password field. Found on a real page, where it withheld every picture.
      subFrames = [{ found: true, y: 1000 }];
      const out = await controller().controller({ kind: 'observe', screenshot: true }, ctx('run', 'w1'));
      expect(out.image).toBeDefined();
      // The page itself, before the picture and again after it.
      expect(page.calls.filter((x) => x === 'privacy')).toHaveLength(2);
    });

    it('does not let a sub-frame that went away end every screenshot', async () => {
      subFrames = ['gone'];
      const out = await controller().controller({ kind: 'observe', screenshot: true }, ctx('run', 'w1'));
      expect(out.image).toBeDefined();
    });

    it('takes none when a frame on screen cannot answer, and says why', async () => {
      subFrames = ['throws'];
      const out = await controller().controller({ kind: 'observe', screenshot: true }, ctx('run', 'w1'));
      expect(out.image).toBeUndefined();
      expect(out.view!.text).toContain('No screenshot: the page could not be checked for password, card or one-time-code fields.');
      expect(shots()).toEqual([]);
    });

    it('reads every frame, not just the first few', async () => {
      // Twenty-five frames, the private one last: a cut-off used to leave it unread.
      subFrames = [...Array.from({ length: 24 }, () => false), true];
      const out = await controller().controller({ kind: 'observe', screenshot: true }, ctx('run', 'w1'));
      expect(out.image).toBeUndefined();
      expect(out.view!.text).toContain('No screenshot: a password, card or one-time-code field is on screen.');
      expect(page.calls.filter((x) => x === 'privacy')).toHaveLength(26);
    });

    it('takes none of a page with more frames than it reads', async () => {
      subFrames = Array.from({ length: 51 }, () => false);
      const out = await controller().controller({ kind: 'observe', screenshot: true }, ctx('run', 'w1'));
      expect(out.image).toBeUndefined();
      expect(out.view!.text).toContain('could not be checked');
      expect(shots()).toEqual([]);
    });

    it('places frames on the screen the browser measures, not the one the page claims', async () => {
      // A page can redefine innerHeight; at 1, every frame — a card form's
      // included — would read as off screen and go unread.
      const evaluate = extra['evaluate'] as (e: string) => Promise<unknown>;
      extra['evaluate'] = async (expression: string) => (
        expression.includes('one-time-code') || expression === 'scrollY' ? evaluate(expression) : { width: 1280, height: 1, scrollX: 0, scrollY: 0, scrollHeight: 1 });
      subFrames = [{ found: true, y: 100 }];
      const out = await controller().controller({ kind: 'observe', screenshot: true }, ctx('run', 'w1'));
      expect(out.image).toBeUndefined();
      expect(cdp.sent).toContain('Page.getLayoutMetrics');
    });

    it('takes none when the browser cannot say how big the screen is', async () => {
      const send = cdp.send;
      cdp.send = async (method: string, params?: Record<string, unknown>) => {
        if (method === 'Page.getLayoutMetrics') throw new Error('target closed');
        return send(method, params);
      };
      try {
        const out = await controller().controller({ kind: 'observe', screenshot: true }, ctx('run', 'w1'));
        expect(out.image).toBeUndefined();
        expect(out.view!.text).toContain('could not be checked');
      } finally {
        cdp.send = send;
      }
    });

    it('lets go of each frame it measured', async () => {
      const disposed: number[] = [];
      subFrames = [false, false];
      const frames = extra['frames'] as () => Array<Record<string, unknown>>;
      extra['frames'] = () => frames().map((frame, i) => (i === 0 ? frame : {
        ...frame,
        frameElement: async () => ({
          boundingBox: async () => ({ x: 0, y: 100, width: 200, height: 40 }),
          dispose: async () => { disposed.push(i); },
        }),
      }));
      await controller().controller({ kind: 'observe', screenshot: true }, ctx('run', 'w1'));
      // Measured before the picture and after it, and let go each time.
      expect(disposed.sort()).toEqual([1, 1, 2, 2]);
    });

    it('does not wait on a frame that never answers: no screenshot, and the step goes on', async () => {
      subFrames = [false];
      const frames = extra['frames'] as () => Array<Record<string, unknown>>;
      extra['frames'] = () => frames().map((frame, i) => (i === 0 ? frame : {
        ...frame,
        locator: () => ({ count: () => new Promise<number>(() => {}), nth: () => ({ boundingBox: async () => null }) }),
      }));
      const started = Date.now();
      const out = await controller().controller({ kind: 'observe', screenshot: true }, ctx('run', 'w1'));
      expect(Date.now() - started).toBeLessThan(4_000);
      expect(out.ok).toBe(true);
      expect(out.image).toBeUndefined();
      expect(out.view!.text).toContain('could not be checked');
    });

    it('does not ask the page\'s own JavaScript, which the page can redefine', async () => {
      // A page can make its own querySelectorAll find nothing and its own
      // getBoundingClientRect say nothing is on screen. Playwright's queries
      // run in a world the page cannot reach.
      extra['evaluate'] = async (expression: string) => (
        /password|one-time-code|getBoundingClientRect/.test(expression) ? false : { width: 1280, height: 800, scrollX: 0, scrollY: 0, scrollHeight: 1600 });
      privateOnScreen = true;
      const out = await controller().controller({ kind: 'observe', screenshot: true }, ctx('run', 'w1'));
      expect(out.image).toBeUndefined();
      expect(out.view!.text).toContain('a password, card or one-time-code field is on screen');
    });

    it('does not count a field scrolled out of sight inside a frame that is on screen', async () => {
      // The frame's box is 100–140 on the page; its field is drawn further
      // down, where the frame does not show it.
      subFrames = [{ found: true, y: 100 }];
      const frames = extra['frames'] as () => Array<Record<string, unknown>>;
      extra['frames'] = () => frames().map((frame, i) => (i === 0 ? frame : {
        ...frame,
        locator: (selector: string) => ({
          ...(frame['locator'] as (s: string) => Record<string, unknown>)(selector),
          nth: () => ({ boundingBox: async () => ({ x: 10, y: 600, width: 100, height: 20 }) }),
        }),
      }));
      const out = await controller().controller({ kind: 'observe', screenshot: true }, ctx('run', 'w1'));
      expect(out.image).toBeDefined();
    });

    it('takes none when a field cannot be measured', async () => {
      privateOnScreen = true;
      const frames = extra['frames'] as () => Array<Record<string, unknown>>;
      extra['frames'] = () => frames().map((frame, i) => (i !== 0 ? frame : {
        ...frame,
        locator: (selector: string) => ({
          ...(frame['locator'] as (s: string) => Record<string, unknown>)(selector),
          nth: () => ({ boundingBox: async () => { throw new Error('Timeout 1000ms exceeded.'); } }),
        }),
      }));
      const out = await controller().controller({ kind: 'observe', screenshot: true }, ctx('run', 'w1'));
      expect(out.image).toBeUndefined();
      expect(out.view!.text).toContain('could not be checked');
    });

    it('takes none when a frame gives no answer', async () => {
      // The check says neither yes nor no when it could not read everything.
      privateOnScreen = null;
      const out = await controller().controller({ kind: 'observe', screenshot: true }, ctx('run', 'w1'));
      expect(out.image).toBeUndefined();
      subFrames = [null];
      privateOnScreen = false;
      const framed = await controller().controller({ kind: 'observe', screenshot: true }, ctx('run2', 'w1'));
      expect(framed.image).toBeUndefined();
    });

    it('knows a private field by its autocomplete token anywhere in the attribute, and a password shown in clear', async () => {
      const { PRIVATE_FIELDS } = await import('./controller.js');
      // Token matches (~=), not prefix or whole-value: `section-pay billing cc-number`.
      for (const token of ['cc-number', 'cc-csc', 'cc-exp', 'one-time-code', 'current-password', 'new-password']) {
        expect(PRIVATE_FIELDS).toContain(`[autocomplete~="${token}" i]`);
      }
      expect(PRIVATE_FIELDS).not.toMatch(/autocomplete\^=|autocomplete="/);
      expect(PRIVATE_FIELDS).toContain('input[name*="password" i]');
    });

    it('knows a one-time code without its autocomplete token, by name, id or label', async () => {
      const { PRIVATE_FIELDS, PRIVATE_LABEL } = await import('./controller.js');
      for (const field of ['input[name*="otp" i]', 'input[id*="verification" i]', 'input[name*="2fa" i]', 'input[maxlength="1"][inputmode="numeric" i]']) {
        expect(PRIVATE_FIELDS).toContain(field);
      }
      for (const label of ['Verification code', 'One-time password', 'Enter your OTP', '2FA code', 'Security code', 'PIN', 'Two-step code']) {
        expect(label).toMatch(PRIVATE_LABEL);
      }
      for (const label of ['Promo code', 'Postal code', 'Search', 'Your name', 'Spinach']) expect(label).not.toMatch(PRIVATE_LABEL);
    });

    it('knows a PIN by its name or id as a word of it, not inside another word', async () => {
      const { PRIVATE_FIELDS } = await import('./controller.js');
      for (const field of ['input[name$="pin" i]', 'input[id$="pin" i]', 'input[name*="pin_" i]', 'input[id*="pin-" i]', 'input[name*="pin]" i]']) {
        expect(PRIVATE_FIELDS).toContain(field);
      }
      // "shipping", "spinner": the bare word is never matched anywhere in a name.
      expect(PRIVATE_FIELDS).not.toContain('*="pin" i]');
    });

    it('knows a card number or code by its id as well as its name', async () => {
      const { PRIVATE_FIELDS } = await import('./controller.js');
      for (const word of ['card-number', 'card_number', 'cardnumber', 'cvc', 'cvv', 'passwd']) {
        expect(PRIVATE_FIELDS).toContain(`input[id*="${word}" i]`);
        expect(PRIVATE_FIELDS).toContain(`input[name*="${word}" i]`);
      }
    });

    it('recognizes card expiry by name, id and label without autocomplete', async () => {
      const { PRIVATE_FIELDS, PRIVATE_LABEL } = await import('./controller.js');
      for (const word of ['expiry', 'expiration', 'exp_month', 'exp_year', 'cc-exp', 'card_exp']) {
        expect(PRIVATE_FIELDS).toContain(`input[name*="${word}" i]`);
        expect(PRIVATE_FIELDS).toContain(`input[id*="${word}" i]`);
      }
      for (const label of ['Expiry', 'Expiration date', 'Card expiry', 'Expiry month', 'Expiry year', 'Expires', 'Exp. date', 'Exp month', 'Exp. year', 'MM/YY', 'Exp. (MM/YYYY)']) {
        expect(label).toMatch(PRIVATE_LABEL);
      }
      for (const label of ['Experience', 'Expected date', 'Expense report', 'Search']) expect(label).not.toMatch(PRIVATE_LABEL);
    });

    it.each(['MM/YY', 'MM / YY', 'MM/YYYY', 'MM / YYYY', 'MM-YY', 'MM', 'YY', 'YYYY'])('withholds screenshots for the expiry placeholder %s', async (text) => {
      privateOnScreen = true;
      placeholderOnly = true;
      placeholderText = text;
      const out = await controller().controller({ kind: 'observe', screenshot: true }, ctx('run', 'w1'));
      expect(out.image).toBeUndefined();
      expect(out.view!.text).toContain('a password, card or one-time-code field is on screen');
    });

    it('withholds a screenshot after a horizontal scroll during capture', async () => {
      let scrollX = 0;
      extra['evaluate'] = async () => ({ width: 1280, height: 800, scrollX, scrollY: 0, scrollHeight: 1600 });
      const shoot = extra['screenshot'] as (opts: unknown) => Promise<Uint8Array>;
      extra['screenshot'] = async (opts: unknown) => { scrollX = 200; return shoot(opts); };
      const out = await controller().controller({ kind: 'observe', screenshot: true, marked: true }, ctx('run', 'w1'));
      expect(out.image).toBeUndefined();
      expect(out.view!.text).toContain('No screenshot: the page moved');
    });

    it('treats cardholder names as private without autocomplete', async () => {
      const { PRIVATE_FIELDS, PRIVATE_LABEL, PRIVATE_PLACEHOLDER } = await import('./controller.js');
      for (const field of ['cardholder', 'card_holder', 'card-holder', 'nameoncard', 'name_on_card', 'name-on-card']) {
        expect(PRIVATE_FIELDS).toContain(`input[name*="${field}" i]`);
        expect(PRIVATE_FIELDS).toContain(`input[id*="${field}" i]`);
      }
      for (const text of ['Name on card', 'Name on the card', 'Cardholder name', 'Card Holder Name']) {
        expect(text).toMatch(PRIVATE_LABEL);
        expect(text).toMatch(PRIVATE_PLACEHOLDER);
      }
      expect('Your name').not.toMatch(PRIVATE_LABEL);
    });

    it('withholds a picture of a page that scrolled between its view and the picture', async () => {
      // The view's boxes, and the marks drawn from them, are of where it was.
      let scrollY = 0;
      extra['evaluate'] = async () => ({ width: 1280, height: 800, scrollX: 0, scrollY, scrollHeight: 1600 });
      const shoot = extra['screenshot'] as (opts: unknown) => Promise<Uint8Array>;
      extra['screenshot'] = async (opts: unknown) => { scrollY = 400; return shoot(opts); };
      const out = await controller().controller({ kind: 'observe', screenshot: true }, ctx('run', 'w1'));
      expect(out.image).toBeUndefined();
      expect(out.view!.text).toContain('No screenshot: the page moved while it was being looked at.');
    });

    it('withholds marks after controls move during capture without a viewport change', async () => {
      const shoot = extra['screenshot'] as (opts: unknown) => Promise<Uint8Array>;
      extra['screenshot'] = async (opts: unknown) => {
        snapshot = BOOKING.replace('[box=84,0,32,25]', '[box=400,200,32,25]');
        return shoot(opts);
      };
      const out = await controller().controller({ kind: 'observe', screenshot: true, marked: true }, ctx('run', 'w1'));
      expect(out.image).toBeUndefined();
      expect(out.view!.text).toContain('controls changed');
    });

    it('withholds a report capture, too, when controls move during it, so its boxes never miss (Codex on 0c23f46)', async () => {
      const shoot = extra['screenshot'] as (opts: unknown) => Promise<Uint8Array>;
      extra['screenshot'] = async (opts: unknown) => {
        snapshot = BOOKING.replace('[box=84,0,32,25]', '[box=400,200,32,25]');
        return shoot(opts);
      };
      const out = await controller().controller({ kind: 'observe', pageView: true, screenshot: true, capture: true }, ctx('run', 'w1'));
      expect(out.image).toBeUndefined();
      expect(out.boxes).toBeUndefined();
      expect(out.view!.text).toContain('controls changed');
    });

    it('does not retain an unseen renamed control from marked screenshot validation', async () => {
      const shoot = extra['screenshot'] as (opts: unknown) => Promise<Uint8Array>;
      extra['screenshot'] = async (opts: unknown) => {
        snapshot = BOOKING.replace('button "Account"', 'button "Delete account"');
        return shoot(opts);
      };
      const c = controller();
      const seen = await c.controller({ kind: 'observe', screenshot: true, marked: true }, ctx('run', 'w1'));
      expect(seen.view!.labels.e5).toBe('button "Account"');
      page.calls = [];
      const clicked = await c.controller({ kind: 'click', ref: 'e5', expectDocument: seen.document }, ctx('run', 'w1'));
      expect(clicked.ok).toBe(false);
      expect(page.calls).not.toContain('aria-ref=e5 click');
      expect(seen.image).toBeUndefined();
    });

    it('does not advance the shown view number for a private marked validation', async () => {
      const c = controller();
      await c.controller({ kind: 'observe', screenshot: true, marked: true }, ctx('run', 'w1'));
      const next = await c.controller({ kind: 'observe' }, ctx('run', 'w1'));
      expect(next.view!.text).toMatch(/^\[Page view 2\]/);
    });

    it('rejects an oversized viewport before invoking screenshot', async () => {
      extra['evaluate'] = async () => ({ width: 100_000, height: 100_000, scrollX: 0, scrollY: 0, scrollHeight: 100_000 });
      const out = await controller().controller({ kind: 'observe', screenshot: true }, ctx('run', 'w1'));
      expect(out.image).toBeUndefined();
      expect(page.calls.some((x) => x.startsWith('shot:'))).toBe(false);
      expect(out.view!.text).toContain('viewport is too large');
      // Said in a field too, so a caller counting pictures can tell.
      expect(out.imageWithheld).toBe(true);
    });

    it('bounds the screenshot clip even if the viewport grows during capture', async () => {
      let requested: Record<string, unknown> | undefined;
      const shoot = extra['screenshot'] as (opts: unknown) => Promise<Uint8Array>;
      extra['screenshot'] = async (opts: Record<string, unknown>) => { requested = opts; return shoot(opts); };
      await controller().controller({ kind: 'observe', screenshot: true }, ctx('run', 'w1'));
      expect(requested).toMatchObject({ clip: { x: 0, y: 0, width: 1280, height: 800 } });
    });

    it('withholds it for a field known only by its label', async () => {
      privateOnScreen = true;
      labelledOnly = true;
      const out = await controller().controller({ kind: 'observe', screenshot: true }, ctx('run', 'w1'));
      expect(out.image).toBeUndefined();
      expect(out.view!.text).toContain('No screenshot: a password, card or one-time-code field is on screen.');
    });

    describe('in a closed shadow root, which Playwright cannot reach', () => {
      /** A document whose one element holds `inside` behind a shadow root of `mode`. */
      const shadowed = (inside: Record<string, unknown>, mode = 'closed') => ({
        nodeId: 1, nodeType: 9, nodeName: '#document', children: [
          { nodeId: 2, nodeType: 1, nodeName: 'DIV', shadowRoots: [
            { nodeId: 3, nodeType: 11, nodeName: '#document-fragment', shadowRootType: mode, children: [{ nodeId: 4, nodeType: 1, ...inside }] },
          ] },
        ],
      });
      const ON_SCREEN = [10, 300, 200, 300, 200, 320, 10, 320];

      it('takes none while a text field there is on screen', async () => {
        // Playwright's queries found nothing; the browser's own DOM shows the field.
        cdp.dom = shadowed({ nodeName: 'INPUT', attributes: ['value', '493021'] });
        cdp.boxes.set(4, ON_SCREEN);
        const out = await controller().controller({ kind: 'observe', screenshot: true }, ctx('run', 'w1'));
        expect(out.image).toBeUndefined();
        expect(out.view!.text).toContain('No screenshot: the page could not be checked for password, card or one-time-code fields.');
        expect(cdp.calls).toContainEqual({ method: 'DOM.getDocument', params: { depth: -1, pierce: true } });
      });

      it('withholds native and semantic selection fields inside closed roots', async () => {
        for (const inside of [
          { nodeName: 'SELECT', attributes: ['autocomplete', 'cc-exp-month'] },
          { nodeName: 'SELECT', attributes: ['autocomplete', 'cc-exp-year'] },
          { nodeName: 'SELECT', attributes: ['name', 'expiry'] },
          { nodeName: 'DIV', attributes: ['role', 'combobox'] },
          { nodeName: 'DIV', attributes: ['role', 'listbox'] },
        ]) {
          cdp.dom = shadowed(inside);
          cdp.boxes.set(4, ON_SCREEN);
          const out = await controller().controller({ kind: 'observe', screenshot: true }, ctx('run', 'w1'));
          expect(out.image, JSON.stringify(inside)).toBeUndefined();
        }
      });

      it('looks inside an iframe of the same process, and at editable text', async () => {
        cdp.dom = { nodeId: 1, nodeType: 9, nodeName: '#document', children: [
          { nodeId: 5, nodeType: 1, nodeName: 'IFRAME', contentDocument: shadowed({ nodeName: 'DIV', attributes: ['contenteditable', ''] }) },
        ] };
        cdp.boxes.set(4, ON_SCREEN);
        const out = await controller().controller({ kind: 'observe', screenshot: true }, ctx('run', 'w1'));
        expect(out.image).toBeUndefined();
      });

      it('still pictures a page whose field there is off screen, not laid out, not typed into, or in an open root', async () => {
        const cases: Array<[Record<string, unknown>, number[] | undefined, string?]> = [
          [{ nodeName: 'INPUT' }, [10, 2000, 200, 2000, 200, 2020, 10, 2020]],
          [{ nodeName: 'INPUT' }, undefined],
          [{ nodeName: 'INPUT', attributes: ['type', 'checkbox'] }, ON_SCREEN],
          [{ nodeName: 'INPUT', attributes: ['type', 'hidden'] }, ON_SCREEN],
          [{ nodeName: 'SELECT' }, [10, 2000, 200, 2000, 200, 2020, 10, 2020]],
          [{ nodeName: 'SELECT' }, ON_SCREEN, 'open'],
          // An open root is Playwright's to read, and it found nothing there.
          [{ nodeName: 'INPUT' }, ON_SCREEN, 'open'],
        ];
        for (const [inside, box, mode] of cases) {
          cdp.dom = shadowed(inside, mode);
          cdp.boxes = new Map(box ? [[4, box]] : []);
          const out = await controller().controller({ kind: 'observe', screenshot: true }, ctx('run', 'w1'));
          expect(out.image, JSON.stringify([inside, box, mode])).toBeDefined();
        }
      });

      it('does not read a DOM larger than it can safely take in one message', async () => {
        // The browser's own count, read first: past the bound the page is
        // not read, and counts as unchecked.
        const send = cdp.send;
        cdp.send = async (method: string, params?: Record<string, unknown>) => {
          if (method === 'Performance.getMetrics') return { metrics: [{ name: 'Nodes', value: 400_000 }] };
          return send(method, params);
        };
        try {
          const out = await controller().controller({ kind: 'observe', screenshot: true }, ctx('run', 'w1'));
          expect(out.image).toBeUndefined();
          expect(out.view!.text).toContain('could not be checked');
          expect(cdp.sent).not.toContain('DOM.getDocument');
        } finally {
          cdp.send = send;
        }
        // An ordinary count is read through.
        cdp.send = async (method: string, params?: Record<string, unknown>) => {
          if (method === 'Performance.getMetrics') return { metrics: [{ name: 'Nodes', value: 4_000 }] };
          return send(method, params);
        };
        try {
          const out = await controller().controller({ kind: 'observe', screenshot: true }, ctx('run2', 'w1'));
          expect(out.image).toBeDefined();
        } finally {
          cdp.send = send;
        }
      });

      it('takes none when the browser cannot describe the page', async () => {
        const send = cdp.send;
        cdp.send = async (method: string, params?: Record<string, unknown>) => {
          if (method === 'DOM.getDocument') throw new Error('target closed');
          return send(method, params);
        };
        try {
          const out = await controller().controller({ kind: 'observe', screenshot: true }, ctx('run', 'w1'));
          expect(out.image).toBeUndefined();
          expect(out.view!.text).toContain('could not be checked');
        } finally {
          cdp.send = send;
        }
      });

      it('looks in a cross-site frame through a session of its own', async () => {
        subFrames = [false];
        const own = fakeCdp();
        own.dom = shadowed({ nodeName: 'TEXTAREA' });
        // Its own coordinates: anywhere at all counts, the frame being on screen.
        own.boxes.set(4, [0, 900, 50, 900, 50, 920, 0, 920]);
        frameCdp = async () => own;
        const out = await controller().controller({ kind: 'observe', screenshot: true }, ctx('run', 'w1'));
        expect(out.image).toBeUndefined();
        expect(own.detached).toBe(true);
        // One that cannot be opened for another reason is not let through.
        frameCdp = async () => { throw new Error('Target closed'); };
        const failed = await controller().controller({ kind: 'observe', screenshot: true }, ctx('run2', 'w1'));
        expect(failed.image).toBeUndefined();
        // And an empty one is.
        frameCdp = async () => fakeCdp();
        const empty = await controller().controller({ kind: 'observe', screenshot: true }, ctx('run3', 'w1'));
        expect(empty.image).toBeDefined();
      });
    });

    it('withholds it for a card field known only by its placeholder', async () => {
      const { PRIVATE_PLACEHOLDER } = await import('./controller.js');
      for (const text of ['Card number', '1234 1234 1234 1234', '•••• •••• •••• ••••', 'CVC', 'Password', 'Enter code (OTP)']) {
        expect(text).toMatch(PRIVATE_PLACEHOLDER);
      }
      for (const text of ['Search', 'Your email', 'Promo code', 'Postal code']) expect(text).not.toMatch(PRIVATE_PLACEHOLDER);
      privateOnScreen = true;
      placeholderOnly = true;
      const out = await controller().controller({ kind: 'observe', screenshot: true }, ctx('run', 'w1'));
      expect(out.image).toBeUndefined();
      expect(out.view!.text).toContain('No screenshot: a password, card or one-time-code field is on screen.');
      // And none in a frame it cannot ask by placeholder.
      privateOnScreen = false;
      placeholderOnly = false;
      const frames = extra['frames'] as () => Array<Record<string, unknown>>;
      extra['frames'] = () => frames().map(({ getByPlaceholder: _unused, ...frame }) => frame);
      const blind = await controller().controller({ kind: 'observe', screenshot: true }, ctx('run2', 'w1'));
      expect(blind.image).toBeUndefined();
      expect(blind.view!.text).toContain('could not be checked');
    });

    it('takes none in a frame it cannot ask by label', async () => {
      const frames = extra['frames'] as () => Array<Record<string, unknown>>;
      extra['frames'] = () => frames().map(({ getByLabel: _unused, ...frame }) => frame);
      const out = await controller().controller({ kind: 'observe', screenshot: true }, ctx('run', 'w1'));
      expect(out.image).toBeUndefined();
      expect(out.view!.text).toContain('could not be checked');
    });

    it('takes none when the page itself cannot be checked', async () => {
      privateOnScreen = 'throws';
      const out = await controller().controller({ kind: 'observe', screenshot: true }, ctx('run', 'w1'));
      expect(out.image).toBeUndefined();
      expect(shots()).toEqual([]);
    });

    it('takes none while the person watching has hidden the page', async () => {
      const c = controller();
      await c.controller({ kind: 'observe' }, ctx('run', 'w1'));
      (c as unknown as { runs: Map<string, { hiddenByHolder?: boolean }> }).runs.get('run')!.hiddenByHolder = true;
      const out = await c.controller({ kind: 'observe', screenshot: true }, ctx('run', 'w1'));
      expect(out.image).toBeUndefined();
      expect(out.view!.text).toContain('No screenshot this time: the person watching had hidden the page.');
      expect(shots()).toEqual([]);
    });

    it('skips the first one after a person had control, then carries on', async () => {
      // They may have just typed a password; the field can be gone from
      // the screen while what they typed is still on it.
      const c = controller();
      await c.controller({ kind: 'observe' }, ctx('run', 'w1'));
      let gen: number | undefined;
      await c.startWatching('run', (f) => { gen = f.generation; });
      cdp.pushFrame(1);
      if (gen !== undefined) c.frameSeen('run', gen);
      c.actorEnded('w1');
      expect(await c.takeOver('run')).toEqual({ ok: true });
      expect(c.handBack('run')).toBe(true);

      const first = await c.controller({ kind: 'observe', screenshot: true }, ctx('run', 'w2'));
      expect(first.ok).toBe(true);
      expect(first.image).toBeUndefined();
      expect(first.view!.text).toContain('No screenshot this time: a person was just using this page.');
      const second = await c.controller({ kind: 'observe', screenshot: true }, ctx('run', 'w2'));
      expect(second.image).toBeDefined();
    });

    it('says so when the picture could not be taken, and the action still counts', async () => {
      shotFails = true;
      const out = await controller().controller({ kind: 'click', selector: '#go', pageView: true, screenshot: true }, ctx('run', 'w1'));
      expect(out.ok).toBe(true);
      expect(out.image).toBeUndefined();
      expect(out.view!.text).toContain('No screenshot: the picture could not be taken.');
    });

    it('draws the refs on a copy when marks are asked for', async () => {
      const send = cdp.send;
      cdp.send = async (method: string, params?: Record<string, unknown>) => {
        if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'MAIN' } } };
        if (method === 'Page.createIsolatedWorld') return { executionContextId: 7 };
        if (method === 'Runtime.evaluate') {
          // What is drawn: the controls on screen, never a heading.
          const expression = String(params?.['expression']);
          page.calls.push(`marks:${['e5', 'e9', 'e11'].filter((r) => expression.includes(`"ref":"${r}"`)).join(',')}`);
          return { result: { value: MARKED64 } };
        }
        return send(method, params);
      };
      try {
        const out = await controller().controller({ kind: 'observe', screenshot: true, marked: true }, ctx('run', 'w1'));
        expect(out.image).toMatchObject({ data: MARKED64, width: 1280, height: 800 });
        expect(page.calls).toContain('marks:e5,e9,e11');
      } finally {
        cdp.send = send;
      }
    });

    it('sends the clean picture when the drawn marks are not a JPEG of the same size', async () => {
      // Sent under the clean picture's size: anything else drawn is not sent.
      const send = cdp.send;
      let drawn = '';
      cdp.send = async (method: string, params?: Record<string, unknown>) => {
        if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'MAIN' } } };
        if (method === 'Page.createIsolatedWorld') return { executionContextId: 7 };
        if (method === 'Runtime.evaluate') return { result: { value: drawn } };
        return send(method, params);
      };
      try {
        for (const value of [
          Buffer.from('MARKED').toString('base64'),
          Buffer.from(jpeg(640, 400)).toString('base64'),
          `${MARKED64}${'A'.repeat(2_000_001)}`,
        ]) {
          drawn = value;
          const out = await controller().controller({ kind: 'observe', screenshot: true, marked: true }, ctx('run', 'w1'));
          expect(out.image).toMatchObject({ data: SHOT64, width: 1280, height: 800 });
        }
      } finally {
        cdp.send = send;
      }
    });

    it('sends the clean picture when the marks cannot be drawn', async () => {
      // The fake CDP answers none of the drawing calls.
      const out = await controller().controller({ kind: 'observe', screenshot: true, marked: true }, ctx('run', 'w1'));
      expect(out.image?.data).toBe(SHOT64);
    });

    it('retries transient failed marks on unchanged pixels before caching the marked image', async () => {
      const send = cdp.send;
      let attempts = 0;
      cdp.send = async (method: string, params?: Record<string, unknown>) => {
        if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'MAIN' } } };
        if (method === 'Page.createIsolatedWorld') return { executionContextId: 7 };
        if (method === 'Runtime.evaluate') {
          attempts++;
          return attempts === 1 ? {} : { result: { value: MARKED64 } };
        }
        return send(method, params);
      };
      try {
        const c = controller();
        const step = () => c.controller({ kind: 'click', selector: '#next', pageView: true, screenshot: true, marked: true }, ctx('run', 'w1'));
        expect((await step()).image?.data).toBe(SHOT64);
        expect((await step()).image?.data).toBe(MARKED64);
        expect(attempts).toBe(2);
        expect((await step()).imageUnchanged).toBe(true);
        expect(attempts).toBe(2);
      } finally { cdp.send = send; }
    });

    it('sends the clean picture when drawing the marks never finishes', async () => {
      // A renderer that is stuck: the drawing call never answers.
      const send = cdp.send;
      cdp.send = async (method: string, params?: Record<string, unknown>) => {
        if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'MAIN' } } };
        if (method === 'Page.createIsolatedWorld') return { executionContextId: 7 };
        if (method === 'Runtime.evaluate') return new Promise(() => {});
        return send(method, params);
      };
      try {
        const started = Date.now();
        const out = await controller().controller({ kind: 'observe', screenshot: true, marked: true }, ctx('run', 'w1'));
        expect(out.image?.data).toBe(SHOT64);
        expect(Date.now() - started).toBeLessThan(6_000);
      } finally {
        cdp.send = send;
      }
    }, 10_000);

    it('sends a new marked picture when the refs on the same pixels changed', async () => {
      // An app swapped its controls for identical ones: the same picture, new refs.
      const send = cdp.send;
      cdp.send = async (method: string, params?: Record<string, unknown>) => {
        if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'MAIN' } } };
        if (method === 'Page.createIsolatedWorld') return { executionContextId: 7 };
        if (method === 'Runtime.evaluate') return { result: { value: MARKED64 } };
        return send(method, params);
      };
      try {
        const c = controller();
        await c.controller({ kind: 'click', selector: '#a', pageView: true, screenshot: true, marked: true }, ctx('run', 'w1'));
        const same = await c.controller({ kind: 'click', selector: '#b', pageView: true, screenshot: true, marked: true }, ctx('run', 'w1'));
        expect(same.imageUnchanged).toBe(true);
        snapshot = BOOKING.replace('[ref=e5]', '[ref=e50]');
        liveRefs.add('e50');
        const swapped = await c.controller({ kind: 'click', selector: '#c', pageView: true, screenshot: true, marked: true }, ctx('run', 'w1'));
        expect(swapped.image).toBeDefined();
        expect(swapped.imageUnchanged).toBeUndefined();
      } finally {
        cdp.send = send;
      }
    });

    it('draws nothing unless marks are asked for', async () => {
      await controller().controller({ kind: 'observe', screenshot: true }, ctx('run', 'w1'));
      expect(cdp.sent).not.toContain('Page.createIsolatedWorld');
    });

    it('gives the picture\'s own size, whatever the page says of itself', async () => {
      // A page can redefine innerWidth; the router prices the image by this size.
      extra['evaluate'] = async (expression: string) => (
        expression.includes('one-time-code') ? false : { width: 320, height: 200, scrollX: 0, scrollY: 0, scrollHeight: 200 });
      SHOT = jpeg(1920, 1080);
      const out = await controller().controller({ kind: 'observe', screenshot: true }, ctx('run', 'w1'));
      expect(out.image).toMatchObject({ width: 1920, height: 1080 });
    });

    it('takes none when the picture does not say its size', async () => {
      SHOT = new Uint8Array([1, 2, 3]);
      const out = await controller().controller({ kind: 'observe', screenshot: true }, ctx('run', 'w1'));
      expect(out.image).toBeUndefined();
      expect(out.view!.text).toContain('No screenshot: the picture could not be taken.');
    });

    it('cannot price a picture whose size it does not know, so takes none', async () => {
      extra['evaluate'] = async (expression: string) => (expression.includes('one-time-code') ? false : { width: 'wide' });
      const out = await controller().controller({ kind: 'observe', screenshot: true }, ctx('run', 'w1'));
      expect(out.image).toBeUndefined();
      expect(shots()).toEqual([]);
    });
  });

  it('leaves out a scroll position the page did not report as numbers', async () => {
    extra['evaluate'] = async () => ({ width: '1280', height: 800, scrollX: 0, scrollY: 0, scrollHeight: 1600 });
    const out = await controller().controller({ kind: 'observe' }, ctx('run', 'w1'));
    expect(out.view!.text).not.toContain('Viewport');
  });
});

describe('a failed action is told without Playwright\'s call log', () => {
  it('drops attributes from tags whose closing bracket is past the error bound', async () => {
    const { actionError } = await import('./controller.js');
    for (const value of ['hunter2secret', 'hunter2<tail>secret']) {
      const said = actionError(new Error(`Error: <input value="${value}" data-note="${'x'.repeat(1000)}"> is not a select`));
      expect(said).not.toContain('hunter2');
      expect(said).not.toContain('value=');
      expect(said.length).toBeLessThanOrEqual(500);
    }
  });
  it('keeps the reason and drops the log, which quotes the element\'s attributes', async () => {
    // Captured from Playwright 1.62: the log printed a password field whole.
    const { actionError } = await import('./controller.js');
    const err = new Error([
      'locator.selectOption: Error: Element is not a <select> element',
      'Call log:',
      '\u001b[2m  - waiting for locator(\'aria-ref=e7\')\u001b[22m',
      '\u001b[2m    - locator resolved to <input type="password" aria-label="Password" value="hunter2secret"/>\u001b[22m',
    ].join('\n'));
    expect(actionError(err)).toBe('locator.selectOption: Error: Element is not a <select> element');
    expect(actionError('plain')).toBe('plain');
  });

  it('says why a control never became ready, in fixed words, with only a covering tag\'s name from the log', async () => {
    // "Timeout 10000ms exceeded" alone gave the model, and the person watching,
    // nothing to act on. The reason is in the log; the log itself is not passed on.
    const { actionError } = await import('./controller.js');
    const timeout = (...log: string[]) => new Error(['elementHandle.click: Timeout 10000ms exceeded.', 'Call log:', ...log].join('\n'));
    const covered = actionError(timeout(
      '  - attempting click action',
      '    - waiting for element to be visible, enabled and stable',
      '  - <ytd-video-preview id="video-preview" data-secret="hunter2"> intercepts pointer events',
      '  - retrying click action',
    ));
    expect(covered).toBe('elementHandle.click: Timeout 10000ms exceeded. Why: another element (<ytd-video-preview>) covers it and would take the click. Scroll, close what covers it, or choose another control.');
    expect(covered).not.toContain('hunter2');
    expect(actionError(timeout('    - element is not visible'))).toContain('Why: it is not visible on the page.');
    expect(actionError(timeout('    - element is not stable', '    - element is not visible'))).toContain('not visible');
    expect(actionError(timeout('  - waiting for locator'))).toBe('elementHandle.click: Timeout 10000ms exceeded.');
  });

  it('stays quick and short on a reason built to be slow to clean', async () => {
    // Playwright repeats the selector in its first line: thousands of
    // unclosed "<a" used to take seconds to scan.
    const { actionError } = await import('./controller.js');
    const started = Date.now();
    const said = actionError(new Error(`locator.waitFor: Timeout waiting for ${'<a'.repeat(100_000)}`));
    expect(Date.now() - started).toBeLessThan(200);
    expect(said.length).toBeLessThanOrEqual(500);
  });

  it('drops the elements a strict-mode error lists, which come before any log', async () => {
    // Captured from Playwright 1.62: a selector matching two fields quotes
    // both, and a page that mirrors a field's value into its attribute shows
    // what was typed.
    const { actionError } = await import('./controller.js');
    const err = new Error([
      'locator.selectOption: Error: strict mode violation: locator(\'input\') resolved to 2 elements:',
      '    1) <input name="user" value="alice"/> aka locator(\'input[name="user"]\')',
      '    2) <input type="password" value="hunter2-secret"/> aka locator(\'input[type="password"]\')',
      '',
      'Call log:',
      '  - waiting for locator(\'input\')',
    ].join('\n'));
    const said = actionError(err);
    expect(said).toBe('locator.selectOption: Error: strict mode violation: locator(\'input\') resolved to 2 elements:');
    expect(said).not.toContain('hunter2');
    // An element in the reason itself keeps its tag and nothing else.
    expect(actionError(new Error('Error: <input type="password" value="hunter2"> is not a <select> element')))
      .toBe('Error: <input> is not a <select> element');
  });

  it('applies to what the model is told', async () => {
    const c = new RemoteBrowserController({ provider: fakeProvider().provider });
    page.click = async () => { throw new Error('page.click: Timeout 30000ms exceeded.\nCall log:\n  - waiting for <input value="secret">'); };
    const out = await c.controller({ kind: 'click', selector: '#x' }, ctx('run', 'w1'));
    expect(out).toMatchObject({ ok: false, detail: 'page.click: Timeout 30000ms exceeded.' });
  });
});
