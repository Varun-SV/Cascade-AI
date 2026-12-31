import { flushSync } from 'react-dom';
import { setBeside, setView, store } from '../store/index.js';
import { unsent, writtenIn } from './unsent.js';

/** Goes to the message box of the chat, with the first words there. What the person has written already stays. */
export function beginMessage(words: string, append = false): void {
  const { app } = store.getState();
  const chat = writtenIn(app);
  const before = unsent.of(chat).text;
  if (!before.trim()) unsent.set(chat, { text: words });
  else if (append) unsent.set(chat, { text: before + '\n' + words });
  // At once, and the keyboard with it: what is typed right after the click is part of the message.
  flushSync(() => {
    store.dispatch(setView('chat'));
    if (app.beside === 'wide') store.dispatch(setBeside('open'));
  });
  const box = document.querySelector<HTMLTextAreaElement>('.cx-column textarea');
  box?.focus();
  box?.setSelectionRange(box.value.length, box.value.length);
}

/** A page selection belongs beside whatever the user has already typed. */
export const askAboutSite = (words: string): void => beginMessage(words, true);
