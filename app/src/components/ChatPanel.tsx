import { useState, useRef, useEffect, useMemo } from 'react';
import type { Socket } from 'socket.io-client';
import { messageSent, pageDictation } from '@cascade/speech';
import { ReadAloudButton } from './ReadAloud';
import { DictationButton, DictationStatus, useDictation } from './Dictation';
import { Send, Bot, User, ChevronRight, ChevronDown, Square, Paperclip, X, FileText } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import { Prism as SyntaxHighlighter } from 'react-syntax-highlighter';
import { vscDarkPlus } from 'react-syntax-highlighter/dist/esm/styles/prism';
import 'katex/dist/katex.min.css';
import { MermaidBlock } from './MermaidBlock.js';
import { CHAT_REHYPE_PLUGINS, CHAT_REMARK_PLUGINS, createAnswerPreparer, usePacedText } from '../lib/markdown.js';
import { SessionRating } from './SessionRating.js';
import { useAppDispatch, useAppSelector, appendMessage, finalizeLastMessage, setSessionId, loadTranscript, runStarted, clearComposerDraft, type ChatAttachmentRef } from '../store/index.js';
import { composerStep } from '../lib/drafts.js';
import { THINKING_LABELS, THINKING_LEVELS, loadThinkingLevel, saveThinkingLevel, thinkingField, thinkingUnavailable, type ThinkingLevel } from '../lib/thinking.js';
import { IMAGE_TYPES, MAX_FILES, attachmentName, readImageFile, uploadAttachment, useAttachmentImage } from '../lib/attachments.js';
import { fetchSessionTranscript } from '../utils/sessionLoad.js';

// Reasoning-tuned models (Anthropic thinking_delta, OpenAI reasoning_content,
// and local GGUF models that emit it natively) all surface their "thinking"
// as literal `<think>...</think>` markup inline in the streamed text (see
// src/providers/anthropic.ts and src/providers/openai.ts). Split it out at
// render time so it can be shown collapsed instead of mixed into the answer.
// An unterminated trailing `<think>` (no closing tag has streamed in yet)
// means the model is still thinking — treat everything after it as
// in-progress thinking, not as answer text.
export function splitThinking(content: string): { thinking: string; answer: string; thinkingOpen: boolean } {
  let thinking = '';
  let thinkingOpen = false;

  let answer = content.replace(/<think>([\s\S]*?)<\/think>\s*/g, (_m, inner: string) => {
    thinking += (thinking ? '\n\n' : '') + inner.trim();
    return '';
  });

  const openIdx = answer.indexOf('<think>');
  if (openIdx !== -1) {
    thinkingOpen = true;
    thinking += (thinking ? '\n\n' : '') + answer.slice(openIdx + '<think>'.length).trim();
    answer = answer.slice(0, openIdx);
  }

  return { thinking, answer, thinkingOpen };
}

function BlinkCursor({ marginLeft = 0 }: { marginLeft?: number }) {
  return <span style={{ display: 'inline-block', width: 7, height: 14, marginLeft, background: 'var(--accent)', borderRadius: 1, animation: 'blink 1s step-end infinite', verticalAlign: 'middle' }} />;
}

function ThinkingBlock({ text, open }: { text: string; open: boolean }) {
  const [expanded, setExpanded] = useState(false);
  if (!text) return null;
  return (
    <div style={{ marginBottom: 8 }}>
      <button
        onClick={() => setExpanded((e) => !e)}
        style={{ display: 'flex', alignItems: 'center', gap: 4, background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-dim)', fontSize: 11, padding: 0 }}
      >
        {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        <span>{open ? 'Thinking…' : 'Thinking'}</span>
        {open && <span style={{ display: 'inline-block', width: 5, height: 5, borderRadius: '50%', background: 'var(--accent)', animation: 'blink 1s step-end infinite' }} />}
      </button>
      {expanded && (
        <div style={{ marginTop: 4, padding: '6px 10px', background: 'var(--bg-base)', border: '1px solid var(--border)', borderRadius: 6, fontSize: 11.5, color: 'var(--text-dim)', whiteSpace: 'pre-wrap', lineHeight: 1.5 }}>
          {text}
        </div>
      )}
    </div>
  );
}

// Reuses the themed code/heading/list rendering already proven in
// app/src/help/DocsViewer.tsx, tuned for the chat bubble's own text color.
const markdownComponents = {
  code({ className, children, ...rest }: { className?: string; children?: React.ReactNode }) {
    const match = /language-(\w+)/.exec(className ?? '');
    if (!match) {
      return (
        <code {...rest} style={{ background: 'var(--bg-base)', padding: '1px 5px', borderRadius: 3, fontFamily: 'var(--font-mono)', fontSize: 12 }}>
          {children}
        </code>
      );
    }
    const source = String(children).replace(/\n$/, '');
    const highlighted = (
      <SyntaxHighlighter
        style={vscDarkPlus as Record<string, React.CSSProperties>}
        language={match[1]}
        PreTag="div"
        customStyle={{ borderRadius: 6, fontSize: 12 }}
      >
        {source}
      </SyntaxHighlighter>
    );
    // ```mermaid fences render as live diagrams; anything unparseable
    // (including a fence still streaming in) falls back to the code block.
    return match[1] === 'mermaid' ? <MermaidBlock code={source} fallback={highlighted} /> : highlighted;
  },
  p: ({ children }: { children?: React.ReactNode }) => <p style={{ margin: '0 0 8px', color: 'var(--text)' }}>{children}</p>,
  ul: ({ children }: { children?: React.ReactNode }) => <ul style={{ margin: '0 0 8px', paddingLeft: 20, color: 'var(--text)' }}>{children}</ul>,
  ol: ({ children }: { children?: React.ReactNode }) => <ol style={{ margin: '0 0 8px', paddingLeft: 20, color: 'var(--text)' }}>{children}</ol>,
  li: ({ children }: { children?: React.ReactNode }) => <li style={{ marginBottom: 2 }}>{children}</li>,
  strong: ({ children }: { children?: React.ReactNode }) => <strong style={{ color: 'var(--text)', fontWeight: 600 }}>{children}</strong>,
  h1: ({ children }: { children?: React.ReactNode }) => <h1 style={{ fontSize: 15, fontWeight: 700, margin: '0 0 8px', color: 'var(--text)' }}>{children}</h1>,
  h2: ({ children }: { children?: React.ReactNode }) => <h2 style={{ fontSize: 13.5, fontWeight: 600, margin: '10px 0 6px', color: 'var(--text)' }}>{children}</h2>,
  h3: ({ children }: { children?: React.ReactNode }) => <h3 style={{ fontSize: 13, fontWeight: 600, margin: '8px 0 4px', color: 'var(--text)' }}>{children}</h3>,
  table: ({ children }: { children?: React.ReactNode }) => <table style={{ borderCollapse: 'collapse', width: '100%', fontSize: 12, marginBottom: 8 }}>{children}</table>,
  th: ({ children }: { children?: React.ReactNode }) => <th style={{ padding: '4px 8px', borderBottom: '1px solid var(--border)', textAlign: 'left', color: 'var(--text)', fontWeight: 600 }}>{children}</th>,
  td: ({ children }: { children?: React.ReactNode }) => <td style={{ padding: '4px 8px', borderBottom: '1px solid var(--border)', color: 'var(--text)' }}>{children}</td>,
};

/** One file on a message or in the composer: an image's thumbnail, or a document's name. */
function AttachmentChip({ file, compact, onRemove }: { file: ChatAttachmentRef; compact?: boolean; onRemove?: () => void }) {
  const { backendPort, authToken } = useAppSelector((s) => s.app);
  const src = useAttachmentImage(backendPort, authToken, file.kind === 'image' ? file.id : '');
  const name = attachmentName(file);
  const size = compact ? 44 : 64;
  return (
    <div title={name} style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', gap: 6, maxWidth: 220, border: '1px solid var(--border)', borderRadius: 8, background: 'var(--bg-raised)', padding: file.kind === 'image' && src ? 0 : '5px 8px', fontSize: 11.5, color: 'var(--text)' }}>
      {file.kind === 'image' && src
        ? <img src={src} alt={name} style={{ width: size, height: size, objectFit: 'cover', borderRadius: 7, display: 'block' }} />
        : <><FileText size={13} style={{ flexShrink: 0, color: 'var(--text-muted)' }} /><span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{name}</span></>}
      {onRemove && (
        <button type="button" aria-label={`Remove ${name}`} onClick={onRemove} style={{ position: 'absolute', top: -6, right: -6, width: 18, height: 18, borderRadius: '50%', border: '1px solid var(--border)', background: 'var(--bg-surface)', color: 'var(--text-muted)', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', padding: 0 }}>
          <X size={10} />
        </button>
      )}
    </div>
  );
}

function MessageBubble({ message, compact }: { message: { role: string; content: string; streaming?: boolean; attachments?: ChatAttachmentRef[] }; compact?: boolean }) {
  const isUser = message.role === 'user';
  const { thinking, answer, thinkingOpen } = isUser
    ? { thinking: '', answer: message.content, thinkingOpen: false }
    : splitThinking(message.content);
  const hasThinking = !isUser && thinking.length > 0;
  const hasAnswer = answer.trim().length > 0;
  // A streamed answer re-renders on every token, and each render parses all of
  // it: quadratic over a long answer. usePacedText renders the newest text as
  // often as its cost allows; the renders between reuse the memoised element.
  // One preparer per message re-reads just what follows its last final block.
  const shown = usePacedText(isUser ? '' : answer);
  const [prepare] = useState(createAnswerPreparer);
  const rendered = useMemo(() => (isUser ? null : (
    <ReactMarkdown remarkPlugins={CHAT_REMARK_PLUGINS} rehypePlugins={CHAT_REHYPE_PLUGINS} components={markdownComponents}>{prepare(shown)}</ReactMarkdown>
  )), [isUser, prepare, shown]);

  return (
    <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start', flexDirection: isUser ? 'row-reverse' : 'row', animation: 'fadeIn 0.25s var(--ease)' }}>
      <div style={{
        width: compact ? 24 : 30, height: compact ? 24 : 30, borderRadius: '50%', flexShrink: 0,
        background: isUser ? 'linear-gradient(135deg, var(--accent), var(--accent-2))' : 'var(--bg-raised)',
        border: isUser ? 'none' : '1px solid var(--border)',
        color: isUser ? '#fff' : 'var(--accent)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
      }}>
        {isUser ? <User size={compact ? 12 : 14} /> : <Bot size={compact ? 12 : 14} />}
      </div>
      <div style={{
        maxWidth: compact ? '92%' : '74%', background: isUser ? 'var(--accent-soft)' : 'var(--bg-raised)',
        border: `1px solid ${isUser ? 'var(--accent-dim)' : 'var(--border)'}`,
        borderRadius: isUser ? '12px 12px 4px 12px' : '12px 12px 12px 4px',
        padding: compact ? '7px 10px' : '9px 13px',
        fontSize: compact ? 12 : 13, lineHeight: 1.65, wordBreak: 'break-word',
        color: 'var(--text)',
      }}>
        {message.attachments && message.attachments.length > 0 && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: hasAnswer ? 6 : 0 }}>
            {message.attachments.map((f) => <AttachmentChip key={f.id} file={f} compact={compact} />)}
          </div>
        )}
        {hasThinking && <ThinkingBlock text={thinking} open={thinkingOpen} />}
        {hasAnswer ? (
          isUser
            ? <span style={{ whiteSpace: 'pre-wrap' }}>{message.content}</span>
            : rendered
        ) : (
          !hasThinking && message.streaming ? <BlinkCursor /> : null
        )}
        {hasAnswer && message.streaming && <BlinkCursor marginLeft={2} />}
        {!isUser && hasAnswer && !message.streaming && <ReadAloudButton text={answer} />}
      </div>
    </div>
  );
}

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
  const { activeModel, sessions, activeSessionId, backendPort, authToken, forceTier } = useAppSelector((s) => s.app);
  // The run's thinking level: kept between launches, sent with every message.
  const [thinking, setThinking] = useState<ThinkingLevel>(() => loadThinkingLevel());
  const [noThinking, setNoThinking] = useState(false);
  // Settings is an overlay over this panel: read the providers again each time it closes.
  const showSettings = useAppSelector((s) => s.app.showSettings);
  useEffect(() => {
    // With only Azure deployments set up, the setting would do nothing: they reject it.
    if (showSettings) return;
    let live = true;
    const api = (window as unknown as { cascade?: { getSettings?: () => Promise<{ providersWithKey?: string[] }> } }).cascade;
    void api?.getSettings?.().then((s) => { if (live) setNoThinking(thinkingUnavailable(s.providersWithKey)); }).catch(() => {});
    return () => { live = false; };
  }, [showSettings]);
  const [input, setInput] = useState('');
  const [focused, setFocused] = useState(false);
  // Files for the next message: uploaded to the local backend as they're added.
  const [pending, setPending] = useState<ChatAttachmentRef[]>([]);
  const [uploading, setUploading] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const composerDrafts = useAppSelector((s) => s.app.composerDrafts);
  // Run-in-flight lives in the STORE (runActive), not component state: views are
  // conditionally mounted, so local state died on view switch and took the Stop
  // button with it while the backend kept running.
  const streaming = useAppSelector((s) => s.app.runActive);
  const runSessionId = useAppSelector((s) => s.app.runSessionId);
  const [sessionDone, setSessionDone] = useState(false);
  const [costByFeature, setCostByFeature] = useState<Record<string, number> | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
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
    const current = activeSessionId ?? sessionId;
    if (!id) {
      // "New chat": fresh id now so the first send persists under it.
      dispatch(loadTranscript({ sessionId: crypto.randomUUID(), messages: [] }));
      return;
    }
    if (id === current) return;
    if (current && socket) socket.emit('leave:session', { sessionId: current });
    if (socket) socket.emit('join:session', { sessionId: id });
    const history = await fetchSessionTranscript(backendPort, authToken, id);
    dispatch(loadTranscript({ sessionId: id, messages: history ?? [] }));
  };

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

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
    }) => {
      // Ignore completions for a session other than the one this panel is
      // currently showing — otherwise a background session finishing marked
      // THIS panel's unrelated transcript done and swapped in its cost data.
      if (data?.sessionId && data.sessionId !== currentSessionIdRef.current) return;
      // runEnded/finalize are dispatched by the GLOBAL handler in App.tsx (it
      // survives view switches); here we only handle panel-local concerns.
      dispatch(finalizeLastMessage({ finalOutput: data?.result?.output }));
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
  const draftShownFor = useRef<string | null>(null);
  useEffect(() => {
    const step = composerStep(draftShownFor.current, currentChat, waitingDraft);
    if (step.kind === 'keep') return;
    pageDictation().leave(); // or its next words would be written over this
    setInput(step.input);
    setPending(step.pending);
    setFileError(null);
    draftShownFor.current = step.shownFor;
  }, [currentChat, waitingDraft]);

  // Words appear where the cursor is as they are spoken, to be edited before sending. The
  // recording belongs to this chat: opening another one drops it.
  const boxRef = useRef<HTMLTextAreaElement>(null);
  const dictation = useDictation(input, setInput, boxRef, currentChat);

  const addFiles = async (files: File[]) => {
    if (!files.length) return;
    setFileError(null);
    setUploading(true);
    try {
      let room = MAX_FILES - pending.length;
      for (const file of files) {
        if (room <= 0) { setFileError(`A message can carry ${MAX_FILES} files.`); break; }
        const read = await readImageFile(file);
        if ('error' in read) { setFileError(read.error); continue; }
        try {
          const ref = await uploadAttachment(backendPort, authToken, read);
          setPending((p) => [...p, ref]);
          room -= 1;
        } catch (e) {
          setFileError(e instanceof Error ? e.message : 'That file could not be added.');
        }
      }
    } finally {
      setUploading(false);
    }
  };

  const send = () => {
    if (!input.trim() || !socket || streaming || uploading || dictation.pending) return;
    messageSent(dictation.takeDictated());
    // The client owns the session id: generate one on the first send of a
    // fresh chat so the backend persists under it and the session appears in
    // the list immediately; subsequent sends continue the same session.
    let sid = sessionId;
    if (!sid) { sid = crypto.randomUUID(); dispatch(setSessionId(sid)); }
    const files = pending;
    const userMsg = { id: crypto.randomUUID(), role: 'user' as const, content: input.trim(), timestamp: Date.now(), ...(files.length ? { attachments: files } : {}) };
    const assistantMsg = { id: crypto.randomUUID(), role: 'assistant' as const, content: '', timestamp: Date.now(), streaming: true };
    dispatch(appendMessage(userMsg));
    dispatch(appendMessage(assistantMsg));
    socket.emit('cascade:run', {
      prompt: input.trim(), model: activeModel.chat, sessionId: sid,
      ...(forceTier !== 'auto' ? { forceTier } : {}),
      ...thinkingField(thinking, noThinking),
      ...(files.length ? { attachmentIds: files.map((f) => f.id) } : {}),
    });
    setInput('');
    setPending([]);
    setFileError(null);
    if (composerDrafts[sid]) dispatch(clearComposerDraft(sid));
    draftShownFor.current = null;
    dispatch(runStarted({ sessionId: sid }));
    setSessionDone(false);
  };

  const canSend = !!input.trim() && !!socket && !streaming && !uploading && !dictation.pending;

  const sortedSessions = [...sessions].sort(
    (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
  );
  const currentSessionId = activeSessionId ?? sessionId ?? '';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      {/* Session picker (compact mode only — the full views have the sidebar) */}
      {compact && (
        <div style={{ padding: '6px 8px', borderBottom: '1px solid var(--border)', flexShrink: 0 }}>
          <select
            value={sortedSessions.some((s) => s.sessionId === currentSessionId) ? currentSessionId : ''}
            onChange={(e) => { void pickSession(e.target.value); }}
            style={{ width: '100%', background: 'var(--bg-raised)', border: '1px solid var(--border)', borderRadius: 6, color: 'var(--text)', padding: '5px 8px', fontSize: 11.5, outline: 'none' }}
          >
            <option value="">New chat…</option>
            {sortedSessions.map((s) => (
              <option key={s.sessionId} value={s.sessionId}>{s.title || 'Untitled session'}</option>
            ))}
          </select>
        </div>
      )}
      {/* Messages */}
      <div style={{ flex: 1, overflowY: 'auto', padding: compact ? 12 : 18, display: 'flex', flexDirection: 'column', gap: compact ? 12 : 18 }}>
        {messages.length === 0 && (
          <div style={{ textAlign: 'center', color: 'var(--text-muted)', marginTop: compact ? 24 : 64, animation: 'fadeIn 0.3s var(--ease)' }}>
            {!compact && (
              <div style={{
                width: 56, height: 56, borderRadius: 'var(--radius-lg)', margin: '0 auto 16px',
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                background: 'linear-gradient(135deg, var(--accent), var(--accent-2))',
                color: '#fff', boxShadow: 'var(--glow-accent)',
              }}>
                <Bot size={26} />
              </div>
            )}
            <div style={{ fontSize: compact ? 13 : 16, fontWeight: 700, color: 'var(--text)', marginBottom: 5, letterSpacing: '-0.2px' }}>Cascade AI</div>
            <div style={{ fontSize: compact ? 11.5 : 13 }}>Multi-tier AI orchestration. Ask anything.</div>
          </div>
        )}
        {messages.map((msg) => (
          <MessageBubble key={msg.id} message={msg} compact={compact} />
        ))}
        {sessionDone && messages.length > 0 && (
          <div style={{ padding: '0 4px' }}>
            {costByFeature && Object.keys(costByFeature).length > 0 && (
              <div style={{ marginBottom: 8, padding: '7px 10px', background: 'var(--bg-raised)', border: '1px solid var(--border)', borderRadius: 8, fontSize: 11 }}>
                <div style={{ fontSize: 9.5, fontWeight: 700, letterSpacing: 1, textTransform: 'uppercase', color: 'var(--text-dim)', marginBottom: 4 }}>Cost by feature</div>
                {Object.entries(costByFeature)
                  .sort(([, a], [, b]) => b - a)
                  .slice(0, 5)
                  .map(([feature, cost]) => (
                    <div key={feature} style={{ display: 'flex', justifyContent: 'space-between', gap: 10, color: 'var(--text-muted)' }}>
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{feature}</span>
                      <span style={{ color: 'var(--success)', flexShrink: 0, fontFamily: 'var(--font-mono)' }}>${cost.toFixed(4)}</span>
                    </div>
                  ))}
              </div>
            )}
            <SessionRating socket={socket} sessionId={sessionId} />
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      {/* Files for the next message */}
      {(pending.length > 0 || uploading || fileError) && (
        <div style={{ padding: compact ? '8px 8px 0' : '10px 12px 0', borderTop: '1px solid var(--border)', background: 'var(--bg-surface)', display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
          {pending.map((f) => <AttachmentChip key={f.id} file={f} compact={compact} onRemove={() => setPending((p) => p.filter((x) => x.id !== f.id))} />)}
          {uploading && <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>Adding…</span>}
          {fileError && <span role="alert" style={{ fontSize: 11.5, color: 'var(--danger)' }}>{fileError}</span>}
        </div>
      )}
      {dictation.supported && <DictationStatus />}
      {/* Input */}
      <div style={{
        padding: compact ? 8 : 12, borderTop: '1px solid var(--border)',
        background: 'var(--bg-surface)', display: 'flex', gap: compact ? 6 : 10, alignItems: 'flex-end',
      }}>
        <input
          ref={fileInputRef} type="file" accept={IMAGE_TYPES.join(',')} multiple hidden
          onChange={(e) => { const list = Array.from(e.target.files ?? []); e.target.value = ''; void addFiles(list); }}
        />
        <button
          type="button" title="Attach images" aria-label="Attach images"
          disabled={uploading || pending.length >= MAX_FILES}
          onClick={() => fileInputRef.current?.click()}
          style={{ width: compact ? 34 : 42, height: compact ? 34 : 42, flexShrink: 0, background: 'var(--bg-raised)', color: 'var(--text-muted)', border: '1px solid var(--border)', borderRadius: 'var(--radius-md)', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
        >
          <Paperclip size={compact ? 14 : 16} />
        </button>
        <select
          aria-label="Thinking"
          value={noThinking ? 'auto' : thinking}
          disabled={noThinking}
          title={noThinking ? "Not available: Azure deployments don't take a thinking setting." : 'How much the models think before answering. Not sent to Azure deployments.'}
          onChange={(e) => { const level = e.target.value as ThinkingLevel; setThinking(level); saveThinkingLevel(level); }}
          style={{ height: compact ? 34 : 42, flexShrink: 0, background: 'var(--bg-raised)', color: 'var(--text-muted)', border: '1px solid var(--border)', borderRadius: 'var(--radius-md)', padding: '0 6px', fontSize: compact ? 11.5 : 12.5, fontFamily: 'inherit', cursor: noThinking ? 'not-allowed' : 'pointer' }}
        >
          {THINKING_LEVELS.map((level) => <option key={level} value={level}>{THINKING_LABELS[level]}</option>)}
        </select>
        <textarea
          ref={boxRef}
          value={input}
          readOnly={dictation.pending}
          onPaste={(e) => {
            const images = Array.from(e.clipboardData.files).filter((f) => (IMAGE_TYPES as readonly string[]).includes(f.type));
            if (images.length) { e.preventDefault(); void addFiles(images); }
          }}
          onChange={(e) => setInput(e.target.value)}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onKeyDown={(e) => {
            if (e.shiftKey) return;
            if (dictation.onKey(e.key)) e.preventDefault();
            else if (e.key === 'Enter') { e.preventDefault(); send(); }
          }}
          placeholder="Message Cascade…  (Enter to send)"
          rows={compact ? 1 : 2}
          style={{
            flex: 1, resize: 'none', background: 'var(--bg-raised)',
            border: `1px solid ${focused ? 'var(--accent)' : 'var(--border)'}`,
            borderRadius: 'var(--radius-md)',
            color: 'var(--text)', padding: compact ? '7px 9px' : '9px 12px', fontSize: compact ? 12 : 13,
            fontFamily: 'inherit', outline: 'none', lineHeight: 1.5,
            boxShadow: focused ? 'var(--glow-accent)' : 'none',
            transition: 'border-color var(--dur), box-shadow var(--dur)',
          }}
        />
        <DictationButton control={dictation} size={compact ? 34 : 42} icon={compact ? 14 : 16} />
        {streaming ? (
          <button
            onClick={() => {
              // Target the actual in-flight run; the store's runActive is only
              // cleared by the global session:complete/error handlers, so the
              // button state stays honest until the backend confirms the halt.
              socket?.emit('session:halt', { sessionId: runSessionId ?? currentSessionId });
            }}
            title="Stop generating"
            style={{
              width: compact ? 34 : 42, height: compact ? 34 : 42,
              background: 'var(--bg-raised)',
              color: '#ff4444',
              border: '1px solid var(--border)', borderRadius: 'var(--radius-md)',
              cursor: 'pointer',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              boxShadow: 'var(--shadow-1)',
              transition: 'background var(--dur), transform var(--dur)',
            }}
            onMouseEnter={(e) => { (e.currentTarget as HTMLElement).style.transform = 'translateY(-1px)'; }}
            onMouseLeave={(e) => { (e.currentTarget as HTMLElement).style.transform = 'none'; }}
          >
            <Square size={compact ? 12 : 14} fill="currentColor" />
          </button>
        ) : (
          <button
            onClick={send}
            disabled={!canSend}
            title="Send"
            style={{
              width: compact ? 34 : 42, height: compact ? 34 : 42,
              background: canSend ? 'linear-gradient(135deg, var(--accent), var(--accent-2))' : 'var(--bg-raised)',
              color: canSend ? '#fff' : 'var(--text-dim)',
              border: canSend ? 'none' : '1px solid var(--border)', borderRadius: 'var(--radius-md)',
              cursor: canSend ? 'pointer' : 'default',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              boxShadow: canSend ? 'var(--shadow-1)' : 'none',
              transition: 'background var(--dur), transform var(--dur)',
            }}
            onMouseEnter={(e) => { if (canSend) (e.currentTarget as HTMLElement).style.transform = 'translateY(-1px)'; }}
            onMouseLeave={(e) => { (e.currentTarget as HTMLElement).style.transform = 'none'; }}
          >
            <Send size={compact ? 14 : 16} />
          </button>
        )}
      </div>
    </div>
  );
}
