import EventEmitter, { setMaxListeners } from 'node:events';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import { glob } from 'glob';
import type { EscalationContext,
  Identity,
  EscalationDecision,
  ApprovalRequest,
  ApprovalResponse,
  CascadeConfig,
  CascadeRunOptions,
  CascadeRunResult,
  ConversationMessage,
  ModelInfo,
  ImageAttachment,
  PermissionRequest,
  ProviderType,
  Risk,
  StreamChunk,
  TaskComplexity,
  TierRole,
  T2Result,
  T3Result,
  SkillOffer,
  TokenUsage,
} from '../types.js';
import { CascadeRouter } from './router/index.js';
import { reviewCommand } from './permissions/command-review.js';
import { SpendLog } from './router/spending.js';
import { isPlanBilled } from './router/pricing.js';
import { budgetNote, directAnswerPrompt, plannedCallUsd, T2_CALLS_PER_SECTION, T3_CALLS_PER_SUBTASK } from './router/run-budget.js';
import { T1Administrator, type PlanApprovalDecision, type TaskPlan } from './tiers/t1-administrator.js';
import { T2Manager } from './tiers/t2-manager.js';
import { reasonForPerson } from './tiers/recovery.js';
import { composeRootSectionOutput, isInternalTaskLabel, summaryLeadsRootAnswer } from './tiers/escalation-policy.js';
import { quickAnswerRule } from './abilities.js';
import { ACTING_INTEGRITY_RULE, REPORTING_INTEGRITY_RULE } from './tiers/integrity.js';
import { BROWSER_ROUTING_RULE, BROWSER_TOOL } from './tiers/browser-planning.js';
import { MultimodalRegistry } from './multimodal/registry.js';
import type { FeedbackSource } from './router/feedback-prior.js';
import { DeadModelStore, fileDeadModelPersistence } from './router/dead-models.js';

/** A run's tokens across its tiers: the router keeps them per tier. */
export function sumTiers(byTier: Record<string, number> | undefined): number {
  let total = 0;
  for (const v of Object.values(byTier ?? {})) total += Number.isFinite(v) ? v : 0;
  return total;
}

/**
 * How long an escalation waits for an answer. Long enough that someone who
 * stepped away for a coffee still gets to decide; short enough that a hosted
 * run doesn't hold a worker slot all afternoon.
 */
const ESCALATION_DECISION_TIMEOUT_MS = 5 * 60_000;
/**
 * How long a questionnaire waits for an answer.
 *
 * Shorter than the escalation gate deliberately. An unanswered escalation
 * discards a section's work, so it is worth waiting out; an unanswered question
 * only means the model proceeds on its own reading and says so, which is a much
 * cheaper outcome to reach — and two minutes is already long enough that anyone
 * who is going to answer has.
 */
const CLARIFICATION_TIMEOUT_MS = 2 * 60_000;
import { buildMediaTools, type AssetSink, type MediaMirror } from '../tools/generate-media.js';
import { buildReportImageTools, type ImageSink } from '../tools/report-images.js';
import { ImageAssets, type WorkspaceImageReader } from '../media/report-images.js';
import { attachedDirFor, attachedImagesNote, imageUrlsIn, keepAttachedImages } from './attached-images.js';
import { checklistRules, craftNotes, latestMessage, looksLikeBuildRequest } from './tiers/domain-checklists.js';
import { plainFileLinks } from './file-links.js';
import { acceptanceDirFor, hideFromGit } from './tiers/acceptance-checks.js';
import { leftNote, MAX_MENDS, mendSubtask, pageFaults, sameFaults, touchesPages, type WebPages } from './tiers/page-mend.js';
import { canBeTried, isToRead, theWork, lookedThrough, mayLookAgain, secondLookSubtask, unfinishedNote, workTouched } from './tiers/second-look.js';
import { openSqlite } from '../utils/sqlite.js';
import { writeGuardedWorkspaceFile, writeRemoteWorkspaceFile } from '../tools/utils/guarded-write.js';
import { buildDocumentTools } from '../tools/generate-document.js';
import { RunBreaker } from './run-breaker.js';
import { T3Worker } from './tiers/t3-worker.js';
import { depthForTier, depthLabel } from './depth.js';
import { ToolRegistry } from '../tools/registry.js';
import { HooksRunner } from '../hooks/index.js';
import { McpClient } from '../mcp/client.js';
import { fileOAuthProvider, withOAuthStoreLock } from '../mcp/oauth.js';
import { distillSessionFacts, buildSessionTranscript, sessionWorthRemembering } from './knowledge/session-memory.js';
import { AuditLogger } from '../audit/log.js';
import { AuditLogger as EncryptedAuditLogger, auditedToolEvent } from './audit/audit-logger.js';
import { MemoryStore } from '../memory/store.js';
import { PermissionEscalator } from './permissions/escalator.js';
import { RISK_LABELS } from './permissions/risk.js';
import { validateConfig } from '../config/validate.js';
import { Telemetry, noopTelemetry } from '../telemetry/index.js';
import { TaskAnalyzer } from './router/task-analyzer.js';
import { ModelPerformanceTracker } from './router/model-performance-tracker.js';
import { benchmarkScore01 } from './router/benchmarks.js';
import { ToolCreator, sandboxModeOf } from '../tools/tool-creator.js';
import { CascadeCancelledError } from '../utils/retry.js';
import { NoUsableProviderError } from '../providers/refusal.js';
import { WorldStateDB } from './knowledge/world-state.js';
import { ResumeStore, mergeCompleted, summarizeCompleted, type CompletedNode, type ResumeReason } from './orchestration/resume-store.js';
import { PrivacyPaths } from './privacy/paths.js';
import { CascadeIgnore } from '../config/ignore.js';
import { statePath, STATE } from '../config/project-state.js';
import { WorkspaceIndex } from '../retrieval/workspace-index.js';
import { describeEmbedFailure, embedderFromProviders } from '../retrieval/embedder.js';
import { LLMReranker, chatCompleterFromProviders } from '../retrieval/rerank.js';
import { CodeSearchTool } from '../tools/code-search.js';
import { GraphSearchTool } from '../tools/graph-search.js';
import {
  CHARS_PER_TOKEN, contentToText, estimateTokens, messagesTokens, needsCompaction, rollingSummary, mapReduceCompact, type Summarize,
} from './context/compaction.js';
import { GuidanceQueue } from './steering/guidance.js';
import { withChanges } from './steering/changes.js';
import { Steering, asksForNothing, type SteerOptions, type SteerUpdate, type UserChange } from './steering/steering.js';
import type { ProgressReport } from './steering/status.js';
import { SkillChoice, skillBlock } from './skills/choice.js';
import { workspaceNeed, workspaceQuestion, type WorkspaceNeed } from './workspace-offer.js';
import { CurrentPageTool, type CurrentPageProvider } from '../tools/current-page.js';
import { BrowserControlTool, type BrowserController, type BrowserActorRelease, type BrowserControlFeatures } from '../tools/browser-control.js';
import {
  AskUserTool,
  type ClarificationAnswer,
  type ClarificationQuestion,
  type ClarificationResult,
} from '../tools/ask-user.js';

/** One entry in the per-run orchestration decision trail (see /why). */
export interface DecisionLogEntry {
  at: string;
  // 'provider-exhausted' is deliberately NOT folded into 'failover'. A failover
  // is a routing choice that worked; this is an account going out of service
  // for the rest of the run, and in the case that matters most — no other
  // provider could serve the tier — there was no failover at all to describe.
  kind: 'complexity' | 'model' | 'failover' | 'escalation' | 'context' | 'provider-exhausted' | 'budget' | 'browser' | 'skill';
  detail: string;
}

/**
 * Prefixes the latest user message with a compact block of recent conversation
 * so the executing tier resolves a follow-up IN CONTEXT. `determineComplexity`
 * already receives history for routing, but the execution tiers only ever saw
 * the bare latest message — which is why short follow-ups ("1", "yes", "make it
 * shorter") were run as standalone tasks with no memory of the prior turn.
 * Returns the prompt unchanged when there's no history (a conversation's first
 * message), so it's a no-op for single-shot runs and the desktop path (which
 * already stitches context in via buildContinuationPrompt and passes none here).
 */
export function buildContextualPrompt(prompt: string, history: ConversationMessage[] = []): string {
  const recent = history.slice(-6);
  if (recent.length === 0) return prompt;
  const asText = (content: ConversationMessage['content']): string =>
    typeof content === 'string'
      ? content
      : content.map((b) => (b.type === 'text' ? b.text : '[non-text]')).join(' ');
  const block = recent
    .map((m) => `${m.role === 'assistant' ? 'Assistant' : 'User'}: ${asText(m.content).slice(0, 2000)}`)
    .join('\n');
  return `Recent conversation (for context — the user is continuing it; resolve their latest message with this in mind):
${block}

Latest user message:
${prompt}`;
}

/** How long the small model has to say what a message sent mid-run is, before the next one is asked. */
const SORT_TIMEOUT_MS = 15_000;

/** How long a small question about a request may take: which skills it calls for, whether it needs something to be run. */
const QUESTION_TIMEOUT_MS = 20_000;

/** What a quick answer needs of the model's window beside the conversation: its rules, a skill or two, and itself. */
const QUICK_ANSWER_ROOM = 6_000;

/** Characters at each end of a long input that are not shortened. */
const ENDS_KEPT = 4_000;

/** Who is asked such a question: the tier, or this very model. */
interface AskedBy { tier: TierRole; model?: ModelInfo }

export class Cascade extends EventEmitter {
  private router: CascadeRouter;
  private toolRegistry: ToolRegistry;
  private readonly hooks: HooksRunner;
  private multimodal: MultimodalRegistry;
  private mediaSink?: AssetSink;
  /**
   * The images this instance's runs have made, found or captured, by where
   * they were saved, so annotate_image can mark one up and a report can say
   * where it came from. Bounded (see ImageAssets).
   */
  private readonly imageAssets = new ImageAssets();
  /** Opens the web pages a run made, where there is a browser for it (tiers/page-mend.ts). */
  private webPages?: WebPages;
  private mcpClient: McpClient;
  private codeIndex?: WorkspaceIndex;
  private config: CascadeConfig;
  /** Orchestration decisions for the CURRENT run — cleared on each run(). */
  private decisionLog: DecisionLogEntry[] = [];
  private initialized = false;
  /**
   * Last interrupted task — powers /continue (resumeRun). Kept in memory as a
   * fast path for the same-process case; the durable copy lives in `resumeStore`
   * so a crash or an exit no longer throws away everything already finished.
   */
  private lastInterruptedRun?: { prompt: string; partialOutput: string; taskId: string; changes: UserChange[] };
  /** Durable resume checkpoints. See core/orchestration/resume-store.ts. */
  private resumeStore?: ResumeStore;
  /** Claim held by an in-flight resume, settled once the run owns the work. */
  private claimedResumeId?: string;
  /**
   * Facts inherited from the checkpoint this run is resuming, so its own
   * checkpoint is cumulative rather than only covering this attempt.
   */
  private resumedFrom?: { prompt: string; completed: CompletedNode[]; partialOutput: string; changes: UserChange[] };
  /** Whether THIS run persisted a checkpoint of its own. Drives settle-vs-release. */
  private wroteCheckpointThisRun = false;
  /**
   * Whether the run reached the end of its normal path.
   *
   * NOT the same as `runError == null`: the cancellation and budget handlers
   * both null `runError` deliberately (an intentional stop is not a telemetry
   * error) and the breaker path never sets it at all. Treating that as success
   * meant an immediate cancel — no output, no replacement checkpoint — deleted
   * the original claim and the finished sections with it.
   */
  private completedNormally = false;
  /** Section results of the CURRENT run, so an interruption can checkpoint them. */
  private currentRunCompleted: CompletedNode[] = [];
  private initPromise?: Promise<void>;
  private store?: MemoryStore;
  /** Who a run can be: its identities, by default those kept with its chats. */
  private identities: () => Identity[] = () => this.store?.listIdentities() ?? [];
  private audit?: AuditLogger;
  private telemetry: Pick<Telemetry, 'capture' | 'shutdown'>;
  private taskAnalyzer?: TaskAnalyzer;
  private perfTracker?: ModelPerformanceTracker;
  private toolCreator?: ToolCreator;
  private worldStateDB?: WorldStateDB;
  private encryptedAuditLogger?: EncryptedAuditLogger;
  private readonly keepRecord: boolean;
  private guidanceQueue!: GuidanceQueue;
  private workspacePath: string;

  /**
   * @param options.keepRecord `false` for a host that serves other people: no audit log, no
   *   resume checkpoints, and what a run notes for its own planner, and its copy of the pictures it
   *   was given, are gone with it. Those records
   *   are for whoever owns the machine, and hold what each run was asked and what it answered.
   */
  constructor(config: CascadeConfig, workspacePath: string, store?: MemoryStore, options: { keepRecord?: boolean } = {}) {
    super();
    // Validate config eagerly so users get a clear error at startup, not at run time
    this.config = validateConfig(config) as CascadeConfig;
    this.workspacePath = workspacePath;
    this.store = store;
    this.router = new CascadeRouter();
    this.mcpClient = new McpClient({
      trustedServers: this.config.tools.mcpTrusted,
      approvalCallback: async (server) => {
        // Surface as a generic permission event so REPL / dashboard / SDK
        // consumers can all plug the same approval dialog in.
        return await this.requestMcpApproval(server);
      },
      // Route warnings through the event stream when anyone is listening —
      // a raw console write while the TUI is live corrupts Ink's frame.
      onWarn: (message) => {
        if (this.listenerCount('log') > 0) this.emit('log', { level: 'warn', message });
        else console.warn(message);
      },
    });
    this.toolRegistry = new ToolRegistry(this.config.tools, workspacePath);
    this.hooks = new HooksRunner(this.config.hooks ?? {}, workspacePath);
    this.toolRegistry.setHooks(this.hooks);
    // Generation models (image / speech / transcription) were filtered out of
    // the CHAT pool because a text turn routed to them fails — but that left
    // them unreachable entirely, even with the key already configured. The
    // registry turns them back into callable tools, and only for the providers
    // this config actually has, so a tool never exists that cannot run.
    // Dead-model verdicts persist across runs. Without this the router
    // rediscovers a 404'd id every session — and because a T3 wave fires
    // concurrently, "rediscovers" means one wasted call per worker.
    //
    // Scoped to the PROJECT — its state folder (config/project-state.ts) — never
    // shared across projects. On a hosted server that folder is the per-user
    // scratch dir's own (the server names it), so one tenant's dead model
    // cannot suppress another's — which matters because the verdict is
    // key-specific: a model that 404s for one account is often perfectly live
    // for another whose key has access to it. A shared file would let one user
    // silently poison everyone else's routing. On desktop this makes verdicts
    // per-project, which is also right: provider config is per-project too.
    try {
      this.router.setDeadModelStore(new DeadModelStore(
        fileDeadModelPersistence(statePath(workspacePath, STATE.deadModels)),
      ));
    } catch { /* memory-only fallback; the router already has a default store */ }

    // Durable resume checkpoints live beside the other per-project state. Same
    // reasoning as dead-models above: this is a property of THIS workspace's
    // run history, not of the machine.
    const keepRecord = options.keepRecord !== false;
    this.keepRecord = keepRecord;
    if (keepRecord) try {
      this.resumeStore = new ResumeStore({
        dir: statePath(workspacePath, STATE.resume),
      });
    } catch { /* resume is a convenience; never block construction on it */ }

    this.multimodal = new MultimodalRegistry(
      (this.config.providers ?? []).map((p) => p.type),
    );
    this.registerMediaTools(workspacePath);
    this.registerDocumentTools(workspacePath);
    this.telemetry = config.telemetry?.enabled
      ? new Telemetry(config.telemetry, config.telemetry.distinctId ?? 'anonymous')
      : noopTelemetry;
    
    // Phase 4: Project World State
    this.worldStateDB = new WorldStateDB(this.workspacePath, this.config.workspace?.debugWorldState ?? false, { inMemory: !keepRecord });
    this.router.setWorldStateDB(this.worldStateDB);

    // Phase 3: Privacy & Governance - AuditLogger
    if (keepRecord) this.encryptedAuditLogger = new EncryptedAuditLogger(this.workspacePath, this.config.workspace?.debugWorldState ?? false);

    // Per-path privacy tiers: subtasks touching local-only paths are forced
    // onto private models and their raw output is withheld from upper tiers.
    // What such subtasks wrote stays local-only, recorded in the workspace —
    // so the record applies even once the policies that caused it are gone,
    // and to a run that started before another run made it.
    const privacyPolicies = this.config.privacy?.paths ?? [];
    this.router.setPrivacyPaths(new PrivacyPaths(privacyPolicies, { workspaceRoot: this.workspacePath }));

    // The process jail (tools/jail/process-jail.ts) hides local-only paths
    // from commands, and keeps every configured secret out of their
    // environment — read when a command launches, so a key added in Settings
    // mid-session is covered too.
    this.toolRegistry.setPrivacyPaths(this.router.getPrivacyPaths());
    this.toolRegistry.setSecretValues(() => secretValuesIn(this.config));
    this.toolRegistry.on('log', (message: string) => {
      if (this.listenerCount('log') > 0) this.emit('log', { level: 'warn', message });
    });

    // Live steering: user guidance injected mid-run reaches T3 agent loops
    // through this queue (carried on the router like the world-state DB).
    this.guidanceQueue = new GuidanceQueue();
    this.router.setGuidanceQueue(this.guidanceQueue);
  }

  /**
   * Live intervention: inject a user correction into the running hierarchy.
   * Every active T3 worker (or only the one matching `nodeId`) picks it up at
   * the top of its next agent-loop iteration as a USER INTERVENTION message.
   */
  injectGuidance(text: string, nodeId?: string): void {
    const entry = this.guidanceQueue.push(text, nodeId);
    this.encryptedAuditLogger?.logEvent('user_guidance', nodeId ?? '*', { text });
    this.emit('guidance:injected', entry);
  }

  /** What the user says to the run going on (steering/steering.ts); none between runs, or for a one-call answer. */
  private steering?: Steering;
  /** Set only by run(), never by reconfiguration or a project's settings. */
  private completeRun?: Steering;

  /**
   * Say something to the run that is going on. A small model tells whether it changes the work or is
   * the next thing to do, and whose part of the work a change touches, unless `as` says which it is.
   * A change goes to those managers, who adjust their workers, and the administrator counts it as
   * part of the request from then on. How it goes on is told by 'steer' events and, at the end, by
   * the result's `steered`. One whose status is `next` is not for this run: send it as the next
   * message. One that is `noted` asks for nothing. An `answered` progress question has its
   * snapshot in `answer` and never becomes part of this or the next request.
   */
  steer(text: string, options: SteerOptions = {}): SteerUpdate {
    const said = text.trim();
    if (!this.steering || !said) {
      const update: SteerUpdate = { id: options.id ?? randomUUID(), text: said, status: !options.as && asksForNothing(said) ? 'noted' : 'next' };
      this.emit('steer', update);
      return update;
    }
    this.encryptedAuditLogger?.logEvent('user_steer', '*', { text: said });
    return this.steering.take(said, options);
  }

  /** What was said to the run that is going on, and where each message stands. */
  steered(): SteerUpdate[] {
    return this.steering?.updates() ?? [];
  }

  /** Take a message back before anyone has started on it. False when it is too late for that. */
  unsteer(id: string): boolean {
    return this.steering?.withdraw(id) ?? false;
  }

  /** Explain a command awaiting a person here or on a paired device. The reviewer has no tools or vote. */
  async summarizeCommand(tool: string, input: Record<string, unknown>, signal?: AbortSignal): Promise<string | undefined> {
    if (!this.config.commandSummaries || this.unattended || signal?.aborted) return;
    return reviewCommand(this.router, tool, input, secretValuesIn(this.config), signal);
  }

  /** Whether the strongest model is outside the plan (ChatGPT, Copilot) that the quick one is on. */
  private leavesPlan(quick: ProviderType | undefined): boolean {
    return quick !== undefined && isPlanBilled({ provider: quick }) && this.router.getTierModel('T1')?.provider !== quick;
  }

  /** Reads a message sent mid-run: the small, quick model, or the strongest where that said nothing usable. */
  private async sortMessage(prompt: string, strong: boolean, signal?: AbortSignal): Promise<string> {
    await this.init(); // it may come while the run is still starting
    const quick = this.router.quickTier();
    // What a plan (ChatGPT, Copilot) can't answer isn't passed to a model the user pays for by the call.
    if (strong && this.leavesPlan(this.router.getTierModel(quick)?.provider)) return '';
    const limit = AbortSignal.timeout(SORT_TIMEOUT_MS);
    const result = await this.router.generate(strong ? 'T1' : quick, {
      messages: [{ role: 'user', content: prompt }],
      systemPrompt: 'You sort the messages a user sends while a team works for them. You answer in JSON.',
      // As for routing: no thinking, and room for a model that thinks all the same.
      maxTokens: 300,
      thinking: 'off',
      temperature: 0,
      signal: signal ? AbortSignal.any([signal, limit]) : limit,
    });
    return result.content;
  }

  private initOptionalFeatures(): void {
    if (this.config.cascadeAuto === true) {
      // Stats file + consent come from routing config: the cloud points the path
      // at its persistent volume (shared, survives redeploys) and sets
      // learnFromOutcomes=false for users who opted out (read scores, don't record).
      this.perfTracker = new ModelPerformanceTracker(
        this.config.routing?.perfStatsPath,
        { readOnly: this.config.routing?.learnFromOutcomes === false },
      );
      void this.perfTracker.load(); // non-blocking; stats available before first run completes
      this.taskAnalyzer = new TaskAnalyzer(this.perfTracker, this.config.autoBias ?? 'balanced');
      // Share the analyzer with the router so workers can route each subtask to
      // the benchmark-best model for its type.
      this.router.setTaskAnalyzer(this.taskAnalyzer);
    }
    const cfg = this.config as unknown as Record<string, unknown>;
    if (cfg['enableToolCreation'] === true) {
      const sandboxMode = sandboxModeOf(this.config.tools?.dynamicToolSandbox);
      this.toolCreator = new ToolCreator(this.router, this.toolRegistry, this.workspacePath, cfg['persistDynamicTools'] !== false, sandboxMode);
      this.toolCreator.setLogger((m) => {
        if (this.listenerCount('log') > 0) this.emit('log', { level: 'info', message: m });
      });
    }
  }

  setStore(store: MemoryStore): void {
    this.store = store;
  }

  /**
   * Emit an `mcp:approval-required` event and wait up to 30 s for a listener
   * to resolve it via `cascade.resolveMcpApproval(serverName, approved)`.
   *
   * If no listener is attached (e.g. a non-interactive SDK run), the default
   * is to reject — safer than silently spawning an arbitrary subprocess.
   */
  private pendingMcpApprovals: Map<string, (approved: boolean) => void> = new Map();

  private async requestMcpApproval(server: { name: string; command?: string; args?: string[]; url?: string }): Promise<boolean> {
    // No listeners → reject. Callers can add a listener BEFORE init() runs
    // when they need to approve servers programmatically.
    if (this.completeRun || this.listenerCount('mcp:approval-required') === 0) {
      return false;
    }
    return await new Promise<boolean>((resolve) => {
      this.pendingMcpApprovals.set(server.name, resolve);
      const timeout = setTimeout(() => {
        if (this.pendingMcpApprovals.delete(server.name)) resolve(false);
      }, 30_000);
      // If the caller resolves, also clear the timeout.
      const wrap = (approved: boolean) => {
        clearTimeout(timeout);
        resolve(approved);
      };
      this.pendingMcpApprovals.set(server.name, wrap);
      // For a listener with the question in front of a person: it stands until they answer, or a
      // yes after the 30 s would connect nothing, for the rest of the session.
      this.emit('mcp:approval-required', { server, keepWaiting: () => { clearTimeout(timeout); } });
    });
  }

  /**
   * Build the workspace code index and register the `code_search` tool. Uses the
   * user's own provider key for embeddings (and, if chat-capable, reranking).
   * The index persists to a per-workspace SQLite file; `autoRefresh` brings it
   * up to date at init (incremental — only changed files re-embed).
   */
  private async initCodeIndex(): Promise<void> {
    const ci = this.config.codeIndex!;
    const embedder = embedderFromProviders(this.config.providers);
    if (!embedder) {
      this.emit('log', { level: 'warn', message: 'Code index enabled but no embeddings-capable provider is configured — skipping.' });
      return;
    }
    // A relative dbPath is the workspace's, not the process's: on desktop and
    // the server those differ, and the file opened must be the one protected.
    const dbFile = ci.dbPath ? path.resolve(this.workspacePath, ci.dbPath) : statePath(this.workspacePath, STATE.codeIndex);
    fs.mkdirSync(path.dirname(dbFile), { recursive: true });
    // The default place is protected by name; a configured one is not, and
    // holds the indexed text — deleted chunks too, until SQLite reuses them.
    this.toolRegistry.protectFiles(['', '-wal', '-shm', '-journal'].map((suffix) => `${dbFile}${suffix}`));
    const db = openSqlite(dbFile);
    db.pragma('journal_mode = WAL');

    const complete = chatCompleterFromProviders(this.config.providers);
    const reranker = complete ? new LLMReranker({ complete }) : undefined;

    const ignore = new CascadeIgnore();
    await ignore.load(this.workspacePath);
    const privacy = this.router.getPrivacyPaths();

    const index = new WorkspaceIndex({
      root: this.workspacePath,
      db,
      embedder,
      reranker,
      // A local-only file is never indexed: indexing sends it to the
      // embedder, which may be a cloud one, and code_search would hand its
      // text to any subtask.
      isIgnored: (abs) => ignore.isIgnored(abs, this.workspacePath)
        || !!privacy?.coversFile(abs, this.workspacePath),
      // Nor what a local-only command — this run's or another's — is
      // writing while the index reads.
      whileReading: (read) => this.toolRegistry.whileShared(read),
    });

    if (ci.autoRefresh) {
      let res: Awaited<ReturnType<typeof index.refresh>>;
      try {
        res = await index.refresh();
      } catch (err) {
        // Said once, in a line, and the run goes on without code_search.
        db.close();
        this.emit('log', { level: 'warn', message: `Code index not built: ${describeEmbedFailure(err, embedder)}` });
        return;
      }
      this.emit('log', { level: 'info', message: `Code index refreshed: ${res.filesIndexed} indexed, ${res.filesUnchanged} unchanged, ${res.chunks} chunks.` });
    } else {
      // No refresh to drop them, so drop them here: files protected or made
      // local-only since they were indexed.
      const pruned = index.prune();
      if (pruned) this.emit('log', { level: 'info', message: `Code index: dropped ${pruned} file(s) that are now protected or local-only.` });
    }
    this.codeIndex = index;
    this.toolRegistry.register(new CodeSearchTool(index));
  }

  private recordDecision(kind: DecisionLogEntry['kind'], detail: string): void {
    this.decisionLog.push({ at: new Date().toISOString(), kind, detail });
  }

  /**
   * The orchestration decision trail for the most recent run: complexity
   * verdict (and why), which model served each tier, failovers, and
   * escalations. Powers the /why command.
   */
  getDecisionLog(): DecisionLogEntry[] {
    const log = [...this.decisionLog];
    // Screenshots are counted by the router, one per request, and said once
    // here rather than once a step — a fifteen-step browse would otherwise be
    // fifteen lines of the same thing.
    const shots = this.router.getRunScreenshots?.();
    if (shots && (shots.sent > 0 || shots.leftOut > 0)) {
      const sent = `${shots.sent} browser screenshot${shots.sent === 1 ? '' : 's'} sent to the model`;
      const left = shots.leftOut > 0 ? `; ${shots.leftOut} left out for a model that could not take ${shots.leftOut === 1 ? 'it' : 'them'}` : '';
      log.push({ at: new Date().toISOString(), kind: 'browser', detail: `${sent}${left}` });
    }
    return log;
  }

  /** Resolve a pending MCP server approval from a REPL / dashboard listener. */
  resolveMcpApproval(serverName: string, approved: boolean): void {
    const resolver = this.pendingMcpApprovals.get(serverName);
    if (resolver) {
      this.pendingMcpApprovals.delete(serverName);
      resolver(approved);
    }
  }

  // ── Boardroom plan approval ─────────────────────────────────────────
  // Same gate pattern as MCP approvals, with the opposite default: plans
  // are work the user asked for, so no listener (SDK/headless) or a
  // timeout means PROCEED, not reject.

  private pendingPlanApproval?: (decision: PlanApprovalDecision) => void;

  private async requestPlanApproval(plan: TaskPlan, taskId: string, critique?: string, summary?: string): Promise<PlanApprovalDecision> {
    // Autonomous mode: skip the boardroom wait and proceed.
    if (this.completeRun || this.config.autonomy === 'auto') {
      return { approved: true };
    }
    if (this.listenerCount('plan:approval-required') === 0) {
      return { approved: true };
    }
    const t2Count = plan.sections.length;
    const t3Count = plan.sections.reduce((sum, s) => sum + (s.t3Subtasks?.length ?? 0), 0);
    return await new Promise<PlanApprovalDecision>((resolve) => {
      const timeout = setTimeout(() => {
        if (this.pendingPlanApproval) {
          this.pendingPlanApproval = undefined;
          resolve({ approved: true });
        }
      }, 120_000);
      this.pendingPlanApproval = (decision) => {
        clearTimeout(timeout);
        this.pendingPlanApproval = undefined;
        resolve(decision);
      };
      this.emit('plan:approval-required', {
        taskId,
        plan,
        t2Count,
        t3Count,
        estCostUsd: this.estimatePlanCost(plan),
        critique,
        summary,
      });
    });
  }

  // ── Escalation decisions ────────────────────────────────────────────
  //
  // A section that ends ESCALATED used to be a dead end: the Cockpit showed
  // "Section escalated — needs a decision" and no decision was ever requested,
  // so the run stopped there having spent a full orchestration. This is the
  // same round-trip shape as plan approval, with one deliberate difference —
  // an unanswered escalation FAILS the section instead of proceeding.
  //
  // That direction is the safe one here. Plan approval defaults to "yes" on
  // timeout because the plan is already the model's considered proposal;
  // an escalation exists precisely BECAUSE the worker was not confident, so
  // acting unattended is the option most likely to be wrong. And in cloud a
  // waiting run holds server resources, so hanging is not free either.

  // Keyed by request id, NOT a single slot. A Complex run dispatches each wave
  // of ready sections with `Promise.all` (t1-administrator.ts), so two sections
  // can be waiting on a decision at the same moment. A single field made that
  // case fail hard rather than merely confusingly: the second escalation
  // overwrote the first's resolver, the user's answer resolved only the second,
  // and then the FIRST section's timer found the slot already empty and
  // returned without resolving anything — parking the run forever, past its own
  // timeout. Same class of bug as the twelve-failover dead-model race: a wave
  // is concurrent, so per-run singletons are never safe inside it.
  private pendingEscalations = new Map<string, (decision: EscalationDecision) => void>();
  /**
   * Questionnaires waiting on a person, keyed by request id.
   *
   * Exactly the shape `pendingEscalations` uses, and for the same reason: the
   * answer, the timeout and the abort all race, and one settle path guarded by
   * the map delete is what makes the first of them win.
   */
  private pendingClarifications = new Map<string, (result: ClarificationResult) => void>();

  /**
   * Put a gate's opening question to its listeners, and NOTICE when one fails.
   *
   * `emit` cannot do this job. It calls listeners synchronously and discards
   * what they return, so an `async` listener — the ordinary shape for anything
   * that has to reach a socket or a UI — does not fail in a way `emit` reports:
   * it returns a REJECTED PROMISE that nobody is holding. The `try` around the
   * emit sees nothing, the gate is never told delivery failed, and it parks for
   * its full timeout while Node raises an unhandled rejection that can take the
   * process down.
   *
   * `onFailed` is called for either shape, and it is safe to call more than
   * once: both gates route it to `settle`, which is guarded by a map delete, so
   * the first failure wins and the rest are no-ops.
   *
   * PER LISTENER, not around the loop. `emit` stops dispatching at the first
   * throw, so one broken host used to cost a working one its notification —
   * the same reason `announceLiveView` delivers its two listeners separately.
   * A synchronous failure settles the gate once the whole snapshot has been
   * delivered; an asynchronous one settles it when the rejection arrives, which
   * is still far better than the window-long park it replaces.
   *
   * SETTLED AFTER THE LOOP, not inside it, and that is not tidiness. `onFailed`
   * settles the gate, and settling emits the gate's CLOSURE — so failing
   * mid-dispatch announced "this request is over" and then went on handing the
   * OPENING event to the listeners after it. A host later in the list would
   * draw a form whose only closure notification had already gone past, and it
   * would stand there forever. Deliver to everyone, then decide.
   *
   * `rawListeners`, NOT `listeners`. Bypassing `emit` means taking on what
   * `emit` was doing, and `once` is the part that bites: `listeners()` hands
   * back the UNWRAPPED callback, so calling it never runs the wrapper that
   * deregisters it. A host that asked to be told once would be told every
   * time — and told through a transport it had set up for one gate only.
   * `rawListeners()` returns the wrapper, which removes the registration and
   * passes the underlying listener's return value straight through, so the
   * promise below is still the one being observed. Verified against Node.
   *
   * `.call(this, …)`, which is the third thing `emit` was doing. EventEmitter
   * invokes listeners with the emitter as the receiver, so
   * `function () { this.resolveClarification(...) }` is a legitimate host — and
   * calling it bare gave it `this === undefined`, which throws, which this
   * would then have read as the host failing to receive the question and
   * settled the gate unanswered. A working listener turned into a delivery
   * failure by the thing delivering it.
   */
  private deliverGate(event: string, payload: unknown, onFailed: () => void): void {
    // "Did ANYBODY get it", not "did anybody fail". Deferring settlement fixed
    // the ordering and still answered the wrong question: with two hosts, one
    // throwing and one receiving the question perfectly well, settling closed
    // the gate under the host that was already rendering it — so one broken
    // observer still forced every clarification to proceed unanswered and every
    // escalation to skip. A gate is undelivered only when NO listener took it.
    let delivered = false;
    let threw = false;
    const pending: Promise<boolean>[] = [];
    for (const listener of this.rawListeners(event)) {
      try {
        const out = (listener as (this: Cascade, p: unknown) => unknown).call(this, payload);
        if (out && typeof (out as PromiseLike<unknown>).then === 'function') {
          // Not delivered YET. An async host has taken the question but has not
          // finished getting it anywhere, so its verdict joins the tally below
          // rather than counting either way now.
          pending.push(Promise.resolve(out).then(() => true, () => false));
        } else {
          delivered = true;
        }
      } catch {
        threw = true;
      }
    }
    // Somebody has it. Nothing else can make that untrue, so no verdict is
    // owed and the pending promises are left to settle unobserved-but-handled.
    if (delivered) return;
    // Every listener was synchronous and every one of them failed: answerable
    // right here, which keeps the common case off the microtask queue.
    if (pending.length === 0) {
      if (threw) onFailed();
      return;
    }
    // Otherwise wait for the async ones. `some` rather than `every`: one host
    // succeeding is enough for the question to have been asked.
    void Promise.all(pending).then((results) => {
      if (!results.some(Boolean)) onFailed();
    });
  }

  /**
   * Tell listeners something that is over, and let none of them make it worse.
   *
   * The closing half of the gate family — `clarification:closed`,
   * `clarification:timeout`, `escalation:closed`, `escalation:timeout`. Each
   * was already wrapped in a `try` for the synchronous case, and each had the
   * same hole `deliverGate` had before last round: `emit` discards what a
   * listener returns, so an `async` host fails by returning a rejected promise
   * nobody is holding and Node raises an unhandled rejection.
   *
   * There is nothing to settle here — the gate is already closed, which is the
   * whole message — so unlike `deliverGate` this reports to no one. It exists
   * so that the four informational emits cannot take the process down, and so
   * the rule is written once rather than four times.
   */
  private announceGateClosed(event: string, payload: unknown): void {
    for (const listener of this.rawListeners(event)) {
      try {
        const out = (listener as (this: Cascade, p: unknown) => unknown).call(this, payload);
        if (out && typeof (out as PromiseLike<unknown>).then === 'function') {
          void Promise.resolve(out).catch(() => {
            // A listener's problem, and the gate it describes is already gone.
          });
        }
      } catch {
        // As above. Delivery continues to the listeners after it.
      }
    }
  }

  private async requestEscalationDecision(
    ctx: EscalationContext,
    taskId: string,
    signal?: AbortSignal,
  ): Promise<EscalationDecision> {
    // Autonomous runs have nobody to ask; skipping keeps whatever the section
    // did produce rather than discarding it over an unanswerable question.
    // `automatic: true` marks these as the SYSTEM's choice, not a person's —
    // T2 must not read this as the user having reviewed and accepted the
    // section (see EscalationDecision.automatic).
    if (this.completeRun || this.config.autonomy === 'auto') return { action: 'skip', automatic: true };
    if (this.listenerCount('escalation:decision-required') === 0) return { action: 'skip', automatic: true };
    if (signal?.aborted) return { action: 'skip', automatic: true };

    const requestId = randomUUID();

    return await new Promise<EscalationDecision>((resolve) => {
      let timeout: ReturnType<typeof setTimeout> | undefined;

      // One settle path for every outcome, guarded by the map delete so the
      // first of {answer, timeout, abort} wins and the losers are no-ops.
      const settle = (decision: EscalationDecision) => {
        if (!this.pendingEscalations.delete(requestId)) return;
        if (timeout) clearTimeout(timeout);
        signal?.removeEventListener('abort', onAbort);
        // RESOLVED FIRST, then a guarded emit — the rule this file now applies
        // in five places. A listener that throws must not be able to park the
        // section it is being told about.
        resolve(decision);
        // Announced for EVERY ending, which is what makes the request safe to
        // REMEMBER and replay.
        //
        // `escalation:timeout` is not enough and never was: an answer arrives
        // on the socket rather than as an emit, so the replay store never sees
        // it, and an abort or a teardown settle silently. Without a reliable
        // delete, a page that reloaded could be handed back a decision that had
        // already been made — worse than losing it, because answering it a
        // second time resolves nothing and the section looks answerable when it
        // is gone.
        //
        // The map delete above is what makes this exactly-once, so the answered
        // path emitting it too costs nothing: that client has already taken its
        // own modal down.
        // Through `announceGateClosed`, not `emit`: an async host fails by
        // returning a rejected promise this `try` could never see.
        this.announceGateClosed('escalation:closed', { taskId, requestId, sectionId: ctx.sectionId });
      };

      // Stop / disconnect must unpark the run. T2 has already passed its
      // cancellation checkpoint by the time it escalates, so without this the
      // aborted run sits here holding resources until the full timeout — the
      // user pressed Stop and watched nothing stop. Skip (not timeout) because
      // an abort is not a failure of the section, it is the user leaving.
      // `automatic: true` — pressing Stop ends the whole run, it is not the
      // user reviewing and accepting THIS section's partial output.
      const onAbort = () => settle({ action: 'skip', automatic: true });
      signal?.addEventListener('abort', onAbort, { once: true });

      timeout = setTimeout(() => {
        // Settled first, emit guarded — see the clarification timeout below.
        // Found by walking every door of that rule rather than only the one
        // that was reported, and this is the gate with the most to lose: an
        // escalation that never settles holds a T2 section and its worker,
        // where an unanswered question only costs an assumption.
        settle({ action: 'timeout' });
        // Informational only, and the section is already unblocked — but an
        // async listener's rejection still reaches the process, so it goes
        // through `announceGateClosed` like its three siblings.
        this.announceGateClosed('escalation:timeout', { taskId, requestId, sectionId: ctx.sectionId });
      }, ESCALATION_DECISION_TIMEOUT_MS);

      this.pendingEscalations.set(requestId, settle);
      // The delivery emit, guarded — not reported here, but the same door in
      // the gate this one was copied from, and this is the copy with more to
      // lose. An unguarded throw propagates out of the Promise executor and
      // REJECTS the promise, so a host whose UI transport is momentarily down
      // does not merely fail to show the prompt: it throws inside T2's review,
      // where the clarification twin only costs the model an assumption.
      //
      // Settled `skip`/`automatic`, identical to the `listenerCount === 0`
      // early-return above, because it is the same fact arriving later — a
      // listener that throws on receipt did not receive it. `automatic` is
      // what keeps T2 from reading this as a person having accepted the
      // section, which nobody did.
      this.deliverGate(
        'escalation:decision-required',
        {
          taskId,
          requestId,
          sectionId: ctx.sectionId,
          sectionTitle: ctx.sectionTitle,
          ...(ctx.goal ? { goal: ctx.goal } : {}),
          issues: ctx.issues,
          summary: ctx.summary,
          ...(ctx.question ? { question: ctx.question } : {}),
          ...(ctx.position ? { position: ctx.position } : {}),
          timeoutMs: ESCALATION_DECISION_TIMEOUT_MS,
        },
        () => settle({ action: 'skip', automatic: true }),
      );
    });
  }

  /**
   * Resolve a pending escalation from a REPL / dashboard / cloud listener.
   *
   * `requestId` comes back from the `escalation:decision-required` event and is
   * what makes an answer land on the section that asked. It is optional so a
   * host with only one escalation in flight (and any caller that predates the
   * id) still works: without it the oldest outstanding request is answered,
   * which is correct whenever there is exactly one.
   *
   * `automatic` defaults to false — a call into this method is normally a real
   * person answering the prompt. Pass `true` from a host that is itself
   * settling the gate on nobody's behalf (a REST caller who never had a
   * chance to connect, a session halt with no per-section review behind it),
   * so T2 doesn't set `userSkipped` for a decision no one actually reviewed —
   * see EscalationDecision.automatic.
   */
  resolveEscalation(action: EscalationDecision['action'], note?: string, requestId?: string, automatic?: boolean): void {
    const decision: EscalationDecision = { action, ...(note ? { note } : {}), ...(automatic ? { automatic: true } : {}) };
    if (requestId) {
      this.pendingEscalations.get(requestId)?.(decision);
      return;
    }
    const oldest = this.pendingEscalations.keys().next();
    if (!oldest.done) this.pendingEscalations.get(oldest.value)?.(decision);
  }

  /**
   * Release every parked escalation — run teardown, so none outlive the run.
   * `automatic: true`: teardown resolving a section nobody answered is the
   * same system-decided case as the early-return skips above, not a person
   * reviewing and accepting that section's output.
   */
  private releasePendingEscalations(action: EscalationDecision['action'] = 'skip'): void {
    for (const settle of Array.from(this.pendingEscalations.values())) settle({ action, automatic: true });
  }

  // ── Clarification: asking instead of assuming ───────────────────────
  // The same gate shape as the escalation above, and for the same reasons. The
  // difference that matters: an unanswered escalation SKIPS a section, while an
  // unanswered question just means the model proceeds on its own reading — so
  // every non-answer here is benign, and none of them may park the run.

  /**
   * Put a questionnaire to whoever is watching, if anybody is.
   *
   * Returns `no-listener` rather than waiting when there is nothing attached to
   * answer — a scheduled run, an API caller with no socket, an autonomous run
   * that has already said it wants no prompts. That check is the whole reason
   * this can be offered to the model at all: a tool that might hang a headless
   * run forever is a tool that cannot be registered.
   */
  async askUser(
    questions: ClarificationQuestion[],
    signal?: AbortSignal,
  ): Promise<ClarificationResult> {
    const none = (outcome: ClarificationResult['outcome']): ClarificationResult =>
      ({ outcome, answers: [] });

    // Nobody to ask, by three different routes. An unattended run has already
    // declared there is no person; `auto` has declared they do not want to be
    // interrupted; and no listener means the host never wired the event, which
    // is the API and scheduled cases.
    if (this.unattended) return none('no-listener');
    if (this.completeRun || this.config.autonomy === 'auto') return none('no-listener');
    if (this.listenerCount('clarification:required') === 0) return none('no-listener');
    if (signal?.aborted) return none('aborted');

    const requestId = randomUUID();

    return await new Promise<ClarificationResult>((resolve) => {
      let timeout: ReturnType<typeof setTimeout> | undefined;

      // One settle path for every outcome, guarded by the map delete so the
      // first of {answer, timeout, abort} wins and the losers are no-ops.
      const settle = (result: ClarificationResult) => {
        if (!this.pendingClarifications.delete(requestId)) return;
        if (timeout) clearTimeout(timeout);
        signal?.removeEventListener('abort', onAbort);
        // Announced for EVERY outcome, not just the timeout.
        //
        // Whoever is showing the form has no other way to learn it is over. An
        // abort and a teardown release both settle here silently, so a Stop —
        // or any branch failure that unwinds the run — used to leave a live
        // questionnaire on screen with nothing behind it: submitting answered a
        // request nobody held, and because the queue shows the oldest first,
        // that dead form sat in front of every later question.
        //
        // The map delete above is what makes this exactly-once, so the answered
        // path emitting it too is harmless — that client has already taken the
        // form down itself.
        //
        // RESOLVED FIRST, and the emit guarded. Announcing before resolving put
        // the whole gate at the mercy of a listener: one that threw unwound
        // `settle` before `resolve` ever ran, and because the map entry was
        // already deleted, the timeout, the abort and any answer had all become
        // no-ops. The promise stayed pending forever — the run parked on a
        // question, which is the single thing this gate promises cannot happen.
        //
        // The same mistake as `reportReleaseFailure`, made again in a second
        // place: a report must not become the failure it is reporting.
        resolve(result);
        // A listener's problem either way, and the run is already unblocked —
        // but only `announceGateClosed` can see the asynchronous half of it.
        this.announceGateClosed('clarification:closed', { requestId });
      };

      // Stop must unpark the run. Without this the person presses Stop, watches
      // the question stay on screen, and the run sits holding its worker until
      // the full timeout — which is the same "pressed Stop and nothing stopped"
      // failure the escalation gate exists to avoid.
      const onAbort = () => settle(none('aborted'));
      signal?.addEventListener('abort', onAbort, { once: true });

      timeout = setTimeout(() => {
        // SETTLED FIRST, and the emit guarded — the same rule as the close
        // announcement below it, and the THIRD place this gate family got it
        // wrong (the release observer, then `clarification:closed`, then here).
        //
        // Worse here than there, for two reasons. `settle` had not run yet, so
        // a throwing listener left the entry IN `pendingClarifications` with
        // its promise unresolved — and the timer is one-shot, so nothing would
        // ever come back for it: the run parked on the question until teardown.
        // And this is a TIMER callback, so the throw does not unwind into any
        // caller; it surfaces as an uncaught exception and can take the process
        // with it.
        settle(none('timeout'));
        // Informational only, and the run is already unblocked. Routed like
        // the other three so an async host cannot take the process down.
        this.announceGateClosed('clarification:timeout', { requestId });
      }, CLARIFICATION_TIMEOUT_MS);

      this.pendingClarifications.set(requestId, settle);
      // DELIVERY, and the fourth emit in this gate family to need guarding —
      // the first three were all about a listener throwing on the way OUT.
      //
      // This one is on the way in, and it is the worst place for it: an
      // unguarded throw here propagates out of the Promise executor, which
      // REJECTS the promise. `askUser` would then throw at its caller, so the
      // model's `ask_user` call fails for no reason except that whatever draws
      // the form could not draw it — a host whose UI transport is momentarily
      // down turns an optional question into a tool error.
      //
      // Settled as `no-listener`, which is not a euphemism: the three
      // early-returns above ask exactly this question — is there anybody who
      // can receive this? — and a listener that throws on receipt did not
      // receive it. The run proceeds on the model's own reading, which is the
      // documented benign outcome, instead of failing.
      //
      // `settle` is already in the map, so if some listeners rendered the form
      // before another threw, the `clarification:closed` it emits takes those
      // copies down too.
      this.deliverGate(
        'clarification:required',
        { requestId, questions, timeoutMs: CLARIFICATION_TIMEOUT_MS },
        () => settle(none('no-listener')),
      );
    });
  }

  /**
   * Answer a questionnaire from a REPL / dashboard / cloud listener.
   *
   * `requestId` comes back on the `clarification:required` event and is what
   * makes an answer land on the question that asked. Optional for a host with
   * only one in flight, matching `resolveEscalation`: without it the oldest
   * outstanding request is answered, which is correct whenever there is one.
   */
  resolveClarification(answers: ClarificationAnswer[], requestId?: string): void {
    const result: ClarificationResult = { outcome: 'answered', answers };
    if (requestId) {
      this.pendingClarifications.get(requestId)?.(result);
      return;
    }
    const oldest = this.pendingClarifications.keys().next();
    if (!oldest.done) this.pendingClarifications.get(oldest.value)?.(result);
  }

  /** Release every parked questionnaire — run teardown, so none outlive the run. */
  private releasePendingClarifications(): void {
    for (const settle of Array.from(this.pendingClarifications.values())) {
      settle({ outcome: 'aborted', answers: [] });
    }
  }

  /**
   * Resolve a pending boardroom plan approval from a REPL / dashboard listener.
   * An optional `note` re-plans and re-asks; an optional `editedPlan` is applied
   * directly (no re-decompose).
   */
  resolvePlanApproval(approved: boolean, note?: string, editedPlan?: TaskPlan): void {
    this.pendingPlanApproval?.({ approved, note, editedPlan });
  }

  // ── Extended-context approval ───────────────────────────────────────
  // Same gate pattern: an oversized single input costs extra model calls to
  // chunk + map-reduce, so we confirm before spending. No listener (headless)
  // or a timeout means PROCEED — the feature is opt-in, and the run's budget
  // cap is the real guardrail against runaway cost.

  private pendingContextApproval?: (approved: boolean) => void;

  /** Resolve a pending extended-context confirmation from a UI listener. */
  resolveContextApproval(approved: boolean): void {
    this.pendingContextApproval?.(approved);
  }

  private async requestContextApproval(info: {
    inputTokens: number; windowTokens: number; multiplier: number; estChunks: number;
  }): Promise<boolean> {
    if (this.completeRun || this.listenerCount('context:approval-required') === 0) return true;
    return await new Promise<boolean>((resolve) => {
      const timeout = setTimeout(() => {
        if (this.pendingContextApproval) {
          this.pendingContextApproval = undefined;
          // TIMED OUT IS AN ENDING TOO. See the closure below: a host that
          // waited out the gate must be told it is over, or the dialog stays
          // up and its buttons reach a gate that is already gone.
          this.announceGateClosed('context:approval-closed', {});
          resolve(true);
        }
      }, 120_000);
      this.pendingContextApproval = (approved) => {
        clearTimeout(timeout);
        this.pendingContextApproval = undefined;
        // The one thing this gate never said. Its three siblings all announce
        // their ending, and hosts depend on it: a hosted client that was
        // disconnected when the gate settled has no other way to learn that the
        // question is over, so a reconnect would put the answered question back
        // on screen. Through `announceGateClosed` rather than `emit` for the
        // reason the siblings use it — the gate is already settled, so a
        // listener that throws or rejects must not be allowed to change that.
        this.announceGateClosed('context:approval-closed', {});
        resolve(approved);
      };
      this.emit('context:approval-required', info);
    });
  }

  /**
   * Extended context: when enabled, compact an over-budget conversation history
   * (rolling summary — cheap, automatic) and/or a single oversized input (chunk
   * + map-reduce — confirm-gated) so the run fits the model's window. Returns a
   * new options object with the compacted prompt/history; a no-op when disabled,
   * when nothing overflows, or when the model window isn't known yet.
   * `part`: a run does the two apart, the input only once it is known what goes in it.
   * `by`: who shortens it, for an answer by one model with `room` for so much. What the user gave to a model of
   * their own is not shown to another one for this.
   */
  private async applyExtendedContext(
    options: CascadeRunOptions, part?: 'history' | 'input', by: AskedBy & { room?: number } = { tier: 'T3' },
  ): Promise<CascadeRunOptions> {
    const ec = this.config.extendedContext;
    if (!ec?.enabled) return options;
    // What whoever shortens it can read at once, and what the answer has room for.
    const reads = by.model?.contextWindow || this.router.getReferenceContextWindow();
    const windowTokens = by.room ?? reads;
    if (!windowTokens || !reads) return options;

    const reserve = 0.2;
    const budget = Math.floor(windowTokens * (1 - reserve));
    const multiplier = ec.maxMultiplier ?? 2;
    const capTokens = windowTokens * multiplier;

    const summarize = this.shortener(by);

    let history = options.conversationHistory ?? [];
    let prompt = options.prompt;

    // 1. History overflow → rolling summary (automatic; one cheap call).
    if (part !== 'input' && history.length > 4 && needsCompaction(messagesTokens(history), windowTokens, reserve)) {
      try {
        const before = history.length;
        history = await rollingSummary(history, { summarize, keepRecent: 4, targetTokens: budget });
        this.recordDecision('context', `Extended context: folded ${before - history.length + 1} earlier turns into a summary to fit the window`);
        this.emit('context:compacted', { kind: 'history', foldedTurns: before - (history.length - 1) });
      } catch {
        /* compaction is best-effort — fall back to the raw history */
      }
    }

    // 2. Single oversized input → chunk + map-reduce (confirm-gated; expensive).
    const inputTokens = estimateTokens(prompt);
    if (part !== 'history' && inputTokens > windowTokens) {
      const chunkTokens = Math.max(256, Math.floor(Math.min(budget, reads * (1 - reserve)) / 3));
      const estChunks = Math.ceil(inputTokens / chunkTokens);
      const approved = await this.requestContextApproval({ inputTokens, windowTokens, multiplier, estChunks });
      if (approved) {
        try {
          // What is asked stands before or after what it is about: both ends stay word for word.
          const kept = Math.min(ENDS_KEPT, Math.floor(budget / 4) * CHARS_PER_TOKEN);
          const [start, middle, end] = [prompt.slice(0, kept), prompt.slice(kept, -kept), prompt.slice(-kept)];
          const r = await mapReduceCompact(middle, {
            summarize, chunkTokens, targetTokens: budget - estimateTokens(start + end), capTokens,
            instruction: `This is a part of a long request that begins like this:\n<begins>\n${start.slice(0, 1_000)}\n</begins>\nShorten the part to what matters for it. Keep names, numbers, code that counts and what is decided.`,
          });
          const told = r.text.slice(0, (windowTokens - estimateTokens(start + end) - 75) * CHARS_PER_TOKEN);
          // Not all of it was read, or not all of what was read is told: whoever asked has to know.
          const truncated = r.truncated || told.length < r.text.length;
          prompt = `${start}\n\n[What stood here was too long, and is told in short:]\n${told}\n\n${truncated ? '[Part of it is left out here altogether. Say so where it matters for the answer.]\n\n' : ''}[It ends like this:]\n${end}`;
          this.recordDecision('context', `Extended context: compacted a ${inputTokens}-token input via ${r.chunks} chunks (${r.calls} calls${truncated ? ', truncated at cap' : ''})`);
          this.emit('context:compacted', { kind: 'input', chunks: r.chunks, calls: r.calls, truncated });
        } catch {
          /* leave the prompt as-is; the provider will truncate/handle it */
        }
      }
    }

    return { ...options, prompt, conversationHistory: history };
  }

  /** Who shortens a text: the cheapest tier, so that it stays inexpensive, or this very model (see `AskedBy`). */
  private shortener(by: AskedBy): Summarize {
    return async (input, instruction) => {
      const res = await this.router.generate(by.tier, {
        ...(by.model ? { model: by.model } : {}),
        ...(by.model && this.router.isPrivateModel(by.model) ? { forceLocal: true } : {}),
        messages: [{ role: 'user', content: `${instruction}\n\n${input}` }],
        // A quarter of it at most: with a small window every pass has to make it shorter, or it never fits.
        maxTokens: Math.min(1024, Math.max(128, Math.ceil(estimateTokens(input) / 4))),
        temperature: 0,
      });
      return res.content;
    };
  }

  /**
   * What a quick answer is given to read, within the window of its one model: the request first, then as much
   * of the conversation before it as there is room for. The newest messages stay as they are, in up to half of
   * that room, and the ones before them are told in short, also where it is only one long answer.
   */
  private async fitQuickAnswer(options: CascadeRunOptions, model: ModelInfo): Promise<CascadeRunOptions> {
    const by: AskedBy = options.fastAnswerModel || this.router.isPrivateModel(model) ? { tier: 'T2', model } : { tier: 'T3' };
    const room = Math.floor(model.contextWindow - Math.min(QUICK_ANSWER_ROOM, model.contextWindow * 0.4));
    let history = (options.conversationHistory ?? []).slice(-10);
    const forHistory = Math.max(room - estimateTokens(options.prompt), Math.floor(room / 3));
    if (messagesTokens(history) > forHistory) {
      const recent: ConversationMessage[] = [];
      let left = Math.floor(forHistory / 2);
      for (const message of [...history].reverse()) {
        left -= messagesTokens([message]);
        if (left < 0) break;
        recent.unshift(message);
      }
      const older = history.slice(0, history.length - recent.length);
      const told = older.map((m) => `${m.role}: ${contentToText(m.content)}`).join('\n\n');
      const target = forHistory - messagesTokens(recent) - 50;
      const reads = by.model?.contextWindow || this.router.getReferenceContextWindow() || model.contextWindow;
      // Two pieces at least: what is one is left as it is.
      const chunkTokens = Math.max(256, Math.floor(Math.min(estimateTokens(told) / 2, (reads * 0.8) / 3)));
      const short = await mapReduceCompact(told, {
        summarize: this.shortener(by), chunkTokens, targetTokens: target, capTokens: estimateTokens(told),
        instruction: 'Shorten this part of an earlier conversation. Keep facts, decisions, names, numbers and what is still open.',
      }).then((r) => r.text, () => told.slice(-target * CHARS_PER_TOKEN)); // its end, where nobody could shorten it
      history = [{ role: 'system', content: `Earlier in this conversation, in short:\n${short.slice(0, target * CHARS_PER_TOKEN)}` }, ...recent];
      this.recordDecision('context', `Extended context: told ${older.length} earlier message(s) in short to fit ${model.id}`);
      this.emit('context:compacted', { kind: 'history', foldedTurns: older.length });
    }
    return this.applyExtendedContext({ ...options, conversationHistory: history }, 'input', { ...by, room: room - messagesTokens(history) });
  }

  /**
   * Autonomy control (used by the /auto command). 'auto' makes the next run
   * hands-off: the plan gate auto-approves and non-dangerous tools auto-approve,
   * while dangerous tools still escalate and budget caps remain the hard stop.
   */
  setAutonomy(mode: 'manual' | 'auto'): void {
    this.config = { ...this.config, autonomy: mode };
  }

  /**
   * Take new settings between runs (/settings). What is read as each run
   * starts — autonomy, approvals, budget, memory, context — applies from the
   * next run; a change to the providers, their keys or the tier models also
   * has the router look again at what it can reach. The session's spend and
   * stats are kept. Tools and MCP servers are set up once, as Cascade starts:
   * a change to those applies from the next start. Not to be called during a run.
   */
  async reconfigure(next: CascadeConfig): Promise<void> {
    const before = this.config;
    this.config = validateConfig(next) as CascadeConfig;
    const routerReads = (c: CascadeConfig) => JSON.stringify([c.providers, c.models, c.rateLimits, c.localConcurrency, c.autoBias, c.budget]);
    if (this.initialized && routerReads(before) !== routerReads(this.config)) await this.router.init(this.config);
    // Everything else the router reads per call (knowledge.factsExtraction…)
    // it reads from its own copy, which has to be this one too.
    else if (this.initialized) this.router.adoptConfig(this.config);
    if (this.initialized) this.noteSpending();
    // Auto's analyzer holds its bias from when it was made: made again (or
    // dropped) when Auto or its bias changes, so the next run routes by it.
    if (before.cascadeAuto !== this.config.cascadeAuto || before.autoBias !== this.config.autoBias) this.refreshTaskAnalyzer();
  }

  /** The desktop and the terminal set it for every run. A program that asks for a limit of a day has one, too, from then on. */
  private noteSpending(): void {
    if (this.config.budget?.dailyBudgetUsd && !this.router.notesSpending) this.router.setSpending(SpendLog.ofThisComputer().for());
  }

  private refreshTaskAnalyzer(): void {
    if (this.config.cascadeAuto !== true) {
      this.taskAnalyzer = undefined;
      this.router.setTaskAnalyzer(undefined);
      return;
    }
    if (!this.perfTracker) {
      this.perfTracker = new ModelPerformanceTracker(this.config.routing?.perfStatsPath, { readOnly: this.config.routing?.learnFromOutcomes === false });
      void this.perfTracker.load();
    }
    this.taskAnalyzer = new TaskAnalyzer(this.perfTracker, this.config.autoBias ?? 'balanced');
    this.router.setTaskAnalyzer(this.taskAnalyzer);
  }

  getAutonomy(): 'manual' | 'auto' {
    return this.config.autonomy === 'auto' ? 'auto' : 'manual';
  }

  /**
   * Preview T1's decomposition for a prompt WITHOUT executing it (powers /plan).
   * Idempotent init guard, so it works before the first run.
   */
  async previewPlan(prompt: string): Promise<TaskPlan> {
    await this.init();
    const t1 = new T1Administrator(this.router, this.toolRegistry, this.config);
    if (this.store) t1.setStore(this.store);
    return t1.previewPlan(prompt);
  }

  /**
   * Register image / speech / transcription tools for the modalities this
   * config can actually serve.
   *
   * The sink writes bytes into the workspace, because that is what a desktop or
   * CLI run wants and it keeps a generated asset indistinguishable from any
   * other file the run produced. A host with different storage (the cloud
   * server stores a file row) constructs the tools itself via buildMediaTools
   * with its own sink.
   */
  /**
   * Replace where generated media is written.
   *
   * The default sink writes into the workspace, which is what a desktop or CLI
   * run wants. A host with different storage — the cloud server keeps a file
   * row plus bytes under the tenant's directory — supplies its own here, and
   * the media tools are rebuilt around it. Re-registering by name replaces the
   * existing tools rather than duplicating them.
   */
  setMediaSink(sink: AssetSink): void {
    this.mediaSink = sink;
    this.registerMediaTools(this.workspacePath);
  }

  /**
   * The run's files are in a workspace this machine cannot read (a browser sandbox):
   * `mirror` copies each picture the run generates or finds into it, so code there can use
   * it, and `reader` shows view_image a file there (a picture, or a page of a PDF), so the
   * run can look at what it made before delivering it. Either may be left out.
   */
  setRemoteWorkspaceMedia(media: { mirror?: MediaMirror; reader?: WorkspaceImageReader; pages?: WebPages }): void {
    this.webPages = media.pages;
    this.mediaMirror = media.mirror;
    this.imageAssets.setReader(media.reader);
    this.registerMediaTools(this.workspacePath);
  }

  private mediaMirror?: MediaMirror;
  /** Late-bound: the tools are made before a host sets the mirror. */
  private readonly mirror: MediaMirror = (asset) => (this.mediaMirror ? this.mediaMirror(asset) : Promise.resolve(null));

  /**
   * Give the run tools that run on another machine: a workspace the user serves
   * from their own computer (src/workspace/remote.ts). Registered outside the
   * `enabledTools` allowlist, like the browser: that list limits what THIS machine
   * is asked to run, and these never run here. `disabledTools` still removes any of
   * them. Returns the names registered.
   */
  addRemoteTools(tools: readonly import('../tools/base.js').BaseTool[]): string[] {
    const disabled = this.config.tools?.disabledTools ?? [];
    const names: string[] = [];
    for (const tool of tools) {
      if (!tool.remote || disabled.includes(tool.name)) continue;
      this.toolRegistry.register(tool);
      names.push(tool.name);
    }
    return names;
  }

  /**
   * Let the agent read the page the user has open in the host's browser.
   *
   * Host-supplied because only a host WITH a browser can answer it — so the
   * tool is simply absent in the CLI and in hosted runs, rather than present
   * and always failing. Registered outside `enabledTools` for the same reason
   * media tools are: that allowlist is a blast-radius control for tools that
   * touch the machine, and reading a page the user already opened touches
   * nothing. `disabledTools` still removes it.
   */
  setCurrentPageProvider(provider: CurrentPageProvider): void {
    if ((this.config.tools?.disabledTools ?? []).includes('read_current_page')) return;
    this.toolRegistry.register(new CurrentPageTool(provider));
  }

  /**
   * True when nobody is watching this run — a scheduled/cron task, which
   * auto-approves every tool because there is no one to ask.
   *
   * That auto-approval is fine for ordinary tools and disqualifying for this
   * one: `browser_control` drives the signed-in browser, and "every run asks
   * first" is the promise the Settings copy makes. The property used to hold
   * only because `runScheduledTask` happens not to call `setBrowserController`
   * — a guarantee resting on an ABSENT call, which is exactly what a later
   * refactor adds without noticing. Stated and enforced instead.
   */
  private unattended = false;

  /** Where its identities are kept, when that is not with its chats: they belong to the project's folder. */
  setIdentities(list: () => Identity[]): void {
    this.identities = list;
  }

  /**
   * Declare that no human is watching this run, so capabilities that depend on
   * a person being able to see and stop them are refused outright.
   */
  setUnattended(on: boolean): void {
    this.unattended = on;
    if (!on) return;
    // Revokes a controller that is ALREADY wired, rather than only refusing the
    // next registration. The invariant was order-dependent: `setUnattended(true)`
    // then `setBrowserController(...)` was safe, but the reverse left the tool
    // registered and usable. The current scheduler happens to call them in the
    // safe order — which is exactly the emergent, undocumented property this
    // was supposed to replace with an enforced one.
    const tool = this.toolRegistry.getTool('browser_control') as
      | { revoke?: () => void }
      | undefined;
    tool?.revoke?.();
  }

  /**
   * Wire the host's browser so a run can ACT on the open page, not just read it.
   *
   * Two gates before this registers anything, and both matter:
   *
   *   - `tools.agentBrowserControl` must be on. Unlike read_current_page, which
   *     reaches nothing the user has not already opened themselves, this drives
   *     the session they are signed into. That is opt-in, not a default.
   *   - `disabledTools` still removes it, the same as every other tool.
   *   - The run must not be UNATTENDED. See `setUnattended`.
   *
   * Host-supplied like the page provider: the tool exists only where there is a
   * real browser to drive, so it never has to be refused in the CLI or a hosted
   * run — it is simply not there.
   */
  setBrowserController(controller: BrowserController, release?: BrowserActorRelease): void {
    this.registerBrowserControl(controller, release, this.config.tools?.agentBrowserControl === true);
  }

  /**
   * Wire a REMOTE browser — one the host connects to rather than one the user
   * is signed into.
   *
   * A separate entry point because the enablement is a different question, and
   * conflating them made the hosted capability dead on arrival: this went out
   * calling `setBrowserController`, which gates on `agentBrowserControl`, and
   * that flag means "drive the browser I am signed into on this machine". It
   * defaults to false and has no meaning on a server, so the hosted tool was
   * never registered at all — the feature looked shipped and did nothing.
   *
   * Configuring a provider IS the opt-in here. It takes a deliberate act with
   * an endpoint and usually a paid account, and the browser it reaches is a
   * throwaway signed into nothing — a smaller consent than handing over the
   * session the user is already authenticated in, and one the desktop flag
   * cannot stand in for.
   */
  setRemoteBrowserController(
    controller: BrowserController,
    release?: BrowserActorRelease,
    features?: BrowserControlFeatures,
  ): void {
    this.registerBrowserControl(controller, release, Boolean(this.config.tools?.remoteBrowser?.provider), features);
  }

  /**
   * The gates every surface shares, with only enablement differing.
   *
   * One place, because the two callers above are exactly the sibling-writer
   * shape that has already drifted twice in this feature: a rule added to one
   * and not the other is silent on the surface that missed it.
   */
  private registerBrowserControl(
    controller: BrowserController,
    release: BrowserActorRelease | undefined,
    enabled: boolean,
    features: BrowserControlFeatures = {},
  ): void {
    if (this.unattended || this.completeRun) return;
    if (!enabled) return;
    if ((this.config.tools?.disabledTools ?? []).includes('browser_control')) return;
    // Page views are what the host CAN do; `browserVision: off` is the user
    // saying not to. Either one missing leaves the six-action tool.
    const vision = this.config.tools?.browserVision ?? 'list';
    const pageView = features.pageView === true && vision !== 'off';
    // Screenshots are opt-in until the side-by-side test says they pay.
    const screenshots = pageView && features.screenshots === true && (vision === 'image' || vision === 'marked');
    // Marks are drawn by the host, so a host that cannot draw them sends the
    // clean picture instead.
    const marked = screenshots && vision === 'marked' && features.marked === true;
    this.toolRegistry.register(new BrowserControlTool(controller, release, {
      pageView, screenshots, marked,
      ...(features.askedOnDevice === true ? { askedOnDevice: true } : {}),
      // `capture` saves report screenshots where generated media go. Not tied to
      // `browserVision`: the picture is for the report, not for the model.
      reportImages: { assets: this.imageAssets, sink: this.imageSink(this.workspacePath) },
    }));
    // A capture is something to mark up: offer annotate_image if nothing else
    // did. And a run that can browse the web can find real pictures on it:
    // find_image fetches public pages and Commons from here, not through the
    // person's browser. Without it, a browsing run asked for a picture was
    // offered only generate_image, the paid and made-up one.
    // Outside the enabledTools allowlist, like browser_control itself (a
    // hosted run with web search off has an empty one); disabledTools, the
    // person's own "not this tool", still applies.
    const disabled = this.config.tools?.disabledTools ?? [];
    const allowed = (name: string) => !this.toolRegistry.hasTool(name) && !disabled.includes(name);
    for (const tool of buildReportImageTools({ assets: this.imageAssets, sink: this.imageSink(this.workspacePath), mirror: this.mirror }, { web: true, imageSource: true })) {
      if (!allowed(tool.name)) continue;
      tool.setWorkspaceRoot(this.workspacePath);
      this.toolRegistry.register(tool);
    }
  }

  /**
   * Declare that this host can put a questionnaire to a person and answer it.
   *
   * Explicit, and NOT done at construction, because registering a tool is a
   * promise the host has to keep. A host that registers `ask_user` without
   * listening for `clarification:required` gives the model a tool that always
   * answers "there is nobody watching this run" — while a person sits at the
   * terminal looking at it. That is worse than not offering the tool at all:
   * it costs a round trip and then tells the model something false.
   *
   * Only `cloud/server` bridges the protocol today. The CLI REPL and the
   * dashboard do not, so they do not call this, and their models are not shown
   * a capability nobody can serve. Wiring either of them is a matter of
   * listening for the event and calling `resolveClarification`, then calling
   * this.
   *
   * Still gated on the same conditions as the call itself, and `askUser`
   * re-checks them: `setUnattended` can land after this, so the tool can be
   * registered for a run that later turns out to have nobody on it. Then it
   * answers `no-listener` and the model proceeds on its own reading, which is
   * the same defence-in-depth `BrowserControlTool.revoke` provides.
   */
  enableClarification(): void {
    if (this.unattended) return;
    if (this.completeRun || this.config.autonomy === 'auto') return;
    if ((this.config.tools?.disabledTools ?? []).includes('ask_user')) return;
    this.toolRegistry.register(new AskUserTool((questions, signal) => this.askUser(questions, signal)));
  }

  private registerMediaTools(workspacePath: string): void {
    // Media tools register OUTSIDE `enabledTools`, the same way MCP tools do.
    //
    // That allowlist exists to keep shell/file/git genuinely absent from a
    // hosted run — it is a blast-radius control for tools that touch the
    // machine. Generation tools touch nothing: they call an API the user
    // already configured a key for and hand the bytes to a host-supplied sink.
    // Gating them on the same list meant a cloud run (allowlist:
    // ['web_search','web_fetch']) silently had no image tool, so asking for a
    // picture got "I cannot create images" from a model that was telling the
    // truth about the tools it had been given.
    //
    // An explicit opt-out remains available: naming a media tool in
    // `disabledTools` removes it.
    const denied = new Set(this.config.tools?.disabledTools ?? []);
    const permitted = (name: string): boolean => !denied.has(name);

    const tools = buildMediaTools(
      {
        registry: this.multimodal,
        lookupProvider: (provider) => (this.config.providers ?? []).find((p) => p.type === provider),
        // Kept as they are saved, so a generated picture can be marked up too.
        sink: this.imageAssets.recording(this.baseMediaSink(workspacePath), { kind: 'generated' }),
        mirror: this.mirror,
      },
      async (p) => {
        const fsp = await import('node:fs/promises');
        return fsp.readFile(p);
      },
    );

    // Real pictures instead of generated ones: find_image only where the run
    // may reach the web at all, annotate_image wherever images can be saved.
    const web = this.toolRegistry.hasTool('web_fetch') || this.toolRegistry.hasTool('web_search');
    const imageTools = buildReportImageTools(
      { assets: this.imageAssets, sink: this.imageSink(workspacePath), mirror: this.mirror },
      // A workspace that shows its own files is something to look at, too.
      { web, imageSource: tools.some((t) => t.name === 'generate_image') || this.toolRegistry.hasTool('browser_control') || !!this.imageAssets.reader },
    );
    this.imageToolsWorkspace = workspacePath;

    for (const tool of [...tools, ...imageTools]) {
      // `enabledTools` is the single off-switch for the whole tool surface, and
      // a restricted embed must not gain new tools just because it has an
      // OpenAI key.
      if (!permitted(tool.name)) continue;
      tool.setWorkspaceRoot(workspacePath);
      this.toolRegistry.register(tool);
    }
  }

  /** The workspace the image tools were registered for (registerMediaTools). */
  private imageToolsWorkspace?: string;

  /**
   * view_image and annotate_image, for a run given an image, where a run with
   * nothing to look at (no web, no image source) was not offered them. Kept
   * from then on: the image stays in the conversation.
   */
  private ensureImageViewingTools(): void {
    if (this.toolRegistry.hasTool('view_image')) return;
    const workspacePath = this.imageToolsWorkspace ?? this.workspacePath;
    const denied = new Set(this.config.tools?.disabledTools ?? []);
    for (const tool of buildReportImageTools({ assets: this.imageAssets, sink: this.imageSink(workspacePath), mirror: this.mirror }, { web: false, imageSource: false, attached: true })) {
      if (denied.has(tool.name) || this.toolRegistry.hasTool(tool.name)) continue;
      tool.setWorkspaceRoot(workspacePath);
      this.toolRegistry.register(tool);
    }
  }

  /** Where generated media go: the host's sink, else the workspace's generated/ folder. */
  private baseMediaSink(workspacePath: string): AssetSink {
    return this.mediaSink ?? (async (asset) => {
      const fsp = await import('node:fs/promises');
      const nodePath = await import('node:path');
      const dir = nodePath.join(workspacePath, 'generated');
      await fsp.mkdir(dir, { recursive: true });
      const dest = nodePath.join(dir, asset.filename);
      await fsp.writeFile(dest, asset.data);
      return nodePath.relative(workspacePath, dest);
    });
  }

  /** The same place, for pictures nobody generated: found, captured or marked up. */
  private imageSink(workspacePath: string): ImageSink {
    return (asset) => this.baseMediaSink(workspacePath)({ ...asset, modelId: 'none', provider: 'cascade' });
  }

  /**
   * Register `generate_document` where there is a real workspace to write into.
   *
   * A `.docx`/`.pptx`/`.xlsx` is a ZIP of OOXML parts, so `file_write` — which
   * does exactly what it says and writes the model's text verbatim — produced
   * files Word/Excel/PowerPoint correctly reported as corrupted. This tool owns
   * the conversion (see tools/generate-document.ts for why it isn't folded into
   * file_write).
   *
   * Registered OUTSIDE `enabledTools` for the same reason the media tools are:
   * that allowlist is a blast-radius control for tools that reach the machine
   * or the network, and this one only writes the artifact the user asked for,
   * into the workspace the run already owns. `disabledTools` still removes it.
   * A host with no filesystem (the cloud) has its own browser-side exporter and
   * simply never reaches this path — `buildDocumentTools` returns nothing
   * without a file reader, mirroring `transcribe_audio`.
   */
  private registerDocumentTools(workspacePath: string): void {
    const denied = new Set(this.config.tools?.disabledTools ?? []);
    const tools = buildDocumentTools(async (p) => {
      const fsp = await import('node:fs/promises');
      return new Uint8Array(await fsp.readFile(p));
    });
    for (const tool of tools) {
      if (denied.has(tool.name)) continue;
      tool.setWorkspaceRoot(workspacePath);
      this.toolRegistry.register(tool);
    }
  }

  /**
   * Supply per-model thumbs-up/down counts so Auto routing can weigh how models
   * have actually performed for this user, on top of public benchmarks.
   *
   * Optional everywhere: with no source, or an empty record, scoring is
   * byte-identical to before. The adjustment is capped and sample-size shrunk —
   * see core/router/feedback-prior.ts.
   */
  setFeedbackSource(source: FeedbackSource): void {
    this.router.setFeedbackSource(source);
  }

  /**
   * Write a durable checkpoint for an interrupted run.
   *
   * Best-effort throughout: a run is already ending badly on every path that
   * calls this, and failing to record a resume file must not make that ending
   * worse. Nothing here is allowed to throw.
   */
  private async checkpointRun(
    taskId: string,
    prompt: string,
    partialOutput: string,
    reason: ResumeReason,
    detail?: string,
  ): Promise<boolean> {
    // A resumed run's checkpoint must be CUMULATIVE. Saving only this attempt's
    // sections and then settling the claim discarded everything the earlier
    // attempts had already finished, so a third attempt re-did — and re-paid
    // for — work two runs had completed. The same goes for what the user asked
    // for meanwhile; a section that has yet to work some of it in is not done.
    const changes = [...(this.resumedFrom?.changes ?? []), ...this.takenIn()];
    const open = this.steering?.open();
    const completed = mergeCompleted(this.resumedFrom?.completed ?? [], this.currentRunCompleted.map((node) => {
      const without = open?.get(node.id)?.map((c) => c.text);
      return without ? { ...node, status: 'PARTIAL', without } : node;
    }));

    // The ORIGINAL prompt travels forward, so each resume does not nest the
    // previous continuation inside a longer one until the task is unreadable.
    const canonicalPrompt = this.resumedFrom?.prompt ?? prompt;

    // Inherited partial output survives an attempt that produced none of its
    // own. Otherwise: attempt 1 writes a useful draft, attempt 2 dies before
    // producing anything, the inherited completed nodes still make this save,
    // and the replacement is written with an EMPTY partialOutput — then the
    // original is settled and the draft is gone, despite having been explicitly
    // part of the recoverable checkpoint. A newer draft supersedes; nothing
    // never does.
    const carriedPartial = partialOutput || (this.resumedFrom?.partialOutput ?? '');

    // Nothing finished and nothing produced — a checkpoint would restore no work
    // and only leave the prompt sitting on disk for no benefit.
    if (!completed.length && !carriedPartial) return false;
    try {
      const saved = await this.resumeStore?.save({
        taskId,
        prompt: canonicalPrompt,
        reason,
        ...(detail ? { detail } : {}),
        partialOutput: carriedPartial,
        completed,
        ...(changes.length ? { changes } : {}),
      });
      // save() swallows filesystem errors by design, so `await` resolving is not
      // evidence anything was written. Trusting it marked a checkpoint present
      // when the disk was full and then deleted the claim it was replacing.
      this.wroteCheckpointThisRun = saved === true;
      return saved === true;
    } catch {
      return false; /* never let checkpointing worsen an already-failing run */
    }
  }

  /** What the run took in of what the user said to it. It is over: what nobody has started on is theirs to send again. */
  private takenIn(): UserChange[] {
    this.steering?.close();
    return this.steering?.changes() ?? [];
  }

  /** True when a task can be resumed via /continue (this process or a previous one). */
  hasResumableRun(): boolean {
    return this.lastInterruptedRun != null;
  }

  /**
   * True when a checkpoint from ANY process is resumable. Async because the
   * durable check touches disk; `hasResumableRun` remains the sync in-memory
   * answer for callers already on a hot path.
   */
  async hasDurableResume(): Promise<boolean> {
    return (await this.resumeStore?.latest()) != null;
  }

  /** Interrupted runs available to resume, newest first. */
  async listResumableRuns() {
    return (await this.resumeStore?.list()) ?? [];
  }

  /**
   * Raise the per-run token budget for a resume and return the continuation
   * prompt (or null when nothing is resumable). Consumes the interrupted-run
   * state. The REPL submits the returned prompt through its normal flow so the
   * resumed run renders like any other; `resumeRun` wraps this for SDK callers.
   */
  prepareResume(opts: { maxTokens?: number } = {}): string | null {
    const last = this.lastInterruptedRun;
    if (!last) return null;
    this.lastInterruptedRun = undefined; // consume it

    this.raiseBudgetForResume(opts.maxTokens);
    return this.buildResumePrompt(withChanges(last.prompt, last.changes), last.partialOutput, []);
  }

  /**
   * Durable counterpart to prepareResume: recovers a run interrupted in ANY
   * process, including one that crashed before it could return. Consumes the
   * checkpoint, so the same finished work is never restored into two runs.
   */
  async prepareDurableResume(opts: { maxTokens?: number; taskId?: string } = {}): Promise<string | null> {
    // Reclaim anything a previous process claimed and then died holding, so a
    // crash mid-resume doesn't strand the checkpoint invisibly.
    await this.resumeStore?.reclaimStale();

    const claimed = await this.resumeStore?.claim(opts.taskId);
    if (!claimed) return null;

    try {
      this.lastInterruptedRun = undefined; // the durable copy supersedes it
      this.raiseBudgetForResume(opts.maxTokens);
      const changes = claimed.checkpoint.changes ?? [];
      const prompt = this.buildResumePrompt(
        withChanges(claimed.checkpoint.prompt, changes), claimed.checkpoint.partialOutput, claimed.checkpoint.completed,
      );
      // Carry the claim's facts forward so the NEXT checkpoint is cumulative.
      // Without this, a resumed attempt that finishes one new section and is
      // interrupted again writes a checkpoint containing only that one section:
      // settling the claim then discards the original graph facts, and the
      // third attempt re-does work that two earlier runs already paid for. The
      // original prompt travels too, so it stays canonical instead of each
      // resume nesting the last continuation inside a longer one.
      this.resumedFrom = {
        prompt: claimed.checkpoint.prompt,
        completed: claimed.checkpoint.completed,
        partialOutput: claimed.checkpoint.partialOutput,
        changes,
      };
      // Only now is the continuation safely in the caller's hands. Settling
      // earlier — as consume() did — meant a crash between reading and running
      // destroyed the one record of the work, in the mechanism whose whole
      // purpose is surviving crashes.
      this.claimedResumeId = claimed.claimId;
      return prompt;
    } catch (err) {
      // Building the continuation failed: hand the checkpoint back so the work
      // stays recoverable rather than disappearing with a failed attempt.
      await this.resumeStore?.release(claimed.claimId);
      throw err;
    }
  }

  /**
   * Discard the claimed checkpoint once the resumed run has taken ownership of
   * the work (it has produced its own checkpoint, or finished). Called by the
   * run loop; safe to call when nothing is claimed.
   */
  private async settleClaimedResume(succeeded: boolean): Promise<void> {
    const claimId = this.claimedResumeId;
    if (!claimId) return;
    this.claimedResumeId = undefined;

    // Settling unconditionally recreated a narrower form of the bug the lease
    // was introduced to fix. A resumed attempt that dies on its FIRST provider
    // call completes no section and produces no output, so checkpointRun()
    // correctly declines to save — and settling anyway deleted the original,
    // which still held two finished sections. There was then nothing left to
    // continue. Only discard the claim when the work it protects is genuinely
    // safe: the run finished, or it left a replacement checkpoint behind.
    if (succeeded || this.wroteCheckpointThisRun) {
      await this.resumeStore?.settle(claimId);
    } else {
      await this.resumeStore?.release(claimId);
    }
  }

  /**
   * Hand back a claim taken by prepareDurableResume() when the caller never
   * gets as far as run(). The REPL prepares the continuation and submits it
   * separately, so a failure in between would otherwise strand the checkpoint
   * for the whole lease timeout before reclaimStale() could recover it.
   */
  async releaseClaimedResume(): Promise<void> {
    const claimId = this.claimedResumeId;
    if (!claimId) return;
    this.claimedResumeId = undefined;
    await this.resumeStore?.release(claimId);
  }

  /** A resume gets a bigger budget — the previous attempt exhausted the old one. */
  private raiseBudgetForResume(maxTokens?: number): void {
    const raised = maxTokens ?? Math.round((this.config.budget?.maxTokensPerRun ?? 200_000) * 2);
    this.config = { ...this.config, budget: { ...this.config.budget, maxTokensPerRun: raised } };
    this.router.setMaxTokensPerRun(raised);
  }

  /**
   * The resume prompt. Completed sections are named explicitly rather than
   * gestured at: "do not recreate the files" is an instruction a planner can
   * only guess at, whereas a list of what is already done, and what it produced,
   * is something it can act on. That difference is the entire reason node
   * results are kept — a re-plan that cannot see the finished work will plan the
   * finished work again, and the user pays for it a second time.
   */
  private buildResumePrompt(
    prompt: string,
    partialOutput: string,
    completed: readonly CompletedNode[],
  ): string {
    const done = summarizeCompleted(completed);
    return [
      'Continue and FINISH this task. A previous attempt was interrupted before completion; '
      + 'any files already created are on disk — build on them, do NOT recreate them. '
      + 'Plan ONLY the remaining work.',
      '',
      `Original task: ${prompt}`,
      done ? `\n${done}` : '',
      partialOutput ? `\nPartial result so far:\n${partialOutput}` : '',
    ].filter(Boolean).join('\n');
  }

  /**
   * Resume the last budget-capped task with a raised budget (SDK/headless).
   * Returns null when there is nothing to resume.
   */
  async resumeRun(opts: { maxTokens?: number } = {}): Promise<CascadeRunResult | null> {
    // Prefer the durable checkpoint: it carries the finished sections, whereas
    // the in-memory record only ever held the prompt and the partial text.
    const prompt = (await this.prepareDurableResume(opts)) ?? this.prepareResume(opts);
    if (!prompt) return null;
    try {
      return await this.run({ prompt });
    } catch (err) {
      // run() awaits init() BEFORE entering its try/finally, so a failure there
      // never reaches settleClaimedResume and the claim would stay hidden until
      // stale reclamation. The REPL has its own catch; SDK and headless callers
      // come through here and need the same protection.
      await this.releaseClaimedResume();
      throw err;
    }
  }

  public getWorkspacePath(): string {
    return this.workspacePath;
  }
  
  public getWorldStateDB(): WorldStateDB | undefined {
    return this.worldStateDB;
  }

  /**
   * Record an explicit user rating for the last completed run.
   * Explicit ratings carry 3× the weight of auto-detected outcomes so user
   * feedback meaningfully shifts future routing decisions.
   * Returns false when called before any task has run in this session.
   */
  rateLastRun(rating: 'good' | 'bad'): boolean {
    if (!this.taskAnalyzer) return false;
    const recorded = this.taskAnalyzer.recordExplicitRating(rating);
    if (recorded) void this.perfTracker?.save();
    return recorded;
  }

  /**
   * Rough pre-execution cost estimate for a plan: ~3 T2 calls per section
   * plus ~4 T3 calls per subtask at typical token volumes. A ballpark for
   * the approval dialog, not an invoice — always label it "est."
   */
  /** One direct answer from the budget kept back for it; null if even that cannot be paid for. */
  private async answerDirectlyWithinBudget(request: string, work?: { done?: string; written?: string[] }): Promise<string | null> {
    try {
      const result = await this.router.generate('T2', {
        messages: [{ role: 'user', content: directAnswerPrompt(request, work) }],
        systemPrompt: REPORTING_INTEGRITY_RULE,
        maxTokens: 4000,
        budgetClass: 'final',
      });
      return result.content;
    } catch (err) {
      if (err instanceof Error && (err.name === 'BudgetWrapUpError' || err.name === 'BudgetExceededError')) return null;
      throw err;
    }
  }

  private estimatePlanCost(plan: TaskPlan): number {
    // The same shape a budget sizes plans with (router/run-budget.ts), so the
    // estimate shown for approval and the plan the budget allows agree.
    const t2Call = plannedCallUsd(this.router.getTierModel('T2'));
    const t3Call = plannedCallUsd(this.router.getTierModel('T3'));
    let est = 0;
    for (const section of plan.sections) {
      est += T2_CALLS_PER_SECTION * t2Call;
      est += (section.t3Subtasks?.length ?? 1) * T3_CALLS_PER_SUBTASK * t3Call;
    }
    return est;
  }

  async init(): Promise<void> {
    if (this.initialized) return;
    // Concurrent callers (e.g. the REPL eagerly calls init() and the first
    // run() also awaits init()) must share the SAME init promise. Otherwise
    // the MCP client would open duplicate connections and budget:warning
    // would be registered twice, causing double-emission.
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      await this.router.init(this.config);
      this.noteSpending();

      // The workspace's .cascadeignore reaches the tools here; the built-in
      // protected paths are in force from construction. Nothing used to pass
      // the file on, so a .cascadeignore protected nothing at all.
      const cascadeIgnore = new CascadeIgnore();
      await cascadeIgnore.load(this.workspacePath);
      this.toolRegistry.setIgnoredPaths(cascadeIgnore.getUserPatterns());

      // Bubble budget:warning events from the router up to Cascade consumers
      this.router.on('budget:warning', (payload: {
        spentUsd: number;
        capUsd: number;
        spendPct: number;
        warnAtPct: number;
        remainingUsd: number;
        limit?: 'day' | 'chat';
      }) => {
        this.emit('budget:warning', payload);
      });

      // Exploration picks go in the decision trail. Routing occasionally tries
      // a model the current evidence would not have chosen — that is how a
      // model that failed once ever gets tried again — and a user looking at
      // /why deserves to see that it was deliberate rather than a misroute.
      this.router.on('routing:exploring', (e: { tier: string; note: string }) => {
        this.recordDecision('model', `${e.tier} ${e.note}`);
      });

      // Record provider failovers in the per-run decision trail (/why).
      this.router.on('failover', (e: { tier: string; from: string; to: string; reason: string }) => {
        this.recordDecision('failover', `${e.tier} ${e.from} → ${e.to} (${e.reason})`);
      });
      this.router.on('model:chosen', (e: { tier: string; by: string; model: string }) => {
        this.recordDecision('model', `${e.tier} ${e.by} → ${e.model}, chosen by GitHub`);
      });

      // A model the user pinned could not be used and the run went on with
      // another: said once per run, where the user sees it — not only in /why.
      // Hosts that show notices listen for 'run:notice'; without one it goes
      // out as a warning, as the run's other warnings do.
      this.router.on('pin:unavailable', (e: { tier: string; pinned: string; using: string; reason: string; message: string }) => {
        this.recordDecision('failover', e.message);
        if (this.listenerCount('run:notice') > 0) this.emit('run:notice', { kind: 'pin-unavailable', ...e });
        else if (this.listenerCount('log') > 0) this.emit('log', { level: 'warn', message: e.message });
        else console.warn(`[cascade] ${e.message}`);
      });

      // A provider is out for the run — quota gone or key dead. Unlike a
      // failover this is worth surfacing to the user directly and not only in
      // /why: the run continues on someone else's meter, and the account that
      // stopped working needs attention that no amount of retrying will supply.
      this.router.on('provider:exhausted', (e: {
        provider: string;
        modelId: string;
        kind: string;
        message: string;
        failedOverTo?: string;
      }) => {
        this.recordDecision(
          'provider-exhausted',
          `${e.provider}:${e.modelId} ${e.kind}${e.failedOverTo ? ` → ${e.failedOverTo}` : ' (no fallback)'}`,
        );
        this.emit('provider:exhausted', e);
      });

      // Work has spent its share of the cap: the run writes its answer from
      // what is done. Recorded for /why, and passed on so a host can say so.
      this.router.on('budget:wrap-up', (payload: { reason: string; spentUsd: number; capUsd?: number }) => {
        this.recordDecision('budget', payload.reason);
        this.emit('budget:wrap-up', payload);
      });

      // Budget hard-kill: cancel any pending user approvals and notify
      // consumers so the REPL/dashboard can tear down gracefully instead
      // of waiting for an approval that will never resolve.
      this.router.on('budget:exceeded', (payload: { reason: string; spentUsd: number }) => {
        this.emit('budget:exceeded', payload);
        for (const [name, resolver] of this.pendingMcpApprovals) {
          resolver(false);
          this.pendingMcpApprovals.delete(name);
        }
      });

      // Initialize MCP servers. A server carrying `oauthStore` was connected via
      // OAuth ("cascade mcp connect"); attach an auto-refreshing token provider
      // (silent refresh; dead refresh token → surfaced as "reconnect needed").
      if (this.config.tools.mcpServers?.length) {
        for (const server of this.config.tools.mcpServers) {
          try {
            const authProvider = server.oauthStore ? fileOAuthProvider(server.oauthStore, server) : undefined;
            const connect = () => this.mcpClient.connect(server, authProvider ? { authProvider } : {});
            // Settings expanding this same connector's tool list can be
            // refreshing its token at this exact moment — serialize on the
            // store, not the connect call in general (see withOAuthStoreLock).
            await (server.oauthStore ? withOAuthStoreLock(server.oauthStore, connect) : connect());
            // Per-tool selection: a connected server usually brings dozens of
            // tools, most irrelevant to any given workspace. `disabledTools`
            // names the ones the user switched off in Settings; they are left
            // unregistered rather than refused at call time.
            this.toolRegistry.registerMcpTools(
              this.mcpClient,
              (name) => !(this.config.tools?.disabledTools ?? []).includes(name),
            );
          } catch (err) {
            console.error(`Failed to connect to MCP server "${server.name}":`, err);
          }
        }
      }

      // Workspace code index (Phase 3) — opt-in; registers a `code_search` tool
      // backed by a hybrid + reranked index of the workspace. Non-fatal on error.
      if (this.config.codeIndex?.enabled) {
        try {
          await this.initCodeIndex();
        } catch (err) {
          console.error('Failed to initialize workspace code index:', err);
        }
      }

      // Knowledge graph search (Phase 4) — register a `knowledge_graph_search`
      // tool over world-state, but only once the workspace actually has learned
      // facts (so a fresh repo isn't handed a tool with nothing to search).
      if (this.config.knowledge?.factsExtraction !== false) {
        try {
          const ws = this.worldStateDB;
          if (ws && ws.getAllFacts().length > 0) {
            const graphSearch = new GraphSearchTool(ws, () => this.router.getPrivacyPaths());
            // Where the facts' sources are judged by every name they have.
            graphSearch.setWorkspaceRoot(this.toolRegistry.getWorkspaceRoot());
            this.toolRegistry.register(graphSearch);
          }
        } catch (err) {
          console.error('Failed to register knowledge graph search:', err);
        }
      }

      // Load external plugins declared in config.plugins
      const pluginPaths = (this.config as unknown as Record<string, unknown>)['plugins'] as string[] | undefined;
      if (pluginPaths?.length) {
        for (const pluginPath of pluginPaths) {
          try {
            const mod = await import(pluginPath);
            const plugin = (mod.default ?? mod) as import('../tools/registry.js').ToolPlugin;
            if (plugin && Array.isArray(plugin.tools)) {
              this.toolRegistry.registerPlugin(plugin);
            } else {
              console.warn(`[cascade] Plugin "${pluginPath}" does not export a valid ToolPlugin.`);
            }
          } catch (err) {
            console.warn(`[cascade] Failed to load plugin "${pluginPath}":`, err);
          }
        }
      }

      // Model specialization profiling (cascadeAuto mode) — non-blocking
      if (this.config.cascadeAuto && this.store) {
        this.router.profileModels(this.store).catch(() => { /* non-fatal */ });
      }

      // Native tool-support probe for local/compat models with no capability
      // metadata (custom .gguf on llama.cpp / LM Studio). NOT gated on
      // cascadeAuto — the T3 tool-use gate needs the verdict either way.
      // Background, one-time per model (verdict cached in the store).
      if (this.store) {
        this.router.probeLocalToolSupport(this.store).catch(() => { /* non-fatal */ });
      }

      // Cascade Auto live data: validate model ids against each provider and
      // fetch current public benchmark scores + prices. Background, non-blocking
      // — the bundled catalog/benchmarks are used until (or unless) it lands.
      if (this.config.cascadeAuto) {
        this.router.refreshLiveData().catch(() => { /* non-fatal */ });
      }

      this.initOptionalFeatures();
      // Re-register tools created in previous runs so identical capabilities
      // aren't generated again from scratch.
      if (this.toolCreator) await this.toolCreator.loadPersistedTools();

      // Phase 3: Wire encrypted audit logger to capture global events
      if (this.encryptedAuditLogger) {
        // A tool run on another machine (the user's own workspace) reads and writes their
        // files: this machine's log records that it ran, never what went in or came out.
        const audited = <E extends { toolName: string }>(e: E) => auditedToolEvent(e, Boolean(this.toolRegistry.getTool(e.toolName)?.remote));
        this.on('tool:call', (e) => this.encryptedAuditLogger!.logEvent('tool_call', e.tierId || 'unknown', audited(e)));
        this.on('tool:result', (e) => this.encryptedAuditLogger!.logEvent('tool_result', e.tierId || 'unknown', audited(e)));
        this.on('tier:status', (e) => this.encryptedAuditLogger!.logEvent('tier_status', e.tierId || 'unknown', e));
      }

      this.initialized = true;
    })();

    try {
      await this.initPromise;
    } catch (err) {
      // Allow a retry after a failed init.
      this.initPromise = undefined;
      throw err;
    }
  }

  private isCasualGreeting(prompt: string): boolean {
    const casual = /^(hi|hello|hey|greetings|thanks|thank you|thx|bye|goodbye|cya)$/i.test(trimTrailing(prompt.trim(), '!?.'));
    return casual;
  }

  /**
   * Pure small talk that a single tool-less model answers best: greetings,
   * acknowledgements and self-identity questions. Deliberately NARROWER than
   * looksLikeConversational — "what is X" / "show me Y" / "list Z" need tools
   * or real lookup and stay on the worker path. Bare confirmations ("yes",
   * "ok") in an ongoing conversation are task input, not small talk.
   */
  private looksLikeSmallTalk(prompt: string, history: ConversationMessage[] = []): boolean {
    const p = prompt.trim();
    if (this.isCasualGreeting(p)) return true;
    if (/^(?:who|what)\b.*\byou\b/i.test(p) || /^what can you\b/i.test(p)) {
      return p.split(/\s+/).length <= 12;
    }
    // Greeting-led openers ("hey there!", "hello cascade") with nothing else.
    // Trailing "!"/"." are cut first, so the pattern has no two runs that could match the same text.
    if (history.length === 0 && /^(?:hi|hello|hey|greetings)\b[\s,!.]*\w*$/i.test(trimTrailing(p, '!.'))) return true;
    return false;
  }

  /**
   * A terse option/menu selection ("3", "b)", "option 2") replying to an
   * ongoing conversation. These inherit the prior turn's intent — they are
   * usually an ACTION choice, so they must not be short-circuited to a
   * tool-less direct answer, and a context-free on-device hint about them
   * is noise (the hint classifier never saw the conversation).
   */
  private looksLikeTerseOptionReply(prompt: string): boolean {
    const p = prompt.trim();
    return /^\(?(?:\d{1,2}|[a-d])[.)]?$/i.test(p) || /^(?:option|choice)\s+\d{1,2}$/i.test(p);
  }

  private looksLikeSimpleArtifactTask(prompt: string): boolean {
    // "create … .md" on one line: found by position, not by an unanchored `.*`.
    const createsFile = prompt.split('\n').some((line) => {
      const at = line.search(/create /i);
      return at >= 0 && /\.(?:txt|md|json|csv)\b/i.test(line.slice(at + 'create '.length));
    });
    return createsFile
      && !/(research|compare|thorough|pdf|report|analy[sz]e|architecture|multi-agent)/i.test(prompt);
  }

  private looksLikeConversational(prompt: string, history: ConversationMessage[] = []): boolean {
    const LOW_COMPLEXITY = [
      /^(?:hi|hello|hey|thanks|thank you|ok|okay|yes|no|sure|got it|sounds good)\b/i,
      /^(?:what is|what are|what'?s|list|show me|tell me|who is|who are|who'?re|where is|when is|how do i)\b/i,
      // Self-identity / capability questions ("who are you", "what can you do",
      // "who made you") are pure conversation — never a multi-agent build.
      /^(?:who|what)\b.*\byou\b/i,
      /^what can you\b/i,
      /\b(?:simple|quick|brief|small|single|one-line|typo|rename)\b/i,
    ];
    if (this.looksLikeShortQuestion(prompt, history)) return true;
    const wordCount = prompt.trim().split(/\s+/).length;
    return wordCount <= 12 && LOW_COMPLEXITY.some(re => re.test(prompt.trim()));
  }

  /**
   * One short question that a model answers from what it knows: "When did the
   * Berlin Wall fall?", "What is the capital of Australia?". Conversational,
   * and answered like small talk — one call to one model, with no classifier,
   * no worker, no self-test and no summary. Through the worker path the Berlin
   * Wall question took 4 model calls and 80× the bare model's cost.
   *
   * Narrow on purpose: one line, one question mark at the end, at most 15
   * words, and nothing that needs a tool or this project — no path, file name,
   * URL or code; no action verb ("create", "fix", "run", "find"…); no project
   * noun ("file", "repo", "test", "error"…); nothing live or personal
   * ("today", "latest", "weather", "my"…). In an ongoing conversation, no
   * pronoun pointing back at it either ("did it work?" is about the work).
   */
  private looksLikeShortQuestion(prompt: string, history: ConversationMessage[] = []): boolean {
    const p = prompt.trim();
    if (p.length > 200 || /\n/.test(p) || !p.endsWith('?') || p.indexOf('?') !== p.length - 1) return false;
    if (p.split(/\s+/).length > 15) return false;
    // Paths, file names, URLs, code.
    if (/[/\\`<>{}=|$~]|https?:|www\.|\.[a-z][a-z0-9]{0,4}\b/i.test(p)) return false;
    const ACTION = /\b(?:create|make|build|write|rewrite|generate|draft|fix|edit|change|update|modify|add|remove|delete|rename|move|copy|run|execute|install|deploy|open|read|save|search|find|look ?up|browse|fetch|download|upload|send|email|check|test|debug|refactor|implement|compile|list|show|draw|plot|chart|scan|review|analy[sz]e|summari[sz]e|convert|format|book|schedule|order|buy)\b/i;
    const PROJECT = /\b(?:files?|folders?|director(?:y|ies)|repo(?:sitory)?|projects?|codebase|code|scripts?|functions?|class(?:es)?|methods?|modules?|packages?|dependenc(?:y|ies)|tests?|builds?|errors?|bugs?|logs?|commits?|branch(?:es)?|pr|pull requests?|issues?|servers?|databases?|config(?:uration)?|readme|workspace|terminal|shell|command)\b/i;
    // Facts that change (who holds a post, how many, how much, what's newest) are
    // not answered from a model's memory: the worker path can look them up.
    const LIVE = /\b(?:today|tonight|tomorrow|yesterday|now|currently|current|latest|recent(?:ly)?|newest|news|weather|forecast|prices?|costs?|how much|stock|score|standings|who won|winners?|elections?|ceo|president|prime minister|chancellor|pope|leader|head of|population|rate|ranking|release[ds]?|version|this (?:week|month|year)|20[2-9]\d|my|mine|our|ours)\b/i;
    if (ACTION.test(p) || PROJECT.test(p) || LIVE.test(p)) return false;
    if (history.length > 0 && /\b(?:it|this|that|these|those|them|they|here|there|above|previous|last one)\b/i.test(p)) return false;
    return true;
  }

  /**
   * One short piece of writing: "Write a polite email to my landlord about a broken heater",
   * "Write a regex that matches…". One agent's work whichever model is asked, so none is.
   * Narrow on purpose: a writing verb and the kind of thing written, in one short request that
   * names nothing bigger (research, an app, several documents) and nothing of this project.
   */
  private looksLikeShortWriting(prompt: string): boolean {
    const p = prompt.trim();
    if (p.length > 300 || /\n/.test(p)) return false;
    const WRITING = /^(?:(?:please|can you|could you|would you|help me(?: to)?|i need you to|i want you to)\s+)*(?:write|draft|compose|rewrite|rephrase|reword|proofread|shorten)\s+(?:me\s+|us\s+)?(?:an?|this|the following|my|one)\s+(?:[\w'’-]+,?\s+){0,4}?(?:e-?mail|message|text|sms|reply|response|letter|note|poem|haiku|limerick|verse|joke|caption|tweet|toast|greeting|invitation|invite|apology|bio|headline|title|slogan|tagline|paragraph|sentence|regex|query|formula|function)\b(?!\s+(?:campaign|sequence|series|queue|template|system|service|app|server|bot|platform|library|client|parser|builder|engine)s?\b)/i;
    if (!WRITING.test(p)) return false;
    const BIGGER = /\b(?:research|investigate|reports?|sources?|cite|plus|separate(?:ly)?|each of|every|all|whole|entire|campaign|calendar|series|guides?|blog|essays?|articles?|books?|chapters?|slides?|decks?|presentations?|websites?|pages?|apps?|applications?|platforms?|dashboards?|services?|backends?|frontends?|databases?|deploy|build|develop|implement|refactor|migrate|codebase|repo(?:sitory)?|projects?|files?|folders?|tests?|docs|documentation)\b/i;
    // A path, a file name or an address: something of this project, or somewhere to go.
    return !BIGGER.test(p) && !/[/\\`]|https?:|www\.|\.[a-z][a-z0-9]{0,4}\b/i.test(p);
  }

  /**
   * Read-only inquiries about existing content ("read / review / explain /
   * summarize / analyze this file or codebase and tell me …") are single-agent
   * work — one worker with file/grep tools answers directly, no T1→T2→T3 fan-out.
   * They must NOT ask to create, build, implement, refactor, or save an artifact;
   * those stay on the heavier classifier path. This keeps trivial "what does this
   * do?" requests from being mis-routed into a multi-agent, multi-thousand-token run.
   */
  private looksLikeReadOnlyInquiry(prompt: string): boolean {
    const p = prompt.trim();
    const inquiry = /\b(?:read|review|explain|describe|summari[sz]e|analy[sz]e|assess|evaluate|inspect|examine|explore|go through|look at|tell me about|what (?:is|are|does|do)|is it|understand|novelty|novel idea)\b/i.test(p);
    const producesArtifact = /\b(?:create|build|implement|generate|write|refactor|rewrite|add|fix|deploy|install|migrate|scaffold|set up|save (?:a|the)|report|\.(?:pdf|md|txt|json|csv|py|js|ts|tsx|jsx|html|docx?))\b/i.test(p);
    return inquiry && !producesArtifact;
  }

  /**
   * Build signals for the complexity floor: a build verb, and how many DISTINCT system-level
   * components the prompt names. A named component ("payments service", "mobile app") is
   * one per name, so two services count two; a bare noun ("the application", "a backend")
   * counts once per kind, and not at all when a named component of that kind is there
   * already ("a todo app; the application ..." is one app).
   */
  private buildSignals(prompt: string): { buildVerb: boolean; scaleCount: number } {
    const p = prompt.trim();
    if (p.length < 24) return { buildVerb: false, scaleCount: 0 };
    const buildVerb = /\b(?:build|implement|create|develop|design|scaffold|refactor|migrate|architect|set up|integrate)\b/i.test(p);
    // System-scale nouns only. "test suite", "project", "codebase" and "multiple files" were
    // here too, so "implement the parser so the test suite passes" floored a one-agent task
    // to Complex over the classifier's Simple (the bare model solved those in one go).
    return { buildVerb, scaleCount: countSystemComponents(p) };
  }

  /**
   * A build prompt with REAL scale: two or more distinct system-level components. Only
   * these floor to the full T1→T2→T3 hierarchy — "create a todo app" is a build prompt
   * too, but flooring every small build was the #1 token bomb (3-5 managers × workers
   * for a task one worker handles).
   */
  private looksClearlyComplex(prompt: string): boolean {
    const s = this.buildSignals(prompt);
    // Two or more distinct system-level components (a frontend and a backend, a service and
    // a dashboard). A bulleted spec for one module is not that.
    return s.buildVerb && s.scaleCount >= 2;
  }

  // Cache glob scan results per workspace path to avoid repeated I/O.
  private static globCache = new Map<string, { count: number; expiresAt: number }>();

  private async countWorkspaceFiles(workspacePath: string): Promise<number> {
    const now = Date.now();
    const cached = Cascade.globCache.get(workspacePath);
    if (cached && cached.expiresAt > now) return cached.count;
    try {
      const files = await glob('**/*.*', {
        cwd: workspacePath,
        ignore: ['node_modules/**', '.git/**', 'dist/**', 'build/**'],
        nodir: true,
      });
      Cascade.globCache.set(workspacePath, { count: files.length, expiresAt: now + 30_000 });
      return files.length;
    } catch {
      return 0;
    }
  }

  /**
   * Raises a raw complexity verdict (from the classifier LLM or a caller hint)
   * to the tier the prompt's signals demand. A small model that under-rates
   * clearly multi-step build work can't strand it below where it belongs:
   * a build naming two or more distinct system components floors it to Complex
   * (full T1→T2→T3). Nothing raises Simple to Moderate. Conservative on purpose — the source is free to go higher, and a manual
   * tier override is the escape hatch. Records the decision it makes.
   */
  private floorComplexity(
    prompt: string,
    verdict: TaskComplexity,
    source: string,
    reason?: string,
  ): TaskComplexity {
    if (verdict !== 'Complex' && this.looksClearlyComplex(prompt)) {
      this.recordDecision('complexity', `Complex — heuristic floor over ${source} "${verdict}": explicit multi-step build/implementation signals (T1 engaged)`);
      return 'Complex';
    }
    // No Simple -> Moderate floor: one agent's work stays with one worker, as the classifier
    // is now told, and a side-by-side run showed the extra manager only cost time and money.
    this.recordDecision('complexity', `${verdict} — ${source}${reason ? `: ${reason}` : ''}`);
    return verdict;
  }

  private async determineComplexity(
    prompt: string,
    workspacePath: string,
    conversationHistory: ConversationMessage[] = [],
    hint?: Exclude<TaskComplexity, 'Highly Complex'>,
  ): Promise<TaskComplexity> {
    if (this.isCasualGreeting(prompt)) {
      this.recordDecision('complexity', 'Simple — heuristic: casual greeting (no classifier call)');
      return 'Simple';
    }
    if (this.looksLikeSimpleArtifactTask(prompt)) {
      this.recordDecision('complexity', 'Simple — heuristic: single-file artifact task (no classifier call)');
      return 'Simple';
    }
    if (this.looksLikeConversational(prompt, conversationHistory)) {
      this.recordDecision('complexity', 'Simple — heuristic: short conversational message (no classifier call)');
      return 'Simple';
    }
    if (this.looksLikeShortWriting(prompt)) {
      this.recordDecision('complexity', 'Simple — heuristic: one short piece of writing (no classifier call)');
      return 'Simple';
    }
    if (this.looksLikeReadOnlyInquiry(prompt)) {
      this.recordDecision('complexity', 'Simple — heuristic: read-only inquiry over existing content (single agent, no classifier call)');
      return 'Simple';
    }

    // A caller-supplied verdict (e.g. an opt-in on-device classifier) lets us
    // skip the classifier LLM round-trip entirely. Apply the SAME heuristic
    // floors as the classifier path so a small model under-rating clearly
    // multi-step work can't strand it below the tier it needs.
    // Exception: a terse option reply ("3") carries no signal on its own — the
    // on-device classifier never saw the conversation, so its verdict is noise.
    // Fall through to the LLM classifier, which reads the recent history.
    if (hint) {
      if (this.looksLikeTerseOptionReply(prompt) && conversationHistory.length > 0) {
        this.recordDecision(
          'complexity',
          `terse option reply — on-device hint "${hint}" ignored; classifying with conversation context`,
        );
      } else if (this.toolRegistry.hasTool(BROWSER_TOOL)) {
        // The on-device classifier cannot know this run has a browser, and
        // without that a one-site errand reads as research — Complex, a plan,
        // and no browser in it. Only the classifier below is told.
        this.recordDecision(
          'complexity',
          `on-device hint "${hint}" set aside — a browser is available, which only the classifier is told about`,
        );
      } else {
        return this.floorComplexity(prompt, hint, 'on-device hint');
      }
    }

    // Quick workspace scout (cached for 30s)
    let workspaceContext = '';
    try {
      const count = await this.countWorkspaceFiles(workspacePath);
      workspaceContext = `Workspace Scout: Found ~${count} source files in the project.`;
    } catch {
      workspaceContext = 'Workspace Scout: Could not scan workspace.';
    }

    const sysPrompt = `You are a routing classifier for a hierarchical AI system. Determine task complexity using BOTH the latest user message and the recent conversation context.

${workspaceContext}

Classification. Judge by whether ONE capable agent with tools (read and write files, run commands and tests) could do the whole task in one sitting. Splitting such a task across a planner, managers and several workers makes it slower and costlier and no better.
- "Simple": one agent can do it, however many steps or tool calls that takes: a conversation or question, one file or document, one module or script with its tests, one bug fix in an existing codebase including running its tests, an edit to existing files, a small data task.
- "Moderate": two or three distinct deliverables that each need their own focused work, where one coordinator splitting them helps (for example, a guide plus a separate cheat sheet built from it).
- "Complex": a multi-part project or investigation with several independent pieces of work: an application with several components, research across many sources ending in a report, or a change spanning many parts of a system.

Important rules:
- Implementing, fixing, testing and verifying ONE thing is "Simple": verification is part of doing it, not a reason to add tiers.
- Treat short follow-ups like "proceed", "continue", "do it", "yes" as referring to the recent context.
- If the earlier context is complex, keep the inherited complexity unless the user clearly narrows scope.
- Reading, explaining, summarizing, or analyzing existing files/code and answering a question — WITHOUT creating files or implementing changes — is "Simple" (single agent), never "Complex".
- A single-file artifact (hello.txt, one PDF, one report from material already at hand) is "Simple".
- Research across several sources ending in a report is at least "Moderate"; a broad investigation or comparison is "Complex".${
  // Only when this run has one: a classifier that has never heard of the
  // browser reads "go to this site and ask it…" as research, and research is
  // Complex — which turned a one-agent errand into a plan with no browser in it.
  this.toolRegistry.hasTool(BROWSER_TOOL) ? `\n${BROWSER_ROUTING_RULE}` : ''}

Respond with the verdict word first, then a dash and a short reason (under 12 words).
Format: <Simple|Moderate|Complex> — <reason>`;

    const recentHistory = conversationHistory.slice(-6);
    const contextBlock = recentHistory.map((message, index) => {
      const content = typeof message.content === 'string'
        ? message.content
        : message.content.map((block) => block.type === 'text' ? block.text : '[non-text]').join(' ');
      return `${index + 1}. ${message.role}: ${content}`;
    }).join('\n');

    const routedPrompt = contextBlock
      ? `Recent conversation:
${contextBlock}\n\nLatest user message:
${prompt}`
      : prompt;

    const ask = async (tier: TierRole) => {
      const result = await this.router.generate(tier, {
        messages: [{ role: 'user', content: routedPrompt }],
        systemPrompt: sysPrompt,
        // One word is the answer, but a reasoning model spends its thinking from
        // the same allowance: at 40 tokens GPT-6.1 Terra returned nothing, and
        // every run fell back to a guess by length. No thinking, and room.
        maxTokens: 200,
        thinking: 'off',
        temperature: 0,
      });
      const content = result.content.trim();
      // Take the FIRST verdict word that appears anywhere in the reply, not just
      // the very first token. Local models often prepend a preamble or markdown
      // ("**Simple** — …", "This is a simple request"), and the old "first token
      // only" parse fell through to Complex for anything unexpected — routing a
      // trivial prompt into the full T1→T2→T3 build. First-occurrence ordering
      // still ignores a reason that merely *mentions* a higher level later
      // ("Moderate — not complex enough …" → Moderate).
      return { content, match: content.toLowerCase().match(/\b(simple|moderate|complex)\b/) };
    };

    try {
      const quick = this.router.quickTier();
      let { content, match } = await ask(quick).catch((err: unknown) => {
        const stopped = err instanceof CascadeCancelledError
          || (err instanceof Error && (err.name === 'BudgetExceededError' || err.name === 'BudgetWrapUpError'));
        // What a plan refuses isn't passed to a model the user pays for by the call.
        const plan = this.leavesPlan((err as { servedBy?: { provider?: ProviderType } } | null)?.servedBy?.provider);
        if (quick === 'T1' || stopped || plan) throw err;
        // A small model fails where the strong one need not: a long conversation doesn't fit it.
        return { content: '', match: null };
      });
      if (!match && quick !== 'T1') ({ content, match } = await ask('T1'));
      const reason = content.replace(/^\S+\s*[—–-]*\s*/, '').trim();
      let verdict: TaskComplexity;
      if (match) {
        const raw = match[1] === 'simple' ? 'Simple' : match[1] === 'moderate' ? 'Moderate' : 'Complex';
        verdict = this.floorComplexity(prompt, raw, 'classifier', reason || 'no reason given');
      } else {
        // Unparseable verdict (common with chatty local models). Short prompts stay
        // Simple; a build naming two or more system components, or a long research ask,
        // gets the full hierarchy, so a garbled reply does not strand it at T2; anything
        // else is Moderate. Length alone no longer means Complex: a long, detailed spec
        // for one module is one agent's work.
        const words = prompt.trim().split(/\s+/).length;
        // A long research or comparison ask is the classifier prompt's own "Complex" case.
        const broadResearch = words >= 40 && /\b(?:research|investigate|compare|comparison|survey)\b/i.test(prompt)
          && /\b(?:report|write-?up|recommendation)\b/i.test(prompt);
        const components = words > 12 && this.looksClearlyComplex(prompt);
        verdict = words <= 12 ? 'Simple'
          : (components || broadResearch) ? 'Complex'
          : 'Moderate';
        this.recordDecision('complexity', `${verdict} — classifier output unparseable; defaulted by ${verdict !== 'Complex' ? 'prompt length' : components ? 'system-component signals' : 'research signals'}`);
      }
      return verdict;
    } catch (err) {
      // Don't swallow the real reason — a mistyped key, an unreachable provider,
      // or an empty model response all land here and previously vanished behind
      // "classifier unavailable". Log it so it's visible in the server output.
      const detail = err instanceof Error ? err.message : String(err);
      if (this.listenerCount('log') > 0) this.emit('log', { level: 'warn', message: `Complexity classifier failed: ${detail}` });
      else console.warn(`[cascade] Complexity classifier failed: ${detail}`);
      const followUpPrompt = /^(proceed|continue|go ahead|do it|yes|yep|ok|okay|carry on)$/i.test(prompt.trim());
      if (followUpPrompt && recentHistory.length > 0) {
        this.recordDecision('complexity', 'Complex — classifier unavailable; short follow-up inherits prior context');
        return 'Complex';
      }
      // A transient classifier failure must not silently route every task into
      // the most expensive full-hierarchy path — default to Moderate instead.
      this.recordDecision('complexity', `Moderate — classifier unavailable (${detail}); defaulting to the mid-cost route`);
      return 'Moderate';
    }
  }

  /**
   * Runs a task, with the user's hooks around it. One before it that fails stops the task;
   * what it prints otherwise is given to the task as context. One after it is told how it
   * ended, and changes nothing about it.
   */
  async run(options: CascadeRunOptions): Promise<CascadeRunResult> {
    const complete = options.completeAutonomous === true;
    if (complete && (this.unattended || options.interactiveApprovals === false || this.toolRegistry.getTool('browser_control'))) {
      throw new Error('Complete Autonomous requires an interactive run without browser control.');
    }
    if (this.completeRun || (complete && this.steering)) throw new Error('A task is already running on this Cascade.');
    // From here until the answer is written, the user can say something to the run (steer).
    const steering = new Steering(options.shownPrompt ?? options.routingPrompt ?? options.prompt, (prompt, strong) => this.sortMessage(prompt, strong, options.signal), (update) => this.emit('steer', update));
    this.steering = steering;
    this.router.setSteering(steering);
    const skills = this.skillsFor(options);
    this.router.setSkills(skills);
    if (complete) this.completeRun = steering;
    try {
      const result = await this.runWithHooks(options);
      steering.close();
      const steered = steering.updates();
      return steered.length ? { ...result, steered } : result;
    } finally {
      steering.close();
      if (this.completeRun === steering) this.completeRun = undefined;
      if (this.steering === steering) this.steering = undefined;
      if (this.router.getSteering() === steering) this.router.setSteering(undefined);
      if (this.router.getSkills() === skills) this.router.setSkills(undefined);
    }
  }

  /** What this run may choose from, by the person's own words: in the prompt there is more, of the host's. */
  private skillsFor(options: CascadeRunOptions): SkillChoice | undefined {
    if (!options.skills?.length) return undefined;
    const said = new Set<string>();
    return new SkillChoice(options.skills, options.shownPrompt ?? options.routingPrompt ?? options.prompt, this.saidBefore(options), (skill, title) => {
      this.recordDecision('skill', `“${skill.name}” for “${isInternalTaskLabel(title) ? 'Your request' : title}”`);
      if (said.has(skill.id)) return;
      said.add(skill.id);
      this.emit('skill:used', { id: skill.id, name: skill.name });
    });
  }

  /** The last two things the person said. "And now the same for March": what it is about was said before. */
  private saidBefore(options: CascadeRunOptions): string[] {
    return (options.conversationHistory ?? []).filter((m) => m.role === 'user' && typeof m.content === 'string').slice(-2).map((m) => m.content as string);
  }

  /**
   * One small question about the request, asked before the work begins. What it is for goes on without
   * an answer: that is no reason to stop.
   * `by`: who is asked, where the run does not ask the model that also judges the size of a request. What the user
   * gave to a model of their own is not shown to another one for this, also when theirs does not answer.
   */
  private async askAside(rules: string, what: string, limit: AbortSignal, signal: AbortSignal | undefined, by: AskedBy): Promise<{ content: string; usage: TokenUsage }> {
    const model = by.model ?? this.router.getTierModel(by.tier);
    return this.router.generate(by.tier, {
      ...(by.model ? { model: by.model } : {}),
      ...(model && this.router.isPrivateModel(model) ? { forceLocal: true } : {}),
      messages: [{ role: 'user', content: what }],
      systemPrompt: rules,
      // It thinks for a moment, unlike the size check: measured, a small model that answered at once
      // took a wrong skill for 29 % of the requests that call for none, and for none of them when it
      // thought first. That took 0.3 s more.
      thinking: 'low',
      maxTokens: 2_000,
      temperature: 0,
      signal: signal ? AbortSignal.any([signal, limit]) : limit,
    });
  }

  /** Why such a question has no answer, or undefined when the run was stopped: the next call says so. */
  private noAnswer(err: unknown, limit: AbortSignal, signal?: AbortSignal): string | undefined {
    if (signal?.aborted) return undefined;
    return limit.aborted ? 'it took too long' : err instanceof Error ? err.message : String(err);
  }

  /** Which of the skills the request calls for. */
  private async decideSkills(signal?: AbortSignal, by: AskedBy = { tier: this.router.quickTier() }): Promise<void> {
    const skills = this.router.getSkills();
    if (!skills) return;
    const limit = AbortSignal.timeout(QUESTION_TIMEOUT_MS);
    try {
      await skills.decide(async (rules, what) => {
        const { content } = await this.askAside(rules, what, limit, signal, by);
        return content;
      });
    } catch (err) {
      const why = this.noAnswer(err, limit, signal);
      if (why) this.recordDecision('skill', `None: which skills fit could not be decided (${why})`);
    }
  }

  /** Whether the request needs something to be run, where the host has a place for that to offer. */
  private async decideWorkspace(options: CascadeRunOptions, by: AskedBy = { tier: this.router.quickTier() }): Promise<WorkspaceNeed | undefined> {
    const offer = options.workspaceOffer;
    if (this.completeRun || !offer?.kinds.length) return undefined;
    const limit = AbortSignal.timeout(QUESTION_TIMEOUT_MS);
    try {
      const { rules, what } = workspaceQuestion(offer, options.shownPrompt ?? options.routingPrompt ?? options.prompt, this.saidBefore(options));
      return workspaceNeed(offer, (await this.askAside(rules, what, limit, options.signal, by)).content);
    } catch (err) {
      const why = this.noAnswer(err, limit, options.signal);
      if (why) this.recordDecision('context', `Nothing to run things in: whether the request needs it could not be decided (${why})`);
      return undefined;
    }
  }

  /** The host asks the user and opens it. Whatever goes wrong there, the run goes on without. */
  private async openWorkspace(options: CascadeRunOptions, need: WorkspaceNeed): Promise<CascadeRunOptions> {
    let given: { prompt?: string } | null = null;
    try { given = await options.workspaceOffer!.open(need.kind, need.why); } catch { /* the host has told them why */ }
    this.recordDecision('context', `${given ? 'Turned on' : 'Not turned on'}: ${need.kind}${need.why ? `, ${need.why}` : ''}`);
    return given?.prompt !== undefined ? { ...options, prompt: given.prompt } : options;
  }

  private async runWithHooks(options: CascadeRunOptions): Promise<CascadeRunResult> {
    if (!this.hooks.has('preTask', 'postTask')) return this.runTask(options);
    const before = await this.hooks.runPreTask(options.routingPrompt ?? options.prompt, { signal: options.signal });
    if (!before.success) throw new Error(`This task was not started: your preTask hook ${before.error}`);
    if (before.output) {
      options = {
        ...options,
        routingPrompt: options.routingPrompt ?? options.prompt,
        prompt: `${options.prompt}\n\n[Added by the user's preTask hook]\n${before.output}`,
      };
    }
    const began = Date.now();
    const after = async (output: string, status: 'completed' | 'cancelled' | 'failed') => {
      const done = await this.hooks.runPostTask(output, Date.now() - began, status);
      if (!done.success && this.listenerCount('log') > 0) this.emit('log', { level: 'warn', message: `Your postTask hook ${done.error}` });
    };
    try {
      const result = await this.runTask(options);
      await after(result.output, options.signal?.aborted ? 'cancelled' : 'completed');
      return result;
    } catch (err) {
      await after('', options.signal?.aborted ? 'cancelled' : 'failed');
      throw err;
    }
  }

  private async runTask(options: CascadeRunOptions): Promise<CascadeRunResult> {
    const begunEarlier = this.initialized;
    await this.init();
    // Reset the per-task budget allowance so this run starts with a fresh ceiling.
    this.router.beginRun();
    // Said before anything is tried: further on it is only "No model available for tier T2".
    let unusable = this.router.whyUnusable();
    if (unusable && begunEarlier) {
      // What could not be reached when the session began may be there by now.
      await this.router.init(this.config);
      this.router.beginRun();
      unusable = this.router.whyUnusable();
    }
    if (unusable) throw new NoUsableProviderError(unusable);
    // Wire the abort signal into the router so a cancel aborts in-flight LLM
    // calls (not just the checkpoints between them) — i.e. near-instant cancel.
    // A multi-tier run fans the SAME signal out to many concurrent tier/provider
    // calls, each adding an 'abort' listener — well past Node's default ceiling
    // of 10, which logged a MaxListenersExceededWarning. Raise the limit for
    // this run's signal so the warning doesn't fire (the listeners are expected
    // and are removed when their calls settle).
    if (options.signal) setMaxListeners(64, options.signal);
    this.router.setRunSignal(options.signal);
    const startMs = Date.now();
    const taskId = randomUUID();
    // Announced at the START, not carried out on the result.
    //
    // A caller that learns the task id only from a successful CascadeRunResult
    // cannot name the run that just FAILED — and a run that throws is exactly
    // the one whose resources need releasing. Hosts keying cleanup on this id
    // were left guessing from the previous run's, which is worse than knowing
    // nothing: it names a real run, just not this one.
    this.emit('run:started', { taskId });
    this.decisionLog = [];
    const complete = this.completeRun;
    if (complete) this.recordDecision('escalation', '⚠ Complete Autonomous enabled for this run. Permitted commands run without asking.');
    // Sections finished by THIS run. Reset per run so a checkpoint can never
    // restore work from an earlier, unrelated task.
    this.currentRunCompleted = [];
    this.wroteCheckpointThisRun = false;
    this.completedNormally = false;
    // Cleared only when a run starts WITHOUT resuming; prepareDurableResume
    // sets it just before the resumed run begins, so it must survive that reset.
    if (!this.claimedResumeId) this.resumedFrom = undefined;

    // "Fast answer": a single mid-tier model, no orchestration, no tools, no
    // verification — the quickest, cheapest path for simple asks.
    if (options.fastAnswer) {
      return this.runFastAnswer(options, startMs, taskId);
    }

    // Auto fast answer for pure small talk: hosts often augment the prompt
    // (memories, delivery guidance, documents), so the routing decision reads
    // `routingPrompt` — the user's actual message — when the host provides it.
    // Without this, "hi" spun up a real T3 worker whose synthesized assignment
    // carried the augmentation, which small models echoed as phantom artifacts.
    const routingPrompt = options.routingPrompt ?? options.prompt;
    const pinnedTier = ['T1', 'T2', 'T3'].includes(this.config.routing?.forceTier ?? '');
    // A message with an image goes to a worker, which sees the image and can
    // look closer at it (view_image). The one-call answer gets one look at the
    // whole image and no tools: asked to find a camouflaged animal, it said
    // there was none.
    const givesImage = !!options.images?.length || imageUrlsIn(routingPrompt).length > 0;
    if (this.config.fastAnswer?.autoSimple !== false && !pinnedTier && !givesImage) {
      if (this.looksLikeSmallTalk(routingPrompt, options.conversationHistory)) {
        this.recordDecision('complexity', 'Simple — heuristic: small talk → direct answer (no worker, no classifier call)');
        return this.runFastAnswer(options, startMs, taskId, { auto: true, smallTalk: true });
      }
      // A short question answered from knowledge: one call, as the bare model would.
      if (!options.projectOpen && this.looksLikeShortQuestion(routingPrompt, options.conversationHistory)) {
        this.recordDecision('complexity', 'Simple — heuristic: short question → direct answer (one call: no worker, no classifier, no self-test)');
        return this.runFastAnswer(options, startMs, taskId, { auto: true });
      }
    }

    // Extended context: compact an over-budget history to fit the model window
    // before any tier sees it (no-op unless enabled + something overflows). The
    // input follows below, once it is known whether the host gives it a new one.
    options = await this.applyExtendedContext(options, 'history');

    // Create a fresh permission escalator for this task run
    const escalator = new PermissionEscalator(this.config.approvalTimeoutMs ?? 600_000, this.config.autonomy === 'auto', this.config.approvalAdvice === true, options.undoable === true);
    if (options.checkpointed) escalator.setCheckpointCoverage(options.checkpointed);
    if (complete) {
      escalator.setCompleteAutonomous(
        (tool, allowed) => this.recordDecision('escalation', `Complete Autonomous ${allowed ? 'allowed' : 'declined'} ${tool}`),
        () => this.completeRun === complete && !this.unattended && !options.signal?.aborted,
      );
    } else if (this.config.commandSummaries && options.approvalCallback && options.interactiveApprovals !== false && !this.unattended) {
      escalator.setCommandReviewer((tool, input, signal) => this.summarizeCommand(tool, input, signal));
    }

    // Wire escalator's user-required event → approvalCallback or direct event
    escalator.on('permission:user-required', async (req: PermissionRequest, pending: AbortSignal) => {
      this.emit('permission:user-required', req);
      this.recordDecision('escalation', `"${req.toolName}" by ${req.requestedBy} — ${
        req.askPerson ? 'only you can allow this one'
          : req.trail?.length ? 'T2 and T1 both unsure, escalated to user'
            : req.isDangerous ? 'a tool that can change things: asked you directly, no tier model consulted'
              : 'escalated to user'}`);

      // Build enriched context for the approval callback / REPL
      const enrichedRequest = approvalRequestFor(req);

      let approved = false;
      let always = false;

      if (options.approvalCallback) {
        const result = await options.approvalCallback(enrichedRequest, pending);
        if (pending.aborted) return;
        if (typeof result === 'boolean') {
          approved = result;
        } else {
          approved = result.approved;
          always = result.always;
        }
      }

      escalator.resolveUserDecision(req.id, approved, always);
    });

    // 1. Determine complexity — a manual override (routing.forceTier) skips
    // the classifier entirely and pins the run's root tier.
    const forceTier = this.config.routing?.forceTier;
    const forced: TaskComplexity | undefined =
      forceTier === 'T1' ? 'Complex' : forceTier === 'T2' ? 'Moderate' : forceTier === 'T3' ? 'Simple' : undefined;
    let complexity: TaskComplexity;
    let need: WorkspaceNeed | undefined;
    if (forced) {
      complexity = forced;
      this.recordDecision('complexity', `${forced} — depth set to ${depthLabel(depthForTier(forceTier))} (routing.forceTier=${forceTier})`);
      // Without the size check nothing has gone to the strongest model yet, and a run of this depth may never ask it.
      const quick = this.router.quickTier();
      const by = { tier: quick === 'T1' && forceTier !== 'auto' && forceTier ? forceTier : quick };
      [need] = await Promise.all([this.decideWorkspace(options, by), this.decideSkills(options.signal, by)]);
    } else {
      // All at once: none needs the other's answer.
      [complexity, need] = await Promise.all([
        this.determineComplexity(routingPrompt, options.workspacePath || process.cwd(), options.conversationHistory, options.complexityHint),
        this.decideWorkspace(options),
        this.decideSkills(options.signal),
      ]);
    }
    // Before anything is planned: whoever plans has to know what there is to work with.
    if (need && !options.signal?.aborted) options = await this.openWorkspace(options, need);
    if (!options.signal?.aborted) options = await this.applyExtendedContext(options, 'input');

    this.telemetry.capture('cascade:session_start', {
      complexity,
      providerCount: this.config.providers.length,
      cascadeAutoEnabled: this.config.cascadeAuto === true,
      toolCreationEnabled: (this.config as unknown as Record<string, unknown>)['enableToolCreation'] === true,
    });

    this.emit('tier:root', { role: complexity === 'Simple' ? 'T3' : complexity === 'Moderate' ? 'T2' : 'T1' });

    const tiersInPlay: TierRole[] = complexity === 'Simple' ? ['T3'] : complexity === 'Moderate' ? ['T2', 'T3'] : ['T1', 'T2', 'T3'];

    // Cascade Auto: select optimal models for each tier based on task analysis
    if (this.taskAnalyzer) {
      await Promise.all(tiersInPlay.map(async (tier) => {
        // Respect an explicitly-configured model — Cascade Auto only routes
        // tiers the user left on 'auto' (otherwise it would silently switch the
        // configured model, which /why then surfaces).
        const tierKey = tier.toLowerCase() as 't1' | 't2' | 't3';
        if (this.config.models?.[tierKey]) return;
        try {
          // Analyze the user's actual request, not the host-augmented prompt —
          // delivery guidance/memories would poison the task-type profile.
          // The root tier selects here rather than through the router, so the
          // router's `routing:exploring` wiring never sees this pick. The note
          // comes back WITH the selection because these tier selections run
          // concurrently — see TaskAnalyzer.select().
          const { model, note, taskType } = await this.taskAnalyzer!.select(
            routingPrompt, tier, this.router.getSelector(),
          );
          // T2Manager and T3Worker select AGAIN, per section and per subtask,
          // and call that model — so for those tiers this pick only establishes
          // a default and is normally replaced before any provider call. /why
          // claiming the run "tried an alternative" that never ran is worse
          // than saying nothing, and the per-work selection emits its own note
          // for the model that actually runs. T1 has no per-work re-selection,
          // so its pick is the one that serves and is announced. If per-work
          // selection is ever added to T1, this must move with it.
          //
          // This governs only what /why SAYS. What gets rated is decided by
          // whether a model actually ran — see noteAttempted().
          const willReselect = tier !== 'T1';
          if (note && !willReselect) this.recordDecision('model', `${tier} ${note}`);
          if (model) {
            this.router.overrideTierModel(tier, model, taskType);
            // taskType comes from the selection itself, not getLastProfile():
            // these tier selections run concurrently against one analyzer, so
            // the shared "last profile" can belong to another tier by the time
            // this line reads it — the same hazard the exploration note had.
            const bench = Math.round(benchmarkScore01(model, taskType) * 100);
            const price = model.inputCostPer1kTokens === 0 && model.outputCostPer1kTokens === 0
              ? 'free'
              : `$${model.outputCostPer1kTokens.toFixed(4)}/1K out`;
            const dataSrc = this.router.getLiveData()?.getDataSource() ?? 'bundled';
            // "best value" is a claim about the BELIEF ranking, and an
            // exploratory pick is by definition not the model that won it.
            // Printing both lines unchanged gave /why two contradictory
            // explanations for the same choice, which reads as a bug rather
            // than as the deliberate experiment it is.
            const rationale = note && !willReselect
              ? `Cascade Auto: trying an alternative for ${taskType}`
              : `Cascade Auto: best value for ${taskType}`;
            this.recordDecision(
              'model',
              `${tier} → ${model.provider}:${model.id} — ${rationale} ` +
              `(bench ${bench}/100, ${price}, data: ${dataSrc})`,
            );
          }
        } catch { /* non-critical — fall back to priority list */ }
      }));
    }

    // Record what model actually serves each tier in play.
    this.recordDecision('model', tiersInPlay.map((tier) => {
      const m = this.router.getTierModel(tier);
      return m ? `${tier} ${m.provider}:${m.id}${m.isLocal ? ' ⌂local' : ''}` : `${tier} (none)`;
    }).join('  ·  '));

    // Register ToolCreator with the T3 instances (done below, passed via closure)
    const toolCreator = this.toolCreator;
    if (toolCreator) toolCreator.setPermissionEscalator(escalator);

    // Thread recent conversation into the ROOT task so a follow-up is resolved
    // in context. Without this the execution tiers only received the bare latest
    // message (the classifier saw history, execution didn't) — so a short reply
    // like "1" ran as a standalone task. No-op when there's no history.
    let rootPrompt = buildContextualPrompt(options.prompt, options.conversationHistory);
    const steering = this.steering;
    if (steering) steering.request = buildContextualPrompt(routingPrompt, options.conversationHistory);

    // Notes on the craft of what the person asked for (a story, an illustrated PDF): read
    // from their own message, never from what a host put around it, and seen by every tier.
    const asked = options.routingPrompt ?? options.prompt;
    const craft = looksLikeBuildRequest(asked) ? craftNotes(asked) : [];
    if (craft.length) rootPrompt = `${rootPrompt}\n\nNotes on making this kind of thing:\n${craft.map((n) => `- ${n}`).join('\n')}`;

    // Images the person gave: pasted or uploaded, or addresses of images in
    // their message (fetched only where the run may reach the web). Kept where
    // every worker's tools can reach them, and named in the request, so no
    // tier is left saying it cannot find the image (attached-images.ts).
    let runImages = options.images;
    const imageUrls = this.toolRegistry.hasTool('web_fetch') ? imageUrlsIn(options.routingPrompt ?? options.prompt) : [];
    if (runImages?.length || imageUrls.length) {
      const { kept, fetched, failed } = await keepAttachedImages(runImages ?? [], {
        assets: this.imageAssets,
        // On disk where the workspace is here; else into a sandbox whose file_write takes
        // bytes (the user's browser tab), so code there can open it too.
        write: async (rel, bytes) => (await writeGuardedWorkspaceFile(this.toolRegistry, rel, bytes))
          || writeRemoteWorkspaceFile(this.toolRegistry, rel, bytes, { ...(options.sessionId ? { sessionId: options.sessionId } : {}), ...(options.signal ? { signal: options.signal } : {}) }),
        taskId,
        urls: imageUrls,
        ...(options.signal ? { signal: options.signal } : {}),
      });
      if (fetched.length) runImages = [...(runImages ?? []), ...fetched];
      const note = attachedImagesNote(kept, failed);
      if (note) rootPrompt = `${rootPrompt}\n\n${note}`;
      if (kept.length) {
        this.ensureImageViewingTools();
        this.recordDecision('context', `Images: ${kept.length} kept for the run (${kept.map((k) => k.path).join(', ')})`);
      }
    }

    let finalOutput = '';
    // One breaker per run, shared by every tier below. It exists so a model that
    // is failing every call — dead key, wrong id, exhausted quota — costs the
    // run a handful of calls to discover instead of one per subtask plus a
    // retry each.
    const runBreaker = new RunBreaker(this.config.budget?.failureThreshold, this.config.keysPlace);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let t2Results: any[] = [];
    /** Of those who work in no section: a lone worker, and a second look. */
    const wrote = new Set<string>();
    let runError: unknown = null;

    // ── Fetch Identity System Prompt ────────────
    let identityPrompt = '';
    const identityId = options.identityId || this.config.defaultIdentityId;
    if (identityId) {
      const identity = this.identities().find(i => i.id === identityId);
      if (identity?.systemPrompt) {
        identityPrompt = identity.systemPrompt + '\n\n';
      }
    }

    // Helper to bind standard events to any tier
    type TierEventSource = EventEmitter & {
      on(event: 'stream:token', listener: (event: { text: string }) => void): TierEventSource;
      on(event: 'stream:replace', listener: (event: unknown) => void): TierEventSource;
      on(event: 'log', listener: (event: unknown) => void): TierEventSource;
      on(event: 'tier:status', listener: (event: ProgressReport) => void): TierEventSource;
      on(event: 'tier:thinking', listener: (event: unknown) => void): TierEventSource;
      on(
        event: 'tool:approval-request',
        listener: (
          request: ApprovalRequest & {
            __cascadeResponder?: (decision: { approved: boolean; always?: boolean }) => void;
          },
        ) => void,
      ): TierEventSource;
    };

    const bindTierEvents = (tier: TierEventSource) => {
      tier.on('stream:token', (e) => {
        this.emit('stream:token', e);
        options.streamCallback?.({ text: e.text, finishReason: null });
      });
      tier.on('stream:replace', (e) => this.emit('stream:replace', e));
      tier.on('log', (e) => this.emit('log', e));
      tier.on('tier:status', (e) => {
        steering?.progress.take(e);
        this.emit('tier:status', e);
      });
      tier.on('tier:thinking', (e) => this.emit('tier:thinking', e));
      // Accumulate finished sections so an interruption can checkpoint them.
      tier.on('section:complete', ({ revised, ...e }: CompletedNode & { revised?: boolean }) => {
        // Redone for a change the user asked for: what it came to before is not to be resumed from.
        if (revised) this.currentRunCompleted = this.currentRunCompleted.filter((n) => n.id !== e.id);
        if (e.status !== 'COMPLETED' && e.status !== 'PARTIAL') return;
        this.currentRunCompleted.push(e);
        this.emit('section:complete', e);
      });
      tier.on('tool:call', (e) => this.emit('tool:call', e));
      tier.on('tool:result', (e) => this.emit('tool:result', e));
      // Legacy approval events (for tiers not yet wired to escalator)
      tier.on('tool:approval-request', async (request: ApprovalRequest & { __cascadeResponder?: (decision: { approved: boolean; always?: boolean }) => void }) => {
        if (!complete) this.emit('tool:approval-request', request);
        // Only the permission escalator above has the full context for a grant.
        let decision: { approved: boolean; always?: boolean } = { approved: false };
        if (!complete && options.approvalCallback) {
          const result = await options.approvalCallback(request);
          if (typeof result === 'boolean') {
            decision = { approved: result };
          } else {
            decision = result;
          }
        }
        if (typeof request.__cascadeResponder === 'function') {
          request.__cascadeResponder(decision);
        } else {
          tier.emit(`tool:approval-response:${request.id}`, { id: request.id, ...decision } as ApprovalResponse);
        }
      });
    };

    // The web pages it made are opened, and put right until nothing in them fails (tiers/page-mend.ts).
    // Only what is left is told: that it took a second try is of no use to the user.
    const mendPages = async (answer: string): Promise<string> => {
      const pages = this.webPages;
      if (!pages) return answer;
      const unverified = new Set<string>();
      const privacy = this.router.getPrivacyPaths?.();
      const mayRead = (abs: string) => !this.toolRegistry.isProtected(abs) && !(privacy?.hasPolicies() && privacy.coversFile(abs, this.workspacePath));
      const inspect = async () => {
        const touched = Object.values(workTouched(this.router, this.toolRegistry)).flat();
        // A removed dependency can break a surviving page. Only local checks use the local board.
        if (!pages.scriptChanges) touched.push(...this.removedPageDependencies());
        if (!touchesPages(touched, !!pages.scriptChanges)) return [];
        steering?.beginPageCheck();
        // A command can write a page and then fail, including in a retry.
        // Only the sandbox knows what actually changed in this run.
        if (pages.scriptChanges) {
          const generated = await pages.scriptChanges(options.signal).catch(() => []);
          options.signal?.throwIfAborted();
          touched.push(...generated);
        }
        if (!touchesPages(touched, false)) return [];
        return pageFaults(pages, [...new Set(touched)], options.signal, unverified, mayRead);
      };
      const check = () => inspect().catch((err: unknown) => {
        options.signal?.throwIfAborted();
        this.emit('log', { level: 'warn', message: `The web pages could not be opened: ${err instanceof Error ? err.message : String(err)}`, timestamp: new Date().toISOString() });
        return [];
      });
      let faults = await check();
      let attempted = false;
      let unchanged = false;
      for (let round = 1; round <= MAX_MENDS && faults.length && !runBreaker.reason() && !options.signal?.aborted && !this.router.isWrappingUp?.(); round++) {
        const mend = new T3Worker(this.router, this.toolRegistry, 'root');
        mend.setHierarchyContext('The work is done, and its web pages were opened. You put right what went wrong in them. There is no manager in this run.');
        if (identityPrompt) mend.setSystemPromptOverride(identityPrompt);
        if (this.store) mend.setStore(this.store, taskId);
        mend.setPermissionEscalator(escalator);
        if (toolCreator) mend.setToolCreator(toolCreator);
        bindTierEvents(mend);
        // The worker includes existing changes in its first prompt and reads new ones as they arrive.
        steering?.attach(mend);
        const result = await mend.execute({ ...mendSubtask(faults, rootPrompt, round, unchanged), parentT2: 'root', askedFor: '' }, taskId, options.signal);
        attempted = true;
        for (const file of result.wrote ?? []) wrote.add(file);
        const before = faults;
        for (const { page } of before) unverified.add(page);
        // A repair may itself change shared scripts or generate more pages.
        faults = await check();
        unchanged = sameFaults(before, faults);
      }
      const note = leftNote(faults, attempted, unverified);
      return note ? `${answer}\n\n---\n\n${note}` : answer;
    };

    // Somebody who did not make it goes over what was made (tiers/second-look.ts), and says under
    // the answer what was put right. A Thorough run has it as a section of its own.
    const lookAgain = async (answer: string): Promise<string> => {
      // Nor where the model fails every call: that is what the answer will say.
      if (runBreaker.reason() || !mayLookAgain(this.router, this.toolRegistry, this.config)) return answer;
      await hideFromGit(this.toolRegistry);
      const look = new T3Worker(this.router, this.toolRegistry, 'root');
      look.setHierarchyContext('You go over work that somebody else has finished. There is no manager in this run.');
      if (identityPrompt) look.setSystemPromptOverride(identityPrompt);
      if (this.store) look.setStore(this.store, taskId);
      look.setPermissionEscalator(escalator);
      if (toolCreator) look.setToolCreator(toolCreator);
      bindTierEvents(look);
      const result = await look.execute({
        ...secondLookSubtask({ request: withChanges(rootPrompt, this.steering?.changes()), rules: checklistRules(latestMessage(withChanges(routingPrompt, this.steering?.changes()))), dir: acceptanceDirFor(taskId), files: workTouched(this.router, this.toolRegistry), skills: this.router.getSkills()?.used() }),
        parentT2: 'root', askedFor: '',
      }, taskId, options.signal);
      for (const file of result.wrote ?? []) wrote.add(file);
      const said = typeof result.output === 'string' ? result.output.trim() : '';
      const through = lookedThrough(result, theWork(taskId, this.router, this.toolRegistry));
      return `${answer}\n\n---\n\n${said && through ? said : unfinishedNote([result])}`;
    };

    try {
    if (complexity === 'Simple') {
      const t3 = new T3Worker(this.router, this.toolRegistry, 'root');
      t3.setPresenter(true); // Simple run: this T3 IS the answer — stream it live.
      // And every call it makes is the answer, so wrapping up never refuses one.
      t3.setBudgetClass('final');
      t3.setHierarchyContext('You are the DIRECT worker for this task. There is no T1 Administrator or T2 Manager involved in this run.');
      if (identityPrompt) {
        t3.setSystemPromptOverride(identityPrompt);
      }
      if (this.store) {
        t3.setStore(this.store, taskId);
      }
      t3.setPermissionEscalator(escalator);
      if (toolCreator) t3.setToolCreator(toolCreator);
      bindTierEvents(t3);
      const assignment = {
        subtaskId: taskId,
        subtaskTitle: 'Direct Request',
        description: rootPrompt,
        // What the person typed, apart from what the host put around it.
        ...(options.routingPrompt ? { askedFor: options.routingPrompt } : {}),
        expectedOutput: 'A complete and direct answer.',
        constraints: [],
        peerT3Ids: [],
        parentT2: 'root',
        // This worker is the answer: it sees the images as the model on its own would.
        ...(runImages?.length ? { images: runImages } : {}),
      };
      steering?.attach(t3);
      const t3Result = await t3.execute(assignment, taskId, options.signal);
      for (const file of t3Result.wrote ?? []) wrote.add(file);
      finalOutput = typeof t3Result.output === 'string' ? t3Result.output : JSON.stringify(t3Result.output);
      // Also, and most of all, when its own check still had doubts.
      if (forceTier !== 'T3' && t3Result.status !== 'FAILED') finalOutput = await lookAgain(finalOutput);
      this.emit('tier:status', { tierId: 't3-root', status: 'COMPLETED', role: 'T3' });
    } else if (complexity === 'Moderate') {
      const t2 = new T2Manager(this.router, this.toolRegistry, 'root');
      t2.setRunBreaker(runBreaker);
      // In the person's own words: the section's are the prompt's, with everything a host put around it.
      t2.setEscalationCallback((ctx) => this.requestEscalationDecision({ ...ctx, sectionTitle: 'Your request', goal: options.shownPrompt ?? asked }, taskId, options.signal));
      t2.setPresenter(true); // Moderate run: T2's aggregated synthesis is the answer — stream it.
      t2.setHierarchyContext('You are the ROOT Manager for this task. There is no T1 Administrator involved in this run. You are responsible for decomposing the task and managing T3 workers directly.');
      if (identityPrompt) {
        t2.setSystemPromptOverride(identityPrompt);
      }
      if (this.store) {
        t2.setStore(this.store);
      }
      t2.setPermissionEscalator(escalator);
      if (toolCreator) t2.setToolCreator(toolCreator);
      t2.setPeerMessageCallback((e) => this.emit('peer:message', e), options.sessionId ?? '');
      bindTierEvents(t2);
      // Boardroom gate for Moderate (root-T2) runs when planApproval is 'all':
      // review the decomposed subtasks before any worker spawns.
      if (this.config.planApproval === 'all') {
        t2.setPlanApprovalCallback(async (subtasks) => {
          const pseudoPlan = {
            complexity: 'Moderate',
            reasoning: '',
            sections: subtasks.map((st) => ({
              sectionId: st.subtaskId,
              sectionTitle: st.subtaskTitle,
              description: st.description,
              t3Subtasks: [],
            })),
          } as unknown as TaskPlan;
          const n = subtasks.length;
          const summary = `${n} worker${n !== 1 ? 's' : ''} · 1 root manager · est. $${this.estimatePlanCost(pseudoPlan).toFixed(4)}`;
          const decision = await this.requestPlanApproval(pseudoPlan, taskId, undefined, summary);
          const keepSubtaskIds = decision.editedPlan?.sections
            ?.map((s) => (s as { sectionId?: string }).sectionId)
            .filter((id): id is string => Boolean(id));
          return { approved: decision.approved, note: decision.note, keepSubtaskIds };
        });
      }
      const assignment = {
        sectionId: taskId,
        sectionTitle: 'Direct Task',
        description: rootPrompt,
        expectedOutput: 'A complete resolution of the task.',
        constraints: [],
        t3Subtasks: [],
        // The manager's workers see the request next to their subtask. Whole:
        // the manager's own prompt leaves it out, since its description is it.
        originalRequest: rootPrompt,
      };
      steering?.attach({ workParts: () => t2.workParts(), takeChange: (change) => t2.takeChange(change) });
      const t2Result = await t2.execute(assignment, taskId, options.signal);
      this.emit('tier:status', { tierId: 't2-root', status: 'COMPLETED', role: 'T2' });
      t2Results = [t2Result];
      const completed = t2Result.t3Results.filter((r: T3Result) => r.status === 'COMPLETED');
      // One rule with the presenter T2's streaming: it streams its summary
      // exactly when this branch will lead the answer with it.
      if (summaryLeadsRootAnswer(t2Result.t3Results)) {
        finalOutput = composeRootSectionOutput(
          t2Result,
          completed.map((r: T3Result) => (typeof r.output === 'string' ? r.output : JSON.stringify(r.output))),
        );
      } else {
        // Don't return a bare "Task failed" — surface whatever the worker(s)
        // produced plus the concrete reason(s), so the user (and logs) can see
        // WHY (e.g. an empty model response or a self-test failure) instead of a
        // dead end. Prefer the longest partial output as the salvageable answer.
        const partial = t2Result.t3Results
          .map((r: T3Result) => (typeof r.output === 'string' ? r.output : ''))
          .filter((o) => o.trim())
          .sort((a, b) => b.length - a.length)[0];
        // Section-level issues too: an unanswered escalation is recorded on the
        // T2 result, so reading only t3Results told the user why the worker
        // struggled but not that a decision had been requested and timed out.
        const reasons = Array.from(
          new Set([
            ...(t2Result.issues ?? []),
            ...t2Result.t3Results.flatMap((r: T3Result) => r.issues ?? []),
          ].filter(Boolean).map(reasonForPerson)),
        );
        // Nothing to show because the budget ran down to the answer's reserve:
        // that reserve answers the request directly instead.
        // Wrapping up: the reserve writes the answer, from whatever the workers
        // did (their records, the files they wrote), not from the request alone.
        const direct = this.router.isWrappingUp()
          ? await this.answerDirectlyWithinBudget(rootPrompt, {
            ...(partial ? { done: partial } : {}),
            written: this.router.peekRunMemory?.()?.filesWritten?.() ?? [],
          })
          : null;
        if (direct) {
          finalOutput = direct;
        } else if (partial) {
          finalOutput = reasons.length ? `${partial}\n\n_(incomplete: ${reasons.join('; ')})_` : partial;
        } else {
          finalOutput = reasons.length
            ? `The task could not be completed: ${reasons.join('; ')}`
            : 'The task could not be completed — the model returned no usable output.';
        }
      }
      if (t2Result.t3Results.some((r: T3Result) => r.status !== 'FAILED')) finalOutput = await lookAgain(finalOutput);
    } else {
      const t1 = new T1Administrator(this.router, this.toolRegistry, this.config);
      t1.setRunBreaker(runBreaker);
      t1.setEscalationCallback((ctx) => this.requestEscalationDecision(ctx, taskId, options.signal));
      t1.setPresenter(true); // Complex run: T1's final compile is the answer — stream it.
      t1.setHierarchyContext('You are the top-level Administrator. You are responsible for the overall plan and supervising multiple T2 Managers.');
      if (identityPrompt) {
        t1.setSystemPromptOverride(identityPrompt);
      }
      if (this.store) {
        t1.setStore(this.store);
      }
      t1.setPermissionEscalator(escalator);
      if (toolCreator) t1.setToolCreator(toolCreator);
      t1.setPeerMessageCallback((e) => this.emit('peer:message', e), options.sessionId ?? '');
      bindTierEvents(t1);
      t1.on('plan', (e) => this.emit('plan', e));
      // Gate Complex runs for 'complex' | 'all' | 'always' (anything but 'never').
      if (this.config.planApproval != null && this.config.planApproval !== 'never') {
        t1.setPlanApprovalCallback(async (plan, meta) => {
          const decision = await this.requestPlanApproval(plan, taskId, meta?.critique);
          this.recordDecision('escalation', decision.approved
            ? `Boardroom: plan approved (${plan.sections.length} sections)${decision.note ? ' with a steering note' : ''}${decision.editedPlan ? ' (edited)' : ''}`
            : 'Boardroom: plan rejected — run stopped before any T2 spawned');
          return decision;
        });
      }
      
      // `taskId` — the same id `run:started` announced. See T1's `execute`:
      // the hierarchy runs under the host's identity, not one of its own.
      steering?.attach(t1);
      const result = await t1.execute(rootPrompt, taskId, runImages, undefined, options.signal);
      finalOutput = result.output;
      t2Results = result.t2Results;
    }
    finalOutput = await mendPages(finalOutput);

    // A budget stop inside a T3 worker (or a T2/T1 call the wave machinery
    // wraps) is caught internally so one dead-end subtask can't crash the
    // whole run — it comes back as a normal FAILED/PARTIAL result, same as any
    // other tool error. That means it silently bypassed the dedicated handling
    // below (`run:budget-exceeded`, `lastInterruptedRun` for `/continue`): a
    // Moderate run could finish looking like an ordinary failure, and a
    // Complex run could carry on through review/compilation with every further
    // call guaranteed to fail. The router's own state is checked directly here
    // — after the tier has returned, regardless of how deep in the hierarchy
    // the cap was actually hit or how that layer chose to report it — and
    // re-raised so the one correct handler for this class of stop still runs.
    const budgetInfo = this.router.budgetExceededInfo();
    if (budgetInfo) throw new CascadeRouter.BudgetExceededError(budgetInfo.reason);

    // The budget held planned work back — cut from the plan, or not started
    // while wrapping up — so the answer covers what was finished. Said under
    // it, so it is not read as complete; and only then: a run whose last
    // worker crossed the line finished everything it planned.
    if (this.router.runBudget().workNotStarted > 0 && finalOutput) {
      finalOutput = `${finalOutput}\n\n${budgetNote(this.router.runBudget())}`;
    }

    // The run stopped because a model was failing every call. T1 composes its
    // answer from the section summaries, which is why this used to surface as
    // "a series of system-level errors" — true, but not something anyone can
    // act on. Lead with the provider's actual complaint instead, so the reader
    // learns it was a rate limit or a dead key and can go fix it.
    const trip = runBreaker.reason();
    if (trip) {
      // The run did not throw — it degraded — so this path needs its own
      // checkpoint. Fixing the key or switching model and resuming is exactly
      // the recovery this stop is asking for.
      await this.checkpointRun(taskId, options.prompt, finalOutput || '', 'breaker', trip.message);
      finalOutput = [
        `⚠ **Run stopped early — ${trip.modelId} was failing every request.**`,
        '',
        trip.message,
        '',
        `Cascade stopped after ${trip.failures} consecutive failures rather than retrying every remaining ` +
        'subtask against the same model, which would have cost more and produced the same result.',
        finalOutput ? `\n---\n\n${finalOutput}` : '',
      ].join('\n').trimEnd();
    }
    // Reaching here means the run produced its result the ordinary way — UNLESS
    // the breaker tripped, which falls through this same path with a warning
    // stitched onto the output. A breaker trip on the first operation completes
    // no section and writes no replacement checkpoint, so calling it "normal
    // completion" deleted the claim it should have preserved.
    this.completedNormally = trip == null;
    } catch (err) {
      // ── Graceful cancellation handling ──────────────────────────────
      // When aborted, don't re-throw — resolve with what we have so far. This
      // covers both the checkpoint-based CascadeCancelledError and the
      // AbortError thrown by a provider whose in-flight request was aborted
      // (instant cancel), plus any error surfacing while the signal is aborted.
      if (err instanceof CascadeCancelledError
        || (err instanceof Error && err.name === 'AbortError')
        || options.signal?.aborted) {
        this.emit('run:cancelled', {
          taskId,
          reason: err instanceof Error ? err.message : 'Task cancelled',
          partialOutput: finalOutput || '',
        });
        // Cancelling is a decision to stop NOW, not a decision to throw away the
        // sections that already finished. Checkpointing lets /continue pick them
        // back up; the file is pruned by age and count like any other.
        await this.checkpointRun(taskId, options.prompt, finalOutput || '', 'cancelled',
          err instanceof Error ? err.message : 'Task cancelled');
        runError = null; // suppress telemetry error flag for intentional cancels
      } else if (err instanceof Error && (err.name === 'BudgetExceededError' || err.name === 'BudgetWrapUpError')) {
        // A wrap-up only reaches here when it came before any work finished —
        // planning itself, say — so there is nothing to write an answer from.
        // Per-task (or session) budget ceiling hit — stop gracefully with a
        // clear message instead of letting a runaway task throw to the user.
        this.emit('run:budget-exceeded', {
          taskId,
          reason: err.message,
          partialOutput: finalOutput || '',
        });
        // Remember the interrupted task so /continue can resume it with a raised
        // budget (files already created persist on disk via snapshots).
        this.lastInterruptedRun = { prompt: options.prompt, partialOutput: finalOutput || '', taskId, changes: this.takenIn() };
        await this.checkpointRun(taskId, options.prompt, finalOutput || '', 'budget', err.message);
        if (!finalOutput) finalOutput = `⚠ Stopped to avoid runaway cost: ${err.message}`;
        runError = null;
      } else {
        // An unexpected error still re-throws — the caller must see it — but the
        // finished sections are no longer lost with it. This is the case that
        // made resume worth building: a crash used to discard every completed
        // node, so the next attempt paid for all of them a second time.
        await this.checkpointRun(taskId, options.prompt, finalOutput || '', 'error',
          err instanceof Error ? err.message : String(err));
        runError = err;
        throw err;
      }
    } finally {
      // Always release pending permission escalations so they don't leak
      // across runs — even on error paths. cancelAllPending is safe to call
      // when there are no pending requests.
      try { escalator.cancelAllPending(); } catch { /* non-critical */ }

      // The run's own copy of the pictures it was given: the host has them, with the chat.
      if (!this.keepRecord) {
        try { fs.rmSync(path.join(this.workspacePath, attachedDirFor(taskId)), { recursive: true, force: true }); } catch { /* non-critical */ }
      }

      // The resumed run has now either checkpointed its own progress or finished,
      // so the claim it was resuming from is safe to discard.
      try { await this.settleClaimedResume(this.completedNormally); } catch { /* non-critical */ }

      // Same for section escalations. A run that ended while one was parked
      // (error, abort, budget kill) must not leave a live timer and an
      // unresolved promise holding the next run's map.
      try { this.releasePendingEscalations(); } catch { /* non-critical */ }
      try { this.releasePendingClarifications(); } catch { /* non-critical */ }

      // Restore tier models to the configured baseline so Cascade Auto's
      // per-task picks don't leak into /why, the status bar, or the next run.
      this.router.restoreTierModels();
      this.router.setRunSignal(undefined);

      // Record model performance for future auto-selection
      if (this.taskAnalyzer) {
        try {
          const stats = this.router.getRunStats();
          // Pass the run's token volume so the tracker learns which models tend
          // to fail on larger contexts (drives "send big contexts elsewhere").
          this.taskAnalyzer.recordRunOutcome(runError ? 'failure' : 'success', stats.costByTier, stats.totalTokens);
        } catch { /* non-critical */ }
      }

      // Always emit telemetry for completion (or failure) so dashboards
      // don't silently drop failed runs.
      try {
        const stats = this.router.getRunStats();
        const durationMs = Date.now() - startMs;
        this.telemetry.capture(runError ? 'cascade:task_failed' : 'cascade:task_complete', {
          complexity,
          tier: complexity === 'Simple' ? 'simple' : complexity === 'Moderate' ? 'T2' : 'T1',
          durationMs,
          tokenCount: stats.totalTokens,
          costUsd: stats.totalCostUsd,
          t2Count: t2Results.length,
          t3Count: t2Results.reduce((sum: number, r: { t3Results?: unknown[] }) => sum + (r.t3Results?.length ?? 0), 0),
          errored: runError ? true : false,
          errorMessage: runError instanceof Error ? runError.message : undefined,
        });
      } catch { /* telemetry must never block task results */ }
    }

    const stats = this.router.getRunStats();
    const durationMs = Date.now() - startMs;
    const limit = this.router.limitHit();
    finalOutput = plainFileLinks(finalOutput);

    // Opt-in: distill this finished session into durable project knowledge so
    // future runs remember it. Fire-and-forget after the result is ready — it
    // must never delay or fail the run, and it's undoable from the Knowledge tab.
    if (!runError && this.config.memory?.rememberSessions) {
      void this.rememberSession(options, finalOutput).catch(() => { /* best-effort */ });
    }

    return {
      output: finalOutput,
      sessionId: options.sessionId ?? '',
      taskId,
      usage: {
        inputTokens: sumTiers(stats.inputTokensByTier),
        outputTokens: sumTiers(stats.outputTokensByTier),
        totalTokens: stats.totalTokens,
        estimatedCostUsd: stats.totalCostUsd,
        // At least one call ran on a model with no known price, so its spend is
        // missing from the total above. Say so rather than letting the caller
        // present an undercount as the final figure.
        ...(stats.untrackedCostCalls > 0 ? { costUnknown: true } : {}),
      },
      t2Results,
      ...(limit ? { limit } : {}),
      wrote: [...new Set([...(t2Results as T2Result[]).flatMap((section) => section.t3Results ?? []).flatMap((worker) => worker.wrote ?? []), ...wrote, ...this.filesOfRun().wrote])],
      took: this.filesOfRun().took,
      durationMs,
      costByTier: stats.costByTier,
      tokensByTier: stats.tokensByTier,
      costByFeature: stats.costByFeature,
      costPercentByTier: this.router.getTierCostPercentages(stats),
    };
  }

  /**
   * Direct single-model reply — the "fast answer" path. No planning, no workers,
   * no tools, no artifact verification: the user's message (with recent history)
   * answered by one mid-tier model, streamed as the primary output and shaped
   * into the normal CascadeRunResult so persistence + the run receipt still work.
   */
  private async runFastAnswer(
    options: CascadeRunOptions,
    startMs: number,
    taskId: string,
    { auto = false, smallTalk = false }: { auto?: boolean; smallTalk?: boolean } = {},
  ): Promise<CascadeRunResult> {
    this.steering?.close(); // one call, with nobody to pass a change to: what is said now is for the next run
    const tier: TierRole = 'T2'; // mid quality/cost
    const selector = this.router.getSelector();
    const model = options.fastAnswerModel
      ? selector.selectForTier(tier, options.fastAnswerModel)
      : (selector.getCandidatesForTier(tier)[0] ?? selector.selectForTier(tier));
    if (!model) {
      // Name the setting the user actually controls, in the order they can act
      // on it. An unresolvable PIN comes first: a stale or mistyped
      // fastAnswerModel fails even when every provider is healthy, and leading
      // with some unrelated provider's probe failure would send the user to fix
      // a setting that is fine. Probe failures follow as context, because the
      // pin may well have named a model on the provider that failed.
      //
      // "Add an API key" survives only for the case it describes: nothing
      // pinned and nothing to report. Telling a user who has a working key to
      // add one is what made the original bug take a report to find.
      const failures = this.router.providerProbeFailures();
      const context = failures.length
        ? ` Configured providers: ${failures.map((f) => `${f.provider}: ${f.reason}`).join('; ')}`
        : '';
      if (options.fastAnswerModel) {
        throw new Error(
          `No model is available for a fast answer: the pinned model `
          + `"${options.fastAnswerModel}" could not be resolved — check it is spelled `
          + `correctly and served by a configured provider.${context}`,
        );
      }
      throw new Error(
        failures.length
          ? `No model is available for a fast answer.${context}`
          : 'No model is available for a fast answer — add a provider API key first.',
      );
    }
    this.recordDecision(
      'model',
      `Fast answer${auto ? ' (auto)' : ''} → ${model.provider}:${model.id} — direct single-model reply (no orchestration)`,
    );
    this.emit('tier:status', { tierId: 'fast', role: tier, status: 'ACTIVE', model: `${model.provider}:${model.id}` });
    /**
     * The model to REPORT once the call is done.
     *
     * The router fails over mid-call — a rate limit, a dead id, an exhausted
     * account — and the model resolved above is only the one we asked for. The
     * hosted server persists this onto the assistant message, and `/why` and
     * thumbs feedback read it back, so reporting the requested model would
     * credit one that never ran and teach the performance history something
     * untrue about both it and the model that actually answered.
     */
    const servedLabel = (r?: { servedBy?: { provider: string; id: string } }): string => {
      const s = r?.servedBy;
      return s ? `${s.provider}:${s.id}` : `${model.provider}:${model.id}`;
    };

    // Persona parity with the worker path: an active identity speaks here too.
    let identityPrompt = '';
    const identityId = options.identityId || this.config.defaultIdentityId;
    if (identityId) {
      const identity = this.identities().find((i) => i.id === identityId);
      if (identity?.systemPrompt) identityPrompt = identity.systemPrompt + '\n\n';
    }

    if (this.config.extendedContext?.enabled && model.contextWindow > 0) options = await this.fitQuickAnswer(options, model);
    const history = (options.conversationHistory ?? []).slice(-10);
    const userContent: ConversationMessage['content'] = options.images?.length
      ? [
          { type: 'text', text: options.prompt },
          ...options.images.map((image) => ({ type: 'image' as const, image })),
        ]
      : options.prompt;
    const messages: ConversationMessage[] = [...history, { role: 'user', content: userContent }];
    const systemPrompt =
      identityPrompt +
      'You are Cascade in fast mode. Answer the user directly, accurately and concisely. ' +
      quickAnswerRule(this.toolRegistry.usableTools(), !auto) +
      // "Do not claim to" did not stop a model from "simulating" the browse it
      // could not do and presenting the result. The shared rule names that.
      ACTING_INTEGRITY_RULE;

    let streamed = '';
    // With an image, let the router pick a vision-capable model instead of pinning.
    const requireVision = !!options.images?.length;
    let result: Awaited<ReturnType<CascadeRouter['generate']>> | undefined;
    const show = ({ text, isThinkingSummary: summary, begins }: StreamChunk): void => {
      if (!text) return;
      streamed += text;
      this.emit('stream:token', { tierId: 'fast', text, primary: true, ...(begins ? { begins } : {}), ...(summary ? { summaryDelta: text } : {}) });
      options.streamCallback?.({ text, finishReason: null });
    };
    let skills: SkillOffer[] = [];
    const by = () => (skills.length ? { skill: skills.map((s) => s.name).join(', ') } : {});
    try {
      const choice = smallTalk ? undefined : this.router.getSkills();
      // By the model the user named for quick answers, or one of their own. Otherwise by the small one.
      if (choice) await this.decideSkills(options.signal, options.fastAnswerModel || this.router.isPrivateModel(model) ? { tier, model } : undefined);
      skills = choice?.use(choice.every(), 'Direct Request') ?? [];
      if (skills.length) this.emit('tier:status', { tierId: 'fast', role: tier, status: 'ACTIVE', model: servedLabel(result), ...by() });
      result = await this.router.generate(
        tier,
        { messages, systemPrompt: systemPrompt + skillBlock(skills), maxTokens: 2048, budgetClass: 'final', ...(requireVision ? {} : { model }) },
        show,
        requireVision,
      );
    } catch (err) {
      // Mirror the orchestrated path: a cancel resolves (with whatever streamed)
      // rather than rejecting, so the host can flag the turn cancelled.
      if (err instanceof CascadeCancelledError || options.signal?.aborted) {
        this.emit('run:cancelled', { taskId, reason: err instanceof Error ? err.message : 'Task cancelled' });
        this.emit('tier:status', { tierId: 'fast', role: tier, status: 'COMPLETED', model: servedLabel(result), ...by() });
        const stats = this.router.getRunStats();
        return {
          output: streamed,
          sessionId: options.sessionId ?? '',
          taskId,
          usage: {
            inputTokens: sumTiers(stats.inputTokensByTier),
            outputTokens: sumTiers(stats.outputTokensByTier),
            totalTokens: stats.totalTokens,
            estimatedCostUsd: stats.totalCostUsd,
            ...(stats.untrackedCostCalls > 0 ? { costUnknown: true } : {}),
          },
          t2Results: [],
          durationMs: Date.now() - startMs,
          costByTier: stats.costByTier,
          tokensByTier: stats.tokensByTier,
          costByFeature: stats.costByFeature,
          costPercentByTier: this.router.getTierCostPercentages(stats),
        };
      }
      throw err;
    } finally {
      // The orchestrated path clears the run signal in its own teardown; this
      // path returns early, so detach it here or the next run leaks listeners.
      this.router.setRunSignal(undefined);
    }
    this.emit('tier:status', { tierId: 'fast', role: tier, status: 'COMPLETED', model: servedLabel(result), ...by() });
    // No decision entry here. The ROUTER emits `failover` for this transition
    // already, and the listener installed in init() records it — adding a
    // second one gave /why duplicate entries for a single switch and inflated
    // anything counting the trail.

    const limit = this.router.limitHit(); // it may have cut the one call short
    const stats = this.router.getRunStats();
    return {
      output: result.content || streamed,
      sessionId: options.sessionId ?? '',
      taskId,
      usage: {
        // Of every call: the choice of a skill and the shortening of a long input beside the answer itself.
        inputTokens: sumTiers(stats.inputTokensByTier),
        outputTokens: sumTiers(stats.outputTokensByTier),
        totalTokens: stats.totalTokens,
        estimatedCostUsd: stats.totalCostUsd,
        ...(stats.untrackedCostCalls > 0 ? { costUnknown: true } : {}),
      },
      t2Results: [],
      ...(limit ? { limit } : {}),
      durationMs: Date.now() - startMs,
      costByTier: stats.costByTier,
      tokensByTier: stats.tokensByTier,
      costByFeature: stats.costByFeature,
      costPercentByTier: this.router.getTierCostPercentages(stats),
    };
  }

  /** What the last run, or the one going on, has done to files so far: of one that failed there is no result to say so. */
  filesOfRun(): { wrote: string[]; took: string[] } {
    return this.router.peekRunMemory?.()?.filesOfRun?.() ?? { wrote: [], took: [] };
  }

  /** Confirmed local removals for live previews and repair, excluding settings and private files. */
  removedPageDependencies(): string[] {
    const removed = this.router.peekRunMemory?.()?.removedFiles?.() ?? [];
    const privacy = this.router.getPrivacyPaths?.();
    return removed.filter((file) => {
      if (!/\.(?:css|m?js|json|svg)$/i.test(file) || path.isAbsolute(file) || /(^|\/)\.|\\/.test(file)) return false;
      const abs = path.resolve(this.workspacePath, file);
      return (canBeTried(file) || isToRead(file)) && !this.toolRegistry.isProtected(abs)
        && !(privacy?.hasPolicies() && privacy.coversFile(abs, this.workspacePath));
    });
  }

  /**
   * Distill a completed session into durable facts and store them in the
   * project knowledge graph (opt-in via memory.rememberSessions). Best-effort:
   * skips trivial exchanges, uses one cheap T3 call, and swallows all errors.
   */
  private async rememberSession(options: CascadeRunOptions, output: string): Promise<void> {
    const db = this.router.getWorldStateDB?.();
    if (!db) return;
    const history = options.conversationHistory ?? [];
    if (!sessionWorthRemembering(history, options.prompt, output)) return;
    const transcript = buildSessionTranscript(history, options.prompt, output);
    const facts = await distillSessionFacts(transcript, async (prompt) => {
      const res = await this.router.generate('T3', {
        messages: [{ role: 'user', content: prompt }],
        maxTokens: 300,
        temperature: 0,
      });
      return res.content;
    });
    // From the conversation, not from files: recorded as coming from none.
    for (const f of facts) db.upsertFact(f.entity, f.relation, f.value, 'session-memory', undefined, []);
  }

  getRouter(): CascadeRouter {
    return this.router;
  }

  getToolRegistry(): ToolRegistry {
    return this.toolRegistry;
  }

  /**
   * Tear down MCP connections and flush any pending telemetry so long-lived
   * hosts (REPL, SDK embedders) don't leak child processes. Safe to call
   * multiple times.
   */
  async close(): Promise<void> {
    try { await this.mcpClient.disconnectAll(); } catch { /* non-critical */ }
    try {
      const maybeShutdown = (this.telemetry as Pick<Telemetry, 'shutdown'>)?.shutdown;
      if (typeof maybeShutdown === 'function') await maybeShutdown.call(this.telemetry);
    } catch { /* non-critical */ }
  }
}

/**
 * Every credential in a config — provider keys and tokens, search and
 * browser keys — found by field name wherever it sits, so a new provider's
 * key is covered without being listed here.
 */
export function secretValuesIn(config: unknown): string[] {
  const out: string[] = [];
  const walk = (value: unknown, key: string, depth: number): void => {
    if (depth > 6 || value == null) return;
    if (typeof value === 'string') {
      if (/(api_?key|auth_?token|secret|password|token)$/i.test(key)) out.push(value);
      return;
    }
    if (Array.isArray(value)) { for (const item of value) walk(item, key, depth + 1); return; }
    if (typeof value === 'object') {
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) walk(v, k, depth + 1);
    }
  };
  walk(config, '', 0);
  return out;
}

/**
 * What a host is asked to approve for an escalated request: the call, why it
 * reached the user, and — for a local-only subtask's — that it is one, so a
 * host that shows it off this machine withholds its input.
 */
export function approvalRequestFor(req: PermissionRequest): ApprovalRequest & { escalationContext?: unknown } {
  return {
    id: req.id,
    tierId: req.requestedBy,
    toolName: req.toolName,
    input: req.input,
    description: req.askPerson
      ? `T3 Worker "${req.subtaskContext}" wants to do this in your own browser, signed in as you. It may not be undoable, so only you can allow it.`
      : req.trail?.length
        ? `T3 Worker "${req.subtaskContext}" wants to run "${req.toolName}". T2 and T1 could not determine if this is safe.`
        : `T3 Worker "${req.subtaskContext}" wants to run "${req.toolName}".`,
    isDangerous: req.isDangerous,
    ...(req.commandSummary && !req.localOnly ? { commandSummary: req.commandSummary } : {}),
    ...(req.localOnly ? { localOnly: true } : {}),
    // A local-only call's reason can quote its input ("stops processes: pkill
    // -f 'private-name'"), which hosts withhold off this machine: its kind of
    // risk goes, in words that come from no input.
    ...(req.risk ? { risk: req.localOnly ? withoutInput(req.risk) : req.risk } : {}),
    ...(req.undoable !== undefined ? { undoable: req.undoable } : {}),
    escalationContext: {
      requestedBy: req.requestedBy,
      parentT2Id: req.parentT2Id,
      subtaskContext: req.subtaskContext,
      sectionContext: req.sectionContext,
      taskContext: req.taskContext,
    },
  };
}

/** A risk said without anything taken from the call's input. */
function withoutInput(risk: Risk): Risk {
  return {
    level: risk.level,
    ...(risk.category ? { category: risk.category } : {}),
    reason: risk.category ? RISK_LABELS[risk.category] : risk.level === 'safe' ? 'only reads' : 'changes files in the project (checkpointed)',
  };
}

/** `text` without any run of `chars` at its end; a loop, where a regex would backtrack. */
function trimTrailing(text: string, chars: string): string {
  let end = text.length;
  while (end > 0 && chars.includes(text[end - 1]!)) end -= 1;
  return text.slice(0, end);
}

/** Nouns a component is called by ("payments service"), and so may follow its name. */
const COMPONENT_HEADS = new Set(['app', 'application', 'service', 'platform', 'dashboard', 'website', 'pipeline', 'backend', 'frontend', 'server']);
/** Nouns that are a system-level component on their own ("the backend", "auth"). */
// Not "auth": "add auth to my todo app" is one change to one app.
const COMPONENT_WORDS = new Set(['app', 'application', 'service', 'platform', 'dashboard', 'website', 'pipeline', 'backend', 'frontend', 'full-stack', 'fullstack', 'microservice', 'microservices', 'database-schema']);
/** Words before a component that make it one already there ("my app", "our backend", "the app's"). */
const POSSESSIVE = new Set(['our', 'my', 'its', 'their', 'your', 'existing', 'current', 's']);
/** "the" after one of these points at one already there ("in the orders service"); "build the backend" does not. */
const PLACE = new Set(['in', 'into', 'to', 'on', 'from', 'of', 'inside', 'within', 'for', 'at', 'across', 'with', 'between', 'by']);
const DEFINITE = new Set(['the', 'this', 'that']);
/** Counts before a plural component ("three microservices", "two services"). */
const HOW_MANY: Record<string, number> = { two: 2, three: 3, four: 4, five: 5, six: 6, several: 2, multiple: 2 };
/** Words before a component noun that do not name it ("the app", "a new service"). */
const NOT_A_NAME = new Set(['s', 'a', 'an', 'the', 'this', 'that', 'my', 'our', 'your', 'its', 'their', 'one', 'single', 'small', 'simple', 'new', 'same', 'whole', 'entire', 'existing', 'basic', 'tiny', 'own', 'little', 'quick', 'full', 'and', 'or', ...PLACE]);
const COMPONENT_KIND: Record<string, string> = { application: 'app', microservice: 'microservices', fullstack: 'full-stack' };
/** A component noun's kind: plural and synonym folded ("applications" -> "app"). */
function componentKind(word: string): string {
  const w = word === 'microservices' ? word : word.replace(/s$/, '');
  return COMPONENT_KIND[w] ?? w;
}
const isHead = (w: string | undefined): boolean => !!w && (COMPONENT_HEADS.has(w) || (w.endsWith('s') && COMPONENT_HEADS.has(w.slice(0, -1))));
const isComponentWord = (w: string): boolean => COMPONENT_WORDS.has(w) || (w.endsWith('s') && COMPONENT_WORDS.has(w.slice(0, -1)));

/**
 * How many distinct system-level components a prompt names to build. "payments service"
 * and "notifications service" are two; "backend service" is the backend; "a todo app; the
 * application" is one app; "in the orders service" and "my app" are ones already there,
 * so they are context, not deliverables. One pass over the words. Deliberately conservative: an
 * under-count leaves the decision to the classifier, an over-count forces the full
 * hierarchy on one agent's work.
 */
function countSystemComponents(prompt: string): number {
  const text = prompt.toLowerCase()
    .replace(/\bdatabase schema\b/g, 'database-schema').replace(/\bfull stack\b/g, 'full-stack')
    .replace(/\bfront-end\b/g, 'frontend').replace(/\bback-end\b/g, 'backend');
  const words = [...text.matchAll(/[a-z0-9][a-z0-9-]*/g)];
  const named = new Set<string>();
  const kindsNamed = new Set<string>();
  const bare: string[] = [];
  let lastExisting: boolean = false; // "in the orders service and the inventory service": both already there
  for (let i = 0; i < words.length; i++) {
    const w = words[i]![0];
    const next = words[i + 1];
    const prev = words[i - 1]?.[0] ?? '';
    const prev2 = words[i - 2]?.[0] ?? '';
    const existing: boolean = POSSESSIVE.has(prev) || (DEFINITE.has(prev) && (PLACE.has(prev2) || (prev2 === 'and' && lastExisting)));
    // "build three microservices", "two services": that many components, unless they are
    // ones already there ("in our two services", "shared by multiple services").
    if (next && HOW_MANY[w] && /s$/.test(next[0]) && (isHead(next[0]) || isComponentWord(next[0]))) {
      const kind = componentKind(next[0]);
      kindsNamed.add(kind);
      const there: boolean = existing || PLACE.has(prev);
      if (!there) for (let k = 1; k <= HOW_MANY[w]!; k++) named.add(`${kind} #${k}`);
      lastExisting = there;
      i += 1;
      continue;
    }
    // A name and a head with only a space between them: "payments service", "backend service".
    if (next && isHead(next[0]) && !NOT_A_NAME.has(w) && text.slice(words[i]!.index! + w.length, next.index) === ' ') {
      const kind = componentKind(next[0]);
      kindsNamed.add(kind);
      if (isComponentWord(w)) kindsNamed.add(componentKind(w));
      if (!existing) named.add(isComponentWord(w) ? componentKind(w) : `${w} ${kind}`);
      lastExisting = existing;
      i += 1;
      // Stacked nouns are still one component: "React frontend app", "Node.js backend service".
      while (words[i + 1] && isHead(words[i + 1]![0]) && text.slice(words[i]!.index! + words[i]![0].length, words[i + 1]!.index) === ' ') {
        kindsNamed.add(componentKind(words[i + 1]![0]));
        i += 1;
      }
      continue;
    }
    // A bare noun names a new component unless it is one already there ("my app", "our backend").
    if (isComponentWord(w)) {
      if (!existing) bare.push(componentKind(w));
      lastExisting = existing;
    }
  }
  return named.size + new Set(bare.filter((k) => !kindsNamed.has(k))).size;
}
