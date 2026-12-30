// ─────────────────────────────────────────────
//  Cascade AI — The device relay
// ─────────────────────────────────────────────
//
//  One agent connection to one leased tab. Presents a browser-level CDP endpoint,
//  which is what Playwright expects, over the tab's session. Every command goes
//  through the policy and the fence; every event and URL-bearing reply goes through
//  the filter. The agent's connection dropping, a bad frame, or anything ending the
//  lease fails closed: there is no resume.

import type { WebSocket } from 'ws';
import { type CdpClient, type CdpMessage, connectCdp } from './cdp-client.js';
import { type CommandFrame, type FrameTreeNode, HIDDEN_HISTORY_URL, checkCommand, filterEvent, filterReply, filterTargetInfo, parseFrame } from './command-policy.js';
import { type Consent, onConsentedSite } from './egress-rules.js';
import type { PageEndMode, RequestEnforcer } from './request-enforcer.js';
import { settlesWithin } from './settles.js';
import { PRIVATE_FIELDS, PRIVATE_PLACEHOLDER } from '../private-fields.js';
import { CommandDropped, CommandFenced, type CommandTransport, type TabLease, createFencedForwarder } from './tab-lease.js';

const TAB_SESSION = 'cascade-tab-1';
const SCRIPT_REMOVE_TIMEOUT_MS = 1000;
const TAB_READY_TIMEOUT_MS = 3000;
const TAB_CONNECT_TIMEOUT_MS = 3000;
// What may wait while the tab is reached and checked. A client's setup burst is far smaller.
const EARLY_FRAMES_MAX = 1000;
const EARLY_BYTES_MAX = 4 * 1024 * 1024;

/**
 * Run in the tab around a screenshot the person allowed: blurs every field
 * that can hold a password, a card or a one-time code, in the page and in every
 * same-site frame inside it, and every frame from another site (a payment form
 * is usually one), then takes the blur off.
 *
 * Set on each element's own style through the CSSOM, not as a stylesheet: a
 * site's Content-Security-Policy can refuse an inserted <style> without any
 * error, and the CSSOM is not something it governs. And checked: every element
 * must then compute a blur, or the guard says no and no picture is taken.
 * Each element keeps what its own style said before, and gets it back.
 */
/** The isolated world the screenshot guard runs in: none of the page's own scripts are there. */
const SHOT_WORLD = 'cascade-screenshot-guard';

export const SHOT_GUARD_ON = `(() => {
  // The controller's own description of a private field (private-fields.ts):
  // a password shown in clear by its "show" button, card and code fields by
  // name, id or autocomplete token, one box per digit. And a field known only
  // by its label or placeholder.
  const SEL = ${JSON.stringify(PRIVATE_FIELDS + ', input[name*="card" i], input[id*="card" i]')};
  const SAYS = new RegExp(${JSON.stringify(PRIVATE_PLACEHOLDER.source)}, 'i');
  const TEXT = 'input:not([type=hidden i]):not([type=checkbox i]):not([type=radio i]):not([type=button i]):not([type=submit i]):not([type=reset i]):not([type=image i]):not([type=range i]):not([type=color i]):not([type=file i]), textarea, select, [contenteditable]:not([contenteditable="false" i]), [role="textbox" i], [role="searchbox" i], [role="combobox" i], [role="spinbutton" i]';
  const said = (el) => {
    const doc = el.ownerDocument;
    const parts = [el.getAttribute('aria-label'), el.getAttribute('placeholder')];
    for (const l of el.labels || []) parts.push(l.textContent);
    // An id names an element in the field's own tree: its shadow root, if it is in one.
    const tree = el.getRootNode();
    const byId = (id) => (typeof tree.getElementById === 'function' ? tree.getElementById(id) : null) || doc.getElementById(id);
    for (const id of (el.getAttribute('aria-labelledby') || '').split(/\\s+/)) if (id) parts.push(byId(id)?.textContent);
    return SAYS.test(parts.filter(Boolean).join(' '));
  };
  const MARK = 'data-cascade-shot-blur';
  const marked = [];
  // A transition or an animation on the filter would ease the blur in, and the
  // picture could catch it half-way: both are off while it is taken.
  const PROPS = ['transition', 'animation', 'filter'];
  const blur = (el) => {
    if (el.hasAttribute(MARK)) { marked.push(el); return; }
    el.setAttribute(MARK, JSON.stringify(PROPS.map((p) => [el.style.getPropertyValue(p), el.style.getPropertyPriority(p)])));
    el.style.setProperty('transition', 'none', 'important');
    el.style.setProperty('animation', 'none', 'important');
    el.style.setProperty('filter', 'blur(12px)', 'important');
    marked.push(el);
  };
  // A document or an open shadow root; a closed one is checked before this
  // runs, by the device (see closedRootHolds).
  const guard = (root, depth) => {
    for (const el of root.querySelectorAll(SEL)) blur(el);
    for (const el of root.querySelectorAll(TEXT)) if (said(el)) blur(el);
    // An embedded document or plug-in (<object>, <embed>) is blurred whole: what
    // it shows is not this document's to look into.
    for (const el of root.querySelectorAll('object, embed')) blur(el);
    for (const f of root.querySelectorAll('iframe, frame')) {
      let inner = null;
      try { inner = f.contentDocument; } catch { inner = null; }
      if (inner && inner.documentElement && depth < 8) guard(inner, depth + 1);
      else blur(f);
    }
    for (const el of root.querySelectorAll('*')) {
      if (!el.shadowRoot) continue;
      if (depth < 32) guard(el.shadowRoot, depth + 1); else blur(el);
    }
  };
  guard(document, 0);
  // The blur as it is now, at full strength: not on its way there.
  return marked.every((el) => {
    const view = el.ownerDocument.defaultView;
    const m = view && /blur\\(([0-9.]+)px\\)/.exec(view.getComputedStyle(el).filter);
    return !!m && Number(m[1]) >= 12;
  });
})()`;
export const SHOT_GUARD_OFF = `(() => {
  const MARK = 'data-cascade-shot-blur';
  const clear = (root, depth) => {
    for (const el of root.querySelectorAll('[' + MARK + ']')) {
      const PROPS = ['transition', 'animation', 'filter'];
      let before = [];
      try { before = JSON.parse(el.getAttribute(MARK)); } catch { /* the page changed it: take ours off */ }
      PROPS.forEach((p, i) => {
        const was = Array.isArray(before[i]) ? before[i] : ['', ''];
        if (was[0]) el.style.setProperty(p, was[0], was[1]); else el.style.removeProperty(p);
      });
      el.removeAttribute(MARK);
    }
    for (const f of root.querySelectorAll('iframe, frame')) {
      let inner = null;
      try { inner = f.contentDocument; } catch { inner = null; }
      if (inner && inner.documentElement && depth < 8) clear(inner, depth + 1);
    }
    for (const el of root.querySelectorAll('*')) if (el.shadowRoot && depth < 32) clear(el.shadowRoot, depth + 1);
  };
  clear(document, 0);
  return true;
})()`;

/** A node of the DOM as `DOM.getDocument` gives it. */
interface DomNode {
  nodeType?: number;
  nodeName?: string;
  attributes?: string[];
  children?: DomNode[];
  shadowRoots?: Array<DomNode & { shadowRootType?: string }>;
  contentDocument?: DomNode;
}
/** Inputs that take no typed text: nothing for a picture to give away. */
const UNTYPED = new Set(['hidden', 'checkbox', 'radio', 'button', 'submit', 'reset', 'image', 'range', 'color', 'file']);
/** Roles of widgets someone types into, whatever element they are built from. */
const TYPED_ROLES = new Set(['textbox', 'searchbox', 'combobox', 'listbox', 'spinbutton']);

/**
 * Whether a closed shadow root anywhere on the page (its frames' included)
 * holds a field someone types into, or a frame: things the page's own script,
 * and so the blur, cannot reach. A screenshot is refused then, not taken with
 * them in it. Exported for tests.
 */
export function closedRootHolds(root: DomNode | undefined): boolean {
  if (!root) return true;
  // A stack, not recursion: a page decides how deep its DOM goes.
  const stack: Array<[DomNode, boolean]> = [[root, false]];
  while (stack.length) {
    const [node, closed] = stack.pop()!;
    if (closed && (node.nodeType === undefined || node.nodeType === 1)) {
      const name = node.nodeName?.toUpperCase() ?? '';
      const attrs = new Map<string, string>();
      for (let i = 0; i + 1 < (node.attributes?.length ?? 0); i += 2) attrs.set(node.attributes![i]!.toLowerCase(), node.attributes![i + 1]!);
      const editable = attrs.get('contenteditable');
      if (name === 'IFRAME' || name === 'FRAME' || name === 'OBJECT' || name === 'EMBED' || name === 'TEXTAREA' || name === 'SELECT') return true;
      if (name === 'INPUT' && !UNTYPED.has((attrs.get('type') ?? 'text').toLowerCase())) return true;
      if (editable !== undefined && editable.toLowerCase() !== 'false') return true;
      // A custom widget someone types into, by its role: as the controller's own check counts them.
      if ((attrs.get('role') ?? '').toLowerCase().split(/\s+/).some((role) => TYPED_ROLES.has(role))) return true;
    }
    for (const child of node.children ?? []) stack.push([child, closed]);
    for (const shadow of node.shadowRoots ?? []) stack.push([shadow, closed || shadow.shadowRootType === 'closed']);
    if (node.contentDocument) stack.push([node.contentDocument, closed]);
  }
  return false;
}

export interface RelayEvents {
  /** Why a command was refused or the lease ended, for the device's log. Never sent to the server. */
  refusals: string[];
  /** Commands refused for not being on the list, and events dropped for the same reason. */
  refusedMethods: Set<string>;
  droppedEvents: Set<string>;
}

export interface DeviceRelayOptions {
  tabWs: string;
  /**
   * How the device reaches the tab, where it isn't a DevTools WebSocket: the extension's
   * `chrome.debugger`. Absent, the relay connects to `tabWs`.
   */
  connectTab?: () => Promise<CdpClient>;
  consent: Consent;
  lease: TabLease;
  enforcer: RequestEnforcer;
  /** What revoke does to the tab. See RequestEnforcer.endPageActivity. */
  pageEnd: PageEndMode;
  /** Test seam only: a barrier between dispatch and forward. */
  beforeForward?: CommandTransport<unknown>['beforeForward'];
}

export interface DeviceRelay extends RelayEvents {
  /**
   * Serves one agent connection under the lease already held. Resolves when it's over,
   * including the page step. One relay serves one lease generation: its enforcer and
   * browser are that lease's alone, so a later lease needs a fresh launch and relay.
   */
  serve(agent: WebSocket): Promise<void>;
}

/** What, seen during a takeover, leaves the agent's client holding state that's gone. */
const TAKEOVER_CHANGES = new Set([
  'Runtime.executionContextsCleared', 'Runtime.executionContextCreated', 'Runtime.executionContextDestroyed',
  'Page.frameNavigated', 'Page.frameAttached', 'Page.frameDetached',
  // A fragment link or an SPA route: no new document, but a new address.
  'Page.navigatedWithinDocument',
]);

/** The tab's connection, or null if it can't be had in time. One that opens late is closed. */
async function connectWithin(connect: () => Promise<CdpClient>, ms: number): Promise<CdpClient | null> {
  let timer!: ReturnType<typeof setTimeout>;
  let late = false;
  const attempt = connect().then((c) => { if (late) { c.close(); return null; } return c; }, () => null);
  const timeout = new Promise<null>((r) => { timer = setTimeout(() => { late = true; r(null); }, ms); });
  try { return await Promise.race([attempt, timeout]); } finally { clearTimeout(timer); }
}

/** Why the tab can't be served yet, or null. A spinning page must not hold this up. */
async function tabReadyRefusal(enforcer: RequestEnforcer): Promise<string | null> {
  const check = async (): Promise<string | null> => {
    const tab = await enforcer.checkTabBeforeLease();
    if (!tab.ok) return tab.reason;
    return await enforcer.clearForeignHistory() ? null : 'the history of sites without consent could not be cleared';
  };
  let timer!: NodeJS.Timeout;
  const late = new Promise<string>((r) => { timer = setTimeout(() => r('the tab did not answer'), TAB_READY_TIMEOUT_MS); });
  try {
    return await Promise.race([check().catch(() => 'the tab could not be checked'), late]);
  } finally { clearTimeout(timer); }
}

export function createDeviceRelay(opts: DeviceRelayOptions): DeviceRelay {
  const { consent, lease, enforcer } = opts;
  const refusals: string[] = [];
  const refusedMethods = new Set<string>();
  const droppedEvents = new Set<string>();
  let servedGeneration: number | null = null;

  const serve = async (agent: WebSocket): Promise<void> => {
    // The lease this connection serves, pinned before anything is awaited. A later
    // grant on the same tab is another lease: this connection never runs under it.
    const generation = lease.generation();
    if (generation === null) {
      refusals.push('lease ended: the lease is no longer held');
      try { agent.close(1011, 'lease ended'); } catch { /* already closing */ }
      return;
    }
    if (servedGeneration === generation) {
      // One connection per lease. Refused without touching the lease, which another
      // connection of this relay is serving.
      refusals.push('refused: this lease already has a connection');
      try { agent.close(1011, 'lease already has a connection'); } catch { /* already closing */ }
      return;
    }
    if (servedGeneration !== null && servedGeneration !== generation) {
      // The enforcer ended the last lease's page and shut its proxy for good.
      refusals.push('lease ended: this browser has already served a lease; a fresh launch is needed');
      lease.revoke('this browser has already served a lease');
      try { agent.close(1011, 'lease ended'); } catch { /* already closing */ }
      return;
    }
    servedGeneration = generation;
    // Held until the page step below is over: until then the tab can't be leased again,
    // so nothing this teardown does can reach another lease's page.
    const releaseTeardown = lease.holdTeardown()!;
    let finish!: () => void;
    const done = new Promise<void>((r) => { finish = () => { releaseTeardown(); r(); }; });
    const ours = (): boolean => lease.generation() === generation;
    // Why the connection must end, recorded until `end` exists.
    let gone: string | null = null;
    let onGone = (why: string): void => { gone ??= why; };
    // Listen from the start: the agent speaks as soon as it connects.
    // Bounded: past the limit the connection ends rather than holding more in memory.
    const early: string[] = [];
    let earlyBytes = 0;
    let overflowed = false;
    let onFrame = (raw: string): void => {
      if (overflowed) return;
      earlyBytes += raw.length;
      if (early.length >= EARLY_FRAMES_MAX || earlyBytes > EARLY_BYTES_MAX) {
        overflowed = true;
        early.length = 0;
        onGone('too many commands before the tab was ready');
        return;
      }
      early.push(raw);
    };
    agent.on('message', (raw) => onFrame(String(raw)));
    // And for it going away: an 'error' with no listener would take the process down.
    agent.on('close', () => onGone('the connection dropped'));
    agent.on('error', () => onGone('the connection failed'));
    // And for the lease ending while the tab is still being reached.
    lease.onChange((why, state) => { if (state === 'ending' || state === 'idle') onGone(why); });
    const reached = await connectWithin(opts.connectTab ?? (() => connectCdp(opts.tabWs)), TAB_CONNECT_TIMEOUT_MS);
    if (!reached) {
      refusals.push('lease ended: could not reach the tab');
      if (ours()) lease.revoke('could not reach the tab');
      // Nothing ran, but the page step still ends the page and shuts the proxy.
      if (!await enforcer.endPageActivity(opts.pageEnd).catch(() => false)) refusals.push('the browser did not confirm the page ended');
      try { agent.close(1011, 'lease ended'); } catch { /* already closing */ }
      finish();
      return done;
    }
    const tab: CdpClient = reached;
    const knownSessions = new Set([TAB_SESSION]);
    const hiddenSessions = new Set<string>();
    /** Which session each child was announced on: only that one may let it go, and what hangs below it goes too. */
    const announcedOn = new Map<string, string>();
    /** The agent's commands under way, and how each is given up when it lets go of the session it was for. */
    const underWay = new Set<{ sessionId: string | undefined; giveUp(): void }>();
    const injected: { identifier: string; sessionId?: string }[] = [];
    // Registrations forwarded but not yet answered. A revoke can discard such a reply,
    // so its identifier is never known; the page step then closes the tab instead.
    let pendingScripts = 0;
    // The screenshot in progress, if any: see the Page.captureScreenshot branch below.
    let shooting: Promise<void> = Promise.resolve();
    let targetInfo: Record<string, unknown> | null = null;
    let lastId = -1;
    let ended = false;

    const out = (m: object): void => { if (agent.readyState === agent.OPEN) agent.send(JSON.stringify(m)); };
    const errorFrame = (id: number, sessionId: string | undefined, message: string): object =>
      ({ id, ...(sessionId ? { sessionId } : {}), error: { code: -32000, message } });
    const replyError = (id: number, sessionId: string | undefined, message: string): void => { out(errorFrame(id, sessionId, message)); };
    const toTab = (sessionId: string | undefined): string | undefined => (sessionId === TAB_SESSION ? undefined : sessionId);

    // What the tab says goes to the agent in the order the tab said it. An event is
    // forwarded as it arrives, but the answer to one of the agent's commands is read,
    // fenced and filtered first, so an event the tab sent just after that answer used to
    // reach the agent before it. A frame's snapshot (Page.getFrameTree) could then land
    // after its own navigation, and the agent kept the older, empty address for good.
    // So an answer takes its place in line when it arrives, and what came after it waits.
    interface Slot { ready: boolean; m: object | null; detached?: boolean }
    const inLine: Slot[] = [];
    const answering = new Map<number, Slot>();
    /**
     * Commands whose answer is still to be sent. A reply that arrives for one that
     * isn't (refused at a takeover, its answer already sent) holds no place: nothing
     * would ever settle that place, and everything behind it would wait for good.
     */
    const awaiting = new Set<number>();
    const flushLine = (): void => {
      while (inLine.length && inLine[0]!.ready) { const e = inLine.shift()!; if (e.m) out(e.m); }
    };
    const sendInOrder = (m: object): void => {
      if (!inLine.length) { out(m); return; }
      inLine.push({ ready: true, m });
    };
    /** An answer's place in line, taken when the tab's reply arrives. */
    const holdPlace = (key: number): void => {
      if (!awaiting.has(key)) return;
      const slot: Slot = { ready: false, m: null };
      inLine.push(slot);
      answering.set(key, slot);
    };
    /** Sends an answer in its place (or now, if it never had one), and what waited behind it. */
    const settle = (key: number, m: object | null): void => {
      awaiting.delete(key);
      const slot = answering.get(key);
      answering.delete(key);
      if (!slot || slot.detached) { if (m) out(m); return; }
      slot.ready = true;
      slot.m = m;
      flushLine();
    };
    // The agent losing the tab ends the wait: what was in line goes now, as it always
    // did, and an answer still being read goes out when it is ready (fenced, as before).
    lease.onChange((_why, state) => {
      if (state === 'held') return;
      for (const e of inLine.splice(0)) {
        if (e.ready) { if (e.m) out(e.m); } else e.detached = true;
      }
    });

    interface Outbound { key: number; method: string; params: Record<string, unknown>; sessionId?: string; answers?: boolean }
    let nextKey = 1;
    const transport: CommandTransport<Outbound> = {
      ...(opts.beforeForward ? { beforeForward: opts.beforeForward as (c: Outbound) => Promise<void> } : {}),
      write(c) {
        tab.send(c.method, c.params, c.sessionId, c.answers ? () => holdPlace(c.key) : undefined).then(
          (result) => forwarder.deliver(c.key, { result }),
          (e: Error) => forwarder.deliver(c.key, { error: e.message }),
        );
      },
    };
    const forwarder = createFencedForwarder<Outbound, { result?: Record<string, unknown>; error?: string }>(lease, transport, generation);
    /** `answers`: the tab's reply to this is the agent's answer, so it keeps its place in line. */
    const forward = (method: string, params: Record<string, unknown>, sessionId: string | undefined, key = nextKey++, answers = false, wanted?: () => boolean) => {
      return forwarder.dispatch({ key, method, params, ...(answers ? { answers: true } : {}), ...(toTab(sessionId) ? { sessionId: toTab(sessionId)! } : {}) }, key, wanted);
    };

    const end = (why: string): void => {
      if (ended) return;
      ended = true;
      refusals.push(`lease ended: ${why}`);
      // The tab stays `ending` until finish(): no other lease can be granted meanwhile.
      if (ours()) lease.revoke(why);
      void (async () => {
        // In order: the fence has changed and the queue is rejected; now end what's
        // running, and only then let go. Policy and proxy stay on until this is done.
        // A spinning page answers neither call, so each is bounded. A script that's still
        // registered would run on about:blank too, so then the tab is closed instead.
        // Whatever happens here, the hold is released: a teardown can't keep the tab forever.
        try {
          const removed = await Promise.all(injected.splice(0).map(({ identifier, sessionId }) =>
            settlesWithin(tab.send('Page.removeScriptToEvaluateOnNewDocument', { identifier }, sessionId), SCRIPT_REMOVE_TIMEOUT_MS)));
          const accounted = removed.every(Boolean) && pendingScripts === 0;
          const ended = await enforcer.endPageActivity(accounted ? opts.pageEnd : 'close').catch(() => false);
          if (!ended) refusals.push('the browser did not confirm the page ended');
          tab.close();
          try { agent.close(1011, 'lease ended'); } catch { /* already closing */ }
        } finally { finish(); }
      })();
    };
    tab.onClose(() => end('the tab went away'));
    enforcer.onForeignDocument(() => end('the tab is showing a page without consent'));
    enforcer.onPolicyLost(() => end('the request policy lost its connection'));
    onGone = end;
    if (gone !== null) end(gone);
    if (!ours()) end('the lease is no longer held');

    // What happened to child sessions while the user had the tab, for the agent to be told
    // when it's handed back. Nothing is disclosed during the takeover itself.
    interface Missed { method: string; params: Record<string, unknown>; sessionId?: string }
    const missedAttach = new Map<string, Missed>();
    const missedDetach: Missed[] = [];
    // The sessions whose document, frames, address or script contexts moved on while the
    // user had the tab: the tab's own ('') and any child the agent already knew. Its client
    // then holds pages, frames and contexts that no longer exist.
    const changedSessions = new Set<string>();
    // Agent commands that arrive while the client is being brought up to date: held, so none
    // runs against a page or a script context the client no longer has. Bounded like `early`.
    let reconciling: string[] | null = null;
    let reconcilingBytes = 0;
    /**
     * Brings the agent's client up to one session as it is now, after a takeover, without
     * having told it anything during one: the contexts it holds are cleared, its frames are
     * reported where they are, and Runtime is restarted so the current contexts are
     * announced through the usual filter. `''` is the tab's own session.
     */
    const reconcileSession = async (session: string): Promise<void> => {
      const sessionId = session || undefined;
      // A worker has no frames to report; its contexts are still brought up to date.
      const raw = await tab.send('Page.getFrameTree', {}, sessionId).catch((e: Error) => {
        if (!sessionId) throw e;
        return {};
      }) as { frameTree?: FrameTreeNode };
      if (ended || lease.fence() === null) return;
      // The same filter as the agent's own Page.getFrameTree: a frame on a site without
      // consent is left out, with everything under it.
      const tree = raw.frameTree ? filterReply('Page.getFrameTree', raw as Record<string, unknown>, consent).frameTree as FrameTreeNode : undefined;
      const tell = (method: string, params: Record<string, unknown>): void => announce({ method, params, ...(sessionId ? { sessionId } : {}) });
      // A frame's fragment travels in its own field, which the agent is never sent. Where
      // there is one, the address it reached is told as a move within the document, its
      // whole URL through the usual URL rule: what a fragment link shows the agent anyway.
      const fragments = new Map<string, string>();
      const noteFragments = (node: FrameTreeNode | undefined): void => {
        const f = node?.frame as { id?: string; url?: string; urlFragment?: string } | undefined;
        if (f?.id && typeof f.url === 'string' && typeof f.urlFragment === 'string' && f.urlFragment.startsWith('#')) fragments.set(f.id, f.url + f.urlFragment);
        for (const c of node?.childFrames ?? []) noteFragments(c);
      };
      noteFragments(raw.frameTree);
      const toldWhere = (frameId: string): void => {
        const url = fragments.get(frameId);
        if (url) tell('Page.navigatedWithinDocument', { frameId, url, navigationType: 'fragment' });
      };
      tell('Runtime.executionContextsCleared', {});
      if (tree?.frame?.id) {
        // A new document in the session's top frame drops every child frame the client
        // knew of; the ones there now are attached again, each after its parent.
        tell('Page.frameNavigated', { frame: tree.frame, type: 'Navigation' });
        toldWhere(tree.frame.id);
        const attachChildren = (node: FrameTreeNode): void => {
          for (const child of node.childFrames ?? []) {
            if (!child.frame?.id) continue;
            tell('Page.frameAttached', { frameId: child.frame.id, parentFrameId: node.frame!.id });
            tell('Page.frameNavigated', { frame: child.frame, type: 'Navigation' });
            toldWhere(child.frame.id);
            attachChildren(child);
          }
        };
        attachChildren(tree);
      }
      await tab.send('Runtime.disable', {}, sessionId);
      await tab.send('Runtime.enable', {}, sessionId);
    };
    /** The tab first, then each child still there, in turn. */
    const reconcileChanged = async (sessions: string[]): Promise<void> => {
      for (const session of sessions) {
        if (session && !knownSessions.has(session)) continue;
        await reconcileSession(session);
      }
    };
    const announce = (m: Missed): void => {
      const safe = filterEvent(m.method, m.params, consent);
      if (safe === null) { droppedEvents.add(m.method); return; }
      out({ method: m.method, params: safe, sessionId: m.sessionId ?? TAB_SESSION });
    };
    lease.onChange((_why, state) => {
      if (ended || state !== 'held' || lease.generation() !== generation) return;
      // Handed back. Detachments first, so a session that went and one that came never overlap.
      // A child that attaches during the takeover is announced below, and its client starts
      // it from scratch: only sessions the client already had are brought up to date.
      const stale = [...changedSessions].filter((sid) => !sid || !missedAttach.has(sid)).sort();
      changedSessions.clear();
      for (const m of missedDetach.splice(0)) announce(m);
      for (const m of [...missedAttach.values()]) announce(m);
      missedAttach.clear();
      if (stale.length) {
        // A tab that can't say where it is can't be handed back to a client that doesn't know.
        reconciling = [];
        reconcilingBytes = 0;
        void reconcileChanged(stale).then(() => {
          const held = reconciling ?? [];
          reconciling = null;
          for (const raw of held) live(raw);
        }, () => { reconciling = null; end('the tab could not be brought up to date after the takeover'); });
      }
    });

    tab.on((msg: CdpMessage) => {
      if (ended || !msg.method) return;
      // Suspended: nothing reaches the agent. The bookkeeping below still runs, or a frame
      // that appeared during the takeover would be an unknown session for ever after.
      const suspended = lease.fence() === null;
      const params = msg.params ?? {};
      if (msg.sessionId && (hiddenSessions.has(msg.sessionId) || !knownSessions.has(msg.sessionId))) {
        // Attached below one the agent has just let go, before the browser heard of it: hidden like it, and running.
        if (msg.method === 'Target.attachedToTarget' && hiddenSessions.has(msg.sessionId)) {
          const { sessionId: child, waitingForDebugger } = params as { sessionId: string; waitingForDebugger?: boolean };
          hiddenSessions.add(child);
          if (waitingForDebugger) void tab.send('Runtime.runIfWaitingForDebugger', {}, child).catch(() => {});
        }
        return;
      }
      if (msg.method === 'Target.attachedToTarget') {
        const { sessionId: child, targetInfo: info, waitingForDebugger } = params as { sessionId: string; targetInfo?: { url?: string }; waitingForDebugger?: boolean };
        // A frame or worker on a site without consent is never given to the agent.
        if (!onConsentedSite(info?.url ?? '', consent)) {
          hiddenSessions.add(child);
          if (waitingForDebugger) void tab.send('Runtime.runIfWaitingForDebugger', {}, child).catch(() => {});
          return;
        }
        knownSessions.add(child);
        announcedOn.set(child, msg.sessionId ?? TAB_SESSION);
        if (suspended) {
          // The agent can't resume it now, and the user's page needs it running.
          if (waitingForDebugger) void tab.send('Runtime.runIfWaitingForDebugger', {}, child).catch(() => {});
          missedAttach.set(child, { method: msg.method, params: { ...params, waitingForDebugger: false }, ...(msg.sessionId ? { sessionId: msg.sessionId } : {}) });
          return;
        }
      }
      if (msg.method === 'Target.detachedFromTarget') {
        const child = (params as { sessionId: string }).sessionId;
        announcedOn.delete(child);
        if (hiddenSessions.delete(child)) return;
        knownSessions.delete(child);
        // Came and went during the takeover: the agent never heard of it.
        if (missedAttach.delete(child)) return;
        if (suspended) { missedDetach.push({ method: msg.method, params, ...(msg.sessionId ? { sessionId: msg.sessionId } : {}) }); return; }
      }
      if (suspended) {
        // A session's document, frames, address or contexts moved on without the agent.
        if (TAKEOVER_CHANGES.has(msg.method)) changedSessions.add(msg.sessionId ?? '');
        return;
      }
      const safe = filterEvent(msg.method, params, consent);
      if (safe === null) { droppedEvents.add(msg.method); return; }
      sendInOrder({ method: msg.method, params: safe, sessionId: msg.sessionId ?? TAB_SESSION });
    });

    /**
     * The agent lets go of a child it was given. A child starts paused, and a client that wants
     * nothing of it relies on this alone to set it going: Playwright does so with every service
     * worker, and refused, the page waits for that worker for ever. The command doesn't go to the
     * browser. The child is resumed, as the agent may ask anyway, and it and all below it are
     * gone for the agent, for good. The policy watches it on a connection of its own, as before.
     */
    const letGo = (child: string): void => {
      const gone = new Set([child]);
      for (const g of gone) for (const [c, on] of announcedOn) if (on === g) gone.add(c); // a Set visits what is added meanwhile
      for (const g of gone) {
        knownSessions.delete(g);
        hiddenSessions.add(g);
        missedAttach.delete(g); // came below it during a takeover: not to be announced any more
        // Nothing more is to attach through it, paused and with nobody to resume it.
        void tab.send('Target.setAutoAttach', { autoAttach: false, waitForDebuggerOnStart: false, flatten: true }, g).catch(() => {});
        void tab.send('Runtime.runIfWaitingForDebugger', {}, g).catch(() => {});
      }
      // What it still asked there is over: answered now, with no value, whenever the browser replies. Before the notice.
      for (const c of [...underWay]) if (gone.has(c.sessionId ?? '')) c.giveUp();
      // Nor what went from below it, on a session the agent no longer has.
      for (let i = missedDetach.length - 1; i >= 0; i--) if (gone.has(missedDetach[i]!.sessionId ?? '')) missedDetach.splice(i, 1);
    };

    const handleRoot = (f: CommandFrame): void => {
      switch (f.method) {
        case 'Browser.getVersion':
          out({ id: f.id, result: { protocolVersion: '1.3', product: 'Chrome/Cascade-Relay', revision: '', userAgent: 'Cascade-Relay', jsVersion: '' } });
          return;
        // Answered and never applied: the agent doesn't choose where downloads go.
        case 'Browser.setDownloadBehavior':
          out({ id: f.id, result: {} });
          return;
        case 'Target.getTargetInfo':
          out({ id: f.id, result: { targetInfo: (targetInfo && filterTargetInfo(targetInfo, consent)) ?? { targetId: 'browser', type: 'browser', url: '', attached: true } } });
          return;
        case 'Target.setAutoAttach': {
          // This asks the tab where it is, and its answer names the current URL. So it's
          // fenced like any forwarded command: refused while the lease is suspended for the
          // user, and an answer that comes back after the fence changed is dropped.
          const fence = lease.fence();
          if (!fence || fence.generation !== generation) {
            out({ id: f.id, error: { code: -32000, message: 'Denied by Cascade relay: the lease is not active' } });
            return;
          }
          // The tab is announced BEFORE the reply, as Chrome does: a client reads its pages
          // as soon as the reply arrives, and one that finds none opens a new page, which
          // the relay refuses. Replying first left that to the order of two network reads.
          const refused = (): void => out({ id: f.id, error: { code: -32000, message: 'Denied by Cascade relay: the lease is not active' } });
          void tab.send('Target.getTargetInfo').then((r) => {
            // Late: nothing about the tab, but still an answer, so the client isn't left waiting.
            if (ended || !lease.isCurrent(fence)) { refused(); return; }
            const info = (r as { targetInfo: Record<string, unknown> }).targetInfo;
            targetInfo = { ...info, attached: true, browserContextId: 'cascade-default' };
            const safe = filterEvent('Target.attachedToTarget', { sessionId: TAB_SESSION, targetInfo, waitingForDebugger: false }, consent);
            if (safe) out({ method: 'Target.attachedToTarget', params: safe });
            out({ id: f.id, result: {} });
          }).catch(() => { refused(); end('the tab went away'); });
          return;
        }
        default:
          out({ id: f.id, error: { code: -32601, message: `Relay: browser-level ${f.method} not supported` } });
      }
    };

    const run = async (f: CommandFrame): Promise<void> => {
      const { id, method, params, sessionId } = f;
      if (method === 'Target.detachFromTarget') {
        const child = params.sessionId;
        // By its session, and nothing else: a target's id would reach what this agent was never given.
        // Also while the user has the tab: it only gives up, tells the agent nothing it doesn't know,
        // and their page may be waiting for that worker. One that came meanwhile it hasn't heard of.
        if (typeof child === 'string' && Object.keys(params).length === 1 && knownSessions.has(child)
          && announcedOn.get(child) === sessionId && !missedAttach.has(child)) {
          letGo(child);
          // As the browser does it: the notice, then the answer.
          sendInOrder({ method: 'Target.detachedFromTarget', params: { sessionId: child }, sessionId });
          sendInOrder({ id, sessionId, result: {} });
          return;
        }
      }
      const decision = checkCommand(f, { knownSessions, ...(consent.screenshots === true ? { screenshots: true } : {}) });
      if (!decision.forward) {
        refusals.push(decision.reason);
        if (decision.reason.includes('not on the allowlist')) refusedMethods.add(method);
        replyError(id, sessionId, decision.reason);
        return;
      }
      if (method === 'Log.enable') { out({ id, sessionId, result: {} }); return; }
      // The fence this command runs under. Checked again just before its answer goes to
      // the agent: the forwarder checks it when the tab replies, but a takeover or a
      // revoke can land after that and before this continuation runs, and a hand-back
      // opens a new fence, so an answer from before the takeover never goes out after.
      const issued = lease.fence();
      const stillOurs = (): boolean => issued !== null && lease.isCurrent(issued);
      const fencedAnswer = 'Command refused: the tab changed hands before the answer could be sent';
      // The command whose reply is the answer, once it is sent: the answer goes in its place.
      let answerKey: number | undefined;
      // One answer, the first. After it nothing more is sent to the tab for this command either.
      let answered = false;
      const answer = (m: object): void => {
        if (answered) return;
        answered = true;
        if (answerKey === undefined) { out(m); return; }
        const key = answerKey;
        answerKey = undefined;
        settle(key, m);
      };
      // Asked once more right before the browser gets it: a detach can be read while the command is on its way there.
      const wanted = (): boolean => !answered;
      const deny = (message: string): void => { answer(errorFrame(id, sessionId, message)); };
      const command = { sessionId, giveUp: () => { deny('Command refused: the agent let go of this session'); } };
      underWay.add(command);
      try {
        if (method === 'Page.navigateToHistoryEntry') {
          // A page restored from the back-forward cache sends no request, so the
          // request policy alone would never see it.
          const h = await forward('Page.getNavigationHistory', {}, sessionId, undefined, false, wanted);
          if (answered) return;
          const entries = (h.result?.entries ?? []) as { id: unknown; url?: string }[];
          const entry = entries.find((e) => e.id === params.entryId);
          if (!entry?.url || entry.url === HIDDEN_HISTORY_URL || !onConsentedSite(entry.url, consent)) {
            deny('Denied by Cascade relay policy: that history entry is not on a consented site');
            return;
          }
        }
        if (method === 'Page.captureScreenshot') {
          // One at a time, guard to clean-up: two pictures taken side by side would
          // share the blur, and the first one's clean-up would take it off while the
          // second was being taken.
          const turn = shooting.then(async () => {
            if (toTab(sessionId) !== undefined) { deny('Denied by Cascade relay policy: Page.captureScreenshot of a frame'); return; }
            // What the page's script cannot see: fields and frames in a closed shadow
            // root. Read from the browser's own DOM, here on the device.
            const dom = await forward('DOM.getDocument', { depth: -1, pierce: true }, sessionId).catch(() => null);
            // The agent cannot enable DOM events (not on its list), so none were wanted.
            await forward('DOM.disable', {}, sessionId).catch(() => undefined);
            if (!dom || dom.error !== undefined || closedRootHolds(dom.result?.root as DomNode | undefined)) {
              deny('Denied by Cascade relay policy: Page.captureScreenshot while a field or frame the device cannot blur is on the page');
              return;
            }
            // The guard runs in a world of the device's own, not the page's: the page
            // can redefine querySelectorAll, getComputedStyle or anything else in
            // its own world to make a field invisible to a script there. An isolated
            // world has the browser's own versions of all of them, on the same DOM.
            const refused = () => deny('Denied by Cascade relay policy: the page could not be prepared for a screenshot');
            const tree = await forward('Page.getFrameTree', {}, sessionId).catch(() => null);
            const frameId = (tree?.result?.frameTree as { frame?: { id?: unknown } } | undefined)?.frame?.id;
            if (typeof frameId !== 'string') { refused(); return; }
            const world = await forward('Page.createIsolatedWorld', { frameId, worldName: SHOT_WORLD }, sessionId).catch(() => null);
            const contextId = world?.result?.executionContextId;
            if (typeof contextId !== 'number') { refused(); return; }
            const guard = await forward('Runtime.evaluate', { expression: SHOT_GUARD_ON, contextId, returnByValue: true }, sessionId);
            if (guard.error !== undefined || (guard.result?.result as { value?: unknown } | undefined)?.value !== true) {
              await forward('Runtime.evaluate', { expression: SHOT_GUARD_OFF, contextId, returnByValue: true }, sessionId).catch(() => undefined);
              refused();
              return;
            }
            let shot: Awaited<ReturnType<typeof forward>>;
            try { shot = await forward(method, params, sessionId); } finally {
              await forward('Runtime.evaluate', { expression: SHOT_GUARD_OFF, contextId, returnByValue: true }, sessionId).catch(() => undefined);
            }
            if (!stillOurs()) { deny(fencedAnswer); return; }
            if (shot.error !== undefined) { deny(shot.error); return; }
            answer({ id, sessionId, result: { data: typeof shot.result?.data === 'string' ? shot.result.data : '' } });
          });
          shooting = turn.catch(() => undefined);
          await turn;
          return;
        }
        const registering = method === 'Page.addScriptToEvaluateOnNewDocument';
        if (registering) pendingScripts += 1;
        answerKey = nextKey++;
        awaiting.add(answerKey);
        let r: Awaited<ReturnType<typeof forward>>;
        try { r = await forward(method, params, sessionId, answerKey, true, wanted); } catch (e) {
          // Fenced: whether it was written is unknown, so it stays counted as pending. One that was dropped was not.
          if (registering && !(e instanceof CommandFenced)) pendingScripts -= 1;
          throw e;
        }
        if (registering) pendingScripts -= 1;
        const result = r.result ?? {};
        // Recorded whatever happens next: a script the tab registered must be removed at
        // the end, even when its answer is withheld below.
        if (r.error === undefined && registering && typeof result.identifier === 'string') {
          const s = toTab(sessionId);
          injected.push({ identifier: result.identifier, ...(s ? { sessionId: s } : {}) });
        }
        if (!stillOurs()) { deny(fencedAnswer); return; }
        if (r.error !== undefined) { deny(r.error); return; }
        answer({ id, sessionId, result: filterReply(method, result, consent) });
      } catch (e) {
        if (e instanceof CommandFenced) { deny(e.message); return; }
        if (e instanceof CommandDropped) return; // answered when it was given up
        throw e;
      } finally {
        underWay.delete(command);
        // An answer that never came (the relay ended) holds nothing up behind it.
        if (answerKey !== undefined) settle(answerKey, null);
      }
    };

    // Replies may finish out of order, as CDP allows; forwarding stays in arrival order.
    const live = (raw: string): void => {
      if (reconciling) {
        reconcilingBytes += raw.length;
        if (reconciling.length >= EARLY_FRAMES_MAX || reconcilingBytes > EARLY_BYTES_MAX) { reconciling = null; end('too many commands while the tab was being brought up to date'); return; }
        reconciling.push(raw);
        return;
      }
      if (ended) return;
      const f = parseFrame(raw);
      // Frame ids rise on one connection, so a replayed frame fails closed too.
      if (!f || f.id <= lastId) { refusals.push('malformed frame'); end('malformed frame'); return; }
      lastId = f.id;
      if (f.sessionId === undefined) { handleRoot(f); return; }
      void run(f).catch(() => end('relay error'));
    };
    // No command runs until the tab has been checked. Frames, including any that arrive
    // during the check, wait in `early`: the live handler is installed only after it.
    const refusal = await tabReadyRefusal(enforcer);
    if (refusal) end(refusal);
    if (!ours()) end('the lease is no longer held');
    if (ended) { early.length = 0; return done; }
    onFrame = live;
    for (const raw of early.splice(0)) onFrame(raw);
    return done;
  };

  return { refusals, refusedMethods, droppedEvents, serve };
}
