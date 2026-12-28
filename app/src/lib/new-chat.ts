import type { ViewMode } from '../store/index.js';

/**
 * Where "New chat" leaves you. The chat and the code have a message box, so the
 * fresh one starts where you are; any other view (Insights, Browser) has nowhere
 * to type, so it opens Chat. Null where the view stays as it is.
 */
export function newChatView(view: ViewMode): ViewMode | null {
  return view === 'chat' || view === 'code' ? null : 'chat';
}
