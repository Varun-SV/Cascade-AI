import { useSyncExternalStore } from 'react';
import type { AppState, ChatAttachmentRef, ComposerDraft } from '../store/index.js';

/** What is in the message box of a chat, not sent yet. */
interface Unsent {
  text: string;
  /** Kept by the local backend from when they were added. */
  files: ChatAttachmentRef[];
  uploading: boolean;
  problem: string | null;
  /** The saved draft it was filled with, if any. */
  draft: ComposerDraft | undefined;
}

const NOTHING: Unsent = { text: '', files: [], uploading: false, problem: null, draft: undefined };
const byChat = new Map<string, Unsent>();
const watching = new Set<() => void>();

/**
 * Kept apart from the box, which goes when another view or the agents take its place, and for each
 * chat by itself: what was typed, its pictures and one still on its way are there again when that
 * chat is, and never in another one.
 */
export const unsent = {
  of: (chat: string): Unsent => byChat.get(chat) ?? NOTHING,
  set: (chat: string, some: Partial<Unsent>): void => { byChat.set(chat, { ...unsent.of(chat), ...some }); for (const tell of watching) tell(); },
  /** A draft waits in this chat (lib/drafts.ts): whether it still has to be put into its box. What was made of it there since is left alone. */
  lacks: (chat: string, draft: ComposerDraft | undefined): draft is ComposerDraft => !!draft && unsent.of(chat).draft !== draft,
};
export const useUnsent = (chat: string): Unsent => useSyncExternalStore((tell) => { watching.add(tell); return () => { watching.delete(tell); }; }, () => unsent.of(chat));

/**
 * The chat that is written in. One that nothing was said in yet is like the next such: what is typed
 * there goes along when another folder is opened, or a new chat is asked for once more.
 */
export function writtenIn({ activeSessionId, sessionId, messages, sessions, composerDrafts }: Pick<AppState, 'activeSessionId' | 'sessionId' | 'messages' | 'sessions' | 'composerDrafts'>): string {
  const id = activeSessionId ?? sessionId ?? '';
  return messages.length || composerDrafts[id] || sessions.some((s) => s.sessionId === id) ? id : 'new';
}
