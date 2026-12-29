// Going from one chat to another, and from one project to another: from the sidebar, the start page and the palette.

import type { Socket } from 'socket.io-client';
import { useAppDispatch, loadTranscript, setOpening, setView, setWorkspacePath, store, type ChatMessage, type RuntimeSession } from '../store/index.js';
import { leaveSession, openSession } from '../utils/sessionLoad.js';
import { chatView } from './new-chat.js';
import { rememberFolder, sameFolder } from './projects.js';

/** Of several opened one after the other, the last is the one that is wanted. */
let wanted = 0;
/** The folder being opened, if any. One at a time: which one is open is known only when that is done. */
let folder: Promise<unknown> = Promise.resolve();

export function useChats(socket: Socket | null) {
  const dispatch = useAppDispatch();

  /** From here until the last one asked for is there, nothing is sent (isOpening in goes-now.ts). */
  const begin = (): number => { dispatch(setOpening(true)); return ++wanted; };
  const end = (mine: number): void => { if (mine === wanted) dispatch(setOpening(false)); };

  /**
   * Makes a folder the one the runs work in, if what it is for is wanted still when its turn comes. When
   * it can't be, the app has said why, and all stays.
   */
  const openFolder = (path: string, mine: number): Promise<boolean> => {
    const done = folder.then(async () => {
      if (mine !== wanted) return false;
      const { workspacePath } = store.getState().app;
      if (workspacePath && sameFolder(path, workspacePath)) return true;
      if (!((await window.cascade?.setWorkspace(path)) ?? { ok: true }).ok) return false;
      dispatch(setWorkspacePath(path));
      rememberFolder(path);
      return true;
    });
    folder = done.catch(() => undefined);
    return done;
  };

  const intoView = (): void => { const next = chatView(store.getState().app); if (next) dispatch(setView(next)); };

  /** Shows a chat that is at hand already, in the folder that is open. The one on screen is left, so its words don't come into this one. */
  const show = (sessionId: string, messages: ChatMessage[]): void => {
    const mine = begin();
    void folder.then(() => end(mine)); // one asked for before may still be opening
    const before = store.getState().app;
    const left = before.activeSessionId ?? before.sessionId;
    if (left) leaveSession(socket, left);
    dispatch(loadTranscript({ sessionId, messages }));
    intoView();
  };
  /** An empty chat under a new id, which the first message saves: where the chat on screen is. */
  const emptyChat = (): void => show(crypto.randomUUID(), []);
  /** The same, as it is asked for by name: in the chat view, whatever is on screen. An empty chat beside code looks as if nothing had happened. */
  const newChat = (): void => { dispatch(setView('chat')); emptyChat(); };

  /**
   * A chat of another project works in that one's folder: opened first, or the next message would go to
   * work in this one. Where that can't be, the chat can still be read, and says where a message would work.
   */
  const openChat = async (chat: RuntimeSession): Promise<void> => {
    intoView();
    const mine = begin();
    try {
      if (chat.workspacePath) await openFolder(chat.workspacePath, mine);
      if (mine === wanted) await openSession(socket, chat.sessionId);
    } finally { end(mine); }
  };

  /** Goes on in another folder. Whether that is so: it could be opened, and nothing else was asked for since. */
  const goToFolder = async (path: string): Promise<boolean> => {
    const mine = begin();
    let opened = false;
    try { opened = await openFolder(path, mine); } finally { end(mine); }
    return opened && mine === wanted;
  };

  const newChatIn = async (path: string): Promise<void> => { if (await goToFolder(path)) newChat(); };

  /** Asks for a folder, and starts a chat in it. */
  const chooseFolder = async (): Promise<void> => {
    const folder = await window.cascade?.selectDirectory();
    if (folder) await newChatIn(folder);
  };

  return { openChat, show, emptyChat, newChat, newChatIn, goToFolder, chooseFolder };
}
