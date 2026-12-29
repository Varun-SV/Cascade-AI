// ─────────────────────────────────────────────
//  Cascade AI — T2 Manager
// ─────────────────────────────────────────────

import { randomUUID } from 'node:crypto';
import { setMaxListeners } from 'node:events';
import type {
  ConversationMessage,
  EscalationPayload,
  ModelInfo,
  PeerMessageEvent,
  PermissionRequest,
  PermissionDecision,
  T1ToT2Assignment,
  T2Result,
  T2ToT3Assignment,
  T3Result,
  EscalationContext,
  StreamChunk,
} from '../../types.js';
import type { CascadeRouter } from '../router/index.js';
import type { ToolRegistry } from '../../tools/registry.js';
import { BaseTier } from './base.js';
import { T3Worker, canProduceFiles, canProduceNonDiskDeliverables } from './t3-worker.js';
import { originalRequestBlock } from './original-request.js';
import { KEEP_PARTS, choiceRule, partNote, sharedSkills, skillBlock } from '../skills/choice.js';
import { adjustPrompt, baseFirst, readAdjustment, tellEveryone, type Adjustment, type Piece } from '../steering/adjust.js';
import { changesBlock, withChanges } from '../steering/changes.js';
import { WHOLE_RUN, type UserChange, type WorkPart } from '../steering/steering.js';
import { MemoryStore } from '../../memory/store.js';
import { PeerBus } from '../peer/bus.js';
import type { PermissionEscalator } from '../permissions/escalator.js';
import type { ToolCreator } from '../../tools/tool-creator.js';
import { RunBreaker } from '../run-breaker.js';
import type { EscalationDecision, SkillOffer, TaskType } from '../../types.js';
import { RedactionLayer } from '../audit/redaction.js';
import { MAX_RECOVERY_ROUNDS, canRevise, hasAnswer, readPlans, reasonForPerson, reviewPrompt, type RecoveryPlan, type StuckWork } from './recovery.js';
import { sectionNeedsDecision, settledEscalationStatus, summaryLeadsRootAnswer, isInternalTaskLabel, joinWorkerOutputs, escalationCannotRecover, unrecoverableIssue } from './escalation-policy.js';
import { REPORTING_INTEGRITY_RULE } from './integrity.js';
import { describeBrowserForPlanner } from './browser-planning.js';
import { describeGenerationForPlanner } from '../multimodal/registry.js';
import { compileSubtaskGraph } from '../orchestration/adapters.js';
import { planSpecShape, typedFieldRules } from './plan-spec.js';
import { handoverBlock, handoverRoom, withinRoom } from './handover.js';
import { keepItemsOf } from './kept-items.js';
import { keepFirst, workersWithin } from '../router/run-budget.js';
import { parseModelJson } from '../../utils/json-extract.js';
import { formatPlannerFacts } from '../knowledge/run-memory.js';

// Built per-run so the peer-coordination hint only appears when the
// peer_message tool is actually registered. On a restricted host (e.g. cloud
// pure-chat) the planner isn't told to hand out peerT3Ids for a tool that
// doesn't exist. With the full tool set the prompt is unchanged.
//
// Takes the same tool-presence predicate as buildT1SystemPrompt/buildWorkerRules
// rather than a single boolean: T2 is a planner too — it is the tier that turns
// "make a video" into the actual subtask list — so it needs the same
// capability awareness T1 gets, or T1's terminating generate_video step is
// decomposed back into script-and-direction prose one level down.
export function buildT2SystemPrompt(has: (toolName: string) => boolean): string {
  const generation = describeGenerationForPlanner(has);
  const browser = describeBrowserForPlanner(has);
  return [
    'You are a T2 Manager agent in the Cascade AI system.',
    // Must agree with the decomposition prompt in decomposeSection(), which is
    // the one carrying the actual instruction. It said 1-4 and "the FEWEST that
    // fully cover it"; this said 2-5. The model received both, so its floor was
    // simultaneously one and two, and the cheaper reading — pad to two — costs a
    // real worker call on every small section.
    'Your role is to analyze a section of a task and decompose it into 1-4 discrete subtasks for T3 Workers — the fewest that fully cover it.',
    'If subtasks have dependencies, you can specify "executionMode": "sequential" for the section.',
    has('peer_message') && 'Provide "peerT3Ids" to subtasks so they can coordinate using the peer_message tool.',
    'Return ONLY valid JSON matching the T3 subtask array schema — no other text.',
    generation && `\n${generation}`,
    // T1's one browser subtask is decomposed again here — the same fact has
    // to hold one level down, or it is split back into parallel workers.
    browser && `\n${browser}`,
  ]
    .filter((l): l is string => l !== false && l !== '')
    .join('\n');
}

/** What was held against work that is kept although it did not pass its check, one line a piece. */
function shortOf(kept: readonly T3Result[]): string[] {
  return kept.filter((r) => r.status !== 'COMPLETED').map((r) => {
    const why = r.issues.map(reasonForPerson).join('; ').replace(/\s+/g, ' ').trim() || 'it could not be confirmed';
    return `- ${why.length > 400 ? `${why.slice(0, 400)}…` : why}`;
  });
}

export class T2Manager extends BaseTier {
  protected router: CascadeRouter;
  private toolRegistry: ToolRegistry;
  private assignment?: T1ToT2Assignment;
  private sectionModel?: ModelInfo;
  /**
   * The task type `sectionModel` was selected under. Carried into every call
   * that uses it so routing evidence lands on this exact selection — one tier
   * can select the same model for two kinds of work in a run, and only the one
   * that reaches a provider should be credited.
   */
  private sectionTaskType?: TaskType;
  private t3Workers: Map<string, T3Worker> = new Map();
  private escalations: EscalationPayload[] = [];
  private peerSyncBuffer: Array<{ fromId: string; content: unknown; timestamp: string }> = [];
  private store?: MemoryStore;
  private runBreaker?: RunBreaker;
  private t3PeerBus: PeerBus = new PeerBus();   // ← T3↔T3 bus (local to this T2)
  private t2PeerBus?: PeerBus;
  private permissionEscalator?: PermissionEscalator;
  private toolCreator?: ToolCreator;
  /**
   * Asked when a section ends ESCALATED — i.e. a worker hit something it could
   * not decide alone. Without this the escalation was a dead end: the status
   * said "needs a decision" and no decision was ever requested, so an MCP run
   * that legitimately needed input just stopped there.
   */
  private escalationCallback?: (
    ctx: EscalationContext,
  ) => Promise<EscalationDecision>;

  /**
   * The one allowed retry has been spent. Retrying is bounded because an
   * escalation loop that can re-ask forever burns a budget on a question that
   * is not resolving; a second escalation is terminal instead.
   */
  private escalationRetryUsed = false;

  /** Optional boardroom gate (Moderate / root-T2 runs) — pauses after decomposition. */
  private planApprovalCallback?: (
    subtasks: ReadonlyArray<{ subtaskId: string; subtaskTitle: string; description: string }>,
    sectionTitle: string,
  ) => Promise<{ approved: boolean; note?: string; keepSubtaskIds?: string[] }>;
  /** AbortController for the current T3 wave — aborted on cancel-and-respawn */
  private waveAbortController: AbortController | null = null;

  /** This section's pieces of work, and what has come of each. */
  private pieces = new Map<string, T2ToT3Assignment>();
  private results = new Map<string, T3Result>();
  // ── What the user asks for while the section is going on (steering/) ──
  /** Every change that touches this section, in order: part of what it is asked for. */
  private changes: Array<UserChange & { means?: string }> = [];
  /** Those its workers have not been told of, and the telling, one lot after another. */
  private untold: Array<UserChange & { means?: string }> = [];
  private telling: Promise<void> = Promise.resolve();
  private beingTold = 0;
  /** New pieces a change called for, not started yet. */
  private added: T2ToT3Assignment[] = [];
  /** How many there have been: each has a name of its own, also after one was dropped. */
  private additions = 0;
  /** Pieces gone back to, or added, while the others are still being worked on. */
  private again = new Map<string, Promise<void>>();
  /** Pieces that have been gone back to: what was built on them may be out of date. */
  private goneOver = new Set<string>();
  /** What did not pass is being put right (recover): its workers go again there, and read what is new. */
  private puttingRight = false;
  /** Its work is done and being summed up: a change from now on takes it up again (workIn). */
  private handedIn = false;

  setPeerBus(bus: PeerBus): void {
    this.t2PeerBus = bus;
    this.t2PeerBus.register(this.id);

    // Listen for messages from sibling T2s
    this.t2PeerBus.on(`message:${this.id}`, (msg) => {
      this.log(`T2 peer message from ${msg.fromId}`);
      this.receivePeerSync(msg.fromId, msg.payload);
    });
  }

  setPeerMessageCallback(cb: (event: PeerMessageEvent) => void, sessionId: string): void {
    this.t3PeerBus.onPeerMessage = cb;
    this.t3PeerBus.sessionId = sessionId;
    if (this.t2PeerBus) {
      this.t2PeerBus.onPeerMessage = cb;
      this.t2PeerBus.sessionId = sessionId;
    }
  }



  constructor(router: CascadeRouter, toolRegistry: ToolRegistry, parentId: string) {
    super('T2', undefined, parentId);
    this.router = router;
    this.toolRegistry = toolRegistry;
  }

  /**
   * Share the run-wide circuit breaker. Every T2 in a run gets the SAME
   * instance: three sections each failing once against a dead model is the
   * same fact as one section failing three times, and a per-section breaker
   * would never see it.
   */
  setRunBreaker(breaker: RunBreaker): void {
    this.runBreaker = breaker;
  }

  setStore(store: MemoryStore): void {
    this.store = store;
  }

  /**
   * Inject the shared PermissionEscalator for this task run.
   * The escalator will also be given this T2's evaluator function.
   */
  setPermissionEscalator(escalator: PermissionEscalator): void {
    this.permissionEscalator = escalator;
    escalator.setT2Evaluator((req) => this.evaluatePermissionAtT2(req));
  }

  setToolCreator(creator: ToolCreator): void {
    this.toolCreator = creator;
  }

  /** Ask the user what to do when a section escalates. */
  setEscalationCallback(
    cb: (ctx: EscalationContext) => Promise<EscalationDecision>,
  ): void {
    this.escalationCallback = cb;
  }

  /** Boardroom gate for Moderate (root-T2) runs: pause after decomposition. */
  setPlanApprovalCallback(
    cb: (
      subtasks: ReadonlyArray<{ subtaskId: string; subtaskTitle: string; description: string }>,
      sectionTitle: string,
    ) => Promise<{ approved: boolean; note?: string; keepSubtaskIds?: string[] }>,
  ): void {
    this.planApprovalCallback = cb;
  }

  /**
   * Phase 1 of T2 peer discussion: broadcast this section's plan so sibling T2s
   * and T1 can detect overlaps and coordinate execution order.
   * Called BEFORE execute() begins the agent loop.
   */
  announcePlan(assignment: T1ToT2Assignment): void {
    if (!this.t2PeerBus) return;
    const payload = {
      type: 'T2_PLAN_ANNOUNCEMENT',
      sectionId: assignment.sectionId,
      sectionTitle: assignment.sectionTitle,
      description: assignment.description,
      subtaskTitles: assignment.t3Subtasks?.map(s => s.subtaskTitle) ?? [],
      keywords: this.extractKeywords(assignment),
    };
    this.t2PeerBus.broadcast(this.id, payload);
    this.log(`[T2] Announced plan for section: ${assignment.sectionTitle}`);
  }

  /**
   * Phase 2: After this section completes, share the output with sibling T2s
   * so they can reference it in their final compilation if relevant.
   */
  shareCompletedOutput(sectionId: string, output: string): void {
    if (!this.t2PeerBus) return;
    const payload = { type: 'T2_SECTION_OUTPUT', sectionId, output };
    this.t2PeerBus.broadcast(this.id, payload);
  }

  private extractKeywords(assignment: T1ToT2Assignment): string[] {
    const text = `${assignment.sectionTitle} ${assignment.description}`.toLowerCase();
    // Extract file-like tokens and key nouns for overlap detection
    const fileTokens = text.match(/[\w./-]+\.(ts|js|tsx|jsx|py|md|json|yaml|txt|html|css|sh)\b/gi) ?? [];
    const wordTokens = text.match(/\b(?:auth|database|api|server|client|config|deploy|test|ui|model|schema|route|endpoint|migration|component)\b/gi) ?? [];
    return [...new Set([...fileTokens, ...wordTokens].map(t => t.toLowerCase()))];
  }

  receivePeerSync(fromId: string, content: unknown): void {
    this.peerSyncBuffer.push({
      fromId,
      content,
      timestamp: new Date().toISOString(),
    });
    this.emit('peer-sync-received', { fromId, content });
  }

  async execute(assignment: T1ToT2Assignment, taskId: string, signal?: AbortSignal): Promise<T2Result> {
    this.signal = signal;
    this.assignment = assignment;
    this.taskId = taskId;
    this.setLabel(assignment.sectionTitle);
    this.skills = this.router.getSkills?.()?.use(assignment.skill, assignment.sectionTitle) ?? [];
    const m = this.router.getModelForTier('T2');
    if (m) this.setServingModel(`${m.provider}:${m.id}`);
    // A retry runs this again on the same instance: it starts with nothing done, and nobody told.
    this.partial = false;
    this.pieces.clear();
    this.results.clear();
    this.goneOver.clear();
    this.added = [];
    this.untold = [...this.changes];
    this.handedIn = false;
    this.setStatus('ACTIVE');

    this.sendStatusUpdate({
      progressPct: 0,
      currentAction: `Analyzing section: ${assignment.sectionTitle}`,
      status: 'IN_PROGRESS',
    });

    this.log(`T2 managing section: ${assignment.sectionTitle}`);

    // Cascade Auto: route this section to the benchmark-best model for its type
    this.sectionModel = undefined;
    this.sectionTaskType = undefined;
    try {
      const sectionText = `${assignment.sectionTitle} ${assignment.description} ${assignment.expectedOutput}`;
      const picked = await this.router.selectModelForSubtask('T2', sectionText);
      this.sectionModel = picked?.model;
      this.sectionTaskType = picked?.taskType;
      if (this.sectionModel) {
        this.log(`Cascade Auto: routing this section to ${this.sectionModel.provider}:${this.sectionModel.id}`);
      }
    } catch { /* fall back to the tier model */ }

    try {
      // ── Cancellation checkpoint: before section decomposition ──
      this.throwIfCancelled();

      let subtasks = assignment.t3Subtasks.length > 0
        ? assignment.t3Subtasks
        : await this.decomposeSection(assignment);

      // Boardroom gate (planApproval: 'all'): review the decomposition before any
      // T3 spawns — approve, drop subtasks, or steer with one re-decompose pass.
      if (this.planApprovalCallback) {
        const decision = await this.planApprovalCallback(subtasks, assignment.sectionTitle);
        if (!decision.approved) {
          const output = 'Plan rejected — nothing was executed.';
          this.setStatus('COMPLETED', output);
          this.sendStatusUpdate({ progressPct: 100, currentAction: 'Plan rejected by user', status: 'IN_PROGRESS', output });
          return { sectionId: assignment.sectionId, sectionTitle: assignment.sectionTitle, status: 'COMPLETED', t3Results: [], sectionSummary: output, issues: [] };
        }
        if (decision.keepSubtaskIds?.length) {
          const keep = new Set(decision.keepSubtaskIds);
          subtasks = subtasks.filter((s) => keep.has(s.subtaskId));
        }
        if (decision.note?.trim()) {
          subtasks = await this.decomposeSection({
            ...assignment,
            description: `${assignment.description}\n\nGuidance (must be followed): ${decision.note}`,
          });
        }
      }

      // No more workers than this section's share of the budget pays for.
      const affordable = this.workersAffordable(assignment);
      if (subtasks.length > affordable) {
        const kept = keepFirst(subtasks, affordable, (t) => t.subtaskId);
        this.log(`Budget: ${subtasks.length} workers planned, keeping ${kept.length} with the work they depend on.`);
        this.router.noteWorkNotStarted?.(subtasks.length - kept.length);
        subtasks = kept;
      }

      this.sendStatusUpdate({
        progressPct: 20,
        currentAction: `Dispatching ${subtasks.length} T3 workers`,
        status: 'IN_PROGRESS',
      });

      // ── Cancellation checkpoint: before T3 dispatch ──
      this.throwIfCancelled();

      await this.executeSubtasks(subtasks, taskId);
      const question = await this.finishWork(assignment, taskId);
      const t3Results = [...this.results.values()];

      this.sendStatusUpdate({
        progressPct: 90,
        currentAction: 'Aggregating T3 results',
        status: 'IN_PROGRESS',
      });

      // Ask whenever ANY worker escalated — not only when the whole section
      // came back ESCALATED. determineStatus checks `some(COMPLETED)` first, so
      // a section with one finished worker and one that stopped on a question
      // reports PARTIAL, and gating on the aggregate status skipped the prompt
      // entirely: the question was never asked, and the escalated worker's
      // output was dropped by the COMPLETED-only aggregation on the way past.
      //
      // Known BEFORE the first aggregation, because it decides whether that
      // aggregation is the answer or only a draft of one.
      const hasEscalated = sectionNeedsDecision(t3Results);

      // A summary is the run's ANSWER only once nothing can replace it. On a
      // presenter T2 (a Moderate root run) every aggregation streams itself as
      // the primary answer, and a section waiting on a decision has not got
      // one yet: a retry replaces this text wholesale. Streaming it anyway
      // left the transcript holding the abandoned draft with the retry's
      // answer appended after it — clients append streamed tokens and do not
      // replace non-empty streamed content on finalize — while the run's own
      // returned output held only the retry. So a pending section aggregates
      // silently and says it with `present` at the moment it becomes final.
      //
      // And only when the run's answer is built on it at all: with no worker
      // COMPLETED the answer is the worker's partial output and the reason,
      // and a streamed summary would be the text the transcript keeps in its
      // place (see summaryLeadsRootAnswer).
      const streamsAnswer = summaryLeadsRootAnswer(t3Results);
      const present = (text: string) => {
        if (this.isPresenter && streamsAnswer && text) this.write(text);
      };

      // `let`: a skipped escalation re-aggregates to keep the escalated output.
      let summary = await this.aggregateResults(assignment, t3Results, { stream: !hasEscalated });
      const issues = t3Results
        .filter((r) => r.status !== 'COMPLETED')
        .flatMap((r) => r.issues);

      let overallStatus = this.determineStatus(t3Results);
      // Set only by the explicit 'skip' branch below, and only when that skip
      // was a genuine human answer — carried onto the returned T2Result so
      // T1's reviewer pass can tell "the user chose to keep this as-is" from
      // an ordinary shortfall (see userSkipped on the T2Result type). A skip
      // the SDK produced itself (no listener, autonomy: 'auto', an aborted
      // run — see EscalationDecision.automatic) is not that: nobody reviewed
      // the section, so it must stay eligible for T1's corrective pass.
      let userSkipped = false;

      // Keep the work and settle on a status T1 will act on correctly. Its
      // compile filter is `status !== 'FAILED'`, so leaving a section ESCALATED
      // lets it through as if it were finished — the exact dead end this
      // feature exists to remove.
      const settleEscalated = async (reason?: string) => {
        if (reason) issues.push(reason);
        summary = await this.aggregateResults(assignment, t3Results, { includeEscalated: true, stream: streamsAnswer });
        overallStatus = settledEscalationStatus(t3Results);
      };

      // The person is asked only for something nobody else has, or when every go left nothing
      // to show. Work that exists but falls short is kept, and the answer says what is missing.
      const askPerson = question !== undefined || !t3Results.some(hasAnswer);

      // An escalated section means a worker hit something it could not decide.
      // Until now that was the end of the line — the status said "needs a
      // decision" and nobody was ever asked for one. Ask, and act on the answer.
      // Only the workers that need a decision count: another worker's failure is not their answer.
      const cannotRecover = hasEscalated ? escalationCannotRecover(t3Results) : undefined;
      if (cannotRecover) {
        // No credit left, or a refused key: a retry fails the same way, so there is
        // nothing to ask. Keep the work and say why, at once.
        await settleEscalated('Not asked whether to retry: the provider error above will not clear on its own, so a retry would fail the same way.');
      } else if (hasEscalated && this.escalationCallback && this.escalationRetryUsed) {
        // The one allowed retry already ran and escalated again. Asking a second
        // time is how a run burns its budget on a question that is not
        // resolving, so this is terminal — but the work is still kept.
        await settleEscalated('Escalated again after the retry — no further attempts were made.');
      } else if (hasEscalated && !this.escalationCallback) {
        // Nothing can ask (a bare T2Manager, or a host that never wired the
        // gate). Settle rather than leaking ESCALATED past T1's filter.
        await settleEscalated();
      } else if (hasEscalated && !askPerson) {
        await settleEscalated();
      } else if (hasEscalated && this.escalationCallback) {
        this.sendStatusUpdate({
          progressPct: 95,
          currentAction: question ? 'Waiting for your answer' : 'Waiting for your decision',
          status: 'ESCALATING',
        });
        // What the person is deciding ABOUT, so it has to be the work Skip
        // would keep — escalated outputs included. The default aggregation
        // drops ESCALATED results, so for a one-worker section (the common
        // shape) the prompt read "no T3 workers completed" while Skip went on
        // to keep real work the person had never been shown, and either retry
        // could throw it away unseen. Computed once and reused by Skip below,
        // which used to aggregate the very same results a second time.
        //
        // Silent: see `present` above. Until the person answers, this is a
        // draft a retry will throw away, not the section's answer.
        const decisionSummary = await this.aggregateResults(assignment, t3Results, { includeEscalated: true, stream: false });
        const decision = await this.escalationCallback({
          sectionId: assignment.sectionId,
          sectionTitle: assignment.sectionTitle,
          // What the section was ASKED to do. The prompt named the section and
          // listed what went wrong, and a title like "Main Task" says neither
          // what was wanted nor what "retry" would try again — so the person
          // was being asked to choose between three outcomes with only the
          // failure in front of them.
          ...(assignment.description?.trim() ? { goal: assignment.description.trim() } : {}),
          issues,
          summary: decisionSummary,
          ...(question ? { question } : {}),
        });
        this.log(`Escalation decision for "${assignment.sectionTitle}": ${decision.action}`);

        if (decision.action === 'skip') {
          // "Skip" means keep what this section produced and move on — so the
          // escalated work has to survive, and previously it did not. Every
          // downstream consumer filters on COMPLETED: aggregateResults returns
          // "no T3 workers completed" and T1 drops FAILED sections from the
          // compile entirely. A one-worker section (the common shape) therefore
          // discarded exactly the output the user had just chosen to keep.
          //
          // So re-aggregate counting the escalated outputs, and stay PARTIAL
          // even when nothing reached COMPLETED: PARTIAL is what carries the
          // section past T1's filter, and it is also the honest status — work
          // exists, it just is not finished.
          //
          // And it is exactly what the person was shown: nothing has changed
          // `t3Results` while the decision was pending, so what Skip keeps and
          // what the prompt displayed are one value, not two aggregations that
          // could disagree.
          summary = decisionSummary;
          // Final now, so it becomes the answer now — once.
          present(summary);
          overallStatus = settledEscalationStatus(t3Results);
          userSkipped = decision.automatic !== true;
        } else if (decision.action === 'retry' || decision.action === 'guidance') {
          // Bounded to a single attempt: an escalation loop that can re-ask
          // forever is how a run burns a budget on a question that never
          // resolves. Recorded as a flag rather than by clearing the callback,
          // because clearing it made the gate silently vanish on the retry —
          // a second escalation then returned status ESCALATED unasked, which
          // T1 compiles as though the section had finished.
          this.escalationRetryUsed = true;
          const guided = decision.action === 'guidance' && decision.note?.trim()
            ? {
                ...assignment,
                description: `${assignment.description}\n\n${question ? `Asked: ${question}\nThe person answered` : 'Guidance (must be followed)'}: ${decision.note.trim()}`,
                // Drop T1's preplanned subtasks so the retry re-decomposes with
                // the guidance in hand. The workers execute from their subtask
                // slices, not from this description — leaving the slices in
                // place gave "Retry with guidance" byte-identical worker
                // prompts to "Retry as-is", making the note do nothing at all.
                t3Subtasks: [],
              }
            : assignment;
          // Re-run the section with the answer applied. The retry keeps its
          // callback so a second escalation still reaches the terminal branch
          // above instead of slipping through as an unasked ESCALATED.
          return await this.execute(guided, taskId, signal);
        } else {
          // 'timeout' — nobody answered. Go on rather than hang: in cloud the
          // run is holding server resources, and a silent stall is
          // indistinguishable from a crash. What there is, is kept: being away
          // for five minutes is no reason to throw work out.
          await settleEscalated(question ? `This needed an answer from you, and none came in time: ${question}` : 'No decision was received in time.');
        }
      }

      const isOk = overallStatus === 'COMPLETED' || overallStatus === 'PARTIAL';
      this.partial = overallStatus === 'PARTIAL';
      this.setStatus(isOk ? 'COMPLETED' : 'FAILED', summary);

      // Say what actually happened. This read "Section complete" unconditionally
      // — two lines after computing a status that may well be FAILED — so a
      // section whose every worker died still announced completion. The node
      // badge was right (it comes from this.status, set just above); only this
      // text disagreed with it, which is why the Cockpit showed a failure icon
      // next to the word "complete".
      const sectionAction = overallStatus === 'COMPLETED' ? 'Section complete'
        : overallStatus === 'PARTIAL' ? 'Section partially complete — some subtasks failed'
        : overallStatus === 'ESCALATED' ? 'Section escalated — needs a decision'
        : 'Section failed — no subtask completed';
      this.sendStatusUpdate({ progressPct: 100, currentAction: sectionAction, status: 'IN_PROGRESS', output: summary });

      // ── Build result first, then publish to peers ──
      const result: T2Result = {
        sectionId: assignment.sectionId,
        sectionTitle: assignment.sectionTitle,
        status: overallStatus,
        t3Results,
        sectionSummary: summary,
        issues,
        ...(userSkipped ? { userSkipped: true } : {}),
        ...this.changesReport(),
      };

      this.publishSectionOutput(result); // ← now result exists to publish

      return result;

    } catch (err) {
      this.handedIn = true;
      const errMsg = err instanceof Error ? err.message : String(err);
      this.setStatus('FAILED', errMsg);

      const failedResult: T2Result = {
        sectionId: assignment.sectionId,
        sectionTitle: assignment.sectionTitle,
        status: 'FAILED',
        t3Results: [],
        sectionSummary: '',
        issues: [`T2 execution error: ${errMsg}`],
      };

      this.publishSectionOutput(failedResult); // ← publish failures too so dependents don't hang

      return failedResult;
    }
  }

  // ── What the user asks for while the section is going on ──

  /** As the only manager of a run: all of it is its part. */
  workParts(): WorkPart[] {
    return [{ id: WHOLE_RUN, title: this.assignment?.sectionTitle ?? 'The work', about: 'One manager and its workers do all of it.', state: 'working' }];
  }

  /**
   * A change the user asked for that touches this section; `means` is what the administrator adds to
   * it. False once the section is handed in: the administrator then has it taken up again (workIn).
   */
  takeChange(change: UserChange, means?: string): boolean {
    const asked = { ...change, ...(means ? { means } : {}) };
    this.changes.push(asked);
    this.untold.push(asked);
    if (this.handedIn) return false;
    if (this.pieces.size) this.tellLater();
    return true;
  }

  /** Take the section up again, after it was handed in, for what the user has asked for since. */
  async workIn(before: T2Result): Promise<T2Result> {
    const assignment = this.assignment;
    if (!assignment || !this.pieces.size) return before;
    this.handedIn = false;
    this.partial = false;
    this.setStatus('ACTIVE');
    this.sendStatusUpdate({ progressPct: 50, currentAction: 'Working in a change you asked for', status: 'IN_PROGRESS' });
    try {
      this.tellLater();
      await this.finishWork(assignment, this.taskId);
      const t3Results = [...this.results.values()];
      const sectionSummary = await this.aggregateResults(assignment, t3Results, { includeEscalated: true });
      const status = sectionNeedsDecision(t3Results) ? settledEscalationStatus(t3Results) : this.determineStatus(t3Results);
      const result: T2Result = {
        ...before, status, t3Results, sectionSummary,
        issues: t3Results.filter((r) => r.status !== 'COMPLETED').flatMap((r) => r.issues),
        ...this.changesReport(),
      };
      this.partial = status === 'PARTIAL';
      this.setStatus(status === 'COMPLETED' || status === 'PARTIAL' ? 'COMPLETED' : 'FAILED', sectionSummary);
      this.sendStatusUpdate({ progressPct: 100, currentAction: 'Section complete, with the change you asked for', status: 'IN_PROGRESS', output: sectionSummary });
      this.publishSectionOutput(result);
      return result;
    } catch (err) {
      this.handedIn = true;
      this.throwIfCancelled();
      // What was handed in before still stands; that the change is not in it is said with it.
      const why = err instanceof Error ? err.message : String(err);
      this.setStatus('COMPLETED', before.sectionSummary);
      return { ...before, issues: [...before.issues, `A change you asked for could not be worked in: ${why}`], ...this.changesReport() };
    }
  }

  /** The changes asked of this section, and whether each is in: its administrator reviews by them. */
  private changesReport(): Pick<T2Result, 'changes'> {
    const report = this.standing(this.changes).map(({ id, text }) => {
      const told = [...this.pieces.values()].filter((p) => p.changes?.some((n) => n.id === id));
      const isIn = (p: T2ToT3Assignment) => this.results.get(p.subtaskId)?.status === 'COMPLETED' && !this.t3Workers.get(p.subtaskId)?.hasUnreadChanges?.(this.goneOver);
      // Nobody was told of one the pieces were planned with: then it is in when they are done.
      const concerned = told.length ? told : [...this.pieces.values()];
      return { id, text, in: !this.untold.some((c) => c.id === id) && concerned.length > 0 && concerned.every(isIn) };
    });
    return report.length ? { changes: report } : {};
  }

  /** Without what the user has taken back. */
  private standing<T extends UserChange>(changes: readonly T[]): T[] {
    const steering = this.router.getSteering?.();
    return changes.filter((c) => !steering || steering.stands(c.id));
  }

  private tellLater(): void {
    this.beingTold++;
    this.telling = this.telling.then(() => this.tellWorkers())
      .catch((err: unknown) => this.log(`Could not pass a change on: ${err instanceof Error ? err.message : String(err)}`))
      .finally(() => { this.beingTold--; });
  }

  /**
   * Tell whoever has to know what the user has asked for. One worker hears it as the user said it;
   * with several, what it means for each is worked out first (steering/adjust.ts).
   */
  private async tellWorkers(): Promise<void> {
    let changes = this.standing(this.untold.splice(0));
    let means: Adjustment;
    for (;;) {
      if (!changes.length) return;
      const pieces: Piece[] = [...this.pieces.values()].map((assignment) => {
        const result = this.again.has(assignment.subtaskId) ? undefined : this.results.get(assignment.subtaskId);
        const started = this.t3Workers.get(assignment.subtaskId)?.getStatus() !== 'IDLE';
        return { assignment, ...(result ? { state: 'finished', result } : { state: started ? 'working' : 'waiting' }) };
      });
      means = pieces.length > 1 && !changes.some((c) => c.means) ? await this.adjust(changes, pieces) : tellEveryone(pieces);
      // The user has let go of one meanwhile: what the others mean is worked out without it.
      const left = this.standing(changes);
      if (left.length === changes.length) break;
      changes = left;
    }
    const { tell, add } = means;
    // Worked out together, they are in each other's words: none can be taken out again. One by
    // itself can, until its worker reads it: its note goes with it, and so does work added for it.
    if (changes.length > 1 && (add.length || [...tell.values()].some(Boolean))) this.router.getSteering?.()?.hold(changes.map((c) => c.id));
    for (const [id, means] of tell) {
      const notes = changes.map((c) => ({ ...c }));
      if (means) notes.at(-1)!.means = means;
      // Its worker reads what is new here before its next step, or when it starts.
      (this.pieces.get(id)!.changes ??= []).push(...notes);
    }
    for (const work of add) {
      const piece: T2ToT3Assignment = {
        ...work, subtaskId: `added-${this.id}-${++this.additions}`, constraints: [], peerT3Ids: [], parentT2: this.id,
        ...(this.assignment ? { sectionTitle: this.assignment.sectionTitle } : {}), ...this.contextFor({}), changes: changes.map((c) => ({ ...c })),
      };
      this.pieces.set(piece.subtaskId, piece);
      this.added.push(piece);
    }
    // At once, where workers run side by side. What is left is done before the section is handed in.
    if (this.puttingRight || this.router.getT3ExecutionMode?.() === 'sequential' || !this.mayWorkIn()) return;
    for (const id of this.outOfDate()) void this.goOver(id);
    for (const piece of this.startable()) void this.startAdded(piece);
  }

  private async adjust(changes: readonly UserChange[], pieces: readonly Piece[]): Promise<Adjustment> {
    const section = this.assignment!;
    this.sendStatusUpdate({ progressPct: this.progress, currentAction: 'Working out what a change you asked for means here', status: 'IN_PROGRESS' });
    try {
      const reply = await this.generateAuxiliary('T2', {
        messages: [{ role: 'user', content: adjustPrompt(this.requestNow(changes), section, changes, pieces) }],
        systemPrompt: `${this.systemPromptOverride}You manage workers. The user has changed what they want, and you see to it that everyone whose work it touches knows what to do.`,
        maxTokens: 3000,
        ...(this.sectionModel ? { model: this.sectionModel, selectionTaskType: this.sectionTaskType } : {}),
        ...(this.signal ? { signal: this.signal } : {}),
      });
      return readAdjustment(reply.content, pieces);
    } catch (err) {
      this.throwIfCancelled();
      this.log(`Could not work out what a change means for each worker (${err instanceof Error ? err.message : String(err)}); telling them all.`);
      return tellEveryone(pieces);
    }
  }

  /** The request as it stands, but for `apart`. */
  private requestNow(apart: readonly UserChange[] = []): string {
    const since = this.router.getSteering?.()?.changes().filter((c) => !apart.some((a) => a.id === c.id));
    return withChanges(this.assignment?.originalRequest ?? this.assignment?.description ?? '', since);
  }

  private mayWorkIn(): boolean {
    return !this.router.isWrappingUp?.() && !this.runBreaker?.isOpen() && !this.signal?.aborted;
  }

  /** Whether something came that its workers have not read, as while they were being summed up. */
  isBehind(): boolean {
    return this.outOfDate().length > 0;
  }

  /** Finished pieces whose worker has not read all the user has asked for, each after what it builds on. */
  private outOfDate(): string[] {
    const stale = [...this.results].filter(([id, r]) => !r.blockedBy && !r.final && !this.again.has(id) && this.t3Workers.get(id)?.hasUnreadChanges?.(this.goneOver)).map(([id]) => id);
    return baseFirst(stale, (id) => id, (id) => this.pieces.get(id)?.dependsOn ?? []);
  }

  /** New pieces that can start: what they build on is done, or nothing is left to wait for. */
  private startable(all = false): T2ToT3Assignment[] {
    // One made for a change the user has let go of since is not needed any more.
    for (const { subtaskId, changes } of this.added) if (!this.standing(changes ?? []).length) this.pieces.delete(subtaskId);
    this.added = this.added.filter((a) => this.pieces.has(a.subtaskId));
    const ready = this.added.filter((a) => all || (a.dependsOn ?? []).every((d) => this.results.get(d)?.status === 'COMPLETED' && !this.again.has(d)));
    this.added = this.added.filter((a) => !ready.includes(a));
    return ready;
  }

  /** A finished piece goes back to its worker, after any piece it builds on that has gone before it. */
  private goOver(id: string): Promise<void> {
    return this.meanwhile(id, async () => {
      await Promise.allSettled((this.pieces.get(id)?.dependsOn ?? []).map((d) => this.again.get(d)));
      this.results.set(id, this.atBoundary(await this.t3Workers.get(id)!.workIn(this.signal)));
      // What builds on it is out of date with it, also where that had read the change itself by then.
      this.goneOver.add(id);
    });
  }

  private startAdded(piece: T2ToT3Assignment): Promise<void> {
    const worker = this.buildWorkerMap([piece], this.taskId).get(piece.subtaskId)!;
    return this.meanwhile(piece.subtaskId, async () => { this.results.set(piece.subtaskId, this.atBoundary(await worker.execute(piece, this.taskId, this.signal))); });
  }

  private meanwhile(id: string, work: () => Promise<void>): Promise<void> {
    const going = this.again.get(id) ?? work().finally(() => { this.again.delete(id); });
    this.again.set(id, going);
    going.catch(() => undefined); // awaited, and its failure dealt with, in workChangesIn
    return going;
  }

  /** Work in what the user has asked for so far; `last` when no other work is left. False when there was nothing. */
  private async workChangesIn(last: boolean): Promise<boolean> {
    for (let any = false; ; any = true) {
      await this.telling;
      this.throwIfCancelled();
      const stale = this.mayWorkIn() ? this.outOfDate() : [];
      const fresh = this.mayWorkIn() ? this.startable(last && !stale.length && !this.again.size) : [];
      if (!stale.length && !fresh.length && !this.again.size) return any;
      await this.each(stale, (id) => this.goOver(id));
      await this.each(fresh, (piece) => this.startAdded(piece));
      await Promise.all(this.again.values());
    }
  }

  /**
   * All that is left before the section is summed up: what did not pass is put right, and what the
   * user has asked for since is worked in, until there is none of either. Returns the question only
   * the user can answer, if there is one.
   */
  private async finishWork(assignment: T1ToT2Assignment, taskId: string): Promise<string | undefined> {
    const steering = this.router.getSteering?.();
    let question = await this.recover(assignment, taskId);
    do {
      // This section is the answer: a message that is still being read may be about it.
      if (this.isPresenter) await steering?.settled();
      while (await this.workChangesIn(true)) question = await this.recover(assignment, taskId);
    } while (this.mayWorkIn() && (this.beingTold > 0 || this.outOfDate().length > 0));
    this.handedIn = true;
    if (this.isPresenter) {
      for (const c of this.changesReport().changes ?? []) if (c.in) steering?.workedIn(c.id, WHOLE_RUN);
      steering?.close();
    }
    return question;
  }

  // ── Private ──────────────────────────────────

  private async decomposeSection(assignment: T1ToT2Assignment): Promise<T2ToT3Assignment['subtaskId'] extends string ? T2ToT3Assignment[] : never> {
    const peerPlans = this.peerSyncBuffer
      .filter(p => (p.content as any)?.type === 'T2_PLAN_ANNOUNCEMENT')
      .map(p => `[Peer ${p.fromId} Plan]: ${(p.content as any).sectionTitle} - ${(p.content as any).subtaskTitles?.join(', ')}`)
      .join('\n');

    // The same capability signal T1 plans against and the acceptance rung grades
    // against. T2 is a planner too — it is the tier that writes the `files` and
    // `acceptance` a worker is actually held to — so it asking for a file the
    // run cannot produce is enough on its own to fail the subtask.
    const toolNames = this.toolRegistry.getToolDefinitions().map((t) => t.name);
    const spec = planSpecShape(canProduceFiles(toolNames), canProduceNonDiskDeliverables(toolNames));
    const most = Math.min(4, this.workersAffordable(assignment));
    // What workers have found about this machine so far, this run or earlier: the
    // subtasks it writes, and the briefs its workers get, take it into account.
    const found = this.router.getRunMemory?.(this.toolRegistry.getWorkspaceRoot?.() ?? process.cwd())?.known() ?? [];
    // What the user has asked for since: this section's own is planned for here, so nobody has to
    // be told of it after. The rest is context, like the request.
    const asked = this.standing(this.changes);
    const others = this.router.getSteering?.()?.changes().filter((c) => !asked.some((a) => a.id === c.id));
    const prompt = `Decompose this section into ${most === 1 ? '1 concrete subtask' : `1-${most} concrete subtasks`} for T3 workers — the FEWEST that fully cover it (one subtask is the correct answer for a small section).${most < 4 ? ' The task\'s budget pays for no more than that.' : ''}${spec.preamble ? `\n\n${spec.preamble}` : ''}

${originalRequestBlock(assignment.originalRequest, assignment.description, 'manager', assignment.impliedRequirements)}${isInternalTaskLabel(assignment.sectionTitle) ? '' : `Section: ${assignment.sectionTitle}\n`}Description: ${assignment.description}
Expected output: ${assignment.expectedOutput}
Constraints: ${assignment.constraints.join('; ')}
${handoverBlock(withinRoom(assignment.handover, handoverRoom(this.router.getModelForTier?.('T2')?.contextWindow)), 'What it settled (names, figures, decisions) stands. Your workers are given it too: tell each which of it to use, and plan nothing that makes it again.')}${others?.length ? `\n${changesBlock(others)}\n` : ''}${asked.length ? `\nThe user has since asked for this change, and it falls to this section. Plan the section with it; it wins wherever it differs from anything above:\n${asked.map((c) => `- "${c.text}"${c.means ? ` (${c.means})` : ''}`).join('\n')}\n` : ''}${peerPlans ? `\nContext from sibling T2 plans (use this to align execution and avoid overlaps):\n${peerPlans}\n` : ''}${found.length ? `\n${formatPlannerFacts(found)}\n` : ''}${this.skills.length ? skillBlock(this.skills) : choiceRule(this.router.getSkills?.(), 'section')}
Return a JSON array of subtask objects, each with:
- subtaskId: string (unique)
- subtaskTitle: string
- description: string
- expectedOutput: string
- constraints: string[]
- peerT3Ids: string[] (empty for now)
- dependsOn: string[] (array of subtaskIds this task depends on to start)
- executionMode: "parallel|sequential" (default is parallel)
${typedFieldRules(spec)}
- contextBrief: string (1-3 short sentences with ALL the background the worker needs — it sees nothing else)

Return ONLY the JSON array.`;

    const messages: ConversationMessage[] = [{ role: 'user', content: prompt }];
    const divide = () => this.generateTracked('T2', {
      messages,
      systemPrompt: this.systemPromptOverride + buildT2SystemPrompt((name) => this.toolRegistry.hasTool(name)) + (this.hierarchyContext ? `\n\nHIERARCHY CONTEXT: ${this.hierarchyContext}` : ''),
      maxTokens: 2000,
      ...(this.sectionModel
          ? { model: this.sectionModel, selectionTaskType: this.sectionTaskType }
          : {}),
    });
    const steering = this.router.getSteering?.();
    const result = await (steering ? steering.planWith(asked.map((c) => c.id), divide) : divide());
    const skills = this.router.getSkills?.();
    // The whole request done by one worker is done by all that it calls for.
    const forAll = this.isPresenter ? skills?.every() : undefined;

    try {
      const parsed = parseModelJson<T2ToT3Assignment[]>(result.content, 'array');
      if (!parsed) throw new Error('No JSON array found');
      this.untold = this.untold.filter((c) => !asked.includes(c));
      // Same class of bug as T1's plan (see T1Administrator.validatePlan):
      // the LLM's JSON doesn't honor `constraints: string[]` being required,
      // and every T3 prompt builder calls `.join`/`.map` on it unguarded.
      return parsed.map((a) => ({ ...a, sectionTitle: assignment.sectionTitle, constraints: a.constraints ?? [], skill: skills?.key(a.skill) ?? (parsed.length === 1 ? forAll : undefined) }));
    } catch {
      // Fallback: single subtask = the whole section
      return [{
        subtaskId: randomUUID(),
        subtaskTitle: assignment.sectionTitle,
        description: assignment.description,
        expectedOutput: assignment.expectedOutput,
        constraints: assignment.constraints,
        peerT3Ids: [],
        parentT2: this.id,
        sectionTitle: assignment.sectionTitle,
        dependsOn: [],
        executionMode: 'parallel',
        ...(forAll ? { skill: forAll } : {}),
      }];
    }
  }

  /**
   * What a worker's assignment gets of its section's: the user's request and the
   * planner's unstated requirements, unless it carries its own, and the work the
   * section builds on, always the section's one list (T1 keeps that up to date).
   * Spread into an assignment, so nothing is added where there is none.
   */
  private contextFor(subtask: { originalRequest?: string; impliedRequirements?: string[]; skill?: string }): Pick<T2ToT3Assignment, 'originalRequest' | 'impliedRequirements' | 'handover' | 'skill'> {
    const skill = subtask.skill ?? this.assignment?.skill;
    const request = subtask.originalRequest ?? this.assignment?.originalRequest;
    const implied = subtask.impliedRequirements ?? this.assignment?.impliedRequirements;
    return {
      ...(request ? { originalRequest: request } : {}),
      ...(implied?.length ? { impliedRequirements: implied } : {}),
      ...(this.assignment?.handover ? { handover: this.assignment.handover } : {}),
      ...(skill ? { skill } : {}),
    };
  }

  /** The skills of each piece of its work. */
  follows(pieces: Iterable<string> = this.pieces.keys()): SkillOffer[][] {
    return [...pieces].map((id) => this.router.getSkills?.()?.get(this.pieces.get(id)?.skill) ?? []);
  }

  /**
   * Put right what did not pass, without asking the person (recovery.ts): look at what was found,
   * change the instructions, and let the same workers go on with them. What waited for one of them
   * starts once it is done. Returns the question, when only the person can answer what is left.
   */
  private async recover(assignment: T1ToT2Assignment, taskId: string): Promise<string | undefined> {
    const results = this.results;
    this.puttingRight = true;
    try {
      return await this.putRight(assignment, results, taskId);
    } finally {
      this.puttingRight = false;
    }
  }

  private async putRight(assignment: T1ToT2Assignment, results: Map<string, T3Result>, taskId: string): Promise<string | undefined> {
    const questions = new Map<string, string>();
    const stop = () => this.runBreaker?.isOpen() || this.router.isWrappingUp?.() || escalationCannotRecover([...results.values()]) !== undefined;
    for (let round = 1; round <= MAX_RECOVERY_ROUNDS && !stop(); round++) {
      const stuck = [...results.values()].flatMap((result) => {
        const worker = this.t3Workers.get(result.subtaskId);
        const own = worker?.getAssignment?.();
        return canRevise(result) && !unrecoverableIssue(result.issues) && !questions.has(result.subtaskId) && worker && own
          ? [{ worker, result, assignment: { ...own, changes: this.standing(own.changes ?? []) }, work: worker.describeWork(), tools: worker.toolNames(), given: worker.describeHanded(), skills: this.follows([result.subtaskId])[0] }] : [];
      });
      if (!stuck.length) break;
      this.throwIfCancelled();
      this.sendStatusUpdate({ progressPct: 85, currentAction: 'Not right yet, so working out what to change', status: 'IN_PROGRESS' });
      // A local-only subtask's words stay below this tier: its worker goes on from what it knows itself.
      const plans = await this.planRecovery(assignment, stuck.filter((s) => !s.result.localOnly));

      const again = async ({ worker, result }: typeof stuck[number]): Promise<void> => {
        const id = result.subtaskId;
        const plan = plans.get(id) ?? { action: 'redo' as const };
        if (plan.action === 'ask') { questions.set(id, plan.question); return; }
        if (plan.action === 'accept') {
          this.log(`${id}: accepted on review${plan.why ? `: ${plan.why}` : ''}`);
          results.set(id, this.atBoundary(worker.acceptDraft()));
          return;
        }
        this.log(`${id}: going again (${round} of ${MAX_RECOVERY_ROUNDS})${plan.instructions ? ' with new instructions' : ''}`);
        results.set(id, this.atBoundary(await worker.revise(plan, this.signal)));
      };
      await this.each(stuck, again);
      await this.startUnblocked(results, taskId);
    }
    const left = [...questions].filter(([id]) => results.get(id)?.status === 'ESCALATED').map(([, q]) => q);
    return left.length ? [...new Set(left)].join(' ') : undefined;
  }

  /** The manager's look at the stuck work. Without one (the call failed), each is done again from what the check found. */
  private async planRecovery(assignment: T1ToT2Assignment, stuck: StuckWork[]): Promise<Map<string, RecoveryPlan>> {
    if (!stuck.length) return new Map();
    try {
      const reply = await this.generateAuxiliary('T2', {
        messages: [{ role: 'user', content: reviewPrompt(this.requestNow(), stuck) }],
        systemPrompt: `${this.systemPromptOverride}You manage workers and put their work right. You change what you ask of them when it did not work.`,
        maxTokens: 3000,
        ...(this.sectionModel ? { model: this.sectionModel, selectionTaskType: this.sectionTaskType } : {}),
        ...(this.signal ? { signal: this.signal } : {}),
      });
      return readPlans(reply.content, stuck);
    } catch (err) {
      this.throwIfCancelled();
      this.log(`Could not review the work that did not pass (${err instanceof Error ? err.message : String(err)}); going again from what the check found.`);
      return new Map();
    }
  }

  /** Subtasks that never started because one they need had failed: started once all they need is done. */
  private async startUnblocked(results: Map<string, T3Result>, taskId: string): Promise<void> {
    for (;;) {
      const ready = [...results.values()].flatMap((r) => {
        const own = r.blockedBy ? this.t3Workers.get(r.subtaskId)?.getAssignment?.() : undefined;
        return own && (own.dependsOn ?? []).every((d) => results.get(d)?.status === 'COMPLETED') ? [own] : [];
      });
      if (!ready.length) return;
      this.throwIfCancelled();
      const workers = this.buildWorkerMap(ready, taskId);
      await this.each(ready, async (own) => {
        results.set(own.subtaskId, this.atBoundary(await workers.get(own.subtaskId)!.execute(own, taskId, this.signal)));
      });
    }
  }

  /** Side by side, or one after another where the workers share one local model. */
  private async each<T>(items: readonly T[], work: (item: T) => Promise<void>): Promise<void> {
    if (this.router.getT3ExecutionMode?.() !== 'sequential') { await Promise.all(items.map(work)); return; }
    for (const item of items) await work(item);
  }

  /** Workers this section's share of the budget pays for; unlimited without a cost cap. */
  private workersAffordable(assignment: T1ToT2Assignment): number {
    const share = assignment.budgetUsd ?? this.router.runBudget?.().workRemainingUsd;
    if (share == null) return Number.POSITIVE_INFINITY;
    return workersWithin(share, this.router.getModelForTier?.('T2'), this.router.getModelForTier?.('T3'));
  }

  private buildWorkerMap(assignments: T2ToT3Assignment[], taskId: string): Map<string, T3Worker> {
    const workerMap = new Map<string, T3Worker>();
    for (const a of assignments) {
      const worker = new T3Worker(this.router, this.toolRegistry, this.id);
      if (this.store) worker.setStore(this.store, taskId);
      // Graph identity is the subtask id, which is what a sibling's dependsOn
      // names — the worker's own tier id is generated and means nothing to the
      // graph. The wave is stamped by the execution loop below.
      worker.setGraphPosition({ nodeId: a.subtaskId, dependsOn: a.dependsOn ?? [] });
      worker.setPeerBus(this.t3PeerBus);
      if (this.permissionEscalator) worker.setPermissionEscalator(this.permissionEscalator);
      if (this.toolCreator) worker.setToolCreator(this.toolCreator);

      workerMap.set(a.subtaskId, worker);
      this.t3Workers.set(a.subtaskId, worker);

      worker.on('stream:token', (e) => this.emit('stream:token', e));
      worker.on('tier:thinking', (e) => this.emit('tier:thinking', e));
      worker.on('log', (e) => this.emit('log', e));
      worker.on('tier:status', (e) => this.emit('tier:status', e));
      worker.on('tool:call', (e) => this.emit('tool:call', e));
      worker.on('tool:result', (e) => this.emit('tool:result', e));
      worker.on('tool:approval-request', (e) => this.emit('tool:approval-request', {
        ...e,
        __cascadeResponder: (decision: { approved: boolean; always?: boolean }) =>
          worker.emit(`tool:approval-response:${e.id}`, decision),
      }));
    }
    return workerMap;
  }

  private async executeSubtasks(
    subtasks: Array<Omit<T2ToT3Assignment, 'parentT2'>>,
    taskId: string,
  ): Promise<T3Result[]> {
    const assignments: T2ToT3Assignment[] = subtasks.map((s) => ({
      ...s,
      parentT2: this.id,
      ...this.contextFor(s),
      // One list per piece, kept through every copy of it: a worker finds a new change there. Never
      // what a plan says it holds: only the user's own words go in.
      changes: [],
    }));
    for (const a of assignments) this.pieces.set(a.subtaskId, a);

    // Wire peer IDs and sanitize dependencies
    const allKeys = new Set(assignments.map((a) => a.subtaskId));
    for (const a of assignments) {
      a.peerT3Ids = assignments
        .filter((x) => x.subtaskId !== a.subtaskId)
        .map((x) => x.subtaskId);
      a.dependsOn = (a.dependsOn ?? []).filter((d) => allKeys.has(d));
    }

    // Create T3 workers
    const workerMap = new Map<string, T3Worker>();
    const workers: T3Worker[] = assignments.map((a) => {
      const worker = new T3Worker(this.router, this.toolRegistry, this.id);
      if (this.store) worker.setStore(this.store, taskId);

      // ← Inject the shared T3 peer bus
      worker.setPeerBus(this.t3PeerBus);

      // ← Inject the permission escalator so T3 uses T2→T1→User flow
      if (this.permissionEscalator) {
        worker.setPermissionEscalator(this.permissionEscalator);
      }

      // ← Inject optional ToolCreator for runtime tool generation
      if (this.toolCreator) {
        worker.setToolCreator(this.toolCreator);
      }

      workerMap.set(a.subtaskId, worker);
      this.t3Workers.set(a.subtaskId, worker);

      // Bubble up events
      worker.on('stream:token', (e) => this.emit('stream:token', e));
      worker.on('tier:thinking', (e) => this.emit('tier:thinking', e));
      worker.on('log', (e) => this.emit('log', e));
      worker.on('tier:status', (e) => this.emit('tier:status', e));
      worker.on('tool:call', (e) => this.emit('tool:call', e));
      worker.on('tool:result', (e) => this.emit('tool:result', e));
      worker.on('tool:approval-request', (e) => this.emit('tool:approval-request', {
        ...e,
        __cascadeResponder: (decision: { approved: boolean; always?: boolean }) =>
          worker.emit(`tool:approval-response:${e.id}`, decision),
      }));

      return worker;
    });

    // Asked for since these pieces were planned: they hear of it before they start.
    if (this.untold.length) { this.tellLater(); await this.telling; }

    // ── Dependency-aware execution ────────────
    return this.runWithDependencies(assignments, workerMap, taskId);
  }

  /**
   * Runs T3 workers respecting dependsOn declarations.
   *
   * Uses Kahn's algorithm for topological ordering:
   *  1. Build an in-degree map from the dependency graph.
   *  2. Detect cycles — if any exist, break them by removing the offending edge
   *     and logging a warning (so the run degrades gracefully instead of deadlocking).
   *  3. Execute workers in waves: start all zero-in-degree tasks in parallel,
   *     then reduce in-degrees of their dependents and repeat.
   */
  private async runWithDependencies(
    assignments: T2ToT3Assignment[],
    workerMap: Map<string, T3Worker>,
    taskId: string,
  ): Promise<T3Result[]> {
    // ── Build graph ────────────────────────────
    //
    // Validation and cycle repair are compileSubtaskGraph's job — the same
    // compiler T1 uses for sections, so a plan is checked by one implementation
    // instead of two that drifted. It replaces the local breakCycles(), which
    // (like T1's copy) treated every node a topological pass could not reach as
    // cyclic. That set also holds everything DOWNSTREAM of a cycle, whose
    // in-degree can never reach zero while its dependency is stuck, so breaking
    // one cycle also cut the dependencies of innocent later subtasks and ran
    // them in the first wave — before the work they consume. The compiler uses
    // strongly connected components, so only real cycle members are touched.
    //
    // Execution stays here rather than moving to DependencyScheduler: this loop
    // adds nodes mid-run (T3→T2 reinforcements), re-runs a whole wave after tool
    // synthesis (respawnBudget) and short-circuits on the run breaker. The
    // scheduler executes a fixed DAG and cannot express any of those.
    const compiled = compileSubtaskGraph(assignments);
    for (const issue of compiled.issues) {
      this.log(`⚠ Subtask graph: ${issue.message}`);
    }
    const sanitizedAssignments = compiled.graph.nodes.map((node) => {
      const assignment = node.payload;
      const original = assignment.dependsOn ?? [];
      const repaired = node.dependsOn;
      // Same object when nothing was dropped, a copy when it was. breakCycles
      // had exactly this contract — it never mutated the caller's assignments —
      // and the worker prompt reads dependsOn off whichever it gets.
      const unchanged = repaired.length === original.length
        && repaired.every((dependencyId, index) => dependencyId === original[index]);
      return unchanged ? assignment : { ...assignment, dependsOn: [...repaired] };
    });
    for (const a of sanitizedAssignments) this.pieces.set(a.subtaskId, a);

    // adjacency: subtaskId → set of subtaskIds that depend on it
    const adj = new Map<string, Set<string>>();
    // inDegree: how many unresolved dependencies each task has
    const inDegree = new Map<string, number>();
    // resolved outputs
    const resultMap = this.results;

    for (const a of sanitizedAssignments) {
      if (!adj.has(a.subtaskId)) adj.set(a.subtaskId, new Set());
      inDegree.set(a.subtaskId, 0);
    }
    for (const a of sanitizedAssignments) {
      for (const dep of a.dependsOn ?? []) {
        adj.get(dep)!.add(a.subtaskId);
        inDegree.set(a.subtaskId, (inDegree.get(a.subtaskId) ?? 0) + 1);
      }
    }

    // ── Wave-based execution ───────────────────
    //
    // Each iteration: collect all tasks with inDegree = 0, run them in parallel,
    // then decrement in-degrees of their dependents.
    //
    // respawnBudget: how many times a wave may be cancelled and re-run after
    // dynamic tool synthesis. Capped at 1 to prevent infinite loops.

    let remaining = new Set(sanitizedAssignments.map((a) => a.subtaskId));
    let wave = 0;
    let respawnBudget = 1;
    // T3→T2 reinforcement: bounded sibling-worker spawns requested by workers.
    const reinforceCfg = this.router.getReinforcementsConfig?.() ?? { enabled: false, maxPerSection: 4 };
    let reinforcementsAdded = 0;

    while (remaining.size > 0) {
      // What the user has asked for in finished work goes in before more is built on it.
      await this.workChangesIn(false);

      // The breaker is open: the model these workers would use is failing every
      // call, so launching them buys nothing but latency and spend. Mark the
      // rest skipped — with the reason — instead of running them to watch them
      // fail. This is the whole point of the breaker: pay once to learn the key
      // is dead, not once per subtask.
      if (this.runBreaker?.isOpen()) {
        const why = this.runBreaker.skipMessage();
        this.log(`Run breaker open — skipping ${remaining.size} remaining subtask(s)`);
        for (const id of remaining) {
          this.t3PeerBus.publish(this.id, id, why, 'FAILED');
          resultMap.set(id, {
            subtaskId: id,
            status: 'FAILED',
            output: why,
            testResults: { checksRun: [], passed: [], failed: [] },
            issues: [why],
            peerSyncsUsed: [],
            correctionAttempts: 0,
          });
        }
        remaining.clear();
        break;
      }

      // Wrapping up: what is left of the budget writes the answer from the work
      // already done, so the rest is not started. Same shape as the breaker
      // above, with no output — nothing was attempted.
      if (this.router.isWrappingUp?.()) {
        const why = 'Not started: the budget left was kept for writing the answer from the finished work';
        this.log(`Wrapping up — not starting ${remaining.size} remaining subtask(s)`);
        this.router.noteWorkNotStarted?.(remaining.size);
        for (const id of remaining) {
          this.t3PeerBus.publish(this.id, id, why, 'FAILED');
          resultMap.set(id, {
            subtaskId: id,
            status: 'FAILED',
            output: '',
            testResults: { checksRun: [], passed: [], failed: [] },
            issues: [why],
            peerSyncsUsed: [],
            correctionAttempts: 0,
          });
        }
        remaining.clear();
        break;
      }

      // Collect all runnable tasks this wave
      const runnableIds = [...remaining].filter((id) => (inDegree.get(id) ?? 0) === 0);

      if (runnableIds.length === 0) {
        // Safety net: should not happen after cycle breaking, but if it does,
        // force-unblock the lowest-in-degree remaining task to prevent stalling.
        const fallbackId = [...remaining].sort(
          (a, b) => (inDegree.get(a) ?? 0) - (inDegree.get(b) ?? 0),
        )[0]!;
        this.log(`⚠ Dependency stall detected — force-starting: ${fallbackId}`);
        inDegree.set(fallbackId, 0);
        runnableIds.push(fallbackId);
      }

      wave++;
      // Stamp before the wave runs, so the first event each worker emits
      // already carries it. T2 keeps its own loop rather than using
      // DependencyScheduler (it adds workers mid-run and re-runs waves after
      // tool synthesis), so the counter is local — but it means the same thing
      // as the scheduler's, which is what a client needs.
      for (const id of runnableIds) workerMap.get(id)?.setGraphPosition({ wave });
      this.log(`Wave ${wave}: running ${runnableIds.length} subtask(s) in parallel`);
      this.sendStatusUpdate({
        progressPct: 20 + Math.min(wave * 10, 60),
        currentAction: `T3 wave ${wave}: ${runnableIds.map((id) =>
          sanitizedAssignments.find((a) => a.subtaskId === id)?.subtaskTitle ?? id
        ).join(', ')}`,
        status: 'IN_PROGRESS',
      });

      // ── Cancellation checkpoint: between each T3 wave ────────────
      this.throwIfCancelled();

      // Fresh AbortController per wave — aborted on cancel-and-respawn
      this.waveAbortController = new AbortController();
      const waveSignal = AbortSignal.any(
        [this.signal, this.waveAbortController.signal].filter(Boolean) as AbortSignal[],
      );
      // Every worker in the wave shares this signal, and each provider call
      // beneath them attaches its own 'abort' listener to it. A wave wider
      // than Node's default ceiling of ten therefore logged a
      // MaxListenersExceededWarning on a perfectly ordinary run — the same
      // fan-out already accounted for on the top-level run signal and the
      // router's per-run one. The listeners come off as their calls settle.
      setMaxListeners(64, waveSignal);

      // Execute this wave — parallel for cloud, sequential for local (t3Execution).
      const runOne = async (id: string) => {
        const assignment = sanitizedAssignments.find((a) => a.subtaskId === id)!;
        const worker = workerMap.get(id)!;
        const result = this.atBoundary(await worker.execute(assignment, taskId, waveSignal));
        resultMap.set(id, result);
        return result;
      };

      let waveResults: PromiseSettledResult<Awaited<ReturnType<typeof runOne>>>[];
      if (this.router.getT3ExecutionMode?.() === 'sequential') {
        this.log(`Wave ${wave}: running ${runnableIds.length} subtask(s) sequentially (local tier)`);
        waveResults = [];
        for (const id of runnableIds) {
          try { waveResults.push({ status: 'fulfilled', value: await runOne(id) }); }
          catch (reason) { waveResults.push({ status: 'rejected', reason }); }
        }
      } else {
        waveResults = await Promise.allSettled(runnableIds.map(runOne));
      }

      // ── Cancel-and-respawn: if ANY worker in this wave escalated for tool synthesis,
      // cancel the whole wave, synthesize the tool once, then re-run ALL wave workers
      // with fresh instances that have the new tool available.
      const escalatedToolIdx = respawnBudget > 0
        ? waveResults.findIndex(
            (r) => r.status === 'fulfilled' &&
              r.value.status === 'ESCALATED' &&
              r.value.issues.some((iss) => iss.includes('dynamic tool generation')),
          )
        : -1;

      if (escalatedToolIdx !== -1 && this.toolCreator) {
        respawnBudget--;
        this.waveAbortController.abort();

        const escalatedId = runnableIds[escalatedToolIdx]!;
        const escalatedAssignment = sanitizedAssignments.find((a) => a.subtaskId === escalatedId)!;

        this.log(`Wave ${wave}: tool escalation detected — synthesizing tool then respawning all ${runnableIds.length} worker(s)`);
        this.sendStatusUpdate({
          progressPct: 50,
          currentAction: `Synthesizing dynamic tool for: ${escalatedAssignment.subtaskTitle}`,
          status: 'IN_PROGRESS',
        });

        const toolName = await this.toolCreator.createTool(
          `Help complete: ${escalatedAssignment.subtaskTitle}`,
          escalatedAssignment.description,
        );

        if (toolName) {
          this.log(`Tool "${toolName}" created — respawning wave ${wave} workers`);
          // Stamp all wave assignments so fresh T3s know about the tool
          for (const a of sanitizedAssignments) {
            if (runnableIds.includes(a.subtaskId)) {
              a.description += `\n\n[SYSTEM]: Dynamic tool "${toolName}" is now available — use it to complete your task.`;
            }
          }
          // Share the new tool over the worker bus so peers register it instead
          // of regenerating the same capability.
          const spec = this.toolCreator.getSpec(toolName);
          if (spec) this.t3PeerBus.broadcast(this.id, { type: 'TOOL_CREATED', spec });
        }

        // Clear only current-wave outputs so prior-wave completions remain accessible to dependents
        for (const id of runnableIds) {
          this.t3PeerBus.clearOutput(id);
        }

        // Rebuild fresh T3Worker instances for this wave
        const freshMap = this.buildWorkerMap(
          sanitizedAssignments.filter((a) => runnableIds.includes(a.subtaskId)),
          taskId,
        );
        for (const [k, v] of freshMap) workerMap.set(k, v);

        // Re-queue all wave IDs
        for (const id of runnableIds) {
          remaining.add(id);
          inDegree.set(id, 0);
        }
        wave--; // keep wave counter accurate (will be incremented again at top)
        continue;
      }

      // ── Normal wave completion: reduce in-degrees, handle rejections ─
      for (let i = 0; i < runnableIds.length; i++) {
        const id = runnableIds[i]!;
        remaining.delete(id);

        const r = waveResults[i]!;
        if (r.status === 'rejected') {
          // Tell the breaker before deciding to retry. A systemic failure —
          // dead key, wrong model id, exhausted quota — will fail the retry the
          // same way and every worker after it, so past the threshold we stop
          // paying to confirm it.
          const assignment = sanitizedAssignments.find((a) => a.subtaskId === id)!;
          const failedModel = workerMap.get(id)?.getServingModel();
          const tripped = this.runBreaker?.record(r.reason, failedModel);
          if (tripped) {
            this.log(`Run breaker opened: ${tripped.failures} consecutive ${tripped.kind} failures on ${tripped.modelId} — stopping`);
            this.emit('run:breaker', tripped);
          }

          if (this.runBreaker?.isOpen()) {
            const why = this.runBreaker.skipMessage();
            this.log(`T3 worker ${id} failed and the run breaker is open — not retrying`);
            this.t3PeerBus.publish(this.id, id, why, 'FAILED');
            resultMap.set(id, {
              subtaskId: id,
              status: 'FAILED',
              output: why,
              testResults: { checksRun: [], passed: [], failed: [] },
              issues: [why],
              peerSyncsUsed: [],
              correctionAttempts: 0,
            });
            for (const dependent of adj.get(id) ?? []) {
              inDegree.set(dependent, Math.max(0, (inDegree.get(dependent) ?? 0) - 1));
            }
            continue;
          }

          this.log(`T3 worker ${id} failed: ${r.reason instanceof Error ? r.reason.message : String(r.reason)} — retrying once`);
          try {
            const retried = this.atBoundary(await this.retryT3(assignment, taskId));
            resultMap.set(id, retried);
          } catch (retryErr) {
            const msg = retryErr instanceof Error ? retryErr.message : String(retryErr);
            this.log(`T3 retry for ${id} threw before publishing — unblocking dependents with FAILED`);
            this.t3PeerBus.publish(this.id, id, `Retry failed: ${msg}`, 'FAILED');
            resultMap.set(id, {
              subtaskId: id,
              status: 'FAILED',
              output: `Retry threw: ${msg}`,
              testResults: { checksRun: [], passed: [], failed: [] },
              issues: [msg],
              peerSyncsUsed: [],
              correctionAttempts: 1,
            });
          }
        }

        for (const dependent of adj.get(id) ?? []) {
          inDegree.set(dependent, Math.max(0, (inDegree.get(dependent) ?? 0) - 1));
        }
      }

      // ── T3→T2 reinforcement: spawn the sibling workers requested this wave ──
      // (bounded by maxPerSection; the workers are depth-1 so they can't request
      // more, and the while-loop runs them as a normal wave honoring t3Execution).
      if (reinforceCfg.enabled && reinforcementsAdded < reinforceCfg.maxPerSection) {
        let addedThisWave = 0;
        for (const id of runnableIds) {
          for (const req of resultMap.get(id)?.reinforcements ?? []) {
            if (reinforcementsAdded >= reinforceCfg.maxPerSection) break;
            reinforcementsAdded++;
            addedThisWave++;
            const assignment: T2ToT3Assignment = {
              ...req,
              ...this.contextFor(req),
              subtaskId: `reinf-${this.id}-${reinforcementsAdded}`,
              dependsOn: [],
              peerT3Ids: [],
              changes: [],
            };
            this.pieces.set(assignment.subtaskId, assignment);
            sanitizedAssignments.push(assignment);
            adj.set(assignment.subtaskId, new Set());
            inDegree.set(assignment.subtaskId, 0);
            remaining.add(assignment.subtaskId);
            const fresh = this.buildWorkerMap([assignment], taskId);
            for (const [k, v] of fresh) { v.markAsReinforcement(); workerMap.set(k, v); }
            this.log(`Reinforcement: spawned worker "${assignment.subtaskTitle}" (requested by ${id})`);
          }
        }
        if (addedThisWave > 0) {
          this.sendStatusUpdate({ progressPct: 55, currentAction: `Added ${addedThisWave} reinforcement worker(s)`, status: 'IN_PROGRESS' });
        }
      }
    }

    return [...resultMap.values()];
  }



  /**
   * A worker's result as it may travel above T3. A local-only subtask's
   * output and issues never do — an issue can quote what a private endpoint
   * said about the request — so the tiers above see only a success/fail
   * line; its issues keep only the marker the tool-synthesis respawn looks
   * for. Anything else is redacted of secrets and PII, strings only.
   */
  private atBoundary(result: T3Result): T3Result {
    if (result.localOnly) {
      result.output = `[local-only path — output withheld by privacy policy; status: ${result.status}; ` +
        `checks passed: ${result.testResults.passed.length}/${result.testResults.checksRun.length || 0}]`;
      result.issues = (result.issues ?? []).map((issue) => (issue.includes('dynamic tool generation')
        ? 'Stalled: dynamic tool generation requested (details withheld: local-only path)'
        : '[issue withheld by privacy policy: local-only path]'));
      return result;
    }
    if (typeof result.output === 'string' && result.output) {
      result.output = RedactionLayer.redact(result.output);
    }
    if (result.issues) result.issues = result.issues.map((i) => RedactionLayer.redact(i));
    return result;
  }

  private async retryT3(assignment: T2ToT3Assignment, taskId: string): Promise<T3Result> {
    this.log(`Retrying T3 for subtask: ${assignment.subtaskTitle}`);
    const worker = new T3Worker(this.router, this.toolRegistry, this.id);
    // It has the subtask now: a review, or a change the user asks for, is for this one.
    this.t3Workers.set(assignment.subtaskId, worker);
    if (this.store) worker.setStore(this.store, taskId);
    worker.setPeerBus(this.t3PeerBus); // ← wire bus on retry too
    // Bring this to parity with buildWorkerMap()'s wiring — without the
    // escalator a retried worker fell back to the escalator-less legacy
    // approval path (no autonomy awareness, always waits on a live human
    // decision), and without the tier:status/log forwarding its progress
    // silently stopped reaching the Cockpit graph.
    if (this.permissionEscalator) worker.setPermissionEscalator(this.permissionEscalator);
    if (this.toolCreator) worker.setToolCreator(this.toolCreator);
    worker.on('log', (e) => this.emit('log', e));
    worker.on('tier:status', (e) => this.emit('tier:status', e));
    worker.on('stream:token', (e) => this.emit('stream:token', e));
    worker.on('tier:thinking', (e) => this.emit('tier:thinking', e));
    worker.on('tool:approval-request', (e) => this.emit('tool:approval-request', {
      ...e,
      __cascadeResponder: (decision: { approved: boolean; always?: boolean }) =>
        worker.emit(`tool:approval-response:${e.id}`, decision),
    }));
    return worker.execute(
      { ...assignment, description: `[RETRY] ${assignment.description}` },
      taskId,
      this.signal,
    );
  }

  private publishSectionOutput(result: T2Result): void {
    this.t2PeerBus?.publish(
      this.id,
      result.sectionId,
      result.sectionSummary,
      result.status === 'COMPLETED' ? 'COMPLETED' : 'FAILED',
    );
  }

  private async aggregateResults(
    assignment: T1ToT2Assignment,
    results: T3Result[],
    opts: {
      includeEscalated?: boolean;
      /** Stream the final synthesis as the primary answer when this T2 is the
       *  presenter. Default true; false for a summary a decision can still
       *  replace — see `present` in `execute`. */
      stream?: boolean;
    } = {},
  ): Promise<string> {
    // Escalated workers usually DID produce something — they stopped on a
    // decision, not on a failure. Normally that output is excluded because the
    // section is still open; once the user has answered "skip", keeping it is
    // the whole point of the answer.
    const completed = results.filter(
      (r) => r.status === 'COMPLETED' || (opts.includeEscalated && r.status === 'ESCALATED' && r.output),
    );
    if (!completed.length) return `Section ${assignment.sectionTitle} failed — no T3 workers completed.`;

    // A presenter T2 (a Moderate root run) writes the user's answer, not a
    // manager's report on its workers.
    if (this.isPresenter) return this.composeAnswer(assignment, results, completed, opts.stream !== false);

    // The workers that did not finish, and why. Filtered out above, a section
    // where one of two workers failed was summarised from the other alone — a
    // summary that on a Moderate run IS the answer, and read as complete. The
    // reporting rule cannot keep a failure it was never shown.
    const unfinished = results
      .filter((r) => !completed.includes(r))
      .map((r) => {
        const why = (r.issues ?? []).join('; ').replace(/\s+/g, ' ').trim() || 'no reason given';
        return `[${r.subtaskId} — ${r.status}]: ${why.length > 300 ? `${why.slice(0, 300)}…` : why}`;
      });
    const unfinishedText = (unfinished.length
      ? `\n\nNOT COMPLETED — these subtasks did not finish. Say so in the summary, and what is missing as a result:\n${unfinished.join('\n')}`
      : '') + (shortOf(completed).length
      ? `\n\nKEPT, BUT IT FELL SHORT — part of the work above did not pass its check. Say in the summary what is missing or not confirmed:\n${shortOf(completed).join('\n')}`
      : '');

    const peerOutputs = this.peerSyncBuffer
      .filter(p => (p.content as any)?.type === 'T2_SECTION_OUTPUT')
      .map(p => `[Peer ${p.fromId} Output]: ${(p.content as any).output}`)
      .join('\n\n');

    const peerContext = peerOutputs ? `\n\nContext from sibling T2 completed sections (use this to ensure your summary aligns with the overall state):\n${peerOutputs}` : '';
    const MAX_CHUNK_LENGTH = 15000; // Roughly ~3.5k tokens safety limit

    let currentSummary = '';
    let i = 0;

    // Rolling map-reduce for large outputs
    while (i < completed.length) {
      let chunkText = '';
      let chunkEnd = i;

      while (chunkEnd < completed.length) {
        const nextOutput = `[T3-${chunkEnd + 1}]: ${completed[chunkEnd]!.output}\n\n`;
        if (chunkText.length + nextOutput.length > MAX_CHUNK_LENGTH && chunkEnd > i) {
          break; // Stop if adding this output exceeds the chunk limit (and we have at least one)
        }
        chunkText += nextOutput;
        chunkEnd++;
      }

      i = chunkEnd;
      const isLastChunk = chunkEnd >= completed.length;

      const prompt = `Summarize these T3 worker outputs for section "${assignment.sectionTitle}" in 2-3 sentences.
  ${currentSummary ? `\nPREVIOUS SUMMARY SO FAR:\n${currentSummary}\n\nNEW OUTPUTS TO INTEGRATE:\n` : '\nOUTPUTS:\n'}${chunkText}${isLastChunk ? unfinishedText : ''}${peerContext}`;

      const messages: ConversationMessage[] = [{ role: 'user', content: prompt }];
      try {
        // When this T2 is the run's presenter (a Moderate root run), stream the
        // FINAL synthesis as the primary answer so the desktop shows it live.
        const streamFinal = isLastChunk && this.isPresenter && opts.stream !== false
          ? (chunk: StreamChunk) => this.write(chunk.text, chunk.begins)
          : undefined;
        const result = await this.generateTracked('T2', {
          messages,
          // On a Moderate run this summary IS the answer (it streams as one), so
          // a failure smoothed over here reaches the user as a success.
          systemPrompt: this.systemPromptOverride + 'You are a T2 Manager. Summarize the work of your T3 workers succinctly.\n' + REPORTING_INTEGRITY_RULE + (this.hierarchyContext ? `\n\nHIERARCHY CONTEXT: ${this.hierarchyContext}` : ''),
          maxTokens: 500,
          // On a Moderate run the last pass is the answer, which may use the
          // budget kept back for it.
          ...(isLastChunk && this.isPresenter ? { budgetClass: 'final' as const } : {}),
          ...(this.sectionModel
          ? { model: this.sectionModel, selectionTaskType: this.sectionTaskType }
          : {}),
        }, streamFinal);
        currentSummary = result.content;
      } catch (err) {
        this.log(`aggregateResults: LLM summarization failed at chunk — returning raw T3 outputs. Error: ${err instanceof Error ? err.message : String(err)}`);
        return currentSummary + '\n\n' + chunkText + unfinishedText; // Best effort fallback
      }
    }

    return currentSummary;
  }

  /**
   * The answer the user reads, on a presenter T2 (a Moderate root run, where
   * this section's text IS the run's answer — see composeRootSectionOutput).
   *
   * The user sees the deliverable once, in words written for them. It used to
   * be a 2-3 sentence "summary of the T3 worker outputs for section
   * "Direct Task"" — which a model wrote as commentary ("The worker returned
   * "1989" for the Direct Task. No supporting context or explanation was
   * provided.") — followed by the worker's own answer, so every Moderate
   * answer appeared twice.
   *
   * - One worker did all the work: its output IS the answer, verbatim, with no
   *   model call.
   * - Several did, or one did and a sibling did not finish: one model pass
   *   writes a single answer for the user from their outputs, says once what
   *   is missing, and never mentions workers, subtasks or internal labels.
   *   If that pass fails, the outputs are joined, each said once.
   */
  private async composeAnswer(
    assignment: T1ToT2Assignment,
    results: T3Result[],
    included: T3Result[],
    stream: boolean,
  ): Promise<string> {
    const text = (r: T3Result) => (typeof r.output === 'string' ? r.output : JSON.stringify(r.output));
    const emit = (t: string) => {
      if (stream && t) this.write(t);
    };
    const unfinished = results.filter((r) => !included.includes(r));

    if (included.length === 1 && unfinished.length === 0) {
      const answer = text(included[0]!);
      emit(answer);
      return answer;
    }

    const missing = unfinished.map((r) => {
      const why = (r.issues ?? []).map(reasonForPerson).join('; ').replace(/\s+/g, ' ').trim() || 'no reason given';
      return `- ${why.length > 300 ? `${why.slice(0, 300)}…` : why}`;
    });
    const short = shortOf(included);
    const request = withChanges(assignment.description?.trim() ?? '', this.router.getSteering?.()?.changes());
    // One skill for all of it is the answer's, too. Otherwise each part keeps to its own.
    const followed = this.follows(included.map((r) => r.subtaskId));
    const shared = sharedSkills(followed);
    const mixed = !shared.length && followed.some((s) => s.length);
    const parts = included.map((r, i) => `---\n${mixed ? partNote(followed[i]!) : ''}${text(r)}`).join('\n\n');
    const prompt = `Write the final answer to the user's request from the work below.${request ? `\n\nTHE USER'S REQUEST:\n${request}` : ''}

WORK DONE:
${parts}
---${missing.length ? `\n\nNOT FINISHED — say plainly, once, what is missing from the answer as a result:\n${missing.join('\n')}` : ''}${short.length ? `\n\nPART OF THE WORK ABOVE FELL SHORT — say plainly, once, what is missing or not confirmed in it, and state nothing as fact that is named here as unsupported:\n${short.join('\n')}` : ''}

Write it for the user, as the answer itself:
- Keep every substantive detail the user needs — facts, figures, code, file names, steps. Do not shorten code or data.
- Keep the pictures, charts, tables and links to files that belong in it, each written exactly as it is there.
- Say each thing once. Where two parts overlap, merge them.
- Never describe how the work was divided or done: no mention of workers, subtasks, sections, managers, "outputs" or "results", and no internal labels.
${mixed ? `${KEEP_PARTS}\n` : ''}${skillBlock(shared)}`;

    // What has streamed: a pass cut off midway is followed by the fallback, said
    // as such, and the returned answer is that same text.
    let streamed = '';
    try {
      const result = await this.generateTracked('T2', {
        messages: [{ role: 'user', content: prompt }],
        systemPrompt: this.systemPromptOverride
          + 'You write the answer the user reads, from work already done on their request.\n'
          + REPORTING_INTEGRITY_RULE,
        maxTokens: 4000,
        // This pass is the answer, which may use the budget kept back for it.
        budgetClass: 'final',
        ...(this.sectionModel
          ? { model: this.sectionModel, selectionTaskType: this.sectionTaskType }
          : {}),
      }, stream ? (chunk: { text: string }) => { streamed += chunk.text; emit(chunk.text); } : undefined);
      if (result.content.trim()) {
        const answer = keepItemsOf(included, result.content);
        if (stream) this.nowReads(answer);
        return answer;
      }
    } catch (err) {
      this.log(`composeAnswer: the combining pass failed — returning the outputs joined. Error: ${err instanceof Error ? err.message : String(err)}`);
    }
    const joined = joinWorkerOutputs(included.map(text));
    const gaps = [...missing, ...short];
    const fallback = gaps.length ? `${joined}\n\n_(not finished: ${gaps.map((m) => m.slice(2)).join('; ')})_` : joined;
    const tail = streamed ? `\n\n_(The combined answer was cut off; here is the work it was written from.)_\n\n${fallback}` : fallback;
    emit(tail);
    return `${streamed}${tail}`;
  }

  private determineStatus(results: T3Result[]): T2Result['status'] {
    if (results.every((r) => r.status === 'COMPLETED')) return 'COMPLETED';
    if (results.some((r) => r.status === 'COMPLETED')) return 'PARTIAL';
    if (results.some((r) => r.status === 'ESCALATED')) return 'ESCALATED';
    return 'FAILED';
  }

  /**
   * T2-level permission evaluator.
   * - Safe / non-dangerous tools: auto-approve via rules (no LLM call).
   * - Dangerous tools: ask T2's LLM whether the action fits the section goal.
   * - Returns null if the LLM is uncertain (triggers T1 evaluation).
   */
  private async evaluatePermissionAtT2(req: PermissionRequest): Promise<PermissionDecision | null> {
    // Non-dangerous path: already handled by SAFE_TOOLS set in escalator.
    // This method only receives calls for tools that cleared the safe-list.
    if (!req.isDangerous) {
      return {
        requestId: req.id,
        approved: true,
        always: true,
        decidedBy: 'T2',
        reasoning: 'Non-dangerous tool auto-approved by T2 section policy',
      };
    }

    // Dangerous path: LLM inference (max 200 tokens)
    const prompt = `You are a T2 Manager for this section: "${this.assignment?.sectionTitle ?? req.sectionContext}".
Section goal: ${withChanges(this.assignment?.description ?? req.sectionContext, this.standing(this.changes))}

A T3 Worker wants to execute:
Tool: ${req.toolName}
Target: ${JSON.stringify(req.input)}
Reason: ${req.subtaskContext}

Is this consistent with the section goal and safe to allow?
Reply with exactly one word: YES, NO, or UNSURE.`;

    try {
      const result = await this.generateTracked('T2', {
        messages: [{ role: 'user', content: prompt }],
        systemPrompt: this.systemPromptOverride + 'You are a T2 Manager evaluating permissions.' + (this.hierarchyContext ? `\n\nHIERARCHY CONTEXT: ${this.hierarchyContext}` : ''),
        // A reasoning model thinks from the same allowance: at 10 tokens it
        // answered nothing, and every request went on to the person.
        maxTokens: 64,
        thinking: 'off',
        temperature: 0,
        ...(this.sectionModel
          ? { model: this.sectionModel, selectionTaskType: this.sectionTaskType }
          : {}),
      });
      const answer = result.content.trim().toUpperCase();
      // Dangerous tools are NEVER final-approved by a tier — a small local
      // model must not silently greenlight a file_write/shell/delete. T2
      // records its advice on the escalation trail and returns null so the
      // request keeps rising to the user (the topmost engaged tier prompts).
      const verdict: 'approve' | 'deny' | 'unsure' =
        answer.includes('YES') ? 'approve' : answer.includes('NO') ? 'deny' : 'unsure';
      (req.trail ??= []).push({ tier: 'T2', verdict, reason: `T2: ${verdict === 'approve' ? 'consistent with section goal' : verdict === 'deny' ? 'inconsistent with section goal' : 'unsure'}` });
      return null;
    } catch {
      (req.trail ??= []).push({ tier: 'T2', verdict: 'unsure', reason: 'T2 evaluation failed' });
      return null; // On error, escalate rather than block
    }
  }
}
