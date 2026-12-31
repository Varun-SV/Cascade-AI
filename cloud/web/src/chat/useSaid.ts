// What the user says to a run while it is going on, and how each message stands. It goes over the
// socket the run answers on (the server's steer.ts), under the run's own id. One the run could not
// take in, or that was never for it, goes next when the run is over.

import { useCallback, useEffect, useRef, useState } from 'react';
import type { Socket } from 'socket.io-client';
import { leftToSay, type Said, type UpNext } from '@cascade/steering';

export type { Said, UpNext };

interface Kept extends UpNext {
  /** The run it was said to; none while that has not gone out yet. */
  runId?: string;
  conversationId?: string;
  /** Being sent, so nothing sends it again; in this run, once that has gone out. */
  sending?: { runId?: string };
}

interface RunEnd { runId?: string; conversationId?: string; cancelled?: boolean; result?: { steered?: Said[] } }

/** Not sent after all, or not known to be: it waits, for the user to send. */
const held = (s: Kept): Kept => ({ ...s, status: 'next', waiting: 'asks', sending: undefined });

const shown = ({ id, text, status, answer, to, late, waiting }: Kept): UpNext => ({ id, text, status, ...(answer ? { answer } : {}), ...(to?.length ? { to } : {}), ...(late ? { late } : {}), ...(waiting ? { waiting } : {}) });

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
    setKept((all) => all.flatMap((s) => (s.runId !== runId ? [s] : leftToSay([s], steered, well).map((left) => ({ ...left, ...(conversationId ? { conversationId } : {}) })))));
  }, [setKept]);

  /** Sent, or taken back: a transcript still on its way may name it once more. */
  const gone = useRef(new Set<string>());
  /** False when it was gone already: nothing is sent twice. */
  const drop = useCallback((id: string): boolean => {
    if (gone.current.has(id)) return false;
    gone.current.add(id);
    setKept((all) => all.filter((s) => s.id !== id));
    return true;
  }, [setKept]);

  useEffect(() => {
    if (!socket) return;
    const onSteered = (e: Said & { runId?: string; conversationId?: string }) => {
      if (!e?.id || !e.runId) return;
      const { id, text, status, answer, to, late, runId, conversationId } = e;
      setKept((all) => {
        const said: Kept = { id, text, status, answer, to, late, runId, conversationId };
        const had = all.find((s) => s.id === id);
        if (had?.waiting) return all; // its run is over, and it has had its last word
        return had ? all.map((s) => (s === had ? { ...said, asks: had.asks } : s)) : [...all, said];
      });
    };
    // Taken back, or saved as a turn of its own.
    const onUnsteered = (e: { id?: string }) => { if (e?.id) drop(e.id); };
    const onComplete = (e: RunEnd) => ended(e?.runId, e?.conversationId, e?.result?.steered, !e?.cancelled);
    const onError = (e: RunEnd) => {
      ended(e?.runId, e?.conversationId, undefined, false);
      // Its own turn would have been let go of by now, had it been saved.
      if (e?.runId) setKept((all) => (all.some((s) => s.sending?.runId === e.runId) ? all.map((s) => (s.sending?.runId === e.runId ? held(s) : s)) : all));
    };
    // A run that ended while this page was cut off said so to nobody: the server says now how each did.
    const onResumed = (e: { active_runs?: Array<{ runId?: string }>; finished?: Array<{ runId?: string; error?: string; cancelled?: boolean; steered?: Said[]; unsteered?: string[] }> }) => {
      if (!e?.active_runs) return;
      const live = new Set(e.active_runs.map((r) => r.runId));
      const over = new Map((e.finished ?? []).map((f) => [f.runId, f]));
      for (const f of e.finished ?? []) for (const id of f.unsteered ?? []) gone.current.add(id);
      setKept((all) => all.flatMap((s): Kept[] => {
        if (gone.current.has(s.id)) return [];
        // Its turn went out, and was not saved.
        if (s.sending?.runId) return live.has(s.sending.runId) ? [s] : [held(s)];
        if (s.waiting || !s.runId || live.has(s.runId)) return [s];
        // Where nobody can say how the run ended, the saved answer can (settle). Until then it asks.
        const f = over.get(s.runId);
        return leftToSay([s], f?.steered, !!f && !f.error && !f.cancelled);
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
  }, [socket, ended, drop, setKept]);

  /** Say something to a run, or set a new course for what was said before. `run` without an id has not gone out yet. */
  const say = useCallback((run: { runId?: string; conversationId?: string }, said: { id?: string; text: string }, as?: 'change' | 'next') => {
    const { id = crypto.randomUUID(), text } = said;
    if (run.runId) socket?.emit('chat:steer', { runId: run.runId, id, text, ...(as ? { as } : {}) });
    // A new one is shown at once. A new course is the server's to grant: it says how it stands.
    if (!said.id) setKept((all) => [...all, { id, text, status: run.runId && as !== 'next' ? 'sorting' : 'next', ...run, ...(run.runId ? {} : { waiting: 'goes' as const }) }]);
  }, [socket, setKept]);

  /** Those saved with an answer that are still to go, but for what this page has here already. */
  const unknown = useCallback((saved: readonly UpNext[]) => saved.filter((s) => !gone.current.has(s.id) && !now.current.some((k) => k.id === s.id)), []);

  /** What is still to go in this chat goes on behind a run that has just started, where the server keeps it. */
  const follow = useCallback((run: { runId: string; conversationId?: string }, saved: readonly UpNext[]) => {
    const mine = (s: Kept) => !!s.waiting && !s.sending && s.conversationId === run.conversationId;
    const behind = [...unknown(saved), ...now.current.filter(mine)];
    if (!behind.length) return;
    for (const { id, text } of behind) socket?.emit('chat:steer', { runId: run.runId, id, text, as: 'next' });
    setKept((all) => [...all.filter((s) => !mine(s)), ...behind.map((s): Kept => ({ ...s, ...run, status: 'next', waiting: undefined, asks: s.waiting === 'asks' }))]);
  }, [socket, setKept, unknown]);

  /** One that waits is about to be sent: its words, or none when it is being sent already, or gone. */
  const claim = useCallback((item: UpNext, conversationId: string | undefined): string | undefined => {
    const had = now.current.find((s) => s.id === item.id);
    if (gone.current.has(item.id) || had?.sending) return undefined;
    const claimed: Kept = { ...(had ?? { ...item, ...(conversationId ? { conversationId } : {}) }), sending: {} };
    setKept((all) => (had ? all.map((s) => (s === had ? claimed : s)) : [...all, claimed]));
    return item.text;
  }, [setKept]);
  /** It is being sent; in `runId`, once it has gone out. It is let go of when the server has saved that turn. */
  const sentIn = useCallback((id: string, runId?: string) => setKept((all) => all.map((s) => (s.id === id ? { ...s, sending: { runId } } : s))), [setKept]);
  /** It was not sent after all, unless its turn was saved: then it is gone, and this says false. */
  const hold = useCallback((id: string): boolean => {
    setKept((all) => (all.some((s) => s.id === id && s.sending) ? all.map((s) => (s.id === id ? held(s) : s)) : all));
    return now.current.some((s) => s.id === id);
  }, [setKept]);
  /** A chat's saved messages: what is in one of its answers is not to go after it. */
  const settle = useCallback((saved: ReadonlyArray<{ steered?: readonly Said[] }>) => {
    const answered = new Set(saved.flatMap((m) => m.steered ?? []).filter((s) => s.status !== 'next').map((s) => s.id));
    if (now.current.some((s) => s.waiting && answered.has(s.id))) setKept((all) => all.filter((s) => !s.waiting || !answered.has(s.id)));
  }, [setKept]);

  return { kept, say, follow, drop, unknown, shown, ended, claim, sentIn, hold, settle };
}
