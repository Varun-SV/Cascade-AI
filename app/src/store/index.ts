import type { Place } from '../lib/places.js';
import { configureStore, createSlice, PayloadAction } from '@reduxjs/toolkit';
import { loadDrafts, saveDrafts } from '../lib/drafts.js';
import { saidReducer, tookIn, withLatest, type Said, type SaidAction, type SaidState } from '@cascade/steering';
import { useDispatch, useSelector } from 'react-redux';
import type { Beside, Crew } from '../lib/run-facts.js';
import type { FileChange } from '../lib/changes.js';
import { sameFolder } from '../lib/projects.js';

// ─── Types ────────────────────────────────────────────────────────────────────
export type ViewMode = 'onboarding' | 'chat' | 'code' | 'browser' | 'insights';
export type ThemePref = 'system' | 'light' | 'dark' | 'midnight';

export interface AgentNode {
  id: string;
  tier: 'T1' | 'T2' | 'T3';
  label: string;
  // BLOCKED = never ran because upstream work failed. Terminal, and NOT an
  // error — it is the scheduler saving the user from paying for work that
  // could not have succeeded.
  status: 'IDLE' | 'ACTIVE' | 'COMPLETED' | 'FAILED' | 'ESCALATED' | 'BLOCKED';
  progressPct?: number;
  currentAction?: string;
  /** Graph identity ("s1"), distinct from `id` which is the runtime tier id. */
  nodeId?: string;
  /** Graph node ids this one waited for. */
  dependsOn?: string[];
  /** Which execution wave it ran in — nodes sharing one ran in parallel. */
  waveId?: number;
  /** Titles of the upstream work that stopped it. BLOCKED nodes only. */
  blockedBy?: string[];
  parentId?: string;
  stream?: string;
  /** What the node's model thought, its calls in order (`tier:thinking`). */
  thinking?: string;
  /** Each model call's thinking so far, by call number; `thinking` joins them. */
  thinkingCalls?: Record<number, string>;
  /** The model serving this node (`provider:id`), once the tier resolved it. */
  model?: string;
  /** The run/session this node belongs to — lets the graph show only the
   * active session's own nodes instead of every node from every past run. */
  sessionId?: string;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  model?: string;
  timestamp: number;
  streaming?: boolean;
  /** Keep progress replies readable in this window after the run ends, outside the conversation sent to the model. */
  progressReplies?: Said[];
  /** Files sent with the message, kept by the local backend. */
  attachments?: ChatAttachmentRef[];
}

/** An image or document kept by the local backend (GET /api/attachments/:id). */
export interface ChatAttachmentRef {
  id: string;
  kind: 'image' | 'document';
  mime: string;
  filename: string | null;
}

/** A message waiting in the composer: a chat handed over from the web lands here, to send. */
export interface ComposerDraft {
  sessionId: string;
  prompt: string;
  attachments: ChatAttachmentRef[];
}

export interface RuntimeSession {
  sessionId: string;
  title: string;
  workspacePath: string;
  status: 'ACTIVE' | 'COMPLETED' | 'FAILED';
  startedAt: string;
  updatedAt: string;
  latestPrompt?: string;
  isGlobal?: boolean;
}

/** A tool-approval request escalated to the user for a decision. */
export interface PendingApproval {
  id: string;
  sessionId?: string;
  toolName: string;
  input?: Record<string, unknown>;
  requestedBy?: string;
  subtaskContext?: string;
  sectionContext?: string;
  /** Advisory verdicts recorded by T2/T1 as the request escalated. */
  trail?: Array<{ tier: 'T2' | 'T1'; verdict: 'approve' | 'deny' | 'unsure'; reason?: string }>;
  /** What makes it risky, where that is known: "deletes dist". */
  because?: string;
  commandSummary?: string;
  /** Auto mode is on, but asks about every change: why the project could not be recorded. */
  unrecorded?: string;
}

export interface AppState {
  view: ViewMode;
  connected: boolean;
  reconnecting: boolean;
  backendError: string | null;
  showSettings: boolean;
  /** The section it opens at, where something leads there. */
  /** Anew each time one is asked for, though it is the same: they may be open at another by then. */
  settingsAt: { section: string } | null;
  backendPort: number;
  authToken: string;
  sessionId: string | null;
  sessionTitle: string;
  activeModel: { t1: string; t2: string; t3: string; chat: string };
  agents: AgentNode[];
  messages: ChatMessage[];
  workspacePath: string;
  terminalVisible: boolean;
  /** Directory the integrated terminal should open in (falls back to workspacePath). */
  terminalCwd: string | null;
  codeChatVisible: boolean;
  themePref: ThemePref;
  themeDark: boolean;
  // v0.12.0 additions
  sessions: RuntimeSession[];
  activeSessionId: string | null;
  sessionSidebarCollapsed: boolean;
  onboardingDone: boolean;
  /** Tool-approval requests awaiting the user's decision (FIFO). */
  pendingApprovals: PendingApproval[];
  /** Whether the agents stand beside the chat on screen, as chosen for it (lib/run-facts.ts). */
  beside: Beside;
  /** What of the two is there: who works on it, or what they changed. */
  besideTab: 'agents' | 'changes';
  /** What the runs of the chat on screen did to the files, and which of them is looked at. */
  changes: { sessionId: string; folder: string; files: FileChange[] } | null;
  /** Each update is a new object even when the same page changed again. */
  liveSite: { sessionId: string; folder: string; page?: string; assets?: string[] } | null;
  changesFile: string | null;
  /** A file to be opened in the editor, once that is there. */
  codeFile: string | null;
  /** Who worked on the last run of each chat: `agents` keeps those of all its runs. */
  crews: Record<string, Crew>;
  /** Agent node selected in the graph (shows its live detail panel). */
  selectedNodeId: string | null;
  /** Transient peer-communication edges, auto-expired shortly after arriving. */
  peerEdges: PeerEdge[];
  /** Manual routing override — pins the run's root tier (Auto = classifier decides). */
  forceTier: 'auto' | 'T1' | 'T2' | 'T3';
  /** Where the next message works: the open folder, or a sandbox in this window. */
  place: Place;
  /**
   * A run is in flight. Store-level (NOT component state) so the Stop control
   * survives view switches — views are conditionally mounted, so any useState
   * tracking this dies the moment the user leaves the view that started the run.
   */
  /** Another chat's folder is being opened, for that chat: what is on screen is the one before it. */
  opening: boolean;
  runActive: boolean;
  /** For display only. A new run always requires a fresh confirmation. */
  completeActive: boolean;
  /** The sessionId of the in-flight run — the target for session:halt. */
  runSessionId: string | null;
  /** Its answer so far, whichever session is on screen: opening its own shows it. */
  answerSoFar: string;
  /** Node ids hidden from the graph via "Clean up session" — a
   * non-destructive view filter, not a delete (a later run can still add
   * fresh nodes with new ids). */
  dismissedNodeIds: string[];
  /** T1's plan paused at the boardroom gate — renders the plan-review modal. */
  pendingPlan: PendingPlan | null;
  /**
   * Sections that stopped and asked a question — a QUEUE, oldest first.
   *
   * Not one slot: the SDK keys parked escalations by requestId precisely
   * because a Complex wave dispatches sections concurrently, so two can be
   * waiting at once. A single slot dropped the first, and answering the visible
   * prompt left the hidden section parked until its timeout.
   */
  pendingEscalations: PendingEscalation[];
  /** Per-session decision trails from `run:why`, keyed by sessionId. */
  whyBySession: Record<string, WhyReport>;
  /** What its last run cost by its parts, and whether that is all of it: by chat, as the report is. Not there while one goes on. */
  finished: Record<string, { parts: Record<string, number> | null; costUnknown: boolean }>;
  /** By chat: why its last run has no answer, or only part of one. Not there while one goes on. */
  /** What a run could not record as it began, so that it can't be undone: a few of the files, and how many. By chat. */
  unrecorded: Record<string, { files: string[]; count: number }>;
  stops: Record<string, { of: 'failed' | 'run' | 'day' | 'chat' | 'tokens'; why: string }>;
  /** The Why panel (run inspector) slide-over is open. */
  showWhyPanel: boolean;
  /** Ring buffer of agent-to-agent comms for the bottom-panel feed. */
  commsEvents: CommsEvent[];
  /** Which bottom-panel tab is active when the panel is visible. */
  bottomTab: 'terminal' | 'comms';
  /** The command palette (Ctrl/Cmd+K) is open. */
  showPalette: boolean;
  /** The "Continue elsewhere" handoff modal (web ↔ desktop) is open. */
  showContinue: boolean;
  /** Messages waiting to be sent, by session: kept until sent, across restarts (lib/drafts.ts). */
  composerDrafts: Record<string, ComposerDraft>;
  /** What the user said while runs were going, and where each stands (src/core/steering/standing.ts). */
  said: SaidState;
}

/** A live T3↔T3 / T2↔T2 message, drawn as a transient edge in the graph. */
export interface PeerEdge {
  id: string;
  fromId: string;
  toId: string;
  syncType?: string;
  at: number;
}

/** One section of a boardroom plan (mirrors the CLI's PlanApprovalSection). */
export interface PlanSection {
  sectionId?: string;
  sectionTitle: string;
  description?: string;
  t3Subtasks?: unknown[];
  dependsOn?: string[];
}

/** T1's proposed plan, paused at the boardroom gate awaiting the user. */
export interface PendingPlan {
  sessionId?: string;
  taskId: string;
  plan: { complexity?: string; reasoning?: string; sections: PlanSection[] };
  t2Count: number;
  t3Count: number;
  estCostUsd: number;
  critique?: string;
  summary?: string;
}

/**
 * A section that ended ESCALATED and is now waiting on the user.
 *
 * Distinct from PendingPlan in one way that matters: silence here is not
 * consent. The SDK fails the section when `timeoutMs` elapses, because an
 * escalation exists precisely because a worker was NOT confident.
 */
export interface PendingEscalation {
  sessionId?: string;
  taskId: string;
  /** Identifies WHICH parked section this answers — a Complex run dispatches
   *  sections concurrently, so more than one can be waiting at once. */
  requestId?: string;
  sectionId: string;
  sectionTitle: string;
  /** What this section was asked to do. A title alone ("Main Task") names the
   *  work no better than its id does. Optional — an older server omits it. */
  goal?: string;
  /** What only the person can answer, where that is why it stopped. */
  question?: string;
  issues: string[];
  summary: string;
  /** Where the section sits in T1's plan (1-based). Absent on a run with no plan, or from an older server. */
  position?: { index: number; of: number };
  timeoutMs: number;
  /** Client clock at arrival — the modal counts down from here, not from mount. */
  receivedAt: number;
}

/**
 * Identity of a parked escalation. `requestId` when the server supplies it;
 * `sectionId` is the fallback for a server that predates the id.
 */
export function escalationKey(e: { requestId?: string; sectionId?: string }): string {
  return e.requestId ?? `section:${e.sectionId ?? ''}`;
}

/** The decision trail + economics of a session's most recent run (/why). */
export interface WhyReport {
  sessionId: string;
  capturedAt: string;
  decisions: Array<{ at: string; kind: 'complexity' | 'model' | 'failover' | 'escalation'; detail: string }>;
  savedUsd: number;
  savedPct: number;
  totalCostUsd: number;
  totalTokens: number;
  costByTier: Record<string, number>;
  durationMs?: number;
}

/** One agent-to-agent communication, shown in the bottom-panel Comms feed. */
export interface CommsEvent {
  id: string;
  at: number;
  fromId: string;
  toId?: string;
  syncType: string;
  payload?: string;
  sessionId?: string;
}

const initialState: AppState = {
  view: 'chat',
  connected: false,
  reconnecting: false,
  backendError: null,
  showSettings: false,
  settingsAt: null,
  backendPort: 0,
  authToken: '',
  sessionId: null,
  sessionTitle: 'Cascade AI',
  activeModel: { t1: 'auto', t2: 'auto', t3: 'auto', chat: 'auto' },
  agents: [],
  messages: [],
  workspacePath: '',
  terminalVisible: false,
  terminalCwd: null,
  codeChatVisible: false,
  themePref: 'system',
  themeDark: true,
  sessions: [],
  activeSessionId: null,
  sessionSidebarCollapsed: false,
  onboardingDone: true, // assume done until we check IPC; avoids onboarding flash
  pendingApprovals: [],
  beside: 'auto',
  besideTab: 'agents',
  changes: null,
  liveSite: null,
  changesFile: null,
  codeFile: null,
  crews: {},
  selectedNodeId: null,
  peerEdges: [],
  forceTier: 'auto',
  place: 'here',
  opening: false,
  runActive: false,
  completeActive: false,
  runSessionId: null,
  answerSoFar: '',
  dismissedNodeIds: [],
  pendingPlan: null,
  pendingEscalations: [],
  whyBySession: {},
  finished: {},
  unrecorded: {},
  stops: {},
  showWhyPanel: false,
  commsEvents: [],
  bottomTab: 'terminal',
  showPalette: false,
  showContinue: false,
  composerDrafts: loadDrafts(),
  said: [],
};

/** The answer being written, in the session on screen: saved ones do not have it yet. */
function showAnswerSoFar(state: AppState): void {
  if (!state.runActive || state.runSessionId !== state.sessionId) return;
  const last = state.messages.at(-1);
  if (last?.role === 'assistant' && last.streaming) last.content = state.answerSoFar;
  else if (last?.role === 'user') state.messages.push({ id: crypto.randomUUID(), role: 'assistant', content: state.answerSoFar, timestamp: Date.now(), streaming: true });
}

/** An agent as it stands now. What a status update leaves out stays: its stream and thinking, never sent again, and its model, sent once known. */
function takeAgent(state: AppState, now: AgentNode): void {
  const crew = state.runActive && now.sessionId === state.runSessionId ? state.crews[now.sessionId ?? ''] : undefined;
  if (crew && !crew.ids.includes(now.id)) crew.ids.push(now.id);
  const i = state.agents.findIndex((a) => a.id === now.id);
  const had = state.agents[i];
  if (!had) { state.agents.push(now); return; }
  state.agents[i] = { ...now, stream: had.stream, thinking: had.thinking, thinkingCalls: had.thinkingCalls, model: now.model ?? had.model };
}

/** What an agent thinks, call by call, for its detail panel. */
function takeThought(state: AppState, id: string, call: number, now: (had: string) => string): void {
  const node = state.agents.find((a) => a.id === id);
  if (!node) return;
  const calls = { ...node.thinkingCalls, [call]: now(node.thinkingCalls?.[call] ?? '') };
  node.thinkingCalls = calls;
  node.thinking = Object.keys(calls).map(Number).sort((a, b) => a - b).map((k) => calls[k]!.trim()).filter(Boolean).join('\n\n');
}

// ─── Slice ────────────────────────────────────────────────────────────────────
const appSlice = createSlice({
  name: 'app',
  initialState,
  reducers: {
    setView(state, action: PayloadAction<ViewMode>) {
      state.view = action.payload;
    },
    setConnected(state, action: PayloadAction<boolean>) {
      state.connected = action.payload;
    },
    setReconnecting(state, action: PayloadAction<boolean>) {
      state.reconnecting = action.payload;
    },
    setBackendError(state, action: PayloadAction<string | null>) {
      state.backendError = action.payload;
    },
    openSettingsAt(state, action: PayloadAction<string>) {
      state.showSettings = true;
      state.settingsAt = { section: action.payload };
    },
    setShowSettings(state, action: PayloadAction<boolean>) {
      state.showSettings = action.payload;
      state.settingsAt = null;
    },
    setMeta(state, action: PayloadAction<{ port: number; token: string }>) {
      state.backendPort = action.payload.port;
      state.authToken = action.payload.token;
    },
    setSessionId(state, action: PayloadAction<string | null>) {
      state.sessionId = action.payload;
    },
    setAgents(state, action: PayloadAction<AgentNode[]>) {
      state.agents = action.payload;
    },
    upsertAgent(state, action: PayloadAction<AgentNode>) { takeAgent(state, action.payload); },
    // Per-node live output (every tier), shown in the node-detail panel.
    appendAgentStream(state, action: PayloadAction<{ id: string; text: string }>) {
      const node = state.agents.find((a) => a.id === action.payload.id);
      if (node) node.stream = (node.stream ?? '') + action.payload.text;
    },
    // A streamed piece of a call's thinking is appended; the call's `done`
    // event carries all of it and replaces what streamed.
    mergeAgentThinking(state, action: PayloadAction<{ id: string; call: number; text: string; done: boolean }>) {
      const { id, call, text, done } = action.payload;
      takeThought(state, id, call, (had) => (done ? text.trim() : had + text));
    },
    runFinished(state, action: PayloadAction<{ sessionId: string; parts?: Record<string, number>; costUnknown?: boolean }>) {
      const { sessionId, parts = null, costUnknown = false } = action.payload;
      state.finished[sessionId] = { parts, costUnknown };
      // Of the run before, wherever this one was started.
      delete state.stops[sessionId];
    },
    runUnrecorded(state, action: PayloadAction<{ sessionId: string; files: string[]; count: number }>) {
      const { sessionId, files, count } = action.payload;
      // None: another run has begun, perhaps by another window.
      if (count) state.unrecorded[sessionId] = { files, count }; else delete state.unrecorded[sessionId];
    },
    runStopped(state, action: PayloadAction<{ sessionId: string; of: AppState['stops'][string]['of']; why?: string }>) {
      const { sessionId, of, why = '' } = action.payload;
      state.stops[sessionId] = { of, why };
    },
    setOpening(state, action: PayloadAction<boolean>) {
      state.opening = action.payload;
    },
    setBeside(state, action: PayloadAction<Beside>) {
      state.beside = action.payload;
    },
    setBesideTab(state, action: PayloadAction<AppState['besideTab']>) {
      state.besideTab = action.payload;
    },
    changesCame(state, action: PayloadAction<NonNullable<AppState['changes']>>) {
      state.changes = action.payload;
      if (!state.runActive && state.liveSite?.sessionId === action.payload.sessionId) state.liveSite = null;
    },
    siteChanged(state, action: PayloadAction<NonNullable<AppState['liveSite']>>) {
      const site = action.payload;
      if (state.runSessionId === site.sessionId && sameFolder(site.folder, state.workspacePath)) state.liveSite = site;
    },
    pickChange(state, action: PayloadAction<string | null>) {
      state.changesFile = action.payload;
    },
    openInCode(state, action: PayloadAction<string>) {
      state.codeFile = action.payload;
      state.view = 'code';
    },
    openedInCode(state) {
      state.codeFile = null;
    },
    selectNode(state, action: PayloadAction<string | null>) {
      state.selectedNodeId = action.payload;
    },
    // "Clean up session" — hide (not delete) every terminal-status node
    // belonging to the given session, so the graph reads clean without
    // losing the underlying data if the user scrolls back through history.
    dismissCompletedNodes(state, action: PayloadAction<string>) {
      const toHide = state.agents
        .filter((a) => a.sessionId === action.payload && (a.status === 'COMPLETED' || a.status === 'FAILED' || a.status === 'ESCALATED' || a.status === 'BLOCKED'))
        .map((a) => a.id);
      for (const id of toHide) {
        if (!state.dismissedNodeIds.includes(id)) state.dismissedNodeIds.push(id);
      }
    },
    addPeerEdge(state, action: PayloadAction<PeerEdge>) {
      state.peerEdges.push(action.payload);
      if (state.peerEdges.length > 40) state.peerEdges.splice(0, state.peerEdges.length - 40);
    },
    expirePeerEdges(state, action: PayloadAction<number>) {
      state.peerEdges = state.peerEdges.filter((e) => e.at > action.payload);
    },
    setPlace(state, action: PayloadAction<Place>) {
      state.place = action.payload;
    },
    setForceTier(state, action: PayloadAction<'auto' | 'T1' | 'T2' | 'T3'>) {
      state.forceTier = action.payload;
    },
    // Run lifecycle — dispatched wherever a run starts (lib/useAsk.ts) and
    // ended by the GLOBAL session:complete/session:error handlers in App.tsx.
    runStarted(state, action: PayloadAction<{ sessionId: string; completeAutonomous?: boolean }>) {
      const { sessionId } = action.payload;
      state.liveSite = null;
      const last = state.crews[sessionId]?.ids ?? state.agents.filter((a) => a.sessionId === sessionId);
      state.crews[sessionId] = { ids: [], before: last.length };
      delete state.finished[sessionId];
      delete state.stops[sessionId];
      delete state.unrecorded[sessionId];
      state.runActive = true;
      state.completeActive = action.payload.completeAutonomous === true;
      state.runSessionId = sessionId;
      state.answerSoFar = '';
      // Those at work now are what there is to see.
      if (sessionId === (state.activeSessionId ?? state.sessionId)) state.besideTab = 'agents';
      state.said = saidReducer(state.said, { type: 'began', sessionId: action.payload.sessionId });
    },
    answerGrew(state, action: PayloadAction<{ sessionId: string; text: string }>) {
      if (action.payload.sessionId !== state.runSessionId) return;
      state.answerSoFar += action.payload.text;
      showAnswerSoFar(state);
    },
    // Corrected: it reads like this now. With no text yet, what is written next takes the place of what is there.
    answerReplaced(state, action: PayloadAction<{ sessionId: string; text: string }>) {
      if (action.payload.sessionId !== state.runSessionId) return;
      state.answerSoFar = action.payload.text;
      if (action.payload.text) showAnswerSoFar(state);
    },
    // A session was opened whose run is going on, in this window or one that was reloaded: as far as it has come.
    runShown(state, action: PayloadAction<{ sessionId: string; completeAutonomous?: boolean; text: string; agents: AgentNode[]; thinking: Array<{ id: string; call: number; text: string }> }>) {
      const { sessionId, text, agents, thinking } = action.payload;
      if (state.runActive && state.runSessionId !== sessionId) return;
      state.runActive = true;
      state.completeActive = action.payload.completeAutonomous === true;
      state.runSessionId = sessionId;
      state.answerSoFar = text;
      showAnswerSoFar(state);
      // A window that saw the start of it may have missed the rest: its line was down.
      for (const agent of agents) takeAgent(state, agent);
      for (const { id, call, text: latest } of thinking) takeThought(state, id, call, (had) => withLatest(had, latest));
    },
    saidChanged(state, action: PayloadAction<SaidAction>) {
      const act = action.payload;
      state.said = saidReducer(state.said, act);
      // What went into the answer stands between the request and that answer, as the saved session has it.
      if (act.type !== 'over' || act.sessionId !== state.sessionId || state.messages.at(-1)?.role !== 'assistant') return;
      const replies = (act.steered ?? []).filter((s) => s.status === 'answered');
      if (replies.length) state.messages.at(-1)!.progressReplies = replies;
      const added = (act.steered ?? []).filter(tookIn);
      state.messages.splice(-1, 0, ...added.map((s) => ({ id: s.id, role: 'user' as const, content: s.text, timestamp: Date.now() })));
    },
    runEnded(state) {
      state.runActive = false;
      state.completeActive = false;
      state.runSessionId = null;
      state.answerSoFar = '';
    },
    appendMessage(state, action: PayloadAction<ChatMessage>) {
      state.messages.push(action.payload);
    },
    // Resume a stored session: replace the live transcript wholesale and make
    // the session current, so the next send continues it server-side.
    loadTranscript(state, action: PayloadAction<{ sessionId: string; messages: ChatMessage[] }>) {
      // Another chat: what was chosen for the last one does not hold for it.
      if (state.sessionId !== action.payload.sessionId) { state.beside = 'auto'; state.besideTab = 'agents'; state.changesFile = null; state.selectedNodeId = null; }
      state.messages = action.payload.messages;
      state.sessionId = action.payload.sessionId;
      state.activeSessionId = action.payload.sessionId;
      showAnswerSoFar(state);
    },
    /**
     * The run is over: the answer is what it came to in the end. That can be more than was written
     * out, as what follows it (the second look, a note on the budget) is added when it is done. A
     * run that was stopped keeps what was written out.
     */
    finalizeLastMessage(state, action: PayloadAction<{ finalOutput?: string; stopped?: boolean }>) {
      const last = state.messages[state.messages.length - 1];
      if (last?.role === 'assistant') {
        const { finalOutput, stopped } = action.payload;
        if (finalOutput && !(stopped && last.content)) {
          // What the model thought stands only in what was written out.
          const thought = finalOutput.includes('<think>') ? '' : /^(?:\s*<think>[\s\S]*?<\/think>\s*)+/.exec(last.content)?.[0] ?? '';
          last.content = thought + finalOutput;
        }
        last.streaming = false;
      }
    },
    setWorkspacePath(state, action: PayloadAction<string>) {
      if (!sameFolder(state.workspacePath, action.payload)) state.liveSite = null;
      state.workspacePath = action.payload;
    },
    toggleTerminal(state) {
      state.terminalVisible = !state.terminalVisible;
    },
    // "Open Terminal Here" from the file explorer: point the PTY at the
    // folder and make sure the bottom panel is showing.
    openTerminalAt(state, action: PayloadAction<string>) {
      state.terminalCwd = action.payload;
      state.terminalVisible = true;
    },
    toggleCodeChat(state) {
      state.codeChatVisible = !state.codeChatVisible;
    },
    setTheme(state, action: PayloadAction<{ preference: ThemePref; dark: boolean }>) {
      state.themePref = action.payload.preference;
      state.themeDark = action.payload.dark;
    },
    setActiveModel(state, action: PayloadAction<Partial<{ t1: string; t2: string; t3: string }>>) {
      state.activeModel = { ...state.activeModel, ...action.payload };
    },
    setActiveModelT1(state, action: PayloadAction<string>) {
      state.activeModel.t1 = action.payload;
    },
    setActiveModelChat(state, action: PayloadAction<string>) {
      state.activeModel.chat = action.payload;
    },
    // Session sidebar
    setSessions(state, action: PayloadAction<RuntimeSession[]>) {
      state.sessions = action.payload;
    },
    setActiveSessionId(state, action: PayloadAction<string | null>) {
      state.activeSessionId = action.payload;
    },
    removeSession(state, action: PayloadAction<string>) {
      state.sessions = state.sessions.filter((s) => s.sessionId !== action.payload);
      if (state.activeSessionId === action.payload) state.activeSessionId = null;
      delete state.composerDrafts[action.payload];
      delete state.crews[action.payload];
      delete state.finished[action.payload];
      state.said = state.said.filter((s) => s.sessionId !== action.payload);
    },
    toggleSessionSidebar(state) {
      state.sessionSidebarCollapsed = !state.sessionSidebarCollapsed;
    },
    setSessionSidebarCollapsed(state, action: PayloadAction<boolean>) {
      state.sessionSidebarCollapsed = action.payload;
    },
    // Tool approvals
    enqueueApproval(state, action: PayloadAction<PendingApproval>) {
      if (!state.pendingApprovals.some((a) => a.id === action.payload.id)) {
        state.pendingApprovals.push(action.payload);
      }
    },
    dequeueApproval(state, action: PayloadAction<string>) {
      state.pendingApprovals = state.pendingApprovals.filter((a) => a.id !== action.payload);
    },
    // Onboarding
    setOnboardingDone(state, action: PayloadAction<boolean>) {
      state.onboardingDone = action.payload;
      if (action.payload && state.view === 'onboarding') state.view = 'chat';
    },
    // Boardroom plan review
    setPendingPlan(state, action: PayloadAction<PendingPlan | null>) {
      state.pendingPlan = action.payload;
    },
    // Section escalation awaiting the user — appended to the queue. A
    // re-delivery of one already queued (reconnect replay) updates in place
    // rather than asking the same question twice.
    enqueueEscalation(state, action: PayloadAction<PendingEscalation>) {
      const key = escalationKey(action.payload);
      const i = state.pendingEscalations.findIndex((e) => escalationKey(e) === key);
      if (i >= 0) state.pendingEscalations[i] = action.payload;
      else state.pendingEscalations.push(action.payload);
    },
    /** Drop one by identity — the answered one, or the one that timed out. */
    dequeueEscalation(state, action: PayloadAction<{ requestId?: string; sectionId?: string }>) {
      const key = escalationKey(action.payload);
      state.pendingEscalations = state.pendingEscalations.filter((e) => escalationKey(e) !== key);
    },
    /**
     * The run of a session is over, and with it all that it asked: a tool, its plan, a section that stopped.
     * Another one may be waiting for its answers still, and those are the only way to give them. Of an
     * event that names no session, all go.
     */
    clearQuestions(state, action: PayloadAction<string | undefined>) {
      const id = action.payload;
      const stays = (asked: { sessionId?: string }): boolean => !!id && !!asked.sessionId && asked.sessionId !== id;
      state.pendingApprovals = state.pendingApprovals.filter(stays);
      state.pendingEscalations = state.pendingEscalations.filter(stays);
      if (state.pendingPlan && !stays(state.pendingPlan)) state.pendingPlan = null;
    },
    // Why panel (run inspector)
    setWhyReport(state, action: PayloadAction<WhyReport>) {
      state.whyBySession[action.payload.sessionId] = action.payload;
    },
    setShowWhyPanel(state, action: PayloadAction<boolean>) {
      state.showWhyPanel = action.payload;
    },
    // Comms feed
    appendCommsEvent(state, action: PayloadAction<CommsEvent>) {
      state.commsEvents.push(action.payload);
      if (state.commsEvents.length > 200) state.commsEvents.splice(0, state.commsEvents.length - 200);
    },
    clearCommsEvents(state) {
      state.commsEvents = [];
    },
    setBottomTab(state, action: PayloadAction<'terminal' | 'comms'>) {
      state.bottomTab = action.payload;
    },
    // Bottom panel visibility with a specific tab (Comms button, palette).
    openBottomTab(state, action: PayloadAction<'terminal' | 'comms'>) {
      state.bottomTab = action.payload;
      state.terminalVisible = true;
    },
    // Command palette
    setShowPalette(state, action: PayloadAction<boolean>) {
      state.showPalette = action.payload;
    },
    // Continue-elsewhere handoff modal
    setShowContinue(state, action: PayloadAction<boolean>) {
      state.showContinue = action.payload;
    },
    saveComposerDraft(state, action: PayloadAction<ComposerDraft>) {
      state.composerDrafts[action.payload.sessionId] = action.payload;
    },
    clearComposerDraft(state, action: PayloadAction<string>) {
      delete state.composerDrafts[action.payload];
    },
  },
});

export const {
  setView, setConnected, setReconnecting, setBackendError, setShowSettings, openSettingsAt, setMeta, setSessionId,
  saveComposerDraft, clearComposerDraft,
  setAgents, upsertAgent, appendMessage, finalizeLastMessage, loadTranscript,
  setWorkspacePath, toggleTerminal, openTerminalAt, toggleCodeChat, setTheme, setActiveModel, setActiveModelT1, setActiveModelChat,
  setSessions, setActiveSessionId, removeSession, toggleSessionSidebar, setSessionSidebarCollapsed,
  enqueueApproval, dequeueApproval, clearQuestions,
  appendAgentStream, mergeAgentThinking, runFinished, runStopped, runUnrecorded, setOpening, setBeside, selectNode, dismissCompletedNodes, addPeerEdge, expirePeerEdges, setForceTier, setPlace, runStarted, answerGrew, answerReplaced, runShown, runEnded, saidChanged,
  setOnboardingDone,
  setPendingPlan, enqueueEscalation, dequeueEscalation, setWhyReport, setShowWhyPanel,
  appendCommsEvent, clearCommsEvents, setBottomTab, openBottomTab,
  setShowPalette, setBesideTab, changesCame, siteChanged, pickChange, openInCode, openedInCode, setShowContinue,
} = appSlice.actions;

// ─── Store ────────────────────────────────────────────────────────────────────
export const store = configureStore({ reducer: { app: appSlice.reducer } });
// Drafts outlive the window: saved whenever they change.
let savedDrafts = store.getState().app.composerDrafts;
store.subscribe(() => {
  const drafts = store.getState().app.composerDrafts;
  if (drafts !== savedDrafts) { savedDrafts = drafts; saveDrafts(drafts); }
});

export type RootState = ReturnType<typeof store.getState>;
export type AppDispatch = typeof store.dispatch;

export const useAppDispatch = () => useDispatch<AppDispatch>();
export const useAppSelector = <T>(selector: (s: RootState) => T) => useSelector(selector);
