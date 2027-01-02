// ─────────────────────────────────────────────
//  Cascade AI — Interactive REPL (ink)
// ─────────────────────────────────────────────

import React, { useCallback, useEffect, useReducer, useRef, useState, useSyncExternalStore } from 'react';
import { mcpServersIn } from '../../tools/mcp.js';
import { Box, Static, Text, useApp, useInput, useStdout } from 'ink';
import { ExitGuard, currentGuard, guardEvents, markQuitByUser, noteActivity, noteStep } from '../exit-guard.js';
import { SafeTextInput } from '../components/SafeTextInput.js';
import { sanitizeTerminalInput, containsMouseSequence } from '../utils/terminal-input.js';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type {
  CascadeConfig,
  ConversationMessage,
  ModelInfo,
  PeerMessageEvent,
  ProviderType,
  RuntimeNode,
  RuntimeNodeLog,
  Session,
  Theme,
  Message,
} from '../../types.js';
import { CASCADE_VERSION, GLOBAL_CONFIG_DIR, GLOBAL_RUNTIME_DB_FILE } from '../../constants.js';
import { statePath, STATE } from '../../config/project-state.js';
import { writeProjectConfig } from '../../config/write-config.js';
import { describeMcpServer, type McpServerConfig } from '../../mcp/client.js';
import { applyProxyConfig } from '../../utils/proxy.js';
import { SpendLog } from '../../core/router/spending.js';
import { meterBar } from './meter.js';
import { Cascade, type DecisionLogEntry } from '../../core/cascade.js';
import { Checkpoints, MissedNotice, type Checkpoint } from '../../core/checkpoints.js';
import { SettingsPanel } from './components/SettingsPanel.js';
import { CascadeView, stepSelection } from './cascade-view/CascadeView.js';
import { ActivityLog } from './cascade-view/activity.js';
import { SECTIONS, changedText, findSetting, interactiveConfig, isProxySetting, parseValue, redactSecrets, tryChange, type SectionId, type SettingItem } from '../settings/spec.js';
import { accountLine, pullSettings, pushSettings, signIn, signOut } from '../commands/cloud.js';
import { ConfigManager } from '../../config/index.js';
import { describeCheckpoints, describeMissed, describeUndo } from './checkpoint-text.js';
import { conversationHistory, formatRunReceipt, fromStore, lastAnswer, lastPrompt, rollbackCount, rootLabel, sessionTitleFrom, withoutCancelNote, type TranscriptMessage } from './transcript.js';
import { explainStartupError } from '../net-error.js';
import { READ_ONLY_GUIDANCE, isWritableFolder, readOnlyWorkspaceNotice } from '../workspace-arg.js';
import { resolveThemeName } from '../themes/index.js';
import { MemoryStore } from '../../memory/store.js';
import { CloudClient } from '../../cloud/client.js';
import { cloudTurnAccounting, settledRunReport, type CloudRunReport } from '../../cloud/run-report.js';
import { syncRunSpend, syncTurn } from '../../cloud/device-sync.js';
import { ModelSelector } from '../../core/router/selector.js';
import { OpenAIProvider } from '../../providers/openai.js';
import { GeminiProvider } from '../../providers/gemini.js';
import { AnthropicProvider } from '../../providers/anthropic.js';
import { OllamaProvider } from '../../providers/ollama.js';
import { OpenAICompatibleProvider } from '../../providers/openai-compatible.js';
import { HuggingFaceProvider } from '../../providers/huggingface.js';
import { appAction, connectionsText, huggingFaceAction } from '../commands/connections.js';
import { ChatGptProvider } from '../../providers/chatgpt.js';
import { CopilotProvider } from '../../providers/copilot.js';
import { OpenRouterProvider } from '../../providers/openrouter.js';
import { copilotSignIn } from '../../auth/copilot/index.js';
import { connectCopilot, copilotStatusText, disconnectCopilot } from '../commands/copilot.js';
import { openRouterStatusText, signInOpenRouter, signOutOpenRouter } from '../commands/openrouter.js';
import { chatGptStatusText, signInChatGpt, signOutChatGpt, usesChatGptPlan } from '../commands/chatgpt.js';
import type { BaseProvider } from '../../providers/base.js';
import { getTheme } from '../themes/index.js';
import { FolderPreview, pageIn, previewSaid } from '../preview.js';
import { SlashCommandRegistry } from '../slash/index.js';
import { computeAdaptiveLayoutMode, computeLiveAreaBudget, computeTranscriptRows, flattenTranscript, windowTranscript } from './layout.js';
import { disableMouseReporting } from '../utils/terminal-input.js';
import { writeClipboardSync } from '../utils/clipboard.js';
import type { TierNode } from './components/AgentTree.js';
import { TimelinePanel } from './components/TimelinePanel.js';
import { StatusBar } from './components/StatusBar.js';
import { DictationLine } from './components/DictationLine.js';
import { SaidLines, saidLines } from './components/SaidLines.js';
import { withAdded } from '../../core/steering/changes.js';
import { nextToGo, saidReducer, standing, tookIn, type SaidAction, type SaidState } from '../../core/steering/standing.js';
import type { SteerOptions, SteerUpdate } from '../../core/steering/steering.js';
import { terminalDictation } from '../dictation/index.js';
import { intoBox } from '../../core/speech/insert.js';
import { LiveAnswer } from './live-answer.js';
import { HintBar } from './components/HintBar.js';
import { ApprovalPrompt } from './components/ApprovalPrompt.js';
import { ApprovalQueue, type ApprovalCard } from './approval-queue.js';
import { ModelsDisplay, type ModelPickerSelection } from './components/ModelsDisplay.js';
import { CostTracker } from './components/CostTracker.js';
import { CompactStatus } from './components/CompactStatus.js';
import { ChatMessage } from './components/ChatMessage.js';
import { prepareThumbnails, type Thumbnails } from '../visuals/terminal-image.js';
import { PlanApproval, type PlanApprovalRequest } from './components/PlanApproval.js';

// Keep only the most recent peer-comms events — a long run can produce
// thousands and the feed only ever shows the last handful.
const PEER_EVENT_BUFFER = 50;
/** Routers given the cost:untracked notice listener: one each, for the session. */
const routersNoticed = new WeakSet<object>();

/**
 * Says, once per model, that its calls are counted in tokens but not in cost, so
 * the cost shown is partial from here on; and brings the status bar and /cost up
 * to date with it. On the router, which lives as long as the session, and once per
 * router: the router emits this only the first time per model, so the listener has
 * to be there before any call can be made (a slash command's, the session title's
 * after a run, or a run's), and must not be added twice.
 */
function attachCostNotice(router: ReturnType<Cascade['getRouter']>, config: CascadeConfig, dispatch: (action: ReplAction) => void): void {
  if (routersNoticed.has(router)) return;
  routersNoticed.add(router);
  router.on('cost:untracked', (ev: { modelId: string; provider: string }) => {
    const capped = config.budget?.maxCostPerRunUsd != null || config.budget?.dailyBudgetUsd != null || config.budget?.sessionBudgetUsd != null;
    const content = `Cost not counted for ${ev.provider}:${ev.modelId}: Cascade has no price for this model. Its tokens still count, but the cost shown leaves its calls out (marked "+"); /cost lists them.`
      + (capped ? ' Your cost budget can\'t see this spend either; the token cap still applies.' : '');
    dispatch({ type: 'ADD_NOTICE', message: { id: randomUUID(), role: 'system', content, timestamp: new Date().toISOString() } });
    const stats = router.getStats();
    const savings = router.getDelegationSavings();
    dispatch({ type: 'UPDATE_COST', tokens: stats.totalTokens, costUsd: stats.totalCostUsd, byProvider: stats.callsByProvider, byTier: stats.callsByTier, costByTier: stats.costByTier, tokensByTier: stats.tokensByTier, costByFeature: stats.costByFeature, savedUsd: savings.savedUsd, savedPct: savings.savedPct, unpricedByModel: unpricedByModel(stats.untrackedByTierModel) });
  });
}

// Show only the last N lines of a streaming buffer in the live area so a
// long generation can't push the rest of the TUI off-screen. The full text
// appears in scrollback once the stream commits as a message.
function tailLines(text: string, n: number): string[] {
  const lines = text.split('\n');
  return lines.slice(-n);
}

function activeTierSummary(root: TierNode | null): { t2: number; t3: number; action?: string } {
  const summary: { t2: number; t3: number; action?: string } = { t2: 0, t3: 0 };
  const visit = (node: TierNode) => {
    if (node.status === 'ACTIVE') {
      if (node.role === 'T2') summary.t2 += 1;
      if (node.role === 'T3') summary.t3 += 1;
      summary.action ??= node.currentAction;
    }
    node.children?.forEach(visit);
  };
  if (root) visit(root);
  return summary;
}

interface WelcomeBannerProps {
  theme: Theme;
  config: CascadeConfig;
  workspacePath: string;
  sessionId: string;
}

function WelcomeBanner({ theme, config, workspacePath, sessionId }: WelcomeBannerProps) {
  const t1 = config.models?.t1 ?? 'auto';
  const t2 = config.models?.t2 ?? 'auto';
  const t3 = config.models?.t3 ?? 'auto';
  const folder = workspacePath.split(/[/\\]/).pop() ?? workspacePath;

  return (
    <Box flexDirection="column" paddingY={1} paddingLeft={2}>
      <Text color={theme.colors.primary} bold>◈ CASCADE AI</Text>
      <Text color={theme.colors.muted}>
        {'T1: '}<Text color={theme.colors.foreground}>{t1}</Text>
        {'  T2: '}<Text color={theme.colors.foreground}>{t2}</Text>
        {'  T3: '}<Text color={theme.colors.foreground}>{t3}</Text>
      </Text>
      <Text color={theme.colors.muted}>
        {'workspace: '}<Text color={theme.colors.foreground}>{folder}</Text>
        {'  ·  session: '}<Text color={theme.colors.foreground}>{sessionId.slice(0, 8)}</Text>
      </Text>
      <Box marginTop={1}>
        <Text color={theme.colors.muted}>
          {'Type '}<Text color={theme.colors.accent} bold>/help</Text>{' for commands  ·  Esc to cancel  ·  Ctrl+C to exit'}
        </Text>
      </Box>
    </Box>
  );
}

interface FlatTreeNode extends TierNode {
  parentId?: string;
}

interface RootTierEvent {
  role: 'T1' | 'T2' | 'T3';
}

interface TierStatusEvent {
  tierId: string;
  role: 'T1' | 'T2' | 'T3';
  parentId?: string;
  label?: string;
  status: RuntimeNode['status'];
  currentAction?: string;
  progressPct?: number;
  output?: string;
  /** Graph identity ("s1") — distinct id space from tierId. */
  nodeId?: string;
  dependsOn?: string[];
  waveId?: number;
  blockedBy?: string[];
  /** Finished with part of its work done (a section where some subtasks failed). */
  partial?: boolean;
}

/** A message as the REPL holds it: a reply carries the thumbnails it shows (see terminal-image.ts). */
type ReplMessage = Message & {
  thumbnails?: Thumbnails;
  /**
   * A slash command as typed, or what it printed: shown in the transcript, but
   * not a turn of the conversation. Never sent to the model, saved with the
   * session, copied by /copy or re-planned by /replan.
   */
  command?: boolean;
  /** Asked for while the answer after it was being worked on: part of the request before it. */
  added?: boolean;
};

/** Calls per model with no known price, summed over the tiers that made them. */
export function unpricedByModel(byTier: Record<string, Record<string, number>> | undefined): Record<string, number> {
  const out: Record<string, number> = {};
  for (const models of Object.values(byTier ?? {})) {
    for (const [model, calls] of Object.entries(models)) if (calls > 0) out[model] = (out[model] ?? 0) + calls;
  }
  return out;
}

interface ReplState {
  /** How many times the transcript was cleared: the scrollback view is drawn afresh after each. */
  clears: number;
  /** Calls per model with no known price: their cost isn't in totalCostUsd. */
  unpricedByModel: Record<string, number>;
  messages: ReplMessage[];
  agentTree: TierNode | null;
  isStreaming: boolean;
  isExecuting: boolean;
  streamBuffer: string;
  totalTokens: number;
  totalCostUsd: number;
  callsByProvider: Record<string, number>;
  callsByTier: Record<string, number>;
  costByTier: Record<string, number>;
  tokensByTier: Record<string, number>;
  costByFeature: Record<string, number>;
  savedUsd: number;
  savedPct: number;
  peerEvents: PeerMessageEvent[];
  showComms: boolean;
  approvalRequest: ApprovalCard | null;
  showCost: boolean;
  showDetails: boolean;
  error: string | null;
  activeTool: string | null;
}

type ReplAction =
  | { type: 'ADD_MESSAGE'; message: ReplMessage }
  /** A message that arrives mid-run: unlike ADD_MESSAGE, it leaves the reply being streamed alone. */
  | { type: 'ADD_NOTICE'; message: ReplMessage }
  | { type: 'APPEND_STREAM'; text: string }
  | { type: 'REPLACE_STREAM'; text: string }
  | { type: 'COMMIT_STREAM'; finalText: string; timestamp?: string; thumbnails?: Thumbnails }
  | { type: 'SET_TREE'; tree: TierNode | null }
  | { type: 'UPDATE_COST'; tokens: number; costUsd: number; byProvider: Record<string,number>; byTier: Record<string,number>; costByTier: Record<string,number>; tokensByTier: Record<string,number>; costByFeature: Record<string,number>; savedUsd: number; savedPct: number; unpricedByModel: Record<string,number> }
  | { type: 'SET_APPROVAL'; request: ApprovalCard | null }
  | { type: 'SET_EXECUTING'; isExecuting: boolean }
  | { type: 'SET_STREAMING'; isStreaming: boolean }
  | { type: 'ADD_PEER_EVENTS'; events: PeerMessageEvent[] }
  | { type: 'CLEAR_PEER_EVENTS' }
  | { type: 'TOGGLE_COMMS' }
  | { type: 'CLEAR' }
  | { type: 'TOGGLE_COST' }
  | { type: 'HIDE_COST' }
  | { type: 'TOGGLE_DETAILS' }
  | { type: 'SET_ERROR'; error: string | null }
  | { type: 'SET_ACTIVE_TOOL'; toolName: string | null }
  | { type: 'CLEAR_TREE' };

function replReducer(state: ReplState, action: ReplAction): ReplState {
  switch (action.type) {
    case 'ADD_NOTICE':
      return { ...state, messages: [...state.messages, action.message] };
    case 'ADD_MESSAGE':
      return { ...state, messages: [...state.messages, action.message], isStreaming: false, streamBuffer: '' };
    case 'APPEND_STREAM':
      return { ...state, isStreaming: true, streamBuffer: state.streamBuffer + action.text };
    case 'REPLACE_STREAM':
      return { ...state, streamBuffer: action.text };
    case 'COMMIT_STREAM': {
      const msg: ReplMessage = {
        id: randomUUID(),
        role: 'assistant',
        content: action.finalText,
        timestamp: action.timestamp ?? new Date().toISOString(),
        ...(action.thumbnails && Object.keys(action.thumbnails).length ? { thumbnails: action.thumbnails } : {}),
      };
      return { ...state, messages: [...state.messages, msg], isStreaming: false, streamBuffer: '', activeTool: null };
    }
    case 'SET_TREE':
      return { ...state, agentTree: action.tree };
    case 'UPDATE_COST':
      return { ...state, totalTokens: action.tokens, totalCostUsd: action.costUsd, callsByProvider: action.byProvider, callsByTier: action.byTier, costByTier: action.costByTier, tokensByTier: action.tokensByTier, costByFeature: action.costByFeature, savedUsd: action.savedUsd, savedPct: action.savedPct, unpricedByModel: action.unpricedByModel };
    case 'SET_APPROVAL':
      return { ...state, approvalRequest: action.request };
    case 'SET_EXECUTING':
      return { ...state, isExecuting: action.isExecuting };
    case 'SET_STREAMING':
      return { ...state, isStreaming: action.isStreaming };
    case 'ADD_PEER_EVENTS':
      return { ...state, peerEvents: [...state.peerEvents, ...action.events].slice(-PEER_EVENT_BUFFER) };
    case 'CLEAR_PEER_EVENTS':
      return state.peerEvents.length ? { ...state, peerEvents: [] } : state;
    case 'TOGGLE_COMMS':
      return { ...state, showComms: !state.showComms };
    case 'CLEAR':
      return { ...state, clears: state.clears + 1, showCost: false, messages: [], agentTree: null, streamBuffer: '', unpricedByModel: {}, totalTokens: 0, totalCostUsd: 0, callsByProvider: {}, callsByTier: {}, costByTier: {}, tokensByTier: {}, costByFeature: {}, savedUsd: 0, savedPct: 0, peerEvents: [], activeTool: null };
    case 'CLEAR_TREE':
      return { ...state, agentTree: null };
    case 'TOGGLE_COST':
      return { ...state, showCost: !state.showCost };
    case 'HIDE_COST':
      return state.showCost ? { ...state, showCost: false } : state;
    case 'TOGGLE_DETAILS':
      return { ...state, showDetails: !state.showDetails };
    case 'SET_ERROR':
      return { ...state, error: action.error };
    case 'SET_ACTIVE_TOOL':
      return { ...state, activeTool: action.toolName };
    default:
      return state;
  }
}

interface ReplProps {
  config: CascadeConfig;
  workspacePath: string;
  themeName: string;
  initialPrompt?: string;
  identityName?: string;
  /**
   * A config-migration notice to show once at startup.
   *
   * Passed in rather than logged by ConfigManager, because the CLI clears the
   * TTY between load() and this component mounting — anything written to the
   * console in between is erased before it can be read, which is exactly how a
   * silently-removed provider goes unnoticed.
   */
  startupNotice?: string;
  /** Alternate-screen mode: no terminal scrollback, so history renders as an in-app transcript. */
  altScreen?: boolean;
}

async function refreshModelCache(store: MemoryStore, providers: CascadeConfig['providers']) {
  for (const provider of providers) {
    try {
      const dummyId = provider.type === 'azure' ? provider.deploymentName || 'azure-model' : 'dummy';
      const dummyModel: ModelInfo = { id: dummyId, name: dummyId, provider: provider.type, contextWindow: 0, isVisionCapable: false, inputCostPer1kTokens: 0, outputCostPer1kTokens: 0, maxOutputTokens: 0, supportsStreaming: false, isLocal: false };
      let instance: BaseProvider | undefined;
      if (provider.type === 'openai') instance = new OpenAIProvider(provider, dummyModel);
      else if (provider.type === 'gemini') instance = new GeminiProvider(provider, dummyModel);
      else if (provider.type === 'anthropic') instance = new AnthropicProvider(provider, dummyModel);
      else if (provider.type === 'ollama') instance = new OllamaProvider(provider, dummyModel);
      else if (provider.type === 'openai-compatible') instance = new OpenAICompatibleProvider(provider, dummyModel);
      else if (provider.type === 'openrouter') instance = new OpenRouterProvider(provider, dummyModel);
      else if (provider.type === 'huggingface') instance = new HuggingFaceProvider(provider, dummyModel);
      else if (provider.type === 'chatgpt') instance = new ChatGptProvider(provider, dummyModel);
      else if (provider.type === 'copilot') instance = new CopilotProvider(provider, dummyModel, { signIn: copilotSignIn() });
      else if (provider.type === 'azure') {
        const { AzureOpenAIProvider } = await import('../../providers/azure.js');
        instance = new AzureOpenAIProvider(provider, dummyModel);
      }
      if (instance) {
        const fetched = await instance.listModels();
        for (const m of fetched) store.upsertCachedModel(m);
      }
    } catch (err) { console.error(`Failed refresh: ${provider.type}`, err); }
  }
}

/** What is typed during a run is kept by session where several can be open; the terminal has one. */
const TERMINAL = 'terminal';

export function Repl({ config, workspacePath, themeName, initialPrompt, identityName, startupNotice, altScreen = false }: ReplProps): React.ReactElement {
  const { exit } = useApp();
  const { stdout: out, write: writeToTerminal } = useStdout();
  const stdout = out as NodeJS.WriteStream | undefined; // Ink says only that it is a stream
  const [theme, setTheme] = useState<Theme>(() => getTheme(themeName));
  const [input, setInput] = useState('');
  const [confirmTask, setConfirmTask] = useState<string | null>(null);
  const [completeActive, setCompleteActive] = useState(false);
  const [inputHistory, setInputHistory] = useState<string[]>([]);
  const [historyIndex, setHistoryIndex] = useState<number | null>(null);
  const [slashIndex, setSlashIndex] = useState(0);
  const [identities, setIdentities] = useState<Array<{ id: string; name: string; isDefault: boolean }>>([]);
  const [currentIdentityId, setCurrentIdentityId] = useState<string | undefined>(config.defaultIdentityId);
  const [state, dispatch] = useReducer(replReducer, { clears: 0, unpricedByModel: {}, messages: [], agentTree: null, isStreaming: false, isExecuting: false, streamBuffer: '', totalTokens: 0, totalCostUsd: 0, callsByProvider: {}, callsByTier: {}, costByTier: {}, tokensByTier: {}, costByFeature: {}, savedUsd: 0, savedPct: 0, peerEvents: [], showComms: true, approvalRequest: null, showCost: false, showDetails: false, error: null, activeTool: null });
  const [isShowingModels, setIsShowingModels] = useState(false);
  const [planApprovalRequest, setPlanApprovalRequest] = useState<PlanApprovalRequest | null>(null);
  // Alt-screen transcript scroll position, in lines up from the newest line.
  const [historyOffset, setHistoryOffset] = useState(0);
  // Current transcript geometry for the PgUp/PgDn handler (set during render).
  const transcriptMetaRef = useRef({ rows: 0, lines: 0 });
  const [cachedModels, setCachedModels] = useState<Map<ProviderType, ModelInfo[]>>(new Map());
  const cascadeRef = useRef<Cascade | null>(null);
  const storeRef = useRef<MemoryStore | null>(null);
  const slashRef = useRef(new SlashCommandRegistry());
  const [approvals] = useState(() => new ApprovalQueue((request) => dispatch({ type: 'SET_APPROVAL', request })));
  const decisionLogRef = useRef<DecisionLogEntry[]>([]);
  const sessionIdRef = useRef<string>(randomUUID());
  const startedAtRef = useRef(new Date().toISOString());
  const treeNodesRef = useRef<Map<string, FlatTreeNode>>(new Map());
  const nodeLogsRef = useRef<Map<string, string[]>>(new Map());
  const [startupWarning, setStartupWarning] = useState<string | null>(null);
  const [timelineIndex, setTimelineIndex] = useState(0);
  const [treeScrollOffset, setTreeScrollOffset] = useState(0);
  /** What was typed while runs were going: changes to the one going on, and what comes after it. */
  const [said, setSaid] = useState<SaidState>([]);
  const mark = useCallback((act: SaidAction) => setSaid((all) => saidReducer(all, act)), []);
  /** Said to a run that is still getting ready (its checkpoint is being made); null once it has begun. */
  const earlyRef = useRef<Array<{ text: string; options: SteerOptions }> | null>(null);
  /** For the run going on: a small model reads whether it is a change or comes next, unless `as` says so. */
  const say = useCallback((text: string, as?: SteerOptions['as'], id?: string) => {
    const options = { id: id ?? randomUUID(), as };
    if (!id) mark({ type: 'say', said: { id: options.id, text, sessionId: TERMINAL, status: as === 'next' ? 'next' : 'sorting' } });
    if (earlyRef.current) earlyRef.current.push({ text, options });
    else cascadeRef.current?.steer(text, options);
  }, [mark]);
  const [quitAttempted, setQuitAttempted] = useState(false);
  const [cancelAttempted, setCancelAttempted] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [commandRunning, setCommandRunning] = useState(false);
  // AbortController for the in-progress run, so Ctrl+C / ESC can cancel the task.
  const runAbortRef = useRef<AbortController | null>(null);
  // The project recorded before and after each run, for /undo.
  const checkpointsRef = useRef<Checkpoints | null>(null);
  checkpointsRef.current ??= new Checkpoints(workspacePath, statePath(workspacePath, STATE.checkpoints));
  /** The last run's after-record, still being written: /undo and the next run wait for it. */
  const checkpointEndRef = useRef<Promise<unknown>>(Promise.resolve());
  const [lastCheckpoint, setLastCheckpoint] = useState<Checkpoint | null>(null);
  /** /settings, open at a section or a search; null when closed. */
  const [settingsView, setSettingsView] = useState<{ section?: SectionId; search?: string } | null>(null);
  /** A setting changed during a run: the live Cascade takes it once the run ends. */
  const pendingReconfigureRef = useRef(false);
  const reconfiguringRef = useRef<Promise<unknown>>(Promise.resolve());
  /**
   * An /undo under way: it rewrites the project's files, so a run (and
   * another /undo) waits for it to finish before it starts.
   */
  const undoingRef = useRef<Promise<unknown>>(Promise.resolve());
  /**
   * Hand the config to the live session. Kept in reconfiguringRef, which a
   * run awaits before it starts: new provider settings clear the router's
   * bindings, and a prompt sent right after /settings must find them made
   * again. One at a time, in the order they were asked for.
   */
  const reconfigureNow = useCallback((): Promise<unknown> => {
    const next = reconfiguringRef.current.then(() => cascadeRef.current?.reconfigure(interactiveConfig(config)));
    reconfiguringRef.current = next.catch(() => undefined);
    return next;
  }, [config]);
  /** What a click in the preview asks for goes behind what is typed already. */
  const askFromPreview = useRef<(text: string) => string>(() => '');
  askFromPreview.current = (text) => { setInput((now) => sanitizeTerminalInput(now.trim() ? `${now.trimEnd()} ${text}` : text)); return 'It is in your message in the terminal. Go on there.'; };
  const previewRef = useRef(new FolderPreview(workspacePath, { onAsk: (text) => askFromPreview.current(text) }));
  const slashCommandRef = useRef<((text: string) => Promise<void>) | null>(null);
  // The live cascade view: what each node is doing, the node picked with ↑↓
  // (null follows the busiest), a clock for the run's timers.
  const activityRef = useRef(new ActivityLog());
  const [activityVersion, setActivityVersion] = useState(0);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [runStartedAt, setRunStartedAt] = useState<number | null>(null);
  const [runEndedAt, setRunEndedAt] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  // Ref mirror of cancelAttempted — read synchronously in the key handler so a
  // rapid double-press isn't dropped by a stale React state value.
  const cancelArmedRef = useRef(false);
  const isInputLockedRef = useRef(false);
  const lockTimerRef = useRef<NodeJS.Timeout | null>(null);

  const lockInputTemporarily = useCallback(() => {
    isInputLockedRef.current = true;
    if (lockTimerRef.current) clearTimeout(lockTimerRef.current);
    lockTimerRef.current = setTimeout(() => { isInputLockedRef.current = false; }, 200);
  }, []);

  const sessionTitle = sessionTitleFrom(state.messages);
  const lastUserPrompt = useRef<string | null>(null);
  const lastSubmittedInputRef = useRef<string | null>(null);
  const sessionTitleGeneratedRef = useRef(false);
  const rootTierIdRef = useRef<'T1' | 't2-root' | 't3-root'>('T1');
  const SLASH_PAGE_SIZE = 8;
  const isTypingCommand = !confirmTask && input.startsWith('/');
  // Full list of matching commands (names only — used for index cycling & Tab)
  const slashCompletions = isTypingCommand ? (
    input.startsWith('/identity ')
      ? identities.map(i => `/identity ${i.name}`).filter(c => c.startsWith(input))
      : slashRef.current.getCompletions(input)
  ) : [];
  // Paired list with descriptions for the suggestion panel
  const slashEntries = isTypingCommand ? (
    input.startsWith('/identity ')
      ? identities.map(i => `/identity ${i.name}`).filter(c => c.startsWith(input)).map(c => ({ command: c, description: '' }))
      : slashRef.current.getCompletionEntries(input)
  ) : [];
  // Viewport: keep selected item visible, centred in the window
  const slashViewStart = Math.max(
    0,
    Math.min(
      slashIndex - Math.floor(SLASH_PAGE_SIZE / 2),
      slashEntries.length - SLASH_PAGE_SIZE,
    ),
  );

  /**
   * The session is saved with its first message, not at launch: a launch that
   * never sent a prompt used to leave an empty "Cascade Session" behind every time.
   */
  const sessionSavedRef = useRef(false);
  const ensureSessionSaved = useCallback((): boolean => {
    const store = storeRef.current;
    if (!store) return false;
    if (!sessionSavedRef.current) {
      store.createSession({ id: sessionIdRef.current, title: 'Cascade Session', createdAt: startedAtRef.current, updatedAt: startedAtRef.current, identityId: config.defaultIdentityId ?? 'default', workspacePath, messages: [], metadata: { totalTokens: 0, totalCostUsd: 0, modelsUsed: [], toolsUsed: [], taskCount: 0 } });
      sessionSavedRef.current = true;
    }
    return true;
  }, [config.defaultIdentityId, workspacePath]);
  const persistMessage = useCallback((role: 'user' | 'assistant' | 'system', content: string, timestamp: string, added = false) => {
    if (!ensureSessionSaved()) return;
    storeRef.current?.addMessage({ id: randomUUID(), sessionId: sessionIdRef.current, role, content, timestamp, ...(added ? { added } : {}) });
  }, [ensureSessionSaved]);
  /** The runs (checkpoint numbers) this session made: what /rollback takes back. */
  const sessionCheckpointsRef = useRef(new Set<number>());
  const missedNoticeRef = useRef(new MissedNotice());
  /** The workspace can't be written to: said once at launch, and told to each run's workers. */
  const readOnlyRef = useRef(false);

  // Cloud session mirror. When signed in to a Cascade account, each finished turn
  // is appended to a SHARED cloud conversation so this CLI chat also shows up on
  // web + desktop. The run still executes locally (your keys + tools) — we only
  // store the resulting messages. The conversation is created lazily on the first
  // turn, and the whole thing is best-effort: it never blocks or breaks a run,
  // and `CASCADE_NO_CLOUD_SYNC=1` opts out.
  const cloudMirrorRef = useRef<{ client: CloudClient; convId: string | null } | null>(null);
  /**
   * Sign in or out from inside the REPL, keeping the cloud mirror in step:
   * it was set up only as the REPL started, so a /login after that synced
   * nothing until a restart. A new sign-in mirrors from the next turn, into
   * a new cloud chat.
   */
  /**
   * Which sign-in the cloud mirror belongs to: moved on by every sign-in or
   * sign-out. A run's uploads, queued until its report settles, go only if
   * it is still the same, so a run never lands in an account signed in after it.
   */
  const authGenRef = useRef(0);
  const signInHere = useCallback(async (show: (text: string) => void): Promise<string> => {
    const out = await signIn(show);
    if (out.startsWith('✓')) {
      authGenRef.current += 1;
      try { const cloud = CloudClient.fromSession(); cloudMirrorRef.current = cloud ? { client: cloud, convId: null } : null; } catch { /* stays local */ }
    }
    return out;
  }, []);
  const signOutHere = useCallback(async (): Promise<string> => {
    const out = await signOut();
    authGenRef.current += 1;
    cloudMirrorRef.current = null;
    return out;
  }, []);
  const ensureCloudConversation = useCallback(async (mirror: { client: CloudClient; convId: string | null }, title: string): Promise<string> => {
    if (mirror.convId) return mirror.convId;
    const convo = await mirror.client.createConversation(title.slice(0, 72));
    mirror.convId = convo.id;
    dispatch({
      type: 'ADD_MESSAGE',
      message: {
        id: randomUUID(), role: 'system',
        content: `☁ Synced to your Cascade account — this chat is on web + desktop too (id ${convo.id.slice(0, 8)}).`,
        timestamp: new Date().toISOString(),
      },
    });
    return convo.id;
  }, []);
  const mirrorTurnToCloud = useCallback(async (
    userContent: string,
    assistant: { content: string; costUsd: number; why: string },
    /** 'stopped' when the user stopped the run: its partial reply is kept. */
    outcome: 'answered' | 'stopped' = 'answered',
    /** When the run finished: it counts on that day, however late it is sent. */
    endedAt?: number,
  ) => {
    const mirror = cloudMirrorRef.current;
    if (!mirror || process.env['CASCADE_NO_CLOUD_SYNC']) return;
    // One id for this run: the cloud adds its turn once and counts it once,
    // so a turn whose answer was lost can be sent again.
    const runId = randomUUID();
    const turn = {
      userContent, runId, ...(outcome === 'stopped' ? { outcome } : {}), ...(endedAt !== undefined ? { endedAt } : {}),
      assistant: { content: assistant.content, costUsd: assistant.costUsd, why: assistant.why },
    };
    // Best-effort mirror: offline, revoked token, etc. The local run is
    // unaffected, and what it spent still counts.
    await syncTurn(mirror, turn, () => ensureCloudConversation(mirror, userContent)).catch(() => { /* best-effort */ });
  }, [ensureCloudConversation]);
  /**
   * A run with no turn to sync still spent money: add it to the account's
   * spend report, as a hosted run that fails is. Best-effort. It joins the
   * chat already synced, if any; it never creates one, since a chat with no
   * messages would be left behind for it.
   */
  const recordRunSpendInCloud = useCallback(async (outcome: 'answered' | 'failed' | 'stopped', report: CloudRunReport, endedAt?: number) => {
    const mirror = cloudMirrorRef.current;
    if (!mirror || process.env['CASCADE_NO_CLOUD_SYNC']) return;
    // A call with no price and no usage reported still happened, and may have cost money.
    if (report.totalCostUsd <= 0 && report.totalTokens <= 0 && Object.keys(report.unpricedByModel).length === 0) return;
    // Best-effort — the local run's error is what the user sees.
    await syncRunSpend(mirror, { conversationId: mirror.convId, outcome, runId: randomUUID(), ...(endedAt !== undefined ? { endedAt } : {}), ...cloudTurnAccounting(report) })
      .catch(() => { /* best-effort */ });
  }, []);
  /**
   * Runs are sent to the cloud one at a time, in the order they ended: a run
   * still waiting for a late call holds back the next, so the cloud chat keeps
   * the turns in the order they happened.
   */
  const cloudQueueRef = useRef<Promise<unknown>>(Promise.resolve());
  const queueCloud = useCallback((send: (sameAccount: () => boolean) => Promise<unknown>, authGen = authGenRef.current) => {
    // Dropped if the account changed since the run began (authGen): its
    // prompt and answer belong to the account it ran under. `send` checks
    // again after each wait (its report), right before it uploads.
    const sameAccount = () => authGenRef.current === authGen;
    cloudQueueRef.current = cloudQueueRef.current.then(() => (sameAccount() ? send(sameAccount) : undefined)).catch(() => { /* best-effort mirror */ });
  }, []);

  /**
   * Apply a selection from the interactive model picker:
   *   - update the in-memory CascadeConfig.models[tier]
   *   - persist the updated config to .cascade/config.json
   *   - hot-swap the running router via overrideTierModel (if a concrete
   *     ModelInfo is available in the model cache)
   *   - print a short confirmation in the chat stream
   */
  const applyModelPick = useCallback(async (sel: ModelPickerSelection) => {
    const tierKey = sel.tier.toLowerCase() as 't1' | 't2' | 't3';
    const tierLabel = sel.tier;

    // Update in-memory config (mutating is OK here — this is a TUI session
    // local copy; runCascade hasn't persisted it elsewhere).
    if (sel.kind === 'auto') {
      delete (config.models as Record<string, string | undefined>)[tierKey];
    } else {
      (config.models as Record<string, string | undefined>)[tierKey] = sel.provider === 'huggingface' && sel.modelId.startsWith('huggingface:')
        ? sel.modelId : `${sel.provider}:${sel.modelId}`;
    }

    // Hot-swap the live router — best-effort.
    try {
      const router = cascadeRef.current?.getRouter();
      if (router && sel.kind === 'pick') {
        const candidate = (cachedModels.get(sel.provider) ?? []).find(m => m.id === sel.modelId);
        if (candidate) router.overrideTierModel(tierLabel, candidate);
      }
    } catch {
      /* hot-swap is best effort; persisted config will take effect next start */
    }

    // Persist the project's config — its keys go to the global store.
    // No keys change here: those another process saved since stay as they are.
    const written = writeProjectConfig(workspacePath, config as never, undefined, config.providers);
    if (!written.ok) {
      const msg = written.error;
      dispatch({
        type: 'ADD_MESSAGE',
        message: { id: randomUUID(), role: 'error', content: `Failed to persist model selection: ${msg}`, timestamp: new Date().toISOString() },
      });
      return;
    }

    const summary = sel.kind === 'auto'
      ? `${tierLabel} → Auto (Cascade will pick best available).`
      : `${tierLabel} → ${sel.modelId}  (provider: ${sel.provider}).`;
    dispatch({
      type: 'ADD_MESSAGE',
      message: { id: randomUUID(), role: 'system', content: `✔ Model updated — ${summary}`, timestamp: new Date().toISOString() },
    });
  }, [config, workspacePath, cachedModels]);

  /**
   * Ask about an MCP server in the approval dialog before it is connected to:
   * the riskiest thing asked here, as a local one is a program to run.
   * "Always" is kept in the project's config, so it is asked once.
   */
  const askForMcpServer = (cascade: Cascade) => ({ server, keepWaiting }: { server: McpServerConfig; keepWaiting: () => void }): void => {
    keepWaiting();
    approvals.ask({
      id: `mcp-${server.name}`,
      tierId: 'MCP',
      toolName: `mcp::${server.name}`,
      input: server.url ? { url: server.url } : { command: server.command, args: server.args ?? [] },
      description: describeMcpServer(server),
      isDangerous: true,
    }, ({ approved, always }) => {
      cascade.resolveMcpApproval(server.name, approved);
      if (!approved || !always) return;
      config.tools.mcpTrusted = [...new Set([...(config.tools.mcpTrusted ?? []), server.name])];
      const written = writeProjectConfig(workspacePath, config as never, undefined, config.providers);
      if (!written.ok) dispatch({ type: 'ADD_MESSAGE', message: { id: randomUUID(), role: 'error', content: `Failed to save the approval of ${server.name}: ${written.error}`, timestamp: new Date().toISOString() } });
    }, runAbortRef.current?.signal);
  };

  const globalStoreRef = useRef<MemoryStore | null>(null);

  const persistRuntimeSession = useCallback((status: 'ACTIVE' | 'COMPLETED' | 'FAILED', latestPrompt?: string) => {
    // Nothing to list for a session that never had a message.
    if (!sessionSavedRef.current) return;
    const runtimeSession = { sessionId: sessionIdRef.current, title: sessionTitle, workspacePath, status, startedAt: startedAtRef.current, updatedAt: new Date().toISOString(), latestPrompt, isGlobal: false };
    storeRef.current?.upsertRuntimeSession(runtimeSession);
    globalStoreRef.current?.upsertRuntimeSession({ ...runtimeSession, isGlobal: true });
  }, [sessionTitle, workspacePath]);

  const rebuildTree = useCallback(() => { dispatch({ type: 'SET_TREE', tree: buildTreeFromFlatNodes([...treeNodesRef.current.values()]) }); }, []);

  const recordNodeEvent = useCallback((event: TierStatusEvent) => {
    const existing = treeNodesRef.current.get(event.tierId);
    const node: FlatTreeNode = { id: event.tierId, role: event.role ?? existing?.role ?? 'T3', label: event.label ?? existing?.label ?? event.tierId, status: event.status ?? existing?.status ?? 'IDLE', currentAction: event.currentAction ?? existing?.currentAction, progressPct: event.progressPct ?? existing?.progressPct, parentId: event.parentId ?? existing?.parentId, nodeId: event.nodeId ?? existing?.nodeId, dependsOn: event.dependsOn ?? existing?.dependsOn, waveId: event.waveId ?? existing?.waveId, blockedBy: event.blockedBy ?? existing?.blockedBy, partial: event.partial, children: [] };
    treeNodesRef.current.set(event.tierId, node);
    if (event.status) activityRef.current.status(event.tierId, event.status);
    const store = storeRef.current;
    if (store) {
      const runtimeNode: RuntimeNode = { tierId: node.id, sessionId: sessionIdRef.current, parentId: node.parentId, role: node.role, label: node.label, status: node.status, currentAction: node.currentAction, progressPct: node.progressPct, updatedAt: new Date().toISOString(), workspacePath, isGlobal: false, output: event.output };
      store.upsertRuntimeNode(runtimeNode);
      globalStoreRef.current?.upsertRuntimeNode({ ...runtimeNode, isGlobal: true });
    }
    const history = nodeLogsRef.current.get(node.id) ?? [];
    nodeLogsRef.current.set(node.id, [...history.slice(-24), [node.status, node.currentAction].filter(Boolean).join(' — ')]);
    // For the exit record: what was going on, should the process stop.
    noteActivity(`"${(lastUserPrompt.current ?? '').slice(0, 120)}" — last step: ${node.role} ${node.label}${node.currentAction ? `: ${node.currentAction}` : ''}`);
    rebuildTree();
  }, [rebuildTree, workspacePath]);

  useEffect(() => {
    // Silence verbose SDK warnings that pollute the TUI
    const originalWarn = console.warn;
    const originalLog = console.log;

    console.warn = (...args: unknown[]) => {
      const msg = args.join(' ');
      if (msg.includes('non-text parts') || msg.includes('functionCall')) return;
      originalWarn(...args);
    };

    // Also silence some direct logs if they leak
    console.log = (...args: unknown[]) => {
      const msg = args.join(' ');
      if (msg.includes('non-text parts')) return;
      originalLog(...args);
    };

    const store = new MemoryStore(statePath(workspacePath, STATE.memoryDb));
    storeRef.current = store;
    globalStoreRef.current = new MemoryStore(path.join(os.homedir(), GLOBAL_CONFIG_DIR, GLOBAL_RUNTIME_DB_FILE));
    const identityRows = store.listIdentities().map(i => ({ id: i.id, name: i.name, isDefault: i.isDefault }));
    setIdentities(identityRows);
    let initialIdentityId = config.defaultIdentityId ?? identityRows.find(i => i.isDefault)?.id ?? identityRows[0]?.id;
    if (identityName) {
      const match = identityRows.find(i => i.id === identityName || i.name.toLowerCase() === identityName.toLowerCase());
      if (match) initialIdentityId = match.id;
      else console.warn(`Identity '${identityName}' not found. Using default.`);
    }
    setCurrentIdentityId(initialIdentityId);
    const loadCache = async () => {
      const toMap = (models: ModelInfo[]) => {
        const map = new Map<ProviderType, ModelInfo[]>();
        for (const m of models) { const list = map.get(m.provider) ?? []; list.push(m); map.set(m.provider, list); }
        return map;
      };
      const models = store.getCachedModels();
      setCachedModels(toMap(models));
      if (models.length === 0 || store.getCacheAge() > 24 * 60 * 60 * 1000) {
        await refreshModelCache(store, config.providers);
        // Re-read: the map above was built from the cache as it was BEFORE the
        // refresh, so without this `/model` shows whatever was there at launch
        // — nothing, on a first run or right after a migration purged the rows
        // — until some other process happens to reload it.
        setCachedModels(toMap(store.getCachedModels()));
      }
    };
    loadCache();
    if (startupNotice) {
      dispatch({
        type: 'ADD_MESSAGE',
        message: { id: randomUUID(), role: 'system', content: `⚠ ${startupNotice}`, timestamp: new Date().toISOString() },
      });
    }
    // A signal ignored, a background error survived: said, not swallowed.
    const onGuardNotice = (text: string) => dispatch({
      type: 'ADD_MESSAGE',
      message: { id: randomUUID(), role: 'system', content: `⚠ ${text}`, timestamp: new Date().toISOString() },
    });
    guardEvents.on('notice', onGuardNotice);
    // The session itself is saved with its first message (ensureSessionSaved).
    if (!isWritableFolder(workspacePath)) {
      readOnlyRef.current = true;
      dispatch({ type: 'ADD_MESSAGE', message: { id: randomUUID(), role: 'system', content: `⚠ ${readOnlyWorkspaceNotice(workspacePath)}`, timestamp: new Date().toISOString(), command: true } });
    }
    // Signed in? Prepare to mirror finished turns into a shared cloud session
    // (created lazily on the first turn). Best-effort — never blocks startup.
    try {
      const cloud = CloudClient.fromSession();
      if (cloud) cloudMirrorRef.current = { client: cloud, convId: null };
    } catch { /* not signed in — CLI stays fully local */ }
    cascadeRef.current = new Cascade(interactiveConfig(config), workspacePath);
    // A run can look at the web pages it makes, in the open preview or in a browser out of sight, and puts right what fails in them.
    cascadeRef.current.setRemoteWorkspaceMedia(previewRef.current);
    cascadeRef.current.getRouter().setSpending(SpendLog.ofThisComputer().for());
    // Before anything can call a model: /plan, the session's title and runs alike.
    attachCostNotice(cascadeRef.current.getRouter(), config, dispatch);
    // Servers connect here, before any run has put its listeners on: with
    // nobody listening, one not yet trusted is refused without being asked about.
    cascadeRef.current.on('mcp:approval-required', askForMcpServer(cascadeRef.current));
    cascadeRef.current.init().catch(async (err: unknown) => {
      const message = err instanceof Error ? err.message : String(err);
      setStartupWarning(`Init failed: ${await explainStartupError(message, config.providers).catch(() => message)}`);
    });
    validateConfiguredModels(config).then(setStartupWarning);
    return () => {
      guardEvents.off('notice', onGuardNotice);
      approvals.clear();
      persistRuntimeSession('COMPLETED');
      // Close any MCP servers / telemetry the Cascade orchestrator opened so
      // we don't leak child processes when the REPL exits.
      void previewRef.current.close().catch(() => { /* ignored on shutdown */ });
      cascadeRef.current?.close().catch(() => { /* ignored on shutdown */ });
      globalStoreRef.current?.close();
      store.close();
      console.warn = originalWarn;
      console.log = originalLog;
    };
  }, []);
  
  useEffect(() => {
    if (slashCompletions.length > 0 && slashIndex >= slashCompletions.length) {
      setSlashIndex(0);
    } else if (slashCompletions.length === 0 && slashIndex !== 0) {
      setSlashIndex(0);
    }
  }, [slashCompletions.length, slashIndex]);

  // The run's timers tick once a second while it works, and stand still after.
  useEffect(() => {
    if (!state.isExecuting) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [state.isExecuting]);

  // New messages snap the alt-screen transcript back to the newest line.
  useEffect(() => {
    setHistoryOffset(0);
  }, [state.messages.length]);

  // The completed agent tree collapses on the user's NEXT keystroke (see the
  // input onChange handler) rather than on an idle timer. A timer-driven
  // repaint while the user is away wipes any in-progress mouse selection —
  // when nothing is executing and nobody is typing, the screen must stay
  // perfectly still so native drag-select + right-click copy work.

  /** Change one setting: in the config, on disk, and in the live session. */
  const applySetting = useCallback(async (item: SettingItem, value: unknown): Promise<string> => {
    // Checked on a copy first: a value the schema refuses is reported, and
    // neither the live config nor the file is touched.
    const checked = tryChange(config, item, value);
    if (!checked.ok) return `Couldn't save it. ${checked.error}`;
    // The keys as they were: one another Cascade saved meanwhile is kept.
    const base = config.providers.map((p) => ({ ...p }));
    // A failed save must not activate a new endpoint or key in this session.
    if (!checked.endpointConfig) item.set?.(config, value);
    const written = writeProjectConfig(workspacePath, (checked.endpointConfig ?? config) as never, undefined, base);
    if (!written.ok) return `Couldn't save ${item.label}: ${written.error}`;
    if (checked.endpointConfig) config.providers = checked.endpointConfig.providers;
    if (item.id === 'theme') setTheme(getTheme(String(value)));
    // The running session's transports follow the saved proxy from here on, not from the next start.
    if (isProxySetting(item)) applyProxyConfig(config);
    const running = runAbortRef.current !== null;
    if (item.applies !== 'restart') {
      if (running) pendingReconfigureRef.current = true;
      else await reconfigureNow().catch((err: unknown) => setStartupWarning(`Settings: ${err instanceof Error ? err.message : String(err)}`));
    }
    return `${changedText(item, config)}${running && item.applies !== 'restart' ? ' Applies from the next run.' : ''}`;
  }, [config, workspacePath, reconfigureNow]);

  /** Read the config again from disk (after /sync pull) and hand it to the live session. */
  const reloadConfig = useCallback(async () => {
    const cm = new ConfigManager(workspacePath);
    await cm.load();
    Object.assign(config, cm.getConfig());
    if (runAbortRef.current) pendingReconfigureRef.current = true;
    else await reconfigureNow();
  }, [config, workspacePath, reconfigureNow]);

  const runSettingAction = useCallback(async (item: SettingItem, passphrase: string | undefined, progress: (text: string) => void): Promise<string> => {
    switch (item.action) {
      case 'models': setSettingsView(null); setIsShowingModels(true); return 'Opening the model picker.';
      case 'login': {
        const who = await accountLine();
        if (who && !who.startsWith('signed in, but')) return `Already signed in: ${who}. Sign out first to switch accounts.`;
        return signInHere(progress);
      }
      case 'logout': return signOutHere();
      case 'connections': return connectionsText(config);
      case 'app-connect': case 'app-disconnect':
      case 'huggingface-signin': case 'huggingface-status': case 'huggingface-signout': {
        try {
          const result = item.action.startsWith('app-')
            ? await appAction(item.action.slice(4), item.id.replace(/-disconnect$/, ''), workspacePath, progress)
            : await huggingFaceAction(item.action.slice('huggingface-'.length), progress);
          if (item.action !== 'huggingface-status') await reloadConfig();
          return result;
        } catch (err) {
          if (err instanceof Error && err.message.startsWith('Provider registration needed')) return 'Provider registration needed. See docs/work-connections.md.';
          return 'Connection failed. Check app permissions and try again.';
        }
      }
      case 'chatgpt-signin': {
        const text = await signInChatGpt(progress);
        // The plan row is derived from the sign-in: take it into the live session.
        if (text.startsWith('✓')) await reloadConfig().catch(() => undefined);
        return text;
      }
      case 'chatgpt-signout': {
        const text = await signOutChatGpt();
        await reloadConfig().catch(() => undefined);
        return text;
      }
      case 'chatgpt-status': return chatGptStatusText();
      case 'copilot-signin': {
        const text = await connectCopilot(progress);
        if (text.startsWith('✓')) await reloadConfig().catch(() => undefined);
        return text;
      }
      case 'copilot-signout': {
        const text = await disconnectCopilot();
        await reloadConfig().catch(() => undefined);
        return text;
      }
      case 'copilot-status': return copilotStatusText();
      case 'openrouter-signin': {
        const text = await signInOpenRouter(progress, workspacePath);
        if (text.startsWith('✓')) await reloadConfig().catch(() => undefined);
        return text;
      }
      case 'openrouter-signout': {
        const text = await signOutOpenRouter(workspacePath);
        await reloadConfig().catch(() => undefined);
        return text;
      }
      case 'openrouter-status': return openRouterStatusText(workspacePath);
      case 'sync-push': return pushSettings(workspacePath, passphrase ?? '');
      case 'sync-pull': {
        const out = await pullSettings(workspacePath, passphrase ?? '');
        if (out.startsWith('✓')) await reloadConfig().catch(() => undefined);
        return out;
      }
      case 'mcp': setSettingsView(null); void slashCommandRef.current?.('/mcp'); return 'Listing your MCP servers.';
      case 'checkpoints': { await checkpointEndRef.current; setSettingsView(null); void slashCommandRef.current?.('/checkpoints'); return 'Listing checkpoints.'; }
      default: return 'Nothing to do.';
    }
  }, [workspacePath, reloadConfig]);

  const handleSlashCommand = useCallback(async (trimmed: string) => {
    const switchSession = (id: string) => {
      if (id === sessionIdRef.current) return;
      sessionIdRef.current = id;
      // Old tabs hold the previous chat's host permissions, storage and way into its prompt.
      void previewRef.current.close().catch(() => { /* already detached */ });
    };
    const result = await slashRef.current.handle(trimmed, {
      sessionId: sessionIdRef.current,
      workspacePath,
      onOutput: (text) => {
        const safeText = stringifySlashOutput(text);
        if (!safeText) return;
        dispatch({ type: 'ADD_MESSAGE', message: { id: randomUUID(), role: 'assistant', content: safeText, timestamp: new Date().toISOString(), command: true } });
      },
      onClear: () => {
        dispatch({ type: 'CLEAR' });
        // What was printed is in the terminal's scrollback, which the screen
        // can't take back: the terminal is cleared, screen and scrollback.
        if (!altScreen && process.stdout.isTTY) writeToTerminal('\x1b[2J\x1b[3J\x1b[H');
      },
      onExit: () => { markQuitByUser(); exit(); },
      onThemeChange: (name) => setTheme(getTheme(name)),
      onExport: async (fmt) => {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const exportPath = path.join(workspacePath, `cascade-export-${stamp}.${fmt === 'json' ? 'json' : 'md'}`);
        if (fmt === 'json') {
          await fs.writeFile(exportPath, JSON.stringify({ sessionId: sessionIdRef.current, messages: state.messages }, null, 2), 'utf-8');
        } else {
          const markdown = state.messages.map((msg) => `## ${msg.role.toUpperCase()} — ${msg.timestamp}\n\n${msg.content}`).join('\n\n');
          await fs.writeFile(exportPath, markdown, 'utf-8');
        }
      },
      // /rollback is /undo for every run this session made, from the same
      // checkpoints. (It used to restore file snapshots looked up by session,
      // which are filed under each run's task id, so it never found any.)
      onRollback: async (args: string[]) => {
        if (runAbortRef.current) return 'A run is in progress. Stop it first (Esc or Ctrl+C), then /rollback.';
        await checkpointEndRef.current;
        const { count, blocked } = rollbackCount(checkpointsRef.current!.list(), sessionCheckpointsRef.current);
        if (!count) {
          return blocked
            ? `Not rolled back: another Cascade has run in this project since this session's last run, and /undo takes runs back newest first. /checkpoints lists them.`
            : 'Nothing to roll back: this session has no run left that isn\'t undone already.';
        }
        const undoing = undoingRef.current.then(async () => describeUndo(await checkpointsRef.current!.undo(count, args.includes('--force'))));
        undoingRef.current = undoing.catch(() => undefined);
        try {
          const text = await undoing;
          return blocked ? `${text}\n\n${blocked} earlier run${blocked === 1 ? '' : 's'} of this session came before another Cascade's run and ${blocked === 1 ? 'was' : 'were'} left as ${blocked === 1 ? 'it was' : 'they were'}.` : text;
        } catch (err) {
          return `Couldn't roll back: ${err instanceof Error ? err.message : String(err)}`;
        }
      },
      onUndo: async (args: string[]) => {
        if (runAbortRef.current) return 'A run is in progress. Stop it first (Esc or Ctrl+C), then /undo.';
        const n = Math.max(1, Number.parseInt(args.find((a) => /^\d+$/.test(a)) ?? '1', 10));
        const undoing = undoingRef.current.then(async () => {
          await checkpointEndRef.current;
          return describeUndo(await checkpointsRef.current!.undo(n, args.includes('--force')));
        });
        undoingRef.current = undoing.catch(() => undefined);
        try {
          return await undoing;
        } catch (err) {
          return `Couldn't undo: ${err instanceof Error ? err.message : String(err)}`;
        }
      },
      onSettings: async (args: string[]) => {
        if (!args.length) { setSettingsView({}); return 'Opening settings. ←→ moves between sections, Esc closes.'; }
        const [name, ...rest] = args;
        const section = SECTIONS.find((sec) => sec.id === name!.toLowerCase() || sec.title.toLowerCase().startsWith(name!.toLowerCase()));
        if (section && !rest.length) { setSettingsView({ section: section.id }); return `Opening settings: ${section.title}.`; }
        const item = findSetting(name!);
        if (!item) { setSettingsView({ search: args.join(' ') }); return `No setting is called "${name}"; showing what matches.`; }
        if (!rest.length || item.kind === 'action' || item.kind === 'secret' || item.kind === 'endpoint') {
          // A key is typed in the panel, never on the command line, where it would stay in the history.
          setSettingsView({ search: item.label });
          return (item.kind === 'secret' || item.kind === 'endpoint') && rest.length ? 'Keys are entered in the panel, so they stay out of your input history. Press Enter on it there.' : `Opening settings at ${item.label}.`;
        }
        const parsed = parseValue(item, rest.join(' '));
        if (!parsed.ok) return parsed.error;
        return applySetting(item, parsed.value);
      },
      onLogin: async () => {
        const who = await accountLine();
        if (who && !who.startsWith('signed in, but')) return `Already signed in: ${who}.`;
        return signInHere((text) => {
          const timestamp = new Date().toISOString();
          dispatch({ type: 'ADD_MESSAGE', message: { id: randomUUID(), role: 'system', content: text, timestamp } });
        });
      },
      onLogout: async () => signOutHere(),
      onSync: async (args: string[]) => {
        const sub = (args[0] ?? '').toLowerCase();
        if (sub !== 'push' && sub !== 'pull') return 'Usage: /sync push (upload this machine\'s keys) or /sync pull (get them here). Both ask for your sync passphrase.';
        // The passphrase is typed in the panel, masked, never into the input line.
        setSettingsView({ search: sub === 'push' ? 'upload this machine' : 'get my keys' });
        return 'Press Enter on it, then type your sync passphrase.';
      },
      onPreview: async (page) => {
        try { return previewSaid(await previewRef.current.open(pageIn(workspacePath, page))); } catch (err) { return err instanceof Error ? err.message : String(err); }
      },
      onCheckpoints: async () => {
        await checkpointEndRef.current;
        return describeCheckpoints(checkpointsRef.current!.list());
      },
      onSteer: (args: string[], as: 'change' | 'next') => {
        const text = args.join(' ').trim();
        if (!state.isExecuting) return 'No task is running. Send it as a message.';
        if (text) { say(text, as); return ''; }
        // With no words: a new course for what was typed already.
        const one = as === 'change' ? said.find((s) => s.status === 'next' && !s.late) : said.findLast((s) => s.status === 'sorting' || s.status === 'passed' || s.status === 'noted');
        if (one) { say(one.text, as, one.id); return ''; }
        return as === 'change' ? 'Usage: /steer <change to the running task>. On its own it takes the first of "Up next" into this task.'
          : 'Usage: /next <what to do after the running task>. On its own it puts off the last change nobody has started on.';
      },
      onBranch: async () => {
        const store = storeRef.current;
        if (!store) return;
        if (!sessionSavedRef.current) {
          dispatch({ type: 'ADD_MESSAGE', message: { id: randomUUID(), role: 'system', content: 'Nothing to branch yet: send a prompt first.', timestamp: new Date().toISOString(), command: true } });
          return;
        }
        const newSessionId = randomUUID();
        try {
          store.branchSession(sessionIdRef.current, newSessionId);
          switchSession(newSessionId);
          const timestamp = new Date().toISOString();
          dispatch({ type: 'ADD_MESSAGE', message: { id: randomUUID(), role: 'assistant', content: `Branched session. New Session ID: ${newSessionId}`, timestamp, command: true } });
        } catch (err) { console.error(`Branching failed:`, err); }
      },
      onModelInfo: () => {
        const router = cascadeRef.current?.getRouter();
        if (!router) return 'No models loaded';
        return ['T1', 'T2', 'T3'].map((t) => {
          const tier = t as 'T1' | 'T2' | 'T3';
          const m = router.getModelForTier(tier);
          const configured = config.models[tier.toLowerCase() as 't1' | 't2' | 't3'];
          return `${t}: ${m?.name ?? 'none'} (${m?.provider ?? '—'})${configured ? ` | configured: ${configured}` : ''}`;
        }).join('\n');
      },
      onModelPicker: async () => { setIsShowingModels(true); return 'Opening model picker — choose provider → tier → model (ESC to exit).'; },
      onModelsInfo: async () => { setIsShowingModels(true); return 'Opening interactive models explorer... (ESC to exit)'; },
      onProvidersInfo: () => listConfiguredProviders(config),
      onConfigInfo: () => formatConfigSummary(config),
      onRetry: async () => {
        const prompt = lastPrompt(state.messages) ?? lastUserPrompt.current;
        if (!prompt) return 'No previous user prompt to retry.';
        await handleSubmit(prompt);
        return `Retried: ${prompt}`;
      },
      onSearch: async (args) => searchSessionsAndMessages(args.join(' ').trim(), workspacePath),
      onDiagnose: async () => diagnoseRuntime(config, workspacePath),
      onLogs: async (args) => showRecentLogs(args, workspacePath),
      onResume: async (args) => {
        const snapshot = await loadSessionSnapshot(args, workspacePath);
        if (typeof snapshot === 'string') return snapshot;
        switchSession(snapshot.session.id);
        hydrateResumeState(snapshot, { dispatch, treeNodesRef, nodeLogsRef, startedAtRef, setInputHistory, setHistoryIndex, setCurrentIdentityId, storeRef });
        sessionSavedRef.current = true;
        sessionCheckpointsRef.current = new Set();
        missedNoticeRef.current.forget();
        return `Restored session ${snapshot.session.title} with ${snapshot.messages.length} messages.`;
      },
      onMcpList: async () => {
        const cascade = cascadeRef.current;
        if (!cascade) return 'Cascade not initialized.';
        const toolRegistry = cascade.getToolRegistry();
        // Tools are registered as `mcp__server__tool`; splitting that on the
        // old `::` separator yielded undefined and crashed the command.
        const servers = mcpServersIn(toolRegistry.getToolDefinitions().map((t) => toolRegistry.getTool(t.name)));
        if (servers.length === 0) return 'No MCP tools connected.';

        const lines = [`Connected MCP Servers (${servers.length}):`];
        for (const { server, tools } of servers) {
          lines.push(`\n● ${server} (${tools.length} tools)`);
          tools.forEach((t) => lines.push(`  - ${t.name} — ${t.description}`));
        }
        return lines.join('\n');
      },
      onCopy: (args) => {
        const n = Math.max(1, Number.parseInt(args[0] ?? '1', 10) || 1);
        // The model's answers only: a slash command's output is not one.
        const msg = lastAnswer(state.messages, n);
        if (!msg) return n === 1 ? 'No answer from the model to copy yet.' : `No answer found ${n} back.`;
        const method = writeClipboardSync(msg.content);
        if (!method) {
          return 'Copy failed — no clipboard tool found (pbcopy/clip/xclip/wl-copy) and not running in a terminal.';
        }
        const which = n === 1 ? 'last response' : `response ${n} back`;
        return method === 'osc52'
          ? `✔ Copied ${which} (${msg.content.length} chars) via terminal escape — works over SSH if your terminal supports OSC 52.`
          : `✔ Copied ${which} (${msg.content.length} chars) to clipboard.`;
      },
      onDictate: async (args) => {
        const dictation = terminalDictation();
        if (args[0] === 'remove') {
          try { await dictation.forgetModel(); } catch (e) { return e instanceof Error ? e.message : String(e); }
          return '✔ The speech model is off this computer.';
        }
        if (args.length > 0) return 'Usage: /dictate [remove]';
        void dictation.start();
        return '';
      },
      onWhy: () => formatDecisionTrail(decisionLogRef.current),
      onRate: (args) => {
        const cascade = cascadeRef.current;
        if (!cascade) return 'Not ready yet.';
        const rating = (args[0] ?? '').toLowerCase();
        if (rating !== 'good' && rating !== 'bad') {
          return 'Usage: /rate good | bad';
        }
        const recorded = cascade.rateLastRun(rating as 'good' | 'bad');
        if (!recorded) return 'Nothing to rate — run a task first, or auto-routing is not enabled.';
        return rating === 'good'
          ? '✔ Rated good — models used for this task type got a boost.'
          : '✔ Rated bad — models used for this task type were penalised. Auto-routing will try alternatives next time.';
      },
      onComms: () => {
        dispatch({ type: 'TOGGLE_COMMS' });
        return state.showComms
          ? 'Agent comms feed hidden. /comms to bring it back.'
          : 'Agent comms feed enabled — agent-to-agent traffic will appear during runs.';
      },
      onCostInfo: () => { dispatch({ type: 'TOGGLE_COST' }); return ''; },
      onBudget: (args) => {
        const router = cascadeRef.current?.getRouter();
        if (!router) return 'Router not initialised yet.';

        if (args[0] === 'set' && args[1]) {
          const amount = parseFloat(args[1].replace(/^\$/, ''));
          if (isNaN(amount) || amount <= 0) {
            return 'Invalid amount. Usage: /budget set 1.00';
          }
          router.setSessionBudget(amount);
          // The REPL's copy too: a later /settings change hands Cascade the
          // whole config, and a cap missing from it would be dropped.
          config.budget = { ...config.budget, sessionBudgetUsd: amount };
          return `✔ Session budget set to $${amount.toFixed(2)}. Cascade will stop new tasks once this limit is reached.`;
        }

        if (args[0] === 'clear') {
          router.setSessionBudget(null);
          const { sessionBudgetUsd: _cleared, ...rest } = config.budget ?? {};
          config.budget = rest as typeof config.budget;
          return '✔ Session budget cap removed.';
        }

        // Show current status
        const cap = router.getSessionBudget();
        const spent = router.getSessionSpend();
        if (!cap) {
          return `Session budget: none (no cap set)\nSpent so far:   $${spent.toFixed(6)}\n\nSet a cap with: /budget set <amount>  (e.g. /budget set 0.50)`;
        }
        const remaining = Math.max(0, cap - spent);
        const pct = Math.min(100, Math.round((spent / cap) * 100));
        const bar = meterBar(pct, 20);
        return `Session budget:  $${cap.toFixed(2)}\nSpent:           $${spent.toFixed(6)} (${pct}%)\nRemaining:       $${remaining.toFixed(6)}\n[${bar}]`;
      },
      onCompact: async () => {
        const prompt = 'Please summarize our conversation so far to keep the context compact and efficient.';
        await handleSubmit(prompt);
        return 'Triggered context compaction. The agent will now summarize the history...';
      },
      onStatus: () => formatRuntimeStatus([...treeNodesRef.current.values()], nodeLogsRef.current),
      onTree: () => { 
        dispatch({ type: 'TOGGLE_DETAILS' }); 
        return 'Toggled agent tree visualization.'; 
      },
      onSessions: async () => {
        const store = storeRef.current;
        if (!store) return 'No session store loaded.';
        const sessions = store.listSessions(undefined, 12);
        if (!sessions.length) return 'No saved sessions yet.';
        return sessions.map((s, idx) => `${idx + 1}. ${s.title}\n   id: ${s.id}\n   updated: ${new Date(s.updatedAt).toLocaleString()}\n   tokens: ${s.metadata.totalTokens} · cost: $${s.metadata.totalCostUsd.toFixed(4)}`).join('\n\n');
      },
      onIdentity: async (args) => {
        if (args.length === 0) {
          if (identities.length === 0) return 'No identities found.';
          const list = identities.map(id => {
            const isActive = id.id === currentIdentityId;
            const isDef = id.isDefault ? ' [Default]' : '';
            return `  ${isActive ? '●' : '○'} ${id.name} (${id.id.slice(0, 8)}...)${isDef}`;
          }).join('\n');
          return `Available identities:\n\n${list}\n\nUse /identity <name|id> to switch.`;
        }
        const target = args.join(' ').trim();
        const match = identities.find((identity) => identity.id === target || identity.name.toLowerCase() === target.toLowerCase() || identity.id.startsWith(target));
        if (!match) return `Unknown identity: ${target}`;
        setCurrentIdentityId(match.id);
        storeRef.current?.updateSession(sessionIdRef.current, { identityId: match.id, updatedAt: new Date().toISOString() });
        return `Active identity set to ${match.name}`;
      },
      onAuto: (args) => {
        const cascade = cascadeRef.current;
        if (!cascade) return 'Not ready yet.';
        const sub = (args[0] ?? '').toLowerCase();
        if (sub === 'complete') return 'When idle, enter /auto complete <task> and confirm to run once without prompts.';
        if (sub === 'on' || sub === 'enable') {
          cascade.setAutonomy('auto');
          // The REPL's copy too: a later /settings change hands it to Cascade
          // whole, and a stale mode in it would quietly undo this.
          config.autonomy = 'auto';
          return '✔ Auto mode on. Cascade works on its own, and asks only before something /undo can\'t take back: deleting files, sending anything off this computer (push, publish, deploy, email), rewriting git history, installs and system changes, writing outside the project, dropping database data, stopping processes, changing permissions, or a command it can\'t read. Every run is checkpointed: /undo takes it back. Budget caps still apply.';
        }
        if (sub === 'off' || sub === 'disable') {
          cascade.setAutonomy('manual');
          config.autonomy = 'manual';
          return '✔ Auto mode off. Cascade asks before each change, and before running its plan if you set that in /settings.';
        }
        return `Auto mode is ${cascade.getAutonomy() === 'auto' ? 'on' : 'off'}. /auto on or /auto off. Use /auto complete <task> for one run without prompts.`;
      },
      onPlan: async (args) => {
        const cascade = cascadeRef.current;
        if (!cascade) return 'Not ready yet.';
        const prompt = args.join(' ').trim();
        if (!prompt) return 'Usage: /plan <prompt> — previews the decomposition without running it.';
        try {
          return formatPlanPreview(await cascade.previewPlan(prompt));
        } catch (e) {
          return `Could not build a plan preview: ${e instanceof Error ? e.message : String(e)}`;
        }
      },
      onReplan: async (args) => {
        // The last prompt, not the last thing typed: /replan itself is a slash command.
        const last = lastPrompt(state.messages);
        if (!last) return 'Nothing to re-plan yet — run a task first.';
        const guidance = args.join(' ').trim();
        const prompt = guidance
          ? `Re-plan and improve on the previous attempt. Guidance: ${guidance}\n\nOriginal task: ${last}`
          : `Re-plan and improve on the previous attempt at this task:\n\n${last}`;
        await handleSubmit(prompt);
        return guidance ? 'Re-planning with your guidance…' : 'Re-planning the last task…';
      },
      onContinue: async (args) => {
        const cascade = cascadeRef.current;
        if (!cascade) return 'Not ready yet.';
        // Claiming while a run is in flight is unsafe: handleSubmit would QUEUE
        // this prompt (it is not a slash command), and the active run's finally
        // would then settle the checkpoint we just claimed for a run that has
        // not started — destroying it. Refuse before taking the claim rather
        // than taking one we cannot honour.
        if (state.isExecuting) {
          return 'A task is already running — wait for it to finish (or press Esc to stop it) before using /continue.';
        }
        const n = args[0] ? parseInt(args[0].replace(/[^0-9]/g, ''), 10) : NaN;
        const opts = Number.isFinite(n) && n > 0 ? { maxTokens: n } : {};
        // Try the durable checkpoint first — it survives a crash or a restart
        // and carries the finished sections, so they are not re-run. The
        // in-memory record is the same-process fallback.
        const prompt = (await cascade.prepareDurableResume(opts)) ?? cascade.prepareResume(opts);
        if (!prompt) {
          return 'Nothing to continue — no interrupted task was found for this workspace.';
        }
        try {
          await handleSubmit(prompt);
        } catch (err) {
          // The claim was taken by prepareDurableResume but the run never
          // started. Hand it straight back rather than leaving the checkpoint
          // unavailable until the lease times out.
          await cascade.releaseClaimedResume();
          throw err;
        }
        return '';
      },
    });

    if (result.output) {
      const safeOutput = stringifySlashOutput(result.output);
      // Shown, as a command's output: not a turn of the conversation, so not saved with it.
      dispatch({ type: 'ADD_MESSAGE', message: { id: randomUUID(), role: result.handled ? 'assistant' : 'error', content: safeOutput, timestamp: new Date().toISOString(), command: true } });
    }
  }, [workspacePath, exit, state.messages, state.isExecuting, said, say, identities, currentIdentityId, persistMessage, applySetting]);
  slashCommandRef.current = handleSlashCommand;

  /** Runs one message: typed just now, or typed during the last run to come after it. */
  const runPrompt = useCallback(async (trimmed: string, completeAutonomous = false) => {
    setConfirmTask(null);
    const timestamp = new Date().toISOString();
    dispatch({ type: 'ADD_MESSAGE', message: { id: randomUUID(), role: 'user', content: trimmed, timestamp } });
    persistMessage('user', trimmed, timestamp);
    // Listed from its first prompt on (not from launch).
    persistRuntimeSession('ACTIVE', trimmed);
    lastUserPrompt.current = trimmed;
    lastSubmittedInputRef.current = trimmed;
    dispatch({ type: 'SET_EXECUTING', isExecuting: true });
    dispatch({ type: 'SET_STREAMING', isStreaming: true });
    const cascade = cascadeRef.current;
    if (!cascade) {
      // Cascade failed to initialise — don't leave the UI stuck with
      // isExecuting=true (input field disabled, spinner running forever).
      dispatch({ type: 'SET_EXECUTING', isExecuting: false });
      dispatch({ type: 'SET_STREAMING', isStreaming: false });
      dispatch({ type: 'ADD_MESSAGE', message: { id: randomUUID(), role: 'error', content: 'Cascade not initialised. Check your configuration and restart.', timestamp: new Date().toISOString() } });
      return;
    }
    setCompleteActive(completeAutonomous);
    mark({ type: 'began', sessionId: TERMINAL });
    treeNodesRef.current.clear(); rebuildTree(); setTreeScrollOffset(0);
    activityRef.current.clear();
    setSelectedNodeId(null);
    setRunStartedAt(Date.now());
    setRunEndedAt(null);
    dispatch({ type: 'CLEAR_PEER_EVENTS' });
    const onRoot = ({ role }: RootTierEvent) => {
      const tierId = role === 'T1' ? 'T1' : `${role.toLowerCase()}-root` as 't2-root' | 't3-root';
      rootTierIdRef.current = tierId;
      recordNodeEvent({ tierId, role, label: rootLabel(role), currentAction: 'Starting…', status: 'ACTIVE' });
    };
    const answer = new LiveAnswer(() => rootTierIdRef.current, {
      append: (text) => dispatch({ type: 'APPEND_STREAM', text }),
      replace: (text) => dispatch({ type: 'REPLACE_STREAM', text }),
    });
    // tier:status fires very frequently during execution. Coalesce into 100ms
    // batches so we don't trigger SET_TREE + UPDATE_COST on every event — the
    // unbatched version flickered badly on maximized terminals.
    const pendingStatusEvents: TierStatusEvent[] = [];
    let statusThrottleTimeout: NodeJS.Timeout | null = null;
    const flushStatus = () => {
      const events = pendingStatusEvents.splice(0);
      let lastTool: string | null = null;
      for (const ev of events) {
        recordNodeEvent(ev);
        if (ev.currentAction?.startsWith('Using tool:')) {
          lastTool = ev.currentAction.replace('Using tool:', '').trim();
        }
      }
      if (lastTool !== null) dispatch({ type: 'SET_ACTIVE_TOOL', toolName: lastTool });
      const stats = cascade.getRouter().getStats();
      const savings = cascade.getRouter().getDelegationSavings();
      dispatch({ type: 'UPDATE_COST', tokens: stats.totalTokens, costUsd: stats.totalCostUsd, byProvider: stats.callsByProvider, byTier: stats.callsByTier, costByTier: stats.costByTier, tokensByTier: stats.tokensByTier, costByFeature: stats.costByFeature, savedUsd: savings.savedUsd, savedPct: savings.savedPct, unpricedByModel: unpricedByModel(stats.untrackedByTierModel) });
      statusThrottleTimeout = null;
    };
    // What each node does, for the cascade view: redrawn at most every 100 ms.
    let activityTimer: NodeJS.Timeout | null = null;
    const activityChanged = () => {
      if (!activityTimer) activityTimer = setTimeout(() => { activityTimer = null; setActivityVersion((v) => v + 1); }, 100);
    };
    cascade.on('tool:call', (ev: { id: string; tierId: string; toolName: string; input?: Record<string, unknown> }) => { activityRef.current.toolCall(ev); activityChanged(); });
    cascade.on('tool:result', (ev: { id: string; tierId: string; toolName: string; output?: string; error?: string }) => { activityRef.current.toolResult(ev); activityChanged(); });
    cascade.on('tier:thinking', (ev: { tierId: string; call?: number; text?: string; done?: boolean }) => { activityRef.current.think(ev); activityChanged(); });
    // Also attached at startup; this covers a router made since (a reconfigure).
    attachCostNotice(cascade.getRouter(), config, dispatch);
    cascade.on('tier:root', onRoot);
    cascade.on('stream:token', answer.token);
    cascade.on('stream:replace', answer.replace);
    cascade.on('steer', (update: SteerUpdate) => {
      mark({ type: 'stands', said: { ...update, sessionId: TERMINAL } });
      // A notice wraps in the transcript and leaves the live answer buffer alone.
      if (update.status === 'answered') dispatch({ type: 'ADD_NOTICE', message: {
        id: update.id, role: 'system', content: standing(update), timestamp: new Date().toISOString(), command: true,
      } });
    });
    cascade.on('tier:status', (ev: TierStatusEvent) => {
      pendingStatusEvents.push(ev);
      if (!statusThrottleTimeout) statusThrottleTimeout = setTimeout(flushStatus, 100);
    });
    // Agent-to-agent comms — same 100ms coalescing as tier:status so a
    // chatty swarm of T3s can't render-thrash the live area.
    const pendingPeerEvents: PeerMessageEvent[] = [];
    let peerThrottleTimeout: NodeJS.Timeout | null = null;
    const flushPeerEvents = () => {
      const events = pendingPeerEvents.splice(0);
      if (events.length) dispatch({ type: 'ADD_PEER_EVENTS', events });
      peerThrottleTimeout = null;
    };
    cascade.on('peer:message', (ev: PeerMessageEvent) => {
      pendingPeerEvents.push(ev);
      if (!peerThrottleTimeout) peerThrottleTimeout = setTimeout(flushPeerEvents, 100);
    });
    cascade.on('run:cancelled', (payload: { reason?: string; partialOutput?: string }) => {
      dispatch({
        type: 'ADD_MESSAGE',
        message: {
          id: randomUUID(),
          role: 'system',
          content: `⊘ Task cancelled${payload.partialOutput ? ' — partial work above is kept.' : '.'}`,
          timestamp: new Date().toISOString(),
        },
      });
    });
    cascade.on('budget:warning', (payload: { spentUsd: number; capUsd: number; spendPct: number; remainingUsd: number; limit?: 'day' | 'chat' }) => {
      const bar = meterBar(payload.spendPct, 10);
      dispatch({
        type: 'ADD_MESSAGE',
        message: {
          id: randomUUID(),
          role: 'system',
          content: `⚠ ${payload.limit === 'day' ? 'Today’s limit' : 'Budget warning'}: ${payload.spendPct}% used ($${payload.spentUsd.toFixed(4)} of $${payload.capUsd.toFixed(2)}) — $${payload.remainingUsd.toFixed(4)} remaining  [${bar}]`,
          timestamp: new Date().toISOString(),
        },
      });
    });
    // A provider's account went out of service mid-run. Worth a visible line
    // rather than only a /why entry: the run carries on spending, just on a
    // different account, and nobody would think to go looking for that.
    cascade.on('provider:exhausted', (payload: {
      provider: string; modelId: string; kind: string; message: string; failedOverTo?: string;
    }) => {
      dispatch({
        type: 'ADD_MESSAGE',
        message: {
          id: randomUUID(),
          role: 'system',
          content: payload.failedOverTo
            ? `⚠ ${payload.provider} is out for this run — ${payload.message} Continuing on ${payload.failedOverTo}; this run's remaining spend goes to that account.`
            : `⚠ ${payload.provider} is out for this run — ${payload.message}`,
          timestamp: new Date().toISOString(),
        },
      });
    });
    cascade.on('budget:exceeded', (payload: { reason: string }) => {
      dispatch({
        type: 'ADD_MESSAGE',
        message: {
          id: randomUUID(),
          role: 'error',
          content: `Budget exceeded: ${payload.reason.replace(/\.$/, '')}. New LLM calls rejected.`,
          timestamp: new Date().toISOString(),
        },
      });
    });
    // Boardroom: pause Complex runs for plan sign-off (planApproval: 'always').
    cascade.on('plan:approval-required', (payload: PlanApprovalRequest) => {
      setPlanApprovalRequest(payload);
    });
    // The router serves the whole session. Its generation moves on when the
    // run begins, and that run's own stats are kept under it: a call from the
    // previous run that settles late stays with that run.
    const generationBefore = cascade.getRouter().getRunGeneration();
    const runGeneration = () => {
      const generation = cascade.getRouter().getRunGeneration();
      return generation === generationBefore ? null : generation;
    };
    /**
     * This run's report, once every call it made has settled (or 30 s have
     * passed): a call that lands after the run returned still belongs to it.
     * Null for a run that never began, which has no stats of its own.
     * Started now, as the run ends, with this run's decisions and T1 model:
     * its cloud send may wait behind earlier ones, by which time later runs
     * have begun, and could have dropped this run's usage.
     */
    const runReportLater = (durationMs: number, after?: Promise<unknown>): (() => Promise<CloudRunReport | null>) => {
      const generation = runGeneration();
      if (generation === null) return async () => null;
      const router = cascade.getRouter();
      // The T1 model savings are measured against, as it was for this run:
      // a later model pick must not change what this run saved.
      const report = settledRunReport(router, generation, {
        t1Model: router.getTierModel('T1'), decisions: cascade.getDecisionLog(), durationMs,
      }, after);
      return () => report;
    };
    let checkpoint: Checkpoint | null = null;
    const authGen = authGenRef.current;
    // What became of what was typed meanwhile, and whether the rest goes by itself now.
    let steered: SteerUpdate[] | undefined;
    let endedWell = false;
    earlyRef.current = [];
    try {
      runAbortRef.current = new AbortController();
      // Record the project first, so this run can be undone; a run that
      // can't be checkpointed goes ahead, and auto mode then asks about
      // every change, as before.
      await checkpointEndRef.current;
      await reconfiguringRef.current;
      await undoingRef.current;
      checkpoint = await checkpointsRef.current!.begin(trimmed).catch(() => null);
      if (checkpoint) sessionCheckpointsRef.current.add(checkpoint.n);
      setLastCheckpoint(checkpoint);
      // Otherwise it asks before each change, and there is nothing that happens unseen.
      const missed = !completeAutonomous && cascade.getAutonomy() === 'auto' ? missedNoticeRef.current.of('here', checkpoint) : null;
      if (missed) dispatch({ type: 'ADD_NOTICE', message: { id: randomUUID(), role: 'system', content: describeMissed(missed), timestamp: new Date().toISOString() } });
      if (readOnlyRef.current) cascade.injectGuidance(READ_ONLY_GUIDANCE);
      const runSignal = runAbortRef.current.signal;
      const running = cascade.run({
        prompt: trimmed,
        workspacePath,
        ...(completeAutonomous ? { completeAutonomous: true } : {}),
        undoable: checkpoint !== null,
        // …and whether a file a call names is one the checkpoint records.
        ...(checkpoint ? { checkpointed: (paths: string[]) => checkpointsRef.current!.covers(paths) } : {}),
        signal: runSignal,
        identityId: currentIdentityId,
        conversationHistory: conversationHistory(state.messages),
        approvalCallback: async (req, withdrawn) => {
          // Written down at once: if the session dies here, the next start says where.
          noteStep(`waiting for your answer on ${req.toolName}`);
          return new Promise<{ approved: boolean; always: boolean }>((resolve) => {
            approvals.ask(req, resolve, withdrawn ? AbortSignal.any([runSignal, withdrawn]) : runSignal);
          });
        }
      });
      const early = earlyRef.current;
      earlyRef.current = null;
      for (const { text, options } of early) cascade.steer(text, options);
      const result = await running;
      steered = result.steered;
      answer.flush();
      flushStatus();
      flushPeerEvents();
      const stats = cascade.getRouter().getStats();
      const savings = cascade.getRouter().getDelegationSavings();
      dispatch({ type: 'UPDATE_COST', tokens: stats.totalTokens, costUsd: stats.totalCostUsd, byProvider: stats.callsByProvider, byTier: stats.callsByTier, costByTier: stats.costByTier, tokensByTier: stats.tokensByTier, costByFeature: stats.costByFeature, savedUsd: savings.savedUsd, savedPct: savings.savedPct, unpricedByModel: unpricedByModel(stats.untrackedByTierModel) });
      // Drawn now, before the reply goes to the scrollback, which never draws it again.
      const stopped = runAbortRef.current?.signal.aborted === true;
      endedWell = !stopped;
      // What was asked for meanwhile stands between the request and the answer it went into.
      for (const update of (steered ?? []).filter((s) => s.status === 'noted' || tookIn(s))) {
        const { text } = update;
        const at = new Date().toISOString();
        // A thank-you stays on screen, and is no part of what was asked for.
        const asks = tookIn(update);
        dispatch({ type: 'ADD_MESSAGE', message: { id: randomUUID(), role: 'user', content: text, timestamp: at, ...(asks ? { added: true } : { command: true }) } });
        if (asks) persistMessage('user', text, at, true);
      }
      // A stopped run keeps what it wrote, without the core's raw "incomplete" note.
      const output = stopped ? withoutCancelNote(result.output) : result.output;
      const thumbnails = output
        ? await prepareThumbnails(output, workspacePath, process.stdout.columns ?? 80, [workspacePath, statePath(workspacePath)]).catch(() => ({}))
        : {};
      if (output) {
        dispatch({ type: 'COMMIT_STREAM', finalText: output, timestamp: new Date().toISOString(), thumbnails });
        persistMessage('assistant', output, new Date().toISOString());
      } else {
        dispatch({ type: 'SET_STREAMING', isStreaming: false });
      }
      // Mirror the finished turn into the shared cloud session (best-effort),
      // with what this run cost: the cloud's /why and spend report read it.
      // A run with no text resolves normally: stopped by the user, or a model
      // that answered with nothing. What it spent is recorded either way,
      // with no empty reply.
      // Name the session on its first exchange (async). Started before the
      // run's report, which waits for it: the title's model call is part of
      // what this run spent.
      let titled: Promise<unknown> | undefined;
      if (!sessionTitleGeneratedRef.current && storeRef.current) {
        sessionTitleGeneratedRef.current = true;
        titled = generateSessionName(trimmed, cascadeRef.current).then(name => {
          if (name && storeRef.current) {
            storeRef.current.updateSession(sessionIdRef.current, { title: name, updatedAt: new Date().toISOString() });
            persistRuntimeSession('ACTIVE');
          }
        }).catch(() => { /* non-critical */ });
      }
      const reportFor = runReportLater(result.durationMs, titled);
      // When it finished: a send queued behind a slow one still counts on this day.
      const endedAt = Date.now();
      queueCloud(async (sameAccount) => {
        const report = await reportFor();
        if (!report || !sameAccount()) return;
        // A stopped run returns what it had written so far: kept, as a stop.
        if (output) return mirrorTurnToCloud(withAdded(trimmed, steered), { content: output, ...cloudTurnAccounting(report) }, stopped ? 'stopped' : 'answered', endedAt);
        return recordRunSpendInCloud(stopped ? 'stopped' : 'answered', report, endedAt);
      }, authGen);
      // One-line run receipt — the delegation economics in scrollback.
      const receipt = formatRunReceipt(result, stats.totalCostUsd, savings, stopped);
      if (receipt) {
        dispatch({ type: 'ADD_MESSAGE', message: { id: randomUUID(), role: 'system', content: receipt, timestamp: new Date().toISOString() } });
      }
    } catch (err: unknown) { 
      const message = err instanceof Error ? err.message : String(err);
      dispatch({ type: 'ADD_MESSAGE', message: { id: randomUUID(), role: 'error', content: message, timestamp: new Date().toISOString() } }); 
      // Its calls were billed all the same. A run that never began (setup
      // failed before it) has no stats of its own, and nothing is sent.
      const outcome = runAbortRef.current?.signal.aborted ? 'stopped' : 'failed';
      const reportFor = runReportLater(0);
      const endedAt = Date.now();
      queueCloud(async (sameAccount) => {
        const report = await reportFor();
        if (report && sameAccount()) await recordRunSpendInCloud(outcome, report, endedAt);
      }, authGen);
    }
    finally {
      noteStep(null);
      answer.stop();
      if (statusThrottleTimeout) { clearTimeout(statusThrottleTimeout); statusThrottleTimeout = null; }
      if (peerThrottleTimeout) { clearTimeout(peerThrottleTimeout); peerThrottleTimeout = null; }
      setActivityVersion((v) => v + 1);
      setRunEndedAt(Date.now());
      decisionLogRef.current = cascade.getDecisionLog();
      approvals.clear();
      cascade.removeAllListeners();
      // MCP approval also serves initialization and reconfiguration between
      // runs. Keep exactly one listener, including during the first run.
      cascade.on('mcp:approval-required', askForMcpServer(cascade));
      setPlanApprovalRequest(null);
      const finalStats = cascade.getRouter().getStats();
      const currentSession = storeRef.current?.getSession(sessionIdRef.current);
      if (currentSession) {
        storeRef.current?.updateSession(sessionIdRef.current, {
          metadata: {
            ...currentSession.metadata,
            totalTokens: finalStats.totalTokens,
            totalCostUsd: finalStats.totalCostUsd,
          }
        });
      }
      if (checkpoint) {
        const begun = checkpoint;
        checkpointEndRef.current = checkpointsRef.current!.end(begun).then(setLastCheckpoint, () => undefined);
      }
      runAbortRef.current = null;
      if (pendingReconfigureRef.current) {
        pendingReconfigureRef.current = false;
        // Kept, and awaited before the next run starts: new provider settings
        // clear the router's bindings, and a run begun before they are made
        // again would find none.
        void reconfigureNow().catch(() => undefined);
      }
      cancelArmedRef.current = false;
      setCancelAttempted(false);
      setCancelling(false);
      earlyRef.current = null;
      setCompleteActive(false);
      mark({ type: 'over', sessionId: TERMINAL, steered, well: endedWell });
      dispatch({ type: 'SET_EXECUTING', isExecuting: false });
    }
  }, [persistMessage, state.messages, workspacePath, rebuildTree, recordNodeEvent, mark]);

  const handleSubmit = useCallback(async (userInput: string) => {
    if (slashCompletions.length > 0) {
      const selected = slashCompletions[slashIndex];
      if (selected && selected !== userInput.trim()) {
        setInput(selected + ' ');
        setSlashIndex(0);
        return;
      }
    }
    const trimmed = userInput.trim();
    if (!trimmed) {
      // Enter on an empty line while a run works: stop following the picked node.
      if (state.isExecuting) setSelectedNodeId(null);
      return;
    }
    if (state.isExecuting) {
      if (slashRef.current.isSlashCommand(trimmed)) {
        setInput('');
        dispatch({ type: 'ADD_MESSAGE', message: { id: randomUUID(), role: 'user', content: redactSecrets(trimmed), timestamp: new Date().toISOString(), command: true } });
        setCommandRunning(true);
        try { await handleSlashCommand(trimmed); } finally { setCommandRunning(false); }
        return;
      }
      setInputHistory((prev) => [trimmed, ...prev.filter((item) => item !== trimmed)].slice(0, 100));
      setHistoryIndex(null);
      setInput('');
      say(trimmed);
      return;
    }
    // Don't record slash commands in the up-arrow history — recalling /why, /cost
    // etc. isn't useful and conflicts with the scroll mechanism. Only real prompts.
    if (!slashRef.current.isSlashCommand(trimmed)) {
      setInputHistory((prev) => [trimmed, ...prev.filter((item) => item !== trimmed)].slice(0, 100));
    }
    setHistoryIndex(null);
    // The /cost panel is an answer to /cost: the next thing sent puts it away.
    if (trimmed.split(/\s+/)[0] !== '/cost') dispatch({ type: 'HIDE_COST' });
    if (slashRef.current.isSlashCommand(trimmed)) {
      // Echo the command immediately so there's a visual cue it was sent, and
      // show a running indicator while async commands (e.g. /plan) do their work.
      // A key typed into it is masked: the chat is sent to the model later.
      dispatch({ type: 'ADD_MESSAGE', message: { id: randomUUID(), role: 'user', content: redactSecrets(trimmed), timestamp: new Date().toISOString(), command: true } });
      // Cleared first: a command that opens a panel (/settings, /model) takes
      // the keyboard, and the line would stay behind it with its suggestions open.
      setInput('');
      setCommandRunning(true);
      try { await handleSlashCommand(trimmed); } finally { setCommandRunning(false); }
      return;
    }
    setInput('');
    await runPrompt(trimmed);
  }, [handleSlashCommand, slashCompletions, slashIndex, state.isExecuting, runPrompt, say]);

  // Only a submission from the terminal can confirm. Queued tasks, retries,
  // slash command expansions and resumed work never go through this gate.
  const submitTyped = (value: string) => {
    if (confirmTask) {
      setInput('');
      setConfirmTask(null);
      if (value === 'RUN' && !state.isExecuting && !commandRunning) void runPrompt(confirmTask, true);
      return;
    }
    const task = /^\/auto\s+complete\s+([\s\S]+)$/i.exec(value.trim())?.[1];
    if (task && !state.isExecuting && !commandRunning) {
      setHistoryIndex(null);
      setInput('');
      setConfirmTask(task);
      return;
    }
    void handleSubmit(value);
  };

  // What was typed to come next goes by itself once the run is over.
  const goesNow = nextToGo(said, TERMINAL, state.isExecuting);
  useEffect(() => {
    if (!goesNow) return;
    mark({ type: 'gone', id: goesNow.id });
    void runPrompt(goesNow.text);
  }, [goesNow, runPrompt, mark]);

  // ── Dictation: words appear at the end of the line as they are spoken ──
  const dictation = terminalDictation();
  const dictationStage = useSyncExternalStore(dictation.subscribe, () => dictation.state().stage);
  /** Words are being written into the line, or a question is waiting: the keyboard is dictation's. */
  const dictating = dictationStage !== 'idle' && dictationStage !== 'downloading' && dictationStage !== 'failed';
  /** Something else is asking: Enter must answer that alone. */
  const approval = state.approvalRequest;
  const asking = Boolean(approval || planApprovalRequest || isShowingModels || settingsView);
  const inputRef = useRef(input);
  inputRef.current = input;
  useEffect(() => dictation.attach(intoBox({
    read: () => ({ text: inputRef.current, start: inputRef.current.length, end: inputRef.current.length }),
    write: (text) => setInput(sanitizeTerminalInput(text)),
  })), [dictation]);
  useEffect(() => {
    if (!asking || !dictating) return;
    if (dictationStage === 'recording') void dictation.finish();
    else if (dictationStage !== 'transcribing') dictation.cancel();
  }, [asking, dictating, dictationStage, dictation]);

  useInput((_input, key) => {
    if (confirmTask) {
      if (key.escape || (key.ctrl && _input === 'c')) { setConfirmTask(null); setInput(''); }
      return;
    }
    if (!asking) {
      const talk = key.ctrl && _input === 't';
      if (dictating && !(key.ctrl && _input === 'c')) {
        if (key.escape) dictation.cancel();
        else if (key.return && dictationStage === 'needs-model') void dictation.download();
        else if ((key.return || talk) && dictationStage === 'recording') void dictation.finish();
        return;
      }
      if (talk) { void dictation.start(); return; }
      if (dictationStage === 'downloading' && key.escape && !state.isExecuting) { dictation.cancel(); return; }
      if (dictationStage === 'failed') dictation.cancel(); // it was read: put it away
    }
    // When the interactive model picker is open it owns the keyboard.
    // Let Ctrl+C still exit, but route every other key (incl. arrows, Enter,
    // Tab, number keys, Esc) to the picker's own useInput so navigation
    // isn't hijacked — this is the root-cause fix for the "only ↑ worked
    // in the model selector" regression.
    if (isShowingModels || settingsView) {
      if (key.ctrl && _input === 'c') {
        if (quitAttempted) { markQuitByUser(); exit(); return; }
        setQuitAttempted(true);
      }
      return;
    }
    if (key.ctrl && _input === 'c') {
      // A task is running → Ctrl+C cancels it (double-press confirm), not exit.
      if (state.isExecuting) {
        if (cancelArmedRef.current) {
          cancelArmedRef.current = false;
          setCancelAttempted(false);
          setCancelling(true);
          runAbortRef.current?.abort();
          return;
        }
        cancelArmedRef.current = true;
        setCancelAttempted(true);
        return;
      }
      // Idle → quit Cascade (double-press confirm).
      if (quitAttempted) {
        markQuitByUser();
        exit();
        return;
      }
      setQuitAttempted(true);
      return;
    }
    if (key.escape) {
      // ESC cancels a running task outright (single press).
      if (state.isExecuting) { cancelArmedRef.current = false; setCancelAttempted(false); setCancelling(true); runAbortRef.current?.abort(); return; }
      if (quitAttempted) { setQuitAttempted(false); return; }
      if (isShowingModels) { setIsShowingModels(false); return; }
      const waiting = said.find((s) => s.waiting);
      if (waiting) {
        setInput(waiting.text);
        mark({ type: 'gone', id: waiting.id });
        return;
      }
      // Restore last submitted message if input is empty and not currently executing
      if (!input && lastSubmittedInputRef.current && !state.isExecuting) {
        setInput(lastSubmittedInputRef.current);
        setHistoryIndex(null);
        return;
      }
      setInput('');
      setHistoryIndex(null);
      return;
    }
    // Alt-screen transcript scrolling — PgUp/PgDn page through history.
    if (altScreen && (key.pageUp || key.pageDown)) {
      const { rows: tRows, lines: tLines } = transcriptMetaRef.current;
      const step = Math.max(1, tRows - 1);
      const maxOffset = Math.max(0, tLines - tRows);
      setHistoryOffset((prev) => Math.min(Math.max(0, key.pageUp ? prev + step : prev - step), maxOffset));
      return;
    }
    if (state.isExecuting && !input && state.agentTree && (key.upArrow || key.downArrow)) {
      setSelectedNodeId((cur) => stepSelection(state.agentTree!, cur, activityRef.current, key.upArrow ? -1 : 1));
      return;
    }
    if (state.isExecuting && !input && key.tab) { dispatch({ type: 'TOGGLE_COMMS' }); return; }
    if (key.upArrow && !input.includes('\n')) {
      if (slashCompletions.length > 0) { setSlashIndex(p => (p <= 0 ? slashCompletions.length - 1 : p - 1)); return; }
      const nextIndex = historyIndex === null ? 0 : Math.min(historyIndex + 1, inputHistory.length - 1);
      if (inputHistory[nextIndex]) { setHistoryIndex(nextIndex); setInput(inputHistory[nextIndex]!); }
    } else if (key.downArrow && !input.includes('\n')) {
      if (slashCompletions.length > 0) { setSlashIndex(p => (p + 1) % slashCompletions.length); return; }
      if (historyIndex === null) return;
      const nextIndex = historyIndex - 1; setHistoryIndex(nextIndex < 0 ? null : nextIndex); setInput(nextIndex < 0 ? '' : inputHistory[nextIndex]!);
    } else if (key.tab && slashCompletions.length > 0) {
      const selected = slashCompletions[slashIndex];
      if (selected) {
        setInput(selected + ' ');
        setSlashIndex(0);
        return;
      }
    }
    // Ensure slashIndex is handled when characters are deleted
    if ((key.backspace || key.delete) && slashCompletions.length > 0) {
      setSlashIndex(0);
    }
  });

  // Terminal dimensions react to resize events so the layout budget and
  // StatusBar width never go stale mid-session (previously `columns` was
  // read once per render with a 100-col fallback and never refreshed).
  const [termSize, setTermSize] = useState(() => ({
    columns: stdout?.columns ?? 100,
    rows: stdout?.rows ?? 40,
  }));
  useEffect(() => {
    if (!stdout) return;
    const onResize = () => setTermSize({ columns: stdout.columns ?? 100, rows: stdout.rows ?? 40 });
    stdout.on('resize', onResize);
    return () => { stdout.off('resize', onResize); };
  }, [stdout]);
  const width = termSize.columns;
  const adaptiveMode = computeAdaptiveLayoutMode(termSize.columns, termSize.rows);

  // Row budget for live panels — shrinks panels before the live area can
  // outgrow the viewport, which would force Ink into full-screen redraws
  // (the flicker users see on small/busy terminals).
  const saidNow = saidLines(said);
  const budgetOpts = {
    saidRows: saidNow.length,
    isTypingCommand,
    showCost: state.showCost && adaptiveMode !== 'narrow',
    showDetails: state.showDetails && adaptiveMode === 'wide',
    showComms: state.showComms && state.peerEvents.length > 0 && adaptiveMode === 'wide',
  };
  const liveBudget = computeLiveAreaBudget(termSize.rows, budgetOpts);
  const tierSummary = activeTierSummary(state.agentTree);

  // Alt-screen transcript: history renders as a line-windowed view
  // (PgUp/PgDn) because the alternate screen has no native scrollback.
  const transcriptRows = altScreen
    ? computeTranscriptRows(termSize.rows, liveBudget, { ...budgetOpts, treeVisible: state.agentTree != null })
    : 0;
  const transcriptLines = altScreen ? flattenTranscript(state.messages, width) : [];
  const transcript = altScreen ? windowTranscript(transcriptLines, historyOffset, transcriptRows) : null;
  transcriptMetaRef.current = { rows: transcriptRows, lines: transcriptLines.length };

  useEffect(() => {
    // Actively DISABLE mouse reporting on mount so the terminal's own
    // scrollback handles the wheel (and PgUp / PgDn) and native drag-select
    // + right-click copy keep working. Completed messages live in the
    // scrollback via Ink <Static> since v0.5.4 — if we capture mouse events
    // here, the wheel scrolls nothing and the user can't see history. The
    // strip-and-swallow branch below stays as defense-in-depth in case
    // another layer turns capture back on.
    disableMouseReporting();

    const onData = (data: Buffer) => {
      const str = data.toString();

      if (containsMouseSequence(str)) {
        lockInputTemporarily();
        return; // swallow — the terminal's native scrollback handles wheel
      }

      // Ctrl+Up / Ctrl+Down — scroll the agent tree (not the chat).
      if (str === '\x1b[1;5A') { setTreeScrollOffset(p => Math.max(0, p - 1)); return; }
      if (str === '\x1b[1;5B') { setTreeScrollOffset(p => p + 1); return; }

      // Forward-delete (\x1b[3~) is handled by SafeTextInput's own raw-stdin
      // listener — we deliberately don't handle it here to avoid duplicates.
    };

    process.stdin.on('data', onData);
    return () => {
      disableMouseReporting();
      process.stdin.removeListener('data', onData);
    };
  }, [lockInputTemporarily]);

  return (
    <Box flexDirection="column" width={width}>
      {/* Conversation history.
          Normal mode: Static items are written to the terminal scrollback
          ONCE and never re-rendered — this is what kills the per-render
          write cost that flickered on maximized terminals.
          Alt-screen mode: no scrollback exists, so history renders as a
          fixed-height line window scrolled with PgUp/PgDn. */}
      {altScreen && transcript ? (
        <Box flexDirection="column" paddingX={1} height={transcriptRows + 2}>
          <Text color={theme.colors.muted} dimColor>
            {transcript.above > 0 ? `↑ ${transcript.above} more lines · PgUp` : ' '}
          </Text>
          {transcript.visible.map((line, i) => {
            if (line.headerRole) {
              const style = TRANSCRIPT_HEADER_STYLE[line.headerRole];
              return (
                <Text key={`h-${i}`} color={theme.colors[style.color]} bold>
                  {style.prefix} {style.label}
                </Text>
              );
            }
            return <Text key={`l-${i}`} wrap="truncate-end">{line.text || ' '}</Text>;
          })}
          <Text color={theme.colors.muted} dimColor>
            {transcript.below > 0 ? `↓ ${transcript.below} more lines · PgDn` : ' '}
          </Text>
        </Box>
      ) : (
        <Static key={state.clears} items={state.messages}>
          {(msg) => (
            <ChatMessage
              key={msg.id}
              role={msg.role}
              content={msg.content}
              timestamp={msg.timestamp}
              theme={theme}
              {...(msg.thumbnails ? { thumbnails: msg.thumbnails } : {})}
            />
          )}
        </Static>
      )}

      {/* ── Live area: everything below re-renders on each batch ── */}

      <StatusBar
        theme={theme}
        tierModels={{
          t1: config.models?.t1,
          t2: config.models?.t2,
          t3: config.models?.t3,
        }}
        tokens={state.totalTokens}
        costUsd={state.totalCostUsd}
        unpricedCalls={Object.values(state.unpricedByModel).reduce((a, n) => a + n, 0)}
        usingChatGptPlan={usesChatGptPlan(config)}
        savedUsd={state.savedUsd}
        workspacePath={workspacePath}
        isExecuting={state.isExecuting}
        activeTier={state.agentTree?.status === 'ACTIVE' ? 'T1' : undefined}
        autonomy={completeActive ? 'complete' : cascadeRef.current?.getAutonomy() ?? (config.autonomy === 'auto' ? 'auto' : 'manual')}
        checkpoint={lastCheckpoint?.n ?? null}
        {...(runStartedAt !== null ? { elapsedMs: (runEndedAt ?? now) - runStartedAt } : {})}
      />

      {startupWarning && (
        <Box paddingX={2}>
          <Text color="yellow">{startupWarning}</Text>
        </Box>
      )}

      {state.messages.length === 0 && !state.isStreaming && (
        <WelcomeBanner theme={theme} config={config} workspacePath={workspacePath} sessionId={sessionIdRef.current} />
      )}

      {/* Live streaming response — capped to the last 8 lines so a long
          generation can't push the rest of the live area off-screen. The
          full text shows in scrollback once it commits. */}
      {state.isStreaming && state.streamBuffer && (
        <Box flexDirection="column" paddingX={1} marginTop={1}>
          <Box>
            <Text color={theme.colors.accent} bold>◈ CASCADE</Text>
            <Text color={theme.colors.muted}> streaming…</Text>
          </Box>
          {tailLines(state.streamBuffer, 8).map((line, i) => (
            <Text key={i} wrap="wrap">{line}</Text>
          ))}
        </Box>
      )}

      {settingsView && (
        <SettingsPanel
          config={config}
          theme={theme}
          {...(settingsView.section ? { initialSection: settingsView.section } : {})}
          {...(settingsView.search !== undefined ? { initialSearch: settingsView.search } : {})}
          onChange={applySetting}
          onAction={runSettingAction}
          onClose={() => setSettingsView(null)}
          active={!state.approvalRequest && !planApprovalRequest}
        />
      )}

      {isShowingModels && (
        <Box paddingX={1}>
          <ModelsDisplay
            providers={config.providers.map(p => p.type)}
            modelsByProvider={cachedModels}
            onSelect={(sel) => { void applyModelPick(sel); }}
            onClose={() => setIsShowingModels(false)}
          />
        </Box>
      )}

      {/* Compact agent tree — collapses on the next keystroke after completion */}
      {adaptiveMode === 'narrow' && state.agentTree ? (
        <CompactStatus
          theme={theme}
          activeT2Count={tierSummary.t2}
          activeT3Count={tierSummary.t3}
          currentAction={tierSummary.action ?? state.agentTree.currentAction}
          activeTool={state.activeTool}
          isStreaming={state.isStreaming}
        />
      ) : (
        // The cascade: the tree, and beside it (under it when narrow) what
        // the picked or busiest node is doing. Comms show in its panel.
        <CascadeView
          root={state.agentTree}
          activity={activityRef.current}
          version={activityVersion}
          selectedId={selectedNodeId}
          width={width}
          maxRows={Math.max(6, liveBudget.treeMaxRows + (state.showComms ? liveBudget.commsMaxEvents : 0))}
          theme={theme}
          peerEvents={state.peerEvents}
          showComms={state.showComms}
          now={runEndedAt ?? now}
        />
      )}

      {adaptiveMode === 'wide' && state.showDetails && liveBudget.showTimeline && (
        <TimelinePanel nodes={[...treeNodesRef.current.values()]} theme={theme} currentIndex={timelineIndex} onChangeIndex={setTimelineIndex} />
      )}
      {adaptiveMode !== 'narrow' && state.showCost && <CostTracker theme={theme} totalTokens={state.totalTokens} totalCostUsd={state.totalCostUsd} callsByProvider={state.callsByProvider} callsByTier={state.callsByTier} costByTier={state.costByTier} tokensByTier={state.tokensByTier} costByFeature={state.costByFeature} unpricedByModel={state.unpricedByModel} compact={liveBudget.costCompact} savedUsd={state.savedUsd} savedPct={state.savedPct} />}
      {liveBudget.collapsed && (state.showCost || state.showDetails || state.agentTree != null) && (
        <Text color={theme.colors.muted} dimColor>  ▸ panels collapsed (small terminal)</Text>
      )}
      {approval && <ApprovalPrompt key={approval.key} request={approval.request} theme={theme} onDecision={(decision) => {
        if (!approval.decide(decision)) return;
        // Tool name and the answer only: where a crash right after an answer happened.
        noteStep(`carrying on after you answered "${decision.approved ? (decision.always ? 'a' : 'y') : 'n'}" to ${approval.request.toolName}`);
      }} />}
      {planApprovalRequest && (
        <PlanApproval
          request={planApprovalRequest}
          theme={theme}
          editable={config.planReview?.editable !== false}
          onDecision={(approved, note, editedPlan) => {
            setPlanApprovalRequest(null);
            // editedPlan is structurally a TaskPlan (the original minus dropped sections).
            cascadeRef.current?.resolvePlanApproval(approved, note, editedPlan as never);
          }}
        />
      )}
      {/* Suggestion panel — fixed height so the input below doesn't jump as
          entries filter while typing. Sized for header (1) + 8 entries +
          up to 2 scroll indicators = 11 rows worst case. */}
      {isTypingCommand && (
        <Box flexDirection="column" borderStyle="round" borderColor={theme.colors.border} paddingX={1}>
          <Box flexDirection="row" justifyContent="space-between">
            <Text color={theme.colors.muted}>Commands  ↑↓ navigate · ↵ select · Tab complete</Text>
            {slashEntries.length > SLASH_PAGE_SIZE && (
              <Text color={theme.colors.muted} dimColor>
                {slashIndex + 1}/{slashEntries.length}
              </Text>
            )}
          </Box>
          {/* Constant layout: 1 "above" row + exactly SLASH_PAGE_SIZE item rows
              + 1 "below" row, every slot always rendered (blank when empty). A
              stable row count and one <Text> per row let Ink fully clear each
              line, so scrolling never leaves residue from a longer prior frame. */}
          <Text color={theme.colors.muted} dimColor wrap="truncate">
            {slashViewStart > 0 ? `  ↑ ${slashViewStart} more above` : ' '}
          </Text>
          {Array.from({ length: SLASH_PAGE_SIZE }).map((_, i) => {
            const globalIdx = slashViewStart + i;
            const entry = slashEntries[globalIdx];
            if (!entry) return <Text key={`slash-empty-${i}`}> </Text>;
            const isSelected = globalIdx === slashIndex;
            return (
              <Box key={entry.command} flexDirection="row">
                <Box width={18} flexShrink={0}>
                  <Text color={isSelected ? theme.colors.accent : theme.colors.foreground} bold={isSelected} wrap="truncate">
                    {(isSelected ? '› ' : '  ') + entry.command}
                  </Text>
                </Box>
                <Text color={theme.colors.muted} dimColor wrap="truncate">
                  {entry.description || ' '}
                </Text>
              </Box>
            );
          })}
          <Text color={theme.colors.muted} dimColor wrap="truncate">
            {slashViewStart + SLASH_PAGE_SIZE < slashEntries.length
              ? `  ↓ ${slashEntries.length - slashViewStart - SLASH_PAGE_SIZE} more below`
              : ' '}
          </Text>
        </Box>
      )}
      {/* ── Hint bar — keyboard shortcuts, hidden during execution ── */}
      <HintBar theme={theme} isExecuting={state.isExecuting} picked={selectedNodeId !== null} comms={state.showComms} />

      <DictationLine theme={theme} />
      <SaidLines lines={saidNow} theme={theme} />
      {confirmTask && (
        <Box flexDirection="column" borderStyle="round" borderColor="yellow" paddingX={1}>
          <Text bold color="yellow">⚠ Complete Autonomous · One run in {sanitizeTerminalInput(workspacePath)}</Text>
          <Text>{redactSecrets(confirmTask)}</Text>
          <Text>Cascade can run commands, change or delete files and send data without asking. Some actions cannot be undone.</Text>
          <Text>Only proceed in a trusted folder. Without a sandbox, commands have your computer permissions. Spending limits still apply.</Text>
          <Text bold>Type RUN and press Enter to start. Esc cancels.</Text>
        </Box>
      )}
      <Box borderStyle="round" borderColor={(quitAttempted || cancelAttempted || cancelling) ? 'red' : (state.isStreaming ? theme.colors.accent : theme.colors.border)} paddingX={2} flexDirection="column">
        {cancelling ? (
          <Box marginBottom={0}>
            <Text color="red" bold> ⊘ Cancelling — stopping in-flight work… </Text>
          </Box>
        ) : cancelAttempted ? (
          <Box marginBottom={0}>
            <Text color="red" bold> Press Ctrl+C again (or ESC) to cancel the running task </Text>
          </Box>
        ) : quitAttempted ? (
          <Box marginBottom={0}>
            <Text color="red" bold> Press Ctrl+C again to quit or ESC to return to TUI </Text>
          </Box>
        ) : commandRunning ? (
          <Box marginBottom={0}>
            <Text color={theme.colors.accent} bold> ⠋ Running command… </Text>
          </Box>
        ) : null}
        <Box flexDirection="row">
          <Text color={theme.colors.primary} bold>› </Text>
          <SafeTextInput
            focus={!asking && !dictating}
            value={input}
            manageMouseReporting={false}
            onChange={(val) => {
              if (isInputLockedRef.current) return;
              // Collapse the completed agent tree and comms feed now that the
              // user is typing again — this replaces the old idle timer, whose
              // repaint could wipe an in-progress mouse selection.
              if (!state.isExecuting && val.length > 0) {
                if (state.agentTree != null) dispatch({ type: 'CLEAR_TREE' });
                if (state.peerEvents.length > 0) dispatch({ type: 'CLEAR_PEER_EVENTS' });
              }
              // Defense in depth — SafeTextInput already sanitizes, but a brief
              // input-lock window can still pass through values we'd rather drop.
              setInput(sanitizeTerminalInput(val));
            }}
            onSubmit={submitTyped}
            placeholder={confirmTask ? 'RUN to confirm, anything else cancels' : state.isExecuting ? 'Ask for progress, change the task, or queue another…' : 'Ask Cascade anything… (/help for commands)'}
          />
        </Box>
      </Box>
    </Box>
  );
}

const TRANSCRIPT_HEADER_STYLE: Record<'user' | 'assistant' | 'system' | 'error', { prefix: string; label: string; color: 'primary' | 'accent' | 'muted' | 'error' }> = {
  user: { prefix: '▸', label: 'USER', color: 'primary' },
  assistant: { prefix: '◈', label: 'CASCADE', color: 'accent' },
  system: { prefix: '◦', label: 'SYSTEM', color: 'muted' },
  error: { prefix: '✗', label: 'ERROR', color: 'error' },
};

const DECISION_KIND_LABEL: Record<DecisionLogEntry['kind'], string> = {
  complexity: 'Complexity',
  model: 'Models',
  failover: 'Failover',
  escalation: 'Escalation',
  context: 'Context',
  'provider-exhausted': 'Provider out',
  budget: 'Budget',
  browser: 'Browser',
  skill: 'Skills',
};

function formatPlanPreview(plan: { complexity: string; sections: Array<{ sectionTitle: string; t3Subtasks?: unknown[] }>; reasoning?: string }): string {
  if (!plan?.sections?.length) return 'No plan could be produced for that prompt.';
  const lines = plan.sections.map((s, i) => {
    const workers = s.t3Subtasks?.length ?? 0;
    return `  ${i + 1}. ${s.sectionTitle}${workers ? `  (${workers} worker${workers !== 1 ? 's' : ''})` : ''}`;
  });
  const n = plan.sections.length;
  return [
    `Plan preview — ${plan.complexity} · ${n} section${n !== 1 ? 's' : ''} (not executed):`,
    ...lines,
    plan.reasoning ? `\n${plan.reasoning}` : '',
    '\nSend the prompt normally to run it.',
  ].filter(Boolean).join('\n');
}

function formatDecisionTrail(entries: DecisionLogEntry[]): string {
  if (!entries.length) {
    return 'No decision trail yet — run a prompt first, then /why explains how it was routed.';
  }
  const lines = entries.map((e, i) => `  ${i + 1}. ${DECISION_KIND_LABEL[e.kind]}: ${e.detail}`);
  return ['Decision trail for the last run', ...lines].join('\n');
}

function buildTreeFromFlatNodes(nodes: FlatTreeNode[]): TierNode | null {
  if (!nodes.length) return null;
  const cloned = new Map<string, FlatTreeNode>();
  for (const node of nodes) cloned.set(node.id, { ...node, children: [] });
  const roots: FlatTreeNode[] = [];
  for (const node of cloned.values()) {
    if (node.parentId && cloned.has(node.parentId)) cloned.get(node.parentId)!.children!.push(node);
    else roots.push(node);
  }
  return roots[0] || null;
}

async function validateConfiguredModels(config: CascadeConfig): Promise<string | null> {
  const problems: string[] = [];
  if (config.models.t1 && !inferProviderFromModelId(config.models.t1, config.providers)) problems.push(`T1: ${config.models.t1}`);
  return problems.length ? `Model warnings: ${problems.join(', ')}` : null;
}

/**
 * Exported for tests: this is the REPL's OWN copy of the provider-prefix
 * parsing, independent of the router's `resolveDynamicModel` — a provider added
 * to one list and not the other breaks the startup "Model warnings" banner
 * while the router itself works fine, which is exactly the kind of drift that
 * goes unnoticed.
 */
export function inferProviderFromModelId(id: string, providers: CascadeConfig['providers']): ProviderType | null {
  if (id.includes(':')) {
    const prefix = id.split(':')[0]!.toLowerCase();
    const validProviders = ['anthropic', 'openai', 'gemini', 'azure', 'openai-compatible', 'openrouter', 'ollama', 'chatgpt', 'copilot', 'huggingface'];
    if (validProviders.includes(prefix)) {
      return prefix as ProviderType;
    }
  }
  const lower = id.toLowerCase();
  if (lower.includes('gpt')) return 'openai';
  if (lower.includes('claude')) return 'anthropic';
  if (lower.includes('gemini')) return 'gemini';
  return providers[0]?.type || null;
}

function listConfiguredProviders(config: CascadeConfig): string { return config.providers.map(p => p.type).join(', '); }
function formatConfigSummary(config: CascadeConfig): string {
  const providers = config.providers?.map((p) => p.type).join(', ') || '(none)';
  const t1 = config.models?.t1 ?? 'auto';
  const t2 = config.models?.t2 ?? 'auto';
  const t3 = config.models?.t3 ?? 'auto';
  return [
    `Theme:         ${resolveThemeName(config.theme ?? 'midnight')}`,
    `Providers:     ${providers}`,
    `Models:        T1 ${t1}  ·  T2 ${t2}  ·  T3 ${t3}`,
    `Dashboard:     port ${config.dashboard?.port ?? '(unset)'}`,
    `Cascade Auto:  ${config.cascadeAuto ? 'on' : 'off'}`,
  ].join('\n');
}
function stringifySlashOutput(val: unknown): string { return typeof val === 'string' ? val : JSON.stringify(val); }
async function searchSessionsAndMessages(query: string, workspacePath: string): Promise<string> {
  if (!query) return 'Usage: /search <query>';
  const dbPath = statePath(workspacePath, STATE.memoryDb);
  
  // Check if DB exists
  try {
    await fs.access(dbPath);
  } catch {
    return 'No database found. Start a conversation first.';
  }

  const store = new MemoryStore(dbPath);
  try {
    const sessions = store.listSessions(undefined, 20).filter((s) => s.title.toLowerCase().includes(query.toLowerCase()));
    const messages = store.searchMessages(query, 20);
    
    if (sessions.length === 0 && messages.length === 0) {
      return `No results found for "${query}".`;
    }

    const lines = [
      `🔍 Search results for "${query}":`,
      '',
      `📂 Sessions (${sessions.length}):`,
      ...sessions.slice(0, 5).map((s) => `  - ${s.title} (ID: ${s.id.slice(0, 8)}...)`),
      sessions.length > 5 ? `  ... and ${sessions.length - 5} more` : '',
      '',
      `💬 Messages (${messages.length}):`,
      ...messages.slice(0, 8).map((m) => `  - [${m.role.toUpperCase()}] ${m.content.slice(0, 100)}${m.content.length > 100 ? '...' : ''}`),
      messages.length > 8 ? `  ... and ${messages.length - 8} more` : '',
    ];
    return lines.filter(Boolean).join('\n');
  } catch (err: unknown) {
    return `Search failed: ${err instanceof Error ? err.message : String(err)}`;
  } finally { store.close(); }
}

async function diagnoseRuntime(config: CascadeConfig, workspacePath: string): Promise<string> {
  const providers = config.providers.map((p) => `${p.type}${p.apiKey ? ' (key set)' : ' (no key)'}`).join('\n');
  const models = [`T1: ${config.models.t1 ?? 'default'}`, `T2: ${config.models.t2 ?? 'default'}`, `T3: ${config.models.t3 ?? 'default'}`].join('\n');
  const store = new MemoryStore(statePath(workspacePath, STATE.memoryDb));
  try {
    const sessions = store.listSessions(undefined, 3);
    return [
      'Provider checks:', providers || 'No providers configured.', '',
      'Configured models:', models, '',
      `Local sessions: ${sessions.length}`,
      ...sessions.map((s) => `- ${s.title} (${s.id})`),
    ].join('\n');
  } finally { store.close(); }
}

async function showRecentLogs(args: string[], workspacePath: string): Promise<string> {
  if (args[0] === 'exit') {
    // How the session before this one ended (see exit-guard.ts).
    // The running session's guard read the last ending before writing its own;
    // a fresh read of the file would find this session's "still running" record.
    const record = currentGuard()?.previous() ?? new ExitGuard(statePath(workspacePath, STATE.exitLog), CASCADE_VERSION).previous();
    if (!record) return 'No record of how an earlier session ended.';
    return [
      `Last session ended ${record.at} after ${record.uptimeSec}s (Cascade ${record.version}, pid ${record.pid}): ${record.clean ? 'you quit it.' : 'unexpectedly.'}`,
      `Why: ${record.reason}`,
      ...(record.running ? [`Working on: ${record.running}`] : []),
      ...(record.error ? [`Error:\n${record.error}`] : []),
      ...(record.survived?.length ? [`Errors it carried on past:\n${record.survived.join('\n')}`] : []),
    ].join('\n');
  }
  const limit = Number.parseInt(args[0] ?? '10', 10) || 10;
  const store = new MemoryStore(statePath(workspacePath, STATE.memoryDb));
  try {
    const logs = store.listRuntimeNodeLogs(undefined, undefined, limit);
    if (!logs.length) return 'No recent runtime logs.';
    return logs.map((log) => `[${log.timestamp}] ${log.role} ${log.label} — ${log.status}${log.currentAction ? ` — ${log.currentAction}` : ''}`).join('\n');
  } finally { store.close(); }
}

interface SessionResumeSnapshot {
  session: Session;
  messages: TranscriptMessage[];
  runtimeNodes: RuntimeNode[];
  runtimeLogs: RuntimeNodeLog[];
}

async function loadSessionSnapshot(args: string[], workspacePath: string): Promise<SessionResumeSnapshot | string> {
  const sessionId = args[0];
  if (!sessionId) return 'Usage: /resume <sessionId>';
  const store = new MemoryStore(statePath(workspacePath, STATE.memoryDb));
  try {
    const session = store.getSession(sessionId);
    if (!session) return `Session not found: ${sessionId}`;
    return {
      session,
      messages: fromStore(session.messages),
      runtimeNodes: store.listRuntimeNodes(sessionId, 500),
      runtimeLogs: store.listRuntimeNodeLogs(sessionId, undefined, 500),
    };
  } finally { store.close(); }
}

function hydrateResumeState(snapshot: SessionResumeSnapshot, options: {
  dispatch: React.Dispatch<ReplAction>;
  treeNodesRef: React.MutableRefObject<Map<string, FlatTreeNode>>;
  nodeLogsRef: React.MutableRefObject<Map<string, string[]>>;
  startedAtRef: React.MutableRefObject<string>;
  setInputHistory: React.Dispatch<React.SetStateAction<string[]>>;
  setHistoryIndex: React.Dispatch<React.SetStateAction<number | null>>;
  setCurrentIdentityId: React.Dispatch<React.SetStateAction<string | undefined>>;
  storeRef: React.MutableRefObject<MemoryStore | null>;
}) {
  const { dispatch, treeNodesRef, nodeLogsRef, startedAtRef, setInputHistory, setHistoryIndex, setCurrentIdentityId, storeRef } = options;
  startedAtRef.current = snapshot.session.createdAt;
  setInputHistory(snapshot.messages.filter((m) => m.role === 'user').map((m) => m.content));
  setHistoryIndex(null);
  setCurrentIdentityId(snapshot.session.identityId);
  dispatch({ type: 'CLEAR' });
  for (const msg of snapshot.messages) { dispatch({ type: 'ADD_MESSAGE', message: msg } as ReplAction); }
  treeNodesRef.current.clear();
  nodeLogsRef.current.clear();
  for (const node of snapshot.runtimeNodes) {
    treeNodesRef.current.set(node.tierId, { id: node.tierId, role: node.role, label: node.label, status: node.status, currentAction: node.currentAction, progressPct: node.progressPct, children: [], parentId: node.parentId });
  }
  for (const log of snapshot.runtimeLogs) {
    const history = nodeLogsRef.current.get(log.tierId) ?? [];
    nodeLogsRef.current.set(log.tierId, [...history.slice(-24), [log.status, log.currentAction].filter(Boolean).join(' — ')]);
  }
  dispatch({ type: 'SET_TREE', tree: buildTreeFromFlatNodes([...treeNodesRef.current.values()]) });
  storeRef.current?.updateSession(snapshot.session.id, { updatedAt: new Date().toISOString() });
}

function formatRuntimeStatus(nodes: FlatTreeNode[], nodeLogs: Map<string, string[]>): string {
  if (!nodes.length) return 'No active agent tree.';
  const active = nodes.filter((node) => node.status === 'ACTIVE');
  const failed = nodes.filter((node) => node.status === 'FAILED' || node.status === 'ESCALATED');
  const lines = [`Active nodes: ${active.length}`, `Failed nodes: ${failed.length}`, ''];
  for (const node of [...active, ...failed].slice(0, 10)) {
    lines.push(`[${node.role}] ${node.label} — ${node.status}`);
    const recent = (nodeLogs.get(node.id) ?? []).slice(-2);
    for (const entry of recent) lines.push(`  · ${entry}`);
  }
  return lines.join('\n');
}

async function generateSessionName(firstMessage: string, cascade: Cascade | null): Promise<string | null> {
  if (!cascade) return null;
  try {
    const router = cascade.getRouter();
    const prompt = `Generate a concise 3-5 word session title for this AI conversation. Return ONLY the title, no punctuation, no quotes.\n\nFirst message: "${firstMessage.slice(0, 200)}"`;
    const result = await router.generate('T3', {
      messages: [{ role: 'user', content: prompt }],
      maxTokens: 20,
    });
    const name = result.content.trim().replace(/^["']|["']$/g, '').slice(0, 60);
    return name || null;
  } catch {
    return null;
  }
}
