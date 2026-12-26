// Sign in with OpenRouter: a person allows Cascade a key of their own account, and OpenRouter hands it
// over (OAuth with PKCE). No app is registered for it and there is no secret of ours.
// https://openrouter.ai/docs/guides/overview/auth/oauth
//
// Runs in a browser as well as in Node: the web app does all of it in the page, so the key never
// passes through a server.

const SITE = 'https://openrouter.ai';
export const OPENROUTER_API = `${SITE}/api/v1`;
/** Where a person sees and takes back their keys, and buys credits. */
export const OPENROUTER_KEYS_URL = `${SITE}/settings/keys`;
export const OPENROUTER_PRIVACY_URL = `${SITE}/settings/privacy`;

/** Said before somebody signs in, on every surface. */
export const OPENROUTER_NOTICE =
  'What you ask is sent to OpenRouter and on to whoever runs the model. Those who run free models may keep it and train on it; '
  + 'your privacy settings at OpenRouter decide.';

export interface OpenRouterSignIn {
  /** The page to open. */
  url: string;
  /** Kept until the code is there, and never put in an address. */
  verifier: string;
  /** Comes back with the code, where there is an address to come back to. */
  state: string;
}

const base64url = (bytes: Uint8Array): string =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const random = (): string => base64url(crypto.getRandomValues(new Uint8Array(32)));

/** Without `callbackUrl`, OpenRouter shows the person a code to copy, for a computer without a browser. */
export async function beginOpenRouterSignIn(callbackUrl?: string): Promise<OpenRouterSignIn> {
  const verifier = random();
  const state = random();
  const challenge = base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  const url = new URL('/auth', SITE);
  url.searchParams.set('code_challenge', challenge);
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('key_label', 'Cascade');
  if (callbackUrl) {
    url.searchParams.set('callback_url', callbackUrl);
    url.searchParams.set('state', state);
  }
  return { url: url.toString(), verifier, state };
}

/** The key for a code. A code works once, for ten minutes, and only with its verifier. */
export async function openRouterKeyFor(code: string, verifier: string, signal?: AbortSignal, ask: typeof fetch = fetch): Promise<string> {
  let answer: Response;
  const limit = AbortSignal.timeout(30_000);
  try {
    answer = await ask(`${OPENROUTER_API}/auth/keys`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: code.trim(), code_verifier: verifier, code_challenge_method: 'S256' }),
      signal: signal ? AbortSignal.any([signal, limit]) : limit,
    });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new Error('OpenRouter could not be reached. Check the connection and try again.');
  }
  if (answer.status === 400 || answer.status === 403) {
    throw new Error('OpenRouter did not take the code. It works once, for ten minutes. Start again to get a new one.');
  }
  if (!answer.ok) throw new Error(`OpenRouter answered with an error (HTTP ${answer.status}). Try again in a minute.`);
  const { key } = (await answer.json().catch(() => ({}))) as { key?: unknown };
  if (typeof key !== 'string' || !key) throw new Error('OpenRouter sent no key. Try again.');
  return key;
}

/** What OpenRouter says of a key. */
export interface OpenRouterAccount {
  /** Has never bought credits: only free models answer. */
  free: boolean;
  /** Requests to free models today, by its own count (UTC). */
  freeToday?: { used: number; limit: number; remaining: number };
  /** Dollars left of a limit set on the key. */
  keyLimitLeft?: number;
}

export function readOpenRouterAccount(body: unknown): OpenRouterAccount {
  const data = ((body as { data?: unknown } | null)?.data ?? {}) as Record<string, unknown>;
  const today = data['free_model_daily_requests'] as Record<string, unknown> | undefined;
  const count = (field: string): number => (typeof today?.[field] === 'number' ? (today[field] as number) : NaN);
  const freeToday = { used: count('used'), limit: count('limit'), remaining: count('remaining') };
  return {
    free: data['is_free_tier'] === true,
    ...(Object.values(freeToday).every(Number.isFinite) ? { freeToday: { ...freeToday, remaining: Math.max(0, freeToday.remaining) } } : {}),
    ...(typeof data['limit_remaining'] === 'number' ? { keyLimitLeft: data['limit_remaining'] } : {}),
  };
}

/** The account a key belongs to, or null where OpenRouter doesn't take the key. */
export async function openRouterAccount(key: string, ask: typeof fetch = fetch): Promise<OpenRouterAccount | null> {
  const answer = await ask(`${OPENROUTER_API}/key`, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15_000) });
  if (answer.status === 401) return null;
  if (!answer.ok) throw new Error(`OpenRouter answered with an error (HTTP ${answer.status}).`);
  return readOpenRouterAccount(await answer.json());
}

/** The account in lines for a person. */
export function openRouterAccountLines(account: OpenRouterAccount): string[] {
  const today = account.freeToday;
  return [
    account.free ? 'Free account: Cascade uses free models only.' : 'Credits have been bought: every model can be used, and paid ones cost credits.',
    ...(today ? [`Free models today: ${today.remaining} of ${today.limit} requests left. The count starts again at 00:00 UTC.`] : []),
    ...(account.keyLimitLeft !== undefined ? [`Left of this key's own limit: $${account.keyLimitLeft.toFixed(2)}.`] : []),
  ];
}
