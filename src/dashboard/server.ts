// ─────────────────────────────────────────────
//  Cascade AI — Dashboard Express Server
// ─────────────────────────────────────────────

import { peerEventForSession } from './socket-protocol.js';
import { createServer } from 'node:http';
import { RUN_FILE_LIMITS, attachmentIdsFrom, filesForRun, parseNewAttachment, withDocuments } from './run-files.js';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import express, { type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import bcrypt from 'bcryptjs';
import type { CascadeConfig } from '../types.js';
import { MemoryStore } from '../memory/store.js';
import { ConfigManager, hasProviderCredential } from '../config/index.js';
import { sameProxy } from '../utils/proxy.js';
import { explainRefusal } from '../config/credential-write.js';
import { commitSettings, settingsSnapshot } from '../config/settings-payload.js';
import { writeProjectConfig } from '../config/write-config.js';
import type { RuntimeNode, RuntimeNodeLog, RuntimeSession } from '../types.js';
import { GLOBAL_CONFIG_DIR, GLOBAL_RUNTIME_DB_FILE } from '../constants.js';
import { globalDir, statePath, STATE } from '../config/project-state.js';
import { Checkpoints, MissedNotice } from '../core/checkpoints.js';
import { PendingAccounting } from './pending-accounting.js';
import { DELIVERY_IN_APP, dropSandboxFolder, forSandbox, sandboxFolder, tidySandboxFolder } from './run-sandbox.js';
import { IN_THE_APP, SandboxRunError, openPageSandbox, sandboxGuidance } from '../workspace/page-sandbox.js';
import { livePage, readSiteFile, siteFiles } from '../workspace/site-files.js';
import { folderPages, lookOf } from '../workspace/site-look.js';
import { readChanged } from '../workspace/protocol.js';
import { remoteWorkspaceMedia } from '../workspace/remote-media.js';
import { DashboardSocket, type SaidToRun } from './websocket.js';
import { withAdded } from '../core/steering/changes.js';
import { tookIn } from '../core/steering/standing.js';
import type { SteerUpdate } from '../core/steering/steering.js';
import { RunProgress } from '../core/run-progress.js';
import { Changes } from './changes.js';
import { authMiddleware, createToken } from './auth.js';
import { DEFAULT_DASHBOARD_PORT } from '../constants.js';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import type { Identity, TierLimits, BudgetConfig } from '../types.js';
import { Cascade } from '../core/cascade.js';
import { WorldStateDB } from '../core/knowledge/world-state.js';
import { SpendLog } from '../core/router/spending.js';
import { TaskScheduler } from '../scheduler/index.js';
import type { ScheduledTask, CascadeRunResult } from '../types.js';
import { cloudRunReport, cloudTurnAccounting } from '../cloud/run-report.js';
import { aggregateCostStats } from './cost-stats.js';
import type { WhyReport } from './cost-stats.js';
import { saveGlobalCredentials } from '../config/global-credentials.js';
import type { CurrentPageProvider } from '../tools/current-page.js';
import type { BrowserController, BrowserActorRelease } from '../tools/browser-control.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * How long an escalation waits for *any* client before it is skipped.
 *
 * Long enough that a routine socket reconnect (which Socket.IO retries within
 * a second or two) still finds its prompt waiting; far short of the SDK's
 * five-minute decision timeout, which is the wrong thing to spend when the
 * evidence says nobody is there to decide.
 */
const ORPHANED_ESCALATION_GRACE_MS = 30_000;

/** A cloud account on a given server, as the desktop is signed in to it. */
export interface CloudAccountRef { userId: string; serverUrl: string }

/** A prompt a run is parked on, held so a late or reconnecting client can get it. */
interface PendingEscalationEntry {
  payload: Record<string, unknown>;
  /** Which run it belongs to — the map is keyed by requestId, not session. */
  sessionId: string;
  requestId: string;
  /** Server clock when raised — the replayed `timeoutMs` is measured from here. */
  raisedAt: number;
  graceTimer?: NodeJS.Timeout;
}

/** What a redacted secret reads as on the wire. */
const MASK = '***';

/** Mask a value if present; drop the field entirely if not. */
function masked<K extends string>(key: K, value: unknown): Record<K, string> | Record<K, undefined> {
  return { [key]: value ? MASK : undefined } as Record<K, string> | Record<K, undefined>;
}

/** `http://user:secret@host` as `http://user:***@host`; an address that will not parse is masked whole if it holds a login. */
function maskUrlPassword(raw: string): string {
  try {
    const t = raw.trim();
    const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : `http://${t}`);
    if (!u.password) return raw;
    u.password = 'MASKED';
    return u.href.replace('MASKED', MASK).replace(/\/$/, '');
  } catch {
    return raw.includes('@') ? MASK : raw;
  }
}

/**
 * A copy of the config with every credential masked.
 *
 * Every credential field, not a list of the ones someone remembered. It masked
 * `apiKey` only at first, so a provider configured with a bearer token — which
 * `cascade link` and ANTHROPIC_AUTH_TOKEN both produce — had that token served
 * in plaintext to anyone who could reach the route, under a comment claiming
 * sensitive fields were stripped. Then it masked only `providers`, while `safe`
 * was otherwise the whole config: the web-search keys, every MCP server's auth
 * `headers` and `env`, the dashboard's own JWT `secret`, and the telemetry key
 * all went out untouched on that same hardened route.
 *
 * The shallow copy was itself part of the problem — `{ ...config }` shares
 * every nested object, so redacting in place would have corrupted the LIVE
 * config the server runs on. Each branch holding a secret is therefore rebuilt
 * rather than mutated; branches with no secrets are shared as before.
 *
 * Exported so the redaction is testable on its own rather than only through a
 * running HTTP server, which is why the gaps survived as long as they did.
 */
export function redactProviderSecrets(config: CascadeConfig): CascadeConfig {
  const safe = { ...config };

  safe.providers = (config.providers ?? []).map((p) => ({
    ...p,
    ...masked('apiKey', p.apiKey),
    ...masked('authToken', p.authToken),
  }));

  if (config.tools) {
    safe.tools = { ...config.tools };
    if (config.tools.webSearch) {
      safe.tools.webSearch = {
        ...config.tools.webSearch,
        ...masked('braveApiKey', config.tools.webSearch.braveApiKey),
        ...masked('tavilyApiKey', config.tools.webSearch.tavilyApiKey),
      };
    }
    if (config.tools.mcpServers) {
      // `headers` carry the remote server's auth (a bearer, an API key) and
      // `env` is passed to a spawned process, so both routinely hold secrets.
      // Their KEYS are useful for showing what is configured; their values are
      // never safe to serve, so each is masked per entry rather than dropped.
      safe.tools.mcpServers = config.tools.mcpServers.map((server) => ({
        ...server,
        ...(server.headers
          ? { headers: Object.fromEntries(Object.keys(server.headers).map((k) => [k, MASK])) }
          : {}),
        ...(server.env
          ? { env: Object.fromEntries(Object.keys(server.env).map((k) => [k, MASK])) }
          : {}),
      }));
    }
  }

  // The dashboard's own JWT signing secret, served by the dashboard. Anyone
  // holding it can mint a session for the route they read it from.
  if (config.dashboard) {
    safe.dashboard = { ...config.dashboard, ...masked('secret', config.dashboard.secret) };
  }

  // The proxy's login: the password field, and a password written into the
  // address by hand-editing the file. Rebuilt, never edited in place.
  if (config.proxy) {
    safe.proxy = { ...config.proxy, ...masked('password', config.proxy.password) };
    if (config.proxy.url) safe.proxy.url = maskUrlPassword(config.proxy.url);
  }

  if (config.telemetry) {
    safe.telemetry = {
      ...config.telemetry,
      ...masked('posthogApiKey', config.telemetry.posthogApiKey),
    };
  }

  return safe;
}

const BUSY_FILES = 'Cascade is still working. Stop the run first, or wait until it is done.';

/** The same folder however it is written, as the desktop app groups chats by it (app/src/lib/projects.ts). */
const folderKey = (folder: string): string => folder.replace(/[\\/]+/g, '/').replace(/(?<=.)\/$/, '');

/** Which website the window should show when it joins a run already in progress. */
interface DesktopProgress extends RunProgress {
  completeAutonomous?: boolean;
  site?: { sessionId: string; folder: string; page?: string; assets?: string[] };
}

export class DashboardServer {
  private app: express.Application;
  private httpServer: ReturnType<typeof createServer>;
  private socket: DashboardSocket;
  private config: CascadeConfig;
  private dashboardSecret: string;
  private store: MemoryStore;
  private globalStore: MemoryStore | null = null;
  private broadcastTimer: NodeJS.Timeout | null = null;
  private oldFilesTimer: NodeJS.Timeout | null = null;
  private activeSessions = new Map<string, import('../core/cascade.js').Cascade>();
  /** Said to a run still getting ready (its checkpoint is being made), by session: handed over as it begins. */
  private readonly saidEarly = new Map<string, SaidToRun[]>();
  /** What each run going on has done so far, for a window that opens its session meanwhile. */
  private readonly progress = new Map<string, DesktopProgress>();
  /**
   * Run accounting no desktop window has confirmed yet (see PendingAccounting).
   * Kept only when the host is the desktop app, the one client that sends it
   * on to the cloud; another host has nothing to replay it to.
   */
  private readonly pendingAccounting: PendingAccounting<Record<string, unknown>> | null;
  /** The desktop's token for its own windows; unset for any other host. */
  private readonly desktopToken: string | undefined;
  /**
   * Reports journaled by this process for runs still waiting on late calls:
   * not replayed until final. One left from a previous process (the app quit
   * during the wait) is replayed as it was written.
   */
  private readonly settlingAccounting = new Set<string>();
  /**
   * Per session, the send of the run that ended last: each run's accounting
   * waits for the one before it in the same session, so the turns reach the
   * cloud chat in the order the runs ended, not the order their late calls
   * settled.
   */
  private readonly accountingTail = new Map<string, Promise<void>>();
  /** Which cloud account the desktop is signed in to (see the option). */
  private readonly cloudAccount: (() => CloudAccountRef | null | undefined) | undefined;
  /** Whether syncing to the cloud is on (see the option). */
  private readonly cloudSyncAllowed: (() => boolean | undefined) | undefined;
  /**
   * Supplied by the desktop shell so a run can read the page the user has
   * open in the built-in browser. Absent in the CLI, where there is no
   * browser — so the tool is simply not registered rather than present and
   * always failing.
   */
  private currentPageProvider?: CurrentPageProvider;
  /**
   * Supplied by the desktop shell so a run can ACT on that page — click, type,
   * submit — not just read it. Same reasoning as the provider above: absent in
   * the CLI, so the tool is not registered rather than present and failing.
   * Cascade applies the `tools.agentBrowserControl` gate on top of this.
   */
  private browserController?: BrowserController;
  private browserActorRelease?: BrowserActorRelease;
  private activeControllers = new Map<string, AbortController>();
  /**
   * Run taskIds per chat session — file snapshots are keyed by the run's
   * taskId (see t3-worker saveSnapshot), so session rollback needs the list
   * of runs the session performed in this server's lifetime.
   */
  private sessionTaskIds = new Map<string, string[]>();
  /** Chats whose last request has begun no run yet. It may fail before it does, and the last of those above is then the run before. */
  private readonly notBegun = new Set<string>();
  /** What the runs of each chat did to the files. */
  private readonly changes = new Changes(() => this.store, (sessionId) => this.isBusy(sessionId));
  /**
   * Tool-approval requests awaiting a user decision from a connected client,
   * keyed by the request's uuid. The desktop shows a modal on
   * `permission:user-required` and answers with `permission:decision`; this
   * map is how that answer reaches the run that's blocked on it.
   */
  private pendingApprovals = new Map<string, { resolve: (d: { approved: boolean; always: boolean }) => void; sessionId: string }>();
  /**
   * The escalation prompt a session is currently parked on, kept so it can be
   * delivered to a client that was not reachable when it was raised.
   *
   * Socket.IO buffers nothing: a prompt emitted while the renderer is mid
   * reconnect is gone, and the section then waits out its full five minutes
   * with the user in front of a screen that never asked them anything. Holding
   * the payload lets `join:session` replay it, and lets a run with no reachable
   * client be settled instead of parked (see ORPHANED_ESCALATION_GRACE_MS).
   */
  private pendingEscalations = new Map<string, PendingEscalationEntry>();
  /**
   * The orchestration decision trail ("why") of each session's most recent
   * run — captured when the run ends so the desktop's Why panel can show it
   * after the fact. Bounded: oldest entry evicted past 50 sessions.
   */
  private whyBySession = new Map<string, WhyReport>();
  /** How the last run of each session ended, and what became of what was said to it: for a window that was cut off then (showRun). */
  private readonly ends = new Map<string, { ended: 'well' | 'stopped' | 'failed'; steered?: readonly SteerUpdate[] }>();
  /** What is off every window's list, by its name, and its session: taken back, or sent (admit). */
  private readonly gone = new Map<string, string>();
  /** Cron scheduler for the Schedules UI — runs tasks while this server is up. */
  private scheduler: TaskScheduler;
  private port: number;
  private host: string;
  private workspacePath: string;
  /** The open folder's own store, for its identities. The chats stay in the one opened at the start. */
  private folderStore: MemoryStore;
  /** The one store of each folder that has been open. Kept until the end: a run going on may still read from it. */
  private folderStores = new Map<string, MemoryStore>();
  /** Per project folder: its checkpoints (beginCheckpoint). */
  private checkpointsFor = new Map<string, Checkpoints>();
  /** Per project folder: the last run's checkpoint `end`, still finishing in the background. */
  private checkpointEnds = new Map<string, Promise<unknown>>();

  constructor(
    config: CascadeConfig,
    store: MemoryStore,
    workspacePath = process.cwd(),
    options: {
      /**
       * Where run accounting waiting for a window is kept. The desktop app
       * passes a file in its own data folder, stable across restarts (its
       * port is new each time). Default: per port, in the global folder.
       */
      pendingAccountingFile?: string;
      /**
       * The token the desktop app gives its own windows, which they present
       * when they connect. Run accounting (prompts and replies included) goes
       * only to a connection that presents it, and only such a connection can
       * confirm it, even with dashboard auth off. Without it, nothing is kept.
       */
      desktopToken?: string;
      /**
       * The desktop's cloud account (user and server), or null when signed
       * out. Read when a run ends and kept with its accounting, so a report
       * replayed later is sent only to the account the run ended under.
       */
      cloudAccount?: () => CloudAccountRef | null | undefined;
      /**
       * Whether the user lets the desktop copy runs to the cloud. Read when a
       * run ends and kept with its accounting (`sync`), so a run that ended
       * while syncing was off is never uploaded, even if it is turned back on
       * before the report is sent or replayed. Anything but `true` (it throws,
       * or cannot tell) is taken as off.
       */
      cloudSyncAllowed?: () => boolean | undefined;
    } = {},
  ) {
    this.config = config;
    this.store = store;
    this.folderStore = store;
    this.folderStores.set(path.resolve(workspacePath), store);
    this.workspacePath = workspacePath;
    this.port = config.dashboard.port ?? DEFAULT_DASHBOARD_PORT;
    this.host = config.dashboard.host ?? '127.0.0.1';
    this.dashboardSecret = this.resolveDashboardSecret();
    // On disk, so nothing waiting for a window is lost, even across restarts.
    // One file per host: another dashboard on this machine keeps its own.
    this.desktopToken = options.desktopToken || undefined;
    this.cloudAccount = options.cloudAccount;
    this.cloudSyncAllowed = options.cloudSyncAllowed;
    this.pendingAccounting = this.desktopToken
      ? new PendingAccounting(options.pendingAccountingFile ?? path.join(globalDir(), `pending-accounting-${this.port}.jsonl`))
      : null;
    this.app = express();
    this.httpServer = createServer(this.app);
    this.socket = new DashboardSocket(this.httpServer, {
      authRequired: config.dashboard.auth,
      secret: this.dashboardSecret,
      corsOrigin: config.dashboard.auth
        ? [`http://localhost:${this.port}`, `http://127.0.0.1:${this.port}`]
        : '*',
    });
    // Scheduled tasks execute through the same run pipeline as /api/run while
    // this server (CLI dashboard or the desktop's embedded backend) is up.
    this.scheduler = new TaskScheduler(store, (task) => this.runScheduledTask(task));
    this.setupMiddleware();
    this.setupRoutes();
    // Run accounting reaches the cloud from a desktop window: replay what none
    // has confirmed to each of the desktop's windows that connects, and forget
    // what one of them confirms. Any other connection gets neither.
    this.socket.onConnect((socketId) => this.replayAccountingTo(socketId));
    this.socket.onAccountingConfirmed((id, socketId) => this.confirmAccounting(id, socketId));
    this.socket.onSessionRate((sessionId, rating) => {
      this.activeSessions.get(sessionId)?.rateLastRun(rating);
    });
    // Settings panel: reply with a redacted snapshot so the UI can pre-fill the
    // current per-tier models, budget, and which providers already have a key
    // (the keys themselves are never sent back to the renderer).
    // A look that is over reads nothing: only without one are the files for the person at the window.
    const siteOf = (look: unknown, folder: unknown) => {
      // A request from a card left open during a project switch belongs to the previous folder.
      if (folder !== undefined && (typeof folder !== 'string' || folderKey(folder) !== folderKey(this.workspacePath))) throw new Error('The open folder has changed.');
      if (look === undefined) return { root: this.workspacePath, mayRead: () => true };
      const its = lookOf(look);
      if (!its) throw new Error('This look at the page is over.');
      return its;
    };
    this.socket.onSite(
      async (look, folder) => { const { root, mayRead } = siteOf(look, folder); return siteFiles(root, mayRead); },
      async (path, look, folder) => { const { root, mayRead } = siteOf(look, folder); return readSiteFile(root, path, mayRead); },
      async (look) => lookOf(look)?.isOffline() ?? true,
    );
    this.socket.onConfigGet((socketId) => {
      // The COMPLETE snapshot, from the same builder the desktop IPC reply
      // uses. A partial one was not merely incomplete: the panel keeps its own
      // defaults for any section a snapshot does not fill and serializes them
      // on every save, so once the save applied the whole payload, a
      // socket-only save of one unrelated setting could delete every Azure
      // deployment and reset advanced knobs the user had never seen.
      this.socket.emitToSocket(socketId, 'config:current', settingsSnapshot(this.config));
    });
    this.socket.onConfigUpdate(async (data) => {
      // The WHOLE payload, through the same function the desktop IPC handler
      // runs. This handler used to apply keys, endpoints, models and two budget
      // fields and ignore the rest — while the panel, which sends one payload
      // to both, reported the save as successful. Every other control on this
      // path appeared to work and did nothing.
      // One transaction, shared with the desktop IPC writer: staged, validated,
      // adopted, written, rolled back on failure. See `commitSettings`.
      const result = await commitSettings(this.config, data, (committed) => this.persistConfig(committed));
      // Same object the host holds, so the hook sees what actually landed.
      if (result.ok) this.settingsChangeHook?.(this.config);
      const refused = result.refused.map((r) => ({
        type: r.type, reason: r.reason, message: explainRefusal(r.type, r.reason),
      }));
      // The warning is for the operator's log; the ACK is what stops the panel
      // clearing the input and reporting success over a key it declined.
      for (const r of refused) console.warn(r.message);
      if (!result.ok) {
        // Nothing was adopted — the live config is exactly what it was.
        return { refused, snapshot: settingsSnapshot(this.config), error: result.error };
      }
      // The fresh snapshot rides back with the acknowledgement, so the panel
      // re-hydrates from what was actually stored rather than from what it sent.
      return { refused, snapshot: settingsSnapshot(this.config) };
    });

    this.socket.onCascadeRun(async (prompt, model, socketId, requestedSessionId, forceTier, attachmentIds = [], thinking, waited, sandbox, completeIn) => {
      const sessionId = requestedSessionId ?? randomUUID();
      // Only a direct send from the desktop itself, for the exact place the
      // person saw. Never interpret an expired sandbox choice as local access.
      const complete = completeIn !== undefined;
      if (this.progress.get(sessionId)?.completeAutonomous) { this.showRun(sessionId, socketId); return; }
      if (complete && (!this.isDesktopWindow(socketId) || waited !== undefined || this.isWorking()
        || completeIn !== (sandbox ? 'sandbox:' + sandbox : 'folder:' + this.workspacePath))) {
        this.socket.emitToSocket(socketId, 'session:error', {
          sessionId, error: 'Complete Autonomous could not start. Check the open folder and confirm again in the desktop app once it is idle.',
        });
        return;
      }
      if (!this.admit(sessionId, waited, socketId)) return;
      const abortController = new AbortController();
      this.activeControllers.set(sessionId, abortController);

      // Resuming an existing session: fold its stored history into the prompt
      // (built before persistRunStart so the new prompt isn't self-included).
      // The message's files: images go in as images, documents as text before it.
      const files = this.runFiles(requestedSessionId ? sessionId : null, attachmentIds);
      const runPrompt = withDocuments(requestedSessionId ? this.buildContinuationPrompt(sessionId, prompt) : prompt, files.documents);
      const title = this.persistRunStart(sessionId, prompt, attachmentIds);
      let cfg = model !== 'auto'
        ? { ...this.config, models: { ...this.config.models, t1: model } }
        : this.config;
      // Per-run manual tier override from the Cockpit selector.
      if (forceTier) cfg = { ...cfg, routing: { ...cfg.routing, forceTier: forceTier as 'T1' | 'T2' | 'T3' } };
      // The run's thinking level, from the composer.
      if (thinking) cfg = { ...cfg, thinking };
      let folder: string;
      let cascade: Cascade;
      try {
        // In a sandbox nothing of this computer is there for the run, the open folder and its settings' tools included.
        folder = sandbox ? sandboxFolder(sessionId) : this.workspacePath;
        if (sandbox) cfg = forSandbox(cfg);
        cascade = this.cascadeFor(cfg, folder, sessionId);
      } catch (err) {
        // It has not begun, a full disk say, but it is listed as at work since: that has to end, or no other folder could be opened.
        this.activeControllers.delete(sessionId);
        this.persistRunEnd(sessionId, title, prompt, undefined, 'FAILED');
        this.noteEnd(sessionId, 'failed');
        this.emitToSessionClients(socketId, sessionId, 'session:error', { sessionId, error: err instanceof Error ? err.message : String(err) });
        return;
      }
      this.activeSessions.set(sessionId, cascade);
      this.saidEarly.set(sessionId, []);
      this.dropMissed(sessionId);
      const progress: DesktopProgress = new RunProgress();
      if (complete) progress.completeAutonomous = true;
      this.progress.set(sessionId, progress);
      // The window need not have the Changes pane open. A command can write a page too,
      // and even an edit with the same line count should refresh it. No tool output goes out.
      if (!sandbox) cascade.on('tool:result', ({ toolName }: { toolName: string }) => {
        if (!['file_write', 'file_edit', 'file_delete', 'shell', 'run_code', 'code_execute'].includes(toolName)) return;
        const { wrote } = cascade.filesOfRun();
        const changed = new Set([...wrote, ...cascade.removedPageDependencies()]);
        const files = [...changed].filter((f) => /\.(html?|css|m?js|json|svg)$/i.test(f) && !f.split('/').some((p) => p.startsWith('.')));
        const permitted = (file: string) => !cascade.getToolRegistry().isProtected(path.resolve(folder, file));
        const page = files.find((file) => livePage(folder, file) && permitted(file));
        const assets = page ? [] : readChanged(files.filter((file) => !/\.html?$/i.test(file))).filter(permitted);
        // An empty update also clears the last displayed page after it was removed.
        if (!page && !assets.length && !progress.site) return;
        progress.site = { sessionId, folder, ...(page ? { page } : { assets }) };
        this.emitToSessionClients(socketId, sessionId, 'site:changed', progress.site);
      });
      for (const event of ['stream:token', 'stream:replace', 'tier:status', 'tier:thinking']) cascade.on(event, (e: Record<string, unknown>) => progress.take(event, e));
      if (this.currentPageProvider && !sandbox) cascade.setCurrentPageProvider(this.currentPageProvider);
      if (this.browserController && !sandbox && !complete) cascade.setBrowserController(this.browserController, this.browserActorRelease);

      // Addressed by session, not by the socket that started the run: a
      // reconnect gives the same client a NEW socket id, and events aimed at
      // the old one vanish (see emitToSessionClients).
      cascade.on('stream:token', (e: { text: string; tierId: string; primary?: boolean }) => {
        this.emitToSessionClients(socketId, sessionId, 'stream:token', { sessionId, tierId: e.tierId, text: e.text, primary: e.primary });
      });
      cascade.on('stream:replace', (e: { text: string; tierId: string; primary?: boolean }) => {
        this.emitToSessionClients(socketId, sessionId, 'stream:replace', { sessionId, tierId: e.tierId, text: e.text, primary: e.primary });
      });
      cascade.on('tier:status', (e: unknown) => {
        this.emitToSessionClients(socketId, sessionId, 'tier:status', { sessionId, ...(e as object) });
      });
      cascade.on('tier:thinking', (e: unknown) => {
        this.emitToSessionClients(socketId, sessionId, 'tier:thinking', { sessionId, ...(e as object) });
      });
      let unrecorded: string | undefined;
      cascade.on('permission:user-required', (e: unknown) => {
        // In auto mode without a checkpoint every change asks. Said with the question, or it looks as if auto mode did nothing.
        this.emitToSessionClients(socketId, sessionId, 'permission:user-required', { sessionId, ...(e as object), ...(unrecorded ? { unrecorded } : {}) });
      });
      cascade.on('peer:message', (e: unknown) => {
        this.emitToSessionClients(socketId, sessionId, 'peer:message', peerEventForSession(sessionId, e));
      });
      cascade.on('steer', (e: unknown) => {
        this.emitToSessionClients(socketId, sessionId, 'session:steered', { sessionId, ...(e as object) });
      });
      // Boardroom gate: with planApproval configured, the run pauses inside
      // requestPlanApproval until a client answers over `plan:decision`.
      // Without this listener the gate auto-approves (listenerCount === 0),
      // so the desktop setting silently did nothing.
      cascade.on('plan:approval-required', (e: unknown) => {
        this.emitToSessionClients(socketId, sessionId, 'plan:approval-required', { sessionId, ...(e as object) });
      });
      // A section stopped and asked a question. Without a listener the SDK
      // skips the gate entirely (listenerCount === 0), which is how "Section
      // escalated — needs a decision" became a dead end on the desktop.
      cascade.on('escalation:decision-required', (e: unknown) => {
        this.raiseEscalation(sessionId, socketId, e as Record<string, unknown>);
      });
      cascade.on('escalation:timeout', (e: unknown) => {
        const ev = e as { requestId?: string };
        if (ev.requestId) this.clearPendingEscalation(ev.requestId);
        this.emitToSessionClients(socketId, sessionId, 'escalation:timeout', { sessionId, ...(e as object) });
      });

      // Recorded when the run STARTS, so a run that throws can still be named.
      // The failure paths below call persistRunEnd with no result, and its
      // fallback reads the last task recorded for this session — which, before
      // this listener existed, was the PREVIOUS run's id on a continuing chat
      // and nothing at all on the first one.
      cascade.on('run:started', (e: unknown) => {
        const id = (e as { taskId?: string }).taskId;
        if (id) this.recordSessionTask(sessionId, id, folder);
      });

      await this.undoing;
      const checkpoint: Awaited<ReturnType<DashboardServer['beginCheckpoint']>> = sandbox ? { options: {}, end: () => undefined } : await this.beginCheckpoint(complete ? { ...cfg, autonomy: 'auto' } : cfg, folder, prompt);
      unrecorded = checkpoint.problem;
      if (!sandbox) this.tellMissed(sessionId, checkpoint.missed, (event, data) => this.emitToSessionClients(socketId, sessionId, event, data));
      let place: Awaited<ReturnType<typeof openPageSandbox>> | undefined;
      try {
        if (sandbox) {
          const window = this.socket.transportOf(socketId);
          if (!window) throw new Error('The window closed before the sandbox could start, so nothing was run.');
          place = await openPageSandbox(window, sandbox, { chat: sessionId, signal: abortController.signal, place: IN_THE_APP });
          cascade.addRemoteTools(place.remote.tools);
          cascade.setRemoteWorkspaceMedia(remoteWorkspaceMedia(place.remote));
        } else {
          // A reload replaces the window's socket. Each look stays on one live connection for its whole reply.
          const current = () => {
            const id = [socketId, ...this.socket.sessionViewers(sessionId)].find((id) =>
              this.socket.canShowSite(id) && (!this.desktopToken || this.isDesktopWindow(id)));
            const window = id && this.socket.transportOf(id);
            return window ? folderPages(folder, window, undefined, sessionId) : null;
          };
          cascade.setRemoteWorkspaceMedia({
            reader: async (...args) => current()?.reader(...args) ?? null,
            pages: {
              list: async (...args) => current()?.pages.list(...args) ?? [],
              check: async (...args) => {
                const place = current();
                if (!place) throw new Error('The window closed.');
                return place.pages.check(...args);
              },
            },
          });
        }
        const running = cascade.run({
          prompt: place && sandbox ? `${sandboxGuidance(place.remote, sandbox, DELIVERY_IN_APP, [], IN_THE_APP.inside)}\n\n---\n\n${runPrompt}` : runPrompt,
          // Judged by what was asked: with the words on the sandbox before it, "hi" would be taken for work.
          ...(place ? { routingPrompt: runPrompt } : {}),
          shownPrompt: prompt,
          sessionId,
          ...(files.images.length ? { images: files.images } : {}),
          ...checkpoint.options,
          ...(complete ? { completeAutonomous: true } : {}),
          signal: abortController.signal,
          approvalCallback: this.makeApprovalCallback(sessionId, socketId),
        });
        this.hearOut(sessionId);
        const result = await running;
        this.persistRunEnd(sessionId, title, prompt, result.output, 'COMPLETED', result);
        this.captureWhy(sessionId, cascade, result);
        this.noteEnd(sessionId, abortController.signal.aborted ? 'stopped' : 'well', result.steered);
        this.emitToSessionClients(socketId, sessionId, 'session:complete', { sessionId, result, ...(abortController.signal.aborted ? { stopped: true } : {}) });
        // A stopped run returns what it had written so far: it is still a
        // stop, as a hosted run is, with its partial reply kept.
        const outcome = abortController.signal.aborted ? 'stopped' : 'answered';
        void this.emitRunAccounting((e, p) => this.emitToSessionClients(socketId, sessionId, e, p), sessionId, cascade,
          { prompt: withAdded(prompt, result.steered), output: result.output ?? '', outcome, durationMs: result.durationMs, copyTurn: true });
        this.socket.broadcast('cost:update', {
          sessionId,
          totalTokens: result.usage.totalTokens,
          totalCostUsd: result.usage.estimatedCostUsd,
          // True when a model with no known price was used: the total above is
          // an undercount, and the UI must not present it as the full spend.
          costUnknown: result.usage.costUnknown === true,
        });
        this.throttledBroadcast('workspace');
      } catch (err) {
        // Stopped while its sandbox was getting ready is a stop, not a failure, and is kept as other stops are.
        const stopped = err instanceof SandboxRunError && abortController.signal.aborted;
        this.persistRunEnd(sessionId, title, prompt, undefined, stopped ? 'COMPLETED' : 'FAILED', undefined, cascade.filesOfRun?.());
        this.captureWhy(sessionId, cascade);
        this.noteEnd(sessionId, stopped ? 'stopped' : 'failed');
        if (stopped) this.emitToSessionClients(socketId, sessionId, 'session:complete', { sessionId, result: { output: '' }, stopped: true });
        else this.emitToSessionClients(socketId, sessionId, 'session:error', {
          sessionId,
          error: err instanceof Error ? err.message : String(err),
        });
        // No reply, but the calls it made were billed: the desktop sends this
        // to the account's spend report, as a hosted run that fails is.
        void this.emitRunAccounting((e, p) => this.emitToSessionClients(socketId, sessionId, e, p), sessionId, cascade,
          { prompt, output: '', outcome: abortController.signal.aborted ? 'stopped' : 'failed', durationMs: 0, copyTurn: true });
      } finally {
        place?.release('the run is over');
        if (sandbox) tidySandboxFolder(sessionId);
        checkpoint.end();
        this.activeSessions.delete(sessionId);
        this.progress.delete(sessionId);
        this.activeControllers.delete(sessionId);
        this.denyPendingApprovals(sessionId);
        this.clearSessionEscalations(sessionId);
      }
    });

    // Boardroom decision from the desktop's plan-review modal → resolve the
    // paused run. A halt/disconnect leaves the gate to its own 2-min
    // auto-approve timeout, matching the CLI's behavior.
    this.socket.onPlanDecision(({ sessionId, approved, note, editedPlan }) => {
      this.activeSessions.get(sessionId)?.resolvePlanApproval(
        approved, note, editedPlan as Parameters<Cascade['resolvePlanApproval']>[2],
      );
    });

    // The escalation modal answers here. The run is parked inside
    // requestEscalationDecision until this lands (or its timeout fires and
    // fails the section).
    this.socket.onEscalationDecision(({ sessionId, requestId, action, note }) => {
      // Clear the one that was answered. Without a requestId (an older client)
      // the SDK resolves the oldest gate, so clear the session's oldest here too
      // rather than leaving a stale entry that would be replayed on reconnect.
      if (requestId) this.clearPendingEscalation(requestId);
      else this.clearOldestSessionEscalation(sessionId);
      this.activeSessions.get(sessionId)?.resolveEscalation(action, note, requestId);
    });

    // A client (re)subscribed. Hand over every prompt its run is parked on —
    // raised during a reconnect, or before this client joined.
    this.socket.onJoinSession((sessionId, socketId) => {
      this.showRun(sessionId, socketId);
      // Nothing is news as well: it may still show what was told of a run before.
      this.socket.emitToSocket(socketId, 'run:unrecorded', this.missedNow.get(sessionId) ?? { sessionId, files: [], count: 0 });
      this.replayEscalations(sessionId, socketId);
    });

    this.socket.onSessionHalt((sessionId) => {
      this.activeControllers.get(sessionId)?.abort();
      // Unblock any tool waiting on approval so the aborted run can unwind.
      this.denyPendingApprovals(sessionId);
      // And any plan paused at the boardroom — otherwise a halted run sits
      // in the gate until its 2-minute auto-approve before unwinding.
      this.activeSessions.get(sessionId)?.resolvePlanApproval(false);
      // Same for a section parked on an escalation: skip keeps whatever the
      // section already produced, which is the right shape for a halt.
      // `automatic: true` — the user stopped the whole run, not this one
      // section specifically; nobody reviewed it (see resolveEscalation).
      this.clearSessionEscalations(sessionId);
      this.activeSessions.get(sessionId)?.resolveEscalation('skip', undefined, undefined, true);
    });

    // The desktop/web approval modal answers here. Resolve the run that's
    // blocked on this exact request id (uuid — not guessable across sessions).
    this.socket.onApprovalResponse(({ requestId, approved, always }) => {
      const pending = this.pendingApprovals.get(requestId);
      if (!pending) return;
      this.pendingApprovals.delete(requestId);
      pending.resolve({ approved: !!approved, always: !!always });
    });

    this.socket.onSessionSteer((said, socketId) => {
      // How it stands comes back as `session:steered`. A hint to one worker has no such thing.
      const steered = this.steerSessions(said, this.isDesktopWindow(socketId));
      if (steered && said.nodeId) this.socket.broadcast('session:message-injected', { ...said, steered, requestedAt: new Date().toISOString() });
    }, (said, socketId) => {
      if (!this.progress.get(said.sessionId)?.completeAutonomous || this.isDesktopWindow(socketId)) this.unsteer(said);
    });
  }

  /** Wire the host's browser view in (desktop only). */
  setCurrentPageProvider(provider: CurrentPageProvider): void {
    this.currentPageProvider = provider;
  }

  /** Let runs act on that view, not just read it (desktop only). */
  setBrowserController(controller: BrowserController, release?: BrowserActorRelease): void {
    this.browserController = controller;
    this.browserActorRelease = release;
  }

  /**
   * Told whenever settings are committed through THIS server.
   *
   * Settings reach the live config by two routes — the desktop's Electron IPC
   * handler and this server's `config:update` socket — and both run the same
   * `commitSettings`. The desktop mirrors `tools.agentBrowserControl` into its
   * browser module after its own route, but had no way to learn about the
   * other, so a socket write left the module's copy stale: an enable the module
   * still refused, or worse a disable the module still honoured for a run
   * already holding the tool. This is the same sibling-writer drift
   * `settings-payload.ts` exists to prevent, one layer up.
   */
  private settingsChangeHook?: (config: CascadeConfig) => void;

  onSettingsChanged(hook: (config: CascadeConfig) => void): void {
    this.settingsChangeHook = hook;
  }

  /**
   * Told when a run ends, so a host holding run-scoped state can release it.
   *
   * The desktop uses this to retire a run's browser Stop control: that has to
   * outlive each individual action (the gap between two actions is when the
   * user most wants it) but must not outlive the run.
   */
  /**
   * Fired when a run ends, carrying BOTH identifiers explicitly.
   *
   * They are different things and conflating them was a live bug: a chat
   * `sessionId` can contain many runs (hence `sessionTaskIds`), while
   * `Cascade.run()` mints a fresh random `taskId` per run — and it is the
   * taskId that tools see as `ToolExecuteOptions.sessionId`. Passing only the
   * chat id meant browser cleanup keyed on the task id matched nothing, so a
   * finished run kept its Stop banner armed and held its browser lease until
   * the deadlock ceiling.
   */
  private runEndedHook?: (ids: { sessionId: string; taskId?: string }) => void;

  onRunEnded(hook: (ids: { sessionId: string; taskId?: string }) => void): void {
    this.runEndedHook = hook;
  }

  async start(): Promise<void> {
    this.store.keepFiles();
    // A week is a week also where Cascade is never closed.
    this.oldFilesTimer = setInterval(() => { try { this.store.dropOldFiles(); } catch (err) { console.warn('[dashboard] old files could not be dropped:', err); } }, 60 * 60 * 1000);
    this.oldFilesTimer.unref();
    const isLoopback = this.host === '127.0.0.1' || this.host === '::1' || this.host === 'localhost';
    if (!isLoopback) {
      console.warn(
        `⚠ Dashboard is binding to ${this.host}:${this.port} — reachable from the network. ` +
        `It exposes task execution (/api/run) and config endpoints. ` +
        `Ensure dashboard.auth is enabled and CASCADE_DASHBOARD_PASSWORD is set.`,
      );
      if (!this.config.dashboard.auth) {
        console.warn('⚠ Dashboard auth is DISABLED while bound to a non-loopback interface — this allows unauthenticated remote task execution.');
      }
    }
    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error) => reject(err);
      this.httpServer.once('error', onError);
      this.httpServer.listen(this.port, this.host, () => {
        this.httpServer.off('error', onError);
        resolve();
      });
    });
    // Arm persisted cron schedules once the server is actually accepting
    // connections (a schedule may fire immediately on a matching minute).
    try { this.scheduler.start(); } catch (err) {
      console.warn('[dashboard] failed to start task scheduler:', err);
    }
  }

  async stop(): Promise<void> {
    // Cancel any pending throttled broadcast so we don't fire a broadcast
    // on an already-closed socket (which logs noisy errors and keeps the
    // event loop alive).
    if (this.broadcastTimer) {
      clearTimeout(this.broadcastTimer);
      this.broadcastTimer = null;
    }
    if (this.oldFilesTimer) { clearInterval(this.oldFilesTimer); this.oldFilesTimer = null; }
    try { this.scheduler.stop(); } catch { /* ignore */ }
    this.socket.close();
    // Release the lazily-opened global runtime DB handle so the caller can
    // safely reopen the dashboard or delete the underlying file.
    try { this.globalStore?.close(); } catch { /* ignore */ }
    this.globalStore = null;
    // All but the one it was given at the start, which is its host's.
    for (const store of this.folderStores.values()) if (store !== this.store) { try { store.close(); } catch { /* ignore */ } }
    this.folderStores.clear();
    await new Promise<void>((resolve, reject) => {
      this.httpServer.close((err) => (err ? reject(err) : resolve()));
    });
  }

  getSocket(): DashboardSocket {
    return this.socket;
  }

  /**
   * Rebind the workspace tasks execute in — e.g. the desktop app's Code view
   * opening a different project folder — without tearing down the socket
   * server (which would drop the port/auth token/connection mid-session).
   * The next `cascade:run` picks this up immediately since `this.workspacePath`
   * is read live per-run (see onCascadeRun below).
   *
   * Settings belong to a folder: `config` is the new one's own, and `store` holds its identities. A
   * task that is going on keeps those it was started with, so this is another object, not the old
   * one with other contents. The server takes `store` over: it closes it when it stops, or at once
   * where it has this folder's open already.
   */
  setWorkspacePath(workspacePath: string, config: CascadeConfig, store: MemoryStore): void {
    this.workspacePath = workspacePath;
    this.config = config;
    const folder = path.resolve(workspacePath);
    const kept = this.folderStores.get(folder);
    if (kept && kept !== store) store.close();
    this.folderStore = kept ?? store;
    this.folderStores.set(folder, this.folderStore);
  }

  /** Files being put back: a run that is asked for meanwhile begins once that is done. */
  private undoing: Promise<unknown> | null = null;

  /**
   * Does something with the files that no run may be at work on. Any run: one of another chat works in the
   * same folder, or in one that holds it. Null while there is one, or another such thing going on.
   */
  private async aloneWithFiles<T>(work: () => Promise<T>): Promise<T | null> {
    if (this.isWorking() || this.undoing) return null;
    const doing = work();
    const over = doing.then(() => undefined, () => undefined).then(() => { this.undoing = null; });
    this.undoing = over;
    try { return await doing; } finally { await over; }
  }

  /** Deletes these chats, here and in this computer's own list, and tells every window. */
  private deleteChats(ids: readonly string[], stores: readonly MemoryStore[] = [this.store]): void {
    for (const id of ids) {
      this.changes.keep(id);
      for (const store of stores) {
        store.deleteSession(id);
        store.deleteRuntimeSession(id);
      }
      dropSandboxFolder(id);
      this.missedNotice.forget(id);
      this.missedNow.delete(id);
      this.getGlobalStore().deleteRuntimeSession(id);
      this.socket.broadcast('session:deleted', { sessionId: id });
    }
  }

  /**
   * Deletes all chats of a project, and says which. Null where one of them is being worked on.
   *
   * Chats are kept with the folder the app was started in, so those of one project can be in several
   * places: from an earlier start in that very folder, or in another one. All of them are in Cascade's own
   * folder (config/project-state.ts), so no project's is touched, and one that is gone from the disk is found.
   */
  private deleteProject(folder: string): string[] | null {
    const matches = (of: string) => folderKey(of) === folderKey(folder);
    const opened: MemoryStore[] = [];
    try {
      const kept = path.join(globalDir(), 'projects');
      const closed: string[] = [];
      // Not those set aside, of an earlier folder in the same place.
      for (const name of fs.existsSync(kept) ? fs.readdirSync(kept).filter((n) => /-[0-9a-f]{12}$/.test(n)) : []) {
        const file = path.join(kept, name, STATE.memoryDb);
        if (!fs.existsSync(file)) continue;
        try { opened.push(new MemoryStore(file)); } catch {
          let of = '';
          try { of = (JSON.parse(fs.readFileSync(path.join(kept, name, 'project.json'), 'utf8')) as { path?: string }).path ?? ''; } catch { /* not known whose it is */ }
          closed.push(of || name);
        }
      }
      const stores = [...new Set([this.store, ...this.folderStores.values(), ...opened])];
      const ids = [...new Set(stores.flatMap((store) => store.chatsIn(matches)))];
      if (ids.some((id) => this.isBusy(id))) return null;
      // One that can't be opened may hold chats of this project: its own does, and so does another where this
      // computer's list knows of one that was not found. Nothing is deleted then, rather than taken off the list only.
      const listed = this.getGlobalStore().chatsIn(matches);
      if (closed.some(matches) || (closed.length > 0 && listed.some((id) => !ids.includes(id)))) {
        throw new Error(`The chats kept with ${closed.join(', ')} could not be opened, and some of this project are there. Nothing was deleted.`);
      }
      this.deleteChats(ids, stores);
      // What this computer's list still has of it, though the chat itself is gone.
      for (const id of listed) this.getGlobalStore().deleteRuntimeSession(id);
      return ids;
    } finally { for (const store of opened) store.close(); }
  }

  /** Whether a run of this chat is at work. */
  private isBusy(sessionId: string): boolean { return this.activeSessions.has(sessionId) || this.activeControllers.has(sessionId); }

  /** Whether a run is going on, or getting ready to. */
  isWorking(): boolean {
    return this.activeSessions.size > 0 || this.activeControllers.size > 0;
  }

  /** A run in a folder, by its settings and as one of its identities, its chat kept with the others. */
  private cascadeFor(config: CascadeConfig, folder: string, chat: string, identities = this.folderStore): Cascade {
    const cascade = new Cascade(config, folder, this.store);
    // Each run has an engine of its own, so what the chat spent before, and the day, is told to it.
    cascade.getRouter().setSpending(SpendLog.ofThisComputer().for(chat, this.store.getSession(chat)?.metadata.totalCostUsd));
    if (identities !== this.store) cascade.setIdentities(() => [...identities.listIdentities(), ...this.store.listIdentities()]);
    return cascade;
  }

  private readonly missedNotice = new MissedNotice();
  /** What was told of each chat's last run, for a window that was not there then, or is a new one: as long as its card stands. */
  private readonly missedNow = new Map<string, { sessionId: string; files: string[]; count: number }>();
  /** Another run begins: what was told of the last one goes in every window, whichever of them began this one. */
  private dropMissed(sessionId: string): void {
    if (this.missedNow.delete(sessionId)) this.socket.broadcast('run:unrecorded', { sessionId, files: [], count: 0 });
  }

  /** Auto mode goes ahead all the same, so the person hears what /undo can't put back. In the chat, before the work. */
  private tellMissed(sessionId: string, missed: string[] | undefined, send: (event: string, data: unknown) => void): void {
    const files = this.missedNotice.of(sessionId, missed ? { missed } : null);
    if (!files) return;
    const notice = { sessionId, files: files.slice(0, 5), count: files.length };
    this.missedNow.set(sessionId, notice);
    send('run:unrecorded', notice);
  }

  /**
   * In auto mode, record the project before a run, as the CLI does: the run is
   * then undoable, and auto mode lets a change the checkpoint can put back go
   * ahead. Without it every file write and command asked, whatever the mode —
   * the desktop's "auto keeps asking". `end` records the project after.
   */
  private async beginCheckpoint(cfg: CascadeConfig, workspacePath: string, label: string): Promise<{
    options: { undoable?: boolean; checkpointed?: (paths: string[]) => Promise<boolean> };
    end: () => void;
    /** In auto mode, why the project could not be recorded. */
    problem?: string;
    /** What could not be recorded, though nobody chose to leave it out. */
    missed?: string[];
  }> {
    const none = { options: {}, end: () => undefined };
    if (cfg.autonomy !== 'auto') return none;
    let cps = this.checkpointsFor.get(workspacePath);
    if (!cps) {
      cps = new Checkpoints(workspacePath, statePath(workspacePath, STATE.checkpoints));
      this.checkpointsFor.set(workspacePath, cps);
    }
    const chosen = cps;
    // begin() saves the list it read before its snapshot: run while the last
    // run's end() is still going, it would save over that run's `after`, and
    // /undo would take that run for one that never finished (as the CLI's checkpointEndRef).
    await this.checkpointEnds.get(workspacePath);
    const cp = await chosen.begin(label).catch(() => null);
    if (!cp) return { ...none, problem: chosen.problem ?? 'something went wrong' };
    return {
      options: { undoable: true, checkpointed: (paths: string[]) => chosen.covers(paths) },
      ...(cp.missed ? { missed: cp.missed } : {}),
      end: () => { this.checkpointEnds.set(workspacePath, chosen.end(cp).catch(() => undefined)); },
    };
  }

  /**
   * Write the in-memory config back to the workspace config file so mutations
   * made over the socket (Settings → Save) persist across restarts. Best-effort:
   * a write failure is logged but never crashes the running dashboard.
   */
  /**
   * Returns the durability of the WORKSPACE write, because a caller
   * acknowledging a save has to know it happened.
   *
   * This was `void` and swallowed every filesystem error, so a read-only
   * config path or a full disk produced: the live object mutated, the write
   * failed, the socket acknowledged success, and the panel cleared the keys the
   * user had typed. The changes then vanished at the next restart. "The handler
   * ran" is not "the save is durable".
   *
   * The global-credential sync below is genuinely best-effort — it is a
   * convenience copy, and failing it does not lose what the user just entered.
   */
  /**
   * @param config REQUIRED, with no default. `commitSettings` writes the
   * validated copy BEFORE adopting it, so a writer that reached for
   * `this.config` instead would persist the configuration being replaced — and
   * a default parameter is exactly the affordance that lets that happen
   * silently and still typecheck.
   */
  private persistConfig(config: typeof this.config): { ok: true } | { ok: false; error: string } {
    // The project's config without its keys, and the keys where every
    // project finds them (config/write-config.ts): both are the save now,
    // so a failure of either fails it.
    // From the config being replaced: a key another process saved since
    // this one loaded is kept.
    const result = writeProjectConfig(this.workspacePath, config as never, undefined, this.config.providers);
    if (!result.ok) console.warn(`[dashboard] Failed to persist config: ${result.error}`);
    return result;
  }

  /**
   * Produce a stable dashboard JWT signing secret.
   *
   * Order of precedence: explicit config → env var → secret file on disk
   * (auto-created with 0600 perms). Previously this generated a fresh UUID
   * on every process start which invalidated all outstanding JWTs.
   */
  private resolveDashboardSecret(): string {
    const fromConfig = this.config.dashboard.secret ?? process.env['CASCADE_DASHBOARD_SECRET'];
    if (fromConfig) return fromConfig;

    const secretPath = statePath(this.workspacePath, STATE.dashboardSecret);
    try {
      if (fs.existsSync(secretPath)) {
        const existing = fs.readFileSync(secretPath, 'utf-8').trim();
        if (existing.length >= 16) return existing;
      }
      const generated = randomUUID();
      fs.mkdirSync(path.dirname(secretPath), { recursive: true });
      fs.writeFileSync(secretPath, generated, { encoding: 'utf-8', mode: 0o600 });
      if (this.config.dashboard.auth) {
        console.warn(
          `Dashboard auth enabled with no secret configured; persisted a generated secret to ${secretPath}. ` +
          `Set CASCADE_DASHBOARD_SECRET or config.dashboard.secret to override.`,
        );
      }
      return generated;
    } catch {
      // Read-only FS fallback: use an ephemeral secret but warn loudly.
      console.warn('Unable to persist dashboard secret; falling back to a process-ephemeral secret.');
      return randomUUID();
    }
  }

  /**
   * Resolve the dashboard password as a bcrypt hash.
   * Accepts either a pre-hashed `CASCADE_DASHBOARD_PASSWORD_HASH` or a plain
   * `CASCADE_DASHBOARD_PASSWORD` which is hashed once at startup.
   */
  private resolvePasswordHash(): string | null {
    const preHashed = process.env['CASCADE_DASHBOARD_PASSWORD_HASH'];
    if (preHashed && preHashed.startsWith('$2')) return preHashed;
    const plain = process.env['CASCADE_DASHBOARD_PASSWORD'];
    if (!plain) return null;
    return bcrypt.hashSync(plain, 10);
  }

  // ── Setup ─────────────────────────────────────

  private getGlobalStore(): MemoryStore {
    if (!this.globalStore) {
      const globalDbPath = path.join(os.homedir(), GLOBAL_CONFIG_DIR, GLOBAL_RUNTIME_DB_FILE);
      this.globalStore = new MemoryStore(globalDbPath);
    }
    return this.globalStore;
  }

  // ── Desktop-run session persistence ─────────
  // Only the CLI REPL used to persist sessions; runs started from the desktop
  // (socket `cascade:run` and REST /api/run) wrote nothing to the store, so
  // they never appeared in the session list and couldn't be resumed. These
  // helpers give both run paths the same persistence the CLI has.

  /** Record run start: session row (if new), the user message, and an ACTIVE runtime row. Returns the session title. */
  private persistRunStart(sessionId: string, prompt: string, attachmentIds: string[] = []): string {
    this.notBegun.add(sessionId);
    const now = new Date().toISOString();
    let title = prompt.replace(/\s+/g, ' ').trim().slice(0, 40);
    try {
      const existing = this.store.getSession(sessionId);
      if (existing) {
        title = existing.title;
      } else {
        this.store.createSession({
          id: sessionId, title, createdAt: now, updatedAt: now,
          identityId: this.config.defaultIdentityId ?? 'default',
          workspacePath: this.workspacePath, messages: [],
          metadata: { totalTokens: 0, totalCostUsd: 0, modelsUsed: [], toolsUsed: [], taskCount: 0 },
        });
      }
      const messageId = randomUUID();
      this.store.addMessage({ id: messageId, sessionId, role: 'user', content: prompt, timestamp: now });
      this.store.claimAttachments(messageId, sessionId, attachmentIds);
    } catch (err) {
      console.warn('[dashboard] failed to persist run start:', err);
    }
    this.persistRuntimeRow(sessionId, title, 'ACTIVE', prompt);
    return title;
  }

  /** Record run end: the assistant reply (when there is one) and the runtime row's final status. `files`: what one without a result had done to them. */
  private persistRunEnd(sessionId: string, title: string, latestPrompt: string, reply: string | undefined, status: 'COMPLETED' | 'FAILED', result?: CascadeRunResult, files?: Pick<CascadeRunResult, 'wrote' | 'took'>): void {
    // Every run-completion path lands here, so this is the one place that
    // reliably means "this run is over".
    // `result` is absent on the failure paths, so fall back to the last task
    // recorded for this chat session — the run that just ended, if this request began one.
    const endedTaskId = result?.taskId ?? (this.notBegun.has(sessionId) ? undefined : this.sessionTaskIds.get(sessionId)?.at(-1));
    this.runEndedHook?.({ sessionId, ...(endedTaskId ? { taskId: endedTaskId } : {}) });
    if (endedTaskId && this.sessionTaskIds.has(sessionId)) this.changes.ended(sessionId, endedTaskId, result ?? files);
    try {
      // What the user asked for meanwhile stands between the request and the answer it went into.
      const added = (result?.steered ?? []).filter(tookIn).map((s) => ({ role: 'user' as const, content: s.text, added: true }));
      const said = [...added, ...(reply?.trim() ? [{ role: 'assistant' as const, content: reply }] : [])];
      const at = Date.now();
      said.forEach((m, i) => this.store.addMessage({ id: randomUUID(), sessionId, ...m, timestamp: new Date(at - said.length + 1 + i).toISOString() }));
      // Fold the run's usage into the session metadata — the cost analytics
      // view aggregates from here, and desktop runs previously never wrote it
      // (only the CLI did), so app-run sessions showed $0 forever.
      if (result) {
        const session = this.store.getSession(sessionId);
        if (session) {
          this.store.updateSession(sessionId, {
            updatedAt: new Date().toISOString(),
            metadata: {
              ...session.metadata,
              totalTokens: session.metadata.totalTokens + result.usage.totalTokens,
              totalCostUsd: session.metadata.totalCostUsd + result.usage.estimatedCostUsd,
              taskCount: session.metadata.taskCount + 1,
            },
          });
        }
      }
    } catch (err) {
      console.warn('[dashboard] failed to persist run end:', err);
    }
    // Keep latestPrompt — the upsert overwrites every column, and losing it
    // would blank the session's preview line in the sidebar on completion.
    this.persistRuntimeRow(sessionId, title, status, latestPrompt);
  }

  /**
   * Capture the run's decision trail + router economics ("why") and broadcast
   * it so the desktop's Why panel updates live; kept per-session for the
   * GET /api/sessions/:id/why fallback (panel opened after the run).
   *
   * The run's accounting for the cloud goes separately, once its calls have
   * settled (`emitRunAccounting`).
   */
  private captureWhy(sessionId: string, cascade: Cascade, result?: CascadeRunResult): void {
    try {
      const stats = cascade.getRouter().getStats();
      const savings = cascade.getRouter().getDelegationSavings();
      const report: WhyReport = {
        sessionId,
        capturedAt: new Date().toISOString(),
        decisions: cascade.getDecisionLog(),
        savedUsd: savings.savedUsd,
        savedPct: savings.savedPct,
        totalCostUsd: stats.totalCostUsd,
        totalTokens: stats.totalTokens,
        costByTier: stats.costByTier,
        durationMs: result?.durationMs,
      };
      this.whyBySession.set(sessionId, report);
      // Bounded memory: evict the oldest session's report past 50.
      if (this.whyBySession.size > 50) {
        const oldest = this.whyBySession.keys().next().value;
        if (oldest) this.whyBySession.delete(oldest);
      }
      this.socket.broadcast('run:why', report);
    } catch (err) {
      console.warn('[dashboard] failed to capture decision trail:', err);
    }
  }

  /**
   * What a finished run cost, as the cloud takes it, for the desktop to send
   * to the signed-in account: with the turn it copies, or on its own for a
   * run that has no turn to copy (it failed, was stopped, gave no text, or
   * was not started from the desktop's own views — `copyTurn` false).
   *
   * Sent once every call the run made has settled, up to 30 s, so a call that
   * lands after the run returned still counts. Each run has its own Cascade,
   * so the router's stats are this run's alone.
   */
  private async emitRunAccounting(
    emit: (event: string, payload: unknown) => void,
    sessionId: string,
    cascade: Cascade,
    run: { prompt: string; output: string; outcome: 'answered' | 'failed' | 'stopped'; durationMs: number; copyTurn: boolean },
  ): Promise<void> {
    // When the run finished, before waiting for its late calls: the cloud
    // counts it on that day, however long it waits to be sent.
    const endedAt = Date.now();
    // Whose run it is, as it ends: a report sent later goes to this account or nowhere.
    const owner = this.accountAtRunEnd();
    const account = owner === undefined ? {} : { account: owner };
    // And whether the user let it be copied, as it ends: off then is off for good.
    const consent = this.cloudSyncAllowed ? { sync: this.syncAllowedAtRunEnd() } : {};
    // This session's previous run is sent first, however long its calls take.
    const previous = this.accountingTail.get(sessionId) ?? Promise.resolve();
    let release!: () => void;
    const mine = new Promise<void>((resolve) => { release = resolve; });
    this.accountingTail.set(sessionId, mine);
    let journaled: string | undefined;
    try {
      const router = cascade.getRouter();
      const decisions = cascade.getDecisionLog();
      const t1Model = router.getTierModel('T1');
      const reportNow = () => cloudRunReport({ stats: router.getStats(), t1Model, decisions, durationMs: run.durationMs });
      // Written down before the wait, from what the run spent so far: if the
      // app quits while it waits, this is replayed when it next starts. Not
      // sent while this process is still waiting.
      if (this.pendingAccounting) {
        journaled = this.pendingAccounting.add({ sessionId, ...run, endedAt, ...account, ...consent, cloud: cloudTurnAccounting(reportNow()) }).id;
        this.settlingAccounting.add(journaled);
      }
      await router.whenRunSettled();
      const report = reportNow();
      await previous;
      // A call with no price and no usage reported still happened, and may have cost money.
      if (journaled) this.settlingAccounting.delete(journaled);
      if (report.totalCostUsd <= 0 && report.totalTokens <= 0 && Object.keys(report.unpricedByModel).length === 0 && !run.output) {
        if (journaled) this.pendingAccounting?.confirm(journaled);
        return;
      }
      const payload = { sessionId, ...run, endedAt, ...account, ...consent, cloud: cloudTurnAccounting(report) };
      if (!this.pendingAccounting || !journaled) { emit('run:accounting', payload); return; }
      // Kept until a desktop window confirms it (a run can end with none
      // open), and sent only to the desktop's own windows.
      const kept = this.pendingAccounting.replace(journaled, payload);
      for (const socketId of this.socket.socketIds()) {
        if (this.isDesktopWindow(socketId)) this.socket.emitToSocket(socketId, 'run:accounting', kept);
      }
    } catch (err) {
      // What was journaled stays, and is replayed as written.
      if (journaled) this.settlingAccounting.delete(journaled);
      console.warn('[dashboard] failed to report run accounting:', err);
    } finally {
      release();
      if (this.accountingTail.get(sessionId) === mine) this.accountingTail.delete(sessionId);
    }
  }

  /** Whether syncing is on as a run ends: only a plain `true` is on; failing to tell is off. */
  private syncAllowedAtRunEnd(): boolean {
    try { return this.cloudSyncAllowed?.() === true; } catch { return false; }
  }

  /** The cloud account as a run ends; undefined when it cannot be told (not the desktop). */
  private accountAtRunEnd(): CloudAccountRef | null | undefined {
    if (!this.cloudAccount) return undefined;
    try {
      const a = this.cloudAccount();
      if (a === null) return null;
      return a && typeof a.userId === 'string' && typeof a.serverUrl === 'string'
        ? { userId: a.userId, serverUrl: a.serverUrl } : undefined;
    } catch { return undefined; }
  }

  /** Every report no desktop window has confirmed, to one that just connected. */
  private replayAccountingTo(socketId: string): void {
    if (!this.pendingAccounting || !this.isDesktopWindow(socketId)) return;
    for (const report of this.pendingAccounting.unconfirmed()) {
      if (!this.settlingAccounting.has(report.id)) this.socket.emitToSocket(socketId, 'run:accounting', report);
    }
  }

  /** A desktop window handled a report; a confirmation from anyone else is ignored. */
  private confirmAccounting(id: unknown, socketId: string): void {
    if (this.isDesktopWindow(socketId)) this.pendingAccounting?.confirm(id);
  }

  /** A connection from one of the desktop app's own windows. */
  private isDesktopWindow(socketId: string): boolean {
    const presented = this.socket.handshakeToken(socketId);
    if (!this.desktopToken || !presented) return false;
    const a = Buffer.from(presented);
    const b = Buffer.from(this.desktopToken);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  /**
   * Something the user says to the run of that session, or to every run going
   * when none is named. Its managers take it in and the administrator is told,
   * unless it is meant for one worker alone. Returns how many runs heard it.
   */
  private steerSessions(said: SaidToRun, desktop = false): number {
    const { message, sessionId, nodeId, id, as } = said;
    // A dashboard broadcast or a REST client cannot add work to this grant.
    if (sessionId && this.progress.get(sessionId)?.completeAutonomous && !desktop) return 0;
    const early = sessionId ? this.saidEarly.get(sessionId) : undefined;
    if (early) return early.push(said) && 1;
    const targets = sessionId
      ? [this.activeSessions.get(sessionId)].filter((c): c is NonNullable<typeof c> => !!c)
      : [...this.activeSessions].filter(([sid]) => !this.progress.get(sid)?.completeAutonomous).map(([, run]) => run);
    for (const cascade of targets) {
      if (nodeId) cascade.injectGuidance(message, nodeId);
      else cascade.steer(message, { id, as });
    }
    return targets.length;
  }

  private unsteer({ sessionId, id }: { sessionId: string; id: string }): void {
    const early = this.saidEarly.get(sessionId);
    if (early) this.saidEarly.set(sessionId, early.filter((s) => s.id !== id));
    // One that waits from an earlier run is not known to this one: only a run that has started on it says no.
    const run = this.activeSessions.get(sessionId);
    if (early || !run?.steered().some((s) => s.id === id) || run.unsteer(id)) this.offTheLists(sessionId, id);
  }

  /** Every window lets go of it: those here now, and one that is cut off when it comes back (showRun). */
  private offTheLists(sessionId: string, id: string): void {
    this.gone.set(id, sessionId);
    if (this.gone.size > 500) this.gone.delete(this.gone.keys().next().value!);
    this.socket.broadcast('session:unsteered', { sessionId, id });
  }

  /**
   * Whether a run may begin for something that waited for the last one, by its name: once, though
   * every window that has the session open may send it. It is off the others' lists from here on.
   * One that sends it all the same shows a run going on by now: it is told of the one there is, or
   * how that ended.
   */
  private admit(sessionId: string, waited: string | undefined, socketId: string): boolean {
    if (!waited) return true;
    if (this.gone.has(waited)) { this.showRun(sessionId, socketId); return false; }
    this.offTheLists(sessionId, waited);
    return true;
  }

  /**
   * A window joined a session. Where its run is going on: what it has done so far, and what was said
   * to it. Otherwise that none is, and how the last one ended, as the window may have missed that.
   */
  private showRun(sessionId: string, socketId: string): void {
    for (const [id, of] of this.gone) if (of === sessionId) this.socket.emitToSocket(socketId, 'session:unsteered', { sessionId, id });
    const progress = this.progress.get(sessionId);
    if (progress) {
      this.socket.emitToSocket(socketId, 'run:progress', { sessionId, ...progress.soFar(), ...(progress.completeAutonomous ? { completeAutonomous: true } : {}), steered: this.activeSessions.get(sessionId)?.steered() ?? [] });
      if (progress.site) this.socket.emitToSocket(socketId, 'site:changed', progress.site);
    }
    // Not while one is getting ready: it is told of that as it goes.
    else if (!this.activeSessions.has(sessionId) && !this.activeControllers.has(sessionId)) this.socket.emitToSocket(socketId, 'run:over', { sessionId, ...this.ends.get(sessionId) });
  }

  private noteEnd(sessionId: string, ended: 'well' | 'stopped' | 'failed', steered?: readonly SteerUpdate[]): void {
    this.ends.delete(sessionId); // the latest last, so the oldest is the first to go
    this.ends.set(sessionId, { ended, ...(steered?.length ? { steered } : {}) });
    if (this.ends.size > 50) this.ends.delete(this.ends.keys().next().value!);
  }

  /** The run has begun: it is told what was said while it was getting ready. */
  private hearOut(sessionId: string): void {
    const early = this.saidEarly.get(sessionId) ?? [];
    this.saidEarly.delete(sessionId);
    for (const said of early) this.steerSessions(said, true);
  }

  private recordSessionTask(sessionId: string, taskId: string, folder: string): void {
    this.notBegun.delete(sessionId);
    this.changes.began(sessionId, taskId, folder);
    const list = this.sessionTaskIds.get(sessionId) ?? [];
    list.push(taskId);
    this.sessionTaskIds.set(sessionId, list);
  }

  /**
   * Approval bridge: cascade calls this when a dangerous tool escalates to the
   * user. The request itself was already pushed to the client via the
   * `permission:user-required` forward; here we just park a resolver keyed by
   * the request id and wait for the client's `permission:decision` (handled in
   * onApprovalResponse). Never auto-approves — an unanswered request stays
   * pending until the client answers, the run ends, or the escalator's own
   * timeout denies it.
   */
  private makeApprovalCallback(sessionId: string, socketId?: string) {
    return (request: import('../types.js').ApprovalRequest, signal?: AbortSignal) => new Promise<{ approved: boolean; always: boolean }>((resolve) => {
      const finish = (answer: { approved: boolean; always: boolean }) => {
        signal?.removeEventListener('abort', withdraw);
        resolve(answer);
        this.emitToSessionClients(socketId, sessionId, 'permission:closed', { sessionId, requestId: request.id });
      };
      const withdraw = () => {
        if (this.pendingApprovals.get(request.id)?.resolve !== finish) return;
        this.pendingApprovals.delete(request.id);
        finish({ approved: false, always: false });
      };
      this.pendingApprovals.set(request.id, { resolve: finish, sessionId });
      if (signal?.aborted) withdraw();
      else signal?.addEventListener('abort', withdraw, { once: true });
    });
  }

  /**
   * Execute one scheduled task firing. Runs headless (like `cascade run -p`):
   * tool approvals are auto-granted since nobody may be watching when the cron
   * fires — the Schedules UI states this. Events broadcast to every connected
   * client so an open desktop sees the run appear live.
   */
  private async runScheduledTask(task: ScheduledTask): Promise<void> {
    const sessionId = randomUUID();
    const prompt = task.prompt;
    const title = this.persistRunStart(sessionId, `[${task.name}] ${prompt}`);
    // It belongs to the folder it was made in, which need not be the open one: with that one's settings
    // its files could go to a provider the user never chose for them. Read now, so a save since counts.
    const folder = task.workspacePath ?? this.workspacePath;
    const elsewhere = path.resolve(folder) === path.resolve(this.workspacePath) ? null : new ConfigManager(folder);
    try {
      await elsewhere?.load({ activateProxy: false, refuseHeld: true });
      // The proxy is one for the whole process, the open folder's.
      if (elsewhere && !sameProxy(elsewhere.getConfig(), this.config)) {
        elsewhere.getStore().close();
        throw new Error(`“${task.name}” did not run: ${folder} has proxy settings of its own, and another folder is open. Open that one for it to run.`);
      }
    } catch (err) {
      this.persistRunEnd(sessionId, title, prompt, undefined, 'FAILED');
      this.socket.broadcast('session:error', { sessionId, error: err instanceof Error ? err.message : String(err) });
      throw err;
    }
    const cascade = elsewhere ? this.cascadeFor(elsewhere.getConfig(), folder, sessionId, elsewhere.getStore()) : this.cascadeFor(this.config, folder, sessionId);
    // Said out loud rather than left to the absence of a setBrowserController
    // call below. A scheduled run auto-approves every tool (see the
    // approvalCallback further down) because there is nobody to ask, and that
    // is disqualifying for anything whose safety rests on a person watching.
    cascade.setUnattended(true);
    this.activeSessions.set(sessionId, cascade);

    cascade.on('tier:status', (e: unknown) => {
      this.socket.broadcast('tier:status', { sessionId, ...(e as object) });
    });
    cascade.on('tier:thinking', (e: unknown) => {
      this.socket.broadcast('tier:thinking', { sessionId, ...(e as object) });
    });
    cascade.on('peer:message', (e: unknown) => {
      this.socket.emitPeerMessage(peerEventForSession(sessionId, e));
    });
    // See the socket run handler: recorded at start so a failed run is still
    // nameable by the cleanup that runs after it.
    cascade.on('run:started', (e: unknown) => {
      const id = (e as { taskId?: string }).taskId;
      if (id) this.recordSessionTask(sessionId, id, folder);
    });

    try {
      await this.undoing;
      const result = await cascade.run({
        prompt,
        sessionId,
        identityId: task.identityId,
        interactiveApprovals: false,
        approvalCallback: async () => ({ approved: true, always: false }),
      });
      this.persistRunEnd(sessionId, title, prompt, result.output, 'COMPLETED', result);
      this.captureWhy(sessionId, cascade, result);
      this.socket.broadcast('session:complete', { sessionId, result });
      // A scheduled run is not copied to the cloud as a chat (as before), but
      // what it spent counts in the account's report.
      void this.emitRunAccounting((e, p) => this.socket.broadcast(e, p), sessionId, cascade,
        { prompt, output: result.output ?? '', outcome: 'answered', durationMs: result.durationMs, copyTurn: false });
      this.socket.broadcast('cost:update', {
        sessionId,
        totalTokens: result.usage.totalTokens,
        totalCostUsd: result.usage.estimatedCostUsd,
        costUnknown: result.usage.costUnknown === true,
      });
      this.throttledBroadcast('workspace');
    } catch (err) {
      this.persistRunEnd(sessionId, title, prompt, undefined, 'FAILED', undefined, cascade.filesOfRun?.());
      this.captureWhy(sessionId, cascade);
      this.socket.broadcast('session:error', {
        sessionId,
        error: err instanceof Error ? err.message : String(err),
      });
      void this.emitRunAccounting((e, p) => this.socket.broadcast(e, p), sessionId, cascade,
        { prompt, output: '', outcome: 'failed', durationMs: 0, copyTurn: false });
      throw err;
    } finally {
      this.activeSessions.delete(sessionId);
      elsewhere?.getStore().close();
    }
  }

  /**
   * Is anyone able to answer for this session right now?
   *
   * The originating socket first — that connection is definitely watching this
   * run — then the session room, which is where a client lands after a
   * reconnect issues it a new socket id.
   */
  private hasResponder(sessionId: string, socketId?: string): boolean {
    if (socketId && this.socket.hasSocket(socketId)) return true;
    return this.socket.roomSize(`session:${sessionId}`) > 0;
  }

  /**
   * Send a run event to whoever is watching this session.
   *
   * That is the window that began it, wherever it looks now, and every window
   * that has the session open: one of those was told the run is going on
   * (showRun), and has to hear that it is over. Under a new socket id after a
   * reconnect, the first is one of the others. All in one emit, which reaches
   * a client once however many of these it is in, so none sees a token twice.
   */
  private emitToSessionClients(socketId: string | undefined, sessionId: string, event: string, data: unknown): void {
    this.socket.broadcastToRoom([`session:${sessionId}`, ...(socketId ? [socketId] : [])], event, data);
  }

  /**
   * Raise an escalation prompt, and make sure it can still be answered.
   *
   * Held in `pendingEscalations` — keyed by requestId, because a Complex wave
   * dispatches sections concurrently and two can be parked at once — so a
   * client that joins late (or rejoins after a reconnect) gets every waiting
   * prompt replayed. Keying by session would drop the first of a pair: its
   * grace timer would be cleared by the second, leaving it parked for the full
   * timeout with nobody able to answer it. If nobody is reachable at all, the gate is
   * settled as `skip` after a short grace period rather than parked for the
   * full timeout: that matches the SDK's policy when no listener exists, and
   * five minutes of a held run is a real cost for a REST caller who has already
   * hung up. The grace period exists so an ordinary two-second reconnect is not
   * mistaken for an absent user.
   */
  private raiseEscalation(sessionId: string, socketId: string | undefined, event: Record<string, unknown>): void {
    const requestId = typeof event.requestId === 'string' && event.requestId ? event.requestId : randomUUID();
    const payload = { sessionId, ...event };
    const entry: PendingEscalationEntry = { payload, sessionId, requestId, raisedAt: Date.now() };
    this.pendingEscalations.set(requestId, entry);

    if (this.hasResponder(sessionId, socketId)) {
      this.emitToSessionClients(socketId, sessionId, 'escalation:decision-required', payload);
      return;
    }
    entry.graceTimer = setTimeout(() => {
      if (this.pendingEscalations.get(requestId) !== entry) return;
      if (this.hasResponder(sessionId, socketId)) return; // replayed on join
      this.pendingEscalations.delete(requestId);
      // `automatic: true` — nobody was there to answer, so this is the host
      // settling the gate on nobody's behalf, not a person's decision (see
      // resolveEscalation and EscalationDecision.automatic).
      this.activeSessions.get(sessionId)?.resolveEscalation('skip', 'No client was connected to answer.', requestId, true);
    }, ORPHANED_ESCALATION_GRACE_MS);
  }

  /**
   * Replay EVERY parked prompt to a client that just subscribed to the session.
   *
   * Plural because a Complex run dispatches sections concurrently, so a wave can
   * leave more than one waiting at the same time — the same reason the SDK keys
   * its gates and the clients queue theirs.
   *
   * `timeoutMs` is recomputed as the time actually LEFT, because the SDK's timer
   * has been running since the prompt was raised. Sent verbatim, a client
   * reconnecting four minutes in would show a fresh five-minute countdown and
   * then watch the section fail with four of those minutes still on the clock.
   * A remaining duration is used rather than an absolute deadline so the two
   * sides never have to agree on a wall clock.
   */
  private replayEscalations(sessionId: string, socketId: string): void {
    for (const entry of this.pendingEscalations.values()) {
      if (entry.sessionId !== sessionId) continue;
      if (entry.graceTimer) { clearTimeout(entry.graceTimer); entry.graceTimer = undefined; }
      const originalTimeout = typeof entry.payload.timeoutMs === 'number' ? entry.payload.timeoutMs : 0;
      const remaining = Math.max(0, originalTimeout - (Date.now() - entry.raisedAt));
      this.socket.emitToSocket(socketId, 'escalation:decision-required', { ...entry.payload, timeoutMs: remaining });
    }
  }

  /** Forget ONE parked prompt — the one that was answered or timed out. */
  private clearPendingEscalation(requestId: string): void {
    const entry = this.pendingEscalations.get(requestId);
    if (!entry) return;
    if (entry.graceTimer) clearTimeout(entry.graceTimer);
    this.pendingEscalations.delete(requestId);
  }

  /**
   * Forget the session's OLDEST prompt — for a client that answered without a
   * requestId, which is exactly the gate `resolveEscalation` will settle.
   * Insertion order makes `values()` oldest-first.
   */
  private clearOldestSessionEscalation(sessionId: string): void {
    for (const [id, entry] of this.pendingEscalations) {
      if (entry.sessionId !== sessionId) continue;
      if (entry.graceTimer) clearTimeout(entry.graceTimer);
      this.pendingEscalations.delete(id);
      return;
    }
  }

  /** Forget every prompt a session was parked on (run ended, or halted). */
  private clearSessionEscalations(sessionId: string): void {
    for (const [id, entry] of this.pendingEscalations) {
      if (entry.sessionId !== sessionId) continue;
      if (entry.graceTimer) clearTimeout(entry.graceTimer);
      this.pendingEscalations.delete(id);
    }
  }

  /** Deny + clear any approvals still pending for a session (run end / abort). */
  private denyPendingApprovals(sessionId: string): void {
    for (const [id, pending] of this.pendingApprovals) {
      if (pending.sessionId === sessionId) {
        this.pendingApprovals.delete(id);
        pending.resolve({ approved: false, always: false });
      }
    }
  }

  private persistRuntimeRow(sessionId: string, title: string, status: 'ACTIVE' | 'COMPLETED' | 'FAILED', latestPrompt?: string): void {
    const now = new Date().toISOString();
    const row: RuntimeSession = { sessionId, title, workspacePath: this.workspacePath, status, startedAt: now, updatedAt: now, latestPrompt, isGlobal: false };
    try { this.store.upsertRuntimeSession(row); } catch (err) { console.warn('[dashboard] runtime upsert failed:', err); }
    try { this.getGlobalStore().upsertRuntimeSession({ ...row, isGlobal: true }); } catch { /* global store unavailable */ }
    this.throttledBroadcast('workspace');
  }

  /**
   * Continuing an existing session: the Cascade orchestrator is per-run and
   * stateless across runs, so prepend a compact transcript of the stored
   * conversation to the new prompt. Called BEFORE persistRunStart so the new
   * prompt isn't duplicated into its own context.
   */
  /**
   * What a run gets from files: the new message's, and on a continued chat the ones
   * earlier messages carried too, so a follow-up about them (or a chat handed over
   * with them) still has them. Earlier documents all go in as text; of earlier
   * images, the latest few, which bounds what a long chat costs.
   */
  private runFiles(continuedSessionId: string | null, attachmentIds: string[]): ReturnType<typeof filesForRun> {
    const earlier: Array<NonNullable<ReturnType<MemoryStore['getAttachment']>>> = [];
    if (continuedSessionId) {
      const refs = this.store.getSessionMessages(continuedSessionId).flatMap((m) => m.attachments ?? []);
      const images = refs.filter((r) => r.kind === 'image').slice(-RUN_FILE_LIMITS.earlierImages);
      for (const r of refs) {
        if (r.kind === 'image' && !images.includes(r)) continue;
        const file = this.store.getAttachment(r.id);
        if (file) earlier.push(file);
      }
    }
    return filesForRun([...earlier, ...this.store.getUnclaimedAttachments(attachmentIds)]);
  }

  private buildContinuationPrompt(sessionId: string, prompt: string): string {
    try {
      const history = this.store.getSessionMessages(sessionId);
      if (history.length === 0) return prompt;
      const lines = history.slice(-10).map((m) => {
        const text = typeof m.content === 'string' ? m.content : JSON.stringify(m.content);
        return `${m.role === 'user' ? 'User' : 'Assistant'}: ${text.slice(0, 2000)}`;
      });
      return `Conversation so far (for context):\n${lines.join('\n')}\n\nUser's new message:\n${prompt}`;
    } catch {
      return prompt;
    }
  }

  private throttledBroadcast(scope: 'workspace' | 'global'): void {
    if (this.broadcastTimer) return;
    this.broadcastTimer = setTimeout(() => {
      this.broadcastRuntime(scope);
      this.broadcastTimer = null;
    }, 500);
  }

  private broadcastRuntime(scope: 'workspace' | 'global'): void {
    if (scope === 'global') {
      const globalStore = this.getGlobalStore();
      try {
        // Broadcast only session list (summary) to everyone
        this.socket.broadcast('runtime:update', {
          scope,
          source: 'dashboard/server',
          fetchedAt: new Date().toISOString(),
          sessions: globalStore.listRuntimeSessions(100),
          nodes: [], // No nodes in summary
          logs: [],  // No logs in summary
        });
      } catch (err) {
        console.error('Failed to broadcast global runtime:', err);
      }
      return;
    }

    // Workspace scope
    const sessions = this.store.listRuntimeSessions(100);
    this.socket.broadcast('runtime:update', {
      scope,
      source: 'dashboard/server',
      fetchedAt: new Date().toISOString(),
      sessions,
      nodes: [],
      logs: [],
    });

    // Broadcast details to active session rooms
    for (const session of sessions) {
      if (session.status === 'ACTIVE') {
        this.broadcastSessionDetails(session.sessionId);
      }
    }
  }

  private broadcastSessionDetails(sessionId: string): void {
    try {
      const nodes = this.store.listRuntimeNodes(sessionId, 500);
      const logs = this.store.listRuntimeNodeLogs(sessionId, undefined, 100);
      this.socket.broadcastToRoom(`session:${sessionId}`, 'session:details', {
        sessionId,
        nodes,
        logs,
        updatedAt: new Date().toISOString(),
      });
    } catch (err) {
      console.error(`Failed to broadcast details for session ${sessionId}:`, err);
    }
  }

  watchRuntimeChanges(): void {
    const workspaceDbPath = statePath(this.workspacePath, STATE.memoryDb);
    const globalDbPath = path.join(os.homedir(), GLOBAL_CONFIG_DIR, GLOBAL_RUNTIME_DB_FILE);
    const watchPaths = [workspaceDbPath, globalDbPath].filter((p, index, arr) => arr.indexOf(p) === index);

    for (const watchPath of watchPaths) {
      if (!fs.existsSync(watchPath)) continue;
      // Increase interval to 3s and use throttled broadcast
      fs.watchFile(watchPath, { interval: 3000 }, () => {
        this.throttledBroadcast(watchPath === globalDbPath ? 'global' : 'workspace');
      });
    }
  }

  public refreshRuntime(scope: 'workspace' | 'global' = 'workspace'): void {
    this.broadcastRuntime(scope);
  }

  private setupMiddleware(): void {
    // An import bundle carries its chats' files, so it gets a larger allowance of its own.
    const importJson = express.json({ limit: '200mb' });
    const defaultJson = express.json({ limit: '10mb' });
    this.app.use((req, res, next) => (req.path === '/api/import' || req.path === '/api/import/' ? importJson : defaultJson)(req, res, next));
    this.app.use(express.urlencoded({ extended: true }));

    // CORS for dev
    this.app.use((_req, res, next) => {
      if (!this.config.dashboard.auth) {
        res.header('Access-Control-Allow-Origin', '*');
      }
      res.header('Access-Control-Allow-Headers', 'Authorization, Content-Type');
      res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
      next();
    });
  }

  private setupRoutes(): void {
    const authRequired = this.config.dashboard.auth;
    const auth = authMiddleware(this.dashboardSecret, authRequired);
    const passwordHash = authRequired ? this.resolvePasswordHash() : null;

    // Brute-force protection: 5 attempts / 15 min per IP.
    const loginLimiter = rateLimit({
      windowMs: 15 * 60 * 1000,
      limit: 5,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      message: { error: 'Too many login attempts. Try again in 15 minutes.' },
    });

    // General API limiter: 60 req/min per IP on all /api routes.
    const apiLimiter = rateLimit({
      windowMs: 60 * 1000,
      limit: 60,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      message: { error: 'Too many requests. Slow down.' },
    });
    this.app.use('/api', apiLimiter);

    // Stricter limiter for mutation/execution endpoints: 10 req/min per IP.
    const mutationLimiter = rateLimit({
      windowMs: 60 * 1000,
      limit: 10,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      message: { error: 'Too many requests on this endpoint.' },
    });
    /** Files are gone through one by one, each kept or undone: that is quickly more than ten a minute. */
    const reviewLimiter = rateLimit({ windowMs: 60 * 1000, limit: 240, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'Too many requests on this endpoint.' } });

    // ── Auth ────────────────────────────────────
    this.app.post('/api/auth/login', loginLimiter, (req: Request, res: Response) => {
      const { username, password } = (req.body ?? {}) as { username?: string; password?: string };
      if (!authRequired) {
        const token = createToken(
          { id: username ?? 'anonymous', username: username ?? 'anonymous', role: 'admin' },
          this.dashboardSecret,
        );
        res.json({ token });
        return;
      }
      if (!passwordHash) {
        res.status(503).json({
          error: 'Dashboard password is not configured. Set CASCADE_DASHBOARD_PASSWORD (or CASCADE_DASHBOARD_PASSWORD_HASH) or disable dashboard auth.',
        });
        return;
      }
      if (typeof password !== 'string' || typeof username !== 'string') {
        res.status(400).json({ error: 'username and password are required' });
        return;
      }
      // bcrypt.compareSync is constant-time; we additionally gate on a
      // timingSafeEqual over the stringified result to preserve the same
      // response timing for both branches.
      const ok = bcrypt.compareSync(password, passwordHash);
      const truthy = Buffer.from('1');
      const falsy = Buffer.from('0');
      const probe = ok ? truthy : falsy;
      const authorized = timingSafeEqual(probe, truthy);
      if (authorized) {
        const token = createToken(
          { id: username, username, role: 'admin' },
          this.dashboardSecret,
        );
        res.json({ token });
      } else {
        res.status(401).json({ error: 'Invalid credentials' });
      }
    });

    // ── Commands ────────────────────────────────────
    this.app.post('/api/force-halt', auth, mutationLimiter, (req: Request, res: Response) => {
      const body = req.body as Record<string, unknown>;
      const sessionId = typeof body['sessionId'] === 'string' ? body['sessionId'] : undefined;
      const nodeId = typeof body['nodeId'] === 'string' ? body['nodeId'] : undefined;
      const payload = { sessionId, nodeId, requestedAt: new Date().toISOString() };
      this.socket.broadcast('session:halt', payload);
      if (sessionId) this.socket.broadcastToRoom(`session:${sessionId}`, 'session:halt', payload);
      res.json({ success: true, ...payload });
    });

    // Tool approval is answered over the socket (`permission:decision` →
    // onApprovalResponse), which actually resolves the blocked run. The old
    // POST /api/approve only broadcast a `session:approve` event nothing
    // consumed, so it was removed to avoid implying a working REST path.

    this.app.post('/api/inject', auth, mutationLimiter, (req: Request, res: Response) => {
      const body = req.body as Record<string, unknown>;
      const message = typeof body['message'] === 'string' ? body['message'] : undefined;
      const sessionId = typeof body['sessionId'] === 'string' ? body['sessionId'] : undefined;
      const nodeId = typeof body['nodeId'] === 'string' ? body['nodeId'] : undefined;
      if (!message) {
        res.status(400).json({ error: 'message is required and must be a string' });
        return;
      }
      // A change to the run of that session (or of every one going, when none is given).
      const steered = this.steerSessions({ message, sessionId, nodeId, as: 'change' });
      const payload = { sessionId, nodeId, message, steered, requestedAt: new Date().toISOString() };
      this.socket.broadcast('session:message-injected', payload);
      if (sessionId) this.socket.broadcastToRoom(`session:${sessionId}`, 'session:message-injected', payload);
      res.json({ success: true, ...payload });
    });
    
    // ── Sessions ────────────────────────────────
    this.app.get('/api/sessions', auth, (_req, res) => {
      const sessions = this.store.listSessions();
      res.json(sessions);
    });

    this.app.get('/api/sessions/:id', auth, (req, res) => {
      const id = req.params.id as string;
      const session = this.store.getSession(id);
      if (!session) { res.status(404).json({ error: 'Not found' }); return; }
      res.json(session);
    });

    this.app.delete('/api/sessions/:id', auth, (req, res) => {
      const sessionId = req.params.id as string;
      this.changes.keep(sessionId);
      this.store.deleteSession(sessionId);
      this.store.deleteRuntimeSession(sessionId);
      dropSandboxFolder(sessionId);

      const globalDbPath = path.join(os.homedir(), GLOBAL_CONFIG_DIR, GLOBAL_RUNTIME_DB_FILE);
      const globalStore = new MemoryStore(globalDbPath);
      try {
        globalStore.deleteRuntimeSession(sessionId);
      } finally {
        globalStore.close();
      }

      this.socket.broadcast('session:deleted', { sessionId });
      this.socket.broadcast('runtime:refresh', { scope: 'workspace' });
      this.socket.broadcast('runtime:refresh', { scope: 'global' });
      res.json({ ok: true });
    });

    // ── Export / Import ─────────────────────────
    // Chats (sessions + messages) as a portable plaintext-JSON bundle, with
    // optional "memories" (world-state knowledge + identities). Import never
    // overwrites: sessions get fresh ids, facts merge newer-wins, identities
    // dedupe by name. API keys/config are never part of a bundle.
    this.app.get('/api/export', auth, (req: Request, res: Response) => {
      try {
        const sessionsParam = typeof req.query['sessions'] === 'string' ? req.query['sessions'] : 'all';
        const includeMemories = req.query['memories'] === '1' || req.query['memories'] === 'true';
        const ids = sessionsParam === 'all' ? undefined : sessionsParam.split(',').map((s) => s.trim()).filter(Boolean);
        const bundle: Record<string, unknown> = {
          format: 'cascade-export@1',
          exportedAt: new Date().toISOString(),
          sessions: this.store.exportSessions(ids),
        };
        if (includeMemories) {
          const ws = new WorldStateDB(this.workspacePath);
          try {
            bundle['memories'] = { ...ws.exportKnowledge(), identities: this.folderStore.listIdentities() };
          } finally {
            ws.close();
          }
        }
        res.json(bundle);
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
      }
    });

    // A file for a message about to be sent (or imported): uploaded first, then
    // its id goes with the message. Within the app-wide 10mb body limit.
    // Files come several at a time (a message's ten, a handed-over chat's), so they
    // get their own allowance rather than the 10-a-minute one for runs.
    const attachmentLimiter = rateLimit({ windowMs: 60 * 1000, limit: 120, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'Too many files at once. Slow down.' } });
    this.app.post('/api/attachments', attachmentLimiter, auth, (req: Request, res: Response) => {
      const parsed = parseNewAttachment(req.body);
      if ('error' in parsed) { res.status(400).json({ error: parsed.error }); return; }
      res.json(this.store.addAttachment(parsed));
    });

    // Files waiting in a session's draft (a chat handed over to send here): kept with it.
    this.app.post('/api/attachments/hold', attachmentLimiter, auth, (req: Request, res: Response) => {
      const body = (req.body ?? {}) as { sessionId?: unknown; ids?: unknown };
      if (typeof body.sessionId !== 'string' || !body.sessionId || body.sessionId.length > 128) { res.status(400).json({ error: 'sessionId is required' }); return; }
      if (!this.store.getSession(body.sessionId)) { res.status(404).json({ error: 'No such session' }); return; }
      res.json({ held: this.store.holdAttachments(body.sessionId, attachmentIdsFrom(body.ids)) });
    });

    // A message's file, to show it: an image's bytes, or a document's text.
    this.app.get('/api/attachments/:id', attachmentLimiter, auth, (req: Request, res: Response) => {
      const file = this.store.getAttachment(req.params.id as string);
      if (!file) { res.status(404).json({ error: 'Not found' }); return; }
      if (file.kind === 'image') {
        res.type(file.mime).set('Cache-Control', 'private, max-age=86400').send(Buffer.from(file.data, 'base64'));
        return;
      }
      res.json({ filename: file.filename, text: file.data });
    });

    // Body size: 200mb for this route alone (see setupMiddleware), for chats' files.
    this.app.post('/api/import', auth, mutationLimiter, (req: Request, res: Response) => {
      try {
        const bundle = req.body as {
          format?: string;
          sessions?: Parameters<MemoryStore['importSessions']>[0];
          memories?: {
            facts?: Array<{ entity?: string; relation?: string; value?: string; sourceWorker?: string; timestamp?: string }>;
            worldLog?: Array<{ workerId?: string; summary?: string; timestamp?: string }>;
            identities?: Parameters<MemoryStore['importIdentities']>[0];
          };
        };
        if (!bundle || bundle.format !== 'cascade-export@1') {
          res.status(400).json({ error: 'Not a cascade-export@1 bundle.' });
          return;
        }
        const importedSessions = Array.isArray(bundle.sessions) ? this.store.importSessions(bundle.sessions) : [];
        // Mirror into the runtime list so the sidebar shows them immediately.
        for (const s of importedSessions) this.persistRuntimeRow(s.id, s.title, 'COMPLETED');

        let facts = 0;
        let logEntries = 0;
        let identities = 0;
        if (bundle.memories) {
          const ws = new WorldStateDB(this.workspacePath);
          try {
            const counts = ws.importKnowledge(bundle.memories);
            facts = counts.facts;
            logEntries = counts.logEntries;
          } finally {
            ws.close();
          }
          if (Array.isArray(bundle.memories.identities)) {
            identities = this.folderStore.importIdentities(bundle.memories.identities);
          }
        }
        this.socket.broadcast('runtime:refresh', { scope: 'workspace' });
        res.json({ ok: true, imported: { sessions: importedSessions.length, facts, logEntries, identities }, sessions: importedSessions });
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
      }
    });

    // Puts back every file this chat's runs changed (changes.ts).
    this.app.post('/api/sessions/:id/rollback', auth, reviewLimiter, async (req: Request, res: Response) => {
      const sessionId = req.params.id as string;
      const undone = await this.aloneWithFiles(() => this.changes.undo(sessionId, { force: (req.body as { force?: unknown } | undefined)?.force === true }));
      if (!undone) { res.status(409).json({ error: BUSY_FILES, message: BUSY_FILES }); return; }
      const { restored, failed, edited } = undone;
      const left = [
        ...(edited.length ? [`Left, as you may have changed ${edited.length === 1 ? 'it' : 'them'} since: ${edited.map((f) => path.basename(f)).join(', ')}.`] : []),
        ...(failed.length ? [`Could not be put back: ${failed.map((f) => path.basename(f)).join(', ')}.`] : []),
      ];
      res.json({ ok: true, restored, failed, edited, message: [`${restored || 'No'} file${restored === 1 ? '' : 's'} put back.`, ...left].join(' ') });
    });

    this.app.delete('/api/sessions', auth, (req: Request, res: Response) => {
      const body = req.body as { ids?: string[] } | undefined;
      if (body?.ids && Array.isArray(body.ids) && body.ids.length > 0) {
        this.deleteChats(body.ids);
        res.json({ ok: true, deleted: body.ids.length });
      } else if (Number(req.headers['content-length'] ?? 0) > 0 || req.headers['transfer-encoding']) {
        // It says something, but not which: a list that is empty, or one that did not arrive as JSON. Never taken for "all".
        res.status(400).json({ error: 'No chats were named, so none was deleted.' });
        return;
      } else {
        this.store.deleteAllSessions();
        dropSandboxFolder();
        res.json({ ok: true });
      }
      this.socket.broadcast('runtime:refresh', { scope: 'workspace' });
      this.socket.broadcast('runtime:refresh', { scope: 'global' });
    });

    // A project: the chats of one folder, all of them. The folder itself is not touched.
    this.app.delete('/api/projects', auth, (req: Request, res: Response) => {
      const folder = (req.body as { folder?: unknown } | undefined)?.folder;
      if (typeof folder !== 'string') { res.status(400).json({ error: 'No project was named, so nothing was deleted.' }); return; }
      let ids: string[] | null;
      try { ids = this.deleteProject(folder); } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
        return;
      }
      if (!ids) { res.status(409).json({ error: 'busy' }); return; }
      res.json({ ok: true, ids });
      this.socket.broadcast('runtime:refresh', { scope: 'workspace' });
      this.socket.broadcast('runtime:refresh', { scope: 'global' });
    });

    this.app.delete('/api/runtime', auth, (_req, res) => {
      this.store.deleteAllRuntimeNodes();
      const globalDbPath = path.join(os.homedir(), GLOBAL_CONFIG_DIR, GLOBAL_RUNTIME_DB_FILE);
      const globalStore = new MemoryStore(globalDbPath);
      try {
        globalStore.deleteAllRuntimeNodes();
      } finally {
        globalStore.close();
      }
      this.socket.broadcast('runtime:refresh', { scope: 'workspace' });
      this.socket.broadcast('runtime:refresh', { scope: 'global' });
      res.json({ ok: true });
    });

    // ── Identities ──────────────────────────────
    this.app.get('/api/identities', auth, (_req, res) => {
      res.json(this.folderStore.listIdentities());
    });

    this.app.post('/api/identities', auth, (req: Request, res: Response) => {
      const body = req.body as Partial<Identity> & { setDefault?: boolean };
      if (!body.name) { res.status(400).json({ error: 'name is required' }); return; }
      if (body.setDefault) {
        const existing = this.folderStore.getDefaultIdentity();
        if (existing) this.folderStore.updateIdentity(existing.id, { isDefault: false });
      }
      const id = randomUUID();
      const identity: Identity = {
        id,
        name: body.name,
        description: body.description,
        systemPrompt: body.systemPrompt,
        isDefault: body.setDefault ?? false,
        createdAt: new Date().toISOString(),
      };
      this.folderStore.createIdentity(identity);
      res.json(identity);
    });

    this.app.put('/api/identities/:id', auth, (req: Request, res: Response) => {
      const identityId = req.params.id as string;
      const body = req.body as Partial<Identity> & { setDefault?: boolean };
      if (body.setDefault) {
        const existing = this.folderStore.getDefaultIdentity();
        if (existing && existing.id !== identityId) this.folderStore.updateIdentity(existing.id, { isDefault: false });
        body.isDefault = true;
      }
      this.folderStore.updateIdentity(identityId, body);
      res.json({ ok: true });
    });

    this.app.delete('/api/identities/:id', auth, (req: Request, res: Response) => {
      this.folderStore.deleteIdentity(req.params.id as string);
      res.json({ ok: true });
    });

    // ── Audit log ───────────────────────────────
    // NOTE: registered before /api/audit/:sessionId so "verify" isn't
    // swallowed by the param route.
    this.app.get('/api/audit/verify', auth, async (_req, res) => {
      try {
        const { AuditLogger } = await import('../core/audit/audit-logger.js');
        const logger = new AuditLogger(this.workspacePath);
        try {
          res.json(logger.verifyChain());
        } finally {
          logger.close();
        }
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
      }
    });

    this.app.get('/api/audit/:sessionId', auth, (req, res) => {
      const log = this.store.getAuditLog(req.params.sessionId as string);
      res.json(log);
    });

    this.app.get('/api/config', auth, (_req, res) => {
      const safe = redactProviderSecrets(this.config);
      res.json(safe);
    });

    this.app.put('/api/config', auth, async (req: Request, res: Response) => {
      const body = req.body as Record<string, unknown>;
      // Validate shape before mutating in-memory config
      if (body['tierLimits'] !== undefined && (typeof body['tierLimits'] !== 'object' || Array.isArray(body['tierLimits']))) {
        res.status(400).json({ error: 'tierLimits must be an object' });
        return;
      }
      if (body['budget'] !== undefined && (typeof body['budget'] !== 'object' || Array.isArray(body['budget']))) {
        res.status(400).json({ error: 'budget must be an object' });
        return;
      }
      if (body['tierLimits']) this.config.tierLimits = { ...this.config.tierLimits, ...(body['tierLimits'] as TierLimits) };
      if (body['budget'])     this.config.budget     = { ...this.config.budget,     ...(body['budget'] as BudgetConfig) };
      // Persist to the project's config atomically (write temp + rename)
      try {
        const configPath = statePath(this.workspacePath, STATE.config);
        fs.mkdirSync(path.dirname(configPath), { recursive: true });
        const existing = fs.existsSync(configPath) ? JSON.parse(fs.readFileSync(configPath, 'utf-8')) : {};
        const updated = { ...existing, tierLimits: this.config.tierLimits, budget: this.config.budget };
        const tmp = configPath + '.tmp';
        fs.writeFileSync(tmp, JSON.stringify(updated, null, 2), 'utf-8');
        fs.renameSync(tmp, configPath);
        res.json({ ok: true });
      } catch (err) {
        res.status(500).json({ error: `Failed to save config: ${err instanceof Error ? err.message : String(err)}` });
      }
    });

    // ── Log History ─────────────────────────────
    this.app.get('/api/runtime/logs/:sessionId', auth, (req: Request, res: Response) => {
      const sessionId = req.params['sessionId'] as string;
      const before = req.query['before'] as string | undefined;
      const limitStr = req.query['limit'] as string | undefined;
      const logs = this.store.listRuntimeNodeLogs(
        sessionId,
        before,
        parseInt(limitStr || '100', 10),
      );
      res.json(logs);
    });

    // ── Stats ───────────────────────────────────
    this.app.get('/api/stats', auth, (_req, res) => {
      const sessions = this.store.listSessions(undefined, 1000);
      res.json({
        totalSessions: sessions.length,
        totalMessages: sessions.reduce((acc, s) => acc + s.metadata.taskCount, 0),
        totalCostUsd: sessions.reduce((acc, s) => acc + s.metadata.totalCostUsd, 0),
      });
    });

    // ── Runtime ──────────────────────────────────
    this.app.get('/api/runtime', auth, (req, res) => {
      const scope = (req.query['scope'] as string | undefined) ?? 'workspace';
      if (scope === 'global') {
        const globalDbPath = path.join(os.homedir(), GLOBAL_CONFIG_DIR, GLOBAL_RUNTIME_DB_FILE);
        const globalStore = new MemoryStore(globalDbPath);
        try {
          res.json({
            scope,
            sessions: globalStore.listRuntimeSessions(200),
            nodes: globalStore.listRuntimeNodes(undefined, 1000),
            logs: globalStore.listRuntimeNodeLogs(undefined, undefined, 500),
          });
        } finally {
          globalStore.close();
        }
        return;
      }
      res.json({
        scope: 'workspace',
        sessions: this.store.listRuntimeSessions(200),
        nodes: this.store.listRuntimeNodes(undefined, 1000),
        logs: this.store.listRuntimeNodeLogs(undefined, undefined, 500),
      });
    });

    // ── Remote Run ──────────────────────────────
    this.app.post('/api/run', auth, mutationLimiter, (req: Request, res: Response) => {
      const body = req.body as { prompt?: string; identityId?: string; sessionId?: string; attachmentIds?: unknown };
      if (!body.prompt || typeof body.prompt !== 'string') {
        res.status(400).json({ error: 'prompt is required' });
        return;
      }

      const requestedSessionId = typeof body.sessionId === 'string' && body.sessionId.trim() ? body.sessionId.trim() : undefined;
      const sessionId = requestedSessionId ?? randomUUID();
      if (this.progress.get(sessionId)?.completeAutonomous) { res.status(409).json({ error: BUSY_FILES }); return; }
      res.json({ sessionId, status: 'ACTIVE' });

      const prompt = body.prompt;
      const attachmentIds = attachmentIdsFrom(body.attachmentIds);
      const files = this.runFiles(requestedSessionId ? sessionId : null, attachmentIds);
      const runPrompt = withDocuments(requestedSessionId ? this.buildContinuationPrompt(sessionId, prompt) : prompt, files.documents);
      const title = this.persistRunStart(sessionId, prompt, attachmentIds);

      void (async () => {
        const folder = this.workspacePath;
        const cascade = this.cascadeFor(this.config, folder, sessionId);
        this.activeSessions.set(sessionId, cascade);
        this.saidEarly.set(sessionId, []);
      this.dropMissed(sessionId);
        const progress = new RunProgress();
        this.progress.set(sessionId, progress);
        for (const event of ['stream:token', 'stream:replace', 'tier:status', 'tier:thinking']) cascade.on(event, (e: Record<string, unknown>) => progress.take(event, e));
        if (this.currentPageProvider) cascade.setCurrentPageProvider(this.currentPageProvider);
        if (this.browserController) cascade.setBrowserController(this.browserController, this.browserActorRelease);

        cascade.on('stream:token', (e: { text: string; tierId: string; primary?: boolean }) => {
          this.socket.broadcastToRoom(`session:${sessionId}`, 'stream:token', { sessionId, tierId: e.tierId, text: e.text, primary: e.primary });
        });
        cascade.on('stream:replace', (e: { text: string; tierId: string; primary?: boolean }) => {
          this.socket.broadcastToRoom(`session:${sessionId}`, 'stream:replace', { sessionId, tierId: e.tierId, text: e.text, primary: e.primary });
        });
        cascade.on('tier:status', (e: unknown) => {
          this.socket.broadcastToRoom(`session:${sessionId}`, 'tier:status', { sessionId, ...(e as object) });
        });
        cascade.on('tier:thinking', (e: unknown) => {
          this.socket.broadcastToRoom(`session:${sessionId}`, 'tier:thinking', { sessionId, ...(e as object) });
        });
        cascade.on('permission:user-required', (e: unknown) => {
          this.socket.broadcastToRoom(`session:${sessionId}`, 'permission:user-required', { sessionId, ...(e as object) });
        });
        cascade.on('peer:message', (e: unknown) => {
          this.socket.emitPeerMessage(peerEventForSession(sessionId, e));
        });
        cascade.on('steer', (e: unknown) => {
          this.socket.broadcastToRoom(`session:${sessionId}`, 'session:steered', { sessionId, ...(e as object) });
        });
        cascade.on('plan:approval-required', (e: unknown) => {
          this.socket.broadcastToRoom(`session:${sessionId}`, 'plan:approval-required', { sessionId, ...(e as object) });
        });
        // Always wire the interactive gate, even though /api/run is also used
        // headlessly and a brand-new session's room is provably empty right
        // here: the client only learns `sessionId` from the HTTP response this
        // same handler is sending, so it cannot possibly have joined yet —
        // gating on room occupancy AT THIS POINT meant a freshly started
        // session's escalation listener was never attached at all, for the
        // life of the run, even if a client joined moments later. The SDK
        // decides "can anyone answer" from listenerCount, checked once, before
        // ever emitting — so a session that started with nobody attached could
        // never regain the prompt, no matter who subscribed after.
        //
        // A genuinely headless run (nobody ever connects) is instead handled
        // by `raiseEscalation` itself: it re-checks room occupancy at the
        // moment the prompt is actually raised and, finding it empty, settles
        // the gate itself after a short grace period (ORPHANED_ESCALATION_GRACE_MS,
        // 30s) rather than the SDK's own five-minute timeout.
        cascade.on('escalation:decision-required', (e: unknown) => {
          this.raiseEscalation(sessionId, undefined, e as Record<string, unknown>);
        });
        cascade.on('escalation:timeout', (e: unknown) => {
          const ev = e as { requestId?: string };
          if (ev.requestId) this.clearPendingEscalation(ev.requestId);
          this.socket.broadcastToRoom(`session:${sessionId}`, 'escalation:timeout', { sessionId, ...(e as object) });
        });

        cascade.on('run:started', (e: unknown) => {
          const id = (e as { taskId?: string }).taskId;
          if (id) this.recordSessionTask(sessionId, id, folder);
        });

        await this.undoing;
        const checkpoint = await this.beginCheckpoint(this.config, folder, prompt);
        this.tellMissed(sessionId, checkpoint.missed, (event, data) => this.socket.broadcastToRoom(`session:${sessionId}`, event, data));
        try {
          const running = cascade.run({
            prompt: runPrompt,
            shownPrompt: prompt,
            sessionId,
            ...(files.images.length ? { images: files.images } : {}),
            ...checkpoint.options,
            identityId: body.identityId,
            approvalCallback: this.makeApprovalCallback(sessionId),
          });
          this.hearOut(sessionId);
          const result = await running;
          this.persistRunEnd(sessionId, title, prompt, result.output, 'COMPLETED', result);
          this.captureWhy(sessionId, cascade, result);
          this.socket.broadcast('cost:update', {
            sessionId,
            totalTokens: result.usage.totalTokens,
            totalCostUsd: result.usage.estimatedCostUsd,
            costUnknown: result.usage.costUnknown === true,
          });
          this.noteEnd(sessionId, 'well', result.steered);
          this.socket.broadcastToRoom(`session:${sessionId}`, 'session:complete', { sessionId, result });
          // Started over the API, not from the desktop's views: its spend
          // counts, but it is not copied to the cloud as a chat (as before).
          void this.emitRunAccounting((e, p) => this.socket.broadcast(e, p), sessionId, cascade,
            { prompt, output: result.output ?? '', outcome: 'answered', durationMs: result.durationMs, copyTurn: false });
          this.throttledBroadcast('workspace');
        } catch (err) {
          this.persistRunEnd(sessionId, title, prompt, undefined, 'FAILED', undefined, cascade.filesOfRun?.());
          this.captureWhy(sessionId, cascade);
          this.noteEnd(sessionId, 'failed');
          this.socket.broadcastToRoom(`session:${sessionId}`, 'session:error', {
            sessionId,
            error: err instanceof Error ? err.message : String(err),
          });
          void this.emitRunAccounting((e, p) => this.socket.broadcast(e, p), sessionId, cascade,
            { prompt, output: '', outcome: 'failed', durationMs: 0, copyTurn: false });
        } finally {
          checkpoint.end();
          this.activeSessions.delete(sessionId);
          this.progress.delete(sessionId);
          this.denyPendingApprovals(sessionId);
          this.clearSessionEscalations(sessionId);
        }
      })();
    });

    // ── Models ───────────────────────────────────
    this.app.get('/api/models', auth, (_req: Request, res: Response) => {
      res.json({
        t1: this.config.models?.t1 ?? 'auto',
        t2: this.config.models?.t2 ?? 'auto',
        t3: this.config.models?.t3 ?? 'auto',
        providers: this.config.providers.map((p) => ({
          type: p.type,
          label: p.label ?? p.type,
        })),
      });
    });

    // ── Run inspector ("why") ───────────────────
    // The decision trail of the session's most recent run, captured at run
    // end. Live updates arrive over the `run:why` broadcast; this endpoint
    // covers opening the panel after the fact (within server lifetime).
    this.app.get('/api/sessions/:id/why', auth, (req: Request, res: Response) => {
      const report = this.whyBySession.get(req.params.id as string);
      if (!report) {
        res.status(404).json({ error: 'No decision trail recorded for this session in the current app run.' });
        return;
      }
      res.json(report);
    });

    // ── File changes (diff review) ──────────────
    // What this chat's runs changed, line by line, as it stands now (changes.ts).
    this.app.get('/api/sessions/:id/changes', auth, async (req: Request, res: Response) => {
      const sessionId = req.params.id as string;
      res.json({ sessionId, ...(await this.changes.list(sessionId)) });
    });

    // Puts back one of them. No other: this is not a general file-write endpoint.
    this.app.post('/api/sessions/:id/revert-file', auth, reviewLimiter, async (req: Request, res: Response) => {
      const sessionId = req.params.id as string;
      const body = req.body as { filePath?: string; force?: unknown };
      if (!body.filePath || typeof body.filePath !== 'string') {
        res.status(400).json({ error: 'filePath is required' });
        return;
      }
      if (!this.changes.has(sessionId, body.filePath)) {
        res.status(404).json({ error: 'No snapshot recorded for that file in this session.' });
        return;
      }
      const undone = await this.aloneWithFiles(() => this.changes.undo(sessionId, { only: body.filePath, force: body.force === true }));
      if (!undone) { res.status(409).json({ error: BUSY_FILES }); return; }
      const { failed, edited } = undone;
      if (edited.length) res.status(409).json({ error: 'This file was changed since, or while a command was running. Undoing it would take that away too.', edited });
      else if (failed.length) res.status(500).json({ error: 'The file could not be put back.' });
      else res.json({ ok: true, filePath: body.filePath });
    });

    // They are right as they are: all of them, or one. From here on they count as unchanged.
    this.app.post('/api/sessions/:id/keep-changes', auth, reviewLimiter, (req: Request, res: Response) => {
      const { filePath } = (req.body ?? {}) as { filePath?: unknown };
      if (filePath !== undefined && typeof filePath !== 'string') { res.status(400).json({ error: 'filePath must be a text' }); return; }
      if (this.isBusy(req.params.id as string) || this.undoing) { res.status(409).json({ error: BUSY_FILES }); return; }
      this.changes.keep(req.params.id as string, filePath);
      res.json({ ok: true });
    });

    // ── Cost analytics ──────────────────────────
    this.app.get('/api/costs', auth, (_req: Request, res: Response) => {
      try {
        const sessions = this.store.listSessions(undefined, 1000);
        const budget = this.config.budget ?? { warnAtPct: 80 };
        res.json({
          ...aggregateCostStats(sessions, { days: 30, topN: 8, spent: SpendLog.ofThisComputer() }),
          budget: {
            dailyBudgetUsd: budget.dailyBudgetUsd,
            sessionBudgetUsd: budget.sessionBudgetUsd,
            maxCostPerRunUsd: budget.maxCostPerRunUsd,
          },
        });
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
      }
    });

    // ── Scheduled tasks ─────────────────────────
    this.app.get('/api/schedules', auth, (_req: Request, res: Response) => {
      try {
        res.json(this.scheduler.list().map((t) => ({ ...t, armed: this.scheduler.isRunning(t.id) })));
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
      }
    });

    this.app.post('/api/schedules', auth, mutationLimiter, (req: Request, res: Response) => {
      const body = req.body as { name?: string; cronExpression?: string; prompt?: string; enabled?: boolean };
      if (!body.name?.trim() || !body.cronExpression?.trim() || !body.prompt?.trim()) {
        res.status(400).json({ error: 'name, cronExpression, and prompt are required' });
        return;
      }
      if (!TaskScheduler.validateCron(body.cronExpression.trim())) {
        res.status(400).json({ error: `Invalid cron expression: ${body.cronExpression}` });
        return;
      }
      const task: ScheduledTask = {
        id: randomUUID(),
        name: body.name.trim(),
        cronExpression: body.cronExpression.trim(),
        prompt: body.prompt.trim(),
        workspacePath: this.workspacePath,
        createdAt: new Date().toISOString(),
        enabled: body.enabled !== false,
      };
      try {
        this.scheduler.add(task);
        res.json(task);
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
      }
    });

    this.app.put('/api/schedules/:id', auth, mutationLimiter, (req: Request, res: Response) => {
      const id = req.params.id as string;
      const existing = this.scheduler.list().find((t) => t.id === id);
      if (!existing) { res.status(404).json({ error: 'Not found' }); return; }
      const body = req.body as { name?: string; cronExpression?: string; prompt?: string; enabled?: boolean };
      if (body.cronExpression !== undefined && !TaskScheduler.validateCron(body.cronExpression)) {
        res.status(400).json({ error: `Invalid cron expression: ${body.cronExpression}` });
        return;
      }
      const updated: ScheduledTask = {
        ...existing,
        name: body.name?.trim() || existing.name,
        cronExpression: body.cronExpression?.trim() || existing.cronExpression,
        prompt: body.prompt?.trim() || existing.prompt,
        enabled: body.enabled ?? existing.enabled,
      };
      try {
        // add() persists + re-arms; a disabled task must also be un-armed.
        this.scheduler.add(updated);
        if (!updated.enabled) this.scheduler.unschedule(id);
        res.json(updated);
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
      }
    });

    this.app.delete('/api/schedules/:id', auth, mutationLimiter, (req: Request, res: Response) => {
      try {
        this.scheduler.remove(req.params.id as string);
        res.json({ ok: true });
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
      }
    });

    // ── Project knowledge graph (world-state facts) ──
    // The facts the planner remembers about this workspace — the same store T1
    // folds into planning. The desktop Knowledge tab shows and prunes it.
    this.app.get('/api/knowledge', auth, (_req: Request, res: Response) => {
      try {
        const ws = new WorldStateDB(this.workspacePath);
        try {
          const facts = ws.getAllFacts();
          res.json({ total: facts.length, facts });
        } finally {
          ws.close();
        }
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
      }
    });

    this.app.delete('/api/knowledge/fact', auth, mutationLimiter, (req: Request, res: Response) => {
      const body = req.body as { entity?: string; relation?: string };
      if (!body.entity || !body.relation) {
        res.status(400).json({ error: 'entity and relation are required' });
        return;
      }
      try {
        const ws = new WorldStateDB(this.workspacePath);
        try {
          res.json({ ok: true, deleted: ws.deleteFact(body.entity, body.relation) });
        } finally {
          ws.close();
        }
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
      }
    });

    this.app.delete('/api/knowledge', auth, mutationLimiter, (_req: Request, res: Response) => {
      try {
        const ws = new WorldStateDB(this.workspacePath);
        try {
          res.json({ ok: true, deleted: ws.clearFacts() });
        } finally {
          ws.close();
        }
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
      }
    });

    // Prior values for one fact (history-preserving world-state). Powers the
    // Knowledge tab's per-fact history/restore — a bad extraction is recoverable.
    this.app.get('/api/knowledge/fact/history', auth, (req: Request, res: Response) => {
      const entity = req.query['entity'];
      const relation = req.query['relation'];
      if (typeof entity !== 'string' || typeof relation !== 'string') {
        res.status(400).json({ error: 'entity and relation are required' });
        return;
      }
      try {
        const ws = new WorldStateDB(this.workspacePath);
        try {
          res.json({ history: ws.getFactHistory(entity, relation) });
        } finally {
          ws.close();
        }
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
      }
    });

    this.app.post('/api/knowledge/fact/restore', auth, mutationLimiter, (req: Request, res: Response) => {
      const body = req.body as { entity?: string; relation?: string; validFrom?: string };
      if (!body.entity || !body.relation) {
        res.status(400).json({ error: 'entity and relation are required' });
        return;
      }
      try {
        const ws = new WorldStateDB(this.workspacePath);
        try {
          res.json({ ok: true, restored: ws.restoreFact(body.entity, body.relation, body.validFrom) });
        } finally {
          ws.close();
        }
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
      }
    });

    // ── Tamper-evident audit chain ──────────────
    // Pages through the encrypted hash-chained AuditLogger (newest first).
    // Distinct from /api/audit/:sessionId, which reads the per-session
    // memory-store audit table.
    this.app.get('/api/audit-chain', auth, async (req: Request, res: Response) => {
      try {
        const limit = Math.min(500, Math.max(1, parseInt((req.query['limit'] as string) || '200', 10) || 200));
        const offset = Math.max(0, parseInt((req.query['offset'] as string) || '0', 10) || 0);
        const { AuditLogger } = await import('../core/audit/audit-logger.js');
        const logger = new AuditLogger(this.workspacePath);
        try {
          const all = logger.getAllLogs();
          const total = all.length;
          const entries = all.reverse().slice(offset, offset + limit);
          res.json({ total, offset, entries });
        } finally {
          logger.close();
        }
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
      }
    });

    // ── Serve React app ─────────────────────────
    // When running from built CLI, __dirname is dist/.
    // When running locally via ts-node, __dirname is src/dashboard.
    const prodPath = path.resolve(__dirname, '../web/dist');
    const devPath = path.resolve(__dirname, '../../web/dist');
    const webDistPath = fs.existsSync(prodPath) ? prodPath : devPath;

    if (fs.existsSync(webDistPath)) {
      this.app.use(express.static(webDistPath));
      this.app.get('*', (_req, res) => {
        res.sendFile(path.join(webDistPath, 'index.html'));
      });
    } else {
      this.app.get('/', (_req, res) => {
        res.send(`
          <html><body style="background:#0f0f1a;color:#e2e8f0;font-family:monospace;padding:2rem">
            <h2>◈ Cascade Dashboard</h2>
            <p>Dashboard not built yet. Run: <code>npm run build:web</code></p>
            <p>API available at <a href="/api/stats" style="color:#7c6af7">/api/stats</a></p>
          </body></html>
        `);
      });
    }
  }
}
