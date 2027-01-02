// ─────────────────────────────────────────────
//  Cascade AI — Core Type Definitions
// ─────────────────────────────────────────────

// ── Provider ──────────────────────────────────

export type ProviderType =
  | 'anthropic'
  | 'openai'
  | 'gemini'
  | 'azure'
  | 'openai-compatible'
  /** Many makers' models behind one account, some of them free. Its key comes from "Sign in with OpenRouter" or by hand. */
  | 'openrouter'
  | 'ollama'
  /** "ChatGPT plan": the user's own ChatGPT subscription via Sign in with ChatGPT (CLI and desktop only). */
  | 'chatgpt'
  /** The person's own GitHub Copilot plan, through GitHub's kit. */
  | 'copilot'
  | 'huggingface';

export interface ModelInfo {
  id: string;
  name: string;
  provider: ProviderType;
  contextWindow: number;
  isVisionCapable: boolean;
  inputCostPer1kTokens: number;   // USD
  outputCostPer1kTokens: number;  // USD
  /**
   * USD per 1k CACHED input tokens (a prompt-cache hit), where the vendor bills
   * those at a discount. Absent means "no cached rate known": cached tokens are
   * then billed at the full input rate — an overstatement, never an invention.
   */
  cachedInputCostPer1kTokens?: number;
  maxOutputTokens: number;
  supportsStreaming: boolean;
  isLocal: boolean;
  /**
   * True when Cascade has NO price for this model — the cost fields above are
   * 0 only because there is nothing to put in them.
   *
   * This exists because 0 is ambiguous: a local Ollama model genuinely costs
   * nothing, while a newly-released cloud preview model that isn't in the
   * pricing dataset costs real money we can't quote. Treating the second like
   * the first made unknown-priced models report $0.00 spend, put them outside
   * the reach of the per-run cost cap, and gave them the best possible score in
   * the value-based rankers. Anything that reads the cost fields must consult
   * this flag first (see `isPricingUnknown` in core/router/pricing.ts).
   *
   * Never set on local models — their $0 is real.
   */
  pricingUnknown?: boolean;
  minSizeB?: number;              // For local models: param count in billions
  /** Tool-use capability. False for Ollama; true for all cloud providers. */
  supportsToolUse?: boolean;
  /** Self-declared or API-sourced specialization categories. */
  specializations?: string[];
  /**
   * Canonical base-model id this entry stands for, when `id` isn't itself
   * canonical. Azure deployments are addressed by an arbitrary deployment name
   * (the `id`), but back a real model (e.g. gpt-5) — `baseModelId` carries that
   * real identity so benchmark scoring and live pricing resolve correctly.
   */
  baseModelId?: string;
  /** For a model that is free here: what it costs where it isn't (USD per 1k tokens). Says something of how good it is. */
  paidPer1k?: { input: number; output: number };
  /** May be asked in its place by the service itself when it can't answer, the first to be preferred. By the ids the service knows. */
  standIns?: Array<{ id: string; contextWindow: number; maxOutputTokens: number }>;
}

export interface ProviderConfig {
  type: ProviderType;
  label?: string;                 // User-defined label
  apiKey?: string;
  baseUrl?: string;
  deploymentName?: string;        // Azure
  apiVersion?: string;            // Azure
  model?: string;
  /**
   * Bearer token for an LLM **gateway or proxy** — what Anthropic documents
   * `ANTHROPIC_AUTH_TOKEN` for — used instead of an API key. The request goes
   * out as `Authorization: Bearer` rather than `x-api-key`.
   *
   * Requires `baseUrl`: a bearer is only valid at the gateway that issued it,
   * so without one there is nowhere it can be sent, and the provider refuses
   * rather than falling back to the public host.
   *
   * NOT a Claude subscription token. Those were accepted here once, with an
   * `anthropic-beta: oauth-…` header; Anthropic does not permit third-party
   * clients to route requests through Free/Pro/Max credentials, and such a
   * token is now refused wherever it appears — including on a config passed
   * straight to `createCascade()`.
   */
  authToken?: string;
  /** Where an adopted credential came from, e.g. "Claude Code". Informational. */
  credentialSource?: string;
  /**
   * Local-vs-hosted toggle. `true` declares "this endpoint runs on hardware I
   * already pay for, so inference genuinely costs $0"; `false` declares it is a
   * paid hosted endpoint, so an unpriced model there reports "cost not tracked"
   * rather than free.
   *
   * Only meaningful for `ollama` and `openai-compatible`, which can each point
   * at either. Left unset, it defaults sensibly: ollama ⇒ local, and
   * openai-compatible ⇒ local when `baseUrl` is loopback/LAN (llama.cpp, LM
   * Studio, vLLM on your own box) and hosted otherwise (Together, Groq, …).
   * See `isLocalEndpoint` in core/router/pricing.ts.
   */
  local?: boolean;
  /**
   * "This endpoint is on my machine or my private network", for one whose
   * address cannot show it (a bare name like `ollama`, a private DNS zone). A
   * local-only subtask may then run on it. See `isPrivateEndpoint` in
   * core/router/endpoint.ts.
   */
  privateNetwork?: boolean;
  /**
   * Deployment region for providers whose price varies by region (Azure lists
   * different rates for `global`, `us` and `eu` deployments of the same model).
   * Matched against the pricing dataset's per-region entries.
   */
  region?: string;
}

export interface StreamChunk {
  text: string;
  /** Only for a provider's explicit, user-facing summary delta. Never infer this from text or tags. */
  isThinkingSummary?: true;
  /**
   * On the first text of a model's reply, so that a reader knows where one
   * begins: a run's answer can be written in several calls, and each may think
   * first. `unmarked`: this may be thinking that no tag opens (router/opening.ts).
   */
  begins?: 'marked' | 'unmarked';
  finishReason?: 'stop' | 'length' | 'tool_use' | null;
  usage?: TokenUsage;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  /**
   * How many of `inputTokens` were served from the provider's prompt cache. A
   * SUBSET of `inputTokens`, not an addition to it. Absent means none/unknown.
   */
  cachedInputTokens?: number;
  estimatedCostUsd: number;
  /**
   * True when `estimatedCostUsd` is 0 because the model's price is UNKNOWN, not
   * because the call was free. Cost readouts must say "not tracked" for these
   * rather than "$0.00", and budget code must know the spend it just recorded
   * is an undercount.
   */
  costUnknown?: boolean;
}

/**
 * The kind of work a prompt represents, as the heuristic analyser classifies
 * it. Declared here rather than in the router because routing evidence, per-call
 * options and the performance tracker all key on it; `task-analyzer.ts`
 * re-exports it so existing imports keep working.
 */
export type TaskType = 'code' | 'analysis' | 'creative' | 'data' | 'mixed';

/**
 * How much a run's models think before answering: one setting for the whole
 * run. 'auto' leaves each model at its own default. Each provider turns it into
 * what its models accept (src/providers/thinking.ts); a provider whose models
 * take no such setting, or a deployment that rejects it (Azure), ignores it.
 */
export type ThinkingLevel = 'auto' | 'off' | 'low' | 'medium' | 'high';
export const THINKING_LEVELS: readonly ThinkingLevel[] = ['auto', 'off', 'low', 'medium', 'high'];

export interface GenerateOptions {
  messages: ConversationMessage[];
  /** How much the model thinks first. Unset or 'auto': its default. */
  thinking?: ThinkingLevel;
  systemPrompt?: string;
  maxTokens?: number;
  temperature?: number;
  tools?: ToolDefinition[];
  images?: ImageAttachment[];
  stream?: boolean;
  /** Abort signal — when it fires, the provider aborts the in-flight request (instant cancel). */
  signal?: AbortSignal;
  /**
   * Per-call model override. When set, this exact model is used for the call
   * instead of the tier's default — lets Cascade Auto route each subtask to the
   * best model for its type without disturbing the shared per-tier model that
   * concurrent workers rely on. Ignored when a vision model is required.
   */
  model?: ModelInfo;
  /** Name/tag of the current sub-feature (e.g. T2 section title) for cost accounting. */
  featureTag?: string;
  /**
   * Groups calls that share a long prompt prefix (one worker's turns), so a
   * provider that routes its prompt cache by key serves the repeated part from
   * cache. Sent only where the provider documents it (OpenAI's own API, as
   * prompt_cache_key); ignored everywhere else.
   */
  cacheKey?: string;
  /**
   * The task type the per-call `model` was selected under, when Cascade Auto
   * chose it. Carried so routing evidence lands on the exact selection that
   * ran: a tier can select the same model for two kinds of work in one run,
   * and only the one that reaches a provider should be credited.
   */
  selectionTaskType?: TaskType;
  /**
   * Privacy-tier constraint: when set, the call must resolve to a LOCAL model
   * (never a cloud provider). The router errors if no local model is available
   * rather than silently falling back to cloud.
   */
  forceLocal?: boolean;
  /**
   * What the call is for, against a per-run cap. `'work'` (the default) is
   * planning, workers and reviews: once a run has spent the part of its cap
   * set aside for work, those are refused so what is left pays for the answer.
   * `'final'` writes the answer from the work that is done: it may use that
   * reserve, and its output is capped to what the cap has left.
   */
  budgetClass?: 'work' | 'final';
}

export interface GenerateResult {
  content: string;
  usage: TokenUsage;
  toolCalls?: ToolCall[];
  finishReason: 'stop' | 'length' | 'tool_use';
  /**
   * The model that actually produced this result.
   *
   * Not always the one that was asked for: the router fails over mid-call on a
   * rate limit, a dead model id, or an exhausted account, and the caller has
   * no other way to find out. Callers that REPORT a model — `tier:status`,
   * which the hosted server persists onto the assistant message and which
   * `/why` and thumbs feedback then read — must use this rather than the model
   * they passed in, or the credit goes to a model that never ran and the
   * performance history learns something untrue about both.
   */
  servedBy?: { provider: ProviderType; id: string };
  /** Where `servedBy` stands for a choice of the provider's own, such as Copilot's `auto`: the model it chose. */
  chosen?: string;
  /** Browser screenshots included in the successful provider request, after router filtering. */
  screenshotsSent?: number;
}

export interface ConversationMessage {
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: string | MessageContent[];
  toolCallId?: string;
  toolCalls?: ToolCall[];
  name?: string;
}

export type MessageContent =
  | { type: 'text'; text: string }
  | { type: 'image'; image: ImageAttachment }
  | { type: 'tool_result'; toolCallId: string; content: string };

export interface ImageAttachment {
  type: 'base64' | 'url';
  data: string;         // base64 string or URL
  mimeType: 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp';
  /**
   * Set on a browser screenshot, with its size in pixels: a picture the
   * request still makes sense without. The router leaves it out for a model
   * that cannot see it or would be overcharged for it, and says so in its
   * place — see `core/router/screenshots.ts`. Never set on an image a person
   * attached; those are not the router's to drop.
   */
  screenshot?: { width: number; height: number };
}

// ── Tools ─────────────────────────────────────

export interface McpServerConfig {
  name: string;
  // Local (stdio) transport — spawns a subprocess. Desktop/CLI only.
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  // Remote transport — connects to a hosted MCP server over Streamable HTTP
  // (falling back to SSE). Hosted-safe: no subprocess. `headers` carry auth
  // (e.g. a bearer token or API key) for the remote server.
  url?: string;
  headers?: Record<string, string>;
  /** Path to a JSON store of this server's OAuth state (desktop/CLI). When set,
   *  the run attaches an auto-refreshing OAuth token instead of a static header. */
  oauthStore?: string;
  /** Enforce the named read-only directory entry on every call. */
  readOnlyPreset?: string;
  /** A host can withdraw access from a running client after it connects. */
  readAccess?: () => boolean;
  /** Run-local credential supplier, never serialized into settings. */
  workGrant?: () => Promise<import('./connections/oauth.js').WorkGrant>;
}

export interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface WebSearchConfig {
  searxngUrl?: string;
  braveApiKey?: string;
  tavilyApiKey?: string;
  maxResults?: number;
  /**
   * Route `searxngUrl` through the SSRF guard — set by hosts that take the URL
   * from a request rather than from local config. Full reasoning on the
   * matching field in `src/tools/web-search.ts`, which is the copy the tool
   * actually reads.
   *
   * This shape is declared in THREE places that must move together: here, that
   * interface, and `WebSearchConfigSchema` in `src/config/schema.ts`. The zod
   * one is load-bearing rather than decorative — `createCascade` runs the whole
   * config through `CascadeConfigSchema.parse()`, which strips keys the schema
   * does not name, so a field added only to the interfaces type-checks and then
   * silently vanishes at runtime.
   */
  guardSearxngUrl?: boolean;
}

export interface Message {
  id: string;
  role: 'user' | 'assistant' | 'error' | 'system';
  content: string;
  timestamp: string;
}

export interface ToolCall {
  id: string;
  name: string;
  input: Record<string, unknown>;
  /**
   * An opaque token the provider attached to this call, to be echoed back
   * verbatim when the call is replayed as history.
   *
   * Normalized types usually strip provider specifics, and this one cannot be:
   * Gemini's thinking models sign each `functionCall` part, and a follow-up
   * turn that replays the call without its signature is rejected outright —
   * `400 Bad Request`, "missing thought signature". Dropping it therefore does
   * not degrade a reply, it prevents one, and only on the multi-turn tool-use
   * path where every worker lives.
   *
   * Opaque on purpose: nothing here may interpret it, and a provider that
   * issues no such token simply leaves it unset.
   */
  signature?: string;
}

export interface ToolResult {
  toolCallId: string;
  output: string;
  isError: boolean;
}

/**
 * What to do about a section that escalated — a worker hit something it could
 * not decide alone.
 *
 * `timeout` is a real outcome, not an error: a cloud run holds server resources
 * while it waits, so an unanswered escalation fails the section rather than
 * hanging indefinitely. The section reports WHY it failed, so an unattended run
 * is diagnosable rather than merely dead.
 */
export interface EscalationDecision {
  action: 'retry' | 'skip' | 'guidance' | 'timeout';
  /** Required for 'guidance' — the instruction the retry must follow. */
  note?: string;
  /**
   * Set when the SDK produced `action: 'skip'` itself — no listener wired,
   * `autonomy: 'auto'`, or the run was aborted — rather than a person
   * answering the prompt. `resolveEscalation()`, the one path a human
   * response reaches, never sets this.
   *
   * A skip decided by the system is not the same fact as a skip a user
   * chose: T2's `userSkipped` marker (which tells T1's reviewer "accept this
   * as satisfied, not a gap") must NOT be set for the automatic case — a
   * section nobody ever looked at is exactly the case a corrective pass
   * exists to catch.
   */
  automatic?: boolean;
}

/**
 * Where a file's contents go when a tool reads them; see `ToolExecuteOptions.mayRead`.
 * `'scan'` is a search across files the caller did not name: a local-only
 * one is searched only by a caller that is local-only already, and never
 * makes it so — whether it matched would be something learnt about it.
 */
export type ReadDestination = 'model' | 'scan' | 'service' | { file: string };

/** What a file holds: its text, its bytes where those are no text, or null where it is not there. */
export type FileContent = string | Uint8Array | null;
/**
 * A file as it was before a tool changed it, and where it really was, every link on the way followed.
 * `lost`: it was too large to keep, and can't be put back; said, or a later and smaller one would pass for it.
 * It is what tells it from another one (`large` in tools/utils/before.ts).
 */
export interface FileBefore { content: FileContent; real: string; mode?: number; lost?: string; /** It had another name, too: a hard link, which changes with it. */ linked?: true }

export interface ToolExecuteOptions {
  tierId: string;
  sessionId: string;
  requireApproval: boolean;
  /**
   * Cancels a long-running tool call. Media generation can take a minute or
   * more, so a cancelled run must be able to stop one mid-flight rather than
   * paying it out and discarding the result.
   */
  signal?: AbortSignal;
  /**
   * Progress notes from a long-running tool. Video generation polls for minutes;
   * without a channel back, a working render is indistinguishable from a hang —
   * which is the most likely reason someone kills one.
   */
  onProgress?: (note: string) => void;
  /**
   * The agent-written tool whose code made this call, through its
   * `callTool`. Such a tool does not call another, or itself: each would
   * start a sandbox of its own with a fresh budget of calls.
   */
  dynamicTool?: string;
  /**
   * Asked before a tool reads a workspace file's contents into what it
   * returns ('model': the result goes to the model running the call), sends
   * them to an outside service it calls itself ('service'), or copies them
   * into another file (`{ file }`, absolute). False withholds that file. The
   * tier running the call answers from privacy.paths, and a 'model' question
   * it answers yes may move it onto a private model first. Absent, every read
   * is allowed.
   */
  mayRead?: (absPath: string, to: ReadDestination) => boolean;
  /**
   * Told of each file a result carries something of that was asked about
   * only as a 'scan' — a search's matching lines, or that it matched — so
   * the tier running the call knows where what it learns came from.
   */
  noteRead?: (absPath: string) => void;
  /**
   * True once the tier running the call is local-only (privacy.paths):
   * nothing it knows may leave this machine, so tools that send what they are
   * given elsewhere are refused. A function, asked at the moment of sending:
   * a read earlier in the same call can be what makes it so.
   */
  isOffline?: () => boolean;
  /** Keeps what a file was before the tool changes it (tools/utils/before.ts). */
  saveSnapshot?: (filePath: string, before: FileBefore) => Promise<void>;
  sendPeerSync?: (
    to: string,
    syncType: PeerSyncType,
    content: string | Record<string, unknown>,
  ) => void;
  getPeerMessages?: () => Array<{ fromId: string; content: unknown; timestamp: string }>;
  /**
   * Hand the worker a picture to show the model with its NEXT request — a
   * browser screenshot. Present only when that model can see images, so a
   * tool that has a picture to give checks for it before going to the
   * trouble. The picture never enters the result, the history, events or the
   * audit log; the worker sends it once and lets it go.
   */
  attachImage?: (image: ImageAttachment) => void;
  /**
   * Show the model a picture with its NEXT request: an image the person gave,
   * or a part of one, enlarged (view_image). Present only when the model
   * working on the subtask can see images. Unlike a screenshot it is the
   * content of the task, so the router never leaves it out for its price; like
   * one, it goes once and is not kept in the history.
   */
  showImage?: (image: ImageAttachment, caption: string) => void;
  /** Invalidate the transient screenshot before any browser action except extract_text, including nested calls. */
  clearImage?: () => void;
  /** Shared by calls authored in one model response, including generated tools and fallback calls. */
  browserBatch?: { acted: boolean };
  /**
   * The page looks exactly as in the last picture a tool handed over, so no
   * new one was taken: that one still stands for the page, if it has not
   * gone to the model yet. Present with `attachImage`.
   */
  keepImage?: () => void;
}

// ── Tier System ───────────────────────────────

export type TierRole = 'T1' | 'T2' | 'T3';
/**
 * A tier's lifecycle state.
 *
 * BLOCKED is terminal like COMPLETED and FAILED — the tier will never run,
 * because work it depended on failed first. It is NOT the same word as
 * `MessageStatus.BLOCKED` below, which means "running but stuck": one describes
 * a tier that never started, the other a tier that started and cannot finish.
 * Anything rendering a status label should treat BLOCKED as "skipped", not as
 * an error and not as in-progress.
 */
export type TierStatus = 'IDLE' | 'ACTIVE' | 'COMPLETED' | 'FAILED' | 'ESCALATED' | 'BLOCKED';

export type TaskComplexity = 'Simple' | 'Moderate' | 'Complex' | 'Highly Complex';

export interface TierConfig {
  role: TierRole;
  id: string;
  model: ModelInfo;
  parentId?: string;
}

// ── Inter-tier Messages (JSON Schema v1.0) ────

export type MessageType =
  | 'TASK_ASSIGNMENT'
  | 'STATUS_UPDATE'
  | 'RESULT'
  | 'ESCALATION'
  | 'PEER_SYNC';

export type MessageStatus =
  | 'IN_PROGRESS'
  | 'BLOCKED'
  | 'ESCALATING'
  | 'COMPLETED'
  | 'PARTIAL'
  | 'FAILED'
  | 'ESCALATED';

export interface CascadeMessage {
  version: '1.0';
  from: string;
  to: string;
  type: MessageType;
  taskId: string;
  timestamp: string;  // ISO 8601
  payload: MessagePayload;
}

export type MessagePayload =
  | T1ToT2Assignment
  | T2ToT3Assignment
  | StatusUpdate
  | T2Result
  | T3Result
  | EscalationPayload
  | PeerSyncPayload;

/** What a section came to, as one that builds on it is given it (core/tiers/handover.ts). */
export interface Handover {
  /** Its title. */
  from: string;
  output: string;
}

export interface T1ToT2Assignment {
  sectionId: string;
  sectionTitle: string;
  description: string;
  expectedOutput: string;
  constraints: string[];
  t3Subtasks: T3SubtaskSpec[];
  executionMode?: 'parallel' | 'sequential';
  dependsOn?: string[];
  peerT2Ids?: string[];
  /**
   * This section's share of what the run's cost cap has left for work, when
   * one is set. Its manager plans no more workers than that pays for.
   */
  budgetUsd?: number;
  /**
   * The user's request this run is doing, whole. Shown to the manager or
   * worker as context next to its own slice (cut to a bounded length when the
   * prompt is built, see core/tiers/original-request.ts), so details the plan
   * left out still reach it.
   */
  originalRequest?: string;
  /**
   * The planner's unstated requirements (core/tiers/implied-requirements.ts),
   * shown after the request in a block of their own, below it.
   */
  impliedRequirements?: string[];
  /** The work it builds on, done by now. */
  handover?: Handover[];
  /** The skill it is done by, as the plan names it, or more than one (core/skills/choice.ts). Its workers follow it too, unless they have their own. */
  skill?: string;
}

export interface T3SubtaskSpec {
  subtaskId: string;
  subtaskTitle: string;
  description: string;
  expectedOutput: string;
  constraints: string[];
  peerT3Ids: string[];
  dependsOn?: string[];
  executionMode?: 'parallel' | 'sequential';
  /** Spec slice: the exact file paths this subtask creates or edits. */
  files?: string[];
  /** Objectively verifiable acceptance checks for the subtask's output. */
  acceptance?: string[];
  /** False for a subtask that makes no file (it runs or checks something): no file is required of it, whatever paths its text names. */
  producesFiles?: boolean;
  /** What its answer is checked against, where the description is not that: it says how to do the work. */
  checkAs?: string;
  /** The ONLY background the worker needs — workers see nothing else, so the
   * planner must make it self-sufficient (keeps worker context minimal). */
  contextBrief?: string;
  /** The skill it is done by, where that is not its section's: 'none' for none. */
  skill?: string;
}

/** A change the user asked for while a run was going on, as a worker is told of it (core/steering/). */
export interface ChangeNote {
  id: string;
  /** The user's own words. */
  text: string;
  /** What it means for this subtask, where its manager said. */
  means?: string;
}

export interface T2ToT3Assignment {
  subtaskId: string;
  subtaskTitle: string;
  description: string;
  expectedOutput: string;
  constraints: string[];
  /**
   * Images the person attached, shown with the subtask's first message. Set
   * where the worker IS the answer (a Simple run's one worker); other workers
   * look at them with view_image, from the paths in the request.
   */
  images?: ImageAttachment[];
  peerT3Ids: string[];
  parentT2: string;
  sectionTitle?: string;
  dependsOn?: string[];
  executionMode?: 'parallel' | 'sequential';
  /** Spec slice fields — see T3SubtaskSpec. */
  files?: string[];
  acceptance?: string[];
  producesFiles?: boolean;
  /** See T3SubtaskSpec. */
  checkAs?: string;
  contextBrief?: string;
  /** The skill it is done by (core/skills/choice.ts). */
  skill?: string;
  /**
   * The user's request this run is doing, whole. Shown to the manager or
   * worker as context next to its own slice (cut to a bounded length when the
   * prompt is built, see core/tiers/original-request.ts), so details the plan
   * left out still reach it.
   */
  originalRequest?: string;
  /**
   * The person's own words, when the description carries more around them (a host's
   * guidance, memories). Checks of what was asked for read these: the guidance a host
   * adds can mention pictures without anyone asking for one.
   */
  askedFor?: string;
  /**
   * The planner's unstated requirements (core/tiers/implied-requirements.ts),
   * shown after the request in a block of their own, below it.
   */
  impliedRequirements?: string[];
  /** What its section builds on. Replaced when that has changed: its worker is told before its next step. */
  handover?: Handover[];
  /**
   * What the user has asked to have changed since the work began, as far as it touches this
   * subtask. Added to while its worker works, which reads what is new before its next step.
   */
  changes?: ChangeNote[];
}

export interface StatusUpdate {
  progressPct: number;
  currentAction: string;
  status: 'IN_PROGRESS' | 'BLOCKED' | 'ESCALATING';
  output?: string;
  /**
   * A review verdict, when this update is one. Carried as data rather than
   * folded into `currentAction`, which is a one-line field every surface
   * truncates — see core/tiers/review.ts.
   */
  review?: import('./core/tiers/review.js').ReviewVerdict | null;
}

export interface T2Result {
  sectionId: string;
  sectionTitle: string;
  /**
   * BLOCKED is not a kind of FAILED. A failed section was attempted and did not
   * work; a blocked one was never attempted, because something it depended on
   * failed first — so it spent no tokens and says nothing about whether it
   * would have worked. Reporting it as FAILED (which is what happened until
   * now) tells the user their work broke when in fact the scheduler protected
   * them from paying for work that could not succeed yet.
   */
  status: 'COMPLETED' | 'PARTIAL' | 'FAILED' | 'ESCALATED' | 'BLOCKED';
  t3Results: T3Result[];
  sectionSummary: string;
  issues: string[];
  /**
   * Set only on BLOCKED sections: which upstream work stopped this one, by
   * title and by id. Structured rather than flattened into `issues`, so a UI
   * can link a skipped section back to its cause instead of parsing prose.
   */
  blockedBy?: { ids: string[]; titles: string[] };
  /**
   * Set when this section reached PARTIAL because the user was asked about an
   * escalation and chose "skip" — not because a T2/T3 pipeline shortfall left
   * it incomplete. T1's reviewer pass sees only the section summary, so
   * without this flag it cannot tell "the model gave up" from "the user
   * decided this was good enough" and would generate a correction plan that
   * redoes exactly the work the user just chose to keep as-is.
   *
   * NOT set when the 'skip' came from `EscalationDecision.automatic` — no
   * listener wired, `autonomy: 'auto'`, or an aborted run. Nobody reviewed
   * that section, so it must stay eligible for the corrective pass.
   */
  userSkipped?: boolean;
  /** Changes the user asked for that touched this section, and whether they are in. For the administrator. */
  changes?: Array<{ id: string; text: string; in: boolean }>;
}

export interface T3ResultPayload {
  subtaskId: string;
  status: 'COMPLETED' | 'FAILED' | 'ESCALATED';
  output: string | Record<string, unknown>;
  testResults: {
    checksRun: string[];
    passed: string[];
    failed: string[];
  };
  issues: string[];
  peerSyncsUsed: string[];
  correctionAttempts: number;
  /** True when the subtask matched a privacy.paths local-only pattern — its raw output must be withheld from upper tiers. */
  localOnly?: boolean;
  /** `output` holds no answer, only why there is none. */
  noDraft?: boolean;
  /** A tool failed for good: another go could repeat what it did, or was billed for. */
  final?: boolean;
  /** The subtask it waited for, which did not finish: this one never started. */
  blockedBy?: string;
  /** Sibling workers this T3 asked its T2 to spawn (T3→T2 reinforcement request). */
  reinforcements?: T2ToT3Assignment[];
  /**
   * Every shell command this worker ran, in order, and whether it succeeded
   * by its exit status (not by anything a model said). Read by T1 to tell
   * whether the acceptance tests passed (acceptance-checks.ts).
   */
  commandRuns?: Array<{ command: string; ok: boolean }>;
  /**
   * What this worker has run (commands, and the code of scripts) since it last changed a program or
   * data, and since anything it ran failed. By what its tools did, not by what it says. A listing
   * is not among them (second-look.ts).
   */
  tried?: string[];
  /** Its answer passed its self-test as it is, a correction included. Absent when the check was left out for the budget. */
  checked?: boolean;
  /** The files it made or changed, by its file tools or while a command of its own ran. By their path in the project. */
  wrote?: string[];
  /** Of a second look: texts of the run that were there when it began, and gone after a command or tool of its own. */
  removed?: string[];
  /** Of a second look: the texts of the run that it has read, by what its tools returned. By their path in the project. */
  read?: string[];
}

export interface T3Result extends T3ResultPayload { }

/**
 * What a parked section tells the person who has to decide about it.
 *
 * `goal` and `summary` are the two that make the prompt answerable. Without
 * the goal the modal names a section and nothing else — "Main Task" is a
 * label, not a question — and without the summary the person is asked whether
 * to keep work they have not been shown. The issues alone say where it
 * stopped, which is the least useful third of the story on its own.
 */
export interface EscalationContext {
  sectionId: string;
  sectionTitle: string;
  /** What this section was asked to do, verbatim from its assignment. */
  goal?: string;
  /** Where it stopped — the failing workers' own reasons. */
  issues: string[];
  /** What only the person can answer, where that is why the section stopped. */
  question?: string;
  /** What it has produced so far, which "Skip" keeps and "Retry" discards. */
  summary: string;
  /** Where the section sits in T1's plan (1-based), when a plan split the run into sections. */
  position?: { index: number; of: number };
}

export interface EscalationPayload {
  raisedBy: string;
  sectionId?: string;
  subtaskId?: string;
  attempted: string[];
  blocker: string;
  needs: string;
}

export interface PeerSyncPayload {
  senderT3Id: string;
  recipientT3Id: string;
  syncType: PeerSyncType;
  content: string | Record<string, unknown>;
  subtaskId?: string;
}

export type PeerSyncType =
  | 'SHARE_OUTPUT'
  | 'RESOLVE_CONFLICT'
  | 'DIVIDE_WORK'
  | 'CHECK_ASSUMPTION'
  | 'SIGNAL_READY'
  // Broadcast when a worker generates a new runtime tool, so peers register it
  // instead of re-creating the same capability.
  | 'TOOL_CREATED'
  // File-lock and barrier traffic — surfaced so UIs can visualize how the
  // agents coordinate, not just what they hand each other.
  | 'COORDINATION';

export interface PeerMessage {
  fromId: string;
  toId: string;             // '*' = broadcast to all peers
  type: 'SYNC_DATA' | 'BARRIER';
  subtaskId: string;
  syncType?: PeerSyncType;
  payload: unknown;
  timestamp: string;
}

export interface PeerMessageEvent {
  fromId: string;
  toId?: string;          // undefined = broadcast to all peers
  syncType: PeerSyncType;
  payload?: string;
  timestamp: string;
  sessionId: string;
}

// ── Session & Memory ──────────────────────────

export interface Session {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  identityId: string;
  workspacePath: string;
  messages: StoredMessage[];
  metadata: SessionMetadata;
}

export interface StoredMessage {
  id: string;
  sessionId: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  timestamp: string;
  tokens?: TokenUsage;
  agentMessages?: CascadeMessage[];
  /** Files sent with this message: what they are, not their contents. */
  attachments?: MessageAttachmentRef[];
  /** Asked for while the request before it was being worked on: part of that, and no request of its own. */
  added?: boolean;
}

/** An image or document sent with a message in the desktop app. */
export interface MessageAttachmentRef {
  id: string;
  kind: 'image' | 'document';
  mime: string;
  filename: string | null;
  /** Bytes of an image, characters of a document's text. */
  size: number;
}

/** A file to keep: an image as base64, or a document as its text. */
export type NewMessageAttachment =
  | { kind: 'image'; mime: string; filename: string | null; data: string }
  | { kind: 'document'; filename: string; text: string };

export interface SessionMetadata {
  totalTokens: number;
  totalCostUsd: number;
  modelsUsed: string[];
  toolsUsed: string[];
  taskCount: number;
  branch?: string;
  checkpoint?: SessionCheckpoint;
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

export interface RuntimeNode {
  tierId: string;
  sessionId: string;
  parentId?: string;
  role: TierRole;
  label: string;
  status: TierStatus;
  currentAction?: string;
  progressPct?: number;
  updatedAt: string;
  workspacePath?: string;
  isGlobal?: boolean;
  output?: string;
}

export interface RuntimeNodeLog {
  id: string;
  sessionId: string;
  tierId: string;
  role: TierRole;
  label: string;
  status: TierStatus;
  currentAction?: string;
  progressPct?: number;
  timestamp: string;
  workspacePath?: string;
  isGlobal?: boolean;
  output?: string;
}

export type RuntimeScope = 'workspace' | 'global';

export interface RuntimeSnapshotPayload {
  scope?: RuntimeScope;
  source?: string;
  fetchedAt?: string;
  sessions: RuntimeSession[];
  nodes: RuntimeNode[];
  logs: RuntimeNodeLog[];
}

export interface RuntimeRefreshPayload {
  scope: RuntimeScope;
}

export interface SessionSubscriptionPayload {
  sessionId: string;
}

export interface PermissionDecisionPayload extends PermissionDecision {}

export interface SessionCheckpoint {
  taskId: string;
  timestamp: string;
  state: Record<string, unknown>;
}

export interface Identity {
  id: string;
  name: string;
  description?: string;
  avatar?: string;
  createdAt: string;
  defaultModel?: string;
  systemPrompt?: string;
  isDefault: boolean;
}

// ── Config ────────────────────────────────────

/** Outbound proxy. Unset fields fall back to the HTTPS_PROXY / HTTP_PROXY / NO_PROXY environment. */
export interface ProxyConfig {
  url?: string;
  username?: string;
  password?: string;
  noProxy?: string;
}

export interface CascadeConfig {
  version: '1.0';
  defaultIdentityId?: string;
  providers: ProviderConfig[];
  /** What the app this runs in calls the place keys are set, for messages about a key. Default: "Settings > Providers". */
  keysPlace?: string;
  models: ModelOverrides;
  tools: ToolsConfig;
  hooks: HooksConfig;
  dashboard: DashboardConfig;
  telemetry: TelemetryConfig;
  memory: MemoryConfig;
  tierLimits: TierLimits;
  budget: BudgetConfig;
  theme: string;
  workspace: WorkspaceConfig;
  /** Per-provider TpmLimiter overrides (tokens/minute). See tpm-limiter.ts. */
  rateLimits?: { providerTpm?: Partial<Record<ProviderType, number>> };
  /** Extended context: compact history/input that exceeds the model's window. */
  extendedContext?: ExtendedContextConfig;
  cascadeAuto?: boolean;
  /** Cascade Auto trade-off bias when picking a model. Default: 'balanced'. */
  autoBias?: 'balanced' | 'quality' | 'cost';
  /** How much the run's models think, for every call of the run. Default: 'auto'. */
  thinking?: ThinkingLevel;
  /** Public-benchmark data source settings for Cascade Auto. */
  benchmarks?: BenchmarksConfig;
  enableToolCreation?: boolean;
  /** Persist runtime-generated tools and reload them on startup (untrusted). Default: true. */
  persistDynamicTools?: boolean;
  /** Project knowledge (world state) settings. */
  knowledge?: { factsExtraction?: boolean };
  /** Workspace code index (Phase 3). Opt-in; registers a `code_search` tool. */
  codeIndex?: { enabled?: boolean; autoRefresh?: boolean; dbPath?: string };
  plugins?: string[];
  localConcurrency?: number;
  localInferenceTimeoutMs?: number;
  /** Timeout (ms) for one cloud call made without streaming. Default: 120000. */
  cloudInferenceTimeoutMs?: number;
  /**
   * How long (ms) a cloud model's stream may go with no data before the call counts as stalled
   * (the clock restarts on every chunk). A streamed call is capped at 3x this in all. Default: 300000.
   */
  cloudStallTimeoutMs?: number;
  /** Timeout (ms) for a tool-approval decision; denies (never auto-approves) on timeout. Default: 600000. */
  approvalTimeoutMs?: number;
  /**
   * Ask T2's and T1's models for advice on a dangerous tool's call before it
   * comes to you. They can't decide it (a dangerous call is always yours), so
   * each answer is advice only, shown in the desktop app's approval window,
   * and costs two model calls per request. Default: false.
   */
  approvalAdvice?: boolean;
  /** A separate, advisory model call for shell and Git commands that need a person's approval. Off by default. */
  commandSummaries?: boolean;
  /**
   * Pause for user approval of the plan. 'never' (default), 'complex' (Complex
   * runs only; 'always' is an alias), or 'all' (Moderate + Complex).
   */
  planApproval?: 'never' | 'complex' | 'all' | 'always';
  /** Plan-review behaviour for the boardroom gate. */
  planReview?: PlanReviewConfig;
  /** Autonomy level: 'manual' (default, prompts) or 'auto' (hands-off within guardrails). */
  autonomy?: 'manual' | 'auto';
  /** Max corrective re-plan passes before T1 returns the best partial. Default: 2. */
  maxReplanPasses?: number;
  /** Thorough runs under Cascade Auto: a cheaper model drafts the plan, the strongest checks and corrects it. Default: true. */
  planDraftReview?: boolean;
  /** Thorough runs that build files: the planner writes acceptance tests, workers pass them, a last section runs them. Default: true. */
  acceptanceChecks?: boolean;
  /** Another worker tries the finished work and puts right what does not hold, where it can be run. Default: true. */
  secondLook?: boolean;
  /** Thorough (T1) runs list unstated requirements before planning and hold the work to them. Default: true. */
  impliedRequirements?: boolean;
  /** Reflection / self-critique: goal-alignment critique + revise after self-test. Off by default. */
  reflection?: { enabled?: boolean; maxRounds?: number };
  /** Fast answer behaviour. `autoSimple`: pure small talk skips orchestration for a direct single-model reply. Default: true. */
  fastAnswer?: { autoSimple?: boolean };
  /** T3 wave execution: 'auto' (sequential for local, parallel for cloud), or force one. Default: 'auto'. */
  t3Execution?: 'auto' | 'parallel' | 'sequential';
  /** T3→T2 reinforcement: let a worker ask its manager to spawn sibling workers. Off by default. */
  reinforcements?: { enabled?: boolean; maxPerSection?: number };
  /**
   * Per-path privacy tiers. Paths matching a `local-only` pattern force the
   * subtask onto LOCAL models and withhold raw output from the tiers above
   * (T1/T2 see only success/fail). Patterns use .gitignore syntax, like
   * .cascadeignore.
   */
  privacy?: { paths?: Array<{ pattern: string; policy: 'local-only' }> };
  /**
   * Routing controls. `forceTier` pins the run's root tier — 'T1' (full
   * hierarchy), 'T2' (manager + workers), 'T3' (single worker) — bypassing the
   * complexity classifier. 'auto' (default) uses classification.
   */
  routing?: {
    forceTier?: 'auto' | 'T1' | 'T2' | 'T3';
    /**
     * Cache affinity: Cascade Auto keeps a model this run already chose for a
     * tier when its score is within this fraction of the best (default 0.03,
     * 3%), so calls reuse its prompt cache. 0 turns it off.
     */
    cacheAffinity?: number;
    /** Override the model-performance stats file (cloud → persistent volume). */
    perfStatsPath?: string;
    /** Read shared scores but don't record this run's outcomes when false. Default true. */
    learnFromOutcomes?: boolean;
  };
  /** Render the TUI in the alternate screen buffer (vim-style). Default: false. */
  altScreen?: boolean;
  /** Outbound proxy for everything Cascade sends (providers, web tools, plain fetch). */
  proxy?: ProxyConfig;
}

export interface PlanReviewConfig {
  /** A reviewer model critiques the plan (gaps/risks/cost) before you see it. Default: false. */
  autoReviewer?: boolean;
  /** Allow editing the plan (drop sections) in the approval dialog. Default: true. */
  editable?: boolean;
  /** Steering-note → re-plan → re-ask rounds allowed before proceeding. Default: 5. */
  maxRevisionRounds?: number;
}

export interface ModelOverrides {
  t1?: string;
  t2?: string;
  t3?: string;
  vision?: string;
}

export interface BenchmarksConfig {
  /** Fetch current quality scores from a public source. Default: true. */
  live?: boolean;
  /** How long a fetched snapshot stays fresh before re-fetching (hours). Default: 24. */
  refreshHours?: number;
  /** Override the quality-benchmark source URL. When unset, the bundled GitHub-raw snapshot is used. */
  sourceUrl?: string;
  /** Fetch current per-token prices from OpenRouter (free, no key). Default: true. */
  pricingLive?: boolean;
  /** Where the fetched live snapshot is cached. Cloud → the persistent volume,
   *  so live benchmark scores survive redeploys and are shared across requests
   *  instead of re-fetched on every fresh Cascade. Defaults to ~/.cascade. */
  cacheFile?: string;
}

export interface ToolsConfig {
  shellAllowlist: string[];
  shellBlocklist: string[];
  requireApprovalFor: string[];
  browserEnabled: boolean;
  /** Offer each worker only the tools its subtask calls for (core/tiers/worker-tools.ts). Default: true. */
  fitToSubtask?: boolean;
  /**
   * Let a run act on the desktop's built-in browser, not just read it. Separate
   * from `browserEnabled` (headless Playwright) because it drives the user's
   * signed-in session. See `src/config/schema.ts` and
   * `src/tools/browser-control.ts`.
   */
  agentBrowserControl?: boolean;
  /**
   * Where a hosted run gets a browser. Absent means the capability does not
   * exist on that surface. See `src/config/schema.ts` and
   * `src/browser/remote/provider.ts`.
   */
  remoteBrowser?: {
    provider?: 'cdp' | 'steel' | 'relay' | 'endpoint';
    url?: string;
    apiKey?: string;
    cdpHostHeader?: string;
    maxSessions?: number;
  };
  /**
   * What `browser_control` shows the model of a page. See
   * `src/config/schema.ts`. Absent means `list`.
   */
  browserVision?: 'off' | 'list' | 'image' | 'marked';
  mcpServers?: McpServerConfig[];
  /**
   * Names of MCP servers (matching McpServerConfig.name) that the user has
   * explicitly trusted. Servers not in this list require interactive
   * approval before they are spawned.
   */
  mcpTrusted?: string[];
  /** Web search backends — at least one should be configured for best results */
  webSearch?: WebSearchConfig;
  /**
   * Sandbox runtime for LLM-authored dynamic tools; every choice confines the
   * code. 'isolate' = hard V8 isolate (optional isolated-vm), 'wasm' = QuickJS
   * compiled to WebAssembly (always available), 'auto' (default) = the isolate
   * when available, else 'wasm'. 'worker' is retired and reads as 'wasm'.
   */
  dynamicToolSandbox?: 'isolate' | 'wasm' | 'auto' | 'worker';
  /**
   * Which jailer `shell`, `run_code` and `git` use, on top of approvals: 'auto'
   * (default) = bubblewrap on Linux where it works; elsewhere commands run
   * unjailed with keys scrubbed (see `commands`) and Git uses its hermetic
   * fallback. 'bwrap' requires bubblewrap; 'sandbox-exec' is retained but
   * refuses commands. 'off' explicitly disables confinement and scrubbing.
   */
  processJail?: 'auto' | 'bwrap' | 'sandbox-exec' | 'off';
  /**
   * The Commands setting: what `shell` and `run_code` may do. 'sandboxed'
   * (default) = in the jail where there is one; otherwise as they are, with
   * every provider key and configured secret out of their environment,
   * risky calls asked about first and commands naming protected paths
   * refused. 'ask' = every call asks first. 'never' = no command runs.
   */
  commands?: 'sandboxed' | 'ask' | 'never';
  /**
   * When set, ONLY these tool names are registered — every other built-in tool
   * (including shell/file/git, which have no other off-switch) is omitted
   * entirely rather than merely approval-gated. Built for embedding Cascade in
   * an untrusted/multi-tenant context (e.g. a hosted chat server) where the
   * full tool surface must never exist for a run, not just require a click to
   * use. `undefined`/omitted registers the full default set (unchanged
   * behavior). An empty array registers no tools at all.
   */
  enabledTools?: string[];
  /**
   * Tools to remove even when they would otherwise be registered. Reaches
   * tools registered outside `enabledTools` (MCP, media generation), which is
   * the only way to switch those off.
   */
  disabledTools?: string[];
}

export interface HooksConfig {
  preToolUse?: HookDefinition[];
  postToolUse?: HookDefinition[];
  preTask?: HookDefinition[];
  postTask?: HookDefinition[];
}

export interface HookDefinition {
  name?: string;
  command: string;
  tools?: string[];   // Only run for these tools (empty = all)
  timeout?: number;   // ms
}

export interface DashboardConfig {
  port: number;
  host: string;       // interface to bind to; defaults to 127.0.0.1 (loopback)
  auth: boolean;
  teamMode: 'single' | 'multi';
  secret?: string;    // JWT secret
}

export interface TelemetryConfig {
  enabled: boolean;
  posthogApiKey?: string;
  distinctId?: string;
}

export interface MemoryConfig {
  maxSessionMessages: number;
  autoSummarizeAt: number;   // token threshold
  retentionDays: number;
  /**
   * Opt-in: after a run completes, distill durable facts from the session into
   * the project knowledge store (undoable per-fact from the Knowledge tab).
   * Off by default — session content stays out of long-term memory unless the
   * user chooses otherwise.
   */
  rememberSessions?: boolean;
}

export interface ExtendedContextConfig {
  /** Off by default — when on, oversized history/input is compacted to fit. */
  enabled: boolean;
  /** How far past the model's native window an input may go before it's
   *  truncated (via chunk + map-reduce). 2 = up to 2× the window. */
  maxMultiplier: number;
}

export interface TierLimits {
  t1MaxTokens?: number;
  t2MaxTokens?: number;
  t3MaxTokens?: number;
  /** Per-tier sampling temperature (0–2). Applied only when a call doesn't set
   *  its own temperature — deterministic internal calls (temperature: 0) win. */
  t1Temperature?: number;
  t2Temperature?: number;
  t3Temperature?: number;
}

export interface BudgetConfig {
  dailyBudgetUsd?: number;
  sessionBudgetUsd?: number;
  /** Hard per-task token ceiling. Resets each run. Default 200k. */
  maxTokensPerRun?: number;
  /** Optional hard per-task cost ceiling (USD). */
  maxCostPerRunUsd?: number;
  /**
   * Consecutive systemic failures against one model before the run stops
   * launching work certain to fail the same way. Default 3.
   */
  failureThreshold?: number;
  warnAtPct: number; // 0-100, default 80
}

export interface WorkspaceConfig {
  cascadeMdPath: string;
  configPath: string;
  keystorePath: string;
  auditLogPath: string;
  debugWorldState?: boolean;
}

// ── CLI / UI ──────────────────────────────────

export type CascadeThemeName = 'midnight' | 'aurora' | 'ember' | 'tide' | 'bloom' | 'daybreak';
export type LegacyThemeName = 'cascade' | 'dark' | 'light' | 'dracula' | 'nord' | 'solarized';
export type ThemeName = CascadeThemeName | LegacyThemeName;

export interface Theme {
  name: ThemeName;
  colors: ThemeColors;
}

export interface ThemeColors {
  primary: string;
  secondary: string;
  accent: string;
  success: string;
  warning: string;
  error: string;
  info: string;
  muted: string;
  background: string;
  foreground: string;
  border: string;
  t1Color: string;
  t2Color: string;
  t3Color: string;
}

// ── Events ────────────────────────────────────

export type CascadeEventType =
  | 'task:start'
  | 'task:complete'
  | 'task:error'
  | 'tier:status'
  | 'tier:result'
  | 'tier:root'
  | 'tier:thinking'
  | 'stream:token'
  | 'stream:replace'
  | 'stream:done'
  | 'tool:approval-request'
  | 'tool:approval-response'
  | 'tool:execute'
  | 'tool:result'
  | 'tool:call'
  | 'cost:update'
  | 'session:save'
  | 'escalation'
  | 'peer:sync'
  | 'peer:message'
  | 'plan'
  | 'log'
  | 'run:cancelled'
  | 'budget:warning'
  | 'budget:exceeded'
  | 'permission:user-required'
  | 'mcp:approval-required'
  | 'plan:approval-required'
  | 'context:approval-required'
  | 'context:approval-closed'
  | 'context:compacted';

export interface CascadeEvent<T = unknown> {
  type: CascadeEventType;
  taskId?: string;
  tierId?: string;
  data: T;
  timestamp: string;
}

export interface ApprovalRequest {
  /** Plain text for the person deciding, never an approval. */
  commandSummary?: string;
  id: string;
  tierId: string;
  toolName: string;
  input: Record<string, unknown>;
  description: string;
  isDangerous: boolean;
  /**
   * From a local-only subtask (privacy.paths): its input may carry what it
   * read, so a host that shows it off this machine withholds it.
   */
  localOnly?: boolean;
  /** How risky this one call is, where Cascade could tell: see Risk. */
  risk?: Risk;
  /** Whether the run has a checkpoint /undo could take this back with; false when it has none. */
  undoable?: boolean;
}

/**
 * How risky one tool call is (src/core/permissions/risk.ts):
 *   safe         reads only.
 *   recoverable  changes the project in a way the run's checkpoint can undo.
 *   risky        something a checkpoint can't undo, or can't be told apart from one.
 */
export type RiskLevel = 'safe' | 'recoverable' | 'risky';
export type RiskCategory =
  | 'delete'
  | 'leaves-machine'
  | 'git-history'
  | 'install-system'
  | 'outside-project'
  | 'database'
  | 'processes'
  | 'permissions'
  | 'unrecorded'
  | 'unclassified';
export interface Risk {
  level: RiskLevel;
  /** For a risky call: which kind of risk. */
  category?: RiskCategory;
  /** In plain words, why. */
  reason: string;
  /**
   * For an undoable call: the files it names as what it writes, absolute.
   * Undoable only if the run's checkpoint records them; one the project's
   * .gitignore leaves out is not (see CascadeRunOptions.checkpointed).
   */
  writes?: string[];
  /**
   * For a delete: the files it names as what it removes, absolute, when every
   * one is a plain path (no glob or variable). Lets a worker tell a file it
   * created in this run from one another worker or the person wrote.
   */
  deletes?: string[];
}

export interface ApprovalResponse {
  id: string;
  approved: boolean;
  always?: boolean;
}

// ── Hierarchical Permission Escalation ────────

/**
 * A permission request raised by a T3 worker that must be evaluated
 * by T2, then T1, and finally the user if neither tier can decide.
 */
export interface PermissionRequest {
  /** Optional explanation for the approval card, independent of the decision. */
  commandSummary?: string;
  /** Unique request ID */
  id: string;
  /** T3 worker that requires the permission */
  requestedBy: string;
  /** T2 manager that owns this T3 worker */
  parentT2Id: string;
  /** Tool being requested */
  toolName: string;
  /** Tool input arguments */
  input: Record<string, unknown>;
  /** Whether the tool is flagged as dangerous */
  isDangerous: boolean;
  /** How risky this one call is (src/core/permissions/risk.ts). */
  risk?: Risk;
  /** Whether the run has a checkpoint /undo could take this back with. */
  undoable?: boolean;
  /** What the T3 subtask is trying to accomplish */
  subtaskContext: string;
  /** What the parent T2 section's goal is */
  sectionContext: string;
  /** What T1's overall task goal is (injected when escalated to T1) */
  taskContext?: string;
  /**
   * When true, bypass the session approval cache so this request always reaches
   * a fresh decision. Set for UNTRUSTED runtime tools (loaded from disk or
   * received from a peer) so a prior `always` approval cannot silently
   * auto-approve a later dangerous action.
   */
  forceReprompt?: boolean;
  /** Set by the host for a generated helper. Independent of the command's own prompt policy. */
  trustedDelegate?: boolean;
  /**
   * The caller is local-only (privacy.paths): its input may carry what it
   * read, so no tier's model is asked about it — T2 and T1 may run on cloud
   * models. It is decided by rule or by the user.
   */
  localOnly?: boolean;
  /**
   * Only the person may answer: no tier's model decides it, and no answer a
   * model gave earlier in the run stands for it. Set for an action in the
   * person's own browser that can do something they can't take back (pay,
   * delete, send, subscribe…), where what the run is signed in as is theirs.
   * An "allow for this run" they give still covers later ones.
   */
  askPerson?: boolean;
  /**
   * Escalation trail — each engaged tier's non-binding recommendation as the
   * request rose toward the user. Dangerous tools never get a terminal
   * decision from a tier; the tier records its advice here instead, so the
   * user sees who asked and what T2/T1 thought.
   */
  trail?: PermissionTrailEntry[];
}

/** One tier's advisory verdict recorded while a request escalated upward. */
export interface PermissionTrailEntry {
  tier: 'T2' | 'T1';
  verdict: 'approve' | 'deny' | 'unsure';
  reason?: string;
}

/**
 * A decision made at any tier (T2, T1, or USER) about a PermissionRequest.
 */
export interface PermissionDecision {
  /** ID of the PermissionRequest this responds to */
  requestId: string;
  /** Whether the tool call is approved */
  approved: boolean;
  /**
   * If true, cache this decision for the session so the same tool
   * is not asked about again (section-wide scope for T2, task-wide for T1).
   */
  always?: boolean;
  /** Which tier made the decision */
  decidedBy: 'T2' | 'T1' | 'USER';
  /** Optional explanation from the evaluating tier */
  reasoning?: string;
}

// ── Audit ─────────────────────────────────────

export interface AuditEntry {
  id: string;
  sessionId: string;
  timestamp: string;
  tierId: string;
  action: 'tool_call' | 'file_change' | 'agent_decision' | 'approval' | 'escalation' | 'error';
  details: Record<string, unknown>;
}

// ── Scheduler ─────────────────────────────────

export interface ScheduledTask {
  id: string;
  name: string;
  cronExpression: string;
  prompt: string;
  identityId?: string;
  workspacePath?: string;
  createdAt: string;
  lastRun?: string;
  nextRun?: string;
  enabled: boolean;
}

// ── Notifications ─────────────────────────────

export interface WebhookConfig {
  url: string;
  events: CascadeEventType[];
  secret?: string;
  headers?: Record<string, string>;
}

// ── SDK ───────────────────────────────────────

/** A way of doing some kind of work that a run may choose for a part of its own. */
export interface SkillOffer {
  id: string;
  name: string;
  /** What it is for: what it is chosen by. */
  description: string;
  /** Read only by the agents that work by it. */
  instructions: string;
}

/** A place to run things that a host can give a run once it turns out to need one. */
export interface WorkspaceOffer {
  /** What there is, and what each can do, in a line for the model that decides. */
  kinds: ReadonlyArray<{ key: string; can: string }>;
  /** The names of the files the user attached: what is to be done with one often decides it. */
  files?: readonly string[];
  /**
   * The request needs this one, and `why`, in words for the user. The host asks them, opens it and
   * registers its tools (`addRemoteTools`) before it answers. `prompt` takes the place of the run's.
   * Null: not turned on, and the run goes on without.
   */
  open(kind: string, why: string): Promise<{ prompt?: string } | null>;
}

export interface CascadeRunOptions {
  prompt: string;
  /** Asked for only when the request needs something to be run. Never for a greeting, a short question or a fast answer. */
  workspaceOffer?: WorkspaceOffer;
  /**
   * Skills to choose from, the most used first. One small call decides which of them the request
   * calls for, often none; each goes to the part of the work it is for. `skill:used` says which
   * were used.
   */
  skills?: SkillOffer[];
  images?: ImageAttachment[];
  workspacePath?: string;
  identityId?: string;
  sessionId?: string;
  conversationHistory?: ConversationMessage[];
  streamCallback?: (chunk: StreamChunk) => void;
  /** The signal lets hosts remove a prompt on timeout, withdrawal or resolution. */
  approvalCallback?: (request: ApprovalRequest, signal?: AbortSignal) => Promise<boolean | { approved: boolean; always: boolean }>;
  /** Set false for a callback that answers automatically, so no command review is requested. */
  interactiveApprovals?: boolean;
  /**
   * The person explicitly confirmed this one interactive run in a trusted
   * workspace. Allows risky commands without asking. Never copy from settings,
   * saved chats, queued messages or a job. Does not grant browser access.
   */
  completeAutonomous?: boolean;
  /**
   * The host checkpoints the project around this run, so a change to it can
   * be undone. In auto mode (`autonomy: 'auto'`) a call that only makes such
   * a change then goes ahead without asking; only a risky one asks (see
   * Risk), and a person's "allow for this run" covers that kind of risk, not
   * the whole tool.
   */
  undoable?: boolean;
  /**
   * With `undoable`: whether the run's checkpoint records every one of these
   * files (absolute paths). A write to one it doesn't (the project's
   * .gitignore leaves it out) is asked about in auto mode, like any other
   * change /undo couldn't put back.
   */
  checkpointed?: (paths: string[]) => Promise<boolean>;
  /**
   * An optional `AbortSignal` to cancel the run mid-execution.
   * When aborted, all tiers (T1 → T2 → T3) stop at the next safe checkpoint
   * and a `run:cancelled` event is emitted on the Cascade instance.
   * The `run()` call resolves (not rejects) with a partial result.
   *
   * @example
   * const controller = new AbortController();
   * cascade.run({ prompt: '...', signal: controller.signal });
   * // later:
   * controller.abort();
   */
  signal?: AbortSignal;
  /**
   * An optional, pre-computed complexity verdict for this run — e.g. from a
   * cheap on-device classifier the caller ran first. When provided (and no tier
   * is manually forced), the orchestrator uses it as the starting verdict and
   * skips its own classifier LLM call, saving that round-trip. The heuristic
   * complexity floors and mid-run escalation still apply, so an under-estimate
   * can't strand genuinely complex work on a cheap tier. Only the first three
   * levels are accepted as a hint; 'Highly Complex' is derived server-side.
   */
  complexityHint?: Exclude<TaskComplexity, 'Highly Complex'>;
  /**
   * "Fast answer" — bypass the whole T1/T2/T3 orchestration and reply with a
   * single mid-tier model, no tools and no artifact verification. For quick
   * questions and small edits where the multi-agent machinery just adds latency
   * and cost. The reply still streams and is persisted like a normal turn.
   */
  fastAnswer?: boolean;
  /**
   * The user's ACTUAL message, for routing decisions only, when `prompt` has
   * been augmented by the host (system guidance, memories, documents). The
   * complexity heuristics/classifier and task-type analysis read this instead
   * of the augmented prompt, so a bare "hi" still routes as small talk. The
   * model still receives the full `prompt`. Defaults to `prompt` when unset.
   */
  routingPrompt?: string;
  /**
   * The person has a project open that the run can look into. A short question ("How does the
   * sign-in work?") may well be about it, so none is answered from what a model knows alone.
   */
  projectOpen?: boolean;
  /**
   * The person's own message, for a card that asks them something. Only shown, never routed by:
   * for a host whose `prompt` carries the conversation too. Defaults to `routingPrompt`, then `prompt`.
   */
  shownPrompt?: string;
  /**
   * Optional model id to use for a fast answer (e.g. 'gpt-4o-mini'). When unset,
   * a validated mid-tier model is auto-selected. Ignored unless `fastAnswer`.
   */
  fastAnswerModel?: string;
}

export interface CascadeRunResult {
  output: string;
  /**
   * The messages the user sent while the run was going on (`Cascade.steer`), and what became of
   * each. One left at `next` was not for this run: send it as the next message.
   */
  steered?: import('./core/steering/steering.js').SteerUpdate[];
  sessionId: string;
  taskId: string;
  usage: TokenUsage;
  t2Results: T2Result[];
  /** The files its agents made or changed, whoever of them, by their tools or while a command of theirs ran. By their path in the project. */
  wrote?: string[];
  /** The limit that stopped the run, or had it write its answer from what was done. */
  limit?: 'run' | 'day' | 'chat' | 'tokens';
  /** The files that were there before it and went while a command of its agents ran. */
  took?: string[];
  durationMs: number;
  /** Per-tier cost breakdown (USD). Available when the router tracked stats. */
  costByTier?: Record<string, number>;
  /** Per-tier total token counts. Available when the router tracked stats. */
  tokensByTier?: Record<string, number>;
  /** Per-feature (T2 section) cost breakdown (USD) — "what did this feature cost?". */
  costByFeature?: Record<string, number>;
  /** Per-tier cost as a percentage of total spend (0–100). */
  costPercentByTier?: Record<string, number>;
}
