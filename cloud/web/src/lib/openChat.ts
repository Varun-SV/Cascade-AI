/** The chat open in this tab: a refresh comes back to it, not to an empty one. */

const STORAGE_KEY = 'cascade.openChat';

export function openChat(): string | null {
  try { return sessionStorage.getItem(STORAGE_KEY); } catch { return null; }
}

export function keepOpenChat(id: string | undefined): void {
  try {
    if (id) sessionStorage.setItem(STORAGE_KEY, id); else sessionStorage.removeItem(STORAGE_KEY);
  } catch { /* storage blocked: a refresh starts on a new chat, as it did */ }
}
