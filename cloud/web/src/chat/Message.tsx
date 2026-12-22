import { useContext, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { answerArrived, pageVoice } from '@cascade/speech';
import { toast } from '../lib/toast.js';
import { AnimatePresence, motion } from 'framer-motion';
import { Copy, Check, RotateCcw, ChevronDown, ChevronLeft, ChevronRight, Pencil, Trash2, FileText, Download, UploadCloud, Loader2, Eye, ThumbsUp, ThumbsDown, Image as ImageIcon, Film, Clock, Square, Volume2 } from 'lucide-react';
import { uploadUrl, saveFile, setFeedback, clearFeedback, fileDownloadUrl, type Verdict, type PendingMedia } from '../lib/api.js';
import { usePendingMedia, markPendingMediaSaved } from '../lib/pendingMedia.js';
import Markdown from '../components/Markdown.js';
import { LocalFileContext, LocalFilesListContext, linkedLocalFiles, namedLocalFiles, type OpenLocalFile } from '../components/localFileLinks.js';
import { normalizeSandboxPath } from '../sandbox/paths.js';
import FileViewerModal from '../components/FileViewerModal.js';
import { fileExt } from '../lib/fileKind.js';
import { isExportableExt, renderExport, exportLabel, sourceHint } from '../lib/exporters.js';
import ActivityDrawer from './ActivityDrawer.js';
import type { ChatMessage } from './useChatSession.js';
import type { TraceNode, WhyReport } from '../lib/types.js';

// Compact "12k chars" / "980 chars" label for a document attachment's size.
function formatChars(n: number): string {
  return n >= 1000 ? `${Math.round(n / 1000)}k chars` : `${n} chars`;
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

interface GeneratedFile { name: string; content: string }

// A hosted run delivers files as ```file:<name>``` fenced blocks (it has no disk
// tools). Pull them out so we can render download/save cards instead of raw code.
export function extractGeneratedFiles(md: string): { files: GeneratedFile[]; rest: string } {
  const files: GeneratedFile[] = [];
  const rest = md.replace(/```file:([^\n`]+)\n([\s\S]*?)```/g, (_m, name: string, content: string) => {
    files.push({ name: name.trim().slice(0, 200), content: content.replace(/\n$/, '') });
    return '';
  });
  return { files, rest: rest.replace(/\n{3,}/g, '\n\n').trim() };
}

/** base64 (no data: prefix) of a Blob, for the metered binary save. */
function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result).split(',')[1] ?? '');
    fr.onerror = () => reject(fr.error);
    fr.readAsDataURL(blob);
  });
}

/** View + free browser download (client Blob) + optional metered save to Cascade.
 *  For Office/PDF names (.pdf/.xlsx/.docx/.pptx) the model's Markdown/CSV source
 *  is rendered into the real binary in the browser: View previews it (PDF inline,
 *  Office as its source), Download and Save produce the binary. */
// The prototype's file card: a raised row with a coloured document badge.
const FILE_CARD = 'flex max-w-[520px] flex-wrap items-center gap-3 rounded-[14px] bg-card px-3 py-2.5';
const FILE_CARD_STYLE = { boxShadow: 'var(--glass-shadow), inset 0 0 0 1px rgb(var(--c-elev) / 0.1)' };
// Office's own colours, so a .docx reads as Word at a glance.
const FILE_ICON_BG: Record<string, string> = { docx: '#2B579A', pptx: '#C43E1C', xlsx: '#107C41', pdf: '#B30B00' };

function FileIcon({ ext }: { ext: string }) {
  return (
    <span
      aria-hidden="true"
      className="flex h-10 w-[34px] shrink-0 items-end justify-center rounded-md pb-1 font-mono text-[8.5px] font-semibold uppercase text-white"
      style={{ background: FILE_ICON_BG[ext] ?? '#57606A' }}
    >
      {(ext || 'file').slice(0, 4)}
    </span>
  );
}

/**
 * A file the run made in this chat's sandbox and the reply links to: the deliverable,
 * shown as a card under the reply with a Download button, not only as a link in the text.
 */
function SandboxFileCard({ path, open }: { path: string; open: OpenLocalFile }) {
  const [state, setState] = useState<'idle' | 'busy' | 'missing'>('idle');
  const name = path.split('/').pop() || path;
  const download = () => {
    setState('busy');
    open(path).then((found) => setState(found ? 'idle' : 'missing'), () => setState('missing'));
  };
  return (
    <div className="flex items-center gap-3 rounded-xl bg-card px-3 py-2.5" style={{ boxShadow: 'inset 0 0 0 1px rgb(var(--c-elev) / 0.14)' }}>
      <FileIcon ext={fileExt(name)} />
      <div className="min-w-0 flex-1">
        <div className="truncate text-[14px] font-medium text-ink-50" title={path}>{name}</div>
        <div className="text-[12px] text-ink-500">
          {state === 'missing' ? 'Not in this chat\'s sandbox: it lasts only while this tab is open' : 'In this chat\'s sandbox'}
        </div>
      </div>
      <button
        type="button"
        onClick={download}
        disabled={state === 'busy'}
        aria-label={`Download ${name}`}
        className="cz-btn cz-btn-sm shrink-0"
      >
        <Download size={14} /> Download
      </button>
    </div>
  );
}

/** `canSave`: false for a reader of a shared chat, who may have no account to save to. */
export function GeneratedFileCard({ file, canSave = true }: { file: GeneratedFile; canSave?: boolean }) {
  const [busy, setBusy] = useState(false);     // metered save
  const [saved, setSaved] = useState(false);
  const [dl, setDl] = useState(false);          // binary render + download
  const [vw, setVw] = useState(false);          // rendering the PDF for preview
  const [error, setError] = useState<string | null>(null);
  const [viewing, setViewing] = useState(false);
  const [pdfUrl, setPdfUrl] = useState<string | null>(null);
  const ext = fileExt(file.name);
  const exportable = isExportableExt(ext);
  const size = new Blob([file.content]).size;
  // How to preview an Office export's *source* (the fenced body the model wrote).
  const sourceKind = ext === 'xlsx' ? 'csv' : ext === 'docx' || ext === 'pptx' ? 'markdown' : undefined;

  function saveBlob(blob: Blob, name: string) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  async function download() {
    if (exportable) {
      setDl(true); setError(null);
      try { saveBlob(await renderExport(ext, file.content, file.name), file.name); }
      catch (e) { setError(e instanceof Error ? e.message : `Could not generate the ${exportLabel(ext)}.`); }
      finally { setDl(false); }
      return;
    }
    saveBlob(new Blob([file.content], { type: 'text/plain;charset=utf-8' }), file.name);
  }
  async function view() {
    setError(null);
    if (ext === 'pdf') { // render the real PDF and preview it inline
      setVw(true);
      try { setPdfUrl(URL.createObjectURL(await renderExport('pdf', file.content, file.name))); setViewing(true); }
      catch (e) { setError(e instanceof Error ? e.message : 'Could not render the PDF.'); }
      finally { setVw(false); }
      return;
    }
    setViewing(true); // text files, and Office source previews
  }
  function closeView() {
    setViewing(false);
    if (pdfUrl) { URL.revokeObjectURL(pdfUrl); setPdfUrl(null); }
  }
  async function save() {
    if (busy || saved) return;
    setBusy(true); setError(null);
    try {
      if (exportable) {
        const b64 = await blobToBase64(await renderExport(ext, file.content, file.name));
        await saveFile({ name: file.name, content: b64, encoding: 'base64' });
      } else {
        await saveFile({ name: file.name, content: file.content });
      }
      setSaved(true); window.dispatchEvent(new CustomEvent('cascade:files-changed'));
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not save.'); }
    finally { setBusy(false); }
  }
  const saveButton = (small: boolean) => (
    <button type="button" onClick={save} disabled={busy || saved} className={`cz-btn cz-btn-sm ${small ? 'shrink-0' : ''}`}>
      {busy ? <Loader2 size={13} className="animate-spin" /> : saved ? <Check size={13} /> : <UploadCloud size={13} />} {saved ? 'Saved' : 'Save'}
    </button>
  );
  return (
    <div className={FILE_CARD} style={FILE_CARD_STYLE}>
      <FileIcon ext={ext} />
      <div className="min-w-[140px] flex-1">
        <b className="block truncate font-medium text-ink-50">{file.name}</b>
        <span className="block truncate text-[12px] text-ink-500">
          {exportable ? `${exportLabel(ext)} document ${sourceHint(ext)}` : formatBytes(size)}{error ? ` · ${error}` : ''}
        </span>
      </div>
      <button type="button" onClick={view} disabled={vw} className="cz-btn cz-btn-ghost cz-btn-sm">
        {vw ? <Loader2 size={14} className="animate-spin" /> : <Eye size={14} />} Open
      </button>
      <button type="button" onClick={download} disabled={dl} aria-label="Download" title="Download" className="cz-btn cz-btn-ghost cz-btn-sm">
        {dl ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
      </button>
      {canSave && saveButton(false)}
      {viewing && (
        <FileViewerModal
          name={file.name}
          mime={ext === 'pdf' ? 'application/pdf' : undefined}
          content={exportable ? (ext === 'pdf' ? undefined : file.content) : file.content}
          src={ext === 'pdf' ? (pdfUrl ?? undefined) : undefined}
          kindOverride={exportable ? (ext === 'pdf' ? 'pdf' : sourceKind) : undefined}
          onClose={closeView}
          {...(canSave ? { actions: saveButton(true) } : {})}
        />
      )}
    </div>
  );
}

// Generated media is referenced in the reply as `/api/files/<id>` — usually
// `![alt](…)` for an image, a plain link for a video/audio clip. Collect every
// such id so the still-unsaved ones can be offered a Save card; ids the server
// doesn't list as pending are saved files and need no card.
function extractMediaIds(md: string): string[] {
  const ids = new Set<string>();
  for (const m of md.matchAll(/\/api\/files\/([A-Za-z0-9._~%-]+)/g)) {
    if (m[1]) ids.add(m[1]);
  }
  return [...ids];
}

/** "23h" / "45m" / "expired" — how long is left to decide. */
function formatRemaining(expiresAt: number, now = Date.now()): string {
  const ms = expiresAt - now;
  if (ms <= 0) return 'expired';
  const hours = Math.floor(ms / (60 * 60 * 1000));
  if (hours >= 1) return `${hours}h`;
  return `${Math.max(1, Math.floor(ms / (60 * 1000)))}m`;
}

/**
 * The unsaved-artifact card for a generated image/video — the media twin of
 * GeneratedFileCard.
 *
 * The asymmetry with text/office exports is unavoidable: those live in the
 * model's own reply, so the browser can rebuild them at any time and nothing
 * is stored until Save. A picture is real binary that only exists because a
 * server-side tool call produced it, so it is parked server-side — but
 * deliberately outside the storage quota and on a timer, so the user's choice
 * still decides whether it is kept. Download is free (the bytes are already
 * theirs to fetch); Save is the metered action, and the only one that spends
 * quota.
 */
function GeneratedMediaCard({ media, saved }: { media: PendingMedia; saved: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isVideo = media.mime.startsWith('video/');
  const Icon = isVideo ? Film : ImageIcon;

  async function save() {
    if (busy || saved) return;
    setBusy(true); setError(null);
    try {
      // The same POST /api/files the text/office cards use — the server holds
      // the bytes already, so this sends the id instead of re-uploading them.
      await saveFile({ pendingMediaId: media.id });
      markPendingMediaSaved(media.id);
      window.dispatchEvent(new CustomEvent('cascade:files-changed'));
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not save.'); }
    finally { setBusy(false); }
  }

  return (
    <div data-testid="generated-media-card" className={FILE_CARD} style={FILE_CARD_STYLE}>
      <span className="flex h-10 w-[34px] shrink-0 items-center justify-center rounded-md bg-sunk text-ink-300"><Icon size={16} /></span>
      <div className="min-w-[140px] flex-1">
        <div className="flex items-center gap-1.5">
          <b className="truncate font-medium text-ink-50">{media.name}</b>
          {saved ? (
            <span className="shrink-0 rounded bg-success-500/12 px-1 py-px text-[9px] font-semibold uppercase tracking-wide text-success-300">
              Saved
            </span>
          ) : (
            <span className="flex shrink-0 items-center gap-0.5 rounded bg-warning-500/12 px-1 py-px text-[9px] font-semibold uppercase tracking-wide text-warning-300">
              <Clock size={9} /> Temporary
            </span>
          )}
        </div>
        <div className="truncate text-[12px] text-ink-500">
          {formatBytes(media.size)} · {saved
            ? 'Saved to your Cascade files.'
            : `Expires in ${formatRemaining(media.expiresAt)} unless you save it.`}
          {error ? ` · ${error}` : ''}
        </div>
      </div>
      <a
        href={fileDownloadUrl(media.id)}
        download={media.name}
        className="cz-btn cz-btn-ghost cz-btn-sm"
      >
        <Download size={14} /> Download
      </a>
      <button
        type="button"
        onClick={save}
        disabled={busy || saved}
        className="cz-btn cz-btn-sm"
      >
        {busy ? <Loader2 size={13} className="animate-spin" /> : saved ? <Check size={13} /> : <UploadCloud size={13} />} {saved ? 'Saved' : 'Save'}
      </button>
    </div>
  );
}

// Tier dots take the theme's tier tokens (azure → sky → teal), so a reply's
// tier reads the same here as in the run tree, the tier mix and the mark.
const TIER_DOT: Record<string, string> = { T1: 'bg-t1', T2: 'bg-t2', T3: 'bg-t3' };

/**
 * The receipt line under every reply: which tier and model served it, what it
 * cost, and what delegating below T1 saved. It IS the /why toggle — the
 * detail sits behind the number it explains.
 */
function Receipt({ message, open, onToggle }: { message: ChatMessage; open: boolean; onToggle?: () => void }) {
  const saved = message.why?.savedUsd ?? 0;
  // A reply doesn't always carry its tier/model directly. The /why report
  // names the tier that did the most work (`why.tier`/`why.model`), so fall
  // back to that; only if it's missing, look the model up by tier.
  const whyModels = message.why?.models ?? {};
  // With no token or cost figures (a provider that reports no usage) the
  // report names no tier; when one tier served the whole run, it is that one.
  const served = Object.keys(whyModels);
  const tier = message.tier ?? message.why?.tier ?? (served.length === 1 ? served[0] : undefined);
  const rawModel = message.model ?? message.why?.model ?? (tier ? whyModels[tier] : undefined);
  // "openai-compatible:stub-model" → "stub-model": the provider is noise here.
  const model = rawModel ? rawModel.slice(rawModel.indexOf(':') + 1) : undefined;
  const body = (
    <>
      <span className={`h-[7px] w-[7px] shrink-0 rounded-full ${tier ? TIER_DOT[tier] ?? 'bg-ink-500' : 'accent-grad'}`} />
      {tier && <span>{tier}</span>}
      {model ? <span className="truncate">{tier ? '· ' : ''}{model}</span> : !tier && <span className="font-sans">Cascade</span>}
      {typeof message.costUsd === 'number' && message.costUsd > 0 && <span>· ${message.costUsd.toFixed(4)}</span>}
      {saved > 0 && <span className="text-success-300">· saved ${saved < 0.01 ? saved.toFixed(4) : saved.toFixed(2)}</span>}
      {message.cancelled && (
        <span className="rounded-full bg-sunk px-1.5 font-sans text-[11px] text-ink-300">stopped</span>
      )}
    </>
  );
  if (!onToggle) {
    return <span className="receipt flex min-w-0 items-center gap-1.5 text-ink-500">{body}</span>;
  }
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      title="Why this tier and model, and what it saved"
      className="receipt -ml-2 flex min-w-0 items-center gap-[7px] rounded-lg px-2 py-[3px] text-ink-500 hover:bg-elev/[0.05] hover:text-ink-300"
    >
      {body}
      <span className="sr-only">/why</span>
    </button>
  );
}

function WhyPanel({ why, onOpenSpend }: { why: WhyReport; onOpenSpend?: () => void }) {
  const tiers = Object.keys(why.costByTier).filter((t) => (why.costByTier[t] ?? 0) > 0);
  const spent = tiers.reduce((sum, t) => sum + (why.costByTier[t] ?? 0), 0);
  const allT1 = spent + Math.max(0, why.savedUsd);
  return (
    <div className="mt-1 flex flex-col gap-3 rounded-[14px] bg-card px-4 py-3.5 text-[13px] text-ink-300" style={{ boxShadow: 'inset 0 0 0 1px rgb(var(--c-elev) / 0.1)' }}>
      {why.savedUsd > 0 && (
        <div className="flex flex-col gap-2">
          <p className="m-0 font-medium text-ink-50">
            Saved <span className="receipt text-success-300">${why.savedUsd.toFixed(4)}</span> · {why.savedPct}% less than running it all on T1
          </p>
          {/* Both bars share one scale: the all-T1 cost is the full width. */}
          <div className="receipt grid grid-cols-[5.5rem_1fr_auto] items-center gap-x-3 gap-y-1.5 text-ink-400">
            <span>Cascade</span>
            <span className="h-1.5 overflow-hidden rounded-full bg-elev/10">
              <span className="block h-full rounded-full" style={{ width: `${allT1 > 0 ? Math.max(2, (spent / allT1) * 100) : 0}%`, background: 'var(--cascade-ramp-x)' }} />
            </span>
            <span>${spent.toFixed(4)}</span>
            <span>All on T1</span>
            <span className="h-1.5 overflow-hidden rounded-full bg-elev/10">
              <span className="block h-full w-full rounded-full bg-ink-500" />
            </span>
            <span>${allT1.toFixed(4)}</span>
          </div>
        </div>
      )}
      {why.decisions.length > 0 && (
        <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
          {why.decisions.map((d, i) => (
            <li key={i} className="flex gap-2">
              <span className="min-w-[78px] shrink-0 pt-px font-mono text-[11px] text-ink-500">{d.kind}</span>
              <span className="leading-snug">{d.detail}</span>
            </li>
          ))}
        </ul>
      )}
      {tiers.length > 0 && (
        <div className="flex flex-col gap-1 border-t border-elev/10 pt-2.5">
          {tiers.map((t) => (
            <div key={t} className="flex items-center justify-between font-mono text-[11px]">
              <span className="flex items-center gap-2"><span className={`h-1.5 w-1.5 rounded-full ${TIER_DOT[t] ?? 'bg-ink-500'}`} />{t}{why.models[t] ? ` · ${why.models[t]}` : ''}</span>
              <span className="text-ink-400">${(why.costByTier[t] ?? 0).toFixed(4)}</span>
            </div>
          ))}
        </div>
      )}
      {onOpenSpend && (
        <button type="button" onClick={onOpenSpend} className="-ml-2 self-start rounded-lg px-2 py-1 text-[12.5px] text-ink-400 hover:bg-elev/[0.05] hover:text-ink-50">
          All spending and savings →
        </button>
      )}
    </div>
  );
}

/**
 * Thumbs up / down on one assistant reply.
 *
 * Pressing the active thumb again withdraws the vote rather than casting the
 * opposite one — "I take that back" and "I disagree" are different, and only
 * the user knows which they meant.
 *
 * The button state updates before the request resolves and rolls back on
 * failure: a rating is a throwaway gesture, and making someone wait on a round
 * trip to see their own click register is how a feature like this goes unused.
 */
function FeedbackButtons({ messageId, initial }: { messageId: string; initial?: Verdict }) {
  const [verdict, setVerdict] = useState<Verdict | undefined>(initial);

  const cast = async (next: Verdict) => {
    const prev = verdict;
    const withdrawing = prev === next;
    setVerdict(withdrawing ? undefined : next);
    try {
      if (withdrawing) await clearFeedback(messageId);
      else await setFeedback(messageId, next);
    } catch {
      setVerdict(prev);
    }
  };

  return (
    <>
      <button
        type="button"
        aria-label="Good response"
        aria-pressed={verdict === 'good'}
        onClick={() => void cast('good')}
        className={`cz-ib cz-ib-sm ${verdict === 'good' ? 'text-accent-500' : ''}`}
      >
        <ThumbsUp size={14} />
      </button>
      <button
        type="button"
        aria-label="Poor response"
        aria-pressed={verdict === 'bad'}
        onClick={() => void cast('bad')}
        className={`cz-ib cz-ib-sm ${verdict === 'bad' ? 'text-accent-500' : ''}`}
      >
        <ThumbsDown size={14} />
      </button>
    </>
  );
}

function CopyButton({ getText, className }: { getText: () => string; className?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      aria-label="Copy"
      onClick={() => {
        void navigator.clipboard.writeText(getText());
        setCopied(true);
        setTimeout(() => setCopied(false), 1200);
      }}
      className={className ?? 'cz-ib cz-ib-sm'}
    >
      {copied ? <Check size={14} className="text-success-500" /> : <Copy size={14} />}
    </button>
  );
}

/** Reads the answer aloud with the device's own voice; the same button stops it. */
export function ReadAloudButton({ id, getText }: { id: string; getText: () => string }) {
  const voice = pageVoice();
  const { reading, problem } = useSyncExternalStore(voice.subscribe, voice.state);
  // Another chat, or the page, takes the answer away: its voice goes with it.
  useEffect(() => () => { if (voice.state().reading === id) voice.stop(); }, [voice, id]);
  const failed = problem?.id === id ? problem.message : null;
  useEffect(() => { if (failed) toast(failed); }, [failed]);
  if (!voice.supported()) return null;
  const mine = reading === id;
  return (
    <button
      type="button"
      aria-label={mine ? 'Stop reading' : 'Read aloud'}
      title={mine ? 'Stop reading' : 'Read aloud'}
      aria-pressed={mine}
      onClick={() => { if (mine) voice.stop(); else void voice.read(id, getText()); }}
      className={`cz-ib cz-ib-sm ${mine ? 'text-accent-500' : ''}`}
    >
      {mine ? <Square size={13} /> : <Volume2 size={15} />}
    </button>
  );
}

// The < n/m > branch navigator — shown on any message that has siblings (an
// edited prompt or a regenerated reply), stepping the active path between them.
function SiblingNav({ message, onSelect }: { message: ChatMessage; onSelect?: (id: string) => void }) {
  const ids = message.siblingIds;
  if (!ids || ids.length < 2 || !onSelect) return null;
  const idx = ids.indexOf(message.id);
  if (idx < 0) return null;
  const prev = ids[idx - 1];
  const next = ids[idx + 1];
  return (
    <span className="inline-flex items-center font-mono text-[12px] text-ink-500">
      <button
        type="button"
        aria-label="Previous version"
        disabled={!prev}
        onClick={() => prev && onSelect(prev)}
        className="cz-ib cz-ib-sm"
      >
        <ChevronLeft size={14} />
      </button>
      <span className="tabular-nums">{idx + 1}/{ids.length}</span>
      <button
        type="button"
        aria-label="Next version"
        disabled={!next}
        onClick={() => next && onSelect(next)}
        className="cz-ib cz-ib-sm"
      >
        <ChevronRight size={14} />
      </button>
    </span>
  );
}

// Reasoning-tuned models (Anthropic thinking, OpenAI reasoning, and local GGUF
// models that emit it natively) surface their chain-of-thought as literal
// `<think>…</think>` markup inline in the text (see src/providers/anthropic.ts
// and openai.ts). Split it out so it renders as a collapsed "Thoughts" block
// instead of leaking into the answer. An unterminated trailing `<think>` means
// the model is still thinking — everything after it is in-progress reasoning,
// not answer text. Mirrors the desktop app's ChatPanel.
export function splitThinking(content: string): { thinking: string; answer: string; thinkingOpen: boolean } {
  let thinking = '';
  let answer = content.replace(/<think>([\s\S]*?)<\/think>\s*/g, (_m, inner: string) => {
    thinking += (thinking ? '\n\n' : '') + inner.trim();
    return '';
  });
  let thinkingOpen = false;
  const openIdx = answer.indexOf('<think>');
  if (openIdx !== -1) {
    thinkingOpen = true;
    thinking += (thinking ? '\n\n' : '') + answer.slice(openIdx + '<think>'.length).trim();
    answer = answer.slice(0, openIdx);
  }
  return { thinking: thinking.trim(), answer: answer.trim(), thinkingOpen };
}

function ThinkingBlock({ text, streaming }: { text: string; streaming?: boolean }) {
  const [open, setOpen] = useState(false);
  if (!text) return null;
  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="-ml-2 flex items-center gap-[7px] self-start rounded-lg px-2 py-1 text-[13.5px] text-ink-300 hover:bg-elev/[0.05] hover:text-ink-50"
        aria-expanded={open}
      >
        <ChevronRight size={14} className={open ? 'rotate-90 transition-transform' : 'transition-transform'} />
        <span>{streaming ? 'Thinking…' : 'Thought process'}</span>
        {streaming && <span className="accent-grad h-1.5 w-1.5 animate-pulse rounded-full" />}
      </button>
      {open && (
        <div className="prose prose-invert prose-sm mt-1 max-w-none border-l-2 border-elev/[0.17] py-0.5 pl-3.5 text-ink-300">
          <Markdown>{text}</Markdown>
        </div>
      )}
    </div>
  );
}

interface Props {
  message: ChatMessage;
  /** A run is in flight — gates edit/regenerate submission. */
  busy?: boolean;
  /** Regenerate this assistant reply as a new sibling. */
  onRegenerate?: () => void;
  /** Edit this user turn: forks a new branch and re-runs. */
  onEdit?: (newText: string) => void;
  /** Delete this message and its whole subtree. */
  onDelete?: () => void;
  /** Switch the active path to a sibling (the < n/m > arrows). */
  onSelectSibling?: (messageId: string) => void;
  /** A new number opens this reply's /why and brings it into view. */
  whyRequest?: number;
  /** Opens the spend & savings report from this reply's /why. */
  onOpenSpend?: () => void;
}

/** "1 manager · 3 workers", "Worked through 4 sections · 9 workers", or "1 worker · thought process". */
function traceSummary(trace: TraceNode[]): string {
  const managers = trace.filter((n) => n.role.startsWith('T2')).length;
  const workers = trace.filter((n) => n.role.startsWith('T3')).length;
  const w = `${workers} worker${workers === 1 ? '' : 's'}`;
  if (managers === 0) return workers === 0 ? 'Thought process' : `${w} · thought process`;
  return managers > 1 ? `Worked through ${managers} sections · ${w}` : `${managers} manager · ${w}`;
}

/** The finished run's agents, folded above the answer — the tree the live run showed. */
function TraceFold({ trace }: { trace: TraceNode[] }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-col">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="-ml-2 flex max-w-full items-center gap-[7px] self-start rounded-lg px-2 py-1 text-[13.5px] text-ink-300 hover:bg-elev/[0.05] hover:text-ink-50"
      >
        <ChevronRight size={14} className={open ? 'rotate-90 transition-transform' : 'transition-transform'} />
        <span className="truncate">{traceSummary(trace)}</span>
      </button>
      {open && (
        <div className="border-l-2 border-elev/[0.17] pl-3.5">
          <ActivityDrawer activity={trace.map((n, i) => ({ tierId: n.id, role: n.role, label: n.label, model: n.model, status: n.status, ...(n.thinking ? { thinking: n.thinking } : {}), order: i }))} />
        </div>
      )}
    </div>
  );
}

export default function Message({ message, busy, onRegenerate, onEdit, onDelete, onSelectSibling, whyRequest, onOpenSpend }: Props) {
  const attachments = message.attachments ?? [];
  const images = attachments.filter((a) => a.mime.startsWith('image/'));
  const docs = attachments.filter((a) => a.kind === 'document' || (!a.mime.startsWith('image/') && !!a.filename));
  const [whyOpen, setWhyOpen] = useState(false);
  const whyRef = useRef<HTMLDivElement>(null);
  // Results animate only for a reply this view watched stream in: history
  // loaded from the server appears as it is, with nothing replaying.
  const sawStreaming = useRef(!!message.streaming);
  if (message.streaming) sawStreaming.current = true;
  const justFinished = sawStreaming.current && !message.streaming;
  useEffect(() => {
    if (justFinished && message.role === 'assistant' && !message.cancelled) answerArrived(message.id, splitThinking(message.content).answer);
    // Once, when it is complete.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [justFinished]);
  // Scroll once the panel has finished opening: before then it has no height,
  // and a long one would open below the viewport.
  const scrollToWhy = useRef(false);
  const showWhy = () => whyRef.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
  useEffect(() => {
    if (whyRequest === undefined) return;
    if (whyRef.current) { showWhy(); return; }
    scrollToWhy.current = true;
    setWhyOpen(true);
  }, [whyRequest]);
  const [editing, setEditing] = useState(false);
  // On a touch screen, which has no hover, a message's actions wait for a tap on it.
  const [actionsShown, setActionsShown] = useState(false);
  const actionsId = useId();
  const openLocal = useContext(LocalFileContext);
  // Files the finished reply names in backticks that really are in this chat's sandbox: the
  // deliverables (a zip, a picture, a report), each offered as a card like a linked one.
  const listLocal = useContext(LocalFilesListContext);
  // From the visible answer only: a file the reasoning mentions on the way is not a deliverable.
  const namedHere = message.role === 'assistant' && !message.streaming && openLocal && listLocal
    ? namedLocalFiles(splitThinking(message.content).answer)
    : [];
  const namedKey = namedHere.join('\n');
  const [deliveredNamed, setDeliveredNamed] = useState<string[]>([]);
  useEffect(() => {
    if (!namedKey || !listLocal) { setDeliveredNamed([]); return; }
    let live = true;
    listLocal().then((paths) => {
      if (!live) return;
      const there = new Set(paths);
      setDeliveredNamed(namedKey.split('\n').filter((p) => there.has(normalizeSandboxPath(p) ?? '')));
    }, () => { if (live) setDeliveredNamed([]); });
    return () => { live = false; };
  }, [namedKey, listLocal]);
  const [draft, setDraft] = useState(message.content);
  // Only a reply that actually references generated media asks the server
  // which of it is still unsaved — an ordinary chat turn costs no request.
  const mediaIds = message.role === 'assistant' && !message.streaming ? extractMediaIds(message.content) : [];
  const { media: pendingMedia, savedIds } = usePendingMedia(mediaIds.length > 0);
  const unsavedMedia = mediaIds.length
    ? pendingMedia.filter((m) => mediaIds.includes(m.id))
    : [];

  function submitEdit() {
    const text = draft.trim();
    if (!text || busy) return;
    onEdit?.(text);
    setEditing(false);
  }

  if (message.role === 'user') {
    return (
      <div data-role="user" className="group flex flex-col items-end gap-1.5">
        {images.length > 0 && (
          <div className="flex flex-wrap justify-end gap-2">
            {images.map((a) => (
              <img
                key={a.id}
                src={uploadUrl(a.id)}
                alt="attachment"
                className="max-h-40 rounded-lg object-cover"
              />
            ))}
          </div>
        )}
        {docs.length > 0 && (
          <div className="flex flex-wrap justify-end gap-2">
            {docs.map((a) => (
              <div
                key={a.id}
                className="inline-flex h-[34px] max-w-[240px] items-center gap-[7px] rounded-lg bg-card px-2.5 text-[12.5px] text-ink-100"
                style={{ boxShadow: 'inset 0 0 0 1px rgb(var(--c-elev) / 0.17)' }}
              >
                <FileText size={14} className="shrink-0 text-ink-300" />
                <span className="truncate">{a.filename ?? 'document'}</span>
                {typeof a.charCount === 'number' && a.charCount > 0 && (
                  <span className="font-mono text-ink-500">{formatChars(a.charCount)}</span>
                )}
              </div>
            ))}
          </div>
        )}
        {editing ? (
          <div className="flex w-full max-w-[600px] flex-col gap-2">
            <textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); submitEdit(); }
                if (e.key === 'Escape') { setEditing(false); setDraft(message.content); }
              }}
              rows={Math.min(10, draft.split('\n').length + 1)}
              autoFocus
              className="cz-field h-auto min-h-[90px] resize-y py-2.5"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => { setEditing(false); setDraft(message.content); }}
                className="cz-btn cz-btn-quiet cz-btn-sm"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={submitEdit}
                disabled={busy || !draft.trim()}
                className="cz-btn cz-btn-sm"
              >
                Save as new branch
              </button>
            </div>
          </div>
        ) : (
          message.content && (
            <div
              onClick={() => setActionsShown((v) => !v)}
              className="max-w-[min(82%,600px)] whitespace-pre-wrap rounded-[14px] bg-bubble px-[15px] py-2.5 text-[15px] text-ink-50 [overflow-wrap:anywhere]"
            >
              {message.content}
            </div>
          )
        )}
        {!editing && (message.content || (message.siblingIds?.length ?? 0) > 1) && (
          // A keyboard on a touch screen has no tap and nothing else to focus here (the
          // bubble is text): this button is its way to the actions. Out of sight until it
          // has focus, and only where there is no hover, which shows them otherwise.
          <button
            type="button"
            aria-expanded={actionsShown}
            aria-controls={actionsId}
            onClick={() => setActionsShown((v) => !v)}
            className="sr-only rounded-md text-[12.5px] text-ink-300 focus:not-sr-only focus:px-2 focus:py-1 focus-visible:ring-2 focus-visible:ring-accent-400 [@media(hover:hover)]:hidden"
          >
            Message actions
          </button>
        )}
        {!editing && (message.content || (message.siblingIds?.length ?? 0) > 1) && (
          <div
            id={actionsId}
            data-testid="message-actions"
            data-shown={actionsShown || undefined}
            className={`flex items-center gap-px opacity-100 transition-opacity [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-focus-within:opacity-100 [@media(hover:hover)]:group-hover:opacity-100${actionsShown ? '' : ' [@media(hover:none)]:hidden [@media(hover:none)]:group-focus-within:flex'}`}
          >
            <SiblingNav message={message} onSelect={onSelectSibling} />
            <CopyButton getText={() => message.content} />
            {onEdit && (
              <button
                type="button"
                aria-label="Edit"
                disabled={busy}
                onClick={() => { setDraft(message.content); setEditing(true); }}
                className="cz-ib cz-ib-sm"
              >
                <Pencil size={14} />
              </button>
            )}
            {onDelete && (
              <button type="button" aria-label="Delete" onClick={onDelete} className="cz-ib cz-ib-sm">
                <Trash2 size={14} />
              </button>
            )}
          </div>
        )}
      </div>
    );
  }

  const hasReceipt = Boolean(message.tier || message.model || message.why || message.cancelled || message.costUsd);
  return (
    <div data-role="assistant" className="group flex flex-col gap-1.5">
      {message.streaming && !message.content ? (
        <span className="shimmer-text text-sm">Writing…</span>
      ) : (() => {
        // Reasoning (<think>…</think>) renders as a collapsed "Thoughts" block,
        // never inline in the answer. Files are pulled from the answer only once
        // complete — a partial fence mid-stream would render half a file.
        const { thinking, answer, thinkingOpen } = splitThinking(message.content);
        const { files, rest } = message.streaming
          ? { files: [] as GeneratedFile[], rest: answer }
          : extractGeneratedFiles(answer);
        return (
          <>
            {thinking && <ThinkingBlock text={thinking} streaming={message.streaming && thinkingOpen} />}
            {/* Only an orchestrated run has a tree worth folding: a direct answer
                has no managers, and "0 managers" says nothing. */}
            {!message.streaming && message.why?.trace?.some((n) => n.role.startsWith('T2') || !!n.thinking) && <TraceFold trace={message.why.trace} />}
            {rest && (
              <div className={`cascade-answer prose prose-invert max-w-none text-ink-100${message.streaming ? ' is-streaming' : justFinished ? ' cz-settle' : ''}`}>
                <Markdown>{rest}</Markdown>
              </div>
            )}
            {openLocal && !message.streaming && (() => {
              // Linked files, then the ones named in backticks that the sandbox has, each once.
              const linked = linkedLocalFiles(rest);
              const seen = new Set(linked.map((p) => normalizeSandboxPath(p) ?? p));
              const delivered = [...linked, ...deliveredNamed.filter((p) => !seen.has(normalizeSandboxPath(p) ?? p))];
              return delivered.length > 0 && (
                <div className="mt-1 flex flex-col gap-2" data-testid="sandbox-files">
                  {delivered.map((p) => <SandboxFileCard key={p} path={p} open={openLocal} />)}
                </div>
              );
            })()}
            {(files.length > 0 || unsavedMedia.length > 0) && (
              <div className="mt-1 flex flex-col gap-2">
                {files.map((f, i) => (
                  // A finished file drops into the thread with a small bounce.
                  <motion.div
                    key={`${f.name}-${i}`}
                    initial={justFinished ? { opacity: 0, y: -22, rotate: -2 } : false}
                    animate={{ opacity: 1, y: 0, rotate: 0 }}
                    transition={{ type: 'spring', stiffness: 360, damping: 18, delay: 0.35 + i * 0.12 }}
                  >
                    <GeneratedFileCard file={f} />
                  </motion.div>
                ))}
                {unsavedMedia.map((m) => (
                  <GeneratedMediaCard key={m.id} media={m} saved={savedIds.has(m.id)} />
                ))}
              </div>
            )}
          </>
        );
      })()}
      {/* The receipt stands on its own: a run stopped before its first token
          has no content but still needs "stopped" and its /why. The actions
          act on the text, so they wait for some. */}
      {!message.streaming && (message.content || hasReceipt) && (
        // The receipt prints out, left to right, once the answer has landed.
        <motion.div
          className="flex min-h-[28px] flex-wrap items-center gap-1.5"
          initial={justFinished ? { opacity: 0, y: -6, clipPath: 'inset(0 100% 0 0)' } : false}
          animate={{ opacity: 1, y: 0, clipPath: 'inset(0 0% 0 0)' }}
          transition={{ duration: 0.7, ease: [0.2, 0.8, 0.2, 1], delay: 0.15 }}
        >
          {hasReceipt && (
            <Receipt
              message={message}
              open={whyOpen}
              onToggle={message.why ? () => setWhyOpen((o) => !o) : undefined}
            />
          )}
          {message.content && (
            <div className="ml-auto flex items-center gap-px opacity-100 transition-opacity [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-focus-within:opacity-100 [@media(hover:hover)]:group-hover:opacity-100">
              <SiblingNav message={message} onSelect={onSelectSibling} />
              <CopyButton getText={() => splitThinking(message.content).answer || message.content} />
              <ReadAloudButton id={message.id} getText={() => splitThinking(message.content).answer} />
              {/* Only a persisted message can carry a verdict — an id is what the
                  server keys the vote on, and a still-streaming reply has none. */}
              {message.id && <FeedbackButtons messageId={message.id} initial={message.verdict} />}
              {onRegenerate && (
                <button type="button" aria-label="Regenerate" onClick={onRegenerate} disabled={busy} className="cz-ib cz-ib-sm">
                  <RotateCcw size={14} />
                </button>
              )}
              {onDelete && (
                <button type="button" aria-label="Delete" onClick={onDelete} className="cz-ib cz-ib-sm">
                  <Trash2 size={14} />
                </button>
              )}
            </div>
          )}
        </motion.div>
      )}
      <AnimatePresence initial={false}>
        {whyOpen && message.why && (
          <motion.div
            ref={whyRef}
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            onAnimationComplete={() => {
              if (!scrollToWhy.current) return;
              scrollToWhy.current = false;
              showWhy();
            }}
            className="overflow-hidden"
          >
            <WhyPanel why={message.why} onOpenSpend={onOpenSpend} />
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
