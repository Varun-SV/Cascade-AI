import { useSyncExternalStore } from 'react';
import type { ChatAttachmentRef, ComposerDraft } from '../store/index.js';

/** What is in the message box, not sent yet. */
interface Unsent {
  text: string;
  /** Kept by the local backend from when they were added. */
  files: ChatAttachmentRef[];
  uploading: boolean;
  problem: string | null;
  /** The saved draft it was filled with, if any (composerStep in drafts.ts). */
  draft: ComposerDraft | undefined;
}

let now: Unsent = { text: '', files: [], uploading: false, problem: null, draft: undefined };
const watching = new Set<() => void>();

/**
 * Kept apart from the box, which goes when another view or the agents take its place: what was
 * typed, its pictures and one still on its way are there again when it comes back.
 */
export const unsent = {
  now: (): Unsent => now,
  set: (some: Partial<Unsent>): void => { now = { ...now, ...some }; for (const tell of watching) tell(); },
};
export const useUnsent = (): Unsent => useSyncExternalStore((tell) => { watching.add(tell); return () => { watching.delete(tell); }; }, unsent.now);
