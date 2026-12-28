// Going from one chat to another, and from one project to another: from the sidebar, the start page and the palette.

import type { Socket } from 'socket.io-client';
import { useAppDispatch, useAppSelector, loadTranscript, setView, setWorkspacePath, store, type RuntimeSession } from '../store/index.js';
import { leaveSession, openSession } from '../utils/sessionLoad.js';
import { newChatView } from './new-chat.js';
import { rememberFolder, sameFolder } from './projects.js';

/** Of several opened one after the other, the last is the one that is wanted. */
let wanted = 0;

export function useChats(socket: Socket | null) {
  const dispatch = useAppDispatch();
  const workspacePath = useAppSelector((s) => s.app.workspacePath);

  /** Makes a folder the one the runs work in. When it can't be, the app has said why, and all stays. */
  const openFolder = async (folder: string): Promise<boolean> => {
    if (workspacePath && sameFolder(folder, workspacePath)) return true;
    if (!((await window.cascade?.setWorkspace(folder)) ?? { ok: true }).ok) return false;
    dispatch(setWorkspacePath(folder));
    rememberFolder(folder);
    return true;
  };

  /** An empty chat under a new id, which the first message saves. The one on screen is left, so its words don't come into this one. */
  const newChat = (): void => {
    const { activeSessionId, sessionId, view } = store.getState().app;
    const left = activeSessionId ?? sessionId;
    if (left) leaveSession(socket, left);
    dispatch(loadTranscript({ sessionId: crypto.randomUUID(), messages: [] }));
    const next = newChatView(view);
    if (next) dispatch(setView(next));
  };

  /**
   * A chat of another project works in that one's folder: opened first, or the next message would go to
   * work in this one. Where that can't be, the chat can still be read, and says where a message would work.
   */
  const openChat = async (chat: RuntimeSession): Promise<void> => {
    if (store.getState().app.view !== 'code') dispatch(setView('chat'));
    const mine = ++wanted;
    if (chat.workspacePath) await openFolder(chat.workspacePath);
    if (mine === wanted) await openSession(socket, chat.sessionId);
  };

  const newChatIn = async (folder: string): Promise<void> => { if (await openFolder(folder)) newChat(); };

  /** Asks for a folder, and starts a chat in it. */
  const chooseFolder = async (): Promise<void> => {
    const folder = await window.cascade?.selectDirectory();
    if (folder) await newChatIn(folder);
  };

  return { openChat, newChat, newChatIn, chooseFolder };
}
