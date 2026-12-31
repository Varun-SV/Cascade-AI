// What the user says to a run that is going on: over the socket to the engine (Cascade.steer), and
// how each message stands back to the page.
//
//   chat:steer    { runId, id, text, as? }   the page names each message; its name again sets a new course for it
//   chat:unsteer  { runId, id }              taken back, while nobody has started on it
//   chat:unsteer  { conversationId, id }     the same for one that waits with no run to say it to (socket.ts)
//   chat:steered  { runId, conversationId, id, text, status, answer?, to?, late? }
//   chat:unsteered { runId, conversationId, id }   it is not waiting any more: taken back, or saved as a turn of its own; to every tab of the user's
//   chat:run      { …, waited? }              the turn is something that waited, by its name

import { withAdded, type Cascade, type SteerUpdate } from '#cascade-ai';
import type { CloudMessage } from './db.js';
import type { RunSocket } from './runs.js';

/** Characters in one message, and messages in one run. Each may need a call on the user's key. */
const MAX_TEXT = 100_000;
const MAX_MESSAGES = 100;

/** What a chat remembers of the messages that waited in it, for a tab that still has one on its list. */
interface ChatList {
  /** It is a turn of its own by now, or was taken back. */
  notToGo(id: string): boolean;
  takeBack(id: string): void;
}

/** Listens from the moment a run is asked for. What is said before the engine is at work waits until it is. */
export function listenToUser(socket: RunSocket, runId: string | undefined): {
  /** The engine is running, for this chat: it hears what was said so far, and what is said from now on. */
  start(cascade: Pick<Cascade, 'on' | 'steer' | 'unsteer' | 'steered'>, conversationId: string, chat: ChatList): void;
  stop(): void;
} {
  let act: ((what: () => void) => void) | undefined;
  let engine: { cascade: Pick<Cascade, 'steer' | 'unsteer' | 'steered'>; conversationId: string; chat: ChatList } | undefined;
  const early: Array<() => void> = [];
  let heard = 0;
  const later = (what: () => void) => { if (act) act(what); else early.push(what); };
  const idOf = (d: unknown): string | undefined => {
    const { runId: forRun, id } = (d ?? {}) as { runId?: unknown; id?: unknown };
    return runId && forRun === runId && typeof id === 'string' && id && id.length <= 100 ? id : undefined;
  };

  const gone = (id: string) => socket.emit('chat:unsteered', { conversationId: engine!.conversationId, runId, id });
  const onSteer = (d: unknown) => {
    const id = idOf(d);
    const { text, as } = (d ?? {}) as { text?: unknown; as?: unknown };
    if (!id || typeof text !== 'string' || !text.trim() || text.length > MAX_TEXT || ++heard > MAX_MESSAGES) return;
    later(() => {
      if (engine!.chat.notToGo(id)) gone(id);
      else engine!.cascade.steer(text, { id, ...(as === 'change' || as === 'next' ? { as } : {}) });
    });
  };
  const onUnsteer = (d: unknown) => {
    const id = idOf(d);
    if (!id) return;
    // Only a run that has started on it says no: one it never heard of is simply gone.
    later(() => {
      const { cascade, chat } = engine!;
      if (cascade.steered().some((s) => s.id === id) && !cascade.unsteer(id)) return;
      chat.takeBack(id);
      gone(id);
    });
  };
  socket.on('chat:steer', onSteer);
  socket.on('chat:unsteer', onUnsteer);

  return {
    start(cascade, conversationId, chat) {
      engine = { cascade, conversationId, chat };
      cascade.on('steer', (update: SteerUpdate) => socket.emit('chat:steered', { conversationId, runId, ...update }));
      act = (what) => what();
      for (const what of early.splice(0)) what();
    },
    stop() {
      socket.off('chat:steer', onSteer);
      socket.off('chat:unsteer', onUnsteer);
    },
  };
}

/** A chat's messages with what the user added while an answer was being worked on, as part of what they had asked. */
export function asAsked<T extends Pick<CloudMessage, 'role' | 'content' | 'steered'>>(messages: readonly T[]): T[] {
  return messages.map((m, i) => (m.role === 'user' && messages[i + 1]?.steered ? { ...m, content: withAdded(m.content, messages[i + 1]!.steered) } : m));
}
