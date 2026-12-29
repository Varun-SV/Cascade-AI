// Which chat this tab shows. Reading one takes a moment, and several things ask for one: a click, a link,
// a refresh, a run left going in a tab that was closed. The one asked for last is shown, whichever arrives
// last, and a run never takes the place of a chat someone asked for.

import { useCallback, useEffect, useRef, useState } from 'react';
import { keepOpenChat, openChat } from '../lib/openChat.js';

export function useOpenChat<T>({ ready, here, ranOn, ...given }: {
  /** Someone is signed in: chats can be read. */
  ready: boolean;
  /** The chat on screen, by its id, or by that of the run it is waiting for. */
  here: string | undefined;
  /** A run came back to this page while it shows no chat: the chat it belongs to. */
  ranOn: string | undefined;
  read: (id: string) => Promise<T>;
  show: (id: string, chat: T) => void;
  /** A chat asked for from outside the list is not there any more. */
  gone: () => void;
}) {
  const app = useRef(given);
  app.current = given;
  const asked = useRef(0);
  const [opening, setOpening] = useState<string | null>(null);

  const open = useCallback(async (id: string): Promise<void> => {
    const mine = ++asked.current;
    setOpening(id);
    try {
      const chat = await app.current.read(id);
      if (mine === asked.current) app.current.show(id, chat);
    } catch (e) {
      // Of one that nobody waits for any more, nobody needs to hear.
      if (mine === asked.current) throw e;
    } finally {
      if (mine === asked.current) setOpening(null);
    }
  }, []);
  /** From a notification, a link, or a run: nobody is waiting for the answer. */
  const openFromOutside = useCallback((id: string) => { open(id).catch(() => app.current.gone()); }, [open]);
  /** No chat: a new one. */
  const leave = useCallback(() => { asked.current++; setOpening(null); }, []);

  // As the page loads: the chat a link names, or else the one this tab had open before a refresh.
  const [first] = useState(() => {
    const linked = new URLSearchParams(window.location.search).get('chat');
    return linked ? { id: linked, linked: true } : { id: openChat(), linked: false };
  });
  const [comingBack, setComingBack] = useState(!first.linked && first.id !== null);
  const begun = useRef(false);
  useEffect(() => {
    if (!ready || begun.current || !first.id) return;
    begun.current = true;
    if (first.linked) {
      window.history.replaceState(window.history.state, '', window.location.pathname + window.location.hash);
      openFromOutside(first.id);
    } else {
      open(first.id).catch(() => {}).finally(() => setComingBack(false));
    }
  }, [ready, first, open, openFromOutside]);
  useEffect(() => { if (ready && !comingBack && !opening) keepOpenChat(here); }, [ready, comingBack, opening, here]);

  const taken = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!ranOn || opening || comingBack || taken.current === ranOn) return;
    taken.current = ranOn; // once: it may be gone
    openFromOutside(ranOn);
  }, [ranOn, opening, comingBack, openFromOutside]);

  return { open, openFromOutside, leave, opening, comingBack };
}
