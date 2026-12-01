// ─────────────────────────────────────────────
//  Cascade AI — The device's side of the relay
// ─────────────────────────────────────────────
//
//  What runs on the user's machine. It dials out to the server and waits. When the
//  server offers a run, it checks the grant, asks the user, starts the browser the
//  user agreed to, and only then claims: reserve the tab, claim at the server,
//  promote, serve (plan section 2). Everything that ends a lease ends it here, on
//  the device, whatever the server does.
//
//  The browser and the question put to the user are injected: the CLI, the desktop
//  app and the extension each have their own.

import type { KeyObject } from 'node:crypto';
import type { CdpClient } from './cdp-client.js';
import { WebSocket } from 'ws';
import { type ApprovalPayload, type GrantPayload, type Identity, type Signed, createDeviceApprovals, signHello, verifyGrant } from './capability.js';
import { ANY_PUBLIC_SITE, type Consent, makeConsent } from './egress-rules.js';
import { type ClaimFrame, type ClaimReply, type ControlFrame, DEVICE_REJECTED_CLOSE, type DeviceControlFrame, HUB_PROTOCOL, SERVER_RESTART_CLOSE } from './hub.js';
import { type DeviceRelay, createDeviceRelay } from './relay.js';
import type { PageEndMode, RequestEnforcer } from './request-enforcer.js';
import { type ServerClaim, type TabLease, acquireLease, createTabLease } from './tab-lease.js';

const CLAIM_REPLY_TIMEOUT_MS = 15_000;
// What the run may send between the server accepting the claim and the relay listening.
const HELD_FRAMES_MAX = 1000;
const HELD_BYTES_MAX = 4 * 1024 * 1024;

/** A run connection that won its claim, with whatever arrived right behind the reply. */
interface ClaimedSocket {
  socket: WebSocket;
  /** Call in the same synchronous step as the relay starts listening: hands it what was held, in order. */
  release(): void;
}

/** What the user agreed to for one run. */
export interface UserConsent {
  allowedOrigins: string[];
  privateOrigins: string[];
  /** Any public site (private-network addresses still need naming in `privateOrigins`). */
  anyPublic?: boolean;
  /**
   * Still screenshots of the run's page may leave the device, for the run's
   * report. Off unless the person ticked it. Password, card and code fields are
   * blurred in each picture (see relay.ts).
   */
  screenshots?: boolean;
  /**
   * How many tabs the run may have at once, each its own lease (MAX_RUN_TABS at
   * most). The first is asked for; the run's later ones are given under this same
   * answer without asking again. One when the asker doesn't say.
   */
  maxTabs?: number;
}

/** The most tabs one run may have at once on a device, whatever is asked. */
export const MAX_RUN_TABS = 8;
/** What the question offers unless the person picks otherwise. */
export const DEFAULT_RUN_TABS = 4;

/** The tab limit an answer gives, within 1..MAX_RUN_TABS. */
export function tabsAllowed(answer: Pick<UserConsent, 'maxTabs'>): number {
  const n = Math.floor(Number(answer.maxTabs ?? 1));
  return Number.isFinite(n) ? Math.min(MAX_RUN_TABS, Math.max(1, n)) : 1;
}

/**
 * What the server says about a run when it asks: suggestions only, unsigned, never
 * trusted for consent. `sites` pre-fills the question; `chat` lets the device remember
 * an answer for the runs of one chat, if the user asks it to.
 */
export interface RunHint { sites: string[]; chat?: string }

/** A hint as it came over the wire, kept only if it is the shape a hint should be. */
export function readRunHint(raw: unknown): RunHint | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const h = raw as { sites?: unknown; chat?: unknown };
  const sites = Array.isArray(h.sites)
    ? [...new Set(h.sites.slice(0, 10).filter((s): s is string => typeof s === 'string' && /^[a-z0-9.-]{1,253}$/i.test(s)).map((s) => s.toLowerCase()))]
    : [];
  const chat = typeof h.chat === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(h.chat) ? h.chat : undefined;
  return sites.length || chat ? { sites, ...(chat ? { chat } : {}) } : undefined;
}

/** A browser started for one lease, with its policy already on. */
export interface LeasedBrowser {
  tabWs: string;
  /** Where the tab isn't reached by WebSocket: see DeviceRelayOptions.connectTab. */
  connectTab?: () => Promise<CdpClient>;
  tabTargetId: string;
  enforcer: RequestEnforcer;
  pageEnd: PageEndMode;
  /** Called once the egress path is gone for any reason. Revoke here. */
  onEgressDown(fn: () => void): void;
  /** After the lease is over: the policy, the browser and its profile go. */
  close(): Promise<void>;
}

export interface DeviceClientOptions {
  /** The control endpoint, and the run endpoint beside it. */
  controlUrl: string;
  runUrl: string;
  /**
   * Options for each relay WebSocket, by its URL: the Node hosts (CLI, desktop)
   * pass the proxy agent (utils/proxy relaySocketOptions). Injected rather than
   * imported, so this module still builds for the browser extension, which uses
   * the browser's own proxy settings.
   */
  socketOptions?: (url: string) => Record<string, unknown>;
  device: Identity;
  serverId: string;
  serverKey: KeyObject;
  /** Ask the user, showing what the grant names. Null means no. */
  /**
   * `signal` fires if the server withdraws the request, or it ends some other way,
   * before the user answers: take the question down. A later answer is ignored.
   */
  askUser(run: { userId: string; runId: string; expiresAt: number; signal: AbortSignal; hint?: RunHint }): Promise<UserConsent | null>;
  /** The run's owner asked to see its window: bring it forward, if there is one. */
  onFocus?(): void;
  startBrowser(consent: Consent): Promise<LeasedBrowser>;
  /** How long an approval lasts. Never longer than the grant. */
  approvalTtlMs?: number;
  now?: () => number;
  /** For the device's own log. Never sent to the server. */
  log?(line: string): void;
  /**
   * Sends a `ping` this often once accepted. For a device whose process lives only
   * while its connections carry traffic: an MV3 extension's service worker.
   */
  keepaliveMs?: number;
}

export interface DeviceClient {
  /** Resolves once the server has accepted this device's proof of its key. */
  ready: Promise<void>;
  /** The run's first lease being served now, if any. */
  lease(): TabLease | null;
  relay(): DeviceRelay | null;
  /** Every lease being served now: one per tab of the run. */
  leases(): TabLease[];
  /** The user's Stop: ends every lease, on the device. */
  revoke(reason: string): void;
  /**
   * The person takes the run over: every tab's lease is suspended, and so is any tab
   * the run opens until `handBack`. False when no run is being served.
   */
  takeOver(): boolean;
  /** The run carries on: every suspended tab is handed back. False when it wasn't taken over. */
  handBack(): boolean;
  /** Whether the person has the run now. */
  takenOver(): boolean;
  /** Logout, quitting, the user turning the source off: ends everything and disconnects. */
  close(): Promise<void>;
  /** Resolves when the control connection has gone, with why. */
  closed: Promise<string>;
  /**
   * Whether the server turned this device away (an unknown or removed device, or a
   * signature it didn't accept), as against the connection failing before it could
   * say. Only the first is a reason to stop trying: a server that's restarting or
   * unreachable will take the device back when it returns.
   */
  rejected(): boolean;
  /**
   * Whether the server closed the connection because it is restarting (a
   * deploy), so it will be back shortly; a reconnect should wait a little
   * rather than ask before it is.
   */
  restarting(): boolean;
}


const OPEN = 1;

export function connectDeviceClient(opts: DeviceClientOptions): DeviceClient {
  const now = opts.now ?? Date.now;
  const log = opts.log ?? (() => {});
  const approvals = createDeviceApprovals({ device: opts.device, serverId: opts.serverId, serverKey: opts.serverKey, now });
  const control = new WebSocket(opts.controlUrl, opts.socketOptions?.(opts.controlUrl) ?? {});
  interface Active { nonce: string; lease: TabLease; relay: DeviceRelay | null; cancelled: boolean; withdrawn: AbortController }
  /** One per tab of the run being served. All the same run's. */
  const actives: Active[] = [];
  /**
   * The run being served, and the answer the person gave for it. A later tab of
   * this run is served under it without asking again, up to its tab limit; any
   * other run is refused while one is served. Forgotten once its last tab ends.
   */
  let serving: { userId: string; runId: string; answer: Promise<UserConsent | null>; stopped: boolean; takenOver: boolean } | null = null;
  /** Ends whatever this offer has got to: the question, the browser starting, or the lease. */
  const withdraw = (a: Active, reason: string): void => {
    a.cancelled = true;
    a.withdrawn.abort(new Error(reason));
    a.lease.revoke(reason);
  };
  let closing = false;
  let finished!: (why: string) => void;
  const closed = new Promise<string>((r) => { finished = r; });
  let welcomed!: () => void;
  let notWelcomed!: (e: Error) => void;
  const ready = new Promise<void>((resolve, reject) => { welcomed = resolve; notWelcomed = reject; });
  ready.catch(() => {});
  control.once('error', (e) => notWelcomed(e));
  let authenticated = false;

  const tell = (frame: DeviceControlFrame): void => { if (control.readyState === OPEN) control.send(JSON.stringify(frame)); };
  const decline = (nonce: string, reason: string): void => { log(`declined: ${reason}`); tell({ v: HUB_PROTOCOL, t: 'decline', nonce, reason }); };

  /** One claim over a fresh run connection. The socket is returned only on a win. */
  const claimOverRun = (grant: Signed<GrantPayload>, approval: Signed<ApprovalPayload>): Promise<{ result: ServerClaim; claimed: ClaimedSocket | null }> =>
    new Promise((resolve) => {
      const socket = new WebSocket(opts.runUrl, opts.socketOptions?.(opts.runUrl) ?? {});
      let done = false;
      const finish = (result: ServerClaim, keep = false): void => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (!keep) { try { socket.close(); } catch { /* already closing */ } resolve({ result, claimed: null }); return; }
        // The server may send the run's first commands right behind its reply, in the same
        // read. The relay isn't listening yet: that takes several steps more. So they're
        // held from this very step, and handed over when it is. Bounded, like everything held.
        const held: unknown[] = [];
        let heldBytes = 0;
        const hold = (raw: unknown): void => {
          const size = Array.isArray(raw) ? raw.reduce((n: number, b: { byteLength: number }) => n + b.byteLength, 0) : (raw as { byteLength: number }).byteLength;
          if (held.length >= HELD_FRAMES_MAX || heldBytes + size > HELD_BYTES_MAX) { held.length = 0; try { socket.close(1009, 'too much before the relay was ready'); } catch { /* already closing */ } return; }
          heldBytes += size;
          held.push(raw);
        };
        socket.on('message', hold);
        resolve({
          result,
          claimed: {
            socket,
            release() {
              socket.off('message', hold);
              for (const raw of held.splice(0)) socket.emit('message', raw, false);
            },
          },
        });
      };
      // No answer: the server may or may not have recorded the claim.
      const timer = setTimeout(() => finish({ outcome: 'unknown' }), CLAIM_REPLY_TIMEOUT_MS);
      socket.once('open', () => socket.send(JSON.stringify({ v: HUB_PROTOCOL, t: 'claim', grant, approval } satisfies ClaimFrame)));
      // Never reached the server at all: nothing was claimed, so the approval is still good.
      socket.once('error', () => finish({ outcome: 'unavailable' }));
      socket.once('close', () => finish({ outcome: 'unknown' }));
      socket.once('message', (raw) => {
        let reply: Partial<ClaimReply> | null = null;
        try { reply = JSON.parse(String(raw)) as Partial<ClaimReply>; } catch { /* handled below */ }
        if (reply?.v !== HUB_PROTOCOL) { finish({ outcome: 'unknown' }); return; }
        if (reply.t === 'claimed') { finish({ outcome: 'claimed' }, true); return; }
        if (reply.t !== 'refused') { finish({ outcome: 'unknown' }); return; }
        const r = reply as Extract<ClaimReply, { t: 'refused' }>;
        finish(r.outcome === 'refused' ? { outcome: 'refused', reason: String(r.reason) } : { outcome: r.outcome === 'replay' || r.outcome === 'unavailable' ? r.outcome : 'unknown' });
      });
    });

  const onOffer = async (grant: Signed<GrantPayload>, hint?: RunHint): Promise<void> => {
    const nonce = grant?.payload?.nonce;
    if (typeof nonce !== 'string') return;
    // Checked before the user is asked anything: a grant that isn't this server's, for
    // this device, and in date, never reaches them.
    const g = verifyGrant(grant, opts.serverKey, { serverId: opts.serverId, deviceId: opts.device.id }, now());
    if (!g.ok) { decline(nonce, g.reason); return; }
    // One run at a time. Another tab of the run being served is given under the answer
    // already given, while the run has fewer than the person allowed; anything else is
    // refused without asking the user, and without touching the grant.
    const sameRun = serving !== null && serving.userId === grant.payload.userId && serving.runId === grant.payload.runId;
    if (serving && !sameRun) { decline(nonce, 'the browser is already in use'); return; }
    // Stopped by the person: no tab of this run comes back without a new question.
    if (sameRun && serving!.stopped) { decline(nonce, 'the run was stopped on this device'); return; }
    const mine: Active = { nonce, lease: createTabLease(), relay: null, cancelled: false, withdrawn: new AbortController() };
    // Settles as soon as the offer is withdrawn, so nothing waits on a question nobody needs answered.
    const unlessWithdrawn = <T>(p: Promise<T>): Promise<T | null> => Promise.race([
      p,
      new Promise<null>((resolve) => {
        if (mine.withdrawn.signal.aborted) resolve(null);
        else mine.withdrawn.signal.addEventListener('abort', () => resolve(null), { once: true });
      }),
    ]);
    actives.push(mine);
    // The run's first tab asks; a later one waits for that same answer (its workers
    // start together, before the person has answered) and is never asked itself.
    const run = sameRun ? serving! : (serving = {
      userId: grant.payload.userId, runId: grant.payload.runId, stopped: false, takenOver: false,
      answer: opts.askUser({
        userId: grant.payload.userId, runId: grant.payload.runId, expiresAt: grant.payload.exp, signal: mine.withdrawn.signal,
        ...(hint ? { hint } : {}),
      }).catch(() => null),
    });
    let browser: LeasedBrowser | null = null;
    try {
      const answer = await unlessWithdrawn(run.answer);
      if (mine.cancelled) return;
      if (!answer || run.stopped) { decline(nonce, run.stopped ? 'the run was stopped on this device' : 'the user said no'); return; }
      // Counted once the answer is in: the tabs this run has, this one among them.
      // In the order they were asked for, so of several waiting the first ones are served.
      if (actives.indexOf(mine) >= tabsAllowed(answer)) { decline(nonce, 'the run has all the tabs it was allowed'); return; }
      const consent = makeConsent(answer.allowedOrigins, answer.privateOrigins, { anyPublic: answer.anyPublic === true, screenshots: answer.screenshots === true });
      browser = await opts.startBrowser(consent);
      if (mine.cancelled) return;
      // The signed record says what was allowed: "any public site" is written as its own entry.
      const approved = { tabTargetId: browser.tabTargetId, privateOrigins: answer.privateOrigins,
        allowedOrigins: answer.anyPublic ? [ANY_PUBLIC_SITE, ...answer.allowedOrigins] : answer.allowedOrigins };
      const approval = approvals.approve(grant, approved, opts.approvalTtlMs ?? 30 * 60_000);
      if ('refused' in approval) { decline(nonce, approval.refused); return; }
      let claimed = null as ClaimedSocket | null;
      const claim = await acquireLease({
        lease: mine.lease,
        admit: () => approvals.admit(approval),
        claim: async () => { const c = await claimOverRun(grant, approval); claimed = c.claimed; return c.result; },
        burn: () => approvals.burn(approval.payload.nonce),
      });
      if (claim.outcome !== 'leased' || !claimed) {
        log(`no lease: ${claim.outcome === 'refused' ? claim.reason : claim.outcome}`);
        claimed?.socket.close();
        if (claim.outcome === 'leased') mine.lease.revoke('no run connection');
        return;
      }
      const socket: ClaimedSocket = claimed;
      if (mine.cancelled) { mine.lease.revoke('the request was withdrawn'); }
      const lease = mine.lease;
      // The person has the run: a tab it opens meanwhile is theirs too, until they hand back.
      if (run.takenOver && lease.state() === 'held') lease.suspend();
      browser.onEgressDown(() => lease.revoke('egress-proxy-down'));
      mine.relay = createDeviceRelay({
        tabWs: browser.tabWs, consent, lease, enforcer: browser.enforcer, pageEnd: browser.pageEnd,
        ...(browser.connectTab ? { connectTab: browser.connectTab } : {}),
      });
      // The relay starts listening before its first await, so nothing arrives between
      // that and the hand-over on the next line.
      const served = mine.relay.serve(socket.socket);
      socket.release();
      // Resolves when the lease is over, page step included.
      await served;
      log(`lease over: ${mine.relay.refusals.filter((r) => r.startsWith('lease ended')).join('; ')}`);
    } catch (e) {
      log(`offer failed: ${e instanceof Error ? e.message : String(e)}`);
      mine.lease.revoke('the device could not serve the run');
      decline(nonce, 'the device could not start the browser');
    } finally {
      // The policy and the browser are this lease's alone. They go with it.
      await browser?.close().catch(() => {});
      const at = actives.indexOf(mine);
      if (at >= 0) actives.splice(at, 1);
      // The run's last tab: its answer goes with it. A later offer asks again.
      if (!actives.length && serving === run) serving = null;
    }
  };

  control.on('message', (raw) => {
    let f: Partial<ControlFrame> | null = null;
    try { f = JSON.parse(String(raw)) as Partial<ControlFrame>; } catch { return; }
    if (!f || f.v !== HUB_PROTOCOL) return;
    if (f.t === 'challenge') {
      // Signed only for the server this device was registered with: another server's
      // challenge gets no signature to use anywhere.
      if (authenticated || f.serverId !== opts.serverId || typeof f.challenge !== 'string') { control.close(); return; }
      tell({ v: HUB_PROTOCOL, t: 'hello', deviceId: opts.device.id, sig: signHello(opts.device, opts.serverId, f.challenge) });
      return;
    }
    if (f.t === 'welcome') {
      authenticated = true;
      if (opts.keepaliveMs) keepalive = setInterval(() => tell({ v: HUB_PROTOCOL, t: 'ping' }), opts.keepaliveMs);
      welcomed();
      return;
    }
    // Nothing is acted on before the server has accepted this device.
    if (!authenticated) return;
    if (f.t === 'offer' && f.grant) void onOffer(f.grant, readRunHint((f as { hint?: unknown }).hint));
    else if (f.t === 'focus' && actives.some((a) => a.relay)) opts.onFocus?.();
    else if (f.t === 'cancel') { const a = actives.find((x) => x.nonce === f!.nonce); if (a) withdraw(a, 'the request was withdrawn'); }
  });
  let keepalive: ReturnType<typeof setInterval> | undefined;
  const gone = (why: string): void => {
    clearInterval(keepalive);
    notWelcomed(new Error(why));
    // A network drop: every lease ends here, without waiting to be told.
    for (const a of [...actives]) withdraw(a, why);
    finished(why);
  };
  let rejectedByServer = false;
  let serverRestarting = false;
  control.on('close', (code: number) => {
    rejectedByServer = !authenticated && code === DEVICE_REJECTED_CLOSE;
    serverRestarting = !closing && code === SERVER_RESTART_CLOSE;
    gone(closing ? 'closed' : rejectedByServer ? 'the server does not accept this device'
      : serverRestarting ? 'the server is restarting' : 'the connection to the server dropped');
  });
  control.on('error', () => { /* 'close' follows */ });

  return {
    ready, closed,
    rejected: () => rejectedByServer,
    restarting: () => serverRestarting,
    lease: () => actives[0]?.lease ?? null,
    relay: () => actives[0]?.relay ?? null,
    leases: () => actives.map((a) => a.lease),
    revoke(reason) {
      if (serving) serving.stopped = true;
      for (const a of [...actives]) withdraw(a, reason);
    },
    takeOver() {
      if (!serving) return false;
      const held = actives.filter((a) => a.lease.state() === 'held');
      if (!held.length && !serving.takenOver) return false;
      serving.takenOver = true;
      for (const a of held) a.lease.suspend();
      return true;
    },
    handBack() {
      if (!serving?.takenOver) return false;
      serving.takenOver = false;
      for (const a of actives) if (a.lease.state() === 'suspended') a.lease.handBack();
      return true;
    },
    takenOver: () => serving?.takenOver === true,
    async close() {
      closing = true;
      for (const a of [...actives]) withdraw(a, 'the device signed out');
      try { control.close(); } catch { /* already closing */ }
      await closed;
    },
  };
}
