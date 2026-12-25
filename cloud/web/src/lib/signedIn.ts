/** Whether somebody was signed in here the last time: only a guess at which page to fetch first. */

const STORAGE_KEY = 'cascade-cloud-signed-in';

export function signedInLast(): boolean {
  try { return localStorage.getItem(STORAGE_KEY) === '1'; } catch { return false; }
}

export function keepSignedIn(on: boolean): void {
  try {
    if (on) localStorage.setItem(STORAGE_KEY, '1'); else localStorage.removeItem(STORAGE_KEY);
  } catch { /* storage blocked: the front page is fetched first */ }
}
