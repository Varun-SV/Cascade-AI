// Bringing a user back to "Sign in with Cascade" after they sign in.
//
// Signing in always lands on the app's home page (the server's OAuth callback
// redirects there), so the consent page saves where it was first and App
// returns there once someone is signed in. Only the consent page's own path is
// ever saved or followed, so this can't be used to send anyone elsewhere.

export const OAUTH_AUTHORIZE_PATH = '/oauth/authorize';
const KEY = 'cascade-oauth-return';

function isConsentPath(v: string): boolean {
  return v.startsWith(`${OAUTH_AUTHORIZE_PATH}?`) && !v.startsWith('//');
}

export function saveOAuthReturn(pathWithSearch: string): void {
  if (!isConsentPath(pathWithSearch)) return;
  try { sessionStorage.setItem(KEY, pathWithSearch); } catch { /* storage blocked: the user starts the sign-in again */ }
}

/** The saved consent page, once, or null. */
export function takeOAuthReturn(): string | null {
  let v: string | null = null;
  try {
    v = sessionStorage.getItem(KEY);
    sessionStorage.removeItem(KEY);
  } catch { return null; }
  return v && isConsentPath(v) ? v : null;
}
