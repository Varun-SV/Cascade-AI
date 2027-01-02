import { useEffect, useRef, useState } from 'react';
import { io, Socket } from 'socket.io-client';
import { answerArrived, chatLeft } from '@cascade/speech';
import { splitThinking } from './components/Message.js';
import type { Said, SaidHere } from '@cascade/steering';
import { useAsk } from './lib/useAsk.js';
import { tellIfAway } from './lib/away.js';
// The embedded backend's Socket.IO server encodes packets with the msgpack
// parser (see src/dashboard/websocket.ts). The client MUST use the same parser
// or the handshake never completes and the app is stuck "offline" forever.
import parser from 'socket.io-msgpack-parser';
import { Sidebar } from './layout/Sidebar.js';
import { agentsOf, isBeside, isSomeone } from './lib/run-facts.js';
import { TitleBar } from './layout/TitleBar.js';
import { MainContent } from './layout/MainContent.js';
import { BottomPanel } from './layout/BottomPanel.js';
import { OnboardingView } from './views/OnboardingView.js';
import {
  useAppDispatch, useAppSelector,
  setConnected, setWorkspacePath, setReconnecting, setBackendError, setMeta, upsertAgent, answerGrew, answerReplaced, runShown, runFinished, runStopped, runUnrecorded,
  setSessions, removeSession, setOnboardingDone, siteChanged,
  enqueueApproval, dequeueApproval, clearQuestions, appendAgentStream, mergeAgentThinking, addPeerEdge, expirePeerEdges, runEnded, finalizeLastMessage, saidChanged,
  setPendingPlan, enqueueEscalation, dequeueEscalation, setWhyReport, appendCommsEvent,
  type AgentNode, type RuntimeSession, type PendingPlan, type PendingEscalation, type WhyReport,
} from './store/index.js';
import { SettingsView } from './views/SettingsView.js';
import { QuestionInCorner } from './components/Questions.js';
import { RelayConsentModal } from './components/RelayConsentModal.js';
import { ChatGptNotices } from './components/ChatGptPlan.js';
import { isUsageLimitMessage, type PlanViewState } from './lib/chatgpt-plan.js';
import type { CopilotViewState } from './components/CopilotPlan.js';
import type { OpenRouterViewState } from './components/OpenRouterAccount.js';
import { RelayRunBanner } from './components/RelayRunBanner.js';
import { WorkspaceConsentModal } from './components/WorkspaceConsentModal.js';
import { WorkspaceServingBanner } from './components/WorkspaceServingBanner.js';
import { WhyPanel } from './components/WhyPanel.js';
import { ContextMenu } from './components/ContextMenu.js';
import { CommandPalette } from './components/CommandPalette.js';
import { useChanges } from './lib/changes.js';
import { guardEdits } from './lib/open-files.js';
import { labelOf } from './lib/asked.js';
import { ContinueModal } from './components/ContinueModal.js';
import { useThemeSync } from './theme/useTheme.js';
import { runOver, runWasOver, type RunEnd } from './utils/sessionLoad.js';
import { goesNow } from './lib/goes-now.js';
import { servePlaces } from './lib/places.js';
import { serveLooks } from './lib/site.js';
import { cloudBridge, cloudMirror, migrateSyncOptOut, mirrorAndConfirm, storedSyncOptOut, type AccountedRun } from './lib/cloud-mirror.js';

/** A message on a cloud conversation's active path (with branching data). */
export interface CloudMsg {
  id?: string;
  parentId?: string | null;
  role: string;
  content: string;
  tier?: string | null;
  model?: string | null;
  costUsd?: number | null;
  siblingIds?: string[];
}

/** A locally-executed turn to persist into the shared cloud conversation. */
export interface CloudTurn {
  userContent: string;
  assistant: { content: string; tier?: string | null; model?: string | null; costUsd?: number | null; why?: string | null };
  editOfMessageId?: string;
  regenerateFromUserMessageId?: string;
  /** The device's id for the run: the same turn sent again is added once. */
  runId?: string;
  /** 'stopped' for a run the user stopped, sent with its partial reply. */
  outcome?: 'answered' | 'stopped';
  /** When the run finished (epoch ms). */
  endedAt?: number;
}

/** Live state of the built-in browser, pushed on every navigation. */
export interface DesktopBrowserState {
  open: boolean;
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  error?: string;
  /** The Settings toggle: may an agent act on this page at all. */
  agentControlEnabled?: boolean;
  /** Live: an agent is acting right now. Drives the banner and Stop button. */
  agentDriving?: boolean;
  /** Which run is acting, so Stop targets that one rather than whatever is
   *  driving by the time the click lands. */
  agentDrivingSession?: string;
  /** A run that has acted and is neither stopped nor finished — Stop stays
   *  available for it between actions. */
  agentArmedSession?: string;
  /** How many other workers are queued for the browser behind the one driving.
   *  Shown because a queue nobody can see is indistinguishable from a hung
   *  action, and because Stop clears the queue too. */
  agentQueueDepth?: number;
}

/** This app as a relay device: see app/electron/desktop-relay.ts. */
export interface RelayStatus {
  paired: boolean; enabled: boolean; connected: boolean; name: string | null; server: string | null; run: boolean;
  /** The user has the run's window; the run waits until they hand it back. */
  takenOver: boolean;
  error: string | null;
}

/** A folder on this computer as a cloud run's workspace: see app/electron/desktop-workspace.ts. */
export interface WorkspaceStatus {
  paired: boolean; enabled: boolean; connected: boolean; name: string | null; server: string | null;
  serving: { runId: string; label: string; allowAll: boolean } | null;
  lastRun: { label: string; changed: number | null; canUndo: boolean; undone: boolean; note: string | null } | null;
  defaults: { folder: string | null; tools: string[]; labelMode: 'device' | 'folder'; preset: string | null };
  error: string | null;
}
export interface WorkspaceAsk { id: number; runId: string; expiresAt: number; chat: string | null; device: string; defaults: { folder: string | null; tools: string[]; labelMode: 'device' | 'folder' } }
export interface WorkspaceCallAsk { id: number; tool: string; summary: string; risk: string; reason: string; label: string | null; expiresAt: number }

declare global {
  interface Window {
    cascade?: {
      platform: string;
      getMeta(): Promise<{ port: number; token: string; platform: string; version: string; error: string | null }>;
      restartBackend(): Promise<{ port: number; token: string; error: string | null }>;
      setWorkspace(dir: string): Promise<{ ok: boolean }>;
      onBackendStatus(cb: (s: { port: number; token: string; error: string | null }) => void): void;
      getConfig(): Promise<{ provider: string; hasCredential: boolean; workspace: string; onboardingDone: boolean; migrationNotice?: string }>;
      // `ok`/`error` are part of this contract: the main process can DECLINE to
      // store a key whose host it cannot determine, and a renderer typed to see
      // only `onboardingDone` advanced the wizard as though it had been saved.
      setConfig(cfg: { provider: string; apiKey: string; workspace: string; baseUrl?: string; endpointOffered?: boolean }): Promise<{ onboardingDone?: boolean; ok?: boolean; error?: string; field?: 'workspace' }>;
      getSettings(): Promise<{ models: Record<string, string>; budget: { maxCostPerRun?: number; autoBias?: string; dailyBudgetUsd?: number; sessionBudgetUsd?: number; maxTokensPerRun?: number; warnAtPct?: number }; providersWithKey: string[]; endpoints: Record<string, string>; azureDeployments?: Array<{ label?: string; baseUrl?: string; deploymentName?: string; apiVersion?: string; hasKey: boolean }>; webSearch?: { searxngUrl?: string; hasBraveKey: boolean; hasTavilyKey: boolean }; advanced?: Record<string, unknown> }>;
      updateSettings(data: { keys?: Record<string, string | undefined>; models?: Record<string, string | undefined>; budget?: { maxCostPerRun?: number; autoBias?: string; dailyBudgetUsd?: number; sessionBudgetUsd?: number; maxTokensPerRun?: number; warnAtPct?: number }; endpoints?: Record<string, string | undefined>; azureDeployments?: Array<{ label?: string; apiKey?: string; baseUrl?: string; deploymentName?: string; apiVersion?: string }>; webSearch?: { searxngUrl?: string; braveApiKey?: string; tavilyApiKey?: string }; advanced?: Record<string, unknown> }): Promise<{ ok: boolean; error?: string; models?: Record<string, string>; budget?: { maxCostPerRun?: number; autoBias?: string; dailyBudgetUsd?: number; sessionBudgetUsd?: number; maxTokensPerRun?: number; warnAtPct?: number }; providersWithKey?: string[]; advanced?: Record<string, unknown> }>;
      selectDirectory(): Promise<string | null>;
      /** This user's home folder, from the main process. */
      homeDir?(): Promise<string>;
      saveJson(defaultName: string, content: string): Promise<{ ok: boolean; path?: string; canceled?: boolean; error?: string }>;
      openJson(): Promise<{ ok: boolean; path?: string; content?: string; canceled?: boolean; error?: string }>;
      listModels(): Promise<{ ok: boolean; error?: string; models: Array<{ id: string; provider: string; isLocal: boolean; supportsToolUse?: boolean; contextWindow?: number; isVisionCapable?: boolean }>; ocProbe?: { status?: number; count?: number; error?: string } }>;
      theme: {
        get(): Promise<{ preference: 'system' | 'light' | 'dark' | 'midnight'; shouldUseDark: boolean }>;
        set(preference: 'system' | 'light' | 'dark' | 'midnight'): Promise<{ preference: 'system' | 'light' | 'dark' | 'midnight'; shouldUseDark: boolean }>;
        onChanged(cb: (s: { preference: 'system' | 'light' | 'dark' | 'midnight'; shouldUseDark: boolean }) => void): void;
      };
      updates: {
        getVersion(): Promise<string>;
        check(): Promise<{ ok: boolean; error?: string; version?: string; current?: string }>;
        install(): Promise<void>;
        onStatus(cb: (s: { status: string; version?: string; percent?: number; message?: string }) => void): void;
      };
      pty: {
        spawn(cwd: string): Promise<{ ok: boolean; error?: string }>;
        write(data: string): void;
        resize(cols: number, rows: number): void;
        kill(): void;
        onData(cb: (data: string) => void): void;
        onExit(cb: () => void): void;
      };
      fs: {
        readDir(path: string): Promise<Array<{ name: string; fullPath: string; isDirectory: boolean }>>;
        readFile(path: string): Promise<string>;
        writeFile(path: string, content: string): Promise<{ ok: boolean }>;
        mkdir(path: string): Promise<{ ok: boolean }>;
        createFile(path: string): Promise<{ ok: boolean }>;
        rename(oldPath: string, newPath: string): Promise<{ ok: boolean }>;
        delete(path: string): Promise<{ ok: boolean }>;
        search(root: string, query: string): Promise<Array<{ file: string; line: number; text: string }>>;
        fileInfo(path: string): Promise<{ size: number; head: Uint8Array }>;
        chatFile(folder: string, href: string): Promise<string | null>;
        /** A picture beside a Markdown file, from inside the workspace only: a data URL, or null. */
        readPicture(path: string): Promise<string | null>;
        readFileDataUrl(path: string, mime: string): Promise<{ ok: true; url: string } | { ok: false; error: string; limit?: number }>;
        openPath(path: string): Promise<{ ok: boolean; error?: string }>;
        showInFolder(path: string): Promise<{ ok: boolean; error?: string }>;
      };
      relay?: {
        status(): Promise<RelayStatus>;
        enable(): Promise<RelayStatus | { error: string }>;
        disable(): Promise<RelayStatus | { error: string }>;
        forget(): Promise<RelayStatus | { error: string }>;
        answer(id: number, sites: string, anyPublic?: boolean, screenshots?: boolean, maxTabs?: number): Promise<{ ok: true } | { error: string }>;
        takeOver(): Promise<{ ok: true } | { error: string }>;
        handBack(): Promise<{ ok: true } | { error: string }>;
        onAsk(cb: (a: { id: number; runId: string; expiresAt: number; sites?: string[] }) => void): void;
        onAskClosed(cb: (a: { id: number }) => void): void;
        onStatus(cb: (s: RelayStatus) => void): void;
      };
      copilot?: {
        status(): Promise<CopilotViewState>;
        connect(): Promise<{ ok: true } | { ok: false; error: string }>;
        cancel(): Promise<{ ok: true }>;
        disconnect(): Promise<{ ok: true } | { ok: false; error: string }>;
        quotas(): Promise<{ ok: true; lines: string[] } | { ok: false; error: string }>;
        open(page: 'usage' | 'consent' | 'code'): Promise<unknown>;
        onChanged(cb: (v: CopilotViewState) => void): () => void;
      };
      openrouter?: {
        status(): Promise<OpenRouterViewState>;
        connect(): Promise<{ ok: true } | { ok: false; error: string }>;
        cancel(): Promise<{ ok: true }>;
        disconnect(): Promise<{ ok: true } | { ok: false; error: string }>;
        left(): Promise<{ ok: true; lines: string[] } | { ok: false; error: string }>;
        open(page: 'keys' | 'privacy' | 'credits'): Promise<unknown>;
        onChanged(cb: (v: OpenRouterViewState) => void): () => void;
      };
      chatgpt?: {
        status(): Promise<PlanViewState>;
        signIn(a?: { accountId?: string; enablePlan?: boolean }): Promise<{ ok: true; planUsageEnabled: boolean; showWelcome: boolean; view: PlanViewState } | { ok: false; error: string }>;
        cancel(): Promise<{ ok: true }>;
        signOut(a?: { accountId?: string }): Promise<{ ok: true; message: string; revocationConfirmed: boolean; view: PlanViewState } | { ok: false; error: string }>;
        switch(a: { accountId: string }): Promise<{ ok: true; needsSignIn: boolean; view: PlanViewState } | { ok: false; error: string }>;
        dismissWelcome(): Promise<{ ok: true }>;
        manageUsage(): Promise<{ ok: true }>;
        onChanged(cb: (v: PlanViewState) => void): () => void;
      };
      workspace?: {
        status(): Promise<WorkspaceStatus>;
        enable(): Promise<WorkspaceStatus | { error: string }>;
        disable(): Promise<WorkspaceStatus | { error: string }>;
        clearDefaults(): Promise<WorkspaceStatus | { error: string }>;
        pickFolder(): Promise<{ canceled: true } | { ok: true; folder: string; name: string } | { error: string }>;
        answer(id: number, a: { folder: string; tools: string[]; labelMode: 'device' | 'folder'; completeAutonomous?: boolean } | null): Promise<{ ok: true } | { error: string }>;
        answerCall(id: number, answer: 'allow' | 'deny' | 'all'): Promise<{ ok: true } | { error: string }>;
        stop(): Promise<{ ok: true } | { error: string }>;
        undo(): Promise<{ ok: true; restored: number; removed: number; skipped: number } | { error: string }>;
        dismissLast(): Promise<{ ok: true }>;
        pending(): Promise<{ asks: WorkspaceAsk[]; calls: WorkspaceCallAsk[] }>;
        onAsk(cb: (a: WorkspaceAsk) => void): void;
        onAskClosed(cb: (a: { id: number }) => void): void;
        onCallAsk(cb: (a: WorkspaceCallAsk) => void): void;
        onCallAskClosed(cb: (a: { id: number }) => void): void;
        onStatus(cb: (s: WorkspaceStatus) => void): void;
      };
      /** Where the Python sandbox runs (electron/python-runner.ts), or null where the build has none. */
      sandbox?: { python: () => Promise<string | null> };
      /** Does it in the field that is typed in, as the keys for it do. */
      edit?: (what: 'cut' | 'copy' | 'paste' | 'selectAll') => Promise<void>;
      cloud?: {
        status(): Promise<{ signedIn: boolean; user: CloudUser | null; serverUrl: string; storage: 'keychain' | 'encrypted-file' }>;
        login(provider: 'google' | 'github'): Promise<{ ok: boolean; error?: string; signedIn?: boolean; user?: CloudUser | null; storage?: 'keychain' | 'encrypted-file' }>;
        cancelLogin(): Promise<{ ok: boolean }>;
        logout(): Promise<{ ok: boolean; signedIn?: boolean }>;
        sessions(): Promise<{ ok: boolean; error?: string; conversations: Array<{ id: string; title: string; updatedAt?: number }> }>;
        messages(id: string): Promise<{ ok: boolean; error?: string; messages: CloudMsg[] }>;
        createConversation(title?: string): Promise<{ ok: boolean; error?: string; conversation?: { id: string; title: string | null } }>;
        appendTurn(id: string, turn: CloudTurn): Promise<{ ok: boolean; error?: string; messages: CloudMsg[] }>;
        recordRunSpend(run: { conversationId: string | null; outcome: 'answered' | 'failed' | 'stopped'; costUsd: number; why: string; runId?: string; endedAt?: number }): Promise<{ ok: boolean; error?: string; recorded?: boolean }>;
        selectBranch(id: string, messageId: string): Promise<{ ok: boolean; error?: string; messages: CloudMsg[] }>;
        deleteMessage(id: string, messageId: string): Promise<{ ok: boolean; error?: string; messages: CloudMsg[] }>;
        renameConversation(id: string, title: string): Promise<{ ok: boolean; error?: string }>;
        deleteConversation(id: string): Promise<{ ok: boolean; error?: string }>;
        syncPush(passphrase: string): Promise<{ ok: boolean; error?: string; version?: number }>;
        syncPull(passphrase: string): Promise<{ ok: boolean; error?: string; empty?: boolean; applied?: boolean; skipped?: { removed: string[]; clearedPins: string[]; revokedCredentials?: number; unusableCredentials?: number } }>;
      };
      connections?: {
        status(): Promise<{ login: string | null; ready: boolean; busy: boolean; unregistered?: string[] }>;
        change(id: string, disconnect?: boolean): Promise<{ unregistered?: string[]; login: string | null; ready: boolean; busy: boolean; message: string }>;
        cancel(): Promise<void>;
      };
      mcp?: {
        list(): Promise<{ servers: Array<{ name: string; target: string; readOnlyPreset?: string; kind: 'oauth' | 'token' | 'local' | 'open' }> }>;
        connectOAuth(url: string, name?: string): Promise<{ ok: boolean; error?: string; name?: string }>;
        remove(name: string): Promise<{ ok: boolean }>;
        tools(): Promise<{
          servers: Array<{
            server: string;
            tools: Array<{ server: string; tool: string; name: string; description: string }>;
            error?: string;
          }>;
          disabled: string[];
          error?: string;
        }>;
        setToolEnabled(name: string, enabled: boolean): Promise<{ ok: boolean; disabled?: string[] }>;
      };
      /** Built-in browser. The page is a native view the main process
       *  positions over the renderer at the bounds we report. */
      browser?: {
        open(url: string | undefined, bounds: { x: number; y: number; width: number; height: number }): Promise<{ ok: boolean; error?: string; state?: DesktopBrowserState }>;
        hide(reason?: 'modal'): Promise<{ ok: boolean }>;
        close(): Promise<{ ok: boolean }>;
        setBounds(bounds: { x: number; y: number; width: number; height: number }): Promise<{ ok: boolean }>;
        navigate(url: string): Promise<{ ok: boolean; error?: string }>;
        back(): Promise<{ ok: boolean }>;
        forward(): Promise<{ ok: boolean }>;
        reload(): Promise<{ ok: boolean }>;
        stop(): Promise<{ ok: boolean }>;
        state(): Promise<DesktopBrowserState>;
        readPage(): Promise<{ url: string; title: string; text: string } | null>;
        openExternal(url: string): Promise<{ ok: boolean }>;
        /** Kill switch: stop the run currently driving the browser. */
        stopAgent(sessionId?: string): Promise<{ ok: boolean; state: DesktopBrowserState }>;
        resumeAgent(sessionId?: string): Promise<{ ok: boolean; state: DesktopBrowserState }>;
        /** Returns an unsubscribe — call it on unmount. */
        onState(cb: (s: DesktopBrowserState) => void): () => void;
      };
    };
  }
}

/** Whether the window is narrower than this. */
function useNarrow(px: number): boolean {
  const [narrow, setNarrow] = useState(() => window.innerWidth < px);
  useEffect(() => {
    const look = () => setNarrow(window.innerWidth < px);
    window.addEventListener('resize', look);
    return () => window.removeEventListener('resize', look);
  }, [px]);
  return narrow;
}

export interface CloudUser { id: string; email: string | null; name: string | null; plan?: string }

export function App() {
  const dispatch = useAppDispatch();
  const { backendPort, authToken, showSettings, onboardingDone, backendError, view, sessionId, runSessionId, activeSessionId, sessionSidebarCollapsed, beside, codeChatVisible, agents, crews, runActive, dismissedNodeIds } = useAppSelector((s) => s.app);
  const here = activeSessionId ?? sessionId;
  const crew = crews[here ?? ''];
  useChanges();
  useEffect(() => guardEdits(), []);
  // The sidebar is as the person left it; a slim one only where the window has no room for it beside the agents, or beside code and its chat.
  const narrow = useNarrow(1120);
  const mustRail = narrow && ((view === 'code' && codeChatVisible) || (view === 'chat' && beside !== 'wide' && isBeside(beside, agentsOf(agents, here, crew, dismissedNodeIds).length, runActive && runSessionId === here ? crew?.before : 0)));
  // Local, not redux: read once at startup and shown on exactly one screen.
  const [migrationNotice, setMigrationNotice] = useState<string | undefined>();
  // The workspace this install already had. Only onboarding consumes it, to
  // avoid presenting a reopened wizard with a blank directory field.
  const [savedWorkspace, setSavedWorkspace] = useState('');
  const socketRef = useRef<Socket | null>(null);
  // The socket-setup effect below only re-runs when backendPort/authToken
  // change (not on every session switch) — its handlers need the LIVE
  // session ids, so track them in refs rather than closing over stale state.
  const sessionIdRef = useRef(sessionId);
  const runSessionIdRef = useRef(runSessionId);
  useEffect(() => {
    // Another chat was opened (not a new one's first message giving it its id).
    if (sessionIdRef.current && sessionIdRef.current !== sessionId) chatLeft();
    sessionIdRef.current = sessionId;
  }, [sessionId]);
  useEffect(() => { runSessionIdRef.current = runSessionId; }, [runSessionId]);

  // Resolve + apply the System/Light/Dark appearance preference.
  useThemeSync();

  // Check onboarding status from Electron config on startup
  useEffect(() => {
    if (window.cascade?.getConfig) {
      window.cascade.getConfig().then((cfg) => {
        dispatch(setOnboardingDone(cfg.onboardingDone));
        if (cfg.migrationNotice) setMigrationNotice(cfg.migrationNotice);
        if (cfg.workspace) { setSavedWorkspace(cfg.workspace); dispatch(setWorkspacePath(cfg.workspace)); }
      }).catch(() => {
        dispatch(setOnboardingDone(true)); // fail-open in dev
      });
    }
  }, [dispatch]);

  // Fetch Electron meta (port + token) from preload bridge, and subscribe to
  // live backend-health pushes so an on-demand restart reconnects automatically.
  useEffect(() => {
    if (window.cascade) {
      window.cascade.getMeta().then((meta) => {
        dispatch(setMeta({ port: meta.port, token: meta.token }));
        dispatch(setBackendError(meta.error));
      });
      window.cascade.onBackendStatus?.((s) => {
        dispatch(setMeta({ port: s.port, token: s.token }));
        dispatch(setBackendError(s.error));
      });
    } else {
      dispatch(setMeta({ port: 3000, token: '' }));
    }
  }, [dispatch]);

  // Connect to Socket.IO backend once port is known
  useEffect(() => {
    if (!backendPort) return;
    const socket = io(`http://localhost:${backendPort}`, {
      auth: { token: authToken, siteLook: true },
      transports: ['websocket'],
      parser,
    });
    socketRef.current = socket;
    const leavePlaces = servePlaces(socket);
    const leaveLooks = serveLooks(socket);

    // Populate the session list immediately on connect (and whenever the
    // backend signals a refresh) — the server only broadcasts full sessions
    // after a run ends, so without this the sidebar stayed empty until the
    // first message was sent.
    const loadSessions = () => {
      fetch(`http://localhost:${backendPort}/api/runtime?scope=workspace`, { headers: { Authorization: `Bearer ${authToken}` } })
        .then((r) => (r.ok ? r.json() : null))
        .then((data: { sessions?: RuntimeSession[] } | null) => { if (data?.sessions) dispatch(setSessions(data.sessions)); })
        .catch(() => { /* backend not ready */ });
    };

    // Re-subscribe to the open session's room on every connect. A reconnect
    // issues a NEW socket id and drops the old one's room memberships, so
    // without this the backend has no way to reach this client again — a run
    // that escalates while we were away would prompt into nowhere and sit there
    // until it timed out. The server replays a parked prompt on join.
    const rejoinSession = () => {
      for (const sessionId of new Set([runSessionIdRef.current, sessionIdRef.current])) if (sessionId) socket.emit('join:session', { sessionId });
    };

    socket.on('connect', () => { dispatch(setConnected(true)); dispatch(setReconnecting(false)); rejoinSession(); loadSessions(); });
    socket.on('runtime:refresh', loadSessions);
    socket.on('disconnect', () => dispatch(setConnected(false)));
    socket.on('connect_error', () => dispatch(setReconnecting(true)));
    socket.on('reconnect', () => { dispatch(setConnected(true)); dispatch(setReconnecting(false)); rejoinSession(); });

    type TierStatus = {
      tierId: string; role: string; label: string; status: string;
      progressPct?: number; currentAction?: string; parentId?: string; sessionId?: string; model?: string;
      nodeId?: string; dependsOn?: string[]; waveId?: number; blockedBy?: string[];
    };
    // Tag the node with the run's session — always recorded (even for a
    // session not currently on screen) so the graph can be filtered to
    // "this session's own nodes" when the user switches back to it.
    const nodeOf = (data: TierStatus): AgentNode => ({
      id: data.tierId,
      tier: data.role as 'T1' | 'T2' | 'T3',
      label: data.label && labelOf(data.label),
      status: data.status as never,
      progressPct: data.progressPct,
      currentAction: data.currentAction,
      parentId: data.parentId,
      sessionId: data.sessionId,
      model: data.model,
      nodeId: data.nodeId,
      dependsOn: data.dependsOn,
      waveId: data.waveId,
      blockedBy: data.blockedBy,
    });
    socket.on('tier:status', (data: TierStatus) => { if (isSomeone(data)) dispatch(upsertAgent(nodeOf(data))); });
    socket.on('site:changed', (data: Parameters<typeof siteChanged>[0]) => { dispatch(siteChanged(data)); });

    // The session just opened has a run going on: what it has done so far, and what was said to it.
    socket.on('run:progress', (data: { sessionId?: string; completeAutonomous?: boolean; agents?: TierStatus[]; thinking?: Array<{ tierId: string; call: number; text: string }>; text?: string; steered?: Said[] }) => {
      const { sessionId } = data ?? {};
      if (!sessionId) return;
      dispatch(runShown({
        sessionId, text: data.text ?? '', completeAutonomous: data.completeAutonomous,
        agents: (data.agents ?? []).filter(isSomeone).map((a) => nodeOf({ ...a, sessionId })),
        thinking: (data.thinking ?? []).map((t) => ({ id: t.tierId, call: t.call, text: t.text })),
      }));
      for (const one of data.steered ?? []) dispatch(saidChanged({ type: 'stands', said: { ...one, sessionId } }));
    });

    socket.on('run:over', (data: RunEnd | undefined) => { if (data?.sessionId) void runWasOver(socket, data); });

    // Each node's thinking, for its detail panel. Session-tagged like the
    // node itself, so it needs no scoping here either.
    socket.on('tier:thinking', (data: { tierId?: string; call?: number; text?: string; done?: boolean }) => {
      if (!data.tierId || typeof data.text !== 'string') return;
      dispatch(mergeAgentThinking({ id: data.tierId, call: data.call ?? 0, text: data.text, done: data.done === true }));
    });

    socket.on('stream:token', (data: { text: string; tierId?: string; primary?: boolean; sessionId?: string }) => {
      // The transcript shows only the run's PRESENTER stream — the root tier's
      // synthesis (T3 for Simple, T2 for Moderate, T1 for Complex), tagged
      // `primary`. Background workers stream too but would interleave into a
      // garble, so they're excluded here (watch them per-node beside the chat).
      // Kept with its run, and shown only while that session is on screen.
      const sessionId = data.sessionId ?? runSessionIdRef.current;
      if (data.primary && sessionId) dispatch(answerGrew({ sessionId, text: data.text }));
      // Every tier's tokens also accumulate on its node for the detail panel —
      // unscoped, since that just feeds the (also session-tagged) node data.
      if (data.tierId) dispatch(appendAgentStream({ id: data.tierId, text: data.text }));
    });

    socket.on('stream:replace', (data: { text: string; primary?: boolean; sessionId?: string }) => {
      const sessionId = data.sessionId ?? runSessionIdRef.current;
      if (data.primary && sessionId && typeof data.text === 'string') dispatch(answerReplaced({ sessionId, text: data.text }));
    });

    // Peer coordination (T3↔T3 / T2↔T2) — draw a transient edge in the graph
    // and log the message into the bottom-panel Comms feed.
    socket.on('peer:message', (data: { fromId?: string; toId?: string; syncType?: string; payload?: string; sessionId?: string }) => {
      if (!data?.fromId) return;
      dispatch(addPeerEdge({
        id: crypto.randomUUID(), fromId: data.fromId, toId: data.toId ?? '*',
        syncType: data.syncType, at: Date.now(),
      }));
      dispatch(appendCommsEvent({
        id: crypto.randomUUID(), at: Date.now(), fromId: data.fromId, toId: data.toId,
        syncType: data.syncType ?? 'SHARE_OUTPUT', payload: data.payload, sessionId: data.sessionId,
      }));
    });

    // What the user said to a run, and where it stands. Once someone starts on it, it is part of
    // the run's communication history too, so it shows in the Comms feed.
    socket.on('session:steered', (data: SaidHere) => {
      if (!data?.sessionId || !data.id) return;
      dispatch(saidChanged({ type: 'stands', said: data }));
      if (data.status === 'working') {
        dispatch(appendCommsEvent({
          id: crypto.randomUUID(), at: Date.now(), fromId: 'you', toId: data.to?.join(', '),
          syncType: 'STEER', payload: data.text, sessionId: data.sessionId,
        }));
      }
    });
    socket.on('session:unsteered', (data: { id?: string }) => { if (data?.id) dispatch(saidChanged({ type: 'gone', id: data.id })); });
    // A hint sent to one worker, over the API.
    socket.on('session:message-injected', (data: { message?: string; sessionId?: string; nodeId?: string }) => {
      if (!data?.message) return;
      dispatch(appendCommsEvent({
        id: crypto.randomUUID(), at: Date.now(), fromId: 'you', toId: data.nodeId,
        syncType: 'STEER', payload: data.message, sessionId: data.sessionId,
      }));
    });

    // Boardroom: T1's plan paused for review (planApproval in Settings).
    // The modal answers over `plan:decision`; an unanswered plan auto-approves
    // server-side after 2 minutes, so a closed window can't hang a run.
    socket.on('plan:approval-required', (data: PendingPlan) => {
      if (!data?.plan) return;
      dispatch(setPendingPlan(data));
    });

    // A section escalated: the run is parked until this is answered. Unlike the
    // boardroom gate, silence FAILS the section rather than proceeding, so the
    // modal shows a countdown.
    socket.on('escalation:decision-required', (data: Omit<PendingEscalation, 'receivedAt'>) => {
      if (!data?.sectionId) return;
      dispatch(enqueueEscalation({
        ...data,
        issues: Array.isArray(data.issues) ? data.issues : [],
        timeoutMs: typeof data.timeoutMs === 'number' ? data.timeoutMs : 5 * 60_000,
        receivedAt: Date.now(),
      }));
    });
    // The server gave up waiting — close the modal so a late answer can't land
    // on a section that has already been failed.
    // Drop only the section that timed out — without the id an older request's
    // timeout would clear a NEWER prompt the user is mid-answer on.
    socket.on('escalation:timeout', (data: { requestId?: string; sectionId?: string }) => {
      dispatch(dequeueEscalation({ requestId: data?.requestId, sectionId: data?.sectionId }));
    });

    // The decision trail of the run that just ended — powers the Why panel.
    socket.on('run:why', (data: WhyReport) => {
      if (data?.sessionId) dispatch(setWhyReport(data));
    });

    // Session list updates
    socket.on('runtime:update', (data: { sessions?: RuntimeSession[] }) => {
      if (data.sessions) dispatch(setSessions(data.sessions));
    });

    socket.on('session:deleted', (data: { sessionId: string }) => {
      dispatch(removeSession(data.sessionId));
    });

    // Surface run failures. The chat only renders agents from socket
    // events, so a run that errors before any tier spawns used to vanish with
    // no feedback. Show the error instead, and clear it when a run completes.
    // These handlers are GLOBAL (unlike the view components, App never
    // unmounts), so they also own ending the run lifecycle: runEnded keeps the
    // persistent Stop control honest, and finalizeLastMessage un-sticks the
    // transcript's streaming flag when a run finishes while another view is open.
    // Each finished run's cost, sent once its calls have settled: copied to the
    // cloud account whichever session or view is on screen.
    // Confirmed only once delivered or skipped on purpose, so the backend stops
    // replaying it; one that failed to upload stays on disk and is replayed on
    // the next connect.
    // An opt-out an earlier build kept here moves to the main process, which
    // stamps it on each run as it ends and checks it before every upload.
    // Until it has, the main process counts syncing as off, so no run ends stamped on.
    void migrateSyncOptOut(cloudBridge(), storedSyncOptOut);
    socket.on('run:accounting', (data: AccountedRun) => {
      void mirrorAndConfirm(cloudMirror, data, (id) => socket.emit('run:accounting:ack', { id }));
    });
    socket.on('run:unrecorded', (data: { sessionId: string; files: string[]; count: number }) => { dispatch(runUnrecorded(data)); });
    socket.on('session:error', (data: { sessionId?: string; error?: string }) => {
      // The plan's own limit: say so with Manage usage first, besides the run's error line.
      if (isUsageLimitMessage(data?.error)) window.dispatchEvent(new CustomEvent('cascade:chatgpt-usage-limit'));
      // Told in its chat. One without is told above everything.
      if (data?.sessionId) dispatch(runStopped({ sessionId: data.sessionId, of: 'failed', why: data.error }));
      else dispatch(setBackendError(data?.error ? `Run failed: ${data.error}` : 'Run failed — check your model/key and try again.'));
      dispatch(clearQuestions(data?.sessionId));
      // Only end/finalize if this event belongs to the run/session actually
      // being tracked right now — otherwise a background session finishing
      // (or erroring) clobbered the Stop control and transcript of whatever
      // DIFFERENT session the user had since switched to.
      if (!data?.sessionId || data.sessionId === runSessionIdRef.current) dispatch(runEnded());
      if (!data?.sessionId || data.sessionId === sessionIdRef.current) dispatch(finalizeLastMessage({}));
      if (data?.sessionId) dispatch(saidChanged({ type: 'over', sessionId: data.sessionId, steered: undefined, well: false }));
      if (data?.sessionId) runOver(socket, data.sessionId);
      tellIfAway('A run stopped with a problem.');
    });
    socket.on('session:complete', (data: { sessionId?: string; result?: { output?: string; steered?: Said[]; costByFeature?: Record<string, number>; usage?: { costUnknown?: boolean }; limit?: 'run' | 'day' | 'chat' | 'tokens' }; stopped?: boolean } | undefined) => {
      dispatch(setBackendError(null));
      // Only for the session that finished. A background session completing
      // used to wipe the prompt belonging to a DIFFERENT run that was still
      // parked — taking away the only way to answer it, so that section then
      // waited out its full timeout and failed.
      dispatch(clearQuestions(data?.sessionId));
      if (data?.sessionId) dispatch(runFinished({ sessionId: data.sessionId, parts: data.result?.costByFeature, costUnknown: data.result?.usage?.costUnknown }));
      if (data?.sessionId && data.result?.limit) dispatch(runStopped({ sessionId: data.sessionId, of: data.result.limit }));
      if (!data?.sessionId || data.sessionId === runSessionIdRef.current) dispatch(runEnded());
      if (!data?.sessionId || data.sessionId === sessionIdRef.current) {
        dispatch(finalizeLastMessage({ finalOutput: data?.result?.output, stopped: data?.stopped }));
        if (data?.result?.output) answerArrived(splitThinking(data.result.output).answer);
      }
      if (data?.sessionId) dispatch(saidChanged({ type: 'over', sessionId: data.sessionId, steered: data.result?.steered, well: !data.stopped }));
      if (data?.sessionId) runOver(socket, data.sessionId);
      tellIfAway('Your run is done.');
    });

    // A dangerous tool escalated to the user — show the approval modal. The
    // modal answers with `permission:decision`, resolving the blocked run.
    socket.on('permission:closed', (data: { requestId?: string }) => {
      if (data?.requestId) dispatch(dequeueApproval(data.requestId));
    });
    socket.on('permission:user-required', (data: {
      sessionId?: string; id: string; toolName: string; input?: Record<string, unknown>;
      requestedBy?: string; subtaskContext?: string; sectionContext?: string;
      trail?: Array<{ tier: 'T2' | 'T1'; verdict: 'approve' | 'deny' | 'unsure'; reason?: string }>;
      risk?: { level: string; reason: string }; unrecorded?: string;
      commandSummary?: string; localOnly?: boolean;
    }) => {
      if (!data?.id || !data?.toolName) return;
      tellIfAway('A run needs your approval to go on.');
      dispatch(enqueueApproval({
        id: data.id, sessionId: data.sessionId, toolName: data.toolName, input: data.input,
        requestedBy: data.requestedBy, subtaskContext: data.subtaskContext,
        sectionContext: data.sectionContext, trail: data.trail,
        commandSummary: !data.localOnly && typeof data.commandSummary === 'string' ? data.commandSummary : undefined,
        ...(data.risk?.level === 'risky' ? { because: data.risk.reason } : {}), unrecorded: data.unrecorded,
      }));
    });

    return () => { leavePlaces(); leaveLooks(); socket.disconnect(); };
  }, [backendPort, authToken, dispatch]);

  // What the user said to go next goes by itself once its run is over, whichever view is open.
  const { sendWaiting } = useAsk(socketRef.current);
  const next = useAppSelector((s) => goesNow(s.app)?.id);
  useEffect(() => { if (next && socketRef.current) sendWaiting(next); }, [next]); // eslint-disable-line react-hooks/exhaustive-deps

  // Age out transient peer-communication edges (~2.5s lifetime).
  useEffect(() => {
    const t = setInterval(() => dispatch(expirePeerEdges(Date.now() - 2500)), 1000);
    return () => clearInterval(t);
  }, [dispatch]);

  // Show onboarding full-screen on first run
  if (!onboardingDone) {
    // The notice rides into onboarding rather than a toast: this is the screen
    // the user has been sent to BECAUSE their provider was removed, so the
    // explanation belongs next to the thing they are being asked to redo.
    return <OnboardingView notice={migrationNotice} initialWorkspace={savedWorkspace} onSetUp={() => setMigrationNotice(undefined)} />;
  }

  return (
    <div className="cx-win">
      {/* The onboarding path above only runs when NOTHING usable is left. The
          common case is a provider removed while others remain — onboarding
          never opens, and routing the notice only there meant the majority of
          affected users saw no explanation at all for a vanished key or a
          reset tier pin. */}
      {migrationNotice && (
        <div role="status" style={{
          display: 'flex', alignItems: 'center', gap: 12,
          padding: '8px 14px', fontSize: 13,
          background: 'var(--bg-elev)', color: 'var(--text-dim)',
          borderBottom: '1px solid var(--border)',
        }}>
          <span style={{ flex: 1 }}>{migrationNotice}</span>
          <button
            type="button"
            onClick={() => setMigrationNotice(undefined)}
            style={{
              background: 'none', border: 'none', cursor: 'pointer',
              color: 'var(--text-dim)', fontSize: 12, padding: '2px 6px',
            }}
          >
            Dismiss
          </button>
        </div>
      )}
      <TitleBar canCollapse={!mustRail} />
      {backendError && (
        <div role="alert" style={{
          display: 'flex', alignItems: 'center', gap: 10, padding: '8px 14px',
          background: 'var(--danger-soft, #2a1015)', color: 'var(--danger, #ff6b81)',
          borderBottom: '1px solid var(--danger, #ff6b81)', fontSize: 12.5, flexShrink: 0,
        }}>
          <span style={{ flex: 1 }}>{backendError}</span>
          <button onClick={() => dispatch(setBackendError(null))} title="Dismiss"
            style={{ background: 'none', border: 'none', color: 'inherit', cursor: 'pointer', fontSize: 15, lineHeight: 1, padding: 0 }}>×</button>
        </div>
      )}
      {/* position: relative anchors the absolutely-positioned Why panel to the
          content area (below the title bar) so its close button is never hidden
          under the draggable title strip / native window controls. */}
      <div style={{ display: 'flex', flex: 1, overflow: 'hidden', position: 'relative' }}>
        <Sidebar socket={socketRef.current} rail={mustRail || sessionSidebarCollapsed} />
        <div className="cx-main">
          <MainContent socket={socketRef.current} />
          <BottomPanel />
        </div>
        <WhyPanel />
      </div>
      {showSettings && <SettingsView socket={socketRef.current} />}
      <RelayConsentModal />
      <ChatGptNotices />
      <RelayRunBanner />
      <WorkspaceConsentModal />
      <WorkspaceServingBanner />
      <ContinueModal />
      <CommandPalette socket={socketRef.current} />
      <ContextMenu socket={socketRef.current} />
      <QuestionInCorner socket={socketRef.current} />
    </div>
  );
}
