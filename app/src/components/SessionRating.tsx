import { useState } from 'react';
import type { Socket } from 'socket.io-client';
import { ThumbsDown, ThumbsUp } from 'lucide-react';

/** Good or poor, for the run that just ended: the choice of models learns from it. */
export function SessionRating({ socket, sessionId }: { socket: Socket | null; sessionId: string | null }) {
  const [rated, setRated] = useState<'good' | 'bad' | null>(null);
  if (!sessionId || !socket) return null;
  const rate = (rating: 'good' | 'bad') => { socket.emit('session:rate', { sessionId, rating }); setRated(rating); };
  if (rated) {
    return <span role="status" style={{ marginLeft: 6, color: 'var(--text-muted)', fontSize: 12.5 }}>{rated === 'good' ? 'Thanks. Its models get more of this work.' : 'Thanks. Other models get more of this work.'}</span>;
  }
  return (
    <>
      <button type="button" className="cx-icon" aria-label="Good answer" title="Good answer" onClick={() => rate('good')}><ThumbsUp size={15} /></button>
      <button type="button" className="cx-icon" aria-label="Poor answer" title="Poor answer" onClick={() => rate('bad')}><ThumbsDown size={15} /></button>
    </>
  );
}
