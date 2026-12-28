import type { Socket } from 'socket.io-client';
import type { Said } from '@cascade/steering';
import {
  clearApprovals, clearEscalationForSession, finalizeLastMessage, loadTranscript, runEnded, saidChanged, setActiveSessionId, setBackendError, setPendingPlan, store,
  type ChatMessage,
} from '../store/index.js';

interface StoredMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  timestamp: string;
  attachments?: Array<{ id: string; kind: 'image' | 'document'; mime: string; filename: string | null }>;
}

/**
 * Fetch a stored session's transcript from the backend (GET /api/sessions/:id
 * returns the session with its messages) and map it to the UI's ChatMessage
 * shape. System messages are internal — only user/assistant turns are shown.
 * Returns null when the backend is unreachable or the session is gone.
 */
export async function fetchSessionTranscript(
  backendPort: number,
  authToken: string,
  sessionId: string,
): Promise<ChatMessage[] | null> {
  try {
    const res = await fetch(`http://localhost:${backendPort}/api/sessions/${sessionId}`, {
      headers: { Authorization: `Bearer ${authToken}` },
    });
    if (!res.ok) return null;
    const session = (await res.json()) as { messages?: StoredMessage[] };
    return (session.messages ?? [])
      .filter((m): m is StoredMessage & { role: 'user' | 'assistant' } => m.role === 'user' || m.role === 'assistant')
      .map((m) => ({
        id: m.id,
        role: m.role,
        content: typeof m.content === 'string' ? m.content : String(m.content),
        timestamp: Date.parse(m.timestamp) || Date.now(),
        ...(m.attachments?.length
          ? { attachments: m.attachments.map(({ id, kind, mime, filename }) => ({ id, kind, mime, filename })) }
          : {}),
      }));
  } catch {
    return null;
  }
}

const onScreen = (): string | null => store.getState().app.activeSessionId ?? store.getState().app.sessionId;
/** Whether this window shows a run as going on in this session. */
const running = (sessionId: string): boolean => {
  const { runActive, runSessionId } = store.getState().app;
  return runActive && runSessionId === sessionId;
};

/**
 * The user looks at another session now. The server tells a window only of the sessions it has
 * joined, so one whose run is going on is still heard, until that is over (runOver): the window
 * shows that something runs, and has to know when it no longer does.
 */
export function leaveSession(socket: Socket | null, sessionId: string): void {
  if (!running(sessionId)) socket?.emit('leave:session', { sessionId });
}

/** Its run is over: a session that is not on screen need not be heard any more. */
export function runOver(socket: Socket | null, sessionId: string): void {
  if (sessionId !== onScreen()) socket?.emit('leave:session', { sessionId });
}

/** How the last run of a session ended; without `ended`, nobody knows. */
export interface RunEnd { sessionId: string; ended?: 'well' | 'stopped' | 'failed'; steered?: Said[] }

/**
 * The server says that nothing is going on in a session this window joined. A run the window still
 * shows there ended while its line was down: its answer is in the saved session.
 */
export async function runWasOver(socket: Socket | null, { sessionId, ended, steered }: RunEnd): Promise<void> {
  if (!running(sessionId)) return;
  const { backendPort, authToken } = store.getState().app;
  // Read first: once it is over here, what waited for it goes, after that answer.
  const messages = await fetchSessionTranscript(backendPort, authToken, sessionId);
  if (!running(sessionId)) return;
  store.dispatch(runEnded());
  store.dispatch(clearApprovals());
  store.dispatch(setPendingPlan(null));
  store.dispatch(clearEscalationForSession(sessionId));
  store.dispatch(saidChanged({ type: 'over', sessionId, steered, well: ended === 'well' }));
  if (onScreen() === sessionId) store.dispatch(messages ? loadTranscript({ sessionId, messages }) : finalizeLastMessage({}));
  runOver(socket, sessionId);
}

/** Opens a saved session. Another one opened before this one has loaded is the one that stays. */
export async function openSession(socket: Socket | null, sessionId: string): Promise<void> {
  const { backendPort, authToken } = store.getState().app;
  const left = onScreen();
  if (left === sessionId) return;
  if (left) leaveSession(socket, left);
  store.dispatch(setActiveSessionId(sessionId));
  const messages = await fetchSessionTranscript(backendPort, authToken, sessionId);
  if (store.getState().app.activeSessionId !== sessionId) return;
  // One that can't be read is shown empty, never as the one before it: what is sent goes to the chat that is named.
  store.dispatch(loadTranscript({ sessionId, messages: messages ?? [] }));
  if (!messages) store.dispatch(setBackendError('This chat could not be loaded. Open it again to see what was said in it.'));
  // Once its messages are there: a run going on in it is told from here on, and as far as it has come.
  socket?.emit('join:session', { sessionId });
}
