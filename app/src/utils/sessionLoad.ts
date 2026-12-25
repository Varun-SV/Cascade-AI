import type { Socket } from 'socket.io-client';
import { loadTranscript, setActiveSessionId, store, type ChatMessage } from '../store/index.js';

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

/** Opens a saved session. Another one opened before this one has loaded is the one that stays. */
export async function openSession(socket: Socket | null, sessionId: string): Promise<void> {
  const { activeSessionId, sessionId: current, backendPort, authToken } = store.getState().app;
  const left = activeSessionId ?? current;
  if (left === sessionId) return;
  if (left) socket?.emit('leave:session', { sessionId: left });
  store.dispatch(setActiveSessionId(sessionId));
  const messages = await fetchSessionTranscript(backendPort, authToken, sessionId);
  if (store.getState().app.activeSessionId !== sessionId) return;
  if (messages) store.dispatch(loadTranscript({ sessionId, messages }));
  // Once its messages are there: a run going on in it is told from here on, and as far as it has come.
  socket?.emit('join:session', { sessionId });
}
