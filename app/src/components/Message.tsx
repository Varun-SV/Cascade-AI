import { useMemo, useState } from 'react';
import { Check, ChevronDown, ChevronRight, Copy, FileText, HelpCircle, Network, X } from 'lucide-react';
import ReactMarkdown, { defaultUrlTransform, type ExtraProps, type UrlTransform } from 'react-markdown';
import { Prism as SyntaxHighlighter } from 'react-syntax-highlighter';
import 'katex/dist/katex.min.css';
import { CHAT_REHYPE_PLUGINS, CHAT_REMARK_PLUGINS, STREAMING_REHYPE_PLUGINS, createAnswerPreparer, usePacedText } from '../lib/markdown.js';
import { attachmentName, useAttachmentImage } from '../lib/attachments.js';
import { codeColors } from '../lib/code-colors.js';
import { money } from '../lib/run-facts.js';
import { setView, store, useAppSelector, type ChatAttachmentRef, type ChatMessage } from '../store/index.js';
import { isOpening } from '../lib/goes-now.js';
import { openFile, openFiles } from '../lib/open-files.js';
import { sameFolder } from '../lib/projects.js';
import { CascadeMark } from './CascadeMark.js';
import { MermaidBlock } from './MermaidBlock.js';
import { Picture } from './Elsewhere';
import { ReadAloudButton } from './ReadAloud.js';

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

function BlinkCursor() {
  return <span aria-hidden style={{ display: 'inline-block', width: 7, height: 15, marginLeft: 2, background: 'var(--accent)', borderRadius: 2, animation: 'blink 1s step-end infinite', verticalAlign: 'middle' }} />;
}

function ThinkingBlock({ text, open }: { text: string; open: boolean }) {
  const [expanded, setExpanded] = useState(false);
  if (!text) return null;
  return (
    <div style={{ marginBottom: 6 }}>
      <button type="button" className="cx-facts" aria-expanded={expanded} onClick={() => setExpanded((e) => !e)}>
        {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        {open ? 'Thinking…' : 'Thinking'}
        {open && <span className="cx-dot is-on" />}
      </button>
      {expanded && <div className="cx-parts" style={{ padding: '10px 13px', color: 'var(--text-muted)', whiteSpace: 'pre-wrap', lineHeight: 1.55 }}>{text}</div>}
    </div>
  );
}

function CodeBlock({ language, source }: { language: string; source: string }) {
  const dark = useAppSelector((s) => s.app.themeDark || s.app.themePref === 'midnight');
  return (
    <SyntaxHighlighter
      style={codeColors(dark)}
      language={language}
      PreTag="div"
      customStyle={{ margin: '0 0 1em', padding: '12px 14px', borderRadius: 10, border: '1px solid var(--border)', background: 'var(--bg-raised)', fontSize: 12.5, lineHeight: 1.55 }}
      codeTagProps={{ style: { fontFamily: 'var(--font-mono)', fontSize: 'inherit', background: 'none', padding: 0 } }}
    >
      {source}
    </SyntaxHighlighter>
  );
}

// Markdown normally turns drive letters and file URLs into an empty href,
// which reloads this window. Keep them as input to ChatLink only, never as
// destinations for the browser or as image sources.
const chatUrl: UrlTransform = (url, key, node) =>
  node.tagName === 'a' && key === 'href' && /^(?:file:|[a-z]:(?:[/\\]|%5c))/i.test(url) ? url : defaultUrlTransform(url);

let lastLink = 0;
function ChatLink({ node: _node, href = '', children, ...props }: React.ComponentProps<'a'> & ExtraProps) {
  const [failed, setFailed] = useState(false);
  if (href.startsWith('#')) return <a {...props} href={href}>{children}</a>;
  if (/^(?:https?:\/\/|mailto:)/i.test(href)) return <a {...props} href={href} target="_blank" rel="noopener noreferrer">{children}</a>;

  const follow = async () => {
    const mine = ++lastLink;
    const before = store.getState().app;
    const { workspacePath, sessions, sessionId, place, view } = before;
    const folder = sessions.find((s) => s.sessionId === sessionId)?.workspacePath;
    if (!href || isOpening(before) || place !== 'here' || !workspacePath || (folder && !sameFolder(folder, workspacePath))) {
      setFailed(true);
      return;
    }
    const current = () => {
      const now = store.getState().app;
      return mine === lastLink && !isOpening(now) && workspacePath === now.workspacePath && sessionId === now.sessionId && view === now.view && place === now.place;
    };
    const path = await window.cascade?.fs.chatFile(workspacePath, href);
    // Load the tab before switching views. A file can disappear between
    // checking the link and reading it, or another chat may have been picked.
    if (path && current()) await openFile(path);
    if (!current()) return;
    const opened = !!path && openFiles().active === path;
    setFailed(!opened);
    if (opened) store.dispatch(setView('code'));
  };
  return (
    <>
      <a href="#" title={href || props.title} onClick={(e) => { e.preventDefault(); void follow().catch(() => setFailed(true)); }}>{children}</a>
      {failed && <span role="status" style={{ color: 'var(--warn)' }}> Couldn’t open this file in the current project.</span>}
    </>
  );
}

export const markdownComponents = {
  a: ChatLink,
  code({ className, children, ...rest }: { className?: string; children?: React.ReactNode }) {
    const source = String(children).replace(/\n$/, '');
    const language = /language-(\w+)/.exec(className ?? '')?.[1];
    // Within a line; one without a language that has several lines is a block all the same.
    if (!language && !String(children).includes('\n')) return <code {...rest}>{children}</code>;
    const highlighted = <CodeBlock language={language ?? 'text'} source={source} />;
    // ```mermaid fences render as live diagrams; anything unparseable
    // (including a fence still streaming in) falls back to the code block.
    return language === 'mermaid' ? <MermaidBlock code={source} fallback={highlighted} /> : highlighted;
  },
  pre: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  img: Picture,
  table: ({ children }: { children?: React.ReactNode }) => <div className="cx-tbl"><table>{children}</table></div>,
};

/** One file on a message or in the composer: an image's thumbnail, or a document's name. */
export function AttachmentChip({ file, compact, onRemove }: { file: ChatAttachmentRef; compact?: boolean; onRemove?: () => void }) {
  const { backendPort, authToken } = useAppSelector((s) => s.app);
  const src = useAttachmentImage(backendPort, authToken, file.kind === 'image' ? file.id : '');
  const name = attachmentName(file);
  const size = compact ? 44 : 64;
  return (
    <div title={name} style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', gap: 6, maxWidth: 220, border: '1px solid var(--border)', borderRadius: 8, background: 'var(--bg-surface)', padding: file.kind === 'image' && src ? 0 : '5px 8px', fontSize: 11.5, color: 'var(--text)' }}>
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

function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  const copy = () => { void navigator.clipboard.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1800); }).catch(() => {}); };
  return <button type="button" className="cx-icon" aria-label={done ? 'Copied' : 'Copy the answer'} title={done ? 'Copied' : 'Copy the answer'} onClick={copy}>{done ? <Check size={15} /> : <Copy size={15} />}</button>;
}

/** What a run came to, over its answer: opens to what each part of the work cost. */
export interface RunFacts { line: string; parts?: Record<string, number> | null; onAgents?: () => void; onWhy: () => void }
function Facts({ line, parts, onAgents, onWhy }: RunFacts) {
  const [open, setOpen] = useState(false);
  const costs = Object.entries(parts ?? {}).sort(([, a], [, b]) => b - a).slice(0, 6);
  return (
    <>
      <button type="button" className="cx-facts" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <Network size={13} /> {line} {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
      </button>
      {open && (
        <div className="cx-parts">
          {costs.map(([part, usd]) => <div key={part}><span className="cx-name">{part}</span><b>{money(usd)}</b></div>)}
          <div style={{ justifyContent: 'flex-start', gap: 4, padding: '4px 0', marginLeft: -7 }}>
            {onAgents && <button type="button" className="cx-icon" onClick={onAgents}><Network size={14} /> Show the agents</button>}
            <button type="button" className="cx-icon" onClick={onWhy}><HelpCircle size={14} /> Why these models?</button>
          </div>
        </div>
      )}
    </>
  );
}

export function Message({ message, compact, facts, doing, children }: {
  message: Pick<ChatMessage, 'role' | 'content' | 'streaming' | 'attachments'>;
  compact?: boolean;
  facts?: RunFacts;
  /** What is being done, while there is no word of the answer yet or it is being gone over. */
  doing?: string;
  /** More to do with it, after copying and reading aloud. */
  children?: React.ReactNode;
}) {
  const isUser = message.role === 'user';
  const { thinking, answer, thinkingOpen } = isUser
    ? { thinking: '', answer: message.content, thinkingOpen: false }
    : splitThinking(message.content);
  const hasAnswer = answer.trim().length > 0;
  // A streamed answer re-renders on every token, and each render parses all of
  // it: quadratic over a long answer. usePacedText renders the newest text as
  // often as its cost allows; the renders between reuse the memoised element.
  // One preparer per message re-reads just what follows its last final block.
  const shown = usePacedText(isUser ? '' : answer);
  const [prepare] = useState(createAnswerPreparer);
  const rendered = useMemo(() => (isUser ? null : (
    <ReactMarkdown remarkPlugins={CHAT_REMARK_PLUGINS} rehypePlugins={message.streaming ? STREAMING_REHYPE_PLUGINS : CHAT_REHYPE_PLUGINS} urlTransform={chatUrl} components={markdownComponents}>{prepare(shown)}</ReactMarkdown>
  )), [isUser, prepare, shown, message.streaming]);

  if (isUser) {
    return (
      <div className="cx-you" data-role="user">
        {!!message.attachments?.length && (
          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 6 }}>
            {message.attachments.map((f) => <AttachmentChip key={f.id} file={f} compact={compact} />)}
          </div>
        )}
        {hasAnswer && <div>{message.content}</div>}
      </div>
    );
  }
  return (
    <div data-role="assistant">
      <div className="cx-by"><CascadeMark size={18} animate={!!message.streaming} /> Cascade</div>
      {facts?.line && <Facts {...facts} />}
      <ThinkingBlock text={thinking} open={thinkingOpen} />
      {hasAnswer && <div className="cx-read">{rendered}</div>}
      {message.streaming && (doing
        ? <div role="status" style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: hasAnswer ? 10 : 0, color: 'var(--text-muted)', fontSize: 13 }}><span className="cx-dot is-on" />{doing}</div>
        : !thinking || hasAnswer ? <BlinkCursor /> : null)}
      {hasAnswer && !message.streaming && (
        <div className="cx-acts"><CopyButton text={answer} /><ReadAloudButton text={answer} />{children}</div>
      )}
    </div>
  );
}
