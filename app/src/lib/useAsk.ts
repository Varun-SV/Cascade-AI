// Sending a message, from the chat or beside the code: as a new run, or to the one going on.

import type { Socket } from 'socket.io-client';
import { useAppDispatch, useAppSelector, appendMessage, runStarted, saidChanged, setSessionId, store, type ChatAttachmentRef } from '../store/index.js';
import { isOpening } from './goes-now.js';
import { loadThinkingLevel, thinkingField } from './thinking.js';

export function useAsk(socket: Socket | null) {
  const dispatch = useAppDispatch();
  const { sessionId, activeSessionId, runActive, runSessionId, forceTier, place, workspacePath, activeModel, said } = useAppSelector((s) => s.app);
  const here = activeSessionId ?? sessionId;

  /** A new run in the session on screen. The app names a new session, so a run can be stopped, and listed, from the start. */
  const ask = (prompt: string, { files = [], model = activeModel.chat, waited, complete = false }: { files?: ChatAttachmentRef[]; model?: string; waited?: string; complete?: boolean } = {}): string => {
    const sid = sessionId ?? crypto.randomUUID();
    if (!sessionId) dispatch(setSessionId(sid));
    const at = Date.now();
    dispatch(appendMessage({ id: crypto.randomUUID(), role: 'user', content: prompt, timestamp: at, ...(files.length ? { attachments: files } : {}) }));
    dispatch(appendMessage({ id: crypto.randomUUID(), role: 'assistant', content: '', timestamp: at, streaming: true }));
    socket?.emit('cascade:run', {
      prompt, model, sessionId: sid,
      ...(complete ? { completeIn: place === 'here' ? 'folder:' + workspacePath : 'sandbox:' + place } : {}),
      ...(forceTier !== 'auto' ? { forceTier } : {}),
      ...(place !== 'here' ? { sandbox: place } : {}),
      ...thinkingField(loadThinkingLevel(), false), // Azure ignores it
      ...(files.length ? { attachmentIds: files.map((f) => f.id) } : {}),
      ...(waited ? { waited } : {}), // another window may have it on its list too
    });
    dispatch(runStarted({ sessionId: sid, completeAutonomous: complete }));
    return sid;
  };

  /** Something said while a run is going: to it, or, where it is another session's, for when that is over. */
  const say = (text: string): void => {
    const sid = here ?? crypto.randomUUID();
    if (!here) dispatch(setSessionId(sid));
    const id = crypto.randomUUID();
    if (sid !== runSessionId) { dispatch(saidChanged({ type: 'say', said: { id, text, sessionId: sid, status: 'next', waiting: 'goes' } })); return; }
    dispatch(saidChanged({ type: 'say', said: { id, text, sessionId: sid, status: 'sorting' } }));
    socket?.emit('session:steer', { message: text, sessionId: sid, id });
  };

  const setCourse = (id: string, as: 'change' | 'next'): void => {
    const one = said.find((s) => s.id === id);
    if (one) socket?.emit('session:steer', { message: one.text, sessionId: one.sessionId, id, as });
  };

  const takeBack = (id: string): void => {
    const one = said.find((s) => s.id === id);
    if (!one) return;
    // Once its run is over nobody can have started on it. Until then the run may, and says so.
    if (one.waiting) dispatch(saidChanged({ type: 'gone', id }));
    socket?.emit('session:unsteer', { sessionId: one.sessionId, id }); // another window may have it on its list too
  };

  /** One that waited goes now, as a run of its own. */
  const sendWaiting = (id: string): void => {
    const one = said.find((s) => s.id === id);
    if (!one || runActive || one.sessionId !== sessionId || isOpening(store.getState().app)) return;
    dispatch(saidChanged({ type: 'gone', id }));
    ask(one.text, { waited: id });
  };

  return {
    ask, say, setCourse, takeBack, sendWaiting,
    /** A run is going, in whichever session. */
    running: runActive,
    saidHere: said.filter((s) => s.sessionId === here),
  };
}
