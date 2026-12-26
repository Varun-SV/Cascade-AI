// "Sign in with OpenRouter" on the web. All of it happens in this page: OpenRouter gives the key to the
// browser, which keeps it with the others. The server never sees the sign-in.

import { beginOpenRouterSignIn } from '@cascade/openrouter';
import { savePendingPrompt } from './pendingPrompt.js';
import type { ProviderConfig } from './types.js';

const PENDING = 'cascade-cloud-openrouter';
const COMPOSER = 'textarea[aria-label="Message Cascade"]';

/** OpenRouter comes back only to an https address or to this computer, and browsers do the arithmetic only there. */
export const canSignInToOpenRouter = (): boolean => window.isSecureContext && !!window.crypto?.subtle;

/** Leaves for OpenRouter. What was being written waits for the way back. */
export async function goToOpenRouter(go: (url: string) => void = (url) => window.location.assign(url)): Promise<void> {
  const { url, verifier, state } = await beginOpenRouterSignIn(`${window.location.origin}/`);
  sessionStorage.setItem(PENDING, JSON.stringify({ verifier, state }));
  const draft = document.querySelector<HTMLTextAreaElement>(COMPOSER)?.value ?? '';
  if (draft.trim()) savePendingPrompt(draft);
  go(url);
}

function begunHere(): { verifier?: unknown; state?: unknown } | null {
  try { return JSON.parse(sessionStorage.getItem(PENDING) ?? 'null') as { verifier?: unknown; state?: unknown } | null; } catch { return null; }
}

/** What the browser came back with from a sign-in begun in this tab, once: the address is cleaned of it. */
export function takeOpenRouterReturn(): { code: string; verifier: string } | 'refused' | null {
  const params = new URLSearchParams(window.location.search);
  const code = params.get('code');
  const refused = params.has('error');
  if (!code && !refused) return null;
  const begun = begunHere();
  // Not begun here: somebody else's address, or one opened again. It is left alone and does nothing.
  if (typeof begun?.verifier !== 'string') return null;
  if (code && params.get('state') !== begun.state) return null;
  sessionStorage.removeItem(PENDING);
  for (const name of ['code', 'state', 'error', 'error_description']) params.delete(name);
  window.history.replaceState(window.history.state, '', `${window.location.pathname}${params.size ? `?${params}` : ''}${window.location.hash}`);
  return code ? { code, verifier: begun.verifier } : 'refused';
}

/** The keys with this one in place of an earlier one from OpenRouter. */
export const withOpenRouterKey = (keys: ProviderConfig[], apiKey: string): ProviderConfig[] =>
  [...keys.filter((one) => one.type !== 'openrouter'), { type: 'openrouter', apiKey }];
