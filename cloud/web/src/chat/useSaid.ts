// What the user says to a run while it is going on, and how each message stands. It goes over the
// socket the run answers on (the server's steer.ts), under the run's own id. One the run could not
// take in, or that was never for it, goes next when the run is over.

import { useCallback, useEffect, useRef, useState } from 'react';
import type { Socket } from 'socket.io-client';

/** One message, as the server says it stands. */
export interface Said {
  id: string;
  text: string;
  /**
   * `sorting`: being read. `passed`: a change, handed to whoever it is for. `working`: they have
   * started on it. `done`: worked in. `next`: it goes when the run is over.
   */
  status: 'sorting' | 'passed' | 'working' | 'done' | 'next';
  /** Who has it, by the titles on screen. */
  to?: string[];
  /** Meant for the run, which could no longer take it in. */
  late?: boolean;
}

/** One that goes next in this chat. */
export interface UpNext extends Said {
  /** Its run is over. `goes`: by itself, once the chat is free. `asks`: when the user says so. */
  waiting?: 'goes' | 'asks';
}

interface Kept extends UpNext {
  /** The run it was said to; none while that has not gone out yet. */
  runId?: string;
  conversationId?: string;
  /** It had its turn once, and the run before it was stopped or failed: it asks from then on. */
  asks?: boolean;
}

interface RunEnd { runId?: string; conversationId?: string; cancelled?: boolean; result?: { steered?: Said[] } }

const shown = ({ id, text, status, to, late, waiting }: Kept): UpNext => ({ id, text, status, ...(to?.length ? { to } : {}), ...(late ? { late } : {}), ...(waiting ? { waiting } : {}) });

export function useSaid(socket: Socket | null) {
  const [kept, show] = useState<Kept[]>([]);
  // Read as it is now, between renders too: a run starts and is spoken to in one handler.
  const now = useRef<Kept[]>([]);
  const setKept = useCallback((change: (all: Kept[]) => Kept[]) => {
    now.current = change(now.current);
    show(now.current);
  }, []);

  /** The run is over. What went into its answer is shown with that; the rest of what was said goes next. */
  const ended = useCallback((runId: string | undefined, conversationId: string | undefined, steered: readonly Said[] | undefined, well: boolean) => {
    if (!runId) return;
    setKept((all) => all.flatMap((s): Kept[] => {
      if (s.runId !== runId || s.waiting) return [s];
      const last = steered?.find((x) => x.id === s.id);
      if (last && last.status !== 'next') return [];
      return [{ ...s, ...last, status: 'next', waiting: well && !s.asks ? 'goes' : 'asks', ...(conversationId ? { conversationId } : {}) }];
    }));
  }, [setKept]);

  useEffect(() => {
    if (!socket) return;
    const onSteered = (e: Said & { runId?: string; conversationId?: string }) => {
      if (!e?.id || !e.runId) return;
      const { id, text, status, to, late, runId, conversationId } = e;
      setKept((all) => {
        const said: Kept = { id, text, status, to, late, runId, conversationId };
        const had = all.find((s) => s.id === id);
        if (had?.waiting) return all; // its run is over, and it has had its last word
        return had ? all.map((s) => (s === had ? { ...said, asks: had.asks } : s)) : [...all, said];
      });
    };
    const onUnsteered = (e: { id?: string }) => setKept((all) => all.filter((s) => s.id !== e?.id));
    const onComplete = (e: RunEnd) => ended(e?.runId, e?.conversationId, e?.result?.steered, !e?.cancelled);
    const onError = (e: RunEnd) => ended(e?.runId, e?.conversationId, undefined, false);
    // A run that ended while this page was cut off said so to nobody. Its answer, once loaded, has
    // the changes; what was to go next is still here.
    const onResumed = (e: { active_runs?: Array<{ runId?: string }>; finished?: Array<{ conversationId?: string; error?: string }> }) => {
      if (!e?.active_runs) return;
      const live = new Set(e.active_runs.map((r) => r.runId));
      setKept((all) => all.flatMap((s): Kept[] => {
        if (s.waiting || !s.runId || live.has(s.runId)) return [s];
        if (s.status !== 'next' && s.status !== 'sorting') return [];
        const well = e.finished?.some((f) => f.conversationId === s.conversationId && !f.error);
        return [{ ...s, status: 'next', waiting: well && !s.asks ? 'goes' : 'asks' }];
      }));
    };
    socket.on('chat:steered', onSteered);
    socket.on('chat:unsteered', onUnsteered);
    socket.on('session:complete', onComplete);
    socket.on('session:error', onError);
    socket.on('run:resumed', onResumed);
    return () => {
      socket.off('chat:steered', onSteered);
      socket.off('chat:unsteered', onUnsteered);
      socket.off('session:complete', onComplete);
      socket.off('session:error', onError);
      socket.off('run:resumed', onResumed);
    };
  }, [socket, ended, setKept]);

  /** Say something to a run, or set a new course for what was said before. `run` without an id has not gone out yet. */
  const say = useCallback((run: { runId?: string; conversationId?: string }, said: { id?: string; text: string }, as?: 'change' | 'next') => {
    const { id = crypto.randomUUID(), text } = said;
    if (run.runId) socket?.emit('chat:steer', { runId: run.runId, id, text, ...(as ? { as } : {}) });
    // A new one is shown at once. A new course is the server's to grant: it says how it stands.
    if (!said.id) setKept((all) => [...all, { id, text, status: run.runId && as !== 'next' ? 'sorting' : 'next', ...run, ...(run.runId ? {} : { waiting: 'goes' as const }) }]);
  }, [socket, setKept]);

  /** Sent, or taken back: a transcript still on its way may name it once more. */
  const gone = useRef(new Set<string>());
  /** False when it was gone already: nothing is sent twice. */
  const drop = useCallback((id: string): boolean => {
    if (gone.current.has(id)) return false;
    gone.current.add(id);
    setKept((all) => all.filter((s) => s.id !== id));
    return true;
  }, [setKept]);
  /** Those saved with an answer that are still to go, but for what this page has here already. */
  const unknown = useCallback((saved: readonly UpNext[]) => saved.filter((s) => !gone.current.has(s.id) && !now.current.some((k) => k.id === s.id)), []);

  /** What is still to go in this chat goes on behind a run that has just started, where the server keeps it. */
  const follow = useCallback((run: { runId: string; conversationId?: string }, saved: readonly UpNext[]) => {
    const mine = (s: Kept) => !!s.waiting && s.conversationId === run.conversationId;
    const behind = [...unknown(saved), ...now.current.filter(mine)];
    if (!behind.length) return;
    for (const { id, text } of behind) socket?.emit('chat:steer', { runId: run.runId, id, text, as: 'next' });
    setKept((all) => [...all.filter((s) => !mine(s)), ...behind.map((s): Kept => ({ ...s, ...run, status: 'next', waiting: undefined, asks: s.waiting === 'asks' }))]);
  }, [socket, setKept, unknown]);

  return { kept, say, follow, drop, unknown, shown };
}
