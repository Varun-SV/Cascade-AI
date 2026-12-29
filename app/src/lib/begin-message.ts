import { setBeside, setView, store } from '../store/index.js';
import { unsent, writtenIn } from './unsent.js';

/** Goes to the message box of the chat, with the first words there. What the person has written already stays. */
export function beginMessage(words: string): void {
  const { app } = store.getState();
  const chat = writtenIn(app);
  if (!unsent.of(chat).text.trim()) unsent.set(chat, { text: words });
  store.dispatch(setView('chat'));
  if (app.beside === 'wide') store.dispatch(setBeside('open'));
  // It may only be there once the view has changed.
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const box = document.querySelector<HTMLTextAreaElement>('.cx-column textarea');
    box?.focus();
    box?.setSelectionRange(box.value.length, box.value.length);
  }));
}
