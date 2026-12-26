// A message's id changes under it: the answer being written has none of its own, the finished one gets one
// here, and the server gives both the question and the answer theirs. What it is on the page by must not
// change with it, or the page takes it for a new one: the old fades out while the new comes in below it.

import type { ChatMessage } from './useChatSession.js';

export const keyOf = (message: ChatMessage): string => message.key ?? message.id;

/**
 * `after` is `before` read again, in the same chat. Whatever was there keeps its key: by its id, or, for what
 * had only an id of this page's, by its place: the same question, or the answer that follows the same question.
 */
export function keepKeys(before: readonly ChatMessage[], after: readonly ChatMessage[]): ChatMessage[] {
  const byId = new Map(before.map((message) => [message.id, message]));
  const stays = new Set(after.map((message) => message.id));
  let sameSoFar = true;
  return after.map((message, i) => {
    const there = before[i];
    const saved = sameSoFar && there?.unsaved && !stays.has(there.id) && there.role === message.role
      && (message.role === 'assistant' || there.content === message.content) ? there : undefined;
    const was = byId.get(message.id) ?? saved;
    sameSoFar = was !== undefined && was === there;
    return was && keyOf(was) !== keyOf(message) ? { ...message, key: keyOf(was) } : message;
  });
}
