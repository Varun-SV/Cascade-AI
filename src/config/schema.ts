// ─────────────────────────────────────────────
//  Cascade AI — Config Schema (Zod)
// ─────────────────────────────────────────────

import { z } from 'zod';

export const ProviderConfigSchema = z.object({
  type: z.enum(['anthropic', 'openai', 'gemini', 'azure', 'openai-compatible', 'openrouter', 'ollama', 'chatgpt', 'copilot', 'huggingface']),
  label: z.string().optional(),
  apiKey: z.string().optional(),
  baseUrl: z.string().url().optional(),
  deploymentName: z.string().optional(),
  apiVersion: z.string().optional(),
  model: z.string().optional(),
  authToken: z.string().optional(),
  credentialSource: z.string().optional(),
  /**
   * "This endpoint is self-hosted, so inference genuinely costs $0."
   * Only meaningful for `ollama` and `openai-compatible`. Unset ⇒ inferred:
   * ollama is local, openai-compatible is local when its baseUrl is
   * loopback/LAN. Set it explicitly to override — e.g. `false` for an Ollama
   * instance you rent, `true` for a llama.cpp box on your own LAN reached by
   * hostname.
   */
  local: z.boolean().optional(),
  /**
   * "This endpoint is on my machine or my private network", for one whose
   * address cannot show it — a bare name like `ollama` in a compose file, or
   * a name a private DNS zone serves. A `privacy.paths` local-only subtask
   * may then run on it. Loopback, private-range and `.local` addresses need
   * no flag. Only meaningful for `ollama` and `openai-compatible`.
   */
  privateNetwork: z.boolean().optional(),
  /** Region for providers whose price varies by region (Azure: global | us | eu | …). */
  region: z.string().optional(),
});

export const ModelOverridesSchema = z.object({
  t1: z.string().optional(),
  t2: z.string().optional(),
  t3: z.string().optional(),
  vision: z.string().optional(),
});

export const McpServerConfigSchema = z
  .object({
    name: z.string(),
    // Local (stdio) transport.
    command: z.string().optional(),
    args: z.array(z.string()).optional(),
    env: z.record(z.string(), z.string()).optional(),
    // Remote (hosted-safe) transport.
    url: z.string().url().optional(),
    headers: z.record(z.string(), z.string()).optional(),
    // Path to this server's OAuth token store (set by `cascade mcp connect`).
    oauthStore: z.string().optional(),
    readOnlyPreset: z.string().min(1).optional(),
    workGrant: z.custom<() => Promise<import('../connections/oauth.js').WorkGrant>>((v) => typeof v === 'function').optional(),
    readAccess: z.custom<() => boolean>((v) => typeof v === 'function').optional(),
  })
  .refine((s) => !!s.command || !!s.url, {
    message: 'MCP server needs either a command (local) or a url (remote).',
  });

export const WebSearchConfigSchema = z.object({
  /** Base URL of your SearXNG instance (e.g. http://localhost:8080) */
  searxngUrl: z.string().optional(),
  /** Brave Search API key — get one at https://api.search.brave.com */
  braveApiKey: z.string().optional(),
  /** Tavily API key — get one at https://tavily.com */
  tavilyApiKey: z.string().optional(),
  /** Max results per search (default 5) */
  maxResults: z.number().default(5),
  /**
   * Send `searxngUrl` through the SSRF guard. Off for a local run, where the
   * URL is the machine owner's own config and a self-hosted SearXNG is
   * routinely on a private address; on for a host that accepts it from a
   * request. See `src/tools/web-search.ts`.
   *
   * It has to be named HERE, not just on the TypeScript interfaces: the config
   * passes through `CascadeConfigSchema.parse()` on its way into a run, and
   * zod drops every key this object does not declare.
   */
  guardSearxngUrl: z.boolean().optional(),
});

export const ProxyConfigSchema = z.object({
  /**
   * HTTP(S) proxy for everything Cascade sends: `http://host:3128` or
   * `https://host:3128`, optionally `http://user:pass@host:3128`. Empty or
   * absent: fall back to HTTPS_PROXY / HTTP_PROXY from the environment.
   */
  url: z.string().optional().refine((v) => {
    if (!v?.trim()) return true;
    try {
      const t = v.trim();
      const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : `http://${t}`);
      return u.protocol === 'http:' || u.protocol === 'https:';
    } catch { return false; }
  }, { message: 'A proxy address looks like http://host:3128 or https://host:3128.' }),
  /** Credentials, when not written into `url`. */
  username: z.string().optional(),
  password: z.string().optional(),
  /** Hosts that skip the proxy: comma-separated names, .domains, IPs, CIDR ranges. Loopback always does. */
  noProxy: z.string().optional(),
});

export const ToolsConfigSchema = z.object({
  shellAllowlist: z.array(z.string()).default([]),
  shellBlocklist: z.array(z.string()).default(['rm -rf', 'sudo rm', 'format', 'mkfs']),
  requireApprovalFor: z.array(z.string()).default([]),
  browserEnabled: z.boolean().default(false),
  /**
   * Offer each worker only the tools its subtask calls for: the file, search,
   * shell, code and git tools always, and the image, video, document, audio,
   * web and GitHub tools when the subtask, its files or the request mention
   * them. Connector (MCP) and runtime-made tools are always offered, and a
   * worker that calls a tool it was not offered gets it. Every definition is
   * resent on every model call, so this saves tokens on each worker turn.
   */
  fitToSubtask: z.boolean().default(true),
  /**
   * Let a run ACT on the page open in the desktop's built-in browser — click,
   * type, submit — not just read it.
   *
   * Distinct from `browserEnabled`, which turns on the headless Playwright
   * tool. That one drives a throwaway browser with an empty cookie jar; this
   * one drives the session the user is signed into, which is a different order
   * of consequence and so gets its own switch rather than riding on that one.
   *
   * Off by default. Turning it on does not hand anything over silently: the
   * tool still goes through the approval chain, and the browser panel carries a
   * stop control for the run that is acting.
   */
  agentBrowserControl: z.boolean().default(false),
  /**
   * Where a HOSTED run gets a browser, since it has none of its own.
   *
   * The desktop drives the Chromium the user is signed into and can watch. A
   * server has neither, and running one inside the container is wrong twice
   * over — page JavaScript issues requests no URL check ever sees, from inside
   * the trust boundary, and a session costs 200-400 MB. So this points at a
   * browser somebody else runs.
   *
   * Absent by default: no provider, no capability. There is nothing to turn
   * off because nothing is registered until an endpoint is supplied.
   */
  remoteBrowser: z.object({
    /**
     * `cdp` for an endpoint you run; `steel` for a Steel deployment; `relay` for the
     * user's own browser on their own device, which only a server with the browser
     * relay can serve, one run at a time (see cloud/server/src/remote-browser.ts);
     * `endpoint` for a user's own CDP endpoint, which only a server serves, per run
     * (cloud/server/src/user-endpoint.ts).
     */
    provider: z.enum(['cdp', 'steel', 'relay', 'endpoint']).optional(),
    /** The websocket endpoint for `cdp`, or the API base for `steel`. */
    url: z.string().optional(),
    apiKey: z.string().optional(),
    /** Narrow Chromium DevTools Host-header compatibility override. */
    cdpHostHeader: z.literal('localhost').optional(),
    /**
     * Concurrent sessions. One by default and deliberately so: every session
     * is billed, and a wave of workers each opening their own is a cost the
     * user did not choose. Raising it is a decision, not a default.
     */
    maxSessions: z.number().int().min(1).max(16).default(1),
  }).optional(),
  /**
   * What `browser_control` shows the model of a page, where the browser can
   * describe one (a remote browser today; the desktop's keeps selectors).
   *
   *   - `off`: page text and CSS selectors, as before page views existed.
   *   - `list`: a list of the page's controls, each with a ref the model can
   *     act on. Every model can read it.
   *   - `image`: the list, plus a screenshot for models that can see images.
   *   - `marked`: the list, plus a screenshot with each ref drawn on it.
   *
   * `list` by default: the screenshot costs tokens on every step and has not
   * yet been shown to pay for them.
   */
  browserVision: z.enum(['off', 'list', 'image', 'marked']).default('list'),
  mcpServers: z.array(McpServerConfigSchema).optional(),
  mcpTrusted: z.array(z.string()).optional(),
  /** Web search backends — at least one should be configured for best results */
  webSearch: WebSearchConfigSchema.optional(),
  /**
   * Sandbox runtime for LLM-authored dynamic tools. Every choice confines the
   * code — no Node globals, only the gated callTool and fetch bridges:
   * - 'isolate': hard V8 isolate (isolated-vm), an optional native dependency;
   *   the WebAssembly sandbox runs the tool when it isn't installed.
   * - 'wasm': QuickJS compiled to WebAssembly, on a thread of its own. Ships
   *   with Cascade, so it is there on every platform, the desktop app included.
   * - 'auto' (default): the isolate when `isolated-vm` loads, else 'wasm'.
   * 'worker', a bare thread that confined nothing, is retired: it reads as 'wasm'.
   */
  dynamicToolSandbox: z.enum(['isolate', 'wasm', 'auto', 'worker'])
    .transform((mode) => (mode === 'worker' ? 'wasm' : mode))
    .default('auto'),
  /**
   * Confinement for `shell`, `run_code` and `git`, on top of approvals. The
   * jail hides Cascade's own files, the built-in secrets and — from a caller
   * that is not local-only — local-only paths; gives each command its own
   * process namespace; and cuts the network for a local-only caller.
   * - 'auto' (default): bubblewrap on Linux where it works. Elsewhere
   *   (Windows, macOS, or a Linux without working bubblewrap) `shell` and
   *   `run_code` run unjailed under the `commands` setting below (keys
   *   scrubbed, risky calls asked about, protected paths refused); `git`,
   *   whose operations it checks itself, runs with provider keys removed
   *   from its environment and no configuration that can start a program
   *   (tools/git-hermetic.ts). Before `commands` existed this refused them.
   * - 'bwrap': require bubblewrap. 'sandbox-exec' is retained but refuses commands.
   * - 'off': no jail and no scrubbing.
   */
  processJail: z.enum(['auto', 'bwrap', 'sandbox-exec', 'off']).default('auto'),
  /**
   * The Commands setting (Settings → Commands): what `shell` and `run_code`
   * may do. 'sandboxed' (default): "sandboxed when available", as above.
   * 'ask': every call asks first. 'never': no command runs.
   */
  commands: z.enum(['sandboxed', 'ask', 'never']).default('sandboxed'),
  /**
   * When set, ONLY these tool names are registered — the sole way to omit a
   * built-in tool (shell/file/git/…) from existing at all, rather than just
   * gating it behind approval. Omitted = full default set (unchanged).
   */
  enabledTools: z.array(z.string()).optional(),
  /**
   * Tools to remove even when they would otherwise be registered. Unlike
   * `enabledTools` (an allowlist over the built-in set), this also reaches
   * tools registered outside it — MCP tools and media generation — which is
   * the only way to turn those off.
   */
  disabledTools: z.array(z.string()).optional(),
});

export const HookDefinitionSchema = z.object({
  name: z.string().optional(),
  command: z.string(),
  tools: z.array(z.string()).optional(),
  timeout: z.number().optional(),
});

export const HooksConfigSchema = z.object({
  preToolUse: z.array(HookDefinitionSchema).optional(),
  postToolUse: z.array(HookDefinitionSchema).optional(),
  preTask: z.array(HookDefinitionSchema).optional(),
  postTask: z.array(HookDefinitionSchema).optional(),
});

export const DashboardConfigSchema = z.object({
  port: z.number().default(4891),
  /**
   * Interface to bind the dashboard HTTP/WebSocket server to. Defaults to
   * loopback so the dashboard — which exposes /api/run (arbitrary task
   * execution) and config mutation — is never reachable from the network
   * unless the operator explicitly opts in (e.g. "0.0.0.0" for team mode).
   */
  host: z.string().default('127.0.0.1'),
  auth: z.boolean().default(true),
  teamMode: z.enum(['single', 'multi']).default('single'),
  secret: z.string().optional(),
});

export const TelemetryConfigSchema = z.object({
  enabled: z.boolean().default(false),
  posthogApiKey: z.string().optional(),
  distinctId: z.string().optional(),
});

export const MemoryConfigSchema = z.object({
  maxSessionMessages: z.number().default(1000),
  autoSummarizeAt: z.number().default(150_000),
  retentionDays: z.number().default(90),
  /** Opt-in session→knowledge distillation after each run. Default: false. */
  rememberSessions: z.boolean().default(false),
});

export const TierLimitsSchema = z.object({
  t1MaxTokens: z.number().optional(),
  t2MaxTokens: z.number().optional(),
  t3MaxTokens: z.number().optional(),
  // Per-tier sampling temperature (0–2). Applied only to calls that don't set
  // their own temperature — internal deterministic calls (classification,
  // routing) pin temperature: 0 explicitly and are never overridden.
  t1Temperature: z.number().min(0).max(2).optional(),
  t2Temperature: z.number().min(0).max(2).optional(),
  t3Temperature: z.number().min(0).max(2).optional(),
});

export const ExtendedContextConfigSchema = z.object({
  enabled: z.boolean().default(false),
  // 1 = no headroom past the window (compact-to-fit only); 2–3 = allow chunking
  // an input up to N× the window before truncating. Bounded to keep cost sane.
  maxMultiplier: z.number().min(1).max(5).default(2),
});

export const BudgetConfigSchema = z.object({
  dailyBudgetUsd:   z.number().optional(),
  sessionBudgetUsd: z.number().optional(),
  /**
   * Per-task token ceiling, so a mis-routed trivial task can never fan out into
   * a runaway multi-agent burn. At 80% of it the run starts no new work and
   * writes its answer from what is done; it is stopped outright only past it
   * (router/run-budget.ts). Resets every run. Raise it for genuinely large
   * jobs. Defaults to 200k. Input served from the provider's prompt cache
   * counts at its price ratio (a tenth for most models), so a long, cheap tool
   * loop isn't cut short by tokens that cost almost nothing.
   */
  maxTokensPerRun:  z.number().int().positive().default(200_000),
  /**
   * Optional per-task cost ceiling (USD). The run plans within it — sections,
   * workers and Cascade Auto's models are sized to what it has left — and at
   * 80% starts no new work and writes its answer from what is done. It is the
   * hard stop past that. Unset = only the token cap applies.
   */
  maxCostPerRunUsd: z.number().positive().optional(),
  /**
   * Consecutive systemic failures against ONE model before the run stops
   * launching work that would fail the same way (dead key, wrong model id,
   * exhausted quota). Lower reacts sooner and wastes less; higher absorbs a
   * longer transient before giving up. Only failures that will certainly repeat
   * are counted — see core/run-breaker.ts.
   */
  failureThreshold: z.number().int().min(1).max(20).default(3),
  warnAtPct:        z.number().default(80),
});

export const WorkspaceConfigSchema = z.object({
  cascadeMdPath: z.string().default('CASCADE.md'),
  configPath: z.string().default('.cascade/config.json'),
  keystorePath: z.string().default('.cascade/keystore.enc'),
  auditLogPath: z.string().default('.cascade/audit.log'),
  debugWorldState: z.boolean().default(false),
});

export const CascadeConfigSchema = z.object({
  version: z.literal('1.0').default('1.0'),
  defaultIdentityId: z.string().optional(),
  providers: z.array(ProviderConfigSchema).default([]),
  keysPlace: z.string().optional(),
  models: ModelOverridesSchema.prefault({}),
  tools: ToolsConfigSchema.prefault({}),
  hooks: HooksConfigSchema.prefault({}),
  dashboard: DashboardConfigSchema.prefault({}),
  telemetry: TelemetryConfigSchema.prefault({}),
  memory: MemoryConfigSchema.prefault({}),
  tierLimits: TierLimitsSchema.prefault({}),
  extendedContext: ExtendedContextConfigSchema.prefault({}),
  budget: BudgetConfigSchema.prefault({}),
  theme: z.string().default('cascade'),
  workspace: WorkspaceConfigSchema.prefault({}),
  /** Outbound proxy (Settings → Proxy). Unset: the HTTPS_PROXY / HTTP_PROXY environment. */
  proxy: ProxyConfigSchema.optional(),
  /**
   * Tokens a minute to keep to, per provider, for the router's TpmLimiter.
   * Unset, it paces only what a provider has refused. Documented as a raw
   * config field for a while before this — since CascadeConfigSchema strips
   * unknown keys, a config file setting it was silently discarded and the
   * override never reached TpmLimiter's constructor. Optional/permissive on
   * provider name (not a ProviderType enum) so a config still validates
   * against a slightly newer/older provider list than this schema knows.
   */
  rateLimits: z
    .object({
      providerTpm: z.record(z.string(), z.number().positive()).optional(),
    })
    .optional(),
  /**
   * Cascade Auto: when true, the TaskAnalyzer selects the optimal model for each
   * tier based on task type and complexity, overriding the static priority lists.
   * Heuristic-first with AI inference fallback (adds ~0–500ms per task).
   * ON by default since v0.19.0 — "Auto" without it was just a static priority
   * list, not the benchmark-value routing the docs describe. Explicit per-tier
   * model pins are unaffected; disable via config/Settings → Advanced.
   */
  cascadeAuto: z.boolean().default(true),
  /**
   * Cascade Auto trade-off bias when picking a model for a task:
   *   - 'balanced' (default): quality × cost-efficiency — cheap models win
   *     trivial tasks, strong models win hard ones.
   *   - 'quality': pick the highest-benchmark model; cost only breaks ties.
   *   - 'cost': pick the cheapest model that clears a per-task quality floor.
   */
  autoBias: z.enum(['balanced', 'quality', 'cost']).default('balanced'),
  thinking: z.enum(['auto', 'off', 'low', 'medium', 'high']).optional(),
  /**
   * Public-benchmark data source for Cascade Auto. All fields have safe
   * defaults so zero config "just works" — live data is fetched in the
   * background and the bundled snapshot is used until it arrives (or offline).
   */
  benchmarks: z
    .object({
      /** Fetch current quality scores from a public source. Default: true. */
      live: z.boolean().default(true),
      /** How long a fetched snapshot stays fresh before re-fetching (hours). */
      refreshHours: z.number().min(0).default(24),
      /**
       * Override the quality-benchmark source URL (must return the snapshot
       * JSON shape). When unset, the maintained GitHub-raw snapshot is used.
       */
      sourceUrl: z.string().url().optional(),
      /** Fetch current per-token prices from OpenRouter (free, no key). */
      pricingLive: z.boolean().default(true),
      /** Cache location for the fetched snapshot (cloud → persistent volume). */
      cacheFile: z.string().optional(),
    })
    .prefault({}),
  /**
   * Runtime Tool Creation: when true, T3 workers can generate and register new tools
   * at runtime via the ToolCreator when no existing tool can handle a required operation.
   * Generated tools are session-scoped and sandboxed (see tools.dynamicToolSandbox).
   * HTTP calls from generated tools require approval.
   */
  enableToolCreation: z.boolean().default(true),
  /**
   * Project knowledge (world state). `factsExtraction`: after each worker
   * completes, run a cheap extraction pass that distills its output into
   * queryable entity/relation/value facts (superseding older facts), which T1
   * queries during planning instead of replaying the whole linear log. Best-effort
   * and non-blocking; set false to keep only the raw linear log.
   */
  knowledge: z.object({
    factsExtraction: z.boolean().default(true),
  }).prefault({}),
  /**
   * Fast answer behaviour. `autoSimple`: pure small talk ("hi", "who are you")
   * skips the T1/T2/T3 machinery for a direct single-model reply — same cost
   * shape as the explicit fast-answer toggle, applied automatically.
   */
  fastAnswer: z.object({
    autoSimple: z.boolean().default(true),
  }).prefault({}),
  /**
   * Workspace code index (Phase 3). Opt-in. When enabled, Cascade registers a
   * `code_search` tool backed by a hybrid + reranked index of the workspace so
   * workers can find code by meaning. Build/refresh the index with
   * `cascade index`; set autoRefresh to update it at run start (incremental —
   * only changed files are re-embedded).
   */
  codeIndex: z
    .object({
      enabled: z.boolean().default(false),
      autoRefresh: z.boolean().default(false),
      /** SQLite file for the index. Defaults to <workspace>/.cascade/code-index.db. */
      dbPath: z.string().optional(),
    })
    .prefault({}),
  /**
   * Persist runtime-generated tools to .cascade/dynamic-tools.json and reload them
   * on startup for cross-run dedup. Reloaded (and peer-received) tools are always
   * treated as UNTRUSTED — their dangerous actions re-escalate. Set false to disable
   * persistence entirely.
   */
  persistDynamicTools: z.boolean().default(true),
  /**
   * External plugin paths or npm package names to load at startup.
   * Each entry must export a default ToolPlugin object.
   * Example: ["./plugins/my-tool.js", "cascade-plugin-slack"]
   */
  plugins: z.array(z.string()).default([]),
  /**
   * Maximum number of concurrent inference requests to any local model provider
   * (e.g. Ollama). Defaults to 1 to prevent GPU memory pressure when multiple
   * T3 workers run in parallel on a single-GPU machine.
   */
  localConcurrency: z.number().int().min(1).default(1),
  /**
   * Timeout in milliseconds for a single local model inference call.
   * Local models can take minutes for large parameter counts. Default: 5 minutes.
   */
  localInferenceTimeoutMs: z.number().int().min(1000).default(300_000),
  /**
   * Timeout (ms) for one cloud call made without streaming (the task classifier, small
   * structured calls, a model that does not stream). Streamed calls use
   * `cloudStallTimeoutMs` instead. Default: 2 minutes.
   */
  cloudInferenceTimeoutMs: z.number().int().min(1000).default(120_000),
  /**
   * How long (ms) a cloud model's stream may go without sending anything before the
   * call is treated as stalled. The clock restarts on every chunk, so a long answer
   * is never cut off; a whole streamed call is capped at 3x this (15 minutes by default).
   * Default: 5 minutes. Left unset, a `cloudInferenceTimeoutMs` changed from its default
   * (any value but 120000) still caps streamed calls in total, as it did before this
   * setting existed.
   */
  cloudStallTimeoutMs: z.number().int().min(1000).optional(),
  /**
   * Timeout (ms) for a tool-approval decision. If no decision arrives in time the
   * request is DENIED (never auto-approved) so the run continues rather than
   * hanging on an unanswered prompt. Default: 10 minutes.
   */
  approvalTimeoutMs: z.number().int().min(1000).default(600_000),
  /**
   * Ask T2's and T1's models for advice (never a decision) on a dangerous
   * tool's call before it comes to the user: two model calls per request.
   */
  approvalAdvice: z.boolean().optional(),
  commandSummaries: z.boolean().optional(),
  /**
   * Boardroom plan approval: pause after the plan is produced so the user can
   * review the org chart (sections, workers, estimated cost) before any worker
   * spawns. Scope:
   *   'never'   — never pause (default; no behavior change).
   *   'complex' — pause Complex runs only ('always' is kept as an alias).
   *   'all'     — pause Moderate and Complex runs.
   * Headless/SDK consumers without a listener auto-approve, so pausing is safe
   * outside the TUI.
   */
  planApproval: z.enum(['never', 'complex', 'all', 'always']).default('never'),
  /**
   * Plan-review behaviour for the boardroom gate:
   *   autoReviewer      — a reviewer model critiques the plan (gaps/risks/cost)
   *                       before you see it, and the critique is shown in the dialog.
   *   editable          — allow editing the plan (drop sections) in the dialog.
   *   maxRevisionRounds — how many steering-note → re-plan → re-ask rounds the
   *                       boardroom allows before proceeding with the last plan.
   */
  planReview: z
    .object({
      autoReviewer: z.boolean().default(false),
      editable: z.boolean().default(true),
      maxRevisionRounds: z.number().int().min(1).max(20).default(5),
    })
    .prefault({}),
  /**
   * Autonomy level. 'manual' (default): plan + tool approvals prompt as usual.
   * 'auto': hands-off — the plan gate auto-approves and the escalator
   * auto-approves NON-dangerous tools, while dangerous tools still escalate and
   * budget caps remain the hard stop. Toggle at runtime with /auto.
   */
  autonomy: z.enum(['manual', 'auto']).default('manual'),
  /**
   * Max corrective re-plan passes T1's reviewer runs before returning the best
   * partial result. The run also stops early when a pass makes no net progress.
   */
  maxReplanPasses: z.number().int().min(0).max(10).default(2),
  /**
   * Thorough (T1) runs under Cascade Auto plan in two steps: a cheaper model
   * drafts the plan and the strongest one checks it, replying APPROVED when it
   * is right or the corrected plan when it is not. Skipped when T1 is pinned
   * or no candidate is at least four times cheaper.
   */
  planDraftReview: z.boolean().default(true),
  /**
   * Thorough (T1) runs that build files have the planner write acceptance
   * tests (under .cascade/acceptance/) before work starts; every worker makes
   * its part pass them, and a last section runs them and fixes the code until
   * they pass. One planner call, plus that last section.
   */
  acceptanceChecks: z.boolean().default(true),
  /**
   * When a run has made something that can be tried by running it, another
   * worker goes over the finished work before it is handed over: it writes
   * down the rules the work has to keep, said or not, tries each, and puts
   * right what does not hold (core/tiers/second-look.ts). Not at the Quick
   * depth. A Thorough run that has it writes no acceptance tests beforehand.
   */
  secondLook: z.boolean().default(true),
  /**
   * Thorough (T1) runs list the requirements a careful engineer would follow
   * though the request doesn't state them (input to refuse, who may do what,
   * exact money, data that must not be lost) before planning, and hold the
   * work to them. One extra planner call per run. On by default.
   */
  impliedRequirements: z.boolean().default(true),
  /**
   * Reflection / self-critique. When enabled, after a worker's pass/fail self-test
   * succeeds it runs a goal-alignment critique and revises once if the output is
   * weak against the broader goal (not just the subtask spec). Off by default — it
   * adds an LLM call per worker.
   */
  reflection: z
    .object({
      enabled: z.boolean().default(false),
      maxRounds: z.number().int().min(1).max(3).default(1),
    })
    .prefault({}),
  /**
   * T3 worker execution within a dependency wave:
   *   'auto' (default) — sequential when the T3 tier is a LOCAL model (a single
   *     GPU serializes anyway, so parallel just thrashes the queue), parallel for
   *     cloud models.
   *   'parallel' / 'sequential' — force it.
   */
  t3Execution: z.enum(['auto', 'parallel', 'sequential']).default('auto'),
  /**
   * Per-path privacy tiers. A subtask touching a `local-only` path is forced
   * onto LOCAL models (never cloud) and its raw output is withheld from the
   * tiers above. Patterns use .gitignore syntax, like .cascadeignore.
   */
  privacy: z
    .object({
      paths: z
        .array(z.object({ pattern: z.string().min(1), policy: z.enum(['local-only']) }))
        .default([]),
    })
    .optional(),
  /** Routing controls — forceTier pins the root tier, bypassing the classifier. */
  routing: z
    .object({
      forceTier: z.enum(['auto', 'T1', 'T2', 'T3']).default('auto'),
      // Cache affinity: Cascade Auto keeps a model this run already chose for a
      // tier when it scores within this fraction of the best (0.03 = 3%), so
      // calls reuse that model's prompt cache. 0 turns it off.
      cacheAffinity: z.number().min(0).max(0.5).default(0.03),
      // Where the model-performance stats live. Defaults to ~/.cascade/model-perf.json
      // when unset; the cloud points it at the persistent volume so learning survives
      // redeploys and is shared across users.
      perfStatsPath: z.string().optional(),
      // When false, Cascade still READS the shared performance scores to route, but
      // does NOT record this run's outcomes (opt-out). Default true.
      learnFromOutcomes: z.boolean().default(true),
    })
    .optional(),
  /**
   * T3→T2 reinforcement: when enabled, a worker that discovers its subtask should
   * fan out can call the `request_workers` tool to have its T2 manager spawn
   * sibling workers for the new pieces (no 4th tier; bounded). Off by default.
   */
  reinforcements: z
    .object({
      enabled: z.boolean().default(false),
      maxPerSection: z.number().int().min(1).max(20).default(4),
    })
    .prefault({}),
  /**
   * Render the TUI in the terminal's alternate screen buffer (like vim).
   * Flicker-proof and restores the shell on exit, but native scrollback is
   * unavailable — history scrolls in-app with PgUp/PgDn. Also enabled per
   * session with the --alt-screen flag. Default: off.
   */
  altScreen: z.boolean().default(false),
});

export type CascadeConfigInput = z.input<typeof CascadeConfigSchema>;
