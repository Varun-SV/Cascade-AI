import { Fragment, useState, useRef, useEffect } from 'react';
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
import { StoppedCard, UnrecordedCard } from './StoppedCard.js';
import { ChangesCard } from './ChangesPanel.js';
import { useAppDispatch, useAppSelector, clearComposerDraft, setBeside, setBesideTab, setShowWhyPanel } from '../store/index.js';
import { useAsk } from '../lib/useAsk.js';
import { SaidInChat, UpNextList } from './SaidList.js';
import { unsent, useUnsent, writtenIn } from '../lib/unsent.js';
import { MAX_FILES, readImageFile, uploadAttachment } from '../lib/attachments.js';
import { agentsOf, doingNow, runLine } from '../lib/run-facts.js';
import { folderName, sameFolder } from '../lib/projects.js';
import { isOpening } from '../lib/goes-now.js';
import { useStarting } from '../lib/places.js';
import { SandboxFiles } from './SandboxFiles.js';
import { ChatSites } from './ChatSites.js';
import { useChats } from '../lib/useChats.js';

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
  const { sessions, activeSessionId, backendPort, authToken, agents, crews, whyBySession, finished, workspacePath } = useAppSelector((s) => s.app);
  const chat = useAppSelector((s) => writtenIn(s.app));
  const { text: input, files: pending, uploading, problem: fileError } = useUnsent(chat);
  const setInput = (text: string) => unsent.set(chat, { text });
  const composerDrafts = useAppSelector((s) => s.app.composerDrafts);
  // Run-in-flight lives in the STORE (runActive), not component state: views are
  // conditionally mounted, so local state died on view switch and took the Stop
  // button with it while the backend kept running.
  const { ask, say, setCourse, takeBack, sendWaiting, running: streaming, saidHere } = useAsk(socket);
  const runSessionId = useAppSelector((s) => s.app.runSessionId);
  const threadRef = useRef<HTMLDivElement>(null);
  // The text is followed for as long as the reader is at its end.
  const { following, toEnd } = useFollowEnd(threadRef, sessionId, messages.reduce((n, m) => n + (m.role === 'user' ? 1 : 0), 0));

  // Compact mode (Code view's docked panel): a small picker replaces the full
  // session sidebar — select a past session to load and continue it in place.
  const { openChat, emptyChat } = useChats(socket);
  const pickSession = async (id: string) => {
    if (!id) { emptyChat(); return; }
    const chosen = sessions.find((s) => s.sessionId === id);
    if (chosen) await openChat(chosen);
  };

  // A chat handed over from the web: its last message waits here, files and all, to send.
  // It stays saved until it's sent, so leaving the chat first doesn't lose it.
  const currentChat = activeSessionId ?? sessionId ?? '';
  const waitingDraft = composerDrafts[currentChat];
  useEffect(() => {
    if (!unsent.lacks(chat, waitingDraft)) return;
    pageDictation().leave(); // or its next words would be written over this
    unsent.set(chat, { text: waitingDraft.prompt, files: waitingDraft.attachments, problem: null, draft: waitingDraft });
  }, [chat, waitingDraft]);

  // Words appear where the cursor is as they are spoken, to be edited before sending. The
  // recording belongs to this chat: opening another one drops it.
  const boxRef = useRef<HTMLTextAreaElement>(null);
  // A new chat is ready to be written in, also where the one on screen was new and empty already.
  const fresh = !compact && messages.length === 0;
  useEffect(() => { if (fresh) boxRef.current?.focus(); }, [fresh, currentChat]);
  // A box that comes back with a message in it is gone on with at its end.
  useEffect(() => { const end = unsent.of(chat).text.length; boxRef.current?.setSelectionRange(end, end); }, [chat]);
  const dictation = useDictation(input, setInput, boxRef, currentChat);

  // They are for the chat they were added in, whichever is open once they are there.
  const addFiles = async (files: File[]) => {
    if (!files.length) return;
    unsent.set(chat, { problem: null, uploading: true });
    try {
      for (const file of files) {
        if (unsent.of(chat).files.length >= MAX_FILES) { unsent.set(chat, { problem: `A message can carry ${MAX_FILES} files.` }); break; }
        const read = await readImageFile(file);
        if ('error' in read) { unsent.set(chat, { problem: read.error }); continue; }
        try {
          const ref = await uploadAttachment(backendPort, authToken, read);
          unsent.set(chat, { files: [...unsent.of(chat).files, ref] });
        } catch (e) {
          unsent.set(chat, { problem: e instanceof Error ? e.message : 'That file could not be added.' });
        }
      }
    } finally {
      unsent.set(chat, { uploading: false });
    }
  };

  const opening = useAppSelector((s) => isOpening(s.app));
  const canSend = !!input.trim() && !!socket && !uploading && !dictation.pending && !opening;
  const send = (complete = false) => {
    if (!canSend || (complete && (streaming || !socket?.connected))) return;
    if (streaming && pending.length) { unsent.set(chat, { problem: 'A message with a file can go once this answer is done.' }); return; }
    messageSent(dictation.takeDictated());
    const text = input.trim();
    unsent.set(chat, { text: '', problem: null });
    if (streaming) { say(text); return; }
    const sid = ask(text, { files: pending, complete });
    unsent.set(chat, { files: [], draft: undefined });
    if (composerDrafts[sid]) dispatch(clearComposerDraft(sid));
  };

  const sortedSessions = [...sessions].sort(
    (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
  );
  const currentSessionId = activeSessionId ?? sessionId ?? '';

  const here = agentsOf(agents, currentSessionId, crews[currentSessionId]);
  const starting = useStarting(currentSessionId);
  const own = sessions.find((s) => s.sessionId === currentSessionId)?.workspacePath;
  const last = messages.at(-1);
  const asked = [...messages].reverse().find((m) => m.role === 'user');
  // What the last run came to stands over its answer, once it is over and there is one.
  const report = whyBySession[currentSessionId];
  const done = finished[currentSessionId];
  const facts: RunFacts | undefined = last?.role === 'assistant' && !last.streaming && last.content.trim() && report
    ? {
      line: runLine(here.length, report, done?.costUnknown),
      parts: done?.parts ?? null,
      ...(here.length && !compact ? { onAgents: () => { dispatch(setBesideTab('agents')); dispatch(setBeside('open')); } } : {}),
      onWhy: () => dispatch(setShowWhyPanel(true)),
    }
    : undefined;

  const composer = (
    <Composer
      boxRef={boxRef} text={input} onText={setInput} files={pending} onAddFiles={(f) => void addFiles(f)} onRemoveFile={(id) => unsent.set(chat, { files: unsent.of(chat).files.filter((x) => x.id !== id) })}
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
      {/* Beside the code another chat is picked here; what is picked in the sidebar opens in the chat view. */}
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
            <Fragment key={msg.id}>
              <Message
                message={msg} compact={compact}
                facts={msg === last ? facts : undefined}
                doing={msg === last && msg.streaming ? starting ?? doingNow(here, !!msg.content.trim()) : undefined}
              >
                {msg === last && done && <SessionRating key={msg.id} socket={socket} sessionId={sessionId} />}
              </Message>
              {msg.progressReplies && <SaidInChat items={msg.progressReplies} />}
            </Fragment>
          ))}
          {currentSessionId && <UnrecordedCard sessionId={currentSessionId} />}
          {!streaming && currentSessionId && <StoppedCard sessionId={currentSessionId} onAgain={asked && !opening ? () => ask(asked.content, { files: asked.attachments ?? [] }) : undefined} />}
          {!streaming && messages.length > 0 && currentSessionId && <ChangesCard sessionId={currentSessionId} />}
          {messages.length > 0 && currentSessionId && <ChatSites key={currentSessionId} chat={currentSessionId} socket={socket} version={`${messages.length} ${streaming}`} working={streaming && currentSessionId === runSessionId} />}
          {!streaming && messages.length > 0 && <SandboxFiles key={`${currentSessionId} ${messages.length}`} chat={currentSessionId} />}
          <SaidInChat items={saidHere} onLater={(id) => setCourse(id, 'next')} />
        </div>
      </div>
      <LatestButton shown={!following && messages.length > 0} onClick={toEnd} />
      <div className="cx-lane cx-ask">{above}{composer}</div>
    </div>
  );
}
