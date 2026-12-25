// A message that needs the browser, under "Run on my desktop" (Settings → Browser): not sent from
// here, but held in a dialog that hands it to the desktop app.

import { useRef, useState } from 'react';
import type { HandoffAttachment } from '../lib/api.js';
import { handoffFiles, switchThenSend } from '../lib/desktopHandoff.js';
import type { SendInput } from './useChatSession.js';

interface Handoff {
  input: SendInput;
  /** Its files go with it: images as bytes, documents as text. Any that can't be read are named. */
  files: HandoffAttachment[];
  missed: string[];
  /** Which dialog this is, and the chat it was opened from: a later answer checks both. */
  seq: number;
  chatId: string | null;
}

interface Chat {
  id: string | null;
  send: (input: SendInput) => void;
  holdWaiting: (id: string) => void;
}

export function useDesktopHandoff(chat: Chat) {
  const [handoff, setHandoff] = useState<Handoff | null>(null);
  const seqRef = useRef(0);
  // The chat as it is now, for an answer that arrives after a render.
  const now = useRef(chat);
  now.current = chat;
  /** What it is for, from the moment it is asked for: its files may still be on their way. */
  const heldRef = useRef<SendInput | null>(null);

  /** It was not sent from here. One that had waited for this waits again. */
  const close = () => {
    seqRef.current += 1;
    const waited = heldRef.current?.waited;
    heldRef.current = null;
    if (waited) now.current.holdWaiting(waited);
    setHandoff(null);
  };

  const open = (input: SendInput) => {
    close(); // one at a time
    heldRef.current = input;
    const seq = seqRef.current;
    const chatId = now.current.id;
    void handoffFiles(input.attachments ?? []).then(({ files, missed }) => {
      if (seqRef.current === seq) setHandoff({ input, files, missed, seq, chatId });
    });
  };

  /**
   * Send it from here after all, once the user's devices have the browser. `dropped`: the dialog
   * was closed meanwhile. `elsewhere`: another chat is on screen now, and it is not sent into that.
   */
  const sendHere = async (switchToDevices: () => Promise<void>): Promise<'sent' | 'failed' | 'dropped' | 'elsewhere'> => {
    if (!handoff) return 'dropped';
    const { input, seq, chatId } = handoff;
    const outcome = await switchThenSend({
      switchToDevices,
      stillWanted: () => seqRef.current === seq && now.current.id === chatId,
      send: () => { close(); now.current.send(input); },
    });
    if (outcome !== 'dropped' || seqRef.current !== seq) return outcome;
    close();
    return 'elsewhere';
  };

  return { handoff, open, close, sendHere };
}
