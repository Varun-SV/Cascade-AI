// What OpenRouter's refusals mean for a run. Its statuses alone don't say: 429 is a busy minute or the
// day's last free request, 402 an empty account or one that is merely busy.
// https://openrouter.ai/docs/api_reference/limits

import { OPENROUTER_PRIVACY_URL } from '../../auth/openrouter/flow.js';

export type OpenRouterErrorKind = 'free_day_used' | 'no_credit' | 'limit_reached' | 'busy' | 'privacy' | 'refused_text';

export class OpenRouterError extends Error {
  readonly status: number;
  /** Seconds to wait, where OpenRouter says. */
  readonly retryAfter?: number;
  constructor(message: string, readonly kind: OpenRouterErrorKind, status: number, cause: unknown, retryAfter?: number) {
    super(message, { cause });
    this.name = 'OpenRouterError';
    this.status = status;
    if (retryAfter !== undefined) this.retryAfter = retryAfter;
  }
}

const CREDITS = 'https://openrouter.ai/settings/credits';
/** A minute's limit is over sooner than this. */
const LONGER_THAN_A_MINUTE_MS = 5 * 60_000;

function header(err: unknown, name: string): string | undefined {
  const headers = (err as { headers?: unknown }).headers;
  if (!headers || typeof headers !== 'object') return undefined;
  const get = (headers as { get?: unknown }).get;
  const value = typeof get === 'function' ? (get as (n: string) => string | null).call(headers, name) : (headers as Record<string, unknown>)[name];
  return typeof value === 'string' ? value : undefined;
}

/** `err` in words for the person whose account it is, or as it was where they add nothing. */
export function openRouterErrorFrom(err: unknown, now = Date.now()): unknown {
  if (!err || typeof err !== 'object' || err instanceof OpenRouterError) return err;
  const e = err as { status?: unknown; code?: unknown; message?: unknown; error?: { code?: unknown; message?: unknown; metadata?: Record<string, unknown> } };
  const status = [e.status, e.code, e.error?.code].find((s): s is number => typeof s === 'number');
  if (status === undefined) return err;
  const words = String(e.error?.message ?? e.message ?? '');
  const from = String(e.error?.metadata?.['limit_source'] ?? '');
  const said = words ? ` OpenRouter said: ${words.slice(0, 300)}` : '';
  const wait = Number(header(err, 'retry-after'));
  const retryAfter = Number.isFinite(wait) && wait > 0 ? wait : undefined;
  const told = (kind: OpenRouterErrorKind, message: string): OpenRouterError => new OpenRouterError(message + said, kind, status, err, retryAfter);

  if (status === 429) {
    const reset = Number(header(err, 'x-ratelimit-reset'));
    if (/per[- ]day|daily/i.test(words) || (header(err, 'x-ratelimit-remaining') === '0' && reset - now > LONGER_THAN_A_MINUTE_MS)) {
      return new OpenRouterError(`Today's free requests at OpenRouter are used up. The count starts again at 00:00 UTC. It is 50 a day, and 1,000 once $10 of credits have been bought: ${CREDITS}`, 'free_day_used', status, err);
    }
    return told('busy', 'OpenRouter takes no more requests for the moment.');
  }
  if (status === 402) {
    if (from === 'openrouter_in_flight_budget') return told('busy', 'OpenRouter waits for requests that are under way before it takes more on this balance.');
    if (from === 'openrouter_key_limit') return told('limit_reached', "The limit set on this OpenRouter key is reached. Raise it at https://openrouter.ai/settings/keys.");
    return told('no_credit', `This OpenRouter account has no credit for this model. Add some at ${CREDITS}, or choose a model that ends in ":free".`);
  }
  if (status === 403) {
    if (e.error?.metadata?.['flagged_input'] !== undefined || /moderation|flagged/i.test(words)) return told('refused_text', "OpenRouter's check of what is sent refused this request.");
    if (/limit|budget/i.test(`${from} ${words}`)) return told('limit_reached', 'A spending limit of this OpenRouter account is reached.');
  }
  if (status === 404 && /data policy|privacy|guardrail/i.test(words)) {
    // As a 403: true of this account, not of the model, which others may use (see the dead-model store).
    return new OpenRouterError(`Your privacy settings at OpenRouter leave no one who may run this model. See ${OPENROUTER_PRIVACY_URL}.${said}`, 'privacy', 403, err);
  }
  return err;
}
