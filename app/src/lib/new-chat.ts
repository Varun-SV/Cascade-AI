import type { AppState, ViewMode } from '../store/index.js';

/**
 * Where a chat that is asked for is shown, a new one or another. Beside the code, where the chat has its
 * place there; from every other view, and from the code without one, in the chat view: there would be
 * nothing of it to see, and nowhere to type. Null where the view stays as it is.
 */
export function chatView({ view, codeChatVisible }: Pick<AppState, 'view' | 'codeChatVisible'>): ViewMode | null {
  return view === 'chat' || (view === 'code' && codeChatVisible) ? null : 'chat';
}
