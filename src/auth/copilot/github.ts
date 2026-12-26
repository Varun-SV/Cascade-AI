// Signing in with GitHub for Copilot: the code that somebody types in at github.com/login/device
// (terminal and desktop app), the redirect of a web app, and renewing what either gave.
// Nothing here keeps or logs a token.

import { CopilotError } from '../../providers/copilot/errors.js';
import { proxyFetch } from '../../utils/proxy.js';

export type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

const DEVICE_URL = 'https://github.com/login/device/code';
const TOKEN_URL = 'https://github.com/login/oauth/access_token';
const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';
/** What the kit, which wants to hear a time, is told of a token that doesn't run out. It asks again after that. */
const NO_END_SECONDS = 8 * 3600;
/** The kit takes only a token that is good for more than an hour: with less than this left it is renewed. */
const RENEW_BEFORE_MS = 70 * 60_000;

export interface GitHubToken {
  accessToken: string;
  /** When it runs out, in ms since 1970; null where the app's tokens don't. */
  expiresAt: number | null;
  /** For the next one. Missing where the app's tokens don't run out. */
  refreshToken?: string;
}
type Lasting = Pick<GitHubToken, 'expiresAt'>;
/** How long the kit is told that a token is good for. */
export const secondsLeft = ({ expiresAt }: Lasting, now = Date.now()): number => (expiresAt === null ? NO_END_SECONDS : Math.floor((expiresAt - now) / 1000));
/** Whether a token is good for long enough as it is. */
export const lastsLongEnough = ({ expiresAt }: Lasting, now = Date.now()): boolean => expiresAt === null || expiresAt - now > RENEW_BEFORE_MS;
export interface DeviceCode { deviceCode: string; userCode: string; url: string; expiresAt: number; intervalMs: number }

async function ask(url: string, body: Record<string, string>, fetchIt: FetchLike, signal?: AbortSignal): Promise<Record<string, unknown>> {
  let res: Response;
  try {
    const limit = AbortSignal.timeout(20_000);
    res = await fetchIt(url, {
      method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      signal: signal ? AbortSignal.any([signal, limit]) : limit,
    });
  } catch (e) {
    signal?.throwIfAborted();
    throw new CopilotError(`GitHub could not be reached (${e instanceof Error ? e.message : String(e)}). Check the connection and try again.`, 'unavailable');
  }
  const answer = await res.json().catch(() => null) as Record<string, unknown> | null;
  // GitHub says what is wrong with a sign-in in an answer of 200: anything else is somebody in between.
  if (res.status >= 400 || !answer) throw new CopilotError(`GitHub could not be asked (HTTP ${res.status}${typeof answer?.['message'] === 'string' ? `: ${answer['message'].slice(0, 160)}` : ''}). A proxy or firewall may be in the way; otherwise try again shortly.`, 'unavailable', res.status);
  return answer;
}

const inMs = (seconds: unknown, otherwise: number): number => (typeof seconds === 'number' && seconds > 0 ? seconds : otherwise) * 1000;

function tokenFrom(answer: Record<string, unknown>, now: number): GitHubToken | undefined {
  const { access_token: accessToken, refresh_token: refreshToken } = answer;
  if (typeof accessToken !== 'string' || !accessToken) return undefined;
  const next = typeof refreshToken === 'string' && refreshToken ? { refreshToken } : {};
  const ends = typeof answer['expires_in'] === 'number' || 'refreshToken' in next;
  return { accessToken, expiresAt: ends ? now + inMs(answer['expires_in'], NO_END_SECONDS) : null, ...next };
}
const refused = (answer: Record<string, unknown>): string => String(answer['error_description'] ?? answer['error'] ?? 'no reason given').slice(0, 200);

export async function askForDeviceCode(clientId: string, fetchIt: FetchLike = proxyFetch, signal?: AbortSignal, now = Date.now()): Promise<DeviceCode> {
  const answer = await ask(DEVICE_URL, { client_id: clientId, scope: 'offline_access' }, fetchIt, signal);
  const { device_code: deviceCode, user_code: userCode, verification_uri: url } = answer;
  if (typeof deviceCode !== 'string' || typeof userCode !== 'string') throw new CopilotError(`GitHub gave no code to sign in with: ${refused(answer)}`, 'failed');
  return {
    deviceCode, userCode,
    // Opened in a browser, so it has to be GitHub's.
    url: typeof url === 'string' && url.startsWith('https://github.com/') ? url : 'https://github.com/login/device',
    expiresAt: now + inMs(answer['expires_in'], 900), intervalMs: inMs(answer['interval'], 5),
  };
}

const realSleep = (ms: number, signal?: AbortSignal): Promise<void> => new Promise((done, no) => {
  const stop = (): void => { clearTimeout(timer); no(signal!.reason as Error); };
  const timer = setTimeout(() => { signal?.removeEventListener('abort', stop); done(); }, ms);
  signal?.addEventListener('abort', stop, { once: true });
});

/** Waits until the code was typed in at GitHub, and gives the token. */
export async function awaitDevice(clientId: string, code: DeviceCode, options: { fetch?: FetchLike; signal?: AbortSignal; sleep?: typeof realSleep; now?: () => number } = {}): Promise<GitHubToken> {
  const { fetch: fetchIt = proxyFetch, signal, sleep = realSleep, now = Date.now } = options;
  let pause = code.intervalMs;
  while (now() < code.expiresAt) {
    await sleep(pause, signal);
    let answer: Record<string, unknown>;
    // A moment without a connection doesn't end it: somebody may be typing the code just now.
    try { answer = await ask(TOKEN_URL, { client_id: clientId, device_code: code.deviceCode, grant_type: DEVICE_GRANT }, fetchIt, signal); } catch (e) { if (e instanceof CopilotError && e.kind === 'unavailable') continue; throw e; }
    const token = tokenFrom(answer, now());
    if (token) return token;
    const error = answer['error'];
    if (error === 'authorization_pending') continue;
    if (error === 'slow_down') { pause = Math.max(pause + 5000, inMs(answer['interval'], 0)); continue; }
    if (error === 'access_denied') throw new CopilotError('The sign-in was cancelled at GitHub.', 'cancelled');
    if (error === 'expired_token') break;
    throw new CopilotError(`GitHub did not sign in: ${refused(answer)}`, 'failed');
  }
  throw new CopilotError('The code was not used in time. Start again for a new one.', 'cancelled');
}

/** A web app's part: what GitHub sent back with is changed for a token. */
export async function tokenForCode(app: { clientId: string; clientSecret: string; redirectUri: string }, code: string, verifier: string, fetchIt: FetchLike = proxyFetch, now = Date.now()): Promise<GitHubToken> {
  const answer = await ask(TOKEN_URL, { client_id: app.clientId, client_secret: app.clientSecret, code, redirect_uri: app.redirectUri, code_verifier: verifier }, fetchIt);
  const token = tokenFrom(answer, now);
  if (!token) throw new CopilotError(`GitHub did not sign in: ${refused(answer)}`, 'failed');
  return token;
}

/** The next token. Each `refreshToken` is good for one time only. */
export async function renew(clientId: string, refreshToken: string, clientSecret?: string, fetchIt: FetchLike = proxyFetch, now = Date.now()): Promise<GitHubToken> {
  const answer = await ask(TOKEN_URL, { client_id: clientId, ...(clientSecret ? { client_secret: clientSecret } : {}), grant_type: 'refresh_token', refresh_token: refreshToken }, fetchIt);
  const token = tokenFrom(answer, now);
  if (!token) throw new CopilotError(`The GitHub sign-in has run out (${refused(answer)}). Connect GitHub Copilot again.`, 'sign_in_required');
  return token;
}

/** Whose token it is, to show who is signed in. */
export async function whoIs(accessToken: string, fetchIt: FetchLike = proxyFetch): Promise<string> {
  const res = await fetchIt('https://api.github.com/user', { headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${accessToken}`, 'User-Agent': 'cascade-ai' }, signal: AbortSignal.timeout(20_000) }).catch(() => undefined);
  const user = res?.ok ? await res.json().catch(() => null) as { login?: unknown } | null : null;
  return typeof user?.login === 'string' ? user.login : 'your GitHub account';
}
