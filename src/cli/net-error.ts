// ─────────────────────────────────────────────
//  Cascade AI — Saying why a request failed
// ─────────────────────────────────────────────
//
//  Node's fetch reports every network failure as "fetch failed", with the
//  reason (ENOTFOUND, ECONNREFUSED, a proxy's refusal) tucked away in
//  `cause`. Printed as it is, a login on a machine with no route to the
//  server and one behind a dead proxy read the same. This finds the reason
//  and names the host and the proxy, if any, the request went through.

import type { ProviderConfig } from '../types.js';
import { redactProxyUrl, resolveProxy } from '../utils/proxy.js';

/** The innermost reason a request failed: an error code where Node gives one, else the message. */
export function causeOf(err: unknown): { code?: string; message: string } {
  const seen = new Set<unknown>();
  let cur: unknown = err;
  let best: { code?: string; message: string } = { message: err instanceof Error ? err.message : String(err) };
  while (cur && typeof cur === 'object' && !seen.has(cur)) {
    seen.add(cur);
    const e = cur as { code?: unknown; message?: unknown; cause?: unknown; errors?: unknown };
    if (typeof e.code === 'string' && e.code) return { code: e.code, message: typeof e.message === 'string' ? e.message : e.code };
    if (typeof e.message === 'string' && e.message && e.message !== 'fetch failed') best = { message: e.message };
    // Happy Eyeballs: every address failed, each with its own error.
    if (Array.isArray(e.errors) && e.errors.length) { cur = e.errors[0]; continue; }
    cur = e.cause;
  }
  return best;
}

/** True when the request never got an answer: no route, refused, timed out, a proxy in the way. */
export function isNetworkFailure(err: unknown): boolean {
  if (err instanceof TypeError && err.message === 'fetch failed') return true;
  const { code } = causeOf(err);
  return !!code && /^(E[A-Z]+|UND_ERR_[A-Z_]+|CERT_[A-Z_]+|UNABLE_TO_[A-Z_]+|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN)$/.test(code);
}

function hostOf(url: string): string {
  try { return new URL(url).host; } catch { return url; }
}

/** "ENOTFOUND", or "ECONNREFUSED through proxy http://127.0.0.1:9": why `url` could not be reached. */
export function unreachableReason(url: string, err: unknown, env: NodeJS.ProcessEnv = process.env): string {
  const { code, message } = causeOf(err);
  const proxy = resolveProxy(url, env);
  return `${code ?? message}${proxy ? ` through proxy ${redactProxyUrl(proxy.url)}` : ''}`;
}

/** "Could not reach cascadeai.in: ENOTFOUND (check your network or proxy setting)". */
export function unreachableText(url: string, err: unknown, env: NodeJS.ProcessEnv = process.env): string {
  return `Could not reach ${hostOf(url)}: ${unreachableReason(url, err, env)} (check your network or proxy setting)`;
}

/** An error from a Cascade Cloud request, for a person: the host and the cause when the network failed. */
export function cloudErrorText(err: unknown, serverUrl: string, env: NodeJS.ProcessEnv = process.env): string {
  if (isNetworkFailure(err)) return unreachableText(serverUrl, err, env);
  return err instanceof Error ? err.message : String(err);
}

// ── A provider that "is not available or unreachable" ──

/** The settings section a key is entered in (the old name, "Settings > Providers", is gone). */
export const KEYS_SECTION = '/settings → Models & keys';

const KEY_ENV: Partial<Record<string, string>> = { openai: 'OPENAI_API_KEY', anthropic: 'ANTHROPIC_API_KEY', gemini: 'GOOGLE_API_KEY', openrouter: 'OPENROUTER_API_KEY' };

/** The request that lists a cloud provider's models: answered only with a working key. */
export function modelsRequestFor(p: Pick<ProviderConfig, 'type' | 'apiKey' | 'authToken' | 'baseUrl'>): { url: string; headers: Record<string, string> } | null {
  const trim = (u: string) => u.replace(/\/+$/, '');
  switch (p.type) {
    case 'openai':
      return { url: `${trim(p.baseUrl || 'https://api.openai.com/v1')}/models`, headers: { authorization: `Bearer ${p.apiKey ?? ''}` } };
    case 'anthropic': {
      const base = trim(p.baseUrl || 'https://api.anthropic.com');
      return {
        url: `${base.endsWith('/v1') ? base : `${base}/v1`}/models`,
        headers: { 'anthropic-version': '2023-06-01', ...(p.authToken ? { authorization: `Bearer ${p.authToken}` } : { 'x-api-key': p.apiKey ?? '' }) },
      };
    }
    case 'gemini':
      return { url: 'https://generativelanguage.googleapis.com/v1beta/models', headers: { 'x-goog-api-key': p.apiKey ?? '' } };
    // Its list of models is open to anybody; this is not.
    case 'openrouter':
      return { url: 'https://openrouter.ai/api/v1/key', headers: { authorization: `Bearer ${p.apiKey ?? ''}` } };
    default:
      return null;
  }
}

/**
 * Why a cloud provider can't be used, found by asking it for its model list:
 * the key was refused, or the host could not be reached (and through which
 * proxy). Null when it answered normally, or for a provider this can't ask.
 */
export async function diagnoseProvider(
  p: Pick<ProviderConfig, 'type' | 'apiKey' | 'authToken' | 'baseUrl'>,
  fetchImpl: typeof fetch = fetch,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string | null> {
  const req = modelsRequestFor(p);
  if (!req) return null;
  try {
    const res = await fetchImpl(req.url, { headers: req.headers, signal: AbortSignal.timeout(8_000) });
    if (res.status === 401 || res.status === 403) {
      const envName = KEY_ENV[p.type];
      return `the API key was rejected (${res.status}). Check it in ${KEYS_SECTION}${envName ? ` or the ${envName} environment variable` : ''}`;
    }
    if (!res.ok) return `${hostOf(req.url)} answered ${res.status} when asked for its models`;
    return null;
  } catch (err) {
    return `could not reach ${hostOf(req.url)} (${unreachableReason(req.url, err, env)})`;
  }
}

/** The words a provider error from the core uses for where keys are set, as the CLI calls it. */
export function cliProviderText(message: string): string {
  return message.replace(/Settings\s*>\s*Providers/g, KEYS_SECTION);
}

const UNREACHABLE = /provider '([\w-]+)' is not available or unreachable\.(?: Check that the provider is running and accessible\.)?/;

/**
 * A start-up error, with "not available or unreachable" replaced by the reason
 * where the provider can be asked: a rejected key and a network that can't
 * reach it are told apart.
 */
export async function explainStartupError(
  message: string,
  providers: ProviderConfig[],
  diagnose: (p: ProviderConfig) => Promise<string | null> = (p) => diagnoseProvider(p),
): Promise<string> {
  const text = cliProviderText(message);
  const m = UNREACHABLE.exec(text);
  if (!m) return text;
  const provider = providers.find((p) => p.type === m[1]);
  if (!provider) return text.replace(UNREACHABLE, `provider '${m[1]}' is not configured: add its key in ${KEYS_SECTION}.`);
  const reason = await diagnose(provider).catch(() => null);
  return reason ? text.replace(UNREACHABLE, `provider '${m[1]}': ${reason}.`) : text;
}
