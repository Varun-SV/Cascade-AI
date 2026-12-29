// Where one is on a phone: on one of the four pages, or in a chat that lies over them. A refresh comes back to it.

export const PHONE_TABS = ['runs', 'chats', 'inbox', 'devices'] as const;
export type PhoneTab = (typeof PHONE_TABS)[number];
export interface PhoneScreen { tab: PhoneTab; chat: boolean }

const STORAGE_KEY = 'cascade.phoneScreen';

/** Null for a tab that was opened just now. */
export function phoneScreen(): PhoneScreen | null {
  try {
    const kept = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? 'null') as Partial<PhoneScreen> | null;
    return kept && PHONE_TABS.includes(kept.tab as PhoneTab) ? { tab: kept.tab as PhoneTab, chat: kept.chat === true } : null;
  } catch { return null; }
}

export function keepPhoneScreen(screen: PhoneScreen): void {
  try { sessionStorage.setItem(STORAGE_KEY, JSON.stringify(screen)); } catch { /* storage blocked: a refresh starts on Runs */ }
}
