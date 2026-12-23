// Bringing a user back to "Sign in with Cascade", or to a shared chat, after they sign in.
//
// Signing in always lands on the app's home page (the server's OAuth callback
// redirects there), so the consent page saves where it was first and App
// returns there once someone is signed in. Only those two pages' own paths are
// ever saved or followed, so this can't be used to send anyone elsewhere.

export const OAUTH_AUTHORIZE_PATH = '/oauth/authorize';
const KEY = 'cascade-oauth-return';

function isReturnPath(v: string): boolean {
  return v.startsWith(`${OAUTH_AUTHORIZE_PATH}?`) || /^\/s\/[\w-]{10,64}$/.test(v);
}

export function saveOAuthReturn(pathWithSearch: string): void {
  if (!isReturnPath(pathWithSearch)) return;
  try { sessionStorage.setItem(KEY, pathWithSearch); } catch { /* storage blocked: the user starts the sign-in again */ }
}

/** The saved page, once, or null. */
export function takeOAuthReturn(): string | null {
  let v: string | null = null;
  try {
    v = sessionStorage.getItem(KEY);
    sessionStorage.removeItem(KEY);
  } catch { return null; }
  return v && isReturnPath(v) ? v : null;
}
