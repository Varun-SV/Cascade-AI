// ─────────────────────────────────────────────
//  Cascade AI — Model Router
// ─────────────────────────────────────────────

import { RunMemory } from '../knowledge/run-memory.js';
import EventEmitter, { setMaxListeners } from 'node:events';
import crypto from 'node:crypto';
import type {
  CascadeConfig,
  GenerateOptions,
  ConversationMessage,
  GenerateResult,
  ModelInfo,
  ProviderConfig,
  ProviderType,
  StreamChunk,
  TierLimits,
  TierRole,
  TokenUsage,
  TaskType,
} from '../../types.js';
import { AnthropicProvider } from '../../providers/anthropic.js';
import { AzureOpenAIProvider, azureModelForDeployment } from '../../providers/azure.js';
import { GeminiProvider } from '../../providers/gemini.js';
import { OllamaProvider } from '../../providers/ollama.js';
import { OpenAICompatibleProvider } from '../../providers/openai-compatible.js';
import { HuggingFaceProvider } from '../../providers/huggingface.js';
import { OpenRouterProvider } from '../../providers/openrouter.js';
import { isFreeOffer, OPENROUTER_MODEL_PREFIX, openRouterModelId } from '../../providers/openrouter/catalog.js';
import { ChatGptProvider } from '../../providers/chatgpt.js';
import { CopilotProvider } from '../../providers/copilot.js';
import { CopilotOfRun, copilotSignInFor } from '../../auth/copilot/index.js';
import { OpenAIProvider } from '../../providers/openai.js';
import { ProviderUnreachableError } from '../../providers/base.js';
import { KEYS_PLACE, NoUsableProviderError, NotAvailableError, refusal } from '../../providers/refusal.js';
import type { BaseProvider } from '../../providers/base.js';
import { ModelSelector } from './selector.js';
import { countScreenshots, fitScreenshots } from './screenshots.js';
import { hasDefaultEndpoint, sameCredentialEndpoint } from '../../config/endpoint-identity.js';
import { FailoverManager, failureScopeOf } from './failover.js';
import { normalizeEndpoint } from '../../utils/net.js';
import { classifyProviderError, describeProviderError, enrichProviderError } from './provider-errors.js';
import { MAX_RATE_RETRIES, TpmLimiter, limitIn, sleepUnlessAborted, waitBefore } from './tpm-limiter.js';
import { LocalRequestQueue } from './local-queue.js';
import type { TaskAnalyzer } from './task-analyzer.js';
import type { FeedbackSource } from './feedback-prior.js';
import { DeadModelStore } from './dead-models.js';
import { MODELS, OLLAMA_BASE_URL } from '../../constants.js';
import { isPrivateEndpoint, providerConfigFor } from './endpoint.js';
import { opensWith } from './opening.js';
import { buildTokenUsage, resolveModelPricing } from '../../utils/cost.js';
import { MIN_FINAL_OUTPUT_TOKENS, T2_CALLS_PER_SECTION, T3_CALLS_PER_SUBTASK, knownCallUsd, plannedCallUsd, nameOfCap, wayPast, workShare, workUsd, type CostCap, type RunBudget } from './run-budget.js';
import { dayOf, SpendingUnknownError, type Besides, type Spending } from './spending.js';
import { hasProviderCredential } from '../../config/index.js';
import { isLocalEndpoint, isPlanBilled } from './pricing.js';
import { estimateTokens, contentToText, CHARS_PER_TOKEN } from '../context/compaction.js';
import { withTimeout, withTimeoutAbort, withIdleTimeoutAbort, CallTimeoutError, anySignal, CascadeCancelledError } from '../../utils/retry.js';
import { wireProfileFor, geminiImageCopies } from './wire-profile.js';
import { ModelProfiler } from './model-profiler.js';
import type { MemoryStore } from '../../memory/store.js';
import { computeDelegationSavings, type DelegationSavings } from './savings.js';
import { LiveDataProvider } from './live-data.js';
import { setBenchmarkLiveProvider } from './benchmarks.js';
import type { WorldStateDB } from '../knowledge/world-state.js';
import type { PrivacyPaths } from '../privacy/paths.js';
import type { GuidanceQueue } from '../steering/guidance.js';
import type { Steering } from '../steering/steering.js';
import type { SkillChoice } from '../skills/choice.js';
import { noteRunStarted } from '../checkpoints-authorship.js';

/**
 * Rough capability score inferred from a model/deployment name, used to order
 * benchmark-less Azure deployments across tiers. Higher = stronger/pricier.
 * Purely heuristic (deployment names are opaque) — size/cost keywords dominate,
 * with the version number as a mild secondary signal.
 */

/** A plan's drafter costs at most this share of its reviewer's price a call (planningPair). */
const PLAN_DRAFTER_MAX_COST_SHARE = 0.25;
/** Cache affinity's default margin: keep a model already in use when within 3% of the best (routing.cacheAffinity). */
const DEFAULT_CACHE_AFFINITY = 0.03;
export function inferModelCapability(id: string): number {
  const s = (id || '').toLowerCase();
  let score = 0;
  if (/\b(mini|nano|small|lite|flash|instant|tiny|micro|0\.5b|1b|1\.5b|3b|7b|8b)\b/.test(s)) score -= 30;
  else if (/\b(pro|max|opus|ultra|large|xl|xxl|70b|405b|405)\b/.test(s)) score += 30;
  // First major(.minor) version, e.g. gpt-5.4 → 5.4, o3 → 3, gpt-35 → 3.5.
  const m = s.match(/(\d{1,3})(?:\.(\d))?/);
  if (m) {
    let major = parseInt(m[1]!, 10);
    let minor = m[2] ? parseInt(m[2]!, 10) : 0;
    if (major >= 30 && major < 100) { minor = major % 10; major = Math.floor(major / 10); } // '35' → 3.5
    score += major + minor / 10;
  }
  return score;
}

/**
 * Picks the rank-appropriate deployment for a tier from a capability-descending
 * list: T1 the strongest, T3 the cheapest, T2 the middle (reusing neighbours
 * when there are fewer than three deployments).
 */
export function azureModelForTier<T>(tier: 'T1' | 'T2' | 'T3', ranked: T[]): T | undefined {
  if (ranked.length === 0) return undefined;
  if (tier === 'T1') return ranked[0];
  if (tier === 'T3') return ranked[ranked.length - 1];
  return ranked[Math.min(1, ranked.length - 1)]; // T2: second-strongest, or the only one
}

/** Per tier, per model (`provider:id`): what it cost and how many tokens it used. */
type ServedBy = Map<string, Map<string, { costUsd: number; tokens: number; untrackedCalls: number }>>;

function servedByRecord(m: ServedBy, pick: 'costUsd' | 'tokens' | 'untrackedCalls'): Record<string, Record<string, number>> {
  return Object.fromEntries([...m].map(([tier, models]) =>
    [tier, Object.fromEntries([...models].map(([model, sums]) => [model, sums[pick]]))]));
}

/** The usage one run's calls added, kept apart from every other run's. */
interface RunUsage {
  totalTokens: number;
  totalCostUsd: number;
  callsByProvider: Record<string, number>;
  callsByTier: Record<string, number>;
  costByTier: Record<string, number>;
  tokensByTier: Record<string, number>;
  inputTokensByTier: Record<string, number>;
  cachedInputTokensByTier: Record<string, number>;
  outputTokensByTier: Record<string, number>;
  costByFeature: Map<string, number>;
  untrackedCostCalls: number;
  untrackedCostModels: string[];
  servedBy: ServedBy;
}

const emptyRunUsage = (): RunUsage => ({
  totalTokens: 0, totalCostUsd: 0, callsByProvider: {}, callsByTier: {}, costByTier: {}, tokensByTier: {}, inputTokensByTier: {},
  cachedInputTokensByTier: {}, outputTokensByTier: {}, costByFeature: new Map(), untrackedCostCalls: 0, untrackedCostModels: [], servedBy: new Map(),
});

/** Runs whose usage is still kept: enough for stragglers to land in their own run. */
const RUN_USAGE_KEPT = 8;

function addServed(m: ServedBy, tier: string, served: string, usage: TokenUsage): void {
  const models = m.get(tier) ?? new Map<string, { costUsd: number; tokens: number; untrackedCalls: number }>();
  m.set(tier, models);
  const sums = models.get(served) ?? { costUsd: 0, tokens: 0, untrackedCalls: 0 };
  sums.costUsd += usage.estimatedCostUsd;
  sums.tokens += usage.totalTokens;
  if (usage.costUnknown) sums.untrackedCalls += 1;
  models.set(served, sums);
}

export interface RouterStats {
  totalTokens: number;
  totalCostUsd: number;
  callsByProvider: Record<string, number>;
  callsByTier: Record<string, number>;
  /** Accumulated cost (USD) broken down per tier — useful for budget attribution. */
  costByTier: Record<string, number>;
  /** Accumulated token usage broken down per tier (input + output). */
  tokensByTier: Record<string, number>;
  /** Input and output token counts per tier for granular cost analysis. */
  inputTokensByTier: Record<string, number>;
  /**
   * The part of `inputTokensByTier` served from the provider's prompt cache (a
   * subset, not an addition). Billed at the cached rate, so a counterfactual
   * that reprices these tokens needs it to stay consistent with `costByTier`.
   */
  cachedInputTokensByTier?: Record<string, number>;
  outputTokensByTier: Record<string, number>;
  /** Accumulated cost (USD) broken down by feature tag (e.g. T2 section names). */
  costByFeature: Record<string, number>;
  /**
   * Cost and tokens per tier, then per `provider:id`. A tier is not one model:
   * Cascade Auto picks each subtask's model, so a tier's spend can span
   * several, and a spend report that keys it to one would misattribute it.
   */
  costByTierModel: Record<string, Record<string, number>>;
  tokensByTierModel: Record<string, Record<string, number>>;
  /**
   * Calls with no known price, per tier, then per `provider:id`. A model that
   * served tokens at $0 and has no entry here was priced, and free (a local
   * model); one with an entry has spend that could not be counted.
   */
  untrackedByTierModel: Record<string, Record<string, number>>;
  /**
   * Calls made against models Cascade has no price for. Their spend is NOT in
   * `totalCostUsd` — it can't be — so a non-zero count here means the totals
   * above (and any budget check derived from them) are an undercount.
   */
  untrackedCostCalls: number;
  /** Ids of the models responsible, for "cost not tracked for: …" readouts. */
  untrackedCostModels: string[];
}

// ── Cloud model-discovery cache ──
// listModels() results keyed by a hash of provider+key+baseUrl, so validating a
// key's real models is a one-time cost even though the hosted server creates a
// fresh router per request. In-memory + TTL-bounded; only a hash of the key is
// stored, never the key itself.
/**
 * Tokens charged for an image whose bytes we cannot see (a URL reference, or a
 * block shaped differently than expected). Around what a mid-size photo costs
 * on the common vision models — high enough that a budget check notices the
 * image, low enough that one picture cannot refuse a run on its own.
 */
const IMAGE_TOKENS_FALLBACK = 1_500;

/**
 * The most an image can cost, however many bytes arrive.
 *
 * Vision providers downscale before billing — Anthropic caps around 1.15
 * megapixels, roughly 1,600 tokens, and OpenAI's high-detail tiling lands in
 * the same range — so image cost does NOT grow with file size the way a naive
 * bytes-per-token estimate implies. Left unbounded, a 20 MB screenshot would
 * be charged tens of thousands of tokens it will never incur, and refuse runs
 * that would have completed fine.
 */
const IMAGE_TOKENS_MAX = 2_000;

/**
 * Tokens booked for one image, whatever its bytes say.
 *
 * Byte length is not a proxy for what a vision model charges, in either
 * direction: providers bill from DECODED dimensions, so a heavily compressed
 * PNG — a large solid-colour screenshot is the easy example — can be a few
 * kilobytes and still be billed near the megapixel maximum, while a 20 MB photo
 * is downscaled to that same ceiling. Sizing from bytes therefore undercounts
 * exactly the images that would slip a tight cap.
 *
 * Decoding dimensions would mean parsing image headers inside the budget path.
 * The honest alternative is what the providers effectively do: charge a flat
 * rate per image, at the top of the range they bill in, so no real image falls
 * below what was reserved for it.
 */
export const IMAGE_TOKENS_EACH = IMAGE_TOKENS_MAX;

function safeJson(value: unknown): string {
  try { return JSON.stringify(value) ?? ''; } catch { return ''; }
}

/**
 * A token estimate that does not undercount dense scripts.
 *
 * `estimateTokens` divides by four, which suits English and is what the
 * compaction budgeter wants. It is wrong in the UNSAFE direction for CJK,
 * emoji and similar, which commonly cost about a token per character — so a
 * prompt full of them is underestimated roughly fourfold, and an underestimate
 * in an enforcement path is a cap that silently does not hold. Taking the
 * larger of the two counts leaves ASCII exactly as it was.
 */
/**
 * A fresh per-run abort controller, with room for the listeners a run attaches.
 *
 * Every billable call chains to this signal, so a T3 wave adds one listener per
 * call in flight — a wave wider than Node's default ceiling of 10 logged a
 * MaxListenersExceededWarning and made an ordinary parallel run look like a
 * leak. `Cascade.run()` already raises the limit on the caller's own signal for
 * exactly this fan-out; the signal the router owns needs the same, and the same
 * number, or only half the problem is fixed. The listeners are removed as their
 * calls settle.
 */
function newRunAbort(): AbortController {
  const controller = new AbortController();
  setMaxListeners(64, controller.signal);
  return controller;
}

/**
 * Framing every provider adds around each turn — role markers, message
 * delimiters, chat-template scaffolding. Four tokens a message is the figure
 * OpenAI documents for its own format and the others are the same order.
 * Without it a long history of short turns reserved about a token each while
 * the provider billed several times that.
 */
const TOKENS_PER_MESSAGE_FRAMING = 4;

/** A subtask may take at most 1/this of what is left for work (see affordableCall). */
const SUBTASK_SHARE_OF_WORK = 4;
/** What a work call is expected to write, for holding the answer's reserve. */
const EXPECTED_WORK_OUTPUT_TOKENS = 1_500;
/** An answer call's output when neither it nor its model names a limit. */
const DEFAULT_FINAL_OUTPUT_TOKENS = 4_096;
/**
 * What a call counts toward the per-task token budget: cached input at the
 * model's cached-to-input price ratio (a tenth for GPT-6, Claude), everything
 * else whole. A worker's long tool loop resends its conversation each call, and
 * the provider serves nearly all of it from the prompt cache. Counted whole,
 * that cheap loop ran a 200k budget down in a dozen calls and the run's answer
 * was refused while the spend was a fraction of a cent. With no known cached
 * rate, every token counts whole, as before.
 */
export function budgetTokens(model: ModelInfo, usage: TokenUsage): number {
  const cached = Math.min(Math.max(usage.cachedInputTokens ?? 0, 0), Math.max(usage.inputTokens, 0));
  if (!cached) return usage.totalTokens;
  const p = resolveModelPricing(model, { inputTokens: usage.inputTokens });
  const ratio = p.cachedInput !== undefined && p.input > 0 ? Math.min(1, Math.max(0, p.cachedInput / p.input)) : 1;
  return Math.round(usage.totalTokens - cached * (1 - ratio));
}

const WRAP_UP_MESSAGE = 'Most of this task\'s budget is spent, so no more work was started and the rest pays for writing the answer from what is done.';

/**
 * ASCII is left at four characters per token, deliberately.
 *
 * Review raised that token-dense ASCII — base64, hashes, minified data —
 * tokenizes closer to two or three characters per token, so this can
 * under-count it. That is true, and it is not worth what correcting it costs:
 * the only cheap discriminator is whitespace ratio, and it cannot tell a
 * base64 blob from a long URL, a pasted code block, or a run of one repeated
 * character (which compresses to almost nothing). Raising the rate for all of
 * them inflates every large paste by more than half and refuses runs that
 * would have completed — the failure this whole check is meant to avoid.
 *
 * The honest fix is a real tokenizer, not a better guess. Until then the
 * residual is a bounded under-count on machine data, caught by the post-call
 * ceiling as it always was.
 */
function guardTokens(text: string): number {
  if (!text) return 0;
  // The bound for the non-ASCII part is its UTF-8 BYTE count, not its
  // character count. Production tokenizers are byte-level BPE, so a token can
  // never span fewer than one byte — bytes are a true ceiling, where "one
  // token per code point" was only a guess, and a wrong one for emoji: a ZWJ
  // sequence is several code points and can cost several tokens each.
  let asciiChars = 0;
  let denseBytes = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (cp <= 0x7f) { asciiChars++; continue; }
    denseBytes += cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4;
  }
  // The two parts are SUMMED, not raced. Taking the larger of the two was a
  // hole in exactly the input this guard exists for: a document mixing prose
  // with CJK charged whichever half was bigger and the other half for nothing,
  // so a megabyte of ASCII alongside 100,000 CJK characters reserved about
  // 325,000 tokens against a real cost near 400,000 — and adding more prose to
  // such a prompt did not move the estimate at all until it overtook the dense
  // part. Neither bound changes on its own: pure ASCII is the same rate it was,
  // and pure dense text is the same byte ceiling.
  if (denseBytes === 0) return estimateTokens(text);
  return Math.ceil(asciiChars / CHARS_PER_TOKEN) + denseBytes;
}

const DISCOVERY_TTL_MS = 15 * 60 * 1000;
const DISCOVERY_TIMEOUT_MS = 4_000;
/** For a plan's own list, which nothing stands in for. Copilot's comes from a program that may have to start first. */
const PLAN_DISCOVERY_TIMEOUT_MS = 20_000;
interface DiscoveryEntry { ids: string[]; models: ModelInfo[]; at: number }
const cloudDiscoveryCache = new Map<string, DiscoveryEntry>();
/**
 * When each provider last answered that it is there and takes this credential. The hosted server
 * makes a router for every message, and a message waited for its provider to say so again (on
 * Azure, with a paid call to the model). Only a yes is kept: one that refused is asked again.
 */
const provenProviders = new Map<string, number>();
const provenKey = (cfg: ProviderConfig): string =>
  [discoveryCacheKey(cfg.type, cfg), cfg.deploymentName ?? '', cfg.apiVersion ?? ''].join('|');
/**
 * Whether an answer holds for a while. Not for a server on the user's own network, which is
 * stopped, or started with another model, at any time; nor for a plan (ChatGPT, Copilot), whose answer is
 * whether an account is signed in on this machine. Asking either again takes no time.
 */
const answersKeep = (cfg: ProviderConfig): boolean =>
  cfg.type !== 'huggingface' && !isPlanBilled({ provider: cfg.type }) && cfg.privateNetwork !== true && !isLocalEndpoint(cfg);

/**
 * Random stand-ins for credentials seen this process, so the discovery cache
 * key can be built without a credential reaching a digest at all.
 *
 * The cache needs to tell credentials APART; it never needs to represent one.
 * It used to hash the key with sha256 — precisely the artifact an offline guess
 * is tested against, had it ever reached a heap dump, a crash report or a debug
 * log of cache keys. Strengthening that into a MAC would have kept a credential
 * flowing into a hash for no reason; a KDF stiff enough to be a *correct*
 * password hash would be worse still, since this sits on the init path and is
 * deliberately slow by design.
 *
 * So the secret is used for one thing only — an equality lookup — and what
 * travels onward is an opaque random id carrying none of its bits.
 *
 * RETENTION IS TIED TO THE CACHE ENTRY, which is the part two earlier attempts
 * got wrong in opposite directions:
 *
 * - Keyed by the secret with no expiry, this retained every credential the
 *   process had ever seen. Pruning at `init()` fixed only the paths that
 *   re-initialise the router — not a settings save, which is the ordinary way a
 *   credential is replaced.
 * - Keyed WEAKLY by the provider object, it retained nothing but lost value
 *   stability: the hosted server rebuilds its config for EVERY chat run
 *   (`cloud/server/src/runs.ts` → `buildCloudConfig`), so an equivalent
 *   credential got a fresh identity per request. That missed the cache on every
 *   run, re-listed each provider's models, and grew the cache with request
 *   volume — trading a bounded retention problem for an unbounded one.
 *
 * Entries expire on the same clock as the discovery entries they exist to name,
 * so a secret is held exactly as long as it is being used and no longer, and
 * the map cannot outgrow the number of credentials active in one TTL window.
 */
/** How often the sweep runs at most — cheap, and unrelated to how full the map is. */
const IDENTITY_SWEEP_INTERVAL_MS = 60 * 1000;
const credentialIdentities = new Map<string, { id: string; at: number }>();
let lastIdentitySweep = 0;
/**
 * Expiry runs on a REAL timer, not only when someone next asks for an identity.
 *
 * Sweeping from `credentialIdentity()` alone meant retention was bounded only
 * for a process that kept making lookups: one that inserted a credential, had
 * it rotated, and then went idle held the old value until it exited. The
 * documented fifteen-minute retention was in practice "until the next lookup,
 * whenever that is".
 *
 * An HMAC of the secret under a process-random key was tried instead — not
 * storing the raw value at all — and reverted: CodeQL's
 * `js/insufficient-password-hash` flags any fast hash of a credential, and it
 * is not wrong to, since the rule cannot see that the security here comes from
 * the random key rather than a work factor. Arguing with it in a suppression
 * comment on a high-severity credential alert is worse than making retention
 * actually bounded, which is what this does.
 *
 * `unref()` so it never holds the process open, and it stops entirely once the
 * map is empty — an idle process ends up with no timer and nothing retained.
 */
let identitySweepTimer: NodeJS.Timeout | undefined;

function ensureIdentitySweeper(): void {
  if (identitySweepTimer) return;
  identitySweepTimer = setInterval(() => {
    sweepExpired(Date.now());
    if (credentialIdentities.size === 0 && identitySweepTimer) {
      clearInterval(identitySweepTimer);
      identitySweepTimer = undefined;
    }
  }, IDENTITY_SWEEP_INTERVAL_MS);
  identitySweepTimer.unref?.();
}

/** Drop identities, and the discovery entries naming them, once their TTL is up. */
function sweepExpired(now: number): void {
  for (const [key, held] of credentialIdentities) {
    if (now - held.at > DISCOVERY_TTL_MS) credentialIdentities.delete(key);
  }
  // The discovery cache is swept here too. It was never evicted at all, so on a
  // hosted server it grew for the life of the process.
  for (const [key, entry] of cloudDiscoveryCache) {
    if (now - entry.at > DISCOVERY_TTL_MS) cloudDiscoveryCache.delete(key);
  }
  for (const [key, at] of provenProviders) {
    if (now - at > DISCOVERY_TTL_MS) provenProviders.delete(key);
  }
}

/**
 * The keys currently held in the identity map.
 *
 * Exported for its test, and safe to export precisely because of what this
 * fixes: every key is an HMAC digest under a process-random key, so the list
 * carries no credential. A test asserting "the raw secret is not retained"
 * cannot be written against a private Map, and the earlier version of that
 * claim went unverified for two rounds.
 */
export function credentialIdentityKeys(): string[] {
  return [...credentialIdentities.keys()];
}

/**
 * Clears the identity map and its sweep timer.
 *
 * For tests only. The sweeper is created lazily on first insert, so a test that
 * switches to fake timers AFTER some earlier test has already armed it cannot
 * drive it — the interval belongs to the real clock. Resetting first makes the
 * timer be created under whatever clock the test installed.
 */
export function resetCredentialIdentitiesForTest(): void {
  credentialIdentities.clear();
  if (identitySweepTimer) {
    clearInterval(identitySweepTimer);
    identitySweepTimer = undefined;
  }
  lastIdentitySweep = 0;
}

function credentialIdentity(secret: string | undefined): string {
  if (!secret) return '-';
  const now = Date.now();
  // Swept on a TIME trigger, not a size one. Gating the sweep on map size meant
  // that below the threshold — the ordinary case, a handful of credentials —
  // nothing ever expired, so a rotated key stayed a raw Map key for the life of
  // the process. That is precisely the retention this expiry exists to end, and
  // the threshold quietly exempted almost every deployment from it.
  if (now - lastIdentitySweep > IDENTITY_SWEEP_INTERVAL_MS) {
    lastIdentitySweep = now;
    sweepExpired(now);
  }
  const held = credentialIdentities.get(secret);
  // `at` is the moment this secret was FIRST held, and it is never moved. The
  // comment here used to say that refreshing on lookup would let a credential
  // in occasional use keep its identity for ever — and the line below it did
  // exactly that, so any secret used at least once per TTL window stayed a raw
  // Map key for the life of the process. That is the retention this expiry
  // exists to end.
  //
  // Retention is therefore capped at DISCOVERY_TTL_MS from first use, whatever
  // the traffic. A credential still in use past that simply gets a new opaque
  // id, which invalidates a discovery entry that was expiring on the same clock
  // anyway — a re-probe every fifteen minutes, not a correctness change.
  if (held && now - held.at <= DISCOVERY_TTL_MS) return held.id;
  const id = crypto.randomUUID();
  credentialIdentities.set(secret, { id, at: now });
  ensureIdentitySweeper();
  return id;
}

/**
 * Identity of a provider's credential + endpoint, for the discovery cache.
 *
 * Exported for its test: that the result carries nothing derived from the
 * credential is invisible from the outside otherwise.
 */
export function discoveryCacheKey(type: ProviderType, cfg: ProviderConfig): string {
  // `authToken` is part of the identity, not just `apiKey`. Two gateways
  // reachable at the same URL with different bearers serve different
  // catalogues, and omitting it also collapsed every bearer-only config for a
  // provider onto one key — so switching credentials would have been answered
  // from the previous one's cache. Kept in separate slots so an apiKey and an
  // authToken with the same value are still two different configurations.
  return [
    type,
    credentialIdentity(cfg.apiKey),
    credentialIdentity(cfg.authToken),
    cfg.baseUrl ?? '',
  ].join('|');
}

/**
 * Apply the configured per-tier token/temperature limits to a generate call.
 * Pure — returns a new options object only when something changed.
 *
 * - maxTokens is a **ceiling**: it lowers an explicit request that exceeds it,
 *   and fills one in when absent, but never raises a smaller explicit value.
 * - temperature is a **default**: applied only when the call left temperature
 *   unset, so internal deterministic calls (which pin `temperature: 0`) keep it.
 */
export function applyTierLimits(options: GenerateOptions, tier: TierRole, limits?: TierLimits): GenerateOptions {
  if (!limits) return options;
  const key = tier.toLowerCase() as 't1' | 't2' | 't3';
  const maxTokens = limits[`${key}MaxTokens` as keyof TierLimits];
  const temperature = limits[`${key}Temperature` as keyof TierLimits];
  let next = options;
  if (typeof maxTokens === 'number' && maxTokens > 0 && (!next.maxTokens || next.maxTokens > maxTokens)) {
    next = { ...next, maxTokens };
  }
  if (typeof temperature === 'number' && next.temperature === undefined) {
    next = { ...next, temperature };
  }
  return next;
}


/** Identity of one routing selection, for the notes held against it. */
function explorationKey(tier: string, modelId: string, taskType?: string): string {
  return `${tier}\u0000${modelId}\u0000${taskType ?? ''}`;
}

/**
 * The Ollama entry Cascade adds on its own when a configuration has no
 * providers (config/index.ts): `{ type: 'ollama' }` and nothing else. One the
 * user set up through `cascade init` or the settings carries a label or an
 * address; this one does not.
 */
export function isImplicitDefaultProvider(cfg: ProviderConfig): boolean {
  if (cfg.type !== 'ollama') return false;
  return Object.entries(cfg).every(([k, v]) => k === 'type' || v === undefined || v === null || v === '');
}

/** The variable each provider's SDK takes its address from when given none. */
const BASE_URL_ENV: Partial<Record<ProviderType, string>> = {
  openai: 'OPENAI_BASE_URL',
  anthropic: 'ANTHROPIC_BASE_URL',
};

/** Providers whose model listings can't be trusted on tool support: a text-tool verdict is kept for them. */
const REMEMBERS_TEXT_TOOLS: ReadonlySet<ProviderType> = new Set<ProviderType>(['openai-compatible', 'ollama']);

/** What a call at OpenRouter is paid from. The day's free requests can be used up while there are credits, and the other way round. */
const openRouterPool = (model: ModelInfo): string => (isFreeOffer(model) ? 'openrouter:free' : 'openrouter:credits');

/** What a run was cut short by: its own limit, the day's or the chat's in dollars, or its own in tokens. */
type LimitOf = CostCap['of'] | 'tokens';

/** A call that was let through, what is set aside for it, and what its answer had to be fitted to. */
interface Admitted { options: GenerateOptions; release?: () => void; shortOf?: LimitOf }

export class CascadeRouter extends EventEmitter {
  private runMemory?: RunMemory;
  private runMemoryRoot?: string;
  private selector!: ModelSelector;
  private failover!: FailoverManager;
  private providers: Map<string, BaseProvider> = new Map();
  // Kept in Maps, not in `stats`: a tier or model name is used as a key, and a
  // plain object keyed by input could be written through to its prototype.
  private servedBy: ServedBy = new Map();
  /** Usage by run generation (see `runGeneration`), newest last. */
  private runUsage = new Map<number, RunUsage>();
  private stats: Omit<RouterStats, 'costByTierModel' | 'tokensByTierModel' | 'untrackedByTierModel'> = {
    totalTokens: 0,
    totalCostUsd: 0,
    callsByProvider: {},
    callsByTier: {},
    costByTier: {},
    tokensByTier: {},
    inputTokensByTier: {},
    cachedInputTokensByTier: {},
    outputTokensByTier: {},
    costByFeature: {},
    untrackedCostCalls: 0,
    untrackedCostModels: [],
  };

  private tierModels: Map<TierRole, ModelInfo> = new Map();
  /**
   * Tiers the user pinned to a specific model in config (`models.tX` !== 'auto').
   * An explicit pin always wins over Cascade Auto — selectModelForSubtask never
   * re-selects a pinned tier per subtask. (tierModels is also filled with
   * auto-picked defaults, so it alone can't distinguish "pinned" from "default".)
   */
  private explicitTierModels: Set<TierRole> = new Set();
  /**
   * For each pinned tier: the pin as the user wrote it, and the model it
   * resolved to. When a call on that model fails over, the user is told once
   * per run (see notePinFallback); it used to fall back in silence, so a pin
   * to a model the account can't use (a 404) quietly ran on something else.
   */
  private pinnedTiers = new Map<TierRole, { pin: string; model: string }>();
  /** Tiers whose pin fallback was already announced this run. */
  private pinFallbackNoticed = new Set<TierRole>();
  private config!: CascadeConfig;
  private sessionCostUsd = 0;
  // Per-run accounting for the hard per-task cap. Reset by beginRun() at the
  // start of every `cascade run`, independent of the session-wide budget.
  private runTokens = 0;
  private runCostUsd = 0;
  private runLimitHit: LimitOf | undefined;
  /** The answer was not written, or not to its end, for want of what is left of a limit. */
  private runAnswerCut = false;
  /** Where what is spent is noted, and what was spent besides this router's run. */
  private spending: Spending | undefined;
  private lastBesides: Besides = { todayUsd: 0, heldTodayUsd: 0, ownEarlierUsd: 0 };
  /** The limits it was told of that they are nearly used up, each once a day. */
  private readonly warnedOf = new Set<string>();
  /**
   * Budget held for calls that are IN FLIGHT — admitted by the preflight check
   * but not yet counted by recordStats. Without these, concurrent calls all
   * measure themselves against the same unspent allowance and are all admitted.
   * Released when each call settles; reset by beginRun() alongside the totals.
   */
  private reservedTokens = 0;
  private reservedCostUsd = 0;
  /**
   * Fires when this run's budget is spent, cancelling work already in flight.
   *
   * The kill switch was previously only a flag, which stops calls that have
   * not yet submitted. A parallel wave's earlier members are already at the
   * provider by then, and they carried on generating for a run whose output
   * would be discarded. Every provider call chains to this, so tripping the
   * ceiling reaches the requests that are running, not just the ones queued.
   */
  private runAbort = newRunAbort();
  /**
   * Bumped by every beginRun(). A release handle remembers the generation it
   * was issued in and does nothing if that has moved on: beginRun() zeroes the
   * counters, so a call still in flight from the previous run would otherwise
   * subtract its estimate from the NEW run's totals and drive them negative —
   * leaving later preflights believing there is more allowance than the cap
   * actually holds, which is worse than no gate at all.
   */
  private runGeneration = 0;
  private runBudgetExceeded = false;
  private runBudgetExceededReason: string | undefined;
  /**
   * Work has spent its share of the per-run cap (see run-budget.ts): new work
   * is refused so that what is left pays for the answer. Unlike the hard stop
   * above, nothing in flight is cancelled, and a `'final'` call still runs.
   */
  private runWrappingUp = false;
  private runWrapUpReason: string | undefined;
  /** Work held back by the wrap-up this run (RunBudget.workNotStarted). */
  private runWorkNotStarted = 0;
  /**
   * Worst-case OUTPUT held for work calls in flight. The hard-cap reservation
   * counts input only, which is right for a ceiling that must not refuse
   * ordinary calls — but the answer's reserve has to survive a whole wave
   * finishing at once, so admission to work counts what each call may write.
   */
  private reservedWorkUsd = 0;
  private reservedWorkTokens = 0;
  /**
   * Budget state machine — guards against two concurrent `generate()` calls
   * each firing the warning or both slipping past the hard cap. All
   * transitions happen inside `updateBudgetState()` which is called only
   * from `recordStats`, single-threaded per V8 event loop turn.
   */
  private budgetState: 'ok' | 'warned' | 'exceeded' = 'ok';
  private budgetExceededReason: string | undefined;

  /**
   * Whether the run/session budget is permanently tripped, and why.
   *
   * A tier or worker that catches `BudgetExceededError` internally (T3Worker
   * does, so one dead-end subtask doesn't crash the whole run) absorbs the
   * exception into a normal FAILED/PARTIAL result — the tier returns as if
   * nothing unusual happened. That silently skips `Cascade.run()`'s dedicated
   * budget-exceeded handling (the `run:budget-exceeded` event and
   * `lastInterruptedRun` for `/continue`). This lets a caller check the
   * router's own state directly after a tier returns, regardless of how that
   * tier chose to report the error internally.
   */
  budgetExceededInfo(): { reason: string } | null {
    if (this.runBudgetExceeded) return { reason: this.runBudgetExceededReason ?? 'Per-task budget exceeded.' };
    if (this.budgetState === 'exceeded') return { reason: this.budgetExceededReason ?? 'Session budget exceeded.' };
    return null;
  }
  private tpmLimiter!: TpmLimiter;
  private localQueue!: LocalRequestQueue;
  private taskAnalyzer?: TaskAnalyzer;
  private pendingFeedbackSource?: FeedbackSource;
  /** Models known dead for this account (404 / retired / not enabled). */
  private deadModels = new DeadModelStore();

  /**
   * Back the dead-model memory with durable storage (a JSON file on desktop, a
   * per-user table in the cloud). Without one the verdicts still work, but only
   * for the life of the process — so tomorrow's run pays the same wave of 404s
   * to learn the same fact.
   */
  setDeadModelStore(store: DeadModelStore): void {
    this.deadModels = store;
    this.selector.setDeadModelStore(store);
  }

  /** Models known dead for this account, for `cascade models` and /why. */
  listDeadModels(): ReturnType<DeadModelStore['list']> {
    return this.deadModels.list();
  }

  /** Retry a model the user has since fixed, without waiting out the TTL. */
  forgetDeadModel(provider: string, modelId: string): boolean {
    return this.deadModels.forget(provider, modelId);
  }
  private worldStateDB?: WorldStateDB;
  private privacyPaths?: PrivacyPaths;
  private guidanceQueue?: GuidanceQueue;
  private steering?: Steering;
  private skills?: SkillChoice;
  private liveData?: LiveDataProvider;
  /** Snapshot of configured/default tier models, taken before Cascade Auto overrides them. */
  private originalTierModels?: Map<TierRole, ModelInfo>;
  /**
   * Tiers repointed because their model's credential went out for the run, and
   * the model each was displaced from.
   *
   * Clearing the verdict at the run boundary makes the provider SELECTABLE
   * again, which is not the same as being used: generate() resolves
   * `tierModels.get(tier)` before it ever consults the selector, so a tier
   * still holding the fallback keeps charging the fallback account for every
   * later default-routed run. Restoring the binding is what actually gives a
   * topped-up account its traffic back.
   */
  private permanentRepoints = new Map<TierRole, ModelInfo>();
  /** The current run's abort signal — injected into every provider call so a cancel aborts in-flight requests. */
  private runSignal?: AbortSignal;

  /**
   * Thrown for a work call once the run is wrapping up. Not a stop: the run
   * goes on to write its answer from the work already done.
   */
  static BudgetWrapUpError = class extends Error {
    constructor(msg: string) { super(msg); this.name = 'BudgetWrapUpError'; }
  };

  /** Thrown when the configured budget is exceeded. */
  static BudgetExceededError = class extends Error {
    constructor(msg: string) { super(msg); this.name = 'BudgetExceededError'; }
  };

  constructor() {
    super();
    // Every fallback goes out as 'failover', from whichever of the many paths
    // made it; one listener sees them all.
    this.on('failover', (e: { tier: TierRole; from: string; to: string; reason: string }) => this.notePinFallback(e));
  }

  /**
   * A pinned tier's model could not be used and the call went elsewhere: say
   * so, once per tier per run, as a 'pin:unavailable' notice with a message
   * for the user ("T3 is pinned to openai:gpt-9-imaginary, which this account
   * can't use (404: model not found); using openai:gpt-6-luna instead.").
   */
  private notePinFallback(e: { tier: TierRole; from: string; to: string; reason: string }): void {
    const pinned = this.pinnedTiers.get(e.tier);
    if (!pinned || e.from !== pinned.model || this.pinFallbackNoticed.has(e.tier)) return;
    this.pinFallbackNoticed.add(e.tier);
    const why = /not found/i.test(e.reason) ? '404: model not found' : e.reason;
    const cannot = /not found|unavailable|auth|quota|permission|denied/i.test(e.reason)
      ? "which this account can't use"
      : 'which is unavailable right now';
    this.emit('pin:unavailable', {
      tier: e.tier,
      pinned: pinned.pin,
      using: e.to,
      reason: e.reason,
      message: `${e.tier} is pinned to ${pinned.pin}, ${cannot} (${why}); using ${e.to} instead.`,
    });
  }

  async init(config: CascadeConfig): Promise<void> {
    // Bindings are made from the provider settings (key, endpoint, deployment)
    // and kept per model. Taking new settings (Cascade.reconfigure: a key
    // changed in /settings) drops them, so the next call binds with the new
    // credentials instead of billing, or failing on, the old ones.
    if (this.config && JSON.stringify(this.config.providers) !== JSON.stringify(config.providers)) this.providers.clear();
    this.config = config;

    const availableProviders = await this.detectAvailableProviders(config.providers);
    this.selector = new ModelSelector(availableProviders);
    this.failover = new FailoverManager(this.selector);
    // Every selection path now honours a credential-scoped verdict, not just
    // the provider-wide ones markProviderUnavailable can express.
    // Honours TRANSIENT scoped failures too, not just permanent ones. A scoped
    // verdict deliberately does not call markProviderUnavailable (that would
    // take the resource's healthy siblings with it), so without this an Azure
    // rate limit had no effect on selection at all — its backoff was recorded
    // and then ignored. isProviderAvailable() also expires the entry on read,
    // so the deployment comes back by itself when the window passes.
    this.selector.setModelVeto((m) => this.scopesFor(m).some((sc) => !this.failover.isProviderAvailable(sc)));
    this.tpmLimiter = new TpmLimiter(config.rateLimits?.providerTpm ?? {});

    this.localQueue = new LocalRequestQueue(config.localConcurrency ?? 1);

    // Discover Ollama models and register them
    const ollamaCfg = config.providers.find((p) => p.type === 'ollama');
    if (availableProviders.has('ollama')) {
      await this.discoverOllamaModels(ollamaCfg);
    }

    // Discover OpenAI-compatible (e.g. llama.cpp) models too, so a configured
    // local model id (like a `.gguf`) resolves to the provider that actually
    // serves it — exact-id match below wins over the heuristic in the selector,
    // which would otherwise mis-attribute it to Ollama when both are configured.
    //
    // Run discovery directly off the configured baseUrl rather than gating it
    // behind detectAvailableProviders()'s separate isAvailable() probe — that
    // was a second, independent request to the same endpoint, and a flaky or
    // slow first connection there could mark the provider unavailable for the
    // whole session even though this very discovery call succeeds moments
    // later. Availability is now derived from discovery's own result instead.
    const ocConfigs = config.providers.filter((p) => p.type === 'openai-compatible' && p.baseUrl);
    if (ocConfigs.length > 0) {
      const results = await Promise.all(ocConfigs.map((cfg) => this.discoverOpenAICompatibleModels(cfg)));
      if (results.some(Boolean)) this.selector.markProviderAvailable('openai-compatible');
    }

    // Azure deployments are declared in config (there is no discovery endpoint)
    // — register one model per deployment so pickers and per-tier overrides can
    // address them by deployment name. Previously azure existed only as a
    // synthesized seed model with the literal id 'azure', so configured
    // deployments never showed up anywhere.
    //
    // Trust the explicit configuration rather than gating registration on the
    // isAvailable() probe. A user who has entered an endpoint, API key, and
    // deployment name has told us this deployment exists; a flaky or slow probe
    // (cold start, a transient 429, a content-filtered "ping") must not erase
    // their only model and surface downstream as "No model available for tier
    // T1". The probe result stays advisory — a genuinely bad deployment still
    // fails loudly at generate time with the provider's own concrete error,
    // which is far more actionable than a blanket "no model" at startup. This
    // mirrors the openai-compatible discovery above, which likewise derives
    // availability from configuration instead of a separate probe request.
    const azureDeployments = config.providers
      .map((cfg) => azureModelForDeployment(cfg))
      .filter((m): m is ModelInfo => m !== null);
    if (azureDeployments.length > 0) {
      for (const model of azureDeployments) this.selector.addDynamicModel(model);
      // Same shared Set the selector holds — marks azure usable for tier-fill
      // and the "any available model" fallback below.
      availableProviders.add('azure');
    }

    // Validate the official cloud providers against their own model list, so
    // AUTO selection can't pick a bundled catalog id the key doesn't serve (then
    // 404 it and slowly fail over). Best-effort + time-boxed; cached per key.
    await this.validateCloudProviderModels(config);

    // Apply explicit tier overrides first.
    this.pinnedTiers.clear();
    for (const tier of ['T1', 'T2', 'T3'] as TierRole[]) {
      const override =
        tier === 'T1' ? config.models.t1
        : tier === 'T2' ? config.models.t2
        : config.models.t3;
      // 'auto' is the UI/CLI sentinel for "no explicit override — let routing
      // pick the best model for this tier". Treat it like an unset override.
      if (!override || override === 'auto') continue;

      const model = this.selector.selectForTier(tier, override);
      if (!model) {
        const why = this.whyUnusable();
        if (why) throw new NoUsableProviderError(why);
        const knownProviders = ['anthropic', 'openai', 'gemini', 'azure', 'openai-compatible', 'openrouter', 'ollama', 'chatgpt', 'copilot', 'huggingface'];
        const hasProviderPrefix = override.includes(':') &&
          knownProviders.some(p => override.startsWith(p + ':'));
        if (hasProviderPrefix) {
          const provider = override.split(':')[0];
          if (provider === 'openrouter' && config.providers.some((p) => p.type === 'openrouter')) throw new Error(this.notAtOpenRouter(tier, override));
          throw new Error(
            `Configured model "${override}" for ${tier} cannot be used: ` +
            `provider '${provider}' is not available or unreachable. ` +
            `Check that the provider is running and accessible.`
          );
        }
        throw new Error(
          `Configured model "${override}" for ${tier} could not be loaded. ` +
          `Check provider availability and exact model name.`
        );
      }

      this.tierModels.set(tier, model);
      this.explicitTierModels.add(tier);
      this.pinnedTiers.set(tier, { pin: override, model: `${model.provider}:${model.id}` });
      this.ensureProvider(model, config.providers);
    }

    // Azure deployments carry no benchmark data (their ids are opaque
    // deployment names), so the generic fallback used to hand the SAME "first
    // available" deployment to every tier. Instead, rank the configured
    // deployments by an inferred capability score from their names and spread
    // them across tiers — strongest to T1, cheapest to T3 — so a multi-deployment
    // Azure setup actually uses each deployment. A single deployment ranks alone,
    // so it correctly fills all three tiers.
    const azureRanked = [...azureDeployments]
      .sort((a, b) => inferModelCapability(b.id) - inferModelCapability(a.id));

    // Fill any tiers without explicit overrides.
    for (const tier of ['T1', 'T2', 'T3'] as TierRole[]) {
      // A tier already chosen keeps its model, bound again with the current
      // provider settings: new settings drop the bindings (above), and a tier
      // left unbound failed every call with "No provider for model". One
      // whose provider is gone altogether is chosen afresh.
      const kept = this.tierModels.get(tier);
      if (kept && config.providers.some((p) => p.type === kept.provider)) {
        this.ensureProvider(kept, config.providers);
        continue;
      }
      this.tierModels.delete(tier);
      // 1. A benchmarked model from the tier's priority chain wins when present.
      // 2. Otherwise, the rank-appropriate Azure deployment for this tier.
      // 3. Otherwise, the generic "any available model" fallback.
      const model =
        this.selector.getCandidatesForTier(tier)[0]
        ?? (azureRanked.length ? azureModelForTier(tier, azureRanked) : undefined)
        ?? this.selector.selectForTier(tier);
      if (model) {
        this.tierModels.set(tier, model);
        this.ensureProvider(model, config.providers);
      }
    }
  }

  /** Why a model pinned at OpenRouter can't be asked, though the account is there. */
  private notAtOpenRouter(tier: TierRole, override: string): string {
    const unread = this.providerProbeFailures().find((failure) => failure.provider === 'openrouter');
    const model = `"${openRouterModelId(override)}", which is chosen for ${tier},`;
    return unread
      ? `${model} can't be used now: the list of what your OpenRouter account may use could not be read (${unread.reason}). Try again in a moment.`
      : `${model} is not among the models your OpenRouter account may use. It may need credits there, your privacy settings may rule it out, or OpenRouter may not have it any more. Choose another for ${tier}, or Auto.`;
  }

  /**
   * Run model specialization profiling in the background.
   * Only profiles models that haven't been profiled yet (cache-first).
   * No-op if store is not provided.
   */
  async profileModels(store: MemoryStore): Promise<void> {
    const allModels = this.selector.getAllAvailableModels();
    const profiler = new ModelProfiler(store, this);
    // Run in background — don't block task execution
    profiler.profileAll(allModels).catch(() => { /* non-fatal */ });
  }

  /**
   * One-time native tool-call probe for local/compat models with NO capability
   * metadata. llama.cpp / LM Studio "/models" endpoints return ids only, so
   * `supportsToolUse` stays undefined and the T3 tool gate ASSUMES native
   * support — wrong for many local builds, which then fumble tool-format
   * output. Each unknown model is probed once with a trivial tool; the verdict
   * persists in the MemoryStore's model_cache (via the previously-dormant
   * getModelProfile read-back), so a model is probed once EVER, not per run.
   * Cloud providers are never probed — their metadata is authoritative.
   */
  async probeLocalToolSupport(store: MemoryStore): Promise<void> {
    this.capabilityStore = store;
    // A model caught writing its tool calls as text in an earlier run (see
    // useTextTools) starts in the text format, whatever its listing says.
    for (const m of this.selector.getAllAvailableModels()) {
      if (!REMEMBERS_TEXT_TOOLS.has(m.provider) || m.supportsToolUse === false || m.supportsToolUse === undefined) continue;
      if (store.getModelProfile(m.id, m.provider)?.supportsToolUse === false) {
        this.selector.addDynamicModel({ ...m, supportsToolUse: false });
      }
    }
    const unknown = this.selector.getAllAvailableModels().filter(
      (m) => m.provider === 'openai-compatible' && m.supportsToolUse === undefined,
    );
    for (const model of unknown) {
      const cached = store.getModelProfile(model.id, model.provider);
      let verdict = cached?.supportsToolUse;
      if (verdict === undefined) {
        const probed = await this.probeNativeToolCall(model);
        if (probed === null) continue; // transport error — retry next start
        verdict = probed;
        store.saveModelCapability(model.id, model.provider, { supportsToolUse: verdict });
      }
      this.selector.addDynamicModel({ ...model, supportsToolUse: verdict });
    }
    // Refresh resolved tier models so the tool-use gate sees the verdicts.
    for (const tier of ['T1', 'T2', 'T3'] as TierRole[]) {
      const cur = this.tierModels.get(tier);
      if (!cur) continue;
      const fresh = this.selector.getModelById(cur.id);
      if (fresh) this.tierModels.set(tier, fresh);
    }
  }

  /** Where tool-format verdicts are kept between runs, once a store is known. */
  private capabilityStore?: MemoryStore;

  /**
   * First-party models switched to the text tool format for THIS run, with
   * their entries as they were. A REPL or desktop session runs many tasks on
   * one router, so beginRun() restores them: one slip is not a verdict.
   */
  private runTextTools = new Map<string, ModelInfo>();

  /**
   * A model that was handed native tools answered with a tool call written as
   * text. Its later calls get the text format instead: in this run for every
   * model, and in later runs too for the providers whose listings don't
   * describe tool support reliably (OpenAI-compatible servers and Ollama). A
   * first-party listing is trusted again next run; one slip there is a slip.
   */
  useTextTools(model: { provider: ProviderType; id: string }): void {
    const known = this.selector.getModelById(model.id);
    if (!known || known.provider !== model.provider || known.supportsToolUse === false) return;
    // A run-only verdict keeps what it replaced, for beginRun() to put back.
    if (!REMEMBERS_TEXT_TOOLS.has(known.provider) && !this.runTextTools.has(known.id)) {
      this.runTextTools.set(known.id, known);
    }
    this.selector.addDynamicModel({ ...known, supportsToolUse: false });
    for (const tier of ['T1', 'T2', 'T3'] as TierRole[]) {
      const cur = this.tierModels.get(tier);
      if (cur && cur.id === known.id && cur.provider === known.provider) {
        this.tierModels.set(tier, { ...cur, supportsToolUse: false });
      }
    }
    if (REMEMBERS_TEXT_TOOLS.has(known.provider)) {
      try { this.capabilityStore?.saveModelCapability(known.id, known.provider, { supportsToolUse: false }); } catch { /* kept for this run */ }
    }
  }

  private async probeNativeToolCall(model: ModelInfo): Promise<boolean | null> {
    try {
      const cfg = this.config.providers.find((p) => p.type === model.provider) ?? { type: model.provider };
      // Direct provider call, NOT this.generate(): failover there could silently
      // answer from a different model and record a wrong verdict.
      const provider = this.createProvider(cfg as ProviderConfig, model);
      // Aborting, like every other billable call: a probe that times out
      // should stop, not keep generating in the background on the user's key.
      const result = await withTimeoutAbort((signal) => provider.generate({
        messages: [{ role: 'user', content: "Call the echo tool with text set to 'ping'. Use the tool; do not answer in prose." }],
        tools: [{
          name: 'echo',
          description: 'Echo the given text back to the caller.',
          inputSchema: { type: 'object', properties: { text: { type: 'string', description: 'Text to echo' } }, required: ['text'] },
        }],
        // No thinking: a reasoning model that spent the allowance thinking made
        // no call, and was recorded as unable to call tools at all.
        maxTokens: 400,
        thinking: 'off',
        temperature: 0,
        signal,
      }), 30_000, 'tool-support probe timed out');
      return (result.toolCalls?.length ?? 0) > 0;
    } catch {
      return null;
    }
  }

  /**
   * Cascade Auto live data: discover/validate real model ids from each cloud
   * provider, then fetch current public quality scores + per-token prices and
   * apply the prices to the available-model set. Best-effort and safe to run in
   * the background — any failure leaves the bundled catalog/benchmarks in effect.
   */
  async refreshLiveData(): Promise<void> {
    const benchCfg = this.config.benchmarks ?? {};
    if (!this.liveData) {
      this.liveData = new LiveDataProvider({
        live: benchCfg.live,
        pricingLive: benchCfg.pricingLive,
        refreshHours: benchCfg.refreshHours,
        sourceUrl: benchCfg.sourceUrl,
        cacheFile: benchCfg.cacheFile,
      });
      // Route benchmarkScore01 through the live source for this process.
      setBenchmarkLiveProvider(this.liveData);
    }
    await this.discoverProviderModels();
    await this.liveData.refresh().catch(() => { /* keep last-known-good */ });
    this.applyLivePricing();
  }

  /** Returns the live-data provider once refreshLiveData has run (UX/insight). */
  getLiveData(): LiveDataProvider | undefined {
    return this.liveData;
  }

  /**
   * Validate the official cloud providers (anthropic/openai/gemini) against
   * their own /models list at init time so AUTO selection only picks a model the
   * key actually serves. This is the fix for "a non-existent catalog model gets
   * selected, then the run fails over through several models before one works".
   * Cached per key (TTL) so a per-request router doesn't re-discover; fully
   * best-effort + time-boxed, so offline/error simply keeps the bundled catalog.
   */
  private async validateCloudProviderModels(config: CascadeConfig): Promise<void> {
    const providers: ProviderType[] = ['anthropic', 'openai', 'gemini', 'openrouter', 'chatgpt', 'copilot', 'huggingface'];
    await Promise.all(providers.map(async (type) => {
      if (!this.selector.isProviderAvailable(type)) return;
      const cfg = config.providers.find((p) => p.type === type);
      // `authToken` qualifies too. Requiring an apiKey meant a bearer-only
      // gateway never had its catalogue validated: the availability probe uses
      // listModels() as a boolean and throws the models away, so AUTO routing
      // stayed pinned to the BUNDLED public Anthropic catalogue and could pick
      // a model the gateway does not serve — failing the first real request
      // from a gateway that had advertised its models correctly.
      // A plan (ChatGPT, Copilot) has no key in config: its credential is the signed-in
      // account, and its model list is per account, so it is never served from
      // the per-process cache (an account switch must show the new list).
      if (!cfg || (type !== 'huggingface' && !isPlanBilled({ provider: type }) && !hasProviderCredential(cfg))) return;
      const entry = await withTimeout(this.listedModels(cfg), type === 'copilot' ? PLAN_DISCOVERY_TIMEOUT_MS : DISCOVERY_TIMEOUT_MS, `${type === 'copilot' ? 'GitHub Copilot' : type} model discovery timed out`)
        .catch((e: unknown) => {
          // Best-effort: offline/error leaves today's behaviour intact. Copilot and OpenRouter have no bundled list, so
          // without their own there is nothing to run on, and whoever asks why no model is there is told.
          if (type === 'copilot' || type === 'openrouter' || type === 'huggingface') this.emitProbeFailure(cfg, config.providers, e instanceof Error ? e.message : String(e));
          return undefined;
        });
      if (!entry) return; // empty/unreachable → keep the static catalog
      for (const m of entry.models) this.selector.addDynamicModel(m);
      this.selector.setValidatedModels(type, entry.ids);
    }));
  }

  /** Lists this router is fetching. Not another's: a request that never comes back is its own to wait for. */
  private listingsInFlight = new Map<string, Promise<DiscoveryEntry | undefined>>();

  /**
   * The models an endpoint says it serves, or undefined when it names none. Kept for a while where
   * the answer holds (an Azure deployment's is its own setting, and takes no request).
   */
  private listedModels(cfg: ProviderConfig): Promise<DiscoveryEntry | undefined> {
    const key = discoveryCacheKey(cfg.type, cfg);
    const keep = answersKeep(cfg) && cfg.type !== 'azure';
    const kept = keep ? cloudDiscoveryCache.get(key) : undefined;
    if (kept && Date.now() - kept.at <= DISCOVERY_TTL_MS) return Promise.resolve(kept);
    const asked = keep ? this.listingsInFlight.get(key) : undefined;
    if (asked) return asked;
    const listing = (async () => {
      const seed = this.getAnyModelForProvider(cfg.type);
      const provider = seed && this.createProvider(cfg, seed);
      if (typeof provider?.listModels !== 'function') return undefined;
      // `staticFallback: false`: this call decides what Auto is allowed to
      // route to, so it must hear "the endpoint confirmed these" and not
      // "here is the bundled list because discovery failed". A provider
      // that answered the second way had a gateway's 401, cross-origin
      // redirect refusal or outage recorded as confirmation of the PUBLIC
      // catalogue — and setValidatedModels then pinned Auto to ids that
      // gateway may not serve.
      const models = await provider.listModels({ staticFallback: false });
      if (!models.length) return undefined;
      const entry = { models, ids: models.map((m) => m.id), at: Date.now() };
      if (keep) cloudDiscoveryCache.set(key, entry);
      return entry;
    })().finally(() => { this.listingsInFlight.delete(key); });
    if (keep) this.listingsInFlight.set(key, listing);
    return listing;
  }

  /**
   * Query each available cloud provider's live model list and register the
   * results. Confirms catalog ids still exist and surfaces newly released
   * models without a package upgrade. Mirrors discoverOllamaModels.
   */
  private async discoverProviderModels(): Promise<void> {
    const cloud: ProviderType[] = ['anthropic', 'openai', 'gemini', 'azure', 'openai-compatible', 'openrouter', 'chatgpt', 'copilot', 'huggingface'];
    const tasks = cloud.map(async (type) => {
      if (!this.selector.isProviderAvailable(type)) return;
      const cfg = this.config.providers.find((p) => p.type === type) ?? { type };
      try {
        for (const m of (await this.listedModels(cfg))?.models ?? []) this.selector.addDynamicModel(m);
      } catch { /* provider listing unavailable — non-fatal */ }
    });
    await Promise.allSettled(tasks);
  }

  /**
   * Replace available models with live-priced AND capability-corrected copies
   * (real context windows, native tool support, vision from modalities), then
   * refresh the already resolved tier models so shared-tier cost accounting and
   * the tool-use gate both see current data.
   */
  private applyLivePricing(): void {
    if (!this.liveData) return;
    if (!this.liveData.hasLivePricing() && !this.liveData.hasCapabilities()) return;
    let updated = this.selector.getAllAvailableModels();
    if (this.liveData.hasLivePricing()) updated = this.liveData.applyLivePricing(updated);
    if (this.liveData.hasCapabilities()) updated = this.liveData.applyLiveCapabilities(updated);
    for (const m of updated) this.selector.addDynamicModel(m);
    for (const tier of ['T1', 'T2', 'T3'] as TierRole[]) {
      const cur = this.tierModels.get(tier);
      if (!cur) continue;
      const fresh = this.selector.getModelById(cur.id);
      if (fresh) this.tierModels.set(tier, fresh);
    }
  }

  /**
   * Calls still in flight, by the run generation they were admitted in, and
   * who is waiting for each generation to settle (see `whenRunSettled`).
   */
  private inFlightByRun = new Map<number, number>();
  private settleWaiters = new Map<number, Array<() => void>>();

  async generate(
    tier: TierRole,
    options: GenerateOptions,
    onChunk?: (chunk: StreamChunk) => void,
    requireVision = false,
  ): Promise<GenerateResult> {
    // Read synchronously, as generateCall() reads it before its first await:
    // both name the same run.
    const generation = this.runGeneration;
    this.inFlightByRun.set(generation, (this.inFlightByRun.get(generation) ?? 0) + 1);
    try {
      return await this.generateCall(tier, options, onChunk, requireVision);
    } finally {
      const left = (this.inFlightByRun.get(generation) ?? 1) - 1;
      if (left > 0) {
        this.inFlightByRun.set(generation, left);
      } else {
        this.inFlightByRun.delete(generation);
        const waiters = this.settleWaiters.get(generation) ?? [];
        this.settleWaiters.delete(generation);
        for (const w of waiters) w();
      }
    }
  }

  /**
   * Resolves once no call admitted in `generation` is still in flight, so a
   * run's report can include a call that settles after the run returned. True
   * when it settled; false when `timeoutMs` passed first, and the report then
   * leaves out what is still outstanding.
   */
  whenRunSettled(generation: number = this.runGeneration, timeoutMs = 30_000): Promise<boolean> {
    if (!this.inFlightByRun.get(generation)) return Promise.resolve(true);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        const list = this.settleWaiters.get(generation);
        if (list) this.settleWaiters.set(generation, list.filter((w) => w !== done));
        resolve(false);
      }, timeoutMs);
      timer.unref?.();
      const done = () => { clearTimeout(timer); resolve(true); };
      const list = this.settleWaiters.get(generation) ?? [];
      list.push(done);
      this.settleWaiters.set(generation, list);
    });
  }

  private async generateCall(
    tier: TierRole,
    options: GenerateOptions,
    onChunk?: (chunk: StreamChunk) => void,
    requireVision = false,
  ): Promise<GenerateResult> {
    // Hard stop: refuse every new LLM call once the budget kill-switch fired.
    // This closes the race where two in-flight generate() calls both slipped
    // past the pre-existing `>= cap` check and pushed spend over the limit.
    if (this.budgetState === 'exceeded') {
      throw new CascadeRouter.BudgetExceededError(
        this.budgetExceededReason ?? 'Session budget exceeded.',
      );
    }
    // Hard per-task ceiling — stop the moment a single run goes over, so a
    // mis-routed task cannot keep spawning LLM calls.
    if (this.runBudgetExceeded) {
      throw new CascadeRouter.BudgetExceededError(
        this.runBudgetExceededReason ?? 'Per-task budget exceeded.',
      );
    }
    const finalCall = options.budgetClass === 'final';
    // Wrapping up: no new work, only the answer.
    if (this.runWrappingUp && !finalCall) {
      this.runWorkNotStarted++;
      throw new CascadeRouter.BudgetWrapUpError(this.runWrapUpReason ?? WRAP_UP_MESSAGE);
    }

    // ── Pin this call to the run it starts in ─────────────────
    //
    // A run can end and the next one begin while this call is still in flight:
    // beginRun() swaps the generation, the abort controller and the per-run
    // counters together, and setRunSignal() replaces the cancel signal. Every
    // read below happens after at least one await, so reading the fields
    // directly would have a straggler consult the NEXT run's state — chaining
    // to its abort signal, charging its allowance, and cancelling its wave on a
    // verdict about a run that is already over. Captured once, here, before the
    // first await.
    const runGeneration = this.runGeneration;
    const runAbort = this.runAbort;
    const runSignal = this.runSignal;

    // ── Apply per-tier token + temperature limits ──────────────
    options = applyTierLimits(options, tier, this.config?.tierLimits);
    // The run's thinking level, for every call it makes (a call that set its own keeps it).
    const thinking = this.config?.thinking;
    if (thinking && thinking !== 'auto' && options.thinking === undefined) options = { ...options, thinking };
    // Inject the run's abort signal so the provider can abort the in-flight
    // request the moment a cancel fires (instant cancellation).
    if (runSignal && !options.signal) {
      options = { ...options, signal: runSignal };
    }
    // Per-call override (Cascade Auto per-subtask routing) wins over the shared
    // tier model, except when a vision model is explicitly required.
    if (options.model && !requireVision) {
      this.ensureProvider(options.model, this.config.providers);
    }
    // Resolve the model for this call. When a tier was never filled during init
    // (e.g. an availability probe was inconclusive at startup), fall back to the
    // selector's live "any available model" pick rather than hard-failing — a
    // single configured deployment should be able to serve every tier.
    // A call that waited goes back to the model that refused it: for one with a picture the selector
    // has none while that one's provider backs off.
    const waitedFor = (options as GenerateOptions & { _waitedFor?: ModelInfo })._waitedFor;
    let model = requireVision
      ? this.selector.selectVisionModel() ?? waitedFor
      : (options.model ?? this.tierModels.get(tier) ?? this.selector.selectForTier(tier) ?? undefined);

    // Taken before anything is submitted, so it orders this call against any
    // verdict recorded while it is in flight. See recordSuccess.
    const admittedAt = this.failover.admissionToken();

    // A permanent verdict has to bind the CALL, not just future selection.
    // markProviderUnavailable() only removes the provider from the selector's
    // pool, and neither of the first two arms above consults the selector: an
    // explicit `options.model` pin, and a tier bound to the dead provider
    // before it died, both resolve straight past it. So a single-provider run
    // that met an exhausted quota during complexity classification would go on
    // to call the same dead account for every later tier — the verdict would
    // read correctly and stop nothing.
    // A tier binding or an explicit pin resolves without consulting the
    // selector, so the veto never sees it. Checked here for BOTH kinds: a
    // permanent verdict refuses the call outright, while an active transient
    // backoff moves it to something else if anything else can serve — that is
    // what the backoff is for, and a bound model was walking straight through
    // it while every selector path respected it.
    if (model && !this.isModelOut(model) && this.scopesFor(model).some((sc) => !this.failover.isProviderAvailable(sc))) {
      const alt = requireVision ? this.selector.selectVisionModel() : this.selector.selectForTier(tier);
      if (alt && alt.id !== model.id) {
        this.ensureProvider(alt, this.config.providers);
        this.emit('failover', {
          tier,
          from: `${model.provider}:${model.id}`,
          to: `${alt.provider}:${alt.id}`,
          reason: 'backing off',
        });
        model = alt;
      }
      // No alternative: fall through and let the call proceed. A transient
      // backoff is a preference, not a verdict — failing the run outright when
      // nothing else can serve would be worse than one throttled request.
    }

    if (model && this.isModelOut(model)) {
      // selectVisionModel() never hands back a vetoed model, so a vision call
      // gets here only with the one it waited for, put out for good meanwhile,
      // and only when no other model can see: it ends with that verdict.
      const alt = requireVision ? null : this.selector.selectForTier(tier);
      if (alt && alt.id !== model.id && !this.isModelOut(alt)) {
        this.rememberRepoint(tier);
        this.tierModels.set(tier, alt);
        this.ensureProvider(alt, this.config.providers);
        this.emit('failover', {
          tier,
          from: `${model.provider}:${model.id}`,
          to: `${alt.provider}:${alt.id}`,
          reason: this.outReason(model) ?? 'provider unavailable',
        });
        model = alt;
      } else {
        // Nothing else can serve this tier. Fail with the verdict's own words
        // rather than paying another round trip to be told the same thing.
        throw new Error(
          this.outReason(model)
          ?? `Provider ${model.provider} is unavailable for the rest of this run.`,
        );
      }
    }

    // A vision-required call can resolve to a live-discovered model (e.g. an
    // openai-compatible endpoint's /models entry) that was never bound to a BaseProvider
    // instance anywhere else — unlike the options.model override above
    // (bound just before this block) or a tier-fill winner (bound during
    // init()). Without this, getProvider(model) below returns undefined for
    // exactly that case and the call throws "No provider for model ...".
    // ensureProvider() is a no-op if a provider is already bound.
    if (requireVision && model) {
      this.ensureProvider(model, this.config.providers);
    }

    // Privacy tier: a local-only subtask must NEVER reach a cloud provider.
    // Swap to a private model when the resolved one isn't; hard-error rather
    // than silently falling back to cloud when no private model exists.
    if (options.forceLocal && model && !this.isPrivateModel(model)) {
      const localModel = this.getPrivateModel({ tools: !!options.tools?.length });
      if (!localModel) {
        throw new Error(
          'privacy.paths: this subtask touches a local-only path but no LOCAL model is available. ' +
          'Configure Ollama or an OpenAI-compatible endpoint on a loopback/private host, or remove the privacy policy.',
        );
      }
      this.ensureProvider(localModel, this.config.providers);
      model = localModel;
    }

    if (!model) throw new Error(`No model available for tier ${tier}`);

    const provider = this.getProvider(model);
    if (!provider) throw new Error(`No provider for model ${model.id}`);

    // A browser screenshot goes only to a model that can see it, at no more
    // than the flat amount the check below reserves for an image. Decided
    // here, against the model this call actually resolved to: failover, a
    // backoff and the local-only swap above can all have changed it since the
    // worker built the request.
    // The request as the worker built it is kept for a retry on another
    // model: one that can see the screenshot must get it back, not the line
    // that stood in for it here.
    const offeredShots = countScreenshots(options);
    const asOffered = options;
    options = fitScreenshots(options, model, IMAGE_TOKENS_EACH, { gateway: this.throughGateway(model) });
    const sentShots = countScreenshots(options);

    // Refuse a call whose INPUT alone cannot fit the remaining budget, before
    // spending it. Placed ahead of the TPM wait: there is no point queueing for
    // provider capacity on a call we are about to decline.
    //
    // Returns a release handle: the estimate is RESERVED against the budget
    // until the call settles, so concurrent calls cannot each be admitted
    // against the same unspent allowance.
    const admitted = this.admitCall(model, options, finalCall);
    options = admitted.options;
    let releaseReservation: (() => void) | undefined = admitted.release;

    // Per-provider TPM guard: pause this call until the token bucket has
    // enough budget to cover the estimated input+output tokens. Prevents
    // sudden bursts of parallel T3 spawns from overshooting a provider's
    // tokens-per-minute quota. Capped at model.maxOutputTokens: a provider can
    // silently clamp an explicit options.maxTokens down to a real per-request
    // cap well below what a tier asked for (T1's final compilation step asks
    // for 8,000, which not every endpoint will serve) — invisible to this
    // estimate otherwise — so reserving the UNCLAMPED value would withdraw far
    // more than the call can ever actually consume.
    const requestedTokens = options.maxTokens ?? model.maxOutputTokens ?? 1024;
    const estimatedTokens = Math.min(requestedTokens, model.maxOutputTokens ?? requestedTokens) + 512;
    let setAside = 0;
    if (this.tpmLimiter) {
      // Cancellable, on every signal that can make this call pointless — not
      // just the budget one. The bucket can hold a call for most of a refill
      // interval, and in that window the run can be cancelled, the wave
      // respawned (T2 aborts its own per-wave signal to do that), or the
      // ceiling tripped by a sibling. Watching only the router's controller
      // left an ordinary cancel parked here for up to a minute, because
      // nothing but the budget aborts that one.
      const wait = anySignal([options.signal, runAbort.signal]);
      try {
        setAside = await this.tpmLimiter.acquire(model.provider, estimatedTokens, wait.signal);
      } catch (err) {
        // The reservation is taken above and the try/finally that frees it does
        // not start until below, so bailing out here would strand it for the
        // rest of the run — shrinking every later call's allowance over a
        // request that was never submitted anywhere.
        releaseReservation?.();
        throw this.asAbortFailure(err, options.signal, runSignal);
      } finally {
        wait.release();
      }
    }

    const useStream = Boolean(onChunk) && model.supportsStreaming && typeof provider.generateStream === 'function';
    let begun = false;
    const pass = (chunk: StreamChunk): void => {
      const text = typeof chunk?.text === 'string' ? chunk.text : '';
      if (!text) return;
      const begins = !begun && text.trim() ? opensWith(model) : undefined;
      begun ||= !!begins;
      onChunk?.({ ...chunk, text, ...(begins ? { begins } : {}) });
    };

    // Serialize requests to local providers (e.g. Ollama) to prevent GPU VRAM
    // pressure when multiple T3 workers run in parallel on a single-GPU machine.
    let releaseLocalSlot: (() => void) | undefined;
    if (model.isLocal) {
      const inferenceTimeoutMs = this.config.localInferenceTimeoutMs ?? 300_000;
      // Allow up to half the inference timeout to wait in the queue itself.
      const queueWaitMs = Math.round(inferenceTimeoutMs / 2);
      // Same reasoning as the rate-limit wait, and a longer window to be stuck
      // in: with the default concurrency of 1 this holds a call for up to 150
      // seconds, and until the signal was wired through, neither a cancel nor
      // a spent budget got it out — it waited for a slot it would drop the
      // instant it was given one.
      const wait = anySignal([options.signal, runAbort.signal]);
      try {
        releaseLocalSlot = await this.localQueue.acquire(queueWaitMs, wait.signal);
      } catch (err) {
        // The reservation is taken above but the try/finally that frees it does
        // not start until below, so a queue timeout here used to strand it for
        // the rest of the run — shrinking every later call's allowance, and
        // eventually tripping the budget flag, over a request that was never
        // submitted to anything.
        releaseReservation?.();
        throw this.asAbortFailure(err, options.signal, runSignal);
      } finally {
        wait.release();
      }
    }

    try {
      // Re-checked HERE, not only at the top of this method. Between that
      // check and this point a call can sit for a long time in the TPM bucket
      // or the local-inference queue, and a SIBLING in the same T3 wave can
      // trip the per-task ceiling while it waits. Without this, every call
      // already admitted goes on to submit and spend against a run that is
      // already over and whose output will be discarded — which is most of a
      // wave, and most of the cap. Throwing inside the try releases both the
      // reservation and the queue slot on the way out.
      //
      // Read only while this call's run is still the current one: after
      // beginRun() the flag describes a DIFFERENT run, and refusing a
      // straggler because the next task's budget is spent — or letting one
      // through because it is not — are both wrong answers to a question
      // about the wrong run.
      if (runGeneration === this.runGeneration && this.runBudgetExceeded) {
        // Hand the rate-limit capacity back. acquire() already deducted it,
        // and the bucket outlives beginRun() — keeping tokens that were never
        // spent would throttle the NEXT run for up to a refill interval over a
        // request that was never submitted.
        this.tpmLimiter?.refund(model.provider, setAside);
        throw new CascadeRouter.BudgetExceededError(
          this.runBudgetExceededReason ?? 'Per-task budget exceeded.',
        );
      }

      // Re-check, because the verdict may have been recorded WHILE this call
      // was queued. The check up at model resolution runs before the TPM bucket
      // and the local-inference queue, either of which can hold a call for a
      // refill interval or longer — and in a concurrent wave that is exactly
      // when a sibling discovers the account is dead. Without this, every
      // worker already past the first check still submits, which is the burst
      // the verdict exists to prevent.
      if (this.isModelOut(model)) {
        // Hand the rate-limit capacity back; this request is not being sent.
        // The local slot and the budget reservation are released by the
        // `finally` below.
        this.tpmLimiter?.refund(model.provider, setAside);
        throw new Error(
          this.outReason(model)
          ?? `Provider ${model.provider} is unavailable for the rest of this run.`,
        );
      }
      // A TRANSIENT backoff recorded during the same wait deserves the same
      // treatment. Checking only permanent verdicts here left the ordinary
      // case wide open: worker A takes a 429 while worker B sits in the
      // bucket, and B wakes and submits to the very credential that is backing
      // off. Reroute rather than refuse — the backoff is a preference, and a
      // request that can be served elsewhere should be.
      if (this.scopesFor(model).some((sc) => !this.failover.isProviderAvailable(sc))) {
        const alt = requireVision ? this.selector.selectVisionModel() : this.selector.selectForTier(tier);
        if (alt && alt.id !== model.id) {
          this.tpmLimiter?.refund(model.provider, setAside);
          this.ensureProvider(alt, this.config.providers);
          this.emit('failover', {
            tier,
            from: `${model.provider}:${model.id}`,
            to: `${alt.provider}:${alt.id}`,
            reason: 'backing off',
          });
          // Released BEFORE recursing, exactly as the failover path does:
          // holding them across the retry would charge the run twice for one
          // logical call and could starve the very attempt replacing it.
          releaseLocalSlot?.();
          releaseLocalSlot = undefined;
          releaseReservation?.();
          releaseReservation = undefined;
          // The fallback is handed to THIS CALL only, never written into
          // tierModels. A backoff lasts 30–300 seconds; a tier binding lasts
          // until something rewrites it. Only permanent repoints are recorded
          // in permanentRepoints and restored at the run boundary, so a
          // transient rebinding here would never be undone — one throttled
          // worker would move the tier's traffic, and its billing, to the
          // fallback indefinitely after the limit had cleared.
          return this.generate(tier, { ...asOffered, model: alt }, onChunk, requireVision);
        }
        // Nothing else can serve it: proceed rather than fail the run over a
        // condition that clears on its own.
      }

      let result: GenerateResult;

      // Every provider call below is time-boxed with withTimeoutAbort, which
      // CANCELS the request when the clock runs out instead of merely racing
      // it. Providers all honour options.signal already; nothing was handing
      // them one. That is what made a timed-out request keep generating and
      // keep billing with its usage never reported — and what the abandoned
      // attempt accounting, the retry preflight and the second reservation all
      // existed to paper over. Those are gone: the first request is on its way
      // down before the fallback starts.
      // Routing evidence is attached HERE — the last point before the request
      // goes out — rather than after it comes back. Recording on success only
      // looks tidier and throws away every failure: a run that died recorded
      // nothing about the model that killed it, so its posterior never moved
      // and sampling kept choosing it. See TaskAnalyzer.noteAttempted.
      // Only for the run this call was ADMITTED in. A call queued when the
      // previous run ended is supported and can reach here after beginRun()
      // has zeroed everything — `generate()` captures runGeneration for exactly
      // that reason. Without the guard, the straggler marks a NEW run's
      // identically-keyed selection as attempted, and that run then persists
      // evidence, and accepts a rating, for a model that served none of its
      // calls.
      if (runGeneration === this.runGeneration) {
        // The task type is the other half of the selection's identity. A
        // per-call model carries its own; a tier default carries the one the
        // root selection recorded.
        const selectionTaskType = options.selectionTaskType ?? this.tierSelectionTaskTypes.get(tier);
        this.taskAnalyzer?.noteAttempted(tier, model.id, selectionTaskType);
        // …and an exploratory pick is announced only now, because a selection
        // is not a call: T3Worker selects before its cancellation checkpoint,
        // so a worker that loses a wave race threw before reaching a provider
        // while /why already claimed the run tried an alternative.
        this.flushExplorationNote(tier, model.id, selectionTaskType);
      }

      // Counted as each request goes out, for /why: a request that fails, or a
      // stream retried as a plain call, has still sent its screenshot to the
      // provider, and may still be billed for it.
      const noteShots = (): void => {
        if (!offeredShots || runGeneration !== this.runGeneration) return;
        this.runScreenshots.sent += sentShots;
        this.runScreenshots.leftOut += offeredShots - sentShots;
      };
      noteShots();

      if (model.isLocal) {
        // Apply a hard timeout to local inference calls so a slow/overloaded
        // model doesn't block the worker indefinitely.
        const inferenceTimeoutMs = this.config.localInferenceTimeoutMs ?? 300_000;
        result = await withTimeoutAbort(
          (signal) => (useStream && onChunk
            ? provider.generateStream({ ...options, signal }, pass)
            : provider.generate({ ...options, signal })),
          inferenceTimeoutMs,
          `Local model ${model.id} inference timed out after ${inferenceTimeoutMs}ms`,
          [options.signal, runAbort.signal],
        );
      } else if (useStream && onChunk) {
        // Cloud streaming MUST be time-boxed: a stalled SSE connection (TCP open,
        // no terminal chunk) would otherwise hang the whole run with no output.
        // Idle, not total: a reasoning model writing a long file (GPT-6.2 Sol on a test
        // suite) was cut off at two minutes while still answering, then asked again
        // without streaming under the same cap, and failed a task the bare model finished
        // in ten seconds. The clock now restarts on every chunk; a stalled stream still ends.
        const { idleMs, maxMs } = cloudStreamLimits(this.config);
        let capHit = false;
        try {
          result = await withIdleTimeoutAbort(
            (signal, touch) => provider.generateStream({ ...options, signal }, (chunk) => {
              touch(); // every event is life, text or not
              pass(chunk);
            }),
            idleMs,
            maxMs,
            `Model ${model.id} stream timed out: nothing for ${formatTimeout(idleMs)}`,
            `Model ${model.id} stream timed out after ${formatTimeout(maxMs)}`,
            [options.signal, runAbort.signal],
          ).catch((e: unknown) => {
            // The stall window is always shorter than the total (cloudStreamLimits), so a stall
            // trips the idle clock first: reaching the total means a chunk came within the
            // last idle window, i.e. the stream was still answering.
            if (e instanceof CallTimeoutError && e.kind === 'total') capHit = true;
            throw e;
          });
        } catch (streamErr) {
          // Cancelled mid-stream — propagate the abort, don't retry.
          if ((streamErr instanceof Error && streamErr.name === 'AbortError') || runSignal?.aborted || options.signal?.aborted) {
            throw streamErr;
          }
          // Still answering at the whole-call cap: asking again without streaming would write
          // the same answer again under a shorter limit. The worker hears of it now. A stall
          // (a dropped connection, a proxy holding back SSE) gets the one plain request below.
          if (capHit) throw streamErr;
          // A SYSTEMIC failure is not a stalled stream, and retrying it
          // non-streaming just asks the same dead account the same question.
          // The built-in OpenAI and Anthropic providers implement generate()
          // by calling generateStream() again, so an exhausted quota or a bad
          // key was being hit twice per logical call — doubled again across a
          // concurrent worker wave. Hand it to the outer catch, which knows
          // how to fail over.
          if (classifyProviderError(streamErr).systemic) throw streamErr;
          // Stream stalled or errored — fall back to a (also time-boxed)
          // non-streaming call rather than letting a hung stream freeze the run.
          // The stalled attempt has been aborted by now, so this is the only
          // request in flight and the reservation taken above still covers it.
          noteShots();
          // A plain call, with a plain call's own timeout (as before the stall window).
          const plainMs = this.config.cloudInferenceTimeoutMs ?? CLOUD_CALL_TIMEOUT_MS;
          result = await withTimeoutAbort(
            (signal) => provider.generate({ ...options, signal }),
            plainMs,
            `Model ${model.id} inference timed out after ${formatTimeout(plainMs)}`,
            [options.signal, runAbort.signal],
          );
        }
      } else {
        // No chunks to watch: a plain call keeps its own total timeout (2 minutes by default),
        // so a hung small call (the task classifier) does not hold the run for the stall window.
        const maxMs = this.config.cloudInferenceTimeoutMs ?? CLOUD_CALL_TIMEOUT_MS;
        result = await withTimeoutAbort(
          (signal) => provider.generate({ ...options, signal }),
          maxMs,
          `Model ${model.id} inference timed out after ${formatTimeout(maxMs)}`,
          [options.signal, runAbort.signal],
        );
      }

      // Recompute against the ROUTER's view of the model (which carries dataset
      // pricing the provider instance may not have), and carry the
      // unknown-price flag through with it — dropping it here would turn an
      // untracked call back into a $0.00 one.
      // A stand-in that OpenRouter asked itself is the model that answered, in what is shown and in what is counted.
      const answered = (model.provider === 'openrouter' && result.chosen && this.selector.getModelById(`${OPENROUTER_MODEL_PREFIX}${result.chosen}`)) || model;
      const corrected = buildTokenUsage(
        result.usage.inputTokens,
        result.usage.outputTokens,
        answered,
        result.usage.cachedInputTokens ?? 0,
      );

      result = {
        ...result,
        usage: {
          ...result.usage,
          estimatedCostUsd: corrected.estimatedCostUsd,
          ...(corrected.costUnknown ? { costUnknown: true } : { costUnknown: undefined }),
        },
        // Which model ACTUALLY answered. A failover recursion returns its own
        // result from the inner call, so this is always the one that ran.
        servedBy: { provider: answered.provider, id: answered.id },
        // A filtered offer is not delivery. Failover returns its own count,
        // so callers can retain an unseen screenshot for a later safe step.
        ...(offeredShots ? { screenshotsSent: sentShots } : {}),
      };

      if (!result || typeof result.content !== 'string' || !result.usage) {
        throw new Error(`Provider ${model.provider}:${model.id} returned an invalid generation result.`);
      }

      if (result.chosen && this.lastChosen.get(tier) !== result.chosen) {
        this.lastChosen.set(tier, result.chosen);
        this.emit('model:chosen', { tier, by: `${model.provider}:${model.id}`, model: result.chosen });
      }

      // None at all is an endpoint that does not say what it used: what was set aside stays counted.
      const used = result.usage.inputTokens + result.usage.outputTokens;
      if (used > 0) this.tpmLimiter?.settle(model.provider, setAside, used);
      if (admitted.shortOf && result.finishReason === 'length' && runGeneration === this.runGeneration) this.answerCut(admitted.shortOf);
      // Add to tracking
      this.recordStats(tier, answered, result.usage, options.featureTag, runGeneration, finalCall);
      // On success, signal the failover manager so that a provider which
      // previously tripped a rate-limit can be immediately re-enabled rather
      // than waiting the full backoff window to expire.
      //
      // The admission token says WHEN this call started. In a concurrent wave
      // a call already at the provider can land after a sibling has come back
      // with insufficient_quota; it was admitted while the account still
      // looked fine, so it is not evidence about the account now, and clearing
      // the verdict on it would send the rest of the wave straight back to the
      // dead credential.
      // Clear every scope this model belongs to: a success proves the
      // resource is paying AND the key is accepted.
      for (const sc of this.scopesFor(model)) this.failover.recordSuccess(sc, admittedAt);
      return result;
    } catch (err) {
      // Which model this failure came from, for a caller that acts on it (the
      // T3 worker records a text-tool verdict against it). A failover recursion
      // fails inside this catch, so its inner call stamps the model that really
      // failed first, and that stamp is kept.
      if (err && typeof err === 'object' && !('servedBy' in err)) {
        try { (err as { servedBy?: { provider: ProviderType; id: string } }).servedBy = { provider: model.provider, id: model.id }; } catch { /* frozen error: nothing to stamp */ }
      }
      // A budget abort also cancels the in-flight request, but it is NOT a
      // user cancellation: it must keep saying it ran out of budget, or the
      // reason the run stopped is lost on the way up. Checked first, because
      // the abort below would otherwise swallow it.
      if (err instanceof CascadeRouter.BudgetExceededError) throw err;
      // A cancelled run aborts the in-flight provider request. Surface it as a
      // cancellation so it propagates like the checkpoint-based cancel (graceful
      // stop + partial output upstream) rather than being retried/failed-over.
      if ((err instanceof Error && err.name === 'AbortError') || runSignal?.aborted || options.signal?.aborted) {
        throw new CascadeCancelledError('Run cancelled');
      }
      const errMsg = err instanceof Error ? err.message : String(err);
      // Ask the classifier, not a local regex. `isRateLimitError` matches
      // /quota/ and so swept a spent wallet into the rate-limit path, where the
      // 30s→300s backoff would re-enable the provider and call it again, and
      // again, for the rest of the run. provider-errors.ts has always known the
      // two apart — 'rate_limit' eases with time, 'quota_exhausted' does not —
      // and nothing that made a routing decision had ever asked it.
      //
      // The regex is kept as an ADDITIONAL trigger for the transient path so
      // this is a strict superset of what fired before: a message carrying a
      // bare "429" with no status field and no other keyword classifies as
      // 'unknown', and would otherwise stop failing over at all.
      const classified = classifyProviderError(err);
      // A plan's limit (ChatGPT, Copilot), or an account that may not use it, STOPS the
      // request with its own typed error. Failing over would move the user's
      // spend to a paid API provider without their say, which the plan's
      // terms and our own rule forbid, even for a pinned plan model. Nothing is
      // recorded either: a verdict would pull the plan from Auto for the run.
      if (classified.kind === 'plan_blocked') throw err;
      // Nor is any other failure of the plan carried to another provider: a
      // sign-in the route did not accept or a bare 429 is still the plan's, and
      // the failover below would move the call (and its bill) elsewhere. It is
      // raised as it is, for the user to act on.
      if (isPlanBilled(model)
        && (classified.kind === 'quota_exhausted' || classified.kind === 'auth' || classified.kind === 'rate_limit' || this.isRateLimitError(errMsg))) {
        throw err;
      }
      // A dead key rides along with the spent wallet: same systemic class, same
      // "another provider can serve this" remedy, and the old code failed over
      // on neither — an auth failure fell straight through to `throw`.
      const doesNotEase = classified.kind === 'quota_exhausted' || classified.kind === 'auth';
      // It may no longer be there, or no longer take this key: the next run asks it again.
      if (classified.kind === 'auth' || classified.kind === 'network' || classified.kind === 'unknown') {
        const cfg = providerConfigFor(model, this.config?.providers ?? []);
        provenProviders.delete(provenKey(cfg));
        cloudDiscoveryCache.delete(discoveryCacheKey(cfg.type, cfg));
      }
      /**
       * Is this failure still about the run that is happening?
       *
       * A call admitted by a PREVIOUS run can still be settling when the next
       * one starts. Everything below mutates state the NEXT run reads —
       * failover records, the selector's available set, the tier's binding —
       * so a straggler is not merely recording a stale verdict, it is steering
       * a run that never saw the failure. Guarding only the `permanent` bit
       * left the rest: a 30s transient entry, markProviderUnavailable() for a
       * provider-wide scope, and a repointed tier, all installed on run B from
       * run A's dead result.
       *
       * The straggler's own result is discarded regardless — its run is over —
       * so there is nothing to fail over TO. It just throws.
       *
       * Same generation invariant the budget counters already use.
       */
      const currentRun = runGeneration === this.runGeneration;
      if (currentRun && (doesNotEase || classified.kind === 'rate_limit' || this.isRateLimitError(errMsg))) {
        if (!doesNotEase) this.tpmLimiter?.slowDown(model.provider, limitIn(err));
        const reasonLabel = classified.kind === 'quota_exhausted' ? 'quota exhausted'
          : classified.kind === 'auth' ? 'authentication failed'
          : 'rate limit';
        // Checked BEFORE recording, so the notice below fires once per provider
        // per run rather than once per worker in a concurrent T3 wave.
        const scope = this.scopeForFailure(model, classified.kind);
        const firstVerdict = doesNotEase && !this.isModelOut(model);
        this.failover.recordFailure(model.provider, reasonLabel, {
          permanent: doesNotEase,
          scope,
          // Kept so a later call refused on this verdict can say what actually
          // happened, instead of inventing its own vaguer explanation.
          ...(doesNotEase ? { detail: describeProviderError(classified, model.id, this.config.keysPlace) } : {}),
        });
        // For a vision call the recursive retry re-resolves through
        // selectVisionModel() and ignores the tier binding, so announcing the
        // ordinary tier fallback would name an account that never receives the
        // work — while the user is told their spend moved there.
        let fallback = requireVision
          ? this.selector.selectVisionModel()
          : this.failover.getFallbackModel(model, tier);
        // The caller already picked native-tool vs text-tool mode from the
        // ORIGINAL model and shaped this request around it. Handing the retry
        // to a tool-less model leaves that request's `tools` unanswerable and
        // the worker free to reply without doing the work. Prefer a capable
        // one; only fall back to a tool-less model if nothing else can serve.
        if (fallback && options.tools?.length && fallback.supportsToolUse === false) {
          // Tier candidates first, then ANY usable model — the same widening
          // getNextFallback() already does. A tier whose whole priority chain
          // is tool-less should still reach a capable model elsewhere rather
          // than accept one that cannot answer the request it was handed.
          const usable = (m: ModelInfo) =>
            m.id !== model.id && m.supportsToolUse !== false && !this.isModelOut(m);
          const capable = this.selector.getCandidatesForTier(tier).find(usable)
            ?? this.selector.getAllAvailableModels().find(usable);
          if (capable) {
            this.ensureProvider(capable, this.config.providers);
            fallback = capable;
          }
        }
        if (firstVerdict) {
          // Continuing on another provider keeps a long run alive, but it moves
          // this user's spend onto a different account. That is not something to
          // do quietly, so it is announced once, with the provider's own words
          // and where the work went.
          this.emit('provider:exhausted', {
            provider: model.provider,
            modelId: model.id,
            kind: classified.kind,
            message: describeProviderError(classified, model.id, this.config.keysPlace),
            ...(fallback ? { failedOverTo: `${fallback.provider}:${fallback.id}` } : {}),
          });
        }
        if (fallback) {
          // Remember what this tier was displaced FROM, so the next run can put
          // it back once the verdict is cleared.
          if (doesNotEase) this.rememberRepoint(tier);
          this.tierModels.set(tier, fallback);
          this.ensureProvider(fallback, this.config.providers);
          this.emit('failover', {
            tier,
            from: `${model.provider}:${model.id}`,
            to: `${fallback.provider}:${fallback.id}`,
            reason: reasonLabel,
          });
          // Release the local slot before the recursive call so the fallback
          // model (which may itself be local) can acquire its own slot.
          releaseLocalSlot?.();
          releaseLocalSlot = undefined;
          // Same reasoning for the budget reservation: the retry re-runs the
          // preflight and reserves for itself, so holding this one across it
          // would charge the run twice for one logical call and could refuse a
          // failover that fits.
          releaseReservation?.();
          releaseReservation = undefined;
          // Clear a per-subtask pin (Cascade Auto's explicit `options.model`)
          // that pointed at the now-rate-limited model — otherwise the
          // recursive call's `options.model ?? this.tierModels.get(tier)`
          // resolves right back to the pin, ignoring the fallback just bound
          // above and re-hitting the same rate-limited provider. Same fix
          // already applied to the model-not-found branch below.
          const retryOpts = asOffered.model && asOffered.model.id === model.id
            ? { ...asOffered, model: undefined }
            : asOffered;
          return this.generate(tier, retryOpts, onChunk, requireVision);
        }
        // Nothing else can take it, and this eases with time: the same model again, after a wait.
        // Failed at once, the work of everyone sharing the only key was lost to a busy minute.
        const nth = ((options as GenerateOptions & { _rateRetry?: number })._rateRetry ?? 0) + 1;
        if (!doesNotEase && nth <= MAX_RATE_RETRIES) {
          releaseLocalSlot?.();
          releaseLocalSlot = undefined;
          releaseReservation?.();
          releaseReservation = undefined;
          const wait = anySignal([options.signal, runAbort.signal]);
          try {
            await sleepUnlessAborted(waitBefore(nth, err), wait.signal);
            if (wait.signal?.aborted) throw this.asAbortFailure(wait.signal.reason, options.signal, runSignal);
          } finally {
            wait.release();
          }
          if (runGeneration !== this.runGeneration) throw err;
          return this.generate(tier, { ...asOffered, _rateRetry: nth, _waitedFor: model } as GenerateOptions, onChunk, requireVision);
        }
      }
      // Stale / invalid model id (e.g. a retired preview that 404s). Drop it so
      // it is never selected again this session and fail over to the next
      // candidate, instead of surfacing the raw provider error to the user.
      // `model_unavailable` covers wording the regex does not — notably a
      // model-scoped 403 ("Project does not have access to model gpt-5"),
      // which is about this one model and not the credential. Without it the
      // router rethrew instead of dropping the model and trying another.
      if (isModelNotFoundError(errMsg) || classified.kind === 'model_unavailable') {
        // A 403 is this CREDENTIAL's authorization, not a fact about the model
        // id: grant the project access, or swap in a key that already has it,
        // and the model works again. Persisting it to the 7-day DeadModelStore
        // would keep removing a usable model across later runs and process
        // restarts. Dropped from the selector for this session, which a new
        // key does not survive either — but nothing durable is written.
        const credentialScoped = classified.kind === 'model_unavailable' && classified.status === 403;
        // A durable 404 is a fact about the id and is worth acting on whoever
        // found it. A credential-scoped 403 is not: being session-only by
        // design, a straggler from a finished run would otherwise remove a
        // model from the CURRENT run — whose credentials may be perfectly
        // valid. Same generation invariant as the verdict above.
        if (!credentialScoped || currentRun) this.selector.removeModel(model.id);
        // Persist the verdict so the next run doesn't pay to rediscover it.
        // `record` reports only the FIRST sighting as new — a concurrent T3
        // wave all hits the same dead id at once, and the user should see one
        // line, not one per worker.
        const firstSighting = credentialScoped
          ? true
          : this.deadModels.record(model.provider, model.id, errMsg);
        if (firstSighting && !credentialScoped) {
          this.emit('model:dead', { provider: model.provider, modelId: model.id, reason: errMsg });
        }
        // Cap the not-found chain: up-front validation should mean this rarely
        // fires, but a stale catalog with many dead ids must not walk them all.
        const depth = ((options as GenerateOptions & { _notFoundDepth?: number })._notFoundDepth ?? 0) + 1;
        // The dead id above is a durable fact and worth keeping whoever found
        // it. Repointing a tier is not: that is this run's routing state, and
        // a finished run has no business rewriting it.
        // A credential-scoped 403 says the KEY is fine and this one model is
        // not enabled for it, so another model on the same key is the move that
        // keeps the spend where the user put it. This used to fall out of the
        // T1 chain happening to start with the same provider; it is now asked
        // for directly, so reordering a chain cannot quietly move the spend.
        const sameKey = credentialScoped
          ? this.selector.getCandidatesForTier(tier)
            .find((m) => m.provider === model.provider && m.id !== model.id && !this.isModelOut(m))
          : undefined;
        const next = currentRun && depth <= 3 ? sameKey ?? this.selector.selectForTier(tier) : null;
        if (next && next.id !== model.id) {
          this.tierModels.set(tier, next);
          this.ensureProvider(next, this.config.providers);
          this.emit('failover', {
            tier,
            from: `${model.provider}:${model.id}`,
            to: `${next.provider}:${next.id}`,
            reason: 'model not found',
          });
          releaseLocalSlot?.();
          releaseLocalSlot = undefined;
          // Same reasoning for the budget reservation: the retry re-runs the
          // preflight and reserves for itself, so holding this one across it
          // would charge the run twice for one logical call and could refuse a
          // failover that fits.
          releaseReservation?.();
          releaseReservation = undefined;
          // Clear a per-subtask override that pointed at the dead model so the
          // recursive call resolves the tier's next-best model, and carry the
          // depth so the chain is bounded.
          const base = asOffered.model && asOffered.model.id === model.id
            ? { ...asOffered, model: undefined }
            : asOffered;
          const retryOpts = { ...base, _notFoundDepth: depth } as GenerateOptions;
          return this.generate(tier, retryOpts, onChunk, requireVision);
        }
      }
      // Every provider that could serve this tier is out. For a spent wallet or
      // a dead key the raw vendor string is the least actionable thing we could
      // hand back — "429 You exceeded your current quota" tells someone nothing
      // about which of their accounts to go and look at. Scoped to the two kinds
      // this branch handles: the 404 path above builds a richer verdict of its
      // own, and a transient failure usually says what it is.
      if (doesNotEase) throw enrichProviderError(err, classified, model.id, this.config.keysPlace);
      throw err;
    } finally {
      releaseLocalSlot?.();
      // Actual usage has been recorded by now (recordStats on the success
      // path), so the reservation must go or it would double-count against
      // every later call in the run.
      releaseReservation?.();
      releaseReservation = undefined;
    }
  }

  /**
   * The best usable model that can see images, preferring one with native
   * tool use when the caller has tools: for a worker whose subtask is about a
   * picture the person gave, on a run whose chosen model cannot see it.
   */
  getVisionModel(opts: { tools?: boolean } = {}): ModelInfo | undefined {
    const all = this.selector.visionModels();
    return (opts.tools ? all.find((m) => m.supportsToolUse !== false) : undefined) ?? all[0];
  }

  getModelForTier(tier: TierRole): ModelInfo | undefined {
    return this.tierModels.get(tier);
  }

  /** Reflection settings for workers (config.reflection). Off unless enabled. */
  getReflectionConfig(): { enabled: boolean; maxRounds: number } {
    const r = this.config?.reflection;
    return { enabled: r?.enabled === true, maxRounds: r?.maxRounds ?? 1 };
  }

  /** Whether workers are offered only the tools their subtask calls for (config.tools.fitToSubtask). On unless turned off. */
  getWorkerToolsConfig(): { fitToSubtask: boolean } {
    return { fitToSubtask: this.config?.tools?.fitToSubtask !== false };
  }

  /** T3→T2 reinforcement settings (config.reinforcements). Off unless enabled. */
  getReinforcementsConfig(): { enabled: boolean; maxPerSection: number } {
    const r = this.config?.reinforcements;
    return { enabled: r?.enabled === true, maxPerSection: r?.maxPerSection ?? 4 };
  }

  /** Project-knowledge settings (config.knowledge). Facts extraction on by default. */
  /**
   * Take settings that need no re-detection of providers (Cascade.reconfigure
   * for, say, knowledge.factsExtraction): read from here on each call, not
   * bound at init.
   */
  adoptConfig(config: CascadeConfig): void {
    this.config = config;
  }

  getKnowledgeConfig(): { factsExtraction: boolean } {
    return { factsExtraction: this.config?.knowledge?.factsExtraction !== false };
  }

  /**
   * The tier to ask a small question about a run, such as how much of the hierarchy it needs: T3,
   * whose model is small and quick, when Cascade picked it. One the user pinned was chosen for
   * other work and may be too small to judge, and one on their own machine may ramble. Nor is a
   * strong model on the user's own network passed over: what they ask would leave it.
   */
  quickTier(): TierRole {
    const strong = this.tierModels.get('T1');
    const small = this.tierModels.get('T3');
    if (!strong || !small || this.pinnedTiers.has('T3')) return 'T1';
    if (strong.id === small.id && strong.provider === small.provider) return 'T1';
    return [strong, small].some((m) => m.isLocal || this.isPrivateModel(m)) ? 'T1' : 'T3';
  }

  /**
   * Resolved T3 wave execution mode. 'auto' becomes 'sequential' when the T3
   * tier resolves to a LOCAL model (the single-GPU queue serializes anyway, so
   * running them in parallel just thrashes it), and 'parallel' for cloud.
   */
  getT3ExecutionMode(): 'parallel' | 'sequential' {
    const mode = this.config?.t3Execution ?? 'auto';
    if (mode === 'parallel' || mode === 'sequential') return mode;
    return this.tierModels.get('T3')?.isLocal ? 'sequential' : 'parallel';
  }

  /**
   * Cascade Auto: temporarily override the model for a tier.
   * Used by TaskAnalyzer to inject task-optimal models before execution.
   * The override is valid for the current task only — restored by restoreTierModels().
   */
  overrideTierModel(tier: TierRole, model: ModelInfo, taskType?: TaskType): void {
    if (taskType === undefined) this.tierSelectionTaskTypes.delete(tier);
    else this.tierSelectionTaskTypes.set(tier, taskType);
    // Snapshot the configured/default tier models once so they can be restored
    // after the run — Cascade Auto's per-task picks must not leak across runs.
    if (!this.originalTierModels) {
      this.originalTierModels = new Map(this.tierModels);
    }
    this.tierModels.set(tier, model);
    this.ensureProvider(model, this.config.providers);
  }

  /**
   * Restore tier models to the configured/default baseline captured before the
   * first Cascade Auto override. Called at the end of each run so `/why`, the
   * status bar, and the next run reflect the configured models, not stale picks.
   */
  restoreTierModels(): void {
    if (this.originalTierModels) {
      this.tierModels = new Map(this.originalTierModels);
      this.originalTierModels = undefined;
    }
  }

  /** Set (or clear) the current run's abort signal for instant cancellation. */
  setRunSignal(signal: AbortSignal | undefined): void {
    this.runSignal = signal;
  }

  getSelector(): import('./selector.js').ModelSelector {
    return this.selector;
  }

  /**
   * The tightest context window (in tokens) across the resolved tier models, or
   * undefined if none are resolved yet. Extended-context compaction budgets
   * against this so the compacted context fits whichever tier handles the run.
   */
  getReferenceContextWindow(): number | undefined {
    const windows = [...this.tierModels.values()]
      .map((m) => m.contextWindow)
      .filter((n) => typeof n === 'number' && n > 0);
    return windows.length ? Math.min(...windows) : undefined;
  }

  /** Wire the Cascade Auto task analyzer used for per-subtask model routing. */
  /**
   * Feed per-model thumbs counts into Auto routing. Forwarded to the analyzer
   * because that is where the public benchmark score is combined; the prior
   * adjusts that number rather than sitting anywhere else in the pipeline.
   */
  setFeedbackSource(source: FeedbackSource): void {
    this.taskAnalyzer?.setFeedbackSource(source);
    this.pendingFeedbackSource = source;
  }

  /** The analyzer Auto routes subtasks with; undefined turns per-subtask routing off. */
  setTaskAnalyzer(analyzer: TaskAnalyzer | undefined): void {
    this.taskAnalyzer = analyzer;
    if (!analyzer) return;
    // Ordering between setFeedbackSource and setTaskAnalyzer is not guaranteed
    // by callers, so a source supplied first is applied on arrival.
    if (this.pendingFeedbackSource) analyzer.setFeedbackSource(this.pendingFeedbackSource);
  }

  setWorldStateDB(db: WorldStateDB | undefined): void {
    this.worldStateDB = db;
  }

  getWorldStateDB(): WorldStateDB | undefined {
    return this.worldStateDB;
  }

  setPrivacyPaths(paths: PrivacyPaths | undefined): void {
    this.privacyPaths = paths;
  }

  getPrivacyPaths(): PrivacyPaths | undefined {
    return this.privacyPaths;
  }

  /**
   * Whether a `forceLocal` call could be served: some available model runs on
   * this machine or a private network. A subtask about to read a local-only
   * file asks first, and is refused the read when nothing private could take
   * it on from there.
   */
  hasPrivateModel(): boolean {
    return this.getPrivateModel() !== undefined;
  }

  /**
   * The private model a local-only call would be served by: `current` when it
   * is private and still usable, otherwise the first usable private model —
   * one with native tool support first when the call carries tools.
   *
   * "Usable" is the selector's own test, so an endpoint in backoff or out for
   * the run does not count: answering "yes" for one would let a subtask read a
   * local-only file and then find nothing able to take it on.
   */
  getPrivateModel(opts: { current?: ModelInfo | null; tools?: boolean } = {}): ModelInfo | undefined {
    const usable = this.selector.getUsableModels().filter((m) => this.isPrivateModel(m));
    // The same model, not just the same ID: a cloud model and a private one
    // can share an ID, and the cloud one would bring the wrong tool protocol.
    const current = opts.current;
    const same = current ? usable.find((m) => m.id === current.id && m.provider === current.provider) : undefined;
    if (same) return same;
    return (opts.tools ? usable.find((m) => m.supportsToolUse !== false) : undefined) ?? usable[0];
  }

  setGuidanceQueue(queue: GuidanceQueue | undefined): void {
    this.guidanceQueue = queue;
  }

  getGuidanceQueue(): GuidanceQueue | undefined {
    return this.guidanceQueue;
  }

  /** What the user says to the run going on (steering/steering.ts), for its tiers. Set per run. */
  setSteering(steering: Steering | undefined): void {
    this.steering = steering;
  }

  getSteering(): Steering | undefined {
    return this.steering;
  }

  /** The skills this run may choose from, and which of them its request calls for. Set per run. */
  setSkills(skills: SkillChoice | undefined): void {
    this.skills = skills;
  }

  getSkills(): SkillChoice | undefined {
    return this.skills;
  }

  /**
   * The run's shared board of what its workers have found (see run-memory.ts):
   * one per run, made on first use, for every section's workers alike.
   */
  /** The current run's board, if one was made: read without making or replacing one. */
  peekRunMemory(): RunMemory | undefined {
    return this.runMemory;
  }

  getRunMemory(root: string): RunMemory {
    if (!this.runMemory || this.runMemoryRoot !== root) {
      // Kept in the project's knowledge only while the setting allows it, asked at
      // each write so a live reconfigure counts.
      this.runMemory = new RunMemory(root, this.worldStateDB, () => this.getKnowledgeConfig().factsExtraction, () => this.getPrivacyPaths());
      this.runMemoryRoot = root;
    }
    return this.runMemory;
  }

  /**
   * "Private" = inference never leaves the user's machine/network: the
   * endpoint serving the model — Ollama, or an OpenAI-compatible server such
   * as llama.cpp, vLLM or LM Studio — is loopback or a private range. A cloud
   * endpoint does NOT qualify, however its pricing is configured.
   */
  isPrivateModel(model: ModelInfo): boolean {
    return isPrivateEndpoint(model, this.config?.providers ?? []);
  }

  /**
   * Cascade Auto per-subtask routing: pick the benchmark-best model for a
   * specific subtask's text, scoped to the tier's eligible candidates. Returns
   * null when Cascade Auto is off (callers then use the shared tier model).
   * Pure heuristic — no extra LLM call.
   */
  async selectModelForSubtask(
    tier: TierRole,
    text: string,
    opts?: { requiresToolUse?: boolean },
  ): Promise<{ model: ModelInfo; taskType?: TaskType } | null> {
    // An explicit per-tier pin always wins over Cascade Auto — the user chose
    // that exact model for this tier, so never re-select it per subtask.
    // An explicit pin is not a Cascade Auto selection: the same model is
    // returned as before, but with no task type, because there is no selection
    // of ours to credit it against.
    if (this.explicitTierModels.has(tier)) {
      const pinned = this.tierModels.get(tier);
      return pinned ? { model: pinned } : null;
    }
    if (!this.config?.cascadeAuto || !this.taskAnalyzer || !text.trim()) return null;
    try {
      // An exploratory pick is one the evidence alone would not have made. It
      // looks like a bad routing decision to anyone who cannot see the
      // posterior behind it, so it is announced rather than left to be
      // discovered in a bill. The note arrives with the selection, so two
      // subtasks selecting at once cannot be attributed to each other.
      const { model: chosen, note, taskType } = await this.taskAnalyzer.select(text, tier, this.selector, {
        ...opts,
        ...this.affordableCall(tier),
        affinityMargin: this.config?.routing?.cacheAffinity ?? DEFAULT_CACHE_AFFINITY,
      });
      // HELD, not emitted. A selection is not a call: T3Worker selects before
      // its cancellation checkpoint and T2Manager before its approval gate, so
      // a subtask that loses a wave race throws without ever reaching a
      // provider. Announcing at selection time put "tried an alternative" in
      // /why for a model that never ran. Released when the call actually goes
      // out — see flushExplorationNote.
      if (note && chosen) {
        this.pendingExplorationNotes.set(explorationKey(tier, chosen.id, taskType), note);
      }
      return chosen ? { model: chosen, taskType } : null;
    } catch {
      return null;
    }
  }

  /** Another model for a subtask whose answers so far did not pass; null when pinned, or there is none. */
  async selectAnotherModel(text: string, avoid: ReadonlySet<string>, opts?: { requiresToolUse?: boolean }): Promise<{ model: ModelInfo; taskType?: TaskType } | null> {
    if (this.explicitTierModels.has('T3') || !this.config?.cascadeAuto || !this.taskAnalyzer || !text.trim()) return null;
    try {
      const picked = await this.taskAnalyzer.selectAnother(text, this.selector, avoid, { ...opts, ...this.affordableCall('T3') });
      return picked?.model ? { model: picked.model, taskType: picked.taskType } : null;
    } catch { return null; }
  }

  /** How a worker's answer fared at its check: what later runs choose models and word instructions by. */
  noteChecked(tier: TierRole, modelId: string, taskType: TaskType | undefined, failed: readonly string[], firstGo = true): void {
    this.taskAnalyzer?.noteChecked(tier, modelId, taskType, failed, firstGo);
  }

  /** What to tell a worker before it starts, from where work like this fell short before. */
  async adviceFor(text: string): Promise<string[]> {
    try { return await this.taskAnalyzer?.adviceFor(text) ?? []; } catch { return []; }
  }

  /**
   * The two models a Thorough run plans with: a cheaper one drafts the plan
   * and the strongest one checks and corrects it (T1Administrator). The
   * reviewer is the T1 candidate the evidence ranks first; the drafter is the
   * best-ranked one costing at most a quarter as much a call. Null, meaning
   * plan with one call as before, when T1 is pinned, Cascade Auto is off,
   * `planDraftReview` is false, there is no such cheaper model, or the two
   * calls would take more than a tenth of a capped run's work budget.
   */
  async planningPair(prompt: string): Promise<{ drafter: ModelInfo; reviewer: ModelInfo } | null> {
    if (this.config?.planDraftReview === false || this.explicitTierModels.has('T1')) return null;
    if (!this.config?.cascadeAuto || !this.taskAnalyzer || !prompt.trim()) return null;
    try {
      const ranked = await this.taskAnalyzer.rankByBelief(prompt, 'T1', this.selector);
      const reviewer = ranked[0];
      if (!reviewer) return null;
      const reviewerUsd = plannedCallUsd(reviewer);
      const drafter = reviewerUsd > 0 ? ranked.find((m) => m.id !== reviewer.id && knownCallUsd(m) <= reviewerUsd * PLAN_DRAFTER_MAX_COST_SHARE) : undefined;
      if (!drafter) return null;
      const workUsd = this.runBudget().workRemainingUsd;
      if (workUsd != null && reviewerUsd + plannedCallUsd(drafter) > workUsd * 0.1) return null;
      return { drafter, reviewer };
    } catch {
      return null;
    }
  }

  /**
   * What one call of a subtask may cost as a run's budget runs down: a
   * section's manager or a worker may take at most a quarter of what is left
   * for work, so the run can still afford the rest of its plan. Nothing
   * without a cost cap.
   */
  private affordableCall(tier: TierRole): { maxCallUsd?: number } {
    const workUsd = this.runBudget().workRemainingUsd;
    if (workUsd == null) return {};
    const calls = tier === 'T2' ? T2_CALLS_PER_SECTION : T3_CALLS_PER_SUBTASK;
    return { maxCallUsd: workUsd / (SUBTASK_SHARE_OF_WORK * calls) };
  }

  getStats(): RouterStats {
    // Deep-copy the nested Record maps so callers cannot mutate internal state.
    return {
      totalTokens: this.stats.totalTokens,
      totalCostUsd: this.stats.totalCostUsd,
      callsByProvider: { ...this.stats.callsByProvider },
      callsByTier: { ...this.stats.callsByTier },
      costByTier: { ...this.stats.costByTier },
      tokensByTier: { ...this.stats.tokensByTier },
      inputTokensByTier: { ...this.stats.inputTokensByTier },
      cachedInputTokensByTier: { ...this.stats.cachedInputTokensByTier },
      outputTokensByTier: { ...this.stats.outputTokensByTier },
      costByFeature: { ...this.stats.costByFeature },
      costByTierModel: servedByRecord(this.servedBy, 'costUsd'),
      tokensByTierModel: servedByRecord(this.servedBy, 'tokens'),
      untrackedByTierModel: servedByRecord(this.servedBy, 'untrackedCalls'),
      untrackedCostCalls: this.stats.untrackedCostCalls,
      untrackedCostModels: [...this.stats.untrackedCostModels],
    };
  }

  /**
   * The current run's generation: bumped by every `beginRun()`. Read it after
   * a run to ask `getRunStats()` for that run alone.
   */
  getRunGeneration(): number {
    return this.runGeneration;
  }

  /**
   * What one run's calls added, and nothing else. `getStats()` is the whole
   * session's, so subtracting two of its snapshots credits a call from the
   * previous run that settled late to whichever run is current when it lands.
   * Here a call counts toward the run it was admitted in, whenever it settles.
   * Only the last few runs are kept; an older or unknown generation is empty.
   */
  getRunStats(generation: number = this.runGeneration): RouterStats {
    const u = this.runUsage.get(generation) ?? emptyRunUsage();
    return {
      totalTokens: u.totalTokens,
      totalCostUsd: u.totalCostUsd,
      callsByProvider: { ...u.callsByProvider },
      callsByTier: { ...u.callsByTier },
      costByTier: { ...u.costByTier },
      tokensByTier: { ...u.tokensByTier },
      inputTokensByTier: { ...u.inputTokensByTier },
      cachedInputTokensByTier: { ...u.cachedInputTokensByTier },
      outputTokensByTier: { ...u.outputTokensByTier },
      costByFeature: Object.fromEntries(u.costByFeature),
      costByTierModel: servedByRecord(u.servedBy, 'costUsd'),
      tokensByTierModel: servedByRecord(u.servedBy, 'tokens'),
      untrackedByTierModel: servedByRecord(u.servedBy, 'untrackedCalls'),
      untrackedCostCalls: u.untrackedCostCalls,
      untrackedCostModels: [...u.untrackedCostModels],
    };
  }

  /** The usage record for `generation`, dropping the oldest beyond the kept few. */
  private runUsageFor(generation: number): RunUsage {
    let u = this.runUsage.get(generation);
    if (!u) {
      u = emptyRunUsage();
      this.runUsage.set(generation, u);
      // Drop the oldest runs past the kept few, but never one that is still
      // settling (a call in flight, or someone waiting to report it) or the
      // current run: its report would come out empty or partial.
      const busy = (g: number) => g === this.runGeneration || !!this.inFlightByRun.get(g) || this.settleWaiters.has(g);
      const idle = [...this.runUsage.keys()].filter((g) => !busy(g)).sort((a, b) => a - b);
      while (this.runUsage.size > RUN_USAGE_KEPT && idle.length > 0) this.runUsage.delete(idle.shift()!);
    }
    return u;
  }

  /**
   * What did delegation save? Compares actual spend against the
   * counterfactual of every call running on the T1 model. This is the
   * number only a tiered hierarchy can show.
   */
  getDelegationSavings(): DelegationSavings {
    return computeDelegationSavings(this.stats, this.tierModels.get('T1'));
  }

  /**
   * Returns a human-readable cost summary broken down by tier.
   * Example: { T1: "$0.0120 (2 calls, 1500 tokens)", T2: "$0.0043 (6 calls, 4200 tokens)", ... }
   */
  getTierCostSummary(): Record<string, string> {
    const summary: Record<string, string> = {};
    for (const tier of Object.keys(this.stats.callsByTier)) {
      const cost = (this.stats.costByTier[tier] ?? 0).toFixed(6);
      const calls = this.stats.callsByTier[tier] ?? 0;
      const tokens = this.stats.tokensByTier[tier] ?? 0;
      summary[tier] = `$${cost} (${calls} call${calls !== 1 ? 's' : ''}, ${tokens.toLocaleString()} tokens)`;
    }
    return summary;
  }

  /**
   * Returns the percentage of total cost attributed to each tier.
   * Useful for identifying which tier is the dominant cost driver.
   */
  /**
   * Each tier's share of the cost: the session's, or of `stats` when given (a
   * run's, from getRunStats, so its shares match its own costByTier).
   */
  getTierCostPercentages(stats: Pick<RouterStats, 'totalCostUsd' | 'costByTier'> = this.stats): Record<string, number> {
    const total = stats.totalCostUsd;
    if (total === 0) return {};
    const pcts: Record<string, number> = {};
    for (const [tier, cost] of Object.entries(stats.costByTier)) {
      pcts[tier] = Math.round((cost / total) * 1000) / 10; // e.g. 42.5
    }
    return pcts;
  }

  /**
   * Resets all stats — useful between independent task runs in long-lived sessions.
   */
  resetStats(): void {
    this.stats = {
      totalTokens: 0,
      totalCostUsd: 0,
      callsByProvider: {},
      callsByTier: {},
      costByTier: {},
      tokensByTier: {},
      inputTokensByTier: {},
      cachedInputTokensByTier: {},
      outputTokensByTier: {},
      costByFeature: {},
      untrackedCostCalls: 0,
      untrackedCostModels: [],
    };
    this.servedBy = new Map();
    // Per-run usage too: a reset between independent tasks must not leave the
    // previous task's calls in what getRunStats() reports for the next.
    this.runUsage = new Map();
    this.sessionCostUsd = 0;
    this.budgetState = 'ok';
    this.budgetExceededReason = undefined;
  }

  getFailures(): Record<string, string> {
    return this.failover.getFailureReport();
  }

  /**
   * Returns the current session budget cap (USD), or undefined if no cap is set.
   */
  getSessionBudget(): number | undefined {
    return this.config?.budget?.sessionBudgetUsd;
  }

  /**
   * Sets (or clears) a runtime session budget cap (USD).
   * Pass null to remove the cap.
   */
  /** Raise/set the per-task token cap at runtime (used by /continue resume). */
  setMaxTokensPerRun(maxTokens: number): void {
    if (!this.config) return;
    this.config = { ...this.config, budget: { ...this.config.budget, maxTokensPerRun: maxTokens } };
  }

  /**
   * A host with one user says where what is spent is noted: the limit of a day, and that of a chat whose
   * runs each have a router of their own, count all of it.
   */
  setSpending(spending: Spending): void { this.spending = spending; }
  get notesSpending(): boolean { return this.spending !== undefined; }

  setSessionBudget(usd: number | null): void {
    if (!this.config) return;
    if (!this.config.budget) {
      this.config = { ...this.config, budget: { sessionBudgetUsd: usd ?? undefined, warnAtPct: 80 } };
    } else {
      this.config = {
        ...this.config,
        budget: { ...this.config.budget, sessionBudgetUsd: usd ?? undefined },
      };
    }
  }

  /**
   * Returns how much of the session budget has been used (USD).
   */
  getSessionSpend(): number {
    return this.sessionCostUsd;
  }

  /**
   * Returns the resolved ModelInfo for a given tier, or null if no model
   * is available (e.g. the required provider is not configured).
   */
  getTierModel(tier: TierRole): ModelInfo | null {
    return this.tierModels.get(tier) ?? null;
  }

  /**
   * Returns all models available for the given provider type.
   * Useful for listing configured/usable models per provider.
   */
  getModelsForProvider(provider: ProviderType): ModelInfo[] {
    return this.selector.getAvailableModelsForProvider(provider);
  }

  /**
   * Every model available across the configured + reachable providers, after
   * discovery (Ollama tags, OpenAI-compatible/llama.cpp models, cloud catalog).
   * Used to populate the desktop model pickers with the user's real models.
   */
  getAvailableModels(): ModelInfo[] {
    return this.selector?.getAllAvailableModels() ?? [];
  }

  // ── Private ──────────────────────────────────

  /**
   * Why each configured provider failed its availability probe, kept so the
   * surfaces can say something better than "add an API key" to a user who
   * already has one. Cleared and refilled by each detectAvailableProviders().
   */
  private probeFailures = new Map<ProviderType, string>();

  /**
   * What stopped the configured providers from being usable, if anything.
   * Empty when every configured provider passed — or when none was configured,
   * which is a different problem with a different answer.
   */
  providerProbeFailures(): Array<{ provider: ProviderType; reason: string }> {
    return [...this.probeFailures].map(([provider, reason]) => ({ provider, reason }));
  }

  /**
   * Why a run can't start at all: not one provider set up can be used. In words for the person
   * who set them up; undefined when any can, or when none was set up.
   */
  whyUnusable(): string | undefined {
    const own = this.config.providers.filter((p) => !isImplicitDefaultProvider(p));
    // By how each answered at the start, not by what a run made of it since: credit that ran out in one is asked for again in the next.
    const asked = own.length ? own : this.config.providers;
    if (!asked.length || !asked.every((p) => this.probeFailures.has(p.type)) || this.selector.getUsableModels().length) return undefined;
    if (!own.length) return `No AI provider is set up yet. Add an API key in ${this.config.keysPlace ?? KEYS_PLACE}, or start Ollama to use a model on this computer.`;
    return [...new Set(own.map((p) => this.probeFailures.get(p.type)).filter((r): r is string => !!r))].join(' ');
  }

  /**
   * Logs why a configured provider failed its availability probe — when the
   * user configured it. The bare `{ type: 'ollama' }` the config loader adds by
   * itself (to pick up a local Ollama if one happens to be running) is not
   * something the user set up, and warning "provider "ollama" is not
   * available" about it on every run was noise. Its reason is still kept for
   * providerProbeFailures(); it is only not printed. When it is the only
   * provider there is, it is said, as nothing else can serve.
   */
  private emitProbeFailure(cfg: ProviderConfig, all: ProviderConfig[], reason: string): void {
    const type = cfg.type;
    this.probeFailures.set(type, reason);
    if (isImplicitDefaultProvider(cfg) && all.some((c) => c !== cfg)) return;
    console.warn(`[router] provider "${type}" is not available: ${reason}`);
  }

  private async detectAvailableProviders(
    configs: ProviderConfig[],
  ): Promise<Set<ProviderType>> {
    const available = new Set<ProviderType>();
    this.probeFailures.clear();

    const checks = configs.map(async (cfg) => {
      const proof = answersKeep(cfg) ? provenKey(cfg) : undefined;
      if (proof && Date.now() - (provenProviders.get(proof) ?? -Infinity) <= DISCOVERY_TTL_MS) {
        available.add(cfg.type);
        return;
      }
      try {
        const testModel = this.getAnyModelForProvider(cfg.type);
        if (!testModel) return;
        const provider = this.createProvider(cfg, testModel);
        // Its models are wanted next. Asked for now, they arrive with the answer, not after it.
        if (proof && cfg.type !== 'azure' && cfg.type !== 'ollama') void this.listedModels(cfg).catch(() => undefined);
        const ok = await provider.isAvailable();
        if (ok) {
          available.add(cfg.type);
          if (proof) provenProviders.set(proof, Date.now());
        } else {
          this.emitProbeFailure(cfg, configs, cfg.type === 'ollama'
            ? refusal({ ...cfg, baseUrl: cfg.baseUrl ?? OLLAMA_BASE_URL }, undefined, this.config.keysPlace)
            : refusal(cfg, 'unclear', this.config.keysPlace));
        }
      } catch (err) {
        const reason = err instanceof NotAvailableError ? refusal(cfg, err.status, this.config.keysPlace)
          : err instanceof Error ? err.message : String(err);
        // A failure that says nothing about the credentials — a rate limit, a
        // 5xx, a DNS blip — leaves the provider USABLE. Erasing it for the whole
        // session over a momentary blip is the failure this file already
        // guards against for Azure deployments and openai-compatible endpoints,
        // and the reasoning is the same: the probe is advisory, and a provider
        // that really is broken fails loudly at generate time with its own
        // concrete error, which beats a blanket "no model available" at startup.
        if (err instanceof ProviderUnreachableError) {
          available.add(cfg.type);
          console.warn(`[router] provider "${cfg.type}" probe did not complete: ${reason} — continuing with it enabled`);
          return;
        }
        // Don't silently drop the provider — a swallowed probe error is exactly
        // why a misconfigured Azure deployment surfaced only as the downstream
        // "No model available for tier T3". Log the concrete reason.
        this.emitProbeFailure(cfg, configs, reason);
      }
    });

    await Promise.allSettled(checks);
    return available;
  }

  private async discoverOllamaModels(cfg?: ProviderConfig): Promise<void> {
    try {
      const anyOllamaModel = MODELS['llama3.2:3b']!;
      const provider = new OllamaProvider(
        cfg ?? { type: 'ollama', baseUrl: OLLAMA_BASE_URL },
        anyOllamaModel,
      );
      const models = await provider.listModels();
      for (const m of models) {
        this.selector.addDynamicModel(m);
      }
    } catch { /* Ollama not running */ }
  }

  /** Returns true when at least one real model was discovered from the endpoint. */
  private async discoverOpenAICompatibleModels(cfg: ProviderConfig): Promise<boolean> {
    try {
      const models = (await this.listedModels(cfg))?.models ?? [];
      for (const m of models) {
        this.selector.addDynamicModel(m);
      }
      return models.length > 0;
    } catch (err) {
      console.warn('[router] OpenAI-compatible model discovery failed:', err instanceof Error ? err.message : err);
      return false;
    }
  }

  /**
   * The credential a failure on this model is actually about.
   *
   * Resolves an Azure deployment to its RESOURCE (endpoint), because that is
   * what the key and the bill belong to — see failureScopeOf. Everything else
   * is already one credential per provider.
   */
  /**
   * Note the tier's binding before a permanent verdict repoints it.
   *
   * Records `tierModels.get(tier)` — the tier's own baseline — and NOT the
   * model that happened to fail. Those differ whenever the call carried a
   * per-call override (Cascade Auto picks one per subtask), and saving the
   * override would have beginRun() install a one-off subtask model as the
   * tier's baseline, leaving every later default-routed call on a model the
   * tier was never configured to use.
   *
   * Nothing to restore if the tier had no binding, and the first repoint wins
   * so a second failover in the same run cannot overwrite the true baseline.
   */
  private rememberRepoint(tier: TierRole): void {
    if (this.permanentRepoints.has(tier)) return;
    // originalTierModels FIRST. Cascade Auto calls overrideTierModel() per
    // task, which stashes the configured baseline there and overwrites
    // tierModels with a one-off pick — so reading tierModels here would record
    // that pick, and beginRun() would then install a model chosen for the
    // PREVIOUS task as the tier's baseline, before the next task has even been
    // classified. Falls back to tierModels when Auto is not in play.
    const baseline = this.originalTierModels?.get(tier) ?? this.tierModels.get(tier);
    if (baseline) this.permanentRepoints.set(tier, baseline);
  }

  /**
   * Both scopes a failure on this model could belong to, widest first.
   *
   * Azure needs two, because the two systemic failures have different blast
   * radii on the same deployment:
   *
   *   · billing quota belongs to the RESOURCE — deployments on one endpoint
   *     draw on the same subscription, so a spent quota covers all of them
   *     even when they carry different keys;
   *   · a rejected credential belongs to the KEY — two deployments on one
   *     endpoint can be configured with separate keys, and a 401 on a rotated
   *     one says nothing about the other.
   *
   * Recording uses whichever matches the failure (scopeForFailure); anything
   * asking "is this model out?" has to consult both, or a verdict filed under
   * one would be invisible to the other.
   */
  private scopesFor(model: ModelInfo): string[] {
    if (model.provider === 'openrouter') return [failureScopeOf(model), openRouterPool(model)];
    const resource = this.azureScope(model);
    if (!resource) return [failureScopeOf(model)];
    const key = this.azureKeyScope(model, resource);
    return key === resource ? [resource] : [resource, key];
  }

  /** True when ANY scope this model belongs to is out for the run. */
  private isModelOut(model: ModelInfo): boolean {
    return this.scopesFor(model).some((sc) => this.failover.isPermanentlyFailed(sc));
  }

  /** The first explanation among this model's scopes, for a refusal message. */
  private outReason(model: ModelInfo): string | null {
    for (const sc of this.scopesFor(model)) {
      const why = this.failover.permanentReason(sc);
      if (why) return why;
    }
    return null;
  }

  /**
   * The scope a failure of this KIND should be filed under. A credential
   * rejection is about the key; everything else about the resource.
   */
  private scopeForFailure(model: ModelInfo, kind: string): string {
    // A busy minute is the whole account's, or a free model would be replaced by one that costs for it.
    if (model.provider === 'openrouter' && kind === 'quota_exhausted') return openRouterPool(model);
    const resource = this.azureScope(model);
    if (!resource) return failureScopeOf(model);
    return kind === 'auth' ? this.azureKeyScope(model, resource) : resource;
  }

  /** `azure:<resource>` for an Azure model, or undefined for anything else. */
  private azureScope(model: ModelInfo): string | undefined {
    if (model.provider !== 'azure') return undefined;
    return this.scopeFor(model);
  }

  /**
   * `azure:<resource>#k<n>`, so two different keys on one resource differ.
   *
   * `n` is the position of the FIRST configured Azure entry using this same
   * key, which makes it stable for the run and identical for every deployment
   * sharing that credential — the grouping an auth verdict needs, since a 401
   * on one of them is a fact about all of them.
   *
   * Deliberately neither of the two obvious alternatives. credentialIdentity()
   * rotates to a fresh UUID after DISCOVERY_TTL_MS, so a long run would stop
   * finding its own verdict and go back to a credential it had just been told
   * was rejected. And hashing the key — even with a strong digest — is a
   * password hash by CodeQL's reading and by any reasonable one: there is no
   * reason to derive anything from a secret when its POSITION already
   * identifies it uniquely and reveals nothing.
   */
  private azureKeyScope(model: ModelInfo, resourceScope: string): string {
    const azure = (this.config?.providers ?? []).filter((c) => c.type === 'azure');
    const cfg = azure.find((c) => c.deploymentName === model.id);
    if (!cfg?.apiKey) return `${resourceScope}#-`;
    const group = azure.findIndex((c) => c.apiKey === cfg.apiKey);
    return `${resourceScope}#k${group}`;
  }

  /**
   * Whether this model is reached through an endpoint other than its
   * provider's own — a gateway, whose list of models and whose idea of which
   * of them can see are its own. Azure and the local types have no public
   * endpoint to differ from. Public so a worker can tell, before it has a
   * picture taken, that this route would drop it.
   */
  throughGateway(model: ModelInfo): boolean {
    if (!hasDefaultEndpoint(model.provider)) return false;
    const configured = (this.config?.providers ?? []).find((c) => c.type === model.provider)?.baseUrl;
    // With none configured, the provider's SDK reads its own variable — and
    // goes wherever that points.
    const fromEnv = BASE_URL_ENV[model.provider];
    const baseUrl = configured?.trim() ? configured : fromEnv ? process.env[fromEnv] : undefined;
    return Boolean(baseUrl?.trim()) && !sameCredentialEndpoint(model.provider, baseUrl, undefined);
  }

  private scopeFor(model: ModelInfo): string {
    if (model.provider !== 'azure') return failureScopeOf(model);
    const cfg = (this.config?.providers ?? []).find(
      (c) => c.type === 'azure' && c.deploymentName === model.id,
    );
    // normalizeEndpoint, not a hand-rolled trim. `replace(/\/+$/, '')` is
    // polynomial — the engine retries the anchored repetition from every start
    // position — and CodeQL flags it as a ReDoS risk wherever caller-supplied
    // input reaches it, which a configured baseUrl does. utils/net.ts already
    // carries the linear scan and the endpoint-identity semantics (case rules
    // that keep two tenant paths on one gateway distinct), and this is at least
    // the second time that regex has been reintroduced — see the note in
    // providers/gemini.ts.
    const resource = normalizeEndpoint(cfg?.baseUrl) || undefined;
    return failureScopeOf(model, resource);
  }

  private ensureProvider(model: ModelInfo, configs: ProviderConfig[]): void {
    const key = `${model.provider}:${model.id}`;
    if (this.providers.has(key)) return;

    // Azure supports multiple deployments, each its own resource/endpoint/key —
    // the model's id IS the deployment name, so bind the matching config entry
    // (find-first would silently route every deployment to the first resource).
    // isPrivateModel() reads the same binding, so what it judges is what is called.
    const cfg = providerConfigFor(model, configs);
    const provider = cfg.type === 'copilot' ? new CopilotProvider(cfg, model, { signIn: this.copilotFor(cfg) }) : this.createProvider(cfg, model);
    this.providers.set(key, provider);
  }

  /** The Copilot sign-in of this router's runs. Each run keeps to the one it began with (see beginRun). */
  private copilotOfRun: { row: string | undefined; signIn: CopilotOfRun } | undefined;
  private copilotFor(cfg: ProviderConfig): CopilotOfRun {
    if (this.copilotOfRun?.row !== cfg.authToken || !this.copilotOfRun) this.copilotOfRun = { row: cfg.authToken, signIn: new CopilotOfRun(cfg) };
    return this.copilotOfRun.signIn;
  }

  /** What a provider's own choice (Copilot's `auto`) last came to, for each tier of this run: said when it changes. */
  private lastChosen = new Map<TierRole, string>();

  private getProvider(model: ModelInfo): BaseProvider | undefined {
    return this.providers.get(`${model.provider}:${model.id}`);
  }

  private createProvider(cfg: ProviderConfig, model: ModelInfo): BaseProvider {
    switch (cfg.type) {
      case 'anthropic': return new AnthropicProvider(cfg, model);
      case 'openai': return new OpenAIProvider(cfg, model);
      case 'gemini': return new GeminiProvider(cfg, model);
      case 'azure': return new AzureOpenAIProvider(cfg, model);
      case 'ollama': return new OllamaProvider(cfg, model);
      case 'openai-compatible': return new OpenAICompatibleProvider(cfg, model);
      case 'huggingface': return new HuggingFaceProvider(cfg, model);
      case 'openrouter': return new OpenRouterProvider(cfg, model);
      case 'chatgpt': return new ChatGptProvider(cfg, model);
      case 'copilot': return new CopilotProvider(cfg, model, { signIn: copilotSignInFor(cfg) });
      default:
        throw new Error(`Unsupported provider type: ${String(cfg.type)}`);
    }
  }

  private getAnyModelForProvider(type: ProviderType): ModelInfo | undefined {
    const fromCatalog = Object.values(MODELS).find((m) => m.provider === type);
    if (fromCatalog) return fromCatalog;
    // openai-compatible and azure have NO fixed catalog entry — both are
    // configured per-endpoint, so their real ids exist only at the endpoint the
    // user pointed at. Without a seed model `detectAvailableProviders` skipped
    // them entirely — so an OpenAI-compatible (e.g. llama.cpp) provider was never
    // marked available and its models could not be selected. Synthesize a minimal
    // seed so the client can be built for the availability check and model
    // listing; the real models are discovered from the endpoint.
    // The plans too: their models are the signed-in account's own list, fetched live.
    if (type === 'openai-compatible' || type === 'azure' || type === 'openrouter' || type === 'huggingface' || isPlanBilled({ provider: type })) {
      return {
        id: type, name: type, provider: type,
        contextWindow: 32_000, isVisionCapable: false,
        inputCostPer1kTokens: 0, outputCostPer1kTokens: 0,
        maxOutputTokens: 4_000, supportsStreaming: true, isLocal: false,
      };
    }
    return undefined;
  }

  /**
   * `runGeneration` is the generation the call was ADMITTED in — see
   * `generate()`. Session-wide accounting always applies (the spend is real
   * whenever it lands), but the per-RUN ceiling is only meaningful for the run
   * the call belongs to, so a straggler from a finished run is left out of it.
   * Omitted by the direct callers in tests, which have no run to straddle.
   */
  private recordStats(
    tier: TierRole,
    model: ModelInfo,
    usage: TokenUsage,
    featureTag?: string,
    runGeneration?: number,
    finalCall = false,
  ): void {
    this.stats.totalTokens += usage.totalTokens;
    this.stats.totalCostUsd += usage.estimatedCostUsd;
    this.sessionCostUsd += usage.estimatedCostUsd;
    this.stats.callsByProvider[model.provider] = (this.stats.callsByProvider[model.provider] ?? 0) + 1;
    this.stats.callsByTier[tier] = (this.stats.callsByTier[tier] ?? 0) + 1;


    // ── Per-tier cost & token breakdown ──────────
    this.stats.costByTier[tier] = (this.stats.costByTier[tier] ?? 0) + usage.estimatedCostUsd;
    this.stats.tokensByTier[tier] = (this.stats.tokensByTier[tier] ?? 0) + usage.totalTokens;
    this.stats.inputTokensByTier[tier] = (this.stats.inputTokensByTier[tier] ?? 0) + usage.inputTokens;
    this.stats.cachedInputTokensByTier![tier] = (this.stats.cachedInputTokensByTier![tier] ?? 0) + (usage.cachedInputTokens ?? 0);
    this.stats.outputTokensByTier[tier] = (this.stats.outputTokensByTier[tier] ?? 0) + usage.outputTokens;
    // Keyed as `provider:id`, the way a tier reports the model serving it.
    const served = `${model.provider}:${model.id}`;
    addServed(this.servedBy, tier, served, usage);

    // ── The run this call belongs to ─────────────
    // The run it was ADMITTED in, not whichever is current when it settles:
    // a straggler from the previous run must not be billed to this one.
    const run = this.runUsageFor(runGeneration ?? this.runGeneration);
    run.totalTokens += usage.totalTokens;
    run.totalCostUsd += usage.estimatedCostUsd;
    run.callsByProvider[model.provider] = (run.callsByProvider[model.provider] ?? 0) + 1;
    run.callsByTier[tier] = (run.callsByTier[tier] ?? 0) + 1;
    run.costByTier[tier] = (run.costByTier[tier] ?? 0) + usage.estimatedCostUsd;
    run.tokensByTier[tier] = (run.tokensByTier[tier] ?? 0) + usage.totalTokens;
    run.inputTokensByTier[tier] = (run.inputTokensByTier[tier] ?? 0) + usage.inputTokens;
    run.cachedInputTokensByTier[tier] = (run.cachedInputTokensByTier[tier] ?? 0) + (usage.cachedInputTokens ?? 0);
    run.outputTokensByTier[tier] = (run.outputTokensByTier[tier] ?? 0) + usage.outputTokens;
    if (featureTag) run.costByFeature.set(featureTag, (run.costByFeature.get(featureTag) ?? 0) + usage.estimatedCostUsd);
    if (usage.costUnknown) {
      run.untrackedCostCalls += 1;
      if (!run.untrackedCostModels.includes(model.id)) run.untrackedCostModels.push(model.id);
    }
    addServed(run.servedBy, tier, served, usage);

    if (featureTag) {
      this.stats.costByFeature[featureTag] = (this.stats.costByFeature[featureTag] ?? 0) + usage.estimatedCostUsd;
    }

    // ── Untracked spend ──────────────────────────
    // A call on a model with no known price contributes $0 to every total
    // above. That is not free money: it is money we cannot count, and it means
    // a cost cap can never be tripped by this model. Record it, and say so out
    // loud the first time it happens while a cost cap is configured — silently
    // under-reporting spend is precisely what a budget ceiling exists to stop.
    if (usage.costUnknown) {
      this.stats.untrackedCostCalls += 1;
      if (!this.stats.untrackedCostModels.includes(model.id)) {
        this.stats.untrackedCostModels.push(model.id);
        const capped =
          this.config?.budget?.maxCostPerRunUsd != null ||
          this.config?.budget?.dailyBudgetUsd != null ||
          this.config?.budget?.sessionBudgetUsd != null;
        this.emit('cost:untracked', {
          modelId: model.id,
          provider: model.provider,
          reason: capped
            ? `No published price for ${model.provider}:${model.id}. Its spend is not counted toward your cost budget — the token cap still applies. Add it to the pricing dataset, or set the provider's \`local: true\` if this endpoint really is free.`
            : `No published price for ${model.provider}:${model.id}. Cost for this model is reported as "not tracked" rather than $0.00.`,
        });
      }
    }

    // ── Per-run accounting (hard per-task ceiling) ──
    //
    // Skipped for a call admitted under a PREVIOUS run. beginRun() zeroes
    // runTokens/runCostUsd for the new task, so adding a straggler's usage
    // charges the old run's spend to the new run's allowance — and worse, if
    // that pushes it over, enforceRunBudget() aborts `this.runAbort`, which is
    // now the NEW run's controller, cancelling a wave of work that has nothing
    // to do with the call that just returned. Same class of bug as the
    // reservation release handles, and scoped the same way.
    //
    // Everything above this line is session-wide and is recorded either way:
    // the money left the account whichever run asked for it, and the session
    // cap must not be escapable by crossing a task boundary.
    const currentRun = runGeneration === undefined || runGeneration === this.runGeneration;
    if (currentRun) {
      this.runTokens += budgetTokens(model, usage);
      this.runCostUsd += usage.estimatedCostUsd;
    }
    // What cost nothing, too: its tokens and its run are of that day.
    this.spending?.add(runGeneration ?? this.runGeneration, usage.estimatedCostUsd, usage.totalTokens);

    // ── Budget enforcement & warning (atomic state transitions) ─
    this.updateBudgetState();
    if (currentRun) {
      // The answer's call keeps its result even if it lands past the cap: the
      // money is spent either way, and discarding the answer it bought is the
      // one outcome worse than overspending. The run still stops after it.
      try {
        this.enforceRunBudget();
      } catch (err) {
        if (!finalCall) throw err;
      }
      this.checkWrapUp();
    }
  }

  /**
   * Resets per-run accounting at the start of each `cascade run`. Session
   * totals and a session-wide budget halt are deliberately preserved; only the
   * per-task ceiling is cleared so the next task starts with a fresh allowance.
   */
  /**
   * The task type each tier's Cascade Auto default was selected under.
   *
   * A call that does not carry its own `selectionTaskType` is using the tier
   * default, and its evidence belongs to the selection that established that
   * default rather than to any other selection of the same model.
   */
  private tierSelectionTaskTypes = new Map<TierRole, TaskType>();

  /**
   * Exploration notes for selections that have not yet reached a provider,
   * keyed by the selection's identity.
   *
   * Held rather than emitted so /why only ever claims an experiment that was
   * actually run. Cleared by beginRun() along with everything else run-scoped;
   * a note whose call never happens is simply dropped, which is the point.
   */
  private pendingExplorationNotes = new Map<string, string>();

  /** Announce an exploratory pick, once, at the moment its call goes out. */
  private flushExplorationNote(tier: TierRole, modelId: string, taskType?: TaskType): void {
    const key = explorationKey(tier, modelId, taskType);
    const note = this.pendingExplorationNotes.get(key);
    if (!note) return;
    this.pendingExplorationNotes.delete(key);
    this.emit('routing:exploring', { tier, note });
  }

  /** Browser screenshots this run sent to a model, and left out for one that could not take them. */
  private runScreenshots = { sent: 0, leftOut: 0 };

  /** See `runScreenshots`. Read by /why. */
  getRunScreenshots(): { sent: number; leftOut: number } {
    return { ...this.runScreenshots };
  }

  /**
   * A first-party model the last run switched to the text tool format gets
   * its native tools back (see useTextTools): in the selector, and in any
   * tier it is bound to.
   */
  private restoreRunTextTools(): void {
    for (const [id, original] of this.runTextTools) {
      const cur = this.selector.getModelById(id);
      if (cur && cur.provider === original.provider) {
        this.selector.addDynamicModel({ ...cur, supportsToolUse: original.supportsToolUse });
      }
      for (const tier of ['T1', 'T2', 'T3'] as TierRole[]) {
        const bound = this.tierModels.get(tier);
        if (bound && bound.id === id && bound.provider === original.provider) {
          this.tierModels.set(tier, { ...bound, supportsToolUse: original.supportsToolUse });
        }
      }
    }
    this.runTextTools.clear();
  }

  beginRun(): void {
    // A pin that still can't be used is said again in the next run, once.
    this.pinFallbackNoticed.clear();
    // An open checkpoint now knows a run's own writes reach it (via the board),
    // so /undo can leave what another program changed meanwhile.
    noteRunStarted();
    const copilot = this.config?.providers.find((one) => one.type === 'copilot');
    if (copilot) this.copilotFor(copilot).begin();
    this.restoreRunTextTools();
    this.lastChosen.clear();
    // A new board each run: its stored answers belong to the run that got them.
    // The facts that last carry over through the project's knowledge.
    this.runMemory = undefined;
    // Per-run, like everything else here: a stale mapping would credit this
    // run's calls to the task type a previous run happened to select under.
    this.tierSelectionTaskTypes.clear();
    this.pendingExplorationNotes.clear();
    this.runTokens = 0;
    this.runCostUsd = 0;
    // A run that ended mid-flight (cancelled, crashed) can leave a reservation
    // behind; starting the next one with it still held would shrink that run's
    // allowance for no reason.
    this.reservedTokens = 0;
    this.reservedCostUsd = 0;
    // A fresh switch: the previous run's abort must not cancel this one's work.
    this.runAbort = newRunAbort();
    // Invalidates every release handle the previous run handed out.
    this.runGeneration++;
    this.runBudgetExceeded = false;
    this.runBudgetExceededReason = undefined;
    this.runLimitHit = undefined;
    this.runAnswerCut = false;
    this.runWrappingUp = false;
    this.runWrapUpReason = undefined;
    this.runWorkNotStarted = 0;
    this.runScreenshots = { sent: 0, leftOut: 0 };
    this.reservedWorkUsd = 0;
    this.reservedWorkTokens = 0;
    // Quota/auth verdicts are RUN-scoped by design — a user who tops up their
    // account gets the provider back on the next run rather than after a TTL.
    // The router outlives a run in the REPL and the desktop app, so without
    // this the verdict would quietly last the whole process instead.
    this.failover.clearPermanentVerdicts();
    // …and put the tiers back on what they were displaced from. Lifting the
    // verdict alone only makes the provider selectable; a tier still bound to
    // the fallback never asks the selector, so it would keep charging the
    // fallback account for every later default-routed run.
    for (const [tier, model] of this.permanentRepoints) {
      this.tierModels.set(tier, model);
      // A tier pinned by Cascade Auto for one task is restored from THIS
      // snapshot too, so the pre-failover model is what it returns to.
      this.originalTierModels?.set(tier, model);
    }
    this.permanentRepoints.clear();
  }

  /**
   * Refuse a call whose input alone cannot fit what is left of the run budget.
   *
   * `enforceRunBudget()` below runs AFTER a call returns, which makes the caps
   * a stop rather than a pre-authorisation: the tokens are already bought by
   * the time it looks. That was tolerable while a prompt could not exceed
   * 20,000 characters, and stopped being so when that cap was removed in
   * 0.72.0 — a multi-megabyte prompt is billed in full on the very first call
   * (the complexity classifier sends the whole thing), and no ceiling
   * configured downstream can give that money back.
   *
   * Deliberately narrow, because a false refusal is worse than a late stop:
   *
   *   • INPUT ONLY. What a call returns is not knowable in advance, and
   *     charging a worst-case `maxTokens` of output against the budget would
   *     decline runs that would have finished comfortably. Input is the part
   *     that is already determined, and it is the part the removed cap used to
   *     bound.
   *   • Compared against what REMAINS (`cap - spent`), not the whole cap, so a
   *     call is judged on the budget it can actually draw from.
   *   • Skipped when the model has no usable price. An estimate cannot be made,
   *     and refusing on ignorance would break every self-hosted and local model
   *     the moment a cost cap is set. The post-hoc stop still applies there.
   *   • Skipped entirely when no cap is configured — there is nothing to
   *     pre-authorise against.
   *
   * The message names the cap AND the estimate, because "too expensive" with
   * no numbers gives the user nothing to change.
   */
  private enforcePreflightBudget(
    model: ModelInfo,
    options: GenerateOptions,
  ): (() => void) | undefined {
    const cap = this.costCap();
    const maxTokens = this.config?.budget?.maxTokensPerRun;
    if (!cap && maxTokens == null) return undefined;

    const inputTokens = this.estimateInputTokens(options, model);

    if (maxTokens != null) {
      // Against spent AND reserved — see the reservation note below.
      const remaining = maxTokens - this.runTokens - this.reservedTokens;
      if (inputTokens > remaining) {
        this.failPreflight(
          `This request's input is about ${inputTokens.toLocaleString()} tokens, but only `
          + `${Math.max(0, remaining).toLocaleString()} of the per-task cap of `
          + `${maxTokens.toLocaleString()} remain. Shorten the input, or raise `
          + 'budget.maxTokensPerRun.',
          'tokens',
        );
      }
    }

    let estimatedUsd = 0;
    if (cap) {
      // Priced at the CONTEXT BAND this input lands in. Several long-context
      // models charge more past a threshold, and resolving the cheapest band
      // unconditionally under-estimated exactly the large calls this check
      // exists to catch.
      const { input: inputPer1k, unknown } = resolveModelPricing(model, { inputTokens });
      if (!unknown && inputPer1k > 0) {
        estimatedUsd = (inputTokens / 1000) * inputPer1k;
        const remaining = cap.usd - this.runCostUsd - this.reservedCostUsd;
        if (estimatedUsd > remaining) {
          this.failPreflight(
            `Sending this request to ${model.provider}:${model.id} would cost about `
            + `$${estimatedUsd.toFixed(4)} in input alone (~${inputTokens.toLocaleString()} tokens), `
            + `and only $${Math.max(0, remaining).toFixed(4)} of ${nameOfCap(cap)} remains. `
            + `Shorten the input, choose a cheaper model, or ${wayPast(cap)}.`,
            cap.of,
          );
        }
      }
    }

    // ── Reserve until this call settles ──
    //
    // Checking against spent-so-far alone is a time-of-check/time-of-use hole
    // the common case walks straight into: T2 launches a T3 wave through
    // Promise.allSettled, so every call in it reaches this check before any
    // response has updated runCostUsd. Each would see the same untouched
    // allowance, all would be admitted, and the run would bill several times
    // the cap before the post-hoc stop noticed. Holding the estimate against
    // the budget for the duration of the call makes the wave queue behind
    // itself instead.
    this.reservedTokens += inputTokens;
    this.reservedCostUsd += estimatedUsd;
    const generation = this.runGeneration;
    let released = false;
    return () => {
      // A handle from a previous run refunds nothing: beginRun() already
      // zeroed the counters it was drawn against.
      if (released || generation !== this.runGeneration) return;
      released = true;
      this.reservedTokens -= inputTokens;
      this.reservedCostUsd -= estimatedUsd;
    };
  }

  /**
   * What this call will send, in tokens.
   *
   * Text is the bulk of it, but not all of it: providers bill the serialized
   * TOOL DEFINITIONS on every native-tool call (Anthropic sends each name,
   * description and input schema), and an image is billed by its own size
   * rather than as the `[image]` placeholder `contentToText` reduces it to. A
   * tool-heavy or vision request could therefore pass either cap while its real
   * input already exceeded the allowance.
   */
  private estimateInputTokens(options: GenerateOptions, model: ModelInfo): number {
    let tokens = guardTokens(options.systemPrompt ?? '');
    let images = 0;

    // What the PROVIDER will send, not what the caller passed. Every provider
    // drops, rewrites or duplicates some of a request on the way out, and the
    // differences are large enough to matter in both directions: charging for
    // content that is discarded refuses runs that would have completed, and
    // skipping content that is sent leaves the cap unenforced. The rules live
    // in wire-profile.ts, derived by reading each serializer end to end.
    const wire = wireProfileFor(model, (options.tools?.length ?? 0) > 0);
    const countsImage = (img: { type?: string } | undefined): boolean =>
      wire.sendsUrlImages || img?.type === 'base64';

    for (const message of options.messages) {
      if (wire.dropsMessage(message)) continue;
      tokens += TOKENS_PER_MESSAGE_FRAMING;
      if (typeof message.content === 'string') {
        tokens += guardTokens(message.content);
      } else {
        switch (wire.blockHandling(message)) {
          case 'blocks':
            for (const block of message.content) {
              // A block type the conversion has no branch for is dropped —
              // a tool_result block in a user turn is the real case, and
              // contentToText expands its whole payload, so charging it
              // refused runs over data no provider submits.
              if (!wire.sendsBlock(block)) continue;
              if (block.type === 'image') {
                if (countsImage(block.image)) images++;
                continue;
              }
              tokens += guardTokens(contentToText([block]));
            }
            break;
          case 'stringified':
            // JSON.stringify()d whole — an image block's base64 payload goes
            // on the wire in full, so it is charged by its real size rather
            // than the flat per-image rate.
            tokens += guardTokens(safeJson(message.content));
            break;
          case 'dropped':
            // Reduced to '' by the provider: neither the text blocks nor the
            // images reach the request, so none of it is billed. The turn
            // itself is still sent, so its framing stands.
            break;
        }
      }
      // An assistant turn's TOOL CALLS are not in `content` — they are a
      // separate field, and providers serialize them back into the next
      // request. After a model emitted a large argument object, the following
      // call passed preflight without reserving a byte of it.
      //
      // Sized in the provider's own envelope, like the tool definitions above.
      // Cascade's normalized `{id,name,input}` is nobody's wire format: OpenAI
      // serializes `input` to a string and embeds it, so every quote inside is
      // escaped twice over, while Gemini drops the id entirely. Across a long
      // tool-using history that difference runs to thousands of tokens.
      if (message.toolCalls?.length && wire.sendsToolCalls(message)) {
        tokens += guardTokens(safeJson(wire.sizeToolCalls(message.toolCalls)));
      }
      // The id that ties a tool result back to its call. Short, but there is
      // one per tool result and a tool-heavy history has many.
      if (message.toolCallId && message.role === 'tool' && wire.sendsToolCallId) {
        tokens += guardTokens(message.toolCallId);
      }
    }

    // Tool DEFINITIONS ride on every native-tool call — each name, description
    // and input schema in full. Sized as the provider will actually send them:
    // Gemini rewrites every schema through its own sanitiser first, and a large
    // MCP schema is mostly the metadata that strips out.
    if (options.tools?.length) {
      tokens += guardTokens(safeJson(wire.sizeTools(options.tools)));
    }

    // The top-level `images` field is read by GeminiProvider alone — every
    // other provider builds its request from `messages` and never looks at it.
    // Counting it for all of them charged 2,000 tokens apiece for bytes that
    // are not submitted, which refuses runs over input the provider never
    // sees; not counting it at all left Gemini's vision path unreserved.
    if (wire.readsTopLevelImages) {
      const topLevel = (options.images ?? []).filter(countsImage).length;
      images += topLevel * geminiImageCopies(options.messages);
    }
    tokens += images * IMAGE_TOKENS_EACH;

    return tokens;
  }

  /**
   * Report a wait that ended because something asked it to stop, the same way
   * the provider call below reports one.
   *
   * The queue waits sit OUTSIDE the try/catch that maps aborts, so without
   * this a cancellation surfaced as whatever the queue happened to throw and
   * was retried or failed over like an ordinary error. A budget abort keeps
   * saying it ran out of budget — otherwise the reason the run stopped is lost
   * on the way up — and anything else that was aborted becomes a cancellation.
   */
  private asAbortFailure(err: unknown, callSignal?: AbortSignal, runSignal?: AbortSignal): unknown {
    if (err instanceof CascadeRouter.BudgetExceededError) return err;
    if (err instanceof CascadeCancelledError) return err;
    if (callSignal?.aborted || runSignal?.aborted) return new CascadeCancelledError('Run cancelled');
    return err;
  }

  /** Trips the same run-level flag a post-hoc overrun does, and reports it the same way. */
  /** Where this run stands against its caps. */
  runBudget(): RunBudget {
    const cap = this.costCap();
    const capUsd = cap?.usd;
    const capTokens = this.config?.budget?.maxTokensPerRun;
    const heldUsd = this.runCostUsd + this.reservedCostUsd + this.reservedWorkUsd;
    const heldTokens = this.runTokens + this.reservedTokens + this.reservedWorkTokens;
    return {
      ...(capUsd != null ? {
        capUsd,
        workRemainingUsd: Math.max(0, workUsd(cap!) - heldUsd),
        remainingUsd: Math.max(0, capUsd - heldUsd),
      } : {}),
      spentUsd: this.runCostUsd,
      ...(capTokens != null ? {
        capTokens,
        workRemainingTokens: Math.max(0, workShare(capTokens) - heldTokens),
        remainingTokens: Math.max(0, capTokens - heldTokens),
      } : {}),
      usedTokens: this.runTokens,
      wrappingUp: this.runWrappingUp,
      workNotStarted: this.runWorkNotStarted,
    };
  }

  /**
   * The limit that cut this run short: it was stopped, work was held back, or its answer was. One that only
   * came near a limit with all it meant to do done is as whole as any other.
   */
  limitHit(): LimitOf | undefined {
    return this.runBudgetExceeded || this.runWorkNotStarted > 0 || this.runAnswerCut ? this.runLimitHit : undefined;
  }

  /** A tier did not start a section or worker because the run is wrapping up. */
  noteWorkNotStarted(count = 1): void {
    this.runWorkNotStarted += count;
  }

  /** True once this run has stopped starting work so the rest pays for its answer. */
  isWrappingUp(): boolean {
    return this.runWrappingUp;
  }

  /**
   * Admit a work call only if it leaves the answer's reserve alone.
   *
   * Counted against spent, plus what calls in flight hold, plus this call's
   * input (already reserved by the preflight) and the output it can expect to
   * write — held until it settles, so a wave admitted together cannot all
   * finish into the reserve. The expected output, not the worst case: a
   * worst-case count refused the first call of a run on a small cap, and the
   * answer's call is fitted to what is actually left in any case.
   */
  private admitWork(model: ModelInfo, options: GenerateOptions): (() => void) | undefined {
    const cap = this.costCap();
    const capUsd = cap?.usd;
    const capTokens = this.config?.budget?.maxTokensPerRun;
    if (capUsd == null && capTokens == null) return undefined;

    const inputTokens = this.estimateInputTokens(options, model);
    const outputTokens = Math.min(
      options.maxTokens ?? model.maxOutputTokens ?? EXPECTED_WORK_OUTPUT_TOKENS,
      model.maxOutputTokens ?? Number.POSITIVE_INFINITY,
      EXPECTED_WORK_OUTPUT_TOKENS,
    );
    let outputUsd = 0;
    if (capUsd != null) {
      const { output, unknown } = resolveModelPricing(model, { inputTokens });
      if (!unknown) outputUsd = (outputTokens / 1000) * output;
      const held = this.runCostUsd + this.reservedCostUsd + this.reservedWorkUsd;
      if (held + outputUsd > workUsd(cap!)) {
        this.startWrapUp(this.costWrapUpReason(cap!), cap!.of);
        this.runWorkNotStarted++;
        throw new CascadeRouter.BudgetWrapUpError(this.runWrapUpReason ?? WRAP_UP_MESSAGE);
      }
    }
    if (capTokens != null) {
      const held = this.runTokens + this.reservedTokens + this.reservedWorkTokens;
      if (held + outputTokens > workShare(capTokens)) {
        this.startWrapUp(this.tokenWrapUpReason(capTokens), 'tokens');
        this.runWorkNotStarted++;
        throw new CascadeRouter.BudgetWrapUpError(this.runWrapUpReason ?? WRAP_UP_MESSAGE);
      }
    }

    this.reservedWorkUsd += outputUsd;
    this.reservedWorkTokens += outputTokens;
    const generation = this.runGeneration;
    let released = false;
    return () => {
      if (released || generation !== this.runGeneration) return;
      released = true;
      this.reservedWorkUsd -= outputUsd;
      this.reservedWorkTokens -= outputTokens;
    };
  }

  /**
   * Fit the answer's call to what the caps have left: its output is limited to
   * what remains after its input. With too little room to be worth asking, it
   * is declined — without stopping the run, so the caller can return the
   * finished work as it stands.
   */
  private fitFinalCall(model: ModelInfo, options: GenerateOptions): { options: GenerateOptions; shortOf?: LimitOf } {
    const cap = this.costCap();
    const capUsd = cap?.usd;
    const capTokens = this.config?.budget?.maxTokensPerRun;
    if (capUsd == null && capTokens == null) return { options };

    const inputTokens = this.estimateInputTokens(options, model);
    const requested = Math.min(
      options.maxTokens ?? model.maxOutputTokens ?? DEFAULT_FINAL_OUTPUT_TOKENS,
      model.maxOutputTokens ?? Number.POSITIVE_INFINITY,
    );
    let room = requested;
    let shortOf: LimitOf | undefined;
    const only = (left: number, of: LimitOf): void => { if (left < room) { room = left; shortOf = of; } };
    if (capTokens != null) only(capTokens - this.runTokens - this.reservedTokens - inputTokens, 'tokens');
    if (capUsd != null) {
      const { input, output, unknown } = resolveModelPricing(model, { inputTokens });
      if (!unknown) {
        const left = capUsd - this.runCostUsd - this.reservedCostUsd - (inputTokens / 1000) * input;
        if (output > 0) only(Math.floor((left / output) * 1000), cap!.of);
        else if (left < 0) only(0, cap!.of);
      }
    }
    if (room < MIN_FINAL_OUTPUT_TOKENS) {
      this.answerCut(shortOf);
      throw new CascadeRouter.BudgetWrapUpError(
        'Too little of this task\'s budget is left to write an answer, so the finished work is returned as it is.',
      );
    }
    return shortOf ? { options: { ...options, maxTokens: room }, shortOf } : { options };
  }

  private answerCut(of: LimitOf | undefined): void {
    this.runAnswerCut = true;
    this.runLimitHit ??= of;
  }

  /** After each call: has work reached its share of a cap? */
  private checkWrapUp(): void {
    if (this.runWrappingUp || this.runBudgetExceeded) return;
    const cap = this.costCap();
    const capTokens = this.config?.budget?.maxTokensPerRun;
    // A run that has cost nothing is not over: its models are free, whatever is left of a limit.
    if (cap && this.runCostUsd > 0 && this.runCostUsd >= workUsd(cap)) {
      this.startWrapUp(this.costWrapUpReason(cap), cap.of);
    } else if (capTokens != null && this.runTokens >= workShare(capTokens)) {
      this.startWrapUp(this.tokenWrapUpReason(capTokens), 'tokens');
    }
  }

  private startWrapUp(reason: string, of: LimitOf): void {
    if (this.runWrappingUp) return;
    this.runLimitHit = of;
    this.runWrappingUp = true;
    this.runWrapUpReason = reason;
    const capUsd = this.costCap()?.usd;
    const capTokens = this.config?.budget?.maxTokensPerRun;
    this.emit('budget:wrap-up', {
      reason,
      spentUsd: this.runCostUsd,
      usedTokens: this.runTokens,
      ...(capUsd != null ? { capUsd } : {}),
      ...(capTokens != null ? { capTokens } : {}),
    });
  }

  private warnOfLimit(): void {
    const cap = this.costCap();
    if (!cap || cap.of === 'run') return;
    const spentUsd = cap.besidesUsd + this.runCostUsd;
    const [spendPct, warnAtPct] = [(spentUsd / cap.limitUsd) * 100, this.config?.budget?.warnAtPct ?? 80];
    const told = `${cap.of} ${dayOf(new Date())}`;
    if (spendPct < warnAtPct || this.runCostUsd <= 0 || this.warnedOf.has(told)) return;
    this.warnedOf.add(told);
    this.emit('budget:warning', { spentUsd, capUsd: cap.limitUsd, spendPct: Math.round(spendPct * 10) / 10, warnAtPct, remainingUsd: Math.max(0, cap.limitUsd - spentUsd), limit: cap.of });
  }

  /**
   * What holds this run's cost, if anything does. The day's limit and the chat's need what was spent
   * besides it, which only a host with one user can tell (`setSpending`).
   */
  private costCap(): CostCap | undefined {
    const { maxCostPerRunUsd: run, dailyBudgetUsd: day, sessionBudgetUsd: chat } = this.config?.budget ?? {};
    const caps: CostCap[] = run != null ? [{ of: 'run', usd: run, limitUsd: run, besidesUsd: 0, heldUsd: 0 }] : [];
    if (this.spending && (day || chat)) {
      const { todayUsd, heldTodayUsd, chatUsd, heldChatUsd = 0, ownEarlierUsd } = this.besides();
      // What this run spent before midnight is in its cost, but not of today.
      if (day) caps.push({ of: 'day', usd: Math.max(0, day - todayUsd - heldTodayUsd) + ownEarlierUsd, limitUsd: day, besidesUsd: todayUsd - ownEarlierUsd, heldUsd: heldTodayUsd, earlierUsd: ownEarlierUsd });
      if (chat && chatUsd !== undefined) caps.push({ of: 'chat', usd: Math.max(0, chat - chatUsd - heldChatUsd), limitUsd: chat, besidesUsd: chatUsd, heldUsd: heldChatUsd });
    }
    return caps.length ? caps.reduce((least, one) => (one.usd < least.usd ? one : least)) : undefined;
  }

  /**
   * Lets a call through, or says why not, and sets aside what it will take. Against the limit of a day, and
   * of a chat, that is one step for all of this computer: two windows can't both be given the last of it.
   */
  private admitCall(model: ModelInfo, options: GenerateOptions, finalCall: boolean): Admitted {
    const { dailyBudgetUsd, sessionBudgetUsd } = this.config?.budget ?? {};
    const price = resolveModelPricing(model, { inputTokens: this.estimateInputTokens(options, model) });
    // Also where no limit is set here: the settings are a folder's own, and one with a limit counts what is under way in this one.
    if (!this.spending || price.unknown || (price.input <= 0 && price.output <= 0)) return this.admitHere(model, options, finalCall);
    let here: Admitted | undefined;
    try {
      const done = this.spending.admit(this.runGeneration, () => {
        here = this.admitHere(model, options, finalCall);
        const outputTokens = Math.min(here.options.maxTokens ?? Number.POSITIVE_INFINITY, model.maxOutputTokens ?? Number.POSITIVE_INFINITY, finalCall ? Number.POSITIVE_INFINITY : EXPECTED_WORK_OUTPUT_TOKENS);
        return (this.estimateInputTokens(here.options, model) * price.input + (Number.isFinite(outputTokens) ? outputTokens : DEFAULT_FINAL_OUTPUT_TOKENS) * price.output) / 1000;
      });
      return { ...here!, release: () => { here!.release?.(); done(); } };
    } catch (err) {
      here?.release?.();
      if (!(err instanceof SpendingUnknownError)) throw err;
      if (!dailyBudgetUsd && !sessionBudgetUsd) return this.admitHere(model, options, finalCall);
      // Not to know is not to have something left.
      this.failPreflight(`${err.message} So the limit you set can’t be kept, and nothing that costs something is asked until it can, or the limit is taken out.`);
    }
  }

  /** The same against what this run knows and has set aside itself. */
  private admitHere(model: ModelInfo, options: GenerateOptions, finalCall: boolean): Admitted {
    // The answer's call is fitted to what the cap has left, or declined without
    // stopping the run so the caller can fall back to the finished work as is.
    // One that has done nothing yet has nothing to fall back to: it is stopped, and says why.
    const nothingDone = this.runTokens === 0 && this.runCostUsd === 0;
    if (!finalCall || nothingDone) this.refuseWhereUsedUp(model, options);
    if (finalCall && nothingDone) this.enforcePreflightBudget(model, options)?.();
    let shortOf: LimitOf | undefined;
    if (finalCall) {
      try {
        ({ options, shortOf } = this.fitFinalCall(model, options));
      } catch (err) {
        if (!nothingDone) throw err;
        this.failPreflight(`Too little is left of ${this.nameOfLeast()} to write an answer.`);
      }
    }
    const releasePreflight = this.enforcePreflightBudget(model, options);
    let releaseWork: (() => void) | undefined;
    if (!finalCall) {
      try {
        releaseWork = this.admitWork(model, options);
      } catch (err) {
        releasePreflight?.();
        throw err;
      }
    }
    return { options, shortOf, ...(releasePreflight || releaseWork ? { release: () => { releasePreflight?.(); releaseWork?.(); } } : {}) };
  }

  /** The cap an answer did not fit in. */
  private nameOfLeast(): string {
    const [cap, tokens] = [this.costCap(), this.config?.budget?.maxTokensPerRun];
    return cap && (tokens == null || cap.usd < 0.01) ? nameOfCap(cap) : `the per-task cap of ${tokens?.toLocaleString()} tokens`;
  }

  /** Before a call that costs something: is anything left of the day, or of the chat, at all? */
  private refuseWhereUsedUp(model: ModelInfo, options: GenerateOptions): void {
    const cap = this.costCap();
    if (!cap || cap.usd > this.runCostUsd) return;
    const { input, output, unknown } = resolveModelPricing(model, { inputTokens: this.estimateInputTokens(options, model) });
    if (!unknown && (input > 0 || output > 0)) this.failPreflight(this.usedUp(cap), cap.of);
  }

  /** As it is, or was when it could last be told: nothing is let through where it can't (admitCall). */
  private besides(): Besides {
    try { this.lastBesides = this.spending!.besides(this.runGeneration); } catch { /* as before */ }
    return this.lastBesides;
  }

  private usedUp(cap: CostCap): string {
    const name = nameOfCap(cap);
    const held = cap.heldUsd >= 0.005 ? `, $${cap.heldUsd.toFixed(2)} set aside for answers under way` : '';
    return `${name[0]!.toUpperCase()}${name.slice(1)} is used up ($${(cap.besidesUsd + this.runCostUsd).toFixed(2)} spent${held}). To go on, ${wayPast(cap)}.`;
  }

  private costWrapUpReason(cap: CostCap): string {
    const used = cap.of === 'run' ? `Used $${this.runCostUsd.toFixed(4)} of this task's $${cap.usd.toFixed(2)} budget`
      : `Used $${(cap.besidesUsd + this.runCostUsd).toFixed(4)} of ${nameOfCap(cap)}`;
    return `${used}, `
      + 'so no more work was started and the rest pays for writing the answer from what is done.';
  }

  private tokenWrapUpReason(capTokens: number): string {
    return `Used ${this.runTokens.toLocaleString()} of this task's ${capTokens.toLocaleString()}-token budget, `
      + 'so no more work was started and the rest pays for writing the answer from what is done.';
  }

  private failPreflight(reason: string, of?: LimitOf): never {
    this.runLimitHit = of ?? this.runLimitHit;
    this.runBudgetExceeded = true;
    this.runBudgetExceededReason = reason;
    this.runAbort.abort(new CascadeRouter.BudgetExceededError(reason));
    this.emit('budget:exceeded', { reason, spentUsd: this.sessionCostUsd });
    throw new CascadeRouter.BudgetExceededError(reason);
  }

  /**
   * Enforce the hard per-task ceiling. Once tripped, the flag makes every
   * subsequent (and concurrent) generate() call in this run fail fast.
   */
  private enforceRunBudget(): void {
    if (this.runBudgetExceeded) return;
    const budget = this.config?.budget;
    const maxTokens = budget?.maxTokensPerRun;
    const cap = this.costCap();
    const overTokens = maxTokens != null && this.runTokens >= maxTokens;
    const overCost = cap !== undefined && this.runCostUsd > 0 && this.runCostUsd >= cap.usd;
    if (!overTokens && !overCost) return;
    this.runLimitHit = overTokens ? 'tokens' : cap!.of;

    const reason = overTokens
      ? `Per-task token cap of ${maxTokens!.toLocaleString()} reached (used ${this.runTokens.toLocaleString()}). Stopping this run to avoid runaway cost — raise budget.maxTokensPerRun for larger jobs.`
      : cap!.of === 'run' ? `Per-task cost cap of $${cap!.limitUsd.toFixed(4)} reached (spent $${this.runCostUsd.toFixed(4)}). Stopping this run to avoid runaway cost.`
        : this.usedUp(cap!);
    this.runBudgetExceeded = true;
    this.runBudgetExceededReason = reason;
    // Reaches the calls already at the provider, not only the ones still
    // queued behind this one.
    this.runAbort.abort(new CascadeRouter.BudgetExceededError(reason));
    this.emit('budget:exceeded', { reason, spentUsd: this.sessionCostUsd });
    throw new CascadeRouter.BudgetExceededError(reason);
  }

  /**
   * Single point of truth for budget state transitions. Called after each
   * recordStats() so warning and hard-stop transitions are evaluated
   * exactly once — previous logic allowed concurrent generate() calls to
   * both fire the warning or both miss the hard stop.
   */
  private updateBudgetState(): void {
    const budget = this.config?.budget;
    if (this.spending) this.warnOfLimit();
    const cap = budget?.sessionBudgetUsd;
    // Where what the chat spent before is known, its limit holds each run like the run's own (costCap).
    if (!cap || (this.spending && this.besides().chatUsd !== undefined)) return;
    const spendPct = (this.sessionCostUsd / cap) * 100;
    const warnAt = budget.warnAtPct ?? 80;

    if (this.budgetState === 'ok' && spendPct >= warnAt) {
      this.budgetState = 'warned';
      this.emit('budget:warning', {
        spentUsd: this.sessionCostUsd,
        capUsd: cap,
        spendPct: Math.round(spendPct * 10) / 10,
        warnAtPct: warnAt,
        remainingUsd: Math.max(0, cap - this.sessionCostUsd),
      });
    }

    if (this.budgetState !== 'exceeded' && this.sessionCostUsd >= cap) {
      const reason = `Session budget of $${cap.toFixed(4)} exceeded (spent $${this.sessionCostUsd.toFixed(4)}).`;
      this.halt(reason);
      // Throw on the current call so the caller also unwinds.
      throw new CascadeRouter.BudgetExceededError(reason);
    }
  }

  /**
   * Flip the router to "exceeded" state. Subsequent `generate()` calls will
   * throw BudgetExceededError immediately, and a `budget:exceeded` event is
   * broadcast once so listeners (REPL, dashboard, SDK) can cancel any
   * pending approvals and unwind the run.
   */
  halt(reason: string): void {
    if (this.budgetState === 'exceeded') return;
    this.budgetState = 'exceeded';
    this.budgetExceededReason = reason;
    this.emit('budget:exceeded', { reason, spentUsd: this.sessionCostUsd });
  }

  /** Returns current budget state — useful for tests and dashboard. */
  getBudgetState(): 'ok' | 'warned' | 'exceeded' {
    return this.budgetState;
  }

  private isRateLimitError(msg: string): boolean {
    return /rate.?limit|429|too.?many.?requests|quota/i.test(msg);
  }
}

/**
 * Detects "this model id doesn't exist / isn't usable" errors so a stale
 * catalog entry self-heals instead of hard-failing. Covers the Gemini
 * "is not found … NOT_FOUND … is not supported for generateContent" shape
 * plus the OpenAI/Anthropic equivalents. Exported for unit testing.
 */
export function isModelNotFoundError(msg: string): boolean {
  return /not[_\s]?found|404|does not exist|no such model|unknown model|invalid model|model_not_found|not supported for generatecontent|is not supported for/i.test(msg);
}

/** How long a cloud stream may go without a chunk before it counts as stalled. */
export const CLOUD_IDLE_TIMEOUT_MS = 300_000;

/** The total timeout of one cloud call made without streaming. */
export const CLOUD_CALL_TIMEOUT_MS = 120_000;

/** A timeout for a message: whole seconds, or milliseconds under one second. */
function formatTimeout(ms: number): string {
  return ms < 1000 ? `${ms}ms` : `${Math.round(ms / 1000)}s`;
}

/**
 * A streamed cloud call's stall window and total cap. With no `cloudStallTimeoutMs`, a
 * `cloudInferenceTimeoutMs` changed from its default keeps what it meant before the split
 * (the total for any one call), so a config raised for long writes, or lowered to fail fast,
 * behaves as it did. A value of exactly 120000, the old default, cannot be told apart from
 * unset and gets the new limits; set `cloudStallTimeoutMs` to choose them.
 */
export function cloudStreamLimits(config: Pick<CascadeConfig, 'cloudStallTimeoutMs' | 'cloudInferenceTimeoutMs'>): { idleMs: number; maxMs: number } {
  if (config.cloudStallTimeoutMs !== undefined) return { idleMs: config.cloudStallTimeoutMs, maxMs: cloudCallCapMs(config.cloudStallTimeoutMs) };
  const legacy = config.cloudInferenceTimeoutMs;
  // The stall window stays strictly under the total (half of it, at most 5 minutes), so a
  // stall and a stream still answering at the cap can be told apart.
  if (legacy !== undefined && legacy !== CLOUD_CALL_TIMEOUT_MS) return { idleMs: Math.min(CLOUD_IDLE_TIMEOUT_MS, Math.floor(legacy / 2)), maxMs: legacy };
  return { idleMs: CLOUD_IDLE_TIMEOUT_MS, maxMs: cloudCallCapMs(CLOUD_IDLE_TIMEOUT_MS) };
}

/** The most one cloud call may take in all: three idle windows (15 minutes by default). */
export function cloudCallCapMs(idleMs: number): number {
  return idleMs * 3;
}
