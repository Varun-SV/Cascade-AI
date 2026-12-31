import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { AlertTriangle, ExternalLink, Globe, Maximize2, Minimize2, MousePointerClick, RotateCw, Smartphone } from 'lucide-react';
import type { BrowserSandbox } from '../sandbox/sandbox.js';
import { SiteView, type SiteFiles } from '@cascade/preview';
import { useSandboxKey } from '../sandbox/useSandboxKey.js';
import { useBackStep } from '../lib/back.js';

interface Props {
  /** This tab's sandbox, or null when it has none. */
  sandbox: Pick<BrowserSandbox, 'files' | 'read' | 'given' | 'life'> & Partial<Pick<BrowserSandbox, 'onStatus'>> | null;
  /** Changes when the run does something, so the page is made again. */
  version: unknown;
  /** The run is still at work: it opens the page itself before it is done, and puts right what fails. */
  working?: boolean;
  /** Puts words into the message box, for the user to go on with. */
  onAsk?: (text: string) => void;
}

const tool = 'inline-flex h-7 min-w-7 items-center justify-center gap-1 rounded-md px-1.5 text-[12.5px] text-ink-400 hover:bg-elev/[0.06] hover:text-ink-100 aria-pressed:bg-accent-500/15 aria-pressed:text-accent-500';

/**
 * The website a run is building in this tab's sandbox, live in the chat. It runs in a frame that
 * reaches neither the app nor the network (src/preview/browser/frame.ts); the run sees the same page with view_image.
 */
export default function SitePreview({ sandbox, version, working = false, onAsk }: Props) {
  const key = useSandboxKey(sandbox);
  if (!sandbox) return null;
  return <Preview key={key} source={sandbox} version={version} working={working} {...(onAsk ? { onAsk } : {})} />;
}

function Preview({ source, version, working, onAsk }: { source: SiteFiles; version: unknown; working: boolean; onAsk?: (text: string) => void }) {
  const ask = useRef(onAsk);
  ask.current = onAsk;
  const [phone, setPhone] = useState(false);
  const [large, setLarge] = useState(false);
  const view = useMemo(() => new SiteView(source, { onAsk: (text) => { setLarge(false); ask.current?.(text); } }), [source]);
  const { pages, page, made, failed, wrong, blocked, outside, picking } = useSyncExternalStore(view.subscribe, view.state);
  const frame = useRef<HTMLIFrameElement>(null);

  useEffect(() => () => view.dispose(), [view]);
  useEffect(() => { view.refresh(); }, [view, version]);
  useEffect(() => (frame.current && made ? view.hear(frame.current) : undefined), [view, made]);

  useBackStep(large, () => setLarge(false));
  useEffect(() => {
    if (!large) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setLarge(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [large]);

  if (!page) return null;
  return (
    <section
      aria-label="Website preview"
      className={large ? 'fixed inset-0 z-50 flex flex-col bg-card p-2 sm:p-4' : 'overflow-hidden rounded-xl bg-sunk/60'}
      style={large ? undefined : { boxShadow: 'inset 0 0 0 1px rgb(var(--c-elev) / 0.1)' }}
    >
      <div className="flex flex-wrap items-center gap-1 px-2.5 py-1.5">
        <Globe size={14} className="shrink-0 text-ink-500" />
        {pages.length > 1 ? (
          <select
            aria-label="Page"
            value={page}
            onChange={(e) => view.choose(e.target.value)}
            className="min-w-0 max-w-[45%] truncate rounded-md bg-transparent py-0.5 font-mono text-[12.5px] text-ink-100"
          >
            {pages.map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
        ) : <span className="min-w-0 truncate font-mono text-[12.5px] text-ink-100" title={page}>{page}</span>}
        <span className="flex-1" />
        {onAsk && (
          <button type="button" onClick={() => view.point()} aria-pressed={picking} className={tool} title="Click a part of the page to ask for a change to it">
            <MousePointerClick size={14} /><span className="hidden sm:inline">{picking ? 'Click a part' : 'Change a part'}</span>
          </button>
        )}
        <button type="button" onClick={() => setPhone(!phone)} aria-pressed={phone} aria-label="As on a phone" title="As on a phone" className={tool}><Smartphone size={14} /></button>
        <button type="button" onClick={() => view.reload()} aria-label="Load the page again" title="Load the page again" className={tool}><RotateCw size={14} /></button>
        <button type="button" onClick={() => setLarge(!large)} aria-label={large ? 'Back to the chat' : 'Larger'} title={large ? 'Back to the chat' : 'Larger'} className={tool}>
          {large ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
        </button>
      </div>
      {failed && <p role="alert" className="m-0 px-3 pb-2 text-[12.5px] text-danger-500">{failed}</p>}
      {made && (
        <div className={`flex justify-center bg-elev/[0.05] ${large ? 'min-h-0 flex-1' : 'h-[min(460px,60dvh)]'}`}>
          <iframe
            key={made.turn}
            ref={frame}
            title={`Preview of ${made.page}`}
            sandbox="allow-scripts allow-forms"
            srcDoc={made.srcdoc}
            className="h-full border-0 bg-white"
            style={{ width: phone ? 'min(390px, 100%)' : '100%' }}
          />
        </div>
      )}
      {blocked.length > 0 && (
        <div role="status" className="flex flex-wrap items-center gap-2 px-3 py-2 text-[12.5px] text-ink-300">
          <span className="min-w-0 flex-1">The page wants to load from <b className="font-medium [overflow-wrap:anywhere]">{blocked.join(', ')}</b>. It could also send there what is in it: <span title={view.inIt().all} className="[overflow-wrap:anywhere]">{view.inIt().short}</span>.</span>
          <button type="button" onClick={() => view.allow()} className="cz-chip shrink-0">Allow</button>
        </div>
      )}
      {outside && (
        <div role="status" className="flex flex-wrap items-center gap-2 px-3 py-2 text-[12.5px] text-ink-300">
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">This link leaves the preview: {outside}</span>
          <a href={outside} target="_blank" rel="noopener noreferrer" onClick={() => view.leave()} className="cz-chip shrink-0 no-underline">Open <ExternalLink size={12} /></a>
        </div>
      )}
      {wrong.length > 0 && (
        <details className="px-3 py-2 text-[12.5px] text-ink-300">
          <summary className="cursor-pointer">
            <AlertTriangle size={13} className="mr-1 inline align-[-2px] text-warning-500" />
            {wrong.length === 1 ? 'Something in the page went wrong' : `${wrong.length} things in the page went wrong`}
          </summary>
          <ul className="m-0 mt-1 flex list-none flex-col gap-1 p-0 font-mono text-[12px] text-ink-400">
            {wrong.map((w) => <li key={w} className="[overflow-wrap:anywhere]">{w}</li>)}
          </ul>
          {working && <p className="m-0 mt-2">Cascade is still at work. Before it is done it opens the page itself and puts right what fails.</p>}
          {onAsk && !working && (
            <button type="button" className="cz-chip mt-2" onClick={() => { setLarge(false); onAsk(view.complaint()); }}>
              Ask to fix it
            </button>
          )}
        </details>
      )}
    </section>
  );
}
