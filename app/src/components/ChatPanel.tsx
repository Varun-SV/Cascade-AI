import { useState, useRef, useEffect } from 'react';
import type { Socket } from 'socket.io-client';
import { messageSent, pageDictation } from '@cascade/speech';
import { useDictation } from './Dictation.js';
import { useFollowEnd } from '@cascade/follow';
import { LatestButton } from './LatestButton.js';
import { SessionRating } from './SessionRating.js';
import { Message, type RunFacts } from './Message.js';
import { Composer } from './Composer.js';
import { StartPage } from './StartPage.js';
import { QuestionInChat } from './Questions.js';
import { useAppDispatch, useAppSelector, finalizeLastMessage, loadTranscript, clearComposerDraft, setBeside, setShowWhyPanel } from '../store/index.js';
import { useAsk } from '../lib/useAsk.js';
import { SaidInChat, UpNextList } from './SaidList.js';
import { composerStep } from '../lib/drafts.js';
import { unsent, useUnsent } from '../lib/unsent.js';
import { MAX_FILES, readImageFile, uploadAttachment } from '../lib/attachments.js';
import { agentsOf, doingNow, runLine } from '../lib/run-facts.js';
import { folderName, sameFolder } from '../lib/projects.js';
import { openSession } from '../utils/sessionLoad.js';

interface Props {
  socket: Socket | null;
  /** Tighter spacing/type scale for the Code view's docked sidebar. */
  compact?: boolean;
}

/**
 * The message list + input shared by the full-page Chat view and the Code
 * view's docked chat panel — both read/write the same session messages, so
 * this is a single source of truth rather than two divergent copies.
 */
export function ChatPanel({ socket, compact }: Props) {
  const dispatch = useAppDispatch();
  const messages = useAppSelector((s) => s.app.messages);
  const sessionId = useAppSelector((s) => s.app.sessionId);
  const { sessions, activeSessionId, backendPort, authToken, agents, crews, whyBySession, costUnknown, workspacePath } = useAppSelector((s) => s.app);
  const { text: input, files: pending, uploading, problem: fileError } = useUnsent();
  const setInput = (text: string) => unsent.set({ text });
  const composerDrafts = useAppSelector((s) => s.app.composerDrafts);
  // Run-in-flight lives in the STORE (runActive), not component state: views are
  // conditionally mounted, so local state died on view switch and took the Stop
  // button with it while the backend kept running.
  const { ask, say, setCourse, takeBack, sendWaiting, running: streaming, saidHere } = useAsk(socket);
  const runSessionId = useAppSelector((s) => s.app.runSessionId);
  const [sessionDone, setSessionDone] = useState(false);
  const [costByFeature, setCostByFeature] = useState<Record<string, number> | null>(null);
  const threadRef = useRef<HTMLDivElement>(null);
  // The text is followed for as long as the reader is at its end.
  const { following, toEnd } = useFollowEnd(threadRef, sessionId, messages.reduce((n, m) => n + (m.role === 'user' ? 1 : 0), 0));
  // The socket-listener effect below only re-subscribes on [socket, dispatch]
  // (not on every session switch), so its handler needs the LIVE current
  // session id via a ref rather than a stale closure.
  const currentSessionIdRef = useRef<string | null>(null);
  useEffect(() => { currentSessionIdRef.current = activeSessionId ?? sessionId ?? null; }, [activeSessionId, sessionId]);
  // Cloud session mirror: the last prompt (to pair with the completed output on
  // session:complete) and a per-local-session → cloud-conversation map, so each
  // finished turn is appended to a SHARED cloud conversation (web + CLI too).

  // Compact mode (Code view's docked panel): a small picker replaces the full
  // session sidebar — select a past session to load and continue it in place.
  const pickSession = async (id: string) => {
    if (!id) {
      // "New chat": fresh id now so the first send persists under it.
      dispatch(loadTranscript({ sessionId: crypto.randomUUID(), messages: [] }));
      return;
    }
    await openSession(socket, id);
  };

  useEffect(() => {
    if (!socket) return;
    // Streaming tokens are appended by the global handler in App.tsx (so they
    // also update when you're on another view). Here we only react to
    // completion to stop the cursor and offer rating.
    const onComplete = (data?: {
      sessionId?: string;
      result?: { output?: string; costByFeature?: Record<string, number> };
      /** What the run cost, as the cloud takes it with the copied chat. */
      cloud?: { costUsd: number; why: string };
      stopped?: boolean;
    }) => {
      // Ignore completions for a session other than the one this panel is
      // currently showing — otherwise a background session finishing marked
      // THIS panel's unrelated transcript done and swapped in its cost data.
      if (data?.sessionId && data.sessionId !== currentSessionIdRef.current) return;
      // runEnded/finalize are dispatched by the GLOBAL handler in App.tsx (it
      // survives view switches); here we only handle panel-local concerns.
      dispatch(finalizeLastMessage({ finalOutput: data?.result?.output, stopped: data?.stopped }));
      setCostByFeature(data?.result?.costByFeature ?? null);
      setSessionDone(true);
      // Copying the run to the cloud account is App's job (lib/cloud-mirror),
      // so it also happens for a run that finishes while another session or
      // view is open.
    };
    socket.on('session:complete', onComplete);
    return () => { socket.off('session:complete', onComplete); };
  }, [socket, dispatch]);

  // A chat handed over from the web: its last message waits here, files and all, to send.
  // It stays saved until it's sent, so leaving the chat first doesn't lose it.
  // It's that chat's alone: the composer holds it only while that chat is open, and
  // leaving clears it from the composer (it stays saved, and comes back on return),
  // so another chat never sends its text or claims its files.
  const currentChat = activeSessionId ?? sessionId ?? '';
  const waitingDraft = composerDrafts[currentChat];
  useEffect(() => {
    const step = composerStep(unsent.now().draft, currentChat, waitingDraft);
    if (step.kind === 'keep') return;
    pageDictation().leave(); // or its next words would be written over this
    unsent.set({ text: step.input, files: step.pending, problem: null, draft: waitingDraft });
  }, [currentChat, waitingDraft]);

  // Words appear where the cursor is as they are spoken, to be edited before sending. The
  // recording belongs to this chat: opening another one drops it.
  const boxRef = useRef<HTMLTextAreaElement>(null);
  // A box that comes back with a message in it is gone on with at its end.
  useEffect(() => { const end = unsent.now().text.length; boxRef.current?.setSelectionRange(end, end); }, []);
  const dictation = useDictation(input, setInput, boxRef, currentChat);

  const addFiles = async (files: File[]) => {
    if (!files.length) return;
    unsent.set({ problem: null, uploading: true });
    try {
      for (const file of files) {
        if (unsent.now().files.length >= MAX_FILES) { unsent.set({ problem: `A message can carry ${MAX_FILES} files.` }); break; }
        const read = await readImageFile(file);
        if ('error' in read) { unsent.set({ problem: read.error }); continue; }
        try {
          const ref = await uploadAttachment(backendPort, authToken, read);
          unsent.set({ files: [...unsent.now().files, ref] });
        } catch (e) {
          unsent.set({ problem: e instanceof Error ? e.message : 'That file could not be added.' });
        }
      }
    } finally {
      unsent.set({ uploading: false });
    }
  };

  const canSend = !!input.trim() && !!socket && !uploading && !dictation.pending;
  const send = () => {
    if (!canSend) return;
    if (streaming && pending.length) { unsent.set({ problem: 'A message with a file can go once this answer is done.' }); return; }
    messageSent(dictation.takeDictated());
    const text = input.trim();
    unsent.set({ text: '', problem: null });
    if (streaming) { say(text); return; }
    const sid = ask(text, { files: pending });
    unsent.set({ files: [], draft: undefined });
    if (composerDrafts[sid]) dispatch(clearComposerDraft(sid));
    setSessionDone(false);
  };

  const sortedSessions = [...sessions].sort(
    (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
  );
  const currentSessionId = activeSessionId ?? sessionId ?? '';

  const here = agentsOf(agents, currentSessionId, crews[currentSessionId]);
  const own = sessions.find((s) => s.sessionId === currentSessionId)?.workspacePath;
  const last = messages.at(-1);
  // What the last run came to stands over its answer, once it is over and there is one.
  const report = whyBySession[currentSessionId];
  const facts: RunFacts | undefined = last?.role === 'assistant' && !last.streaming && last.content.trim() && report
    ? {
      line: runLine(here.length, report, costUnknown),
      parts: sessionDone ? costByFeature : null,
      ...(here.length && !compact ? { onAgents: () => dispatch(setBeside('open')) } : {}),
      onWhy: () => dispatch(setShowWhyPanel(true)),
    }
    : undefined;

  const composer = (
    <Composer
      boxRef={boxRef} text={input} onText={setInput} files={pending} onAddFiles={(f) => void addFiles(f)} onRemoveFile={(id) => unsent.set({ files: unsent.now().files.filter((x) => x.id !== id) })}
      uploading={uploading} problem={fileError} dictation={dictation} running={streaming} canSend={canSend} onSend={send} compact={compact} first={messages.length === 0}
      // Target the actual in-flight run; the store's runActive is only cleared by the global
      // session:complete/error handlers, so the button stays until the backend confirms the halt.
      onStop={() => socket?.emit('session:halt', { sessionId: runSessionId ?? currentSessionId })}
    />
  );
  const above = (
    <>
      <QuestionInChat socket={socket} />
      {own && workspacePath && !sameFolder(own, workspacePath) && (
        <p role="note" style={{ margin: '0 4px 8px', color: 'var(--warn)', fontSize: 12.5, lineHeight: 1.5 }}>This chat belongs to {folderName(own)}. What you send now works in {folderName(workspacePath)}, the folder that is open.</p>
      )}
      <UpNextList items={saidHere} onNow={(id) => setCourse(id, 'change')} onSend={sendWaiting} onRemove={takeBack} />
    </>
  );

  if (!compact && messages.length === 0) {
    return <StartPage socket={socket} onIdea={(text) => { setInput(text); boxRef.current?.focus(); }}>{above}{composer}</StartPage>;
  }

  return (
    <div className={`cx-column${compact ? ' is-compact' : ''}`} style={{ height: '100%' }}>
      {/* Beside the code there is no sidebar: another chat is picked here. */}
      {compact && (
        <div style={{ padding: 8, borderBottom: '1px solid var(--border)', flexShrink: 0 }}>
          <select
            aria-label="Chat"
            value={sortedSessions.some((s) => s.sessionId === currentSessionId) ? currentSessionId : ''}
            onChange={(e) => { void pickSession(e.target.value); }}
            style={{ width: '100%', height: 30, background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', color: 'var(--text)', padding: '0 8px', font: 'inherit', fontSize: 12.5 }}
          >
            <option value="">New chat</option>
            {sortedSessions.map((s) => (
              <option key={s.sessionId} value={s.sessionId}>{s.title || 'Untitled chat'}</option>
            ))}
          </select>
        </div>
      )}
      <div ref={threadRef} className="cx-thread">
        <div className="cx-lane">
          {compact && messages.length === 0 && <p style={{ color: 'var(--text-muted)', fontSize: 13, lineHeight: 1.5 }}>Ask about this code, or for a change to it.</p>}
          {messages.map((msg) => (
            <Message
              key={msg.id} message={msg} compact={compact}
              facts={msg === last ? facts : undefined}
              doing={msg === last && msg.streaming ? doingNow(here, !!msg.content.trim()) : undefined}
            >
              {msg === last && sessionDone && <SessionRating key={msg.id} socket={socket} sessionId={sessionId} />}
            </Message>
          ))}
          <SaidInChat items={saidHere} onLater={(id) => setCourse(id, 'next')} />
        </div>
      </div>
      <LatestButton shown={!following && messages.length > 0} onClick={toEnd} />
      <div className="cx-lane cx-ask">{above}{composer}</div>
    </div>
  );
}
