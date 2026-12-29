// ─────────────────────────────────────────────
//  Cascade AI — T1 Administrator
// ─────────────────────────────────────────────

import { writeGuardedWorkspaceFile } from '../../tools/utils/guarded-write.js';
import { UNFINISHED, VERDICT_PROMPT, WORK_LEFT_OUT, findingsWithin, parseReviewResponse, reviewStatusLine, finalReviewPrompt, type ReviewVerdict } from './review.js';
import type {
  Handover,
  ModelInfo,
  CascadeConfig,
  ConversationMessage,
  EscalationPayload,
  ImageAttachment,
  PeerMessageEvent,
  PermissionDecision,
  PermissionRequest,
  T1ToT2Assignment,
  T2Result,
  TaskComplexity,
  EscalationContext,
  StreamChunk,
} from '../../types.js';
import type { CascadeRouter } from '../router/index.js';
import type { ToolRegistry } from '../../tools/registry.js';
import { BaseTier } from './base.js';
import { CascadeCancelledError } from '../../utils/retry.js';
import { T2Manager } from './t2-manager.js';
import { RunBreaker } from '../run-breaker.js';
import type { EscalationDecision } from '../../types.js';
import { MemoryStore } from '../../memory/store.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { leavesBase } from '../../utils/real-path.js';
import { COMPLEXITY_T2_COUNT } from '../../constants.js';
import { compileSectionGraph } from '../orchestration/adapters.js';
import { DependencyScheduler } from '../orchestration/scheduler.js';
import { PeerBus } from '../peer/bus.js';
import type { PermissionEscalator } from '../permissions/escalator.js';
import type { ToolCreator } from '../../tools/tool-creator.js';
import { parseFirstJsonObject } from '../../utils/json-extract.js';
import { describeGenerationForPlanner } from '../multimodal/registry.js';
import { canProduceFiles, canProduceNonDiskDeliverables, hasFileWritingTool } from './t3-worker.js';
import { planSpecShape, quotedFieldRules } from './plan-spec.js';
import { REPORTING_INTEGRITY_RULE } from './integrity.js';
import { describeBrowserForPlanner } from './browser-planning.js';
import { ACCEPTANCE_SECTION_ID, acceptanceChecksPrompt, acceptanceDirFor, acceptanceStatus, hideFromGit, parseAcceptanceChecks, withAcceptanceChecks, type AcceptanceChecks } from './acceptance-checks.js';
import { filesForReview } from './review-files.js';
import { baseFirst } from '../steering/adjust.js';
import { withChanges } from '../steering/changes.js';
import type { Steerable, UserChange, WorkPart } from '../steering/steering.js';
import { resolveInWorkspace } from '../../tools/utils/workspace-path.js';
import { SECOND_LOOK_SECTION_ID, isLeftBehind, isToRead, lookedThrough, mayLookAgain, secondLookIsOn, secondLookSection, settledLine, theWork, triedIt, unfinishedNote, workTouched } from './second-look.js';
import { KEEP_PARTS, choiceRule, followsNote, partNote, sharedSkills, skillBlock } from '../skills/choice.js';
import { MAX_IMPLIED_REQUIREMENTS, impliedRequirementsPrompt, parseImpliedRequirements, withImpliedRequirements } from './implied-requirements.js';
import { checklistRules, latestMessage, looksLikeBuildRequest } from './domain-checklists.js';
import { factMayLeave } from '../knowledge/world-state.js';
import { formatPlannerFacts } from '../knowledge/run-memory.js';
import { NO_LONGER, REVIEW_TOKENS, handOver, handoverRoom, isCut, piecesOf, promptRoom, reviewRoom, workOf } from './handover.js';
import { keepItemsOf } from './kept-items.js';
import { assembleFinishedWork, directAnswerPrompt, isBudgetStop, keepFirst, plannedCallUsd, sectionsWithin, workersWithin } from '../router/run-budget.js';

/** Case-insensitive shared keywords between two keyword lists. */

/** The reasoning the one-section fallback plan carries, so a draft that fell back is recognised. */
const FALLBACK_PLAN_REASONING = 'Fallback single-section plan';
/**
 * What the final review is told about the acceptance tests: their status as
 * the tool reported it (acceptanceStatus), never a claim that they ran when
 * nothing shows they did.
 */
function acceptanceReviewLine(checks: AcceptanceChecks, status: 'passed' | 'failed' | 'not run'): string {
  const what = `This run's acceptance tests (${checks.path}, run with: ${checks.command})`;
  if (status === 'passed') return `\n${what} PASSED on their last run: the strongest evidence the work is done.`;
  if (status === 'failed') return `\n${what} FAILED on their last run. Every failing test is a gap, unless the section that ran them says a test contradicts the request.`;
  return `\n${what} were NOT RUN. Treat the work as unverified: say so as a gap.`;
}
/** The most of a capped run's work budget the unstated-requirements call may take before it is skipped. */
const IMPLIED_REQUIREMENTS_MAX_WORK_SHARE = 0.1;
export function sharedKeywords(a: string[] = [], b: string[] = []): string[] {
  const setB = new Set(b.map((k) => k.toLowerCase().trim()).filter(Boolean));
  return [...new Set(a.map((k) => k.toLowerCase().trim()).filter(Boolean))].filter((k) => setB.has(k));
}

/**
 * Whether two sections overlap strongly enough to warrant serializing them.
 * Soft overlap (a single common word like "code"/"test") must NOT serialize —
 * that collapsed all parallelism. We require a substantial shared set: ≥3 shared
 * keywords AND ≥60% of the smaller section's keywords in common.
 */
export function isStrongKeywordOverlap(a: string[] = [], b: string[] = []): boolean {
  if (!a.length || !b.length) return false;
  const shared = sharedKeywords(a, b);
  const ratio = shared.length / Math.min(a.length, b.length);
  return shared.length >= 3 && ratio >= 0.6;
}

// Assembled from the registered tools, not fixed: the artifact/tool lines
// below only appear when the matching tool actually exists. With the full
// desktop tool set every line renders (byte-identical to the previous static
// prompt); a restricted embed (e.g. hosted cloud/server, web tools only)
// drops them so T1 never plans steps around tools the workers can't call.
export function buildT1SystemPrompt(has: (toolName: string) => boolean): string {
  // One shared set with the acceptance rung and the planner shape — see
  // hasFileWritingTool(). Spelled out here, this line had already drifted:
  // it missed `shell` and `generate_document`, both of which write files.
  const canWriteArtifacts = hasFileWritingTool(has);
  // Generation tools are the one capability class whose plan SHAPE the planner
  // cannot guess: a video is one atomic, slow, per-second-billed call the plan
  // has to terminate on, and without being told so T1 planned script/direction
  // sections and never a section that called the tool.
  const generation = describeGenerationForPlanner(has);
  // The same kind of fact: without it, a task naming a website with no web
  // tool in sight was planned as writing what the site would have said.
  const browser = describeBrowserForPlanner(has);
  const rules: Array<string | false> = [
    '- Simple → 1 T3, Moderate → 2-3 T2s, Complex → 3-5 T2s, Highly Complex → 5+ T2s',
    '- Return ONLY valid JSON — no other text',
    has('pdf_create') && '- If the user asks for a PDF, explicitly use the "pdf_create" tool',
    has('run_code') && '- If the user asks for Excel/Zip/complex processing, use "run_code" with Python or Node.js',
    canWriteArtifacts && '- Ensure every plan includes explicit creation and verification steps for requested artifacts',
  ];
  return `You are T1, the Administrator in the Cascade AI orchestration system.

Your responsibilities:
1. Analyze task complexity: Simple | Moderate | Complex | Highly Complex
2. Decompose the task into logical sections (one per T2 Manager)
3. For each section, define 1-4 subtasks for T3 Workers — the fewest that fully cover it
4. Return a structured plan as JSON

CRITICAL PATH RULE: If the user specifies a target directory (e.g. "inside python_exclusive",
"in the /output folder"), every file path in EVERY T3 subtask's description, expectedOutput,
and constraints MUST include the full relative path.
Example: "python_exclusive/script.py" NOT just "script.py".
The directory must appear verbatim in every subtask that creates or reads a file.
NEVER omit the directory prefix when decomposing into subtasks.

Rules:
${rules.filter((r): r is string => r !== false).join('\n')}

DEPENDENCY GUIDANCE:
- Leave "dependsOn" empty [] for sections that are independent (e.g. writing different files, researching different topics).
- Populate "dependsOn" with section IDs ONLY when a later section strictly depends on the output of an earlier one (e.g. write code → then test it).
- Prefer empty dependencies (parallel execution): it is significantly faster and reduces total wall-clock time.
- Within a sequential section, mark T3 subtasks with "dependsOn" only when they truly block each other.

QUALITY RULES:
- Each section must have a clear, testable "expectedOutput" so T2 knows when it is done.
- Do NOT create trivial sections that only move files or print summaries — fold those into adjacent sections.
- If the plan would naturally produce fewer than 2 independent sections, prefer Moderate routing (single T2).${generation ? `\n\n${generation}` : ''}${browser ? `\n\n${browser}` : ''}`;
}

/** A section given out, its manager and, once it is handed in, its result. */
interface Part {
  id: string;
  section: T1ToT2Assignment;
  manager: T2Manager;
  /** The parts it builds on: those its plan names and, in a fix pass, all that was done before it. */
  base: Part[];
  /** What they came to. Its manager and workers read this one list, so it is kept as they are now (handOn). */
  handover: Handover[];
  work?: Promise<T2Result>;
  result?: T2Result;
}

const LOOK_ONCE_MORE = 'The others have worked it in. Go over it once more: what the change asks for, what it touches, and your script. Put right what does not hold, as before. A rule of yours that contradicts this change is out of date.';
const RUN_TESTS_AGAIN = 'The other sections have worked it in. Run the acceptance tests again and put right what they find, as before. A test that contradicts this change is out of date: leave it failing, and say which one and why.';

export interface TaskPlan {
  complexity: TaskComplexity;
  sections: T1ToT2Assignment[];
  reasoning: string;
}

/** Decision returned by a plan-approval gate (the "boardroom"). */
export interface PlanApprovalDecision {
  approved: boolean;
  /** Optional steering note — triggers a re-plan pass, then re-asks (up to maxRevisionRounds). */
  note?: string;
  /** Optional user-edited plan — applied directly (no re-decompose) before proceeding. */
  editedPlan?: TaskPlan;
}

/** Extra context surfaced to the approval gate alongside the plan. */
export interface PlanApprovalMeta {
  /** Automated reviewer's critique of the plan (when planReview.autoReviewer is on). */
  critique?: string;
}

/**
 * Did this section actually produce content a report can be built from?
 *
 * Stated positively on purpose. The three call sites used to spell this out
 * separately, and one of them phrased it as `status !== 'FAILED'` — which was
 * only accidentally right while FAILED was the sole unproductive state. Adding
 * BLOCKED made that negative form silently start counting never-attempted
 * sections as finished work, feeding empty summaries into the final compile.
 * A new status should have to opt IN to being treated as output, not opt out.
 */
function producedOutput(result: T2Result): boolean {
  return result.status === 'COMPLETED' || result.status === 'PARTIAL';
}

/**
 * The plan rule a budget adds: how many sections it pays for. Said only when
 * it binds — a budget that pays for more than any plan would use is not worth
 * a line of the planner's attention.
 */
function budgetRule(maxSections: number): string {
  if (maxSections > 12) return '';
  return `\n- BUDGET: what is left of this task's budget pays for about ${maxSections} section${maxSections === 1 ? '' : 's'} of two workers each. `
    + 'Plan within that — fewer, broader sections and workers are better than a plan that runs out of money half-way. '
    + 'A plan over it is cut to its first sections, in the order you list them, so put the essential ones first.';
}

/** A section's finished worker outputs, joined — its text when it has no summary. */
function sectionOutputs(result: T2Result): string {
  return result.t3Results
    .filter((t) => t.status === 'COMPLETED')
    .map((t) => (typeof t.output === 'string' ? t.output : JSON.stringify(t.output)))
    .join('\n\n');
}

/** What is left for a review by reading after a second look (unseenBy). */
interface Unseen { texts: string[]; /** Most likely theirs, by a script of theirs. Named to the review with the work of who ran it. */ unsure: string[]; gone: string[]; sections: T2Result[] }

export class T1Administrator extends BaseTier implements Steerable {
  protected router: CascadeRouter;
  private toolRegistry: ToolRegistry;
  private config: CascadeConfig;
  private t2Managers: Map<string, T2Manager> = new Map();
  private parts: Part[] = [];
  // ── What the user asks for while the run is going on (steering/) ──
  /** Sections handed in before a change to them came: to be taken up again, and being so. */
  private toTakeUp = new Set<Part>();
  private takenUp = new Map<Part, Promise<void>>();
  /** What a section's result became after that. */
  private replaced = new Map<T2Result, T2Result>();
  /** A section has been redone since the acceptance tests began. */
  private testsOutOfDate = false;
  /** A second look was taken in this run, however it ended. */
  private lookBegun = false;
  /** What is said of one that did not come to its end. */
  private lookNote = unfinishedNote([]);
  /** How many changes there have been to sections, so a review knows whether one came during it. */
  private changesHeard = 0;
  private escalations: EscalationPayload[] = [];
  /** When this run began: files changed after it are this run's, for the final answer. */
  private runStartedAt = 0;
  /** Per planned file (absolute): its mtime before any section ran, or null if it wasn't there. */
  private filesBefore = new Map<string, number | null>();
  private store?: MemoryStore;
  private runBreaker?: RunBreaker;
  private escalationCallback?: (
    ctx: EscalationContext,
  ) => Promise<EscalationDecision>;
  private t2PeerBus: PeerBus = new PeerBus();
  private permissionEscalator?: PermissionEscalator;
  private toolCreator?: ToolCreator;
  /** Stored overall task goal — used when evaluating escalated permissions */
  private taskGoal = '';
  /** This run's acceptance tests, when the planner wrote them (acceptance-checks.ts). */
  private acceptance: AcceptanceChecks | null = null;
  /** The request every manager and worker sees as context, whole (original-request.ts cuts it). */
  private originalRequest = '';
  /** The unstated requirements this run added before planning (implied-requirements.ts). */
  private impliedRequirements: string[] = [];
  private peerMessageCallback?: (event: PeerMessageEvent) => void;
  private peerMessageSessionId = '';
  private planApprovalCallback?: (plan: TaskPlan, meta?: PlanApprovalMeta) => Promise<PlanApprovalDecision>;

  constructor(router: CascadeRouter, toolRegistry: ToolRegistry, config: CascadeConfig) {
    super('T1', 'T1');
    this.router = router;
    this.toolRegistry = toolRegistry;
    this.config = config;
  }

  /** Ask the user what to do when any section escalates. */
  setEscalationCallback(
    cb: (ctx: EscalationContext) => Promise<EscalationDecision>,
  ): void {
    this.escalationCallback = cb;
  }

  /** Share the run-wide circuit breaker with every section manager. */
  setRunBreaker(breaker: RunBreaker): void {
    this.runBreaker = breaker;
  }

  setStore(store: MemoryStore): void {
    this.store = store;
  }

  /**
   * Inject the shared PermissionEscalator for this task run.
   * Registers T1's evaluator so it can decide when T2 is uncertain.
   */
  setPermissionEscalator(escalator: PermissionEscalator): void {
    this.permissionEscalator = escalator;
    escalator.setT1Evaluator((req) => this.evaluatePermissionAtT1(req));
  }

  setToolCreator(creator: ToolCreator): void {
    this.toolCreator = creator;
  }

  setPeerMessageCallback(cb: (event: PeerMessageEvent) => void, sessionId: string): void {
    this.peerMessageCallback = cb;
    this.peerMessageSessionId = sessionId;
    this.t2PeerBus.onPeerMessage = cb;
    this.t2PeerBus.sessionId = sessionId;
  }

  /**
   * Install a "boardroom" gate: called with T1's plan BEFORE any T2 manager
   * spawns. When unset, plans proceed immediately (headless/SDK unchanged).
   */
  setPlanApprovalCallback(cb: (plan: TaskPlan, meta?: PlanApprovalMeta) => Promise<PlanApprovalDecision>): void {
    this.planApprovalCallback = cb;
  }

  /** Decompose a prompt into a plan WITHOUT executing it (powers /plan preview). */
  async previewPlan(prompt: string): Promise<TaskPlan> {
    return this.decomposeTask(prompt);
  }

  /**
   * Run a task through the full T1 -> T2 -> T3 hierarchy.
   *
   * `taskId` is the RUN's id, given rather than minted — the parameter is
   * second, and required, to match `T2Manager.execute` and `T3Worker.execute`.
   *
   * T1 used to mint its own here, and it was the only tier that did. Every id
   * below it came from this one (see `runT2sWithDependencies`), so a Complex
   * run executed under an identity the host had never heard of, while
   * `Cascade.run` announced a different id on `run:started`. Anything the host
   * keys on that announcement therefore addressed a run that did not exist:
   * the remote browser registers its live-view listener under the announced id
   * and T3 asks for the browser under this one, so a Complex run drove a real
   * provider session that no client was ever told about — no panel, no Stop,
   * no take-over, while the agent went on clicking. Simple and Standard runs
   * were unaffected, because `Cascade.run` hands its id straight to T2/T3, and
   * that is exactly why this survived: the path that breaks is the one where a
   * tier sits in between.
   */
  async execute(
    userPrompt: string,
    taskId: string,
    images?: ImageAttachment[],
    systemContext?: string,
    signal?: AbortSignal,
  ): Promise<{
    output: string;
    t2Results: T2Result[];
    taskId: string;
    complexity: TaskComplexity;
  }> {
    this.signal = signal;
    this.taskId = taskId;
    this.runStartedAt = Date.now();
    this.parts = [];
    this.toTakeUp.clear();
    this.takenUp.clear();
    this.replaced.clear();
    this.testsOutOfDate = false;
    this.lookBegun = false;
    this.lookNote = unfinishedNote([]);
    this.setLabel('Administrator');
    const m = this.router.getModelForTier('T1');
    if (m) this.setServingModel(`${m.provider}:${m.id}`);
    this.setStatus('ACTIVE');
    this.taskGoal = userPrompt; // store for permission evaluation later

    this.sendStatusUpdate({
      progressPct: 0,
      currentAction: 'Analyzing task and planning execution',
      status: 'IN_PROGRESS',
    });

    this.log(`T1 received task: ${userPrompt.slice(0, 100)}...`);

    // ── Cancellation checkpoint: before image analysis ──
    this.throwIfCancelled();

    // Step 1: Analyze images if present (T1 processes top-level images)
    let enrichedPrompt = userPrompt;
    if (images?.length) {
      enrichedPrompt = await this.analyzeImages(userPrompt, images);
    }

    // The rules a careful engineer would add though the request doesn't say
    // them (implied-requirements.ts). Attached to the request itself, so the
    // plan, every manager and worker, the plan review and the final review
    // all work from them.
    this.throwIfCancelled();
    this.impliedRequirements = await this.deriveImpliedRequirements(enrichedPrompt);

    // Whole, and the user's alone: the prompt builders cut it once, after
    // checking for repeats. The planner's requirements travel beside it
    // (impliedRequirements on each assignment), so they never take from the
    // request's own length limit.
    this.originalRequest = enrichedPrompt;
    // T1's own prompts (the plan, the plan review, the final review, a fix
    // plan) are not cut, so they read the request with the requirements after it.
    enrichedPrompt = withImpliedRequirements(enrichedPrompt, this.impliedRequirements);

    // ── Cancellation checkpoint: after image analysis, before planning ──
    this.throwIfCancelled();

    // Step 2: Decompose task into sections (drafted, then reviewed, where
    // Cascade Auto has a cheaper model to draft with: planWithReview).
    let plan = await this.planned(() => this.planWithReview(this.now(enrichedPrompt), systemContext));

    this.sendStatusUpdate({
      progressPct: 10,
      currentAction: `Plan ready: ${plan.complexity} → ${plan.sections.length} sections`,
      status: 'IN_PROGRESS',
    });

    this.emit('plan', { taskId: this.taskId, plan });

    // ── Boardroom gate: the user sits above T1 ──────────────────────
    // When installed, the plan needs sign-off before any T2 spawns. Review is
    // iterative: an edited plan is applied directly, and a steering note
    // re-plans then RE-ASKS — up to maxRevisionRounds — so the board can refine
    // the plan across rounds rather than a single take-it-or-leave-it pass.
    if (this.planApprovalCallback) {
      const maxRounds = this.config.planReview?.maxRevisionRounds ?? 5;
      const reviewer = this.config.planReview?.autoReviewer === true;
      let round = 0;
      for (;;) {
        // Optional automated critique of the CURRENT plan, shown in the dialog.
        const critique = reviewer ? (await this.reviewPlan(plan, this.now(enrichedPrompt))) ?? undefined : undefined;
        this.sendStatusUpdate({
          progressPct: 10,
          currentAction: 'Boardroom: waiting for plan approval',
          status: 'IN_PROGRESS',
        });
        const decision = await this.planApprovalCallback(plan, { critique });

        if (!decision.approved) {
          const output = 'Plan rejected in the boardroom — nothing was executed. Rephrase the request or adjust the plan with a new prompt.';
          this.setStatus('COMPLETED', output);
          this.sendStatusUpdate({ progressPct: 100, currentAction: 'Plan rejected by user', status: 'IN_PROGRESS', output });
          return { output, t2Results: [], taskId: this.taskId, complexity: plan.complexity };
        }

        // Apply a user-edited plan directly (no LLM re-decompose).
        if (decision.editedPlan?.sections?.length) {
          plan = decision.editedPlan;
          try { this.validatePlan(plan); } catch { /* best-effort: keep user edits even if thin */ }
          this.emit('plan', { taskId: this.taskId, plan });
        }

        // A steering note re-plans and re-asks, until the round cap.
        if (decision.note?.trim() && round < maxRounds) {
          round++;
          this.log(`Boardroom note — re-planning (round ${round}/${maxRounds}): ${decision.note}`);
          plan = await this.planned(() => this.decomposeTask(
            `${this.now(enrichedPrompt)}\n\nBoard guidance (must be followed in the plan): ${decision.note}`,
            systemContext,
          ));
          this.emit('plan', { taskId: this.taskId, plan });
          continue; // re-ask with the revised plan
        }

        break; // approved with no further revision → proceed
      }
    }

    // ── Cancellation checkpoint: after planning, before T2 dispatch ──
    this.throwIfCancelled();

    // Check by running: acceptance tests written from the request and the
    // approved plan, before any worker starts (acceptance-checks.ts).
    const steering = this.router.getSteering?.();
    const write = () => this.writeAcceptanceChecks(this.now(enrichedPrompt), plan);
    this.acceptance = steering ? await steering.testWith(steering.changes().map((c) => c.id), write) : await write();
    if (this.acceptance) {
      plan = withAcceptanceChecks(plan, this.acceptance);
      this.emit('plan', { taskId: this.taskId, plan });
    }

    // What the planned files were before any section ran: the final answer names
    // only the ones this run changed (filesOnDisk). Taken before the dispatch, so a
    // file the first pass makes counts as made (Codex on #400).
    await this.noteFilesBefore(plan.sections);

    // Step 3: Dispatch T2 managers in parallel
    let allT2Results = await this.dispatchT2Managers(plan.sections);

    // Somebody who made none of it goes over the whole (second-look.ts). The review is for when that
    // can't be, or does not come to its end.
    // Kept apart from the work: what it says holds only for the work as it saw it.
    let looks = await this.lookAgain(userPrompt);

    // Step 4: T1 Reviewer Phase — corrective re-plan passes with early-stop.
    let pass = 1;
    const maxReplanPasses = this.config.maxReplanPasses ?? 2;
    const okCount = (rs: T2Result[]) => rs.filter(producedOutput).length;
    // Did the loop end with a verdict the client has already been told about?
    // Only the approval path sends one. The other two exits — the no-progress
    // break and the pass limit running out — leave the last REJECTION standing,
    // and the client carries the last review forward across updates that omit
    // the field. See the clear below.
    let reviewSettled = false;
    // What the last review found, for the next one to check: asked afresh, a model finds other things each time.
    let rejected: { verdict: ReviewVerdict; heard: number } | undefined;
    // What the last pass made. One that failed before it is what that pass was for.
    let lastPass = allT2Results;
    // Wrapping up: what is done is what the answer is written from. A review
    // could only ask for more work, and the correction plan it leads to would
    // be refused.
    // Every section planned so far, fix passes included: the files they named
    // are what a fix pass is shown as already on disk.
    const plannedSections = [...plan.sections];
    while (pass <= maxReplanPasses && !this.router.isWrappingUp?.()) {
      // What the user has asked for in sections already handed in, first.
      await this.workChangesIn();
      allT2Results = this.latest(allT2Results);
      const heard = this.changesHeard;
      looks = this.stillHold(looks);
      // Whoever has tried the work has the last word on it. A reader after that found nothing which
      // made it better in twelve measured runs, and in nine had it done again: what the one put in
      // the other took out as not asked for, in turns. Only what was neither tried nor opened is
      // still for a reader, and a section that failed is done again in any case.
      const unseen = looks.length ? this.unseenBy(looks, allT2Results, this.now(enrichedPrompt)) : undefined;
      if (unseen && !unseen.texts.length && !unseen.unsure.length && !unseen.gone.length && !unseen.sections.length && !this.latest(lastPass).some((r) => r.status === 'FAILED')) {
        await this.router.getSteering?.()?.settled();
        if (this.changesHeard !== heard) continue;
        this.log('Tried by somebody who made none of it; no review by reading.');
        break;
      }
      const reviewResult = await this.reviewT2Outputs(this.now(enrichedPrompt), plan, allT2Results, {
        lastPass: this.latest(lastPass),
        // All of it is looked at again when the user has asked for something since.
        ...(rejected?.heard === heard ? { earlier: rejected.verdict } : {}),
        ...(unseen ? { only: unseen } : {}),
      });
      // Something was asked for while it was being reviewed: the work is not what the review saw.
      await this.router.getSteering?.()?.settled();
      if (this.changesHeard !== heard) continue;
      if (reviewResult.unfinished) {
        // Neither passed nor turned down. What is there is what the answer is written from.
        this.log('T1 Review gave no verdict; going on with the work as it is.');
        this.sendStatusUpdate({ progressPct: 80 + (pass * 5), currentAction: 'The final check could not be finished', status: 'IN_PROGRESS' });
        break;
      }
      if (reviewResult.approved) {
        const { unseen } = reviewResult;
        this.log(unseen ? `T1 Review passed, but for what was too long to show: ${unseen.join('; ')}.` : 'T1 Review passed.');
        // Sent so the UI can drop a rejection card from the previous pass.
        // Without it the client has no way to tell "this pass approved" from
        // "this update simply carries no review", and the old gaps sit on
        // screen saying "replanning" while the run assembles an accepted
        // result.
        this.sendStatusUpdate({
          progressPct: 80 + (pass * 5),
          currentAction: unseen ? `Checked, but for what was too long to show: ${unseen.join('; ')}`.slice(0, 160) : 'Review passed',
          status: 'IN_PROGRESS',
          review: reviewResult,
        });
        reviewSettled = true;
        break;
      }

      this.log(`T1 Review rejected outputs. Replanning (Pass ${pass}/${maxReplanPasses}). Reason: ${reviewResult.reason}`);
      // The SUMMARY goes on the status line — the gaps travel beside it as
      // data. This field is rendered unclamped by the web chat's status
      // button, so a paragraph here is a paragraph on screen.
      this.sendStatusUpdate({
        progressPct: 80 + (pass * 5),
        currentAction: reviewStatusLine(reviewResult, pass, maxReplanPasses),
        status: 'IN_PROGRESS',
        review: reviewResult,
      });

      // A failed section says nothing of the others, which nobody has looked at then.
      if (!reviewResult.failedOnly) rejected = { verdict: reviewResult, heard };
      const okBefore = okCount(allT2Results);
      // Ground the correction call in what's actually done — otherwise "Do not
      // repeat successful sections" is an unverified instruction with nothing
      // behind it, and brand-new T2/T3 instances (dispatchT2Managers below)
      // have no memory of prior delegations, so the correction plan can (and
      // did) re-emit sections that already completed.
      const completedSummary = this.summarizeCompletedSections(allT2Results);
      // What the earlier pass left on disk. A section that failed part-way is
      // not in the summary above, yet its files are there: without this the
      // fix pass planned them again from scratch (a story written twice, paid
      // for twice) instead of finishing what was there.
      const onDisk = await this.filesOnDisk(plannedSections);
      const correctionContext = [systemContext, completedSummary, onDisk].filter(Boolean).join('\n\n') || undefined;
      let correctionPlan: TaskPlan;
      try {
        correctionPlan = await this.planned(() => this.decomposeTask(`The previous execution plan failed to fully satisfy the original goal or encountered errors.
Review reason: ${reviewResult.reason}

Original goal: ${this.now(enrichedPrompt)}

Create a CORRECTION PLAN that contains only the new sections needed to fix the issues. Do not repeat successful sections. Whoever does them is given the work done so far, so say what to change or add in it, and never ask for what is there to be made again.${onDisk ? ' Files listed as already in the workspace are there now: plan to check, fix or finish them where they are, and write one again from scratch only when the review says it is wrong.' : ''}`, correctionContext));
      } catch (err) {
        // The budget ran down to the answer's reserve during the review: write
        // the answer from what is done rather than lose it.
        if (isBudgetStop(err)) break;
        throw err;
      }

      // Named as fixes, so a re-run of a section that failed doesn't look like the
      // same section twice on every screen.
      // A fix pass keeps the tests in force and runs them again after its own sections.
      const corrected = this.acceptance ? withAcceptanceChecks(correctionPlan, this.acceptance, `-fix-${pass}`) : correctionPlan;
      const fixSections = corrected.sections.map((sec) => ({ ...sec, sectionTitle: fixTitle(pass, sec.sectionTitle) }));
      plannedSections.push(...fixSections);
      await this.noteFilesBefore(fixSections, false);
      const correctionResults = await this.dispatchT2Managers(fixSections);
      allT2Results = [...allT2Results, ...correctionResults];
      lastPass = correctionResults;

      // What the fix changed has not been tried by anybody else yet, also when little came of it.
      const lookAtFix = await this.lookAgain(userPrompt, { reason: reviewResult.reason ?? '', pass });
      looks = lookAtFix;

      // Early-stop: a corrective pass that produced NO new successful/partial
      // section isn't converging — stop now with the best partial result instead
      // of burning further passes (and tokens) toward the budget cap.
      if (okCount(allT2Results) <= okBefore) {
        this.log('T1 Review: corrective pass made no net progress — stopping early with the best partial result.');
        break;
      }
      pass++;
    }

    // The last word on the work. From here on the answer is written, and what the user sends is for
    // the next run.
    do await this.router.getSteering?.()?.settled(); while (await this.workChangesIn());
    allT2Results = [...this.latest(allT2Results), ...this.stillHold(looks)];
    this.router.getSteering?.()?.close();

    this.sendStatusUpdate({
      progressPct: 95,
      currentAction: 'Compiling final output',
      status: 'IN_PROGRESS',
      // Clear a rejection the loop stopped on rather than resolved.
      //
      // Approval sends its own verdict and needs nothing here. The other two
      // exits do: the corrective pass that made no net progress, and the pass
      // limit running out. Both leave the last rejection as the newest review
      // the client saw, so its card kept saying "replanning, pass N of M"
      // while the run compiled — describing a loop that had already stopped.
      //
      // `null`, not an approval: those gaps were never addressed and saying
      // they were would be a lie the final output has to carry. Null says only
      // that no review is in flight, which is the true statement.
      ...(reviewSettled ? {} : { review: null }),
    });

    // Step 5: Compile final output
    const written = await this.compileFinalOutput(this.now(userPrompt), plan, allT2Results, plannedSections);
    // Not left to the model that writes the answer.
    const output = this.lookBegun && !allT2Results.some((r) => r.sectionId.startsWith(SECOND_LOOK_SECTION_ID)) ? `${written}\n\n---\n\n${this.lookNote}` : written;

    this.setStatus('COMPLETED', output);
    this.sendStatusUpdate({ progressPct: 100, currentAction: 'Task complete', status: 'IN_PROGRESS', output });

    return { output, t2Results: allT2Results, taskId: this.taskId, complexity: plan.complexity };
  }

  // ── What the user asks for while the run is going on ──

  /**
   * The second look, as a section of its own: at the whole, or after a fix pass at what that changed.
   * [] when it is not taken, or did not come to its end (lookedThrough). That is no fault of the
   * work, which the review would otherwise send back for it.
   */
  private async lookAgain(userPrompt: string, fix?: { pass: number; reason: string }): Promise<T2Result[]> {
    if (!mayLookAgain(this.router, this.toolRegistry, this.config, true)) return [];
    const before = this.lookBegun;
    this.lookBegun = true;
    await hideFromGit(this.toolRegistry);
    const section = secondLookSection({
      request: this.now(userPrompt),
      rules: [...new Set([...checklistRules(latestMessage(userPrompt)), ...this.impliedRequirements])],
      dir: acceptanceDirFor(this.taskId),
      files: workTouched(this.router, this.toolRegistry),
      ...(fix && before ? { since: fix.reason } : {}),
      skills: this.router.getSkills?.()?.used(),
    }, fix ? `-fix-${fix.pass}` : '');
    if (fix) section.sectionTitle = fixTitle(fix.pass, section.sectionTitle);
    // It is not handed what the sections say of themselves, nor told that it builds on them: it sees for itself.
    const looks = await this.dispatchT2Managers([{ ...section, impliedRequirements: [] }]);
    if (this.cameToTheirEnd(looks)) return looks;
    this.lookNote = unfinishedNote(looks.flatMap((r) => r.t3Results));
    return [];
  }

  /**
   * The second looks as they are after what the user asked for since. None when one did not come to
   * its end, or when the work was changed after them and nobody has looked again.
   */
  private stillHold(looks: T2Result[]): T2Result[] {
    const now = this.latest(looks);
    return !this.testsOutOfDate && this.cameToTheirEnd(now) ? now : [];
  }

  private cameToTheirEnd(looks: readonly T2Result[]): boolean {
    const work = theWork(this.taskId, this.router, this.toolRegistry);
    return looks.every((r) => producedOutput(r) && r.t3Results.some((w) => lookedThrough(w, work)));
  }

  /**
   * What a second look has not seen: texts it never read with the sections that wrote them, and
   * sections whose answer is all they made or that were never started. And texts that it removed,
   * which somebody may have asked for.
   */
  private unseenBy(looks: readonly T2Result[], results: readonly T2Result[], request: string): Unseen {
    const workers = looks.flatMap((r) => r.t3Results);
    const read = new Set(workers.flatMap((w) => w.read ?? []));
    const { theirs, maybe } = this.filesOfRun(request);
    // A database that the work left when it was tried is nobody's; one that was to be filled is somebody's.
    const asked = (f: string) => !isLeftBehind(f) || this.askedFor(request)(f);
    const texts = theirs.filter((f) => isToRead(f) && asked(f) && !read.has(f) && !(isLeftBehind(f) && triedIt(workers, f, { root: this.toolRegistry.getWorkspaceRoot?.() ?? '', files: [...theirs, ...maybe] })));
    const there = new Set([...theirs, ...maybe]);
    const gone = [...new Set(workers.flatMap((w) => w.removed ?? []))].filter((f) => !there.has(f) && asked(f));
    const wrote = new Set(results.filter((r) => !r.sectionId.startsWith(SECOND_LOOK_SECTION_ID)).flatMap((r) => r.t3Results.flatMap((w) => w.wrote ?? [])));
    const unsure = maybe.filter((f) => wrote.has(f) && isToRead(f) && !isLeftBehind(f) && !read.has(f));
    const left = new Set([...texts, ...gone, ...unsure]);
    return {
      texts, gone, unsure,
      // Of a section only the workers that this is so of: its programs have been tried.
      sections: results.flatMap((r) => {
        if (r.sectionId.startsWith(SECOND_LOOK_SECTION_ID)) return [];
        // One that was never started, as what it builds on had failed, made nothing that could have
        // been tried. A repair of the other does not mean that somebody has done this one since.
        if (r.status === 'BLOCKED' || r.status === 'ESCALATED') return r.userSkipped ? [] : [r];
        if (!producedOutput(r)) return [];
        const open = r.t3Results.filter((w) => !w.wrote?.length || w.wrote.some((f) => left.has(f)));
        return open.length === r.t3Results.length ? [r] : open.length ? [{ ...r, t3Results: open, sectionSummary: '' }] : [];
      }),
    };
  }

  /** Whether a file is in the plan, or the request calls it by its name. */
  private askedFor(request: string): (file: string) => boolean {
    const planned = new Set(this.parts.flatMap((p) => p.section.t3Subtasks.flatMap((t) => t.files ?? [])).map((f) => f.replace(/\\/g, '/').replace(/^\.\//, '')));
    const words = new Set(request.split(/[\s"'`,;:()<>[\]]+/).map((w) => w.replace(/\.$/, '').split('/').at(-1)!));
    return (file) => planned.has(file) || words.has(file.split('/').at(-1)!);
  }

  private filesOfRun(request: string): { theirs: string[]; maybe: string[] } {
    const { sure, maybe } = workTouched(this.router, this.toolRegistry);
    // What was asked for is theirs, also when a script of theirs wrote it.
    const asked = this.askedFor(request);
    return { theirs: [...sure, ...maybe.filter(asked)], maybe: maybe.filter((f) => !asked(f)) };
  }

  /** The request as it stands: every plan, review and answer from now on is made from this. */
  private now(request: string): string {
    return withChanges(request, this.router.getSteering?.()?.changes());
  }

  /** Make a plan from the request as it stands, with all that was asked for so far in it. */
  private planned(plan: () => Promise<TaskPlan>): Promise<TaskPlan> {
    const steering = this.router.getSteering?.();
    return steering ? steering.planWith(steering.changes().map((c) => c.id), plan) : plan();
  }

  workParts(): WorkPart[] {
    return this.parts.filter((p) => !isCheck(p)).map((p) => ({
      id: p.id, title: p.section.sectionTitle, about: p.section.description,
      state: this.takenUp.has(p) || (p.work && !p.result) ? 'working' : p.result ? 'done' : 'waiting',
    }));
  }

  /** The user has asked for a change: known here at once, and passed to the managers it is for. */
  takeChange(change: UserChange, ids: readonly string[]): void {
    const parts = this.parts.filter((p) => ids.includes(p.id));
    this.changesHeard += parts.length;
    this.sendStatusUpdate({
      progressPct: this.progress, status: 'IN_PROGRESS',
      currentAction: parts.length ? `Passed your change to ${parts.map((p) => p.section.sectionTitle).join(' and ')}` : 'Your change goes into the plan',
    });
    for (const part of parts) if (!part.manager.takeChange(change)) this.toTakeUp.add(part);
    // At once, where work goes on side by side. What is left is done before the next review.
    if (this.router.getT3ExecutionMode?.() !== 'sequential') this.takeUpAgain();
  }

  private takeUpAgain(): void {
    if (this.router.isWrappingUp?.()) return;
    const oneByOne = this.router.getT3ExecutionMode?.() === 'sequential';
    for (const part of baseFirst([...this.toTakeUp], (p) => p.section.sectionId, (p) => p.section.dependsOn ?? [])) {
      if (this.takenUp.has(part)) continue;
      this.toTakeUp.delete(part);
      // After what it builds on, or after all before it where one model does all the work.
      const first = [...this.takenUp].filter(([p]) => oneByOne || part.section.dependsOn?.includes(p.section.sectionId)).map(([, work]) => work);
      const again = Promise.allSettled(first).then(() => this.takeUp(part)).finally(() => { this.takenUp.delete(part); });
      this.takenUp.set(part, again);
      again.catch(() => undefined); // awaited, and its failure dealt with, in workChangesIn
    }
  }

  /**
   * Until none of these sections is being taken up again, or waits to be: where one model does all
   * the work, that is begun between two sections, here, and nothing else goes on meanwhile.
   */
  private async stillTakenUp(sectionIds: readonly string[] = []): Promise<void> {
    const named = (p: Part) => sectionIds.includes(p.section.sectionId);
    if ([...this.toTakeUp].some(named)) this.takeUpAgain();
    const oneByOne = this.router.getT3ExecutionMode?.() === 'sequential';
    await Promise.allSettled([...this.takenUp].filter(([p]) => oneByOne || named(p)).map(([, work]) => work));
  }

  private async takeUp(part: Part): Promise<void> {
    const before = await part.work;
    // A section with nothing to change yet: the review sends for it again, with the change in the request.
    if (!before?.t3Results.length) return;
    this.handOn(part);
    this.handIn(part, await part.manager.workIn(part.result ?? before), part.result ?? before);
    // What builds on it is told what it is now, and gone over when it was done already.
    for (const p of this.parts) if (p.work && p.base.includes(part) && this.handOn(p) && p.result) this.toTakeUp.add(p);
    if (this.router.getT3ExecutionMode?.() !== 'sequential') this.takeUpAgain();
  }

  /** Give a section what it builds on, as that is now. False when it has it already. */
  private handOn(part: Part): boolean {
    const now = handOver(part.base.flatMap((p) => p.result ?? []), handoverRoom(this.router.getModelForTier?.('T3')?.contextWindow));
    // What it had, and nothing has come of since, is said to be gone: left out, the old one would stand.
    for (const { from } of part.handover) if (!now.some((h) => h.from === from)) now.push({ from, output: NO_LONGER });
    if (now.length === part.handover.length && now.every((h, i) => h.output === part.handover[i]!.output)) return false;
    part.handover.splice(0, part.handover.length, ...now);
    return true;
  }

  private handIn(part: Part, result: T2Result, before?: T2Result): void {
    part.result = result;
    if (before && before !== result) {
      this.replaced.set(before, result);
      if (!isCheck(part)) this.testsOutOfDate = true;
      this.emit('section:complete', { id: part.id, title: result.sectionTitle, status: result.status, output: result.sectionSummary, revised: true });
    }
    for (const c of result.changes ?? []) if (c.in) this.router.getSteering?.()?.workedIn(c.id, part.id);
  }

  /** The changes to sections that had been handed in, worked in. False when there were none. */
  private async workChangesIn(): Promise<boolean> {
    let any = false;
    while (this.takenUp.size || (this.toTakeUp.size && !this.router.isWrappingUp?.())) {
      any = true;
      this.throwIfCancelled();
      this.takeUpAgain();
      await Promise.all(this.takenUp.values());
    }
    // The tests ran on the work as it was before, whenever that was redone: a review may have gone on meanwhile.
    const tests = this.parts.filter((p) => isCheck(p) && p.result?.t3Results.length).at(-1);
    const change = this.router.getSteering?.()?.changes().at(-1);
    if (!this.testsOutOfDate || !tests || !change || this.router.isWrappingUp?.()) return any;
    this.testsOutOfDate = false;
    tests.manager.takeChange(change, isSecondLook(tests) ? LOOK_ONCE_MORE : RUN_TESTS_AGAIN);
    await this.takeUp(tests);
    return true;
  }

  /** Results as they are after what the user asked for was worked in. */
  private latest(results: T2Result[]): T2Result[] {
    return results.map((r) => {
      let now = r;
      for (let next = this.replaced.get(now); next; next = this.replaced.get(now)) now = next;
      return now;
    });
  }

  /** A section with the user's request and the planner's requirements, unless it carries its own. */
  private withRequestContext(section: T1ToT2Assignment): T1ToT2Assignment {
    return {
      ...section,
      ...(this.originalRequest ? { originalRequest: section.originalRequest ?? this.originalRequest } : {}),
      ...(this.impliedRequirements.length ? { impliedRequirements: section.impliedRequirements ?? this.impliedRequirements } : {}),
    };
  }

  /** The unstated requirements the last run added before planning, for a summary of what was checked. */
  getImpliedRequirements(): readonly string[] {
    return this.impliedRequirements;
  }

  getEscalations(): EscalationPayload[] {
    return [...this.escalations];
  }

  // ── Private ──────────────────────────────────

  private async reviewT2Outputs(
    originalPrompt: string,
    plan: TaskPlan,
    t2Results: T2Result[],
    /** After a fix pass: what that made, and what the last review found, for which it was made. */
    { lastPass = t2Results, earlier, only }: { lastPass?: T2Result[]; earlier?: ReviewVerdict; /** All else is settled (unseenBy). */ only?: Unseen } = {},
  ): Promise<ReviewVerdict> {
    // FAILED only, deliberately not BLOCKED. A blocked section was never
    // attempted, so it has no error of its own to report — and the section that
    // DID fail is already in this list, which is the one the corrective pass
    // needs to act on. Counting blocked ones too used to pad this message with
    // N sections that had nothing wrong with them.
    // And only of the last pass: a fix may have made what one before it did not.
    const failedSections = lastPass.filter(r => r.status === 'FAILED');
    if (failedSections.length > 0) {
      // A hard failure is already structured — one gap per failed section,
      // attributed to it. No model call needed to say what a thrown error was.
      const gaps = failedSections.map((sec) => ({
        title: `${sec.sectionTitle} failed to produce output`,
        sections: [sec.sectionTitle],
        ...(sec.issues.length ? { detail: sec.issues.join('; ') } : {}),
      }));
      const summary = failedSections.length === 1
        ? `${failedSections[0]!.sectionTitle} failed entirely`
        : `${failedSections.length} sections failed entirely`;
      return {
        approved: false,
        failedOnly: true,
        summary,
        gaps,
        reason: [summary, ...gaps.map((g, i) => `${i + 1}. ${g.title}${g.detail ? ` ${g.detail}` : ''}`)].join('\n'),
      };
    }

    // The work itself, and its manager's summary only where the work is too long to show whole. A
    // summary leaves things out, and the review took what it left out for missing: a team of six
    // whose summary named two was sent back as incomplete, and the fix pass made up another four.
    const made = this.filesOfRun(originalPrompt);
    const settled = only ? settledLine(made.theirs.filter((f) => !only.texts.includes(f)), t2Results.filter((r) => !only.sections.some((s) => s.sectionId === r.sectionId)).map((r) => r.sectionTitle), only.gone) : '';
    const options = {
      ...(earlier ? { earlier: earlier.gaps } : {}),
      more: `${this.acceptance ? acceptanceReviewLine(this.acceptance, acceptanceStatus(t2Results, this.acceptance)) : ''}${settled}`,
    };
    // Only here, after the sections that failed: those are done again whoever has seen the others.
    if (only) t2Results = only.sections;
    const beside = finalReviewPrompt(originalPrompt, '', { ...options, cut: true }).length + t2Results.length * 300;
    const window = this.router.getModelForTier?.('T1')?.contextWindow ?? 0;
    const room = reviewRoom(window, beside);
    const files = await filesForReview(this.toolRegistry, only ? { theirs: only.texts, maybe: only.unsure } : made, Math.floor(room / 2)).catch(() => '');
    const work = workOf(t2Results, room - files.length, originalPrompt);

    // A section can be PARTIAL for two very different reasons: the pipeline
    // fell short, or the user was asked about an escalation and explicitly
    // chose "skip this section, keep what it produced". The reviewer only
    // ever sees the text below — without this note it cannot tell
    // the two apart, and would flag the second as a deficiency and generate a
    // correction plan that redoes exactly the work the user just chose to
    // stop. Kept IN the prompt (not filtered out) so its absence doesn't
    // itself read as a gap; the note tells the reviewer what the silence means.
    const steering = this.router.getSteering?.();
    const sectionsText = t2Results
      .map((r, i) => {
        const skipNote = r.userSkipped
          ? '\n[The user was asked to retry or skip this section and explicitly chose to SKIP it. This is an intentional decision, not a failure — do not cite it as a reason to reject.]'
          : '';
        const part = r.status === 'BLOCKED' ? this.parts.find((p) => p.section.sectionId === r.sectionId)?.section : undefined;
        const notStarted = part ? `\n[This part was not started, as what it builds on had failed by then. It was to do this: ${part.description.slice(0, 600)}\nSomebody may have done it since, in a part named "Fix …": see whether what it was to make is there.]` : '';
        // Without one the user has taken back since the section was handed in.
        const changeNotes = (r.changes ?? []).filter((c) => !steering || steering.stands(c.id)).map((c) => `\n[While the work was going on the user asked for: "${c.text}". ${c.in
          ? 'This section has worked it in.' : 'Whether it is in this section could not be confirmed: look for it.'}]`).join('');
        return `**${r.sectionTitle}**\n<work>\n${work[i] || 'Nothing was made.'}\n</work>${followsNote(this.t2Managers.get(r.sectionId)?.follows().flat() ?? [])}${skipNote}${notStarted}${changeNotes}`;
      })
      .join('\n\n');

    const prompt = finalReviewPrompt(originalPrompt, sectionsText, { ...options, files, cut: work.some(isCut) });

    const ask = async (messages: ConversationMessage[], maxTokens = REVIEW_TOKENS) => (await this.generateTracked('T1', {
      messages,
      systemPrompt: this.systemPromptOverride + 'You review work before it is handed over. You are careful and fair.',
      // With room for a model that thinks first.
      maxTokens,
      temperature: 0,
    })).content;
    try {
      const said = await ask([{ role: 'user', content: prompt }]);
      const verdict = parseReviewResponse(said);
      if (!verdict.unfinished || this.router.isWrappingUp?.()) return verdict;
      if (!said.trim()) return parseReviewResponse(await ask([{ role: 'user', content: `${prompt}\n\nKeep it short.` }]));
      // Where the work and what was found in it are more than its model can read, what was found has to do.
      const whole = prompt.length + said.length + VERDICT_PROMPT.length <= promptRoom(window, REVIEW_TOKENS);
      const answer = whole ? REVIEW_TOKENS : Math.min(REVIEW_TOKENS, Math.floor(window / 4));
      const again = whole ? prompt : finalReviewPrompt(originalPrompt, WORK_LEFT_OUT, options);
      const found = whole ? said : findingsWithin(said, promptRoom(window, answer) - again.length - VERDICT_PROMPT.length);
      if (found === null) return UNFINISHED;
      // Read together with what it had found: also what it could not see.
      return parseReviewResponse(`${said}\n${await ask([{ role: 'user', content: again }, { role: 'assistant', content: found }, { role: 'user', content: VERDICT_PROMPT }], answer)}`);
    } catch {
      // Not turned down when it can't be asked, to avoid infinite loops on rate limits.
      return UNFINISHED;
    }
  }

  /**
   * The first plan of a Thorough run. Where the router names two models
   * (planningPair), a cheaper one drafts it and the strongest one checks it:
   * an approved draft costs the strong model a one-word answer, and a weak
   * draft (the planner Auto picked was a small model on one benchmark run, and
   * that run missed checks) is corrected by it. Otherwise one call, as before.
   */
  private async planWithReview(prompt: string, systemContext?: string): Promise<TaskPlan> {
    const pair = await this.router.planningPair?.(prompt).catch(() => null);
    if (!pair) return this.decomposeTask(prompt, systemContext);
    // Cancellation and a budget stop end the run; any other failure of one of
    // the two calls (a provider down after its retries) falls back to what
    // there is: the planner's usual single call, or the validated draft.
    const mustStop = (err: unknown) => err instanceof CascadeCancelledError || isBudgetStop(err);
    // Named as they start: until one has answered, the label was that of whoever answered before.
    const atWork = (m: ModelInfo) => this.setServingModel(`${m.provider}:${m.id}`);
    atWork(pair.drafter);
    this.sendStatusUpdate({ progressPct: 7, currentAction: `Drafting the plan (${pair.drafter.id})`, status: 'IN_PROGRESS' });
    let draft: TaskPlan;
    try {
      draft = await this.decomposeTask(prompt, systemContext, { model: pair.drafter });
    } catch (err) {
      if (mustStop(err)) throw err;
      this.log(`Plan draft by ${pair.drafter.id} failed (${err instanceof Error ? err.message : String(err)}); planning in one call.`);
      return this.decomposeTask(prompt, systemContext);
    }
    // A draft that fell back to one section is no draft: the reviewer plans.
    if (draft.reasoning === FALLBACK_PLAN_REASONING) return this.decomposeTask(prompt, systemContext, { model: pair.reviewer });
    atWork(pair.reviewer);
    this.sendStatusUpdate({ progressPct: 9, currentAction: `Checking the plan (${pair.reviewer.id})`, status: 'IN_PROGRESS' });
    let reviewed: TaskPlan;
    try {
      reviewed = await this.decomposeTask(prompt, systemContext, { model: pair.reviewer, draft });
    } catch (err) {
      if (mustStop(err)) throw err;
      this.log(`Plan review by ${pair.reviewer.id} failed (${err instanceof Error ? err.message : String(err)}); going ahead with the draft.`);
      return draft;
    }
    this.log(reviewed === draft
      ? `Plan drafted by ${pair.drafter.id}, approved by ${pair.reviewer.id}.`
      : `Plan drafted by ${pair.drafter.id}, corrected by ${pair.reviewer.id}.`);
    return reviewed;
  }

  /**
   * Writes this run's acceptance tests into the workspace (acceptance-checks.ts),
   * or returns null and the run goes on without them: when they are off
   * (`acceptanceChecks: false`), the run is wrapping up, nothing in it can write
   * files, its files are on another machine, the call would take more than a
   * tenth of a capped run's work budget, or the planner skipped them.
   */
  private async writeAcceptanceChecks(goal: string, plan: TaskPlan): Promise<AcceptanceChecks | null> {
    if (this.config.acceptanceChecks === false || this.router.isWrappingUp?.()) return null;
    // The work is tried afterwards, by somebody who sees more in it than a plan does.
    if (secondLookIsOn(this.toolRegistry, this.config)) return null;
    const tools = this.toolRegistry.getToolDefinitions?.().map((t) => t.name) ?? [];
    if (!canProduceFiles(tools)) return null;
    if (this.toolRegistry.getTool?.('file_write')?.remote) return null;
    const workUsd = this.router.runBudget?.().workRemainingUsd;
    if (workUsd != null && plannedCallUsd(this.router.getModelForTier?.('T1')) > workUsd * 0.1) return null;
    this.sendStatusUpdate({ progressPct: 11, currentAction: 'Writing acceptance tests', status: 'IN_PROGRESS' });
    try {
      const dir = acceptanceDirFor(this.taskId);
      const result = await this.generateTracked('T1', {
        messages: [{ role: 'user', content: acceptanceChecksPrompt(goal, plan, dir) }],
        systemPrompt: this.systemPromptOverride + 'You write precise, minimal acceptance tests from a specification.',
        maxTokens: 8000,
        temperature: 0,
      });
      const checks = parseAcceptanceChecks(result.content ?? '', dir);
      if (!checks) return null;
      // Written as a file tool writes, into this run's own folder
      // (writeGuardedWorkspaceFile: confined, never protected, never over a file).
      if (!(await writeGuardedWorkspaceFile(this.toolRegistry, checks.path, checks.content))) return null;
      await hideFromGit(this.toolRegistry);
      this.log(`Acceptance tests written to ${checks.path}; run with: ${checks.command}`);
      return checks;
    } catch (err) {
      if (isBudgetStop(err)) throw err;
      return null;
    }
  }

  /**
   * Asks once, before planning, for the requirements a careful professional
   * would follow though the request doesn't state them. Off with
   * `impliedRequirements: false`. A failed or unreadable answer adds none:
   * this step can make a plan better, never stop a run.
   */
  private async deriveImpliedRequirements(request: string): Promise<string[]> {
    if (this.config.impliedRequirements === false || this.router.isWrappingUp?.()) return [];
    // Under a tight cost cap the work comes first: a call that would take more
    // than a tenth of what is left for work is skipped (on a $0.10 run it took
    // the money for the one worker the plan could afford).
    const workUsd = this.router.runBudget?.().workRemainingUsd;
    // Skipped for the budget: the built-in checklists for this kind of work
    // (domain-checklists.ts) cost nothing and stand in.
    // Only for a request to build or change something: keywords in a question
    // ("explain how the payments API works") are not requirements to meet.
    const fallback = () => (looksLikeBuildRequest(request) ? checklistRules(latestMessage(request)).slice(0, MAX_IMPLIED_REQUIREMENTS) : []);
    if (workUsd != null && plannedCallUsd(this.router.getModelForTier?.('T1')) > workUsd * IMPLIED_REQUIREMENTS_MAX_WORK_SHARE) return fallback();
    this.sendStatusUpdate({ progressPct: 5, currentAction: 'Listing unstated requirements', status: 'IN_PROGRESS' });
    try {
      const result = await this.generateTracked('T1', {
        messages: [{ role: 'user', content: impliedRequirementsPrompt(request) }],
        systemPrompt: this.systemPromptOverride + 'You are a careful senior engineer reviewing a request before work starts.',
        maxTokens: 800,
        temperature: 0,
      });
      const found = parseImpliedRequirements(result.content);
      if (found.length) this.log(`Unstated requirements added before planning:\n${found.map((r) => `- ${r}`).join('\n')}`);
      return found;
    } catch (err) {
      if (isBudgetStop(err)) throw err;
      // The call failed: the checklists stand in, rather than nothing.
      return fallback();
    }
  }

  /**
   * A first look at the person's images, for planning: what they show and how
   * they bear on the task. Made by a model that can see them whether or not
   * the planner's own model can (the call requires vision; it used to be
   * skipped, and the images dropped, when the planner's model could not see).
   * It is a description to plan from, not the answer: the workers look at the
   * images themselves (view_image), as closely as the task needs.
   */
  private async analyzeImages(prompt: string, images: ImageAttachment[]): Promise<string> {
    const messages: ConversationMessage[] = [{
      role: 'user',
      content: [
        { type: 'text', text: `Here is a task and the images the user gave with it.\n\n<task>\n${prompt}\n</task>\n\nDescribe each image in detail as it bears on the task: what is in it, where (as fractions of the image, e.g. "lower left, around x 0.2, y 0.7"), and anything small, hidden or unclear that should be looked at more closely. If the task asks to find something, say where it may be and how sure you are; do not claim to have found it if you have not.` },
        ...images.map((img) => ({ type: 'image' as const, image: img })),
      ],
    }];

    try {
      const result = await this.generateTracked('T1', { messages, maxTokens: 1200 }, undefined, true);
      const text = (result.content ?? '').trim();
      return text ? `${prompt}\n\n[A first look at the images, for planning; workers should look themselves: ${text}]` : prompt;
    } catch (err) {
      if (isBudgetStop(err)) throw err;
      // No model could look: the request still names the images' paths.
      return prompt;
    }
  }

  /**
   * Automated reviewer pass: a single T1 critique of the plan before the user
   * sees it (planReview.autoReviewer). Best-effort — returns null on any error
   * so it never blocks the approval gate.
   */
  private async reviewPlan(plan: TaskPlan, goal: string): Promise<string | null> {
    try {
      const sections = plan.sections
        .map((s, i) => `${i + 1}. ${s.sectionTitle} — ${s.description} (${s.t3Subtasks?.length ?? 0} subtasks${s.dependsOn?.length ? `, depends on: ${s.dependsOn.join(', ')}` : ''})`)
        .join('\n');
      const prompt = `You are a senior engineer reviewing an execution plan BEFORE it runs.

GOAL:
${goal}

PLAN (${plan.complexity}, ${plan.sections.length} sections):
${sections}

In 3-5 terse bullets, flag the most important RISKS, GAPS, or over-/under-decomposition the operator should weigh before approving. If the plan is sound, say so in one line. Output plain-text bullets only - no preamble.`;
      const result = await this.generateTracked('T1', {
        messages: [{ role: 'user', content: prompt }],
        systemPrompt: 'You are a concise, critical plan reviewer. Be specific and brief.',
        maxTokens: 400,
      });
      const text = (result.content ?? '').trim();
      return text.length ? text : null;
    } catch {
      return null; // reviewer is advisory — never block the gate
    }
  }

  /** Structured, grounded summary of what's already done — used to keep
   * corrective replan passes from re-emitting completed sections. */
  /**
   * The files the sections planned so far named that are in the workspace now,
   * with their sizes: names and sizes only, never their contents. The names
   * are the plan's own, already shown to the planner.
   */
  /**
   * Records each planned file as it is before its sections run. `fresh`: the
   * run's first plan, which forgets an earlier run's record. A fix pass adds
   * the files it newly plans and keeps the earlier entries (Codex on #400).
   */
  private async noteFilesBefore(sections: readonly T1ToT2Assignment[], fresh = true): Promise<void> {
    if (fresh) this.filesBefore.clear();
    const root = this.toolRegistry.getWorkspaceRoot?.() ?? process.cwd();
    for (const sec of sections) for (const sub of sec.t3Subtasks ?? []) for (const f of sub.files ?? []) {
      const abs = path.resolve(root, f);
      if (this.filesBefore.has(abs)) continue;
      const stat = await fs.stat(abs).catch(() => null);
      this.filesBefore.set(abs, stat?.isFile() ? stat.mtimeMs : null);
    }
  }

  /**
   * Whether this run wrote the file, by what is known of it: made during the
   * run, or changed and written by one of its workers (the run board). A recent
   * mtime alone is not enough (Codex on #395): a file saved just before the run,
   * or changed by another program during it, is not this run's.
   */
  private wroteThisRun(abs: string, mtimeMs: number, since: number): boolean {
    const board = this.router.getRunMemory?.(this.toolRegistry.getWorkspaceRoot?.() ?? process.cwd());
    const authored = board?.wroteThisRun?.(abs);
    if (authored) return true;
    // Not planned at the start (a fix pass's file): by time, with a second's slack
    // for filesystems that round mtimes, unless the board says no worker wrote it.
    // A command or script that ran may have written it under a name worked out
    // as it ran, which no worker's record holds (Codex on #400): its change counts.
    const unrecorded = !board || board.ranCommands?.() === true;
    if (!this.filesBefore.has(abs)) return mtimeMs >= since - 1000 && (authored !== false || unrecorded);
    const before = this.filesBefore.get(abs);
    if (before === null) return true;
    return mtimeMs !== before && unrecorded;
  }

  private async filesOnDisk(sections: readonly T1ToT2Assignment[], writtenSince?: number): Promise<string> {
    const root = this.toolRegistry.getWorkspaceRoot?.() ?? process.cwd();
    const named = new Set<string>();
    for (const sec of sections) for (const sub of sec.t3Subtasks ?? []) for (const f of sub.files ?? []) named.add(f);
    const found: string[] = [];
    for (const name of named) {
      const abs = path.resolve(root, name);
      const rel = path.relative(root, abs);
      if (!rel || leavesBase(rel)) continue;
      const stat = await fs.stat(abs).catch(() => null);
      // For the final answer, only what this run wrote: a file that was there
      // before it says nothing about whether the run made it.
      if (stat?.isFile() && (writtenSince === undefined || this.wroteThisRun(abs, stat.mtimeMs, writtenSince))) {
        found.push(`- ${rel.split(path.sep).join('/')} (${sizeLabel(stat.size)})`);
      }
      if (found.length >= 40) break;
    }
    if (!found.length) return '';
    if (writtenSince !== undefined) return `FILES THIS RUN WROTE (they are in the workspace now, including ones from sections that did not finish):\n${found.join('\n')}`;
    return `FILES ALREADY IN THE WORKSPACE (written by the earlier pass, including by sections that did not finish):\n${found.join('\n')}`;
  }

  private summarizeCompletedSections(results: T2Result[]): string {
    const done = results.filter(producedOutput);
    if (done.length === 0) return '';
    const lines = done.map((r) =>
      `- "${r.sectionTitle}" [${r.status}]: ${(r.sectionSummary || '(no summary)').slice(0, 300)}`);
    return `ALREADY COMPLETED SECTIONS (do not redo these — plan only what's still missing):\n${lines.join('\n')}`;
  }

  /**
   * `opts.model`: plan with this model rather than the tier's. `opts.draft`:
   * review a plan another model drafted (planWithReview): the same prompt,
   * with the draft after it, answered APPROVED when the draft stands, which
   * returns the draft, or with the corrected plan.
   */
  private async decomposeTask(prompt: string, systemContext?: string, opts?: { model?: ModelInfo; draft?: TaskPlan }): Promise<TaskPlan> {
    // Optional call: routers constructed without a WorldStateDB (tests, SDK
    // embedders) simply skip the world-state context instead of crashing.
    // world-state v2: prefer the queryable knowledge graph (compact, deduped,
    // relevance-filtered to this task) over replaying the entire linear log; fall
    // back to the linear log when no facts have been extracted yet.
    const db = this.router.getWorldStateDB?.();
    let worldStateContext = '';
    if (db) {
      // The plan goes to cloud models, the planner's and every tier's below:
      // facts are left out that may not leave (factMayLeave).
      const privacy = this.router.getPrivacyPaths?.();
      const knowledge = db.getFormattedKnowledge(prompt, undefined, (fact) => factMayLeave(fact, privacy, db.workspacePath));
      if (knowledge) {
        worldStateContext = `\n\nPROJECT KNOWLEDGE (relevant facts about this codebase):\n${knowledge}`;
      } else if (!privacy?.hasPolicies()) {
        // Not with privacy.paths rules: the log's entries say nothing of
        // which files they came from, so none can be shown to be free of a
        // local-only one — the check the facts above go through.
        const log = db.getFormattedState();
        if (log && log !== 'World State is currently empty.') {
          worldStateContext = `\n\nPROJECT WORLD STATE (Current architecture and recent changes):\n${log}`;
        }
      }
    }
    // What workers found about this machine (no git repository here, a command not
    // installed), so the plan doesn't ask for what can't be done. Checked against
    // the machine and the privacy rules now (RunMemory.known).
    const found = this.router.getRunMemory?.(this.toolRegistry.getWorkspaceRoot?.() ?? process.cwd())?.known() ?? [];
    if (found.length) worldStateContext += `\n\n${formatPlannerFacts(found)}`;
    const contextSection = systemContext ? `\nProject context:\n${systemContext}` : '';
    // Read BEFORE the prompt is built, not after: the plan's shape depends on
    // it. A run with no file tools must not be shown a worked example that
    // scaffolds a project (see plan-spec.ts).
    const available = new Set(this.toolRegistry.getToolDefinitions().map((t) => t.name));
    const spec = planSpecShape(canProduceFiles([...available]), canProduceNonDiskDeliverables([...available]));
    // What the run's cost cap has left for work, and how many sections it pays for.
    const workUsd = this.router.runBudget?.().workRemainingUsd;
    const maxSections = workUsd == null ? null
      : sectionsWithin(workUsd, this.router.getModelForTier?.('T2'), this.router.getModelForTier?.('T3'));
    const decompositionPrompt = `Analyze this task and create an execution plan.${spec.preamble ? `\n\n${spec.preamble}` : ''}${contextSection}${worldStateContext}

    Task: ${prompt}

${spec.exampleFiles === '[]' ? '' : `
    IMPORTANT: If the task specifies a directory (e.g. "inside X", "in X folder"), 
    ALL file paths in ALL subtasks must include that full directory prefix.
    Example: if asked to create files "inside python_exclusive", every subtask that 
    creates a file must use "python_exclusive/filename.ext" as the path.`}

Return JSON where SECTIONS can declare dependencies on other SECTIONS:
{
  "sections": [{
    "sectionId": "s1",
    "sectionTitle": "Setup Project",
    "description": "Initialize the project",
    "expectedOutput": "Basic structure created",
    "constraints": [],
    "dependsOn": [],           // ← empty = runs immediately
    "t3Subtasks": [{
      "subtaskId": "t1",
      "subtaskTitle": "${spec.exampleSubtaskTitle}",
      "description": "${spec.exampleDescription}",
      "expectedOutput": "${spec.exampleExpectedOutput}",
      "constraints": [],
      "dependsOn": [],
      "files": ${spec.exampleFiles},
      "acceptance": ${spec.exampleAcceptance},
      "contextBrief": "${spec.exampleContextBrief}"    // ← ALL the background the worker gets
    }]
  }, {
    "sectionId": "s2",
    "sectionTitle": "Write Tests",
    "description": "Write tests for the project",
    "expectedOutput": "Tests passing",
    "constraints": [],
    "dependsOn": ["s1"],       // ← waits for section s1 to complete first
    "t3Subtasks": [...]
  }]
}
Use dependsOn at the SECTION level when a whole T2 Manager needs the output of a previous T2 Manager. That manager and its workers are then given that output.
Leave dependsOn empty for sections that can run immediately in parallel.
${choiceRule(this.router.getSkills?.(), 'plan')}
SPEC RULES — each subtask is a self-contained spec slice (workers execute from their slice ALONE):
${quotedFieldRules(spec)}
- "contextBrief": 1-3 short sentences with the ONLY background the worker needs. It sees nothing else about the task, so make the brief self-sufficient — but never pad it.
- RIGHT-SIZE the plan: use the FEWEST sections and workers that fully cover the task. One section with 1-2 subtasks is the CORRECT plan for a small task; padding a plan with filler sections wastes the user's money.${maxSections != null ? budgetRule(maxSections) : ''}`;

    const review = opts?.draft ? `

A first draft of this plan, written by a smaller model, is below. Check it against the task: fix sections, subtasks, dependencies, files and acceptance checks that are wrong or missing (including anything the unstated requirements need), and keep what is right. If the draft is already correct and complete, reply with exactly APPROVED and nothing else. Otherwise reply with the whole corrected plan as JSON, in the shape above.

DRAFT PLAN:
${JSON.stringify(opts.draft, null, 1)}` : '';
    const messages: ConversationMessage[] = [{ role: 'user', content: decompositionPrompt + review }];
    const result = await this.generateTracked('T1', {
      messages,
      systemPrompt: this.systemPromptOverride + buildT1SystemPrompt((name) => available.has(name)),
      maxTokens: 4000,
      ...(opts?.model ? { model: opts.model } : {}),
    });

    // The reviewer let the draft stand: it already went through the checks below.
    if (opts?.draft && /^\s*APPROVED[.!]?\s*$/i.test(result.content ?? '')) return opts.draft;

    try {
      const parsed = parseFirstJsonObject<TaskPlan>(result.content);
      if (!parsed) throw new Error('No JSON in T1 response');
      this.validatePlan(parsed);
      return workUsd != null && maxSections != null ? this.fitPlanToBudget(parsed, workUsd, maxSections) : parsed;
    } catch {
      // A review that answered neither APPROVED nor a usable plan keeps the
      // draft, which is a real plan, rather than the one-section fallback.
      if (opts?.draft) return opts.draft;
      // Fallback: single section, single T3. It does all of it, by all the skills that it calls for.
      const skill = this.router.getSkills?.()?.every();
      return {
        complexity: 'Simple',
        reasoning: FALLBACK_PLAN_REASONING,
        sections: [{
          sectionId: 's1',
          sectionTitle: 'Main Task',
          description: prompt,
          expectedOutput: 'Complete response to the task',
          constraints: [],
          t3Subtasks: [{
            subtaskId: 't1',
            subtaskTitle: 'Execute Task',
            description: prompt,
            expectedOutput: 'Complete response',
            constraints: [],
            peerT3Ids: [],
            executionMode: 'parallel',
          }],
          executionMode: 'parallel',
          peerT2Ids: [],
          ...(skill ? { skill } : {}),
        }],
      };
    }
  }

  /**
   * Hold a plan to what the budget pays for. The planner is told the limit;
   * a plan over it anyway keeps its first sections, in the order the planner
   * wrote them, each with the sections it depends on, rather than starting
   * work it cannot finish — and then each section keeps the workers its share
   * of the budget pays for, on the same terms.
   */
  private fitPlanToBudget(plan: TaskPlan, workUsd: number, maxSections: number): TaskPlan {
    const kept = keepFirst(plan.sections, maxSections, (sec) => sec.sectionId);
    let cut = plan.sections.length - kept.length;
    if (cut > 0) {
      this.log(`Budget: plan has ${plan.sections.length} sections, keeping ${kept.length} with the sections they depend on.`);
    }
    const maxWorkers = workersWithin(workUsd / kept.length, this.router.getModelForTier?.('T2'), this.router.getModelForTier?.('T3'));
    const sections = kept.map((sec) => {
      if (!sec.t3Subtasks || sec.t3Subtasks.length <= maxWorkers) return sec;
      const workers = keepFirst(sec.t3Subtasks, maxWorkers, (t) => t.subtaskId);
      this.log(`Budget: "${sec.sectionTitle}" has ${sec.t3Subtasks.length} workers, keeping ${workers.length} with the work they depend on.`);
      cut += sec.t3Subtasks.length - workers.length;
      return { ...sec, t3Subtasks: workers };
    });
    if (cut > 0) this.router.noteWorkNotStarted?.(cut);
    return { ...plan, sections };
  }

  private validatePlan(plan: TaskPlan): void {
    if (!plan.sections || !Array.isArray(plan.sections) || plan.sections.length === 0) {
      throw new Error('Invalid plan: no sections');
    }
    // `constraints` is typed as a required string[] on both the section and
    // its subtasks, but that's a compile-time contract only — the LLM's JSON
    // doesn't honor it, and a larger plan (more sections/subtasks) makes it
    // more likely some entry omits the field entirely. Every downstream
    // consumer (T2Manager, T3Worker) calls `.join`/`.map` on it unguarded,
    // so an undefined `constraints` crashed that whole T2 manager with
    // "Cannot read properties of undefined (reading 'join')" — for every
    // section at once, since each section's plan comes from this same call.
    // Normalize once here, at the trust boundary, instead of guarding every
    // call site.
    const skills = this.router.getSkills?.();
    for (const section of plan.sections) {
      section.constraints ??= [];
      section.skill = skills?.key(section.skill);
      for (const subtask of section.t3Subtasks ?? []) {
        subtask.constraints ??= [];
        subtask.skill = skills?.key(subtask.skill);
      }
    }
    // One worker does the whole request, so all the skills that it calls for are for that one.
    const [only] = plan.sections;
    if (plan.sections.length === 1 && only?.t3Subtasks?.length === 1) only.skill ??= only.t3Subtasks[0]!.skill ?? skills?.every();
    // The section count is a signal about the COMPLEXITY LABEL, not something to
    // correct. This branch used to read `if (sections.length < min) {}` with an
    // empty body and a comment proposing to "auto-expand by duplicating" — so an
    // under-sized plan was detected and then silently accepted, and the `max`
    // half was never looked at at all.
    //
    // Padding is not the fix. Duplicating a section bills the user twice for
    // identical work, and the plan prompt explicitly tells the planner to "use
    // the FEWEST sections and workers that fully cover the task" — a floor that
    // forces filler sections contradicts the instruction that produced the plan.
    // A count outside the band means the model's own complexity label disagrees
    // with the plan it wrote, which is worth seeing rather than papering over.
    const [min, max] = COMPLEXITY_T2_COUNT[plan.complexity] ?? [1, 8];
    if (plan.sections.length < min || plan.sections.length > max) {
      this.log(
        `⚠ Plan has ${plan.sections.length} section(s) but complexity "${plan.complexity}" `
        + `expects ${min}-${max}. Keeping the plan as written — a right-sized plan is `
        + 'better than one padded to hit a floor.',
      );
    }
  }

  private async dispatchT2Managers(sections: T1ToT2Assignment[]): Promise<T2Result[]> {
    // Each section plans its workers within an equal share of what is left.
    const workUsd = this.router.runBudget?.().workRemainingUsd;
    if (workUsd != null && sections.length) {
      for (const section of sections) section.budgetUsd = workUsd / sections.length;
    }
    // Wire peer sync IDs
    for (const section of sections) {
      section.peerT2Ids = sections
        .filter((x) => x.sectionId !== section.sectionId)
        .map((x) => x.sectionId);
    }

    // Track (emitter, event, handler) tuples so we can detach all listeners
    // when dispatch finishes. Without this, bubble handlers and peer-sync
    // routers leak for the lifetime of the process in long-lived REPLs.
    const registered: Array<[T2Manager, string, (...args: unknown[]) => void]> = [];
    const bind = <T>(m: T2Manager, event: string, fn: (arg: T) => void) => {
      const handler = (arg: T) => fn(arg);
      m.on(event, handler as (...args: unknown[]) => void);
      registered.push([m, event, handler as (...args: unknown[]) => void]);
    };

    const managers: T2Manager[] = sections.map((section, sectionIndex) => {
      const manager = new T2Manager(this.router, this.toolRegistry, this.id);
      // One breaker for the whole run. Three sections each failing once against
      // a dead model is the same fact as one section failing three times — a
      // per-section breaker would never reach its threshold and every section
      // would pay to rediscover it.
      if (this.runBreaker) manager.setRunBreaker(this.runBreaker);
      // Each section's question says where in the plan it sits ("Section 2 of 4").
      const ask = this.escalationCallback;
      if (ask) manager.setEscalationCallback((ctx) => ask({ ...ctx, position: { index: sectionIndex + 1, of: sections.length } }));
      manager.setHierarchyContext(`You are a T2 Manager for the section "${section.sectionTitle}". You are part of a COMPLEX task overseen by T1 Administrator.`);
      // Graph identity and edges are known now; the wave only once the
      // scheduler reaches this node (see onWaveStart below).
      manager.setGraphPosition({ nodeId: section.sectionId, dependsOn: section.dependsOn ?? [] });
      if (this.store) {
        manager.setStore(this.store);
      }
      manager.setPeerBus(this.t2PeerBus);

      if (this.peerMessageCallback) {
        manager.setPeerMessageCallback(this.peerMessageCallback, this.peerMessageSessionId);
      }

      if (this.permissionEscalator) {
        manager.setPermissionEscalator(this.permissionEscalator);
      }

      if (this.toolCreator) {
        manager.setToolCreator(this.toolCreator);
      }

      this.t2Managers.set(section.sectionId, manager);

      bind(manager, 'stream:token', (e) => this.emit('stream:token', e));
      bind(manager, 'tier:thinking', (e) => this.emit('tier:thinking', e));
      bind(manager, 'log', (e) => this.emit('log', e));
      bind(manager, 'tier:status', (e) => this.emit('tier:status', e));
      bind(manager, 'tool:call', (e) => this.emit('tool:call', e));
      bind(manager, 'tool:result', (e) => this.emit('tool:result', e));
      bind(manager, 'tool:approval-request', (e) => this.emit('tool:approval-request', e));

      bind(manager, 'message', (msg: { type: string; from: string; payload: Record<string, unknown> }) => {
        if (msg.type === 'PEER_SYNC') {
          const recipientId = msg.payload.recipientT3Id as string;
          const target = this.t2Managers.get(recipientId);
          if (target) target.receivePeerSync(msg.from, msg.payload.content as string);
        }
      });

      return manager;
    });

    const cleanup = () => {
      for (const [m, event, handler] of registered) {
        m.off(event, handler);
      }
      registered.length = 0;
    };

    // ── Phase 1: T2 Peer Discussion — Proactive Announcement ──────────────
    // Each T2 broadcasts its section plan. T1 collects for 500ms and uses
    // the results to detect overlapping work and inject sibling context.
    this.t2PeerBus.clearBroadcastLog();
    managers.forEach((m, i) => m.announcePlan(sections[i]!));
    const announcements = await this.t2PeerBus.collect(500);

    // Build sibling context map: section → keywords from all other sections
    const siblingKeywords = new Map<string, string[]>();
    for (const ann of announcements) {
      const payload = ann.payload as { type: string; sectionId: string; sectionTitle: string; keywords: string[] };
      if (payload?.type !== 'T2_PLAN_ANNOUNCEMENT') continue;
      for (const other of announcements) {
        const otherPayload = other.payload as typeof payload;
        if (otherPayload?.type !== 'T2_PLAN_ANNOUNCEMENT' || otherPayload.sectionId === payload.sectionId) continue;
        const existing = siblingKeywords.get(payload.sectionId) ?? [];
        existing.push(...(otherPayload.keywords ?? []));
        siblingKeywords.set(payload.sectionId, [...new Set(existing)]);
      }
    }

    // Detect keyword overlap between sibling sections.
    //   • soft overlap (any shared keyword) → only inject a "watch for
    //     duplication" note; does NOT serialize, so independent sections keep
    //     running in parallel.
    //   • strong overlap (isStrongKeywordOverlap) → add a SINGLE pairwise
    //     dependency so the later section waits for the earlier one.
    // The previous logic serialized any pair sharing even one keyword AND chained
    // every flagged section into one sequential line — which collapsed parallelism
    // for tasks where most sections mention common words ("code", "test", …),
    // making all workers run sequentially.
    const payloads = announcements
      .map((ann) => ann.payload as { type?: string; keywords?: string[]; sectionId?: string })
      .filter((p) => p?.type === 'T2_PLAN_ANNOUNCEMENT' && !!p.sectionId);
    const softOverlap = new Set<string>();
    const orderOf = new Map(sections.map((s, i) => [s.sectionId, i] as const));
    for (let i = 0; i < payloads.length; i++) {
      for (let j = i + 1; j < payloads.length; j++) {
        const a = payloads[i]!;
        const b = payloads[j]!;
        const shared = sharedKeywords(a.keywords ?? [], b.keywords ?? []);
        if (shared.length === 0) continue;
        softOverlap.add(a.sectionId!);
        softOverlap.add(b.sectionId!);
        if (isStrongKeywordOverlap(a.keywords ?? [], b.keywords ?? [])) {
          const ai = orderOf.get(a.sectionId!) ?? 0;
          const bi = orderOf.get(b.sectionId!) ?? 0;
          const earlier = ai <= bi ? a.sectionId! : b.sectionId!;
          const later = ai <= bi ? b.sectionId! : a.sectionId!;
          const laterSection = sections.find((s) => s.sectionId === later);
          if (laterSection && earlier !== later && !(laterSection.dependsOn ?? []).includes(earlier)) {
            laterSection.dependsOn = [...(laterSection.dependsOn || []), earlier];
            this.log(`Strong overlap ${earlier} ↔ ${later} (shared: ${shared.slice(0, 5).join(', ')}) — serializing ${later} after ${earlier}`);
          }
        }
      }
    }

    // Inject sibling context into each T2 manager
    managers.forEach((m, i) => {
      const section = sections[i]!;
      const myKeywords = siblingKeywords.get(section.sectionId) ?? [];
      const otherTitles = sections.filter(s => s.sectionId !== section.sectionId).map(s => s.sectionTitle);
      const context = [
        `You are T2 Manager for section: "${section.sectionTitle}".`,
        `Sibling sections being worked on in parallel: ${otherTitles.join(', ') || 'none'}.`,
        myKeywords.length > 0 ? `Watch for overlap with: ${[...new Set(myKeywords)].slice(0, 10).join(', ')}.` : '',
        softOverlap.has(section.sectionId) ? 'NOTE: Potential overlap detected with a sibling section — be careful not to duplicate work.' : '',
      ].filter(Boolean).join(' ');
      m.setHierarchyContext(context);
    });

    const t2Results: T2Result[] = [];

    try {
      t2Results.push(...await this.runT2sWithDependencies(sections, managers, this.taskId));
    } finally {
      cleanup();
    }

    return t2Results;
  }

  /**
   * Runs T2 managers respecting dependsOn declarations.
   *
   * Graph construction, validation and cycle repair now live in
   * compileSectionGraph (orchestration/adapters.ts), and wave execution in
   * DependencyScheduler — the same pair T2 uses for its subtasks, so a plan is
   * ordered by one implementation rather than two that drifted.
   *
   * The hand-rolled Kahn pass this replaces treated every node it could not
   * reach as part of a cycle. That set also contains everything DOWNSTREAM of a
   * cycle, whose in-degree can never fall to zero while its dependency is stuck,
   * so breaking a cycle here also cut the dependencies of innocent later
   * sections and started them immediately — before the sections they consume.
   * compileTaskGraph uses strongly connected components, so only real cycle
   * members are touched.
   */
  private async runT2sWithDependencies(
    sections: T1ToT2Assignment[],
    managers: T2Manager[],
    taskId: string,
  ): Promise<T2Result[]> {
    const compiled = compileSectionGraph(sections);
    for (const issue of compiled.issues) {
      this.log(`⚠ Section graph: ${issue.message}`);
    }

    // The old pass sanitized `dependsOn` in place, and the plan summary sent to
    // the reviewer reads it, so write the compiled edges back rather than
    // leaving a dropped dependency visible downstream.
    const byId = new Map(compiled.graph.nodes.map((node) => [node.id, node] as const));
    for (const section of sections) {
      const node = byId.get(section.sectionId);
      if (node) section.dependsOn = [...node.dependsOn];
    }

    // Someone the user's changes can go to, those from before there was a plan first. A fix pass may
    // use a section's id again.
    const done = this.parts.filter((p) => !isCheck(p));
    const parts = sections.map((section, i): Part => {
      const taken = this.parts.some((p) => p.id === section.sectionId);
      const part: Part = { id: taken ? `${section.sectionId}-${this.parts.length}` : section.sectionId, section, manager: managers[i]!, base: [], handover: [] };
      this.parts.push(part);
      return part;
    });
    // The tests and the second look go by what is in the files: they are told nothing of it.
    for (const part of parts) if (!isCheck(part)) part.base = [...done, ...parts.filter((p) => part.section.dependsOn?.includes(p.section.sectionId))];
    this.router.getSteering?.()?.planned();

    const resultMap = new Map<string, T2Result>();
    const totalSections = compiled.graph.nodes.length;
    let completedSections = 0;

    const scheduler = new DependencyScheduler<T1ToT2Assignment, T2Result>(
      compiled.graph,
      {
        // The wave is the scheduler's own counter, and it is the only place the
        // parallelism is visible: nodes sharing a wave ran at the same time.
        // Stamped before the wave executes so the first status event a node
        // emits already carries it.
        onWaveStart: (nodes, wave) => {
          for (const node of nodes) managers[node.ordinal]?.setGraphPosition({ wave });
        },
        execute: async (node) => {
          const section = node.payload;
          // `ordinal` is the node's index in the original sections array, which
          // is what `managers` is parallel to — findIndex would be wrong if the
          // compiler ever dropped a malformed node.
          const manager = managers[node.ordinal]!;
          const part = parts[node.ordinal]!;

          const progressPct = 10 + Math.floor((completedSections / totalSections) * 85);
          this.sendStatusUpdate({
            progressPct,
            currentAction: `T2 working on: ${section.sectionTitle}`,
            status: 'IN_PROGRESS',
          });

          this.throwIfCancelled();

          // What it builds on as the user wants it now, not as it was first handed in.
          await this.stillTakenUp(section.dependsOn);

          if (this.router.isWrappingUp?.()) return this.notStartedForBudget(section);
          if (isCheck(part)) this.testsOutOfDate = false;
          this.handOn(part);

          try {
            part.work = manager.execute(
              { ...this.withRequestContext(section), ...(part.base.length ? { handover: part.handover } : {}) },
              taskId,
              this.signal,
            );
            const result = await part.work;
            this.handIn(part, result);
            // What it builds on was redone while it was being summed up.
            if (manager.isBehind?.()) {
              this.toTakeUp.add(part);
              if (this.router.getT3ExecutionMode?.() !== 'sequential') this.takeUpAgain();
            }
            manager.shareCompletedOutput(section.sectionId, result.sectionSummary);
            if (result.status === 'ESCALATED') {
              this.escalations.push({
                raisedBy: `T2_${section.sectionId}`,
                sectionId: section.sectionId,
                attempted: result.issues,
                blocker: result.issues.join('; '),
                needs: 'Human review required',
              });
            }
            return result;
          } catch (err) {
            return {
              sectionId: section.sectionId,
              sectionTitle: section.sectionTitle,
              status: 'FAILED',
              t3Results: [],
              sectionSummary: '',
              issues: [err instanceof Error ? err.message : String(err)],
            } satisfies T2Result;
          }
        },
        // PARTIAL is deliberately not a failure: a degraded-but-real section
        // can still feed the one after it, and cancelling that work would cost
        // the user more than letting it try.
        // BLOCKED cannot reach here today — the scheduler settles blocked nodes
        // through onNodeBlocked and never executes them, so classify only ever
        // sees results that ran. It is listed anyway because the failure mode if
        // that ever changes is silent and expensive: a blocked section would
        // classify as 'succeeded' and release its own dependents, so work that
        // should have been skipped would run and be billed.
        classify: (_node, result) =>
          (result.status === 'FAILED' || result.status === 'BLOCKED' ? 'failed' : 'succeeded'),
        onNodeBlocked: (node, blockedInfo) => {
          // Synthesizing these AFTER scheduler.run() bypassed this lifecycle
          // entirely: blocked sections never advanced progress and their tier
          // never reached a terminal status, so the Cockpit showed them as
          // pending forever even though the final result accounted for them.
          const section = node.payload;
          this.log(`⤫ Skipped "${section.sectionTitle}" — ${blockedInfo.reason}`);

          resultMap.set(node.id, {
            sectionId: section.sectionId,
            sectionTitle: section.sectionTitle,
            // BLOCKED, not FAILED. This section was never attempted — saying it
            // failed reports a breakage that did not happen, and hides the one
            // that did (the upstream section named below).
            status: 'BLOCKED',
            t3Results: [],
            sectionSummary: '',
            issues: [
              `${blockedInfo.reason}. This section was not attempted, so no tokens were spent on it.`,
            ],
            blockedBy: { ids: [...blockedInfo.blockedBy], titles: [...blockedInfo.blockedByTitles] },
          } satisfies T2Result);

          // A blocked section is finished as far as the run is concerned — it
          // counts toward progress, so the bar reaches 100% rather than stalling.
          completedSections++;
          this.sendStatusUpdate({
            progressPct: 10 + Math.floor((completedSections / totalSections) * 85),
            currentAction: `Skipped: ${section.sectionTitle} (blocked by an upstream failure)`,
            status: 'IN_PROGRESS',
          });
          // Terminal status for the node, without ever constructing its manager
          // or spending a token on it. BLOCKED rather than FAILED: every surface
          // that renders this was telling the user a section of their work had
          // broken, when in fact it was deliberately not attempted.
          this.emit('tier:status', {
            tierId: section.sectionId,
            // A blocked section has no tier instance — it was never
            // constructed — so its runtime id and its graph id are the same
            // thing here. Emitting nodeId anyway keeps every node in the
            // stream addressable in the graph's id space, which is what
            // dependsOn edges point at.
            nodeId: section.sectionId,
            dependsOn: [...(section.dependsOn ?? [])],
            role: 'T2',
            label: section.sectionTitle,
            status: 'BLOCKED',
            blockedBy: [...blockedInfo.blockedByTitles],
            output: blockedInfo.reason,
          });
          this.emit('section:complete', {
            id: node.id,
            title: section.sectionTitle,
            status: 'BLOCKED',
            blockedBy: [...blockedInfo.blockedByTitles],
            output: '',
          });
        },
        onNodeComplete: (node, result) => {
          resultMap.set(node.id, result);
          completedSections++;
          // Publish each finished section as it lands, so an interruption later
          // in the run can checkpoint the work that is already paid for. Waiting
          // until the run returns would defeat the purpose: the cases worth
          // resuming from are exactly the ones where it never returns.
          this.emit('section:complete', {
            id: parts[node.ordinal]!.id,
            title: result.sectionTitle,
            status: result.status,
            output: result.sectionSummary,
          });
        },
      },
      {
        // Cross-section concurrency respects the same t3Execution mode as the
        // intra-section T3 wave (t2-manager.ts) — 'sequential' otherwise only
        // serialized T3 workers within a single section while every section's
        // T2Manager (and its T3 workers) still ran in parallel here.
        mode: this.router.getT3ExecutionMode?.() === 'sequential' ? 'sequential' : 'parallel',
        // A section that declared `dependsOn` said it needs that section's
        // output. Running it after the dependency failed produces a second
        // failure, billed, whose cause is the first one — so don't.
        onUpstreamFailure: 'block',
      },
    );

    // Blocked sections are recorded by the onNodeBlocked hook as the run
    // proceeds, so they share the progress and tier-status lifecycle of the
    // sections that actually executed.
    await scheduler.run();

    return sections.map((s) => resultMap.get(s.sectionId)!).filter(Boolean);
  }

  private async compileFinalOutput(
    originalPrompt: string,
    plan: TaskPlan,
    t2Results: T2Result[],
    sections: readonly T1ToT2Assignment[] = plan.sections,
  ): Promise<string> {
    const completedSections = t2Results.filter(producedOutput);
    // What is on disk now, from this run: a section that failed its checks can
    // still have written its file, and the answer must not say it was not made.
    const written = await this.filesOnDisk(sections, this.runStartedAt).catch(() => '');

    // Nothing finished because the budget ran down to the answer's reserve:
    // spend that reserve answering the request directly.
    if (!completedSections.length && this.router.isWrappingUp?.()) {
      const direct = await this.answerDirectly(originalPrompt);
      if (direct) return direct;
    }

    if (!completedSections.length) {
      // Aggregate T3 issues across all FAILED sections to surface the root
      // cause. Critical errors (rate-limit / auth / forbidden, marked with
      // [CRITICAL_TOOL_ERROR] by t3-worker.ts) take precedence over generic
      // stall / execution messages — this is what the user needs to act on
      // (e.g. switch the T3 model away from a rate-limited one).
      // Section-level issues FIRST. A section that failed because an escalation
      // went unanswered records that on the T2 result, not on any T3 result —
      // reading only t3Results showed the user the worker's original problem
      // and silently dropped the fact that the run had asked them a question
      // and timed out waiting, which is the one thing they could have acted on.
      const allIssues = [
        ...t2Results.flatMap((r) => r.issues ?? []),
        ...t2Results.flatMap((r) => r.t3Results.flatMap((t) => t.issues)),
      ].filter(Boolean);
      const critical = allIssues.find((i) => i.includes('[CRITICAL_TOOL_ERROR]'));
      const stalled = allIssues.find((i) => /^Stalled:/.test(i));
      const topReason = critical ?? stalled ?? allIssues[0] ?? 'no specific reason recorded';
      const sectionWord = t2Results.length === 1 ? 'section' : 'sections';
      const files = written ? `\n\n${written.replace(/^FILES THIS RUN WROTE[^\n]*\n/, 'Files this run did write, which you may want to check:\n')}` : '';
      return `Task failed — ${topReason}\n\nAll ${t2Results.length} ${sectionWord} encountered errors.${files} Run \`/logs\` for details.`;
    }

    // One skill for all of it is the whole's, too. Of different ones, or where some has none, each part keeps to its own.
    const followed = completedSections.flatMap((r) => this.t2Managers.get(r.sectionId)?.follows() ?? []);
    const shared = sharedSkills(followed);
    const mixed = !shared.length && followed.some((s) => s.length);
    const sectionsText = completedSections
      // The same work the review read.
      .map((r) => `**${r.sectionTitle}**\n${r.sectionSummary}\n\nOutputs:\n${piecesOf(r, (t) => (mixed ? partNote(this.t2Managers.get(r.sectionId)?.follows([t.subtaskId])[0] ?? []) : '')).map((t) => `• ${t}`).join('\n')}`)
      .join('\n\n---\n\n');

    const openIssues = t2Results.flatMap((r) => r.issues).filter(Boolean);

    const compilePrompt = `Compile a final, coherent response to the user's original request.

Original request: ${originalPrompt}

Section results:
${sectionsText}

${openIssues.length ? `Open issues:\n${openIssues.map((i) => `- ${i}`).join('\n')}` : ''}

${written}
${skillBlock(shared)}
Instructions:
- Write the complete final output in natural language
- Integrate all section outputs coherently
- Note any partial failures clearly
- Keep the pictures, charts, tables and links to files that belong in it, each written exactly as it is there
- A file listed under FILES THIS RUN WROTE exists: never say it was not created. If its section failed its checks, say the file is there but unverified
- Do NOT expose JSON or tier internals${mixed ? `\n${KEEP_PARTS}` : ''}`;

    const messages: ConversationMessage[] = [{ role: 'user', content: compilePrompt }];
    try {
      const result = await this.generateTracked('T1', {
        messages,
        // Streams as the answer on a Complex run — the last place a failed
        // section can be quietly rewritten as a finished one.
        systemPrompt: this.systemPromptOverride + 'You are a final output compiler. Summarize and format the task results clearly.\n' + REPORTING_INTEGRITY_RULE,
        maxTokens: 8000,
        // The answer: it may use the budget kept back for it.
        budgetClass: 'final',
      }, (chunk) => {
        this.say(chunk);
      });
      const answer = keepItemsOf(completedSections.flatMap((r) => r.t3Results), result.content);
      if (this.isPresenter) this.nowReads(answer);
      return answer;
    } catch (err) {
      if (!isBudgetStop(err)) throw err;
      // No budget left even to write it up: return the finished work as it is.
      return assembleFinishedWork(
        completedSections.map((r) => ({ title: r.sectionTitle, text: r.sectionSummary || sectionOutputs(r) })),
        t2Results.filter((r) => !producedOutput(r)).map((r) => r.sectionTitle),
        `${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private say({ text, begins }: StreamChunk): void {
    if (this.isPresenter) this.write(text, begins);
    else this.emit('stream:token', { tierId: this.id, text, primary: false });
  }

  /** One direct answer from the budget kept back for it; null if even that cannot be paid for. */
  private async answerDirectly(request: string): Promise<string | null> {
    try {
      const result = await this.generateTracked('T1', {
        messages: [{ role: 'user', content: directAnswerPrompt(request) }],
        systemPrompt: this.systemPromptOverride + REPORTING_INTEGRITY_RULE,
        maxTokens: 4000,
        budgetClass: 'final',
      }, (chunk) => {
        this.say(chunk);
      });
      return result.content;
    } catch (err) {
      if (isBudgetStop(err)) return null;
      throw err;
    }
  }

  /**
   * A section not started because the run is wrapping up. BLOCKED, like a
   * section held back by a failed dependency: never attempted, nothing spent,
   * and nothing about whether it would have worked.
   */
  private notStartedForBudget(section: T1ToT2Assignment): T2Result {
    const reason = 'Not started: the budget left was kept for writing the answer from the finished sections';
    this.log(`⤫ Skipped "${section.sectionTitle}" — ${reason}`);
    this.router.noteWorkNotStarted?.();
    this.emit('tier:status', {
      tierId: section.sectionId,
      nodeId: section.sectionId,
      dependsOn: [...(section.dependsOn ?? [])],
      role: 'T2',
      label: section.sectionTitle,
      status: 'BLOCKED',
      output: reason,
    });
    return {
      sectionId: section.sectionId,
      sectionTitle: section.sectionTitle,
      status: 'BLOCKED',
      t3Results: [],
      sectionSummary: '',
      issues: [`${reason}.`],
    };
  }

  /**
   * T1-level permission evaluator.
   * Uses T1's model with full task context.
   * Returns null only when the model explicitly says UNSURE (triggers user prompt).
   */
  private async evaluatePermissionAtT1(req: PermissionRequest): Promise<PermissionDecision | null> {
    const prompt = `You are T1 Administrator. Overall task goal:
${this.now(this.taskGoal)}

A T3 Worker (inside section "${req.sectionContext}") wants to:
Tool: ${req.toolName}
Target: ${JSON.stringify(req.input)}
Reason: ${req.subtaskContext}

T2 Manager was uncertain about this. Given the overall task goal, should this be allowed?
Reply with exactly one word: YES, NO, or UNSURE.
(UNSURE = escalate to the human user for a final decision.)`;

    try {
      const result = await this.generateTracked('T1', {
        messages: [{ role: 'user', content: prompt }],
        systemPrompt: this.systemPromptOverride + 'You are a T1 Administrator evaluating permissions.',
        // See T2's evaluator: no thinking, and room for the one word.
        maxTokens: 64,
        thinking: 'off',
        temperature: 0,
      });
      const answer = result.content.trim().toUpperCase();
      // Like T2, T1 never final-approves a dangerous tool — it advises and the
      // request escalates to the user, who is the final authority.
      const verdict: 'approve' | 'deny' | 'unsure' =
        answer.includes('YES') ? 'approve' : answer.includes('NO') ? 'deny' : 'unsure';
      (req.trail ??= []).push({ tier: 'T1', verdict, reason: `T1: ${verdict === 'approve' ? 'consistent with overall task goal' : verdict === 'deny' ? 'not consistent with overall task goal' : 'unsure'}` });
      return null; // Always escalate to user for dangerous tools
    } catch {
      (req.trail ??= []).push({ tier: 'T1', verdict: 'unsure', reason: 'T1 evaluation failed' });
      return null; // On error, escalate to user
    }
  }
}

/** A fix pass's section title: "Fix 1 · <title>", never prefixed twice. */
/** The section that runs the acceptance tests: the administrator's own, never a change's. */
const isCheck = (p: Part): boolean => p.section.sectionId.startsWith(ACCEPTANCE_SECTION_ID) || isSecondLook(p);
const isSecondLook = (p: Part): boolean => p.section.sectionId.startsWith(SECOND_LOOK_SECTION_ID);

export function fixTitle(pass: number, title: string): string {
  const bare = title.replace(/^Fix \d+ · /, '');
  return `Fix ${pass} · ${bare}`;
}

function sizeLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
