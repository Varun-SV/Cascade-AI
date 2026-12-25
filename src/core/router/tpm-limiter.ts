// ─────────────────────────────────────────────
//  Cascade AI — Per-Provider Token Bucket (TPM)
// ─────────────────────────────────────────────

import type { ProviderType } from '../../types.js';

/**
 * The pace after a provider has said a run is too fast without saying how fast it may be: what its
 * free or first paid tier allows.
 */
const CAUTIOUS_TPM: Partial<Record<ProviderType, number>> = { anthropic: 40_000, gemini: 60_000 };
const CAUTIOUS_TPM_ELSE = 30_000;

/** The first of these headers of a refused call that has a number above zero. */
function headerNumber(err: unknown, ...names: string[]): number | undefined {
  const headers = (err as { headers?: unknown } | null)?.headers;
  if (!headers || typeof headers !== 'object') return undefined;
  const all = new Map([...(headers instanceof Headers ? headers : Object.entries(headers))].map(([k, v]) => [k.toLowerCase(), v] as const));
  return names.map((name) => Number(all.get(name))).find((n) => Number.isFinite(n) && n > 0);
}

/** The tokens a minute a refused call's answer says the account has. */
export const limitIn = (err: unknown): number | undefined =>
  headerNumber(err, 'x-ratelimit-limit-tokens', 'anthropic-ratelimit-tokens-limit', 'anthropic-ratelimit-input-tokens-limit');

/** How long to wait before a refused call is tried for the `nth` time again: as long as its provider says, within a minute. */
export function waitBefore(nth: number, err: unknown): number {
  const asked = headerNumber(err, 'retry-after');
  return Math.min(asked ? asked * 1_000 : 2_000 * 4 ** (nth - 1), 60_000);
}

/** Times a call that was refused for coming too fast is tried again, where no other model can take it. */
export const MAX_RATE_RETRIES = 3;

interface Bucket {
  tokensPerMinute: number;
  available: number;
  lastRefillMs: number;
}

/** The reason a signal carries, as an Error the caller can act on. */
function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new Error('Aborted while waiting for rate-limit capacity');
}

/** setTimeout that also wakes on abort, and always cleans up after itself. */
export function sleepUnlessAborted(ms: number, signal?: AbortSignal): Promise<void> {
  if (!signal) return new Promise((resolve) => setTimeout(resolve, ms));
  if (signal.aborted) return Promise.resolve(); // it tells nobody a second time
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
  });
}

/**
 * Paces the calls to a provider by tokens a minute: only once it has refused one for coming too fast,
 * or where the user has set a limit. Held to a guess from the start, a large run waited on accounts
 * that allow twenty times as much, and so did a second run within a minute of the first.
 */
export class TpmLimiter {
  private buckets: Map<ProviderType, Bucket> = new Map();
  /** Limits the user set: never gone past, but a provider that names a lower one is kept to that. */
  private readonly own: ReadonlyMap<ProviderType, number>;

  constructor(overrides: Partial<Record<ProviderType, number>> = {}) {
    const set = (Object.entries(overrides) as Array<[ProviderType, number | undefined]>).filter((e): e is [ProviderType, number] => !!e[1]);
    this.own = new Map(set);
    for (const [provider, limit] of set) this.setLimit(provider, limit);
  }

  /** The provider has just refused a call for coming too fast. Its calls wait their turn from now on. */
  slowDown(provider: ProviderType, named?: number): void {
    const own = this.own.get(provider);
    if (own === undefined) this.setLimit(provider, named ?? CAUTIOUS_TPM[provider] ?? CAUTIOUS_TPM_ELSE);
    else if (named !== undefined) this.setLimit(provider, Math.min(own, named));
    const bucket = this.buckets.get(provider)!;
    this.refill(bucket);
    bucket.available = Math.min(bucket.available, 0);
  }

  /**
   * Block until `estimatedTokens` can be subtracted from the provider's
   * bucket. The estimate is the longest answer the call could give; what it
   * came to is put right by `settle`. Returns what was set aside, which that
   * and `refund` go by: less than asked for a call larger than the limit, and
   * nothing where there is none.
   */
  async acquire(provider: ProviderType, estimatedTokens: number, signal?: AbortSignal): Promise<number> {
    const bucket = this.buckets.get(provider);
    if (!bucket || bucket.tokensPerMinute === Number.POSITIVE_INFINITY) return 0;
    // A caller can be held here for most of a refill interval. When the reason
    // it was waiting has gone away — the run cancelled, or its budget spent by
    // a sibling — it should stop waiting rather than sit out the full window
    // for a call that will be thrown away the moment it is admitted.
    if (signal?.aborted) throw abortReason(signal);

    for (;;) {
      this.refill(bucket);
      // Clamp a single request to the bucket capacity so it can never be
      // impossible to fulfil: as it is now, since a refusal may lower it.
      const want = Math.min(estimatedTokens, bucket.tokensPerMinute);
      if (bucket.available >= want) {
        bucket.available -= want;
        return want;
      }
      const deficit = want - bucket.available;
      // Wait just long enough to accumulate the deficit.
      const waitMs = Math.max(50, Math.ceil((deficit / bucket.tokensPerMinute) * 60_000));
      await sleepUnlessAborted(waitMs, signal);
      if (signal?.aborted) throw abortReason(signal);
    }
  }

  /** A call has been answered: count what it used in place of what was set aside for it. */
  settle(provider: ProviderType, setAside: number, used: number): void {
    const bucket = this.buckets.get(provider);
    if (!bucket || bucket.tokensPerMinute === Number.POSITIVE_INFINITY) return;
    this.refill(bucket);
    bucket.available = Math.min(bucket.tokensPerMinute, bucket.available + setAside - used);
  }

  /** Give back what was set aside for a call that was not sent. */
  refund(provider: ProviderType, tokens: number): void {
    const bucket = this.buckets.get(provider);
    if (!bucket || bucket.tokensPerMinute === Number.POSITIVE_INFINITY) return;
    bucket.available = Math.min(bucket.tokensPerMinute, bucket.available + Math.max(0, tokens));
  }

  setLimit(provider: ProviderType, tokensPerMinute: number): void {
    const existing = this.buckets.get(provider);
    if (existing) {
      existing.tokensPerMinute = tokensPerMinute;
      if (existing.available > tokensPerMinute) existing.available = tokensPerMinute;
    } else {
      this.buckets.set(provider, {
        tokensPerMinute,
        available: tokensPerMinute,
        lastRefillMs: Date.now(),
      });
    }
  }

  /** Internal: top up the bucket based on elapsed time. */
  private refill(bucket: Bucket): void {
    const now = Date.now();
    const elapsedMs = now - bucket.lastRefillMs;
    if (elapsedMs <= 0) return;
    const refill = (elapsedMs / 60_000) * bucket.tokensPerMinute;
    bucket.available = Math.min(bucket.tokensPerMinute, bucket.available + refill);
    bucket.lastRefillMs = now;
  }

  /** Diagnostics — returns current available budget per provider. */
  snapshot(): Record<string, { tokensPerMinute: number; available: number }> {
    const out: Record<string, { tokensPerMinute: number; available: number }> = {};
    for (const [k, v] of this.buckets) {
      this.refill(v);
      out[k] = { tokensPerMinute: v.tokensPerMinute, available: Math.round(v.available) };
    }
    return out;
  }
}
