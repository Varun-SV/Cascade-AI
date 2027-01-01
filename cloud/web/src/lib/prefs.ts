// Small localStorage-backed client preferences (device-local, not synced).

const LOCAL_MODEL_KEY = 'cascade-cloud-local-model';
const REDUCE_MOTION_KEY = 'cascade-cloud-reduce-motion';
const FAST_MODEL_KEY = 'cascade-cloud-fast-model';
const THEME_KEY = 'cascade-cloud-theme';
const DENSITY_KEY = 'cascade-cloud-density';
const UI_MODE_KEY = 'cascade-cloud-ui-mode';
const RUN_DETAIL_KEY = 'cascade-cloud-run-detail';
const TIER_PARAMS_KEY = 'cascade-cloud-tier-params';
const EXT_CONTEXT_KEY = 'cascade-cloud-ext-context';
const COMMAND_SUMMARIES_KEY = 'cascade-cloud-command-summaries';
const SHARE_LEARNING_KEY = 'cascade-cloud-share-learning';
const MAX_TOKENS_RUN_KEY = 'cascade-cloud-max-tokens-run';
const MAX_COST_RUN_KEY = 'cascade-cloud-max-cost-run';
const REMEMBER_SESSIONS_KEY = 'cascade-cloud-remember-sessions';
const DEFAULT_ROUTING_KEY = 'cascade-cloud-default-routing';
const DEFAULT_WEB_KEY = 'cascade-cloud-default-web';

export type ThemeMode = 'light' | 'dark' | 'system';
export type Density = 'comfortable' | 'compact';
export type RoutingBias = 'auto' | 'quality' | 'fast';

function readString<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  try {
    const v = localStorage.getItem(key);
    return v && (allowed as readonly string[]).includes(v) ? (v as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeString(key: string, value: string): void {
  try { localStorage.setItem(key, value); } catch { /* storage unavailable */ }
}

function readBool(key: string, fallback = false): boolean {
  try {
    const v = localStorage.getItem(key);
    return v === null ? fallback : v === '1';
  } catch {
    return fallback;
  }
}

function writeBool(key: string, value: boolean): void {
  try {
    localStorage.setItem(key, value ? '1' : '0');
  } catch {
    /* storage unavailable (private mode) — preference just won't persist */
  }
}

/** Opt-in: run the in-browser model to auto-title conversations. Off by default. */
export const localModelEnabled = () => readBool(LOCAL_MODEL_KEY, false);
export const setLocalModelEnabled = (v: boolean) => writeBool(LOCAL_MODEL_KEY, v);

/** Appearance: reduce/disable non-essential animation. Off by default. */
export const reduceMotionEnabled = () => readBool(REDUCE_MOTION_KEY, false);
export const setReduceMotionEnabled = (v: boolean) => writeBool(REDUCE_MOTION_KEY, v);

/** Contribute anonymous model-outcome stats to the shared learning pool. On by
 *  default; only a Pro user's opt-out is honored server-side (free always on). */
export const shareLearning = () => readBool(SHARE_LEARNING_KEY, true);
export const setShareLearning = (v: boolean) => writeBool(SHARE_LEARNING_KEY, v);

/** Hard per-run token ceiling (stops a runaway multi-agent run). 0 = SDK default. */
export function maxTokensPerRun(): number {
  try { const v = Number(localStorage.getItem(MAX_TOKENS_RUN_KEY)); return Number.isFinite(v) && v > 0 ? Math.floor(v) : 0; }
  catch { return 0; }
}
export function setMaxTokensPerRun(v: number): void {
  try { if (v > 0) localStorage.setItem(MAX_TOKENS_RUN_KEY, String(Math.floor(v))); else localStorage.removeItem(MAX_TOKENS_RUN_KEY); }
  catch { /* storage unavailable */ }
}

/**
 * Hard per-run cost cap in USD. 0 = use the server's default safety rail. The
 * server clamps to [0.05, 25]; we keep the same bounds here so the input can't
 * send a value the server would reject.
 */
export function maxCostPerRunUsd(): number {
  try { const v = Number(localStorage.getItem(MAX_COST_RUN_KEY)); return Number.isFinite(v) && v > 0 ? v : 0; }
  catch { return 0; }
}
export function setMaxCostPerRunUsd(v: number): void {
  try {
    if (v > 0) localStorage.setItem(MAX_COST_RUN_KEY, String(Math.min(25, Math.max(0.05, v))));
    else localStorage.removeItem(MAX_COST_RUN_KEY);
  } catch { /* storage unavailable */ }
}

/** Opt-in: distill finished chats into persistent memories. Off by default. */
export const rememberSessions = () => readBool(REMEMBER_SESSIONS_KEY, false);
export const setRememberSessions = (v: boolean) => writeBool(REMEMBER_SESSIONS_KEY, v);

/** A paid review is opt-in per account on this device. Never read a shared flag. */
export const commandSummaries = (userId?: string) => !!userId && readBool(`${COMMAND_SUMMARIES_KEY}:${userId}`);
export function setCommandSummaries(userId: string, enabled: boolean): boolean {
  if (!userId) return false;
  const key = `${COMMAND_SUMMARIES_KEY}:${userId}`;
  const value = enabled ? '1' : '0';
  try {
    localStorage.setItem(key, value);
    return localStorage.getItem(key) === value;
  } catch { return false; }
}

/** Default response bias seeded into each new chat session. */
export const defaultRoutingBias = () => readString(DEFAULT_ROUTING_KEY, ['auto', 'quality', 'fast'] as const, 'auto');
export const setDefaultRoutingBias = (v: RoutingBias) => writeString(DEFAULT_ROUTING_KEY, v);

/** Whether web tools are on by default for a new chat session. */
export const defaultWebSearch = () => readBool(DEFAULT_WEB_KEY, false);
export const setDefaultWebSearch = (v: boolean) => writeBool(DEFAULT_WEB_KEY, v);

/** Colour theme: light, dark, or follow the OS. Default: system. */
export const themeMode = (): ThemeMode => readString(THEME_KEY, ['light', 'dark', 'system'] as const, 'system');
export const setThemeMode = (v: ThemeMode) => writeString(THEME_KEY, v);

/** Layout density. Default: comfortable. */
export const density = (): Density => readString(DENSITY_KEY, ['comfortable', 'compact'] as const, 'comfortable');
export const setDensity = (v: Density) => writeString(DENSITY_KEY, v);

/**
 * Run detail: show the plan and the agent tree while a run works. On by
 * default. It replaces the Simple / Advanced view, whose Advanced half was the
 * routing row — now always a menu away — so an explicit earlier choice of
 * Simple carries over as "off", and nothing else does.
 */
export const runDetail = (): boolean => {
  try {
    const stored = localStorage.getItem(RUN_DETAIL_KEY);
    if (stored !== null) return stored === '1';
    return localStorage.getItem(UI_MODE_KEY) !== 'simple';
  } catch {
    return true;
  }
};
export const setRunDetail = (v: boolean) => writeBool(RUN_DETAIL_KEY, v);

/** Advanced per-tier generation knobs. Both fields optional per tier. */
export interface TierParam { maxTokens?: number; temperature?: number }
export interface TierParams { t1?: TierParam; t2?: TierParam; t3?: TierParam }

/**
 * Per-tier output ceiling the SERVER accepts — `TierParamSchema` in
 * cloud/server/src/runs.ts caps `maxTokens` at 200_000. Mirrored here because
 * nothing on this side used to know it: the field was `min={1}` with no max,
 * and this module stored anything above zero. A value past the cap therefore
 * saved happily and then failed validation on EVERY run, with an error that
 * did not name the field — so the setting that broke chat was three scrolls
 * away in a panel the user had no reason to suspect.
 */
export const MAX_TIER_MAX_TOKENS = 200_000;

/** Clamps one tier's knobs to what the server will accept; drops junk. */
function normalizeTierParam(p?: TierParam): TierParam | undefined {
  if (!p) return undefined;
  const out: TierParam = {};
  if (typeof p.maxTokens === 'number' && p.maxTokens > 0) {
    out.maxTokens = Math.min(Math.floor(p.maxTokens), MAX_TIER_MAX_TOKENS);
  }
  if (typeof p.temperature === 'number' && p.temperature >= 0 && p.temperature <= 2) {
    out.temperature = p.temperature;
  }
  return Object.keys(out).length ? out : undefined;
}

function normalizeTierParams(v: TierParams): TierParams {
  const cleaned: TierParams = {};
  for (const tier of ['t1', 't2', 't3'] as const) {
    const p = normalizeTierParam(v[tier]);
    if (p) cleaned[tier] = p;
  }
  return cleaned;
}

/** Read the stored per-tier params (empty object when unset/corrupt). */
export function tierParams(): TierParams {
  try {
    const raw = localStorage.getItem(TIER_PARAMS_KEY);
    // Clamped on READ, not only on write. An out-of-range value that is
    // already in localStorage is never written again — it is only ever read —
    // so clamping the setter alone would leave everyone it already broke
    // broken, with a redeploy doing nothing because the bad value lives in
    // their browser. Normalizing here heals them on the next page load.
    return raw ? normalizeTierParams(JSON.parse(raw) as TierParams) : {};
  } catch {
    return {};
  }
}

/** Persist per-tier params, pruning empty tiers/fields so unset knobs stay unset. */
export function setTierParams(v: TierParams): void {
  const cleaned = normalizeTierParams(v);
  try {
    if (Object.keys(cleaned).length) localStorage.setItem(TIER_PARAMS_KEY, JSON.stringify(cleaned));
    else localStorage.removeItem(TIER_PARAMS_KEY);
  } catch { /* storage unavailable */ }
}

/** Extended context: compact oversized history/input to fit the model window. */
export interface ExtendedContextPref { enabled: boolean; maxMultiplier: 2 | 3 }

export function extendedContext(): ExtendedContextPref {
  try {
    const raw = localStorage.getItem(EXT_CONTEXT_KEY);
    if (!raw) return { enabled: false, maxMultiplier: 2 };
    const p = JSON.parse(raw) as Partial<ExtendedContextPref>;
    return { enabled: !!p.enabled, maxMultiplier: p.maxMultiplier === 3 ? 3 : 2 };
  } catch {
    return { enabled: false, maxMultiplier: 2 };
  }
}

export function setExtendedContext(v: ExtendedContextPref): void {
  try { localStorage.setItem(EXT_CONTEXT_KEY, JSON.stringify({ enabled: !!v.enabled, maxMultiplier: v.maxMultiplier === 3 ? 3 : 2 })); }
  catch { /* storage unavailable */ }
}

/** Optional model id to pin for "Fast answer" (blank = auto-pick a mid model). */
export function fastAnswerModel(): string {
  try { return localStorage.getItem(FAST_MODEL_KEY)?.trim() || ''; } catch { return ''; }
}
export function setFastAnswerModel(v: string): void {
  try {
    const t = v.trim();
    if (t) localStorage.setItem(FAST_MODEL_KEY, t);
    else localStorage.removeItem(FAST_MODEL_KEY);
  } catch { /* storage unavailable */ }
}

// ── Thinking level ──────────────────────────────────────────────────────────
// How much the run's models think: one setting per run, sent with each message.
// 'auto' leaves every model at its own default. Azure deployments never get it.

export type ThinkingLevel = 'auto' | 'off' | 'low' | 'medium' | 'high';
export const THINKING_LEVELS: readonly ThinkingLevel[] = ['auto', 'off', 'low', 'medium', 'high'];
const THINKING_KEY = 'cascade-cloud-thinking-level';

export function thinkingLevel(): ThinkingLevel {
  try {
    const v = localStorage.getItem(THINKING_KEY);
    return (THINKING_LEVELS as readonly string[]).includes(v ?? '') ? v as ThinkingLevel : 'auto';
  } catch { return 'auto'; }
}
export function setThinkingLevel(level: ThinkingLevel): void {
  try {
    if (level === 'auto') localStorage.removeItem(THINKING_KEY);
    else localStorage.setItem(THINKING_KEY, level);
  } catch { /* storage unavailable */ }
}
