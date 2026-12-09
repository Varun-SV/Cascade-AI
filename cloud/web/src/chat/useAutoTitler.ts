import { useEffect, useRef } from 'react';
import { generateLocalTitle } from '../lib/localModel/titler.js';
import { renameConversation } from '../lib/api.js';
import type { ChatMessage } from './useChatSession.js';

interface Options {
  enabled: boolean;
  /**
   * A chat this tab started, from the moment the server has saved it: its first run
   * may still be working. Only such a chat is titled here; one opened from the list
   * keeps the name it has.
   */
  freshId: string | undefined;
  messages: ChatMessage[];
  busy: boolean;
  /** Called after a title lands so the sidebar can refresh. */
  onTitled: () => void;
}

/**
 * With the opt-in on-device model on, names a new chat while its first answer is being
 * written: from the request alone, as soon as the chat exists. It waited for the answer
 * and then for the chat to sit idle, so the sidebar showed a placeholder name for the
 * whole of the run. If that try yields nothing it tries once more, with the answer,
 * once the run ends. The model (and its download) only ever loads if this fires.
 */
export function useAutoTitler({ enabled, freshId, messages, busy, onTitled }: Options) {
  // Titled, or being titled now.
  const doneRef = useRef<Set<string>>(new Set());
  const triesRef = useRef<Map<string, number>>(new Map());

  useEffect(() => {
    if (!enabled || !freshId || doneRef.current.has(freshId)) return;
    const firstUser = messages.find((m) => m.role === 'user')?.content?.trim();
    if (!firstUser) return;
    const reply = messages.find((m) => m.role === 'assistant' && !m.streaming)?.content?.trim() ?? '';
    const tries = triesRef.current.get(freshId) ?? 0;
    // The first try goes at once; the one retry waits for the finished answer.
    if (tries >= 2 || (tries === 1 && (busy || !reply))) return;
    triesRef.current.set(freshId, tries + 1);

    const id = freshId;
    doneRef.current.add(id);
    void (async () => {
      const title = await generateLocalTitle(firstUser, tries === 0 ? '' : reply);
      if (!title) { doneRef.current.delete(id); return; }
      try {
        await renameConversation(id, title);
        onTitled();
      } catch {
        doneRef.current.delete(id);
      }
    })();
  }, [enabled, freshId, messages, busy, onTitled]);
}
