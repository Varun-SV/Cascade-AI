import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { AlertTriangle, ExternalLink, Globe, Maximize2, Minimize2, MousePointerClick, RotateCw, Smartphone } from 'lucide-react';
import { SiteView, type SiteFiles } from '@cascade/preview/site.js';
import type { BrowserSandbox } from '@cascade/sandbox/sandbox.js';
import { useSandboxKey } from '@cascade/sandbox/useSandboxKey.js';

interface Props {
  source: SiteFiles & Partial<Pick<BrowserSandbox, 'onWork' | 'onStatus'>>;
  /** Changes when files may have changed. */
  version: unknown;
  /** The page to begin with; else the site's first. */
  start?: string;
  /** Fills the place it is given, as the Code view does, and is no card. */
  full?: boolean;
  /** A run is at work: it opens the page itself before it is done, and puts right what fails. */
  working?: boolean;
  /** Puts words into the message box. */
  onAsk?: (text: string) => void;
  onShow?: (path: string) => (() => void) | undefined;
}

/**
 * A website, live: from a sandbox or the open folder. It runs in a frame that reaches neither the app nor
 * the network (cloud/web/src/preview, as on the website); the agents see the same page with view_image.
 */
export function SiteCard({ source, version, start, full = false, working = false, onAsk, onShow }: Props) {
  const ask = useRef(onAsk);
  ask.current = onAsk;
  const [large, setLarge] = useState(false);
  const [phone, setPhone] = useState(false);
  const key = useSandboxKey(source);
  const requireChoice = !!start;
  const view = useMemo(() => new SiteView(source, { requireChoice, onAsk: (text) => { setLarge(false); ask.current?.(text); } }), [source, key, requireChoice]);
  const site = useSyncExternalStore(view.subscribe, view.state);
  const frame = useRef<HTMLIFrameElement>(null);

  useEffect(() => () => view.dispose(), [view]);
  useEffect(() => { if (start) view.choose(start); }, [view, start]);
  useEffect(() => { view.refresh(); }, [view, version]);
  useEffect(() => source.onWork?.(() => view.refresh()), [source, view]);
  const { made } = site;
  useEffect(() => made ? onShow?.(made.page) : undefined, [made, onShow]);
  useEffect(() => (frame.current && made ? view.hear(frame.current) : undefined), [view, made]);
  useEffect(() => {
    if (!large) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setLarge(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [large]);

  if (!site.page) return site.failed && full ? <p role="alert" className="cx-site-said">{site.failed}</p> : null;
  const { wrong } = site;
  return (
    <section className={`cx-result cx-site${large ? ' is-large' : ''}${full ? ' is-full' : ''}`} aria-label="Website preview">
      <header>
        <Globe size={14} />
        {site.pages.length > 1 && !full
          ? <select aria-label="Page" value={site.page} onChange={(e) => view.choose(e.target.value)}>{site.pages.map((p) => <option key={p} value={p}>{p}</option>)}</select>
          : <span className="cx-name" title={site.page}>{site.page}</span>}
        <span style={{ flex: 1 }} />
        {onAsk && <button type="button" className="cx-btn" aria-pressed={site.picking} title="Click a part of the page to ask for a change to it" onClick={() => view.point()}><MousePointerClick size={13} /> {site.picking ? 'Click a part' : 'Change a part'}</button>}
        <button type="button" className="cx-icon" aria-pressed={phone} aria-label="As on a phone" title="As on a phone" onClick={() => setPhone(!phone)}><Smartphone size={14} /></button>
        <button type="button" className="cx-icon" aria-label="Load the page again" title="Load the page again" onClick={() => view.reload()}><RotateCw size={14} /></button>
        {!full && <button type="button" className="cx-icon" aria-label={large ? 'Back to the chat' : 'Larger'} title={large ? 'Back to the chat' : 'Larger'} onClick={() => setLarge(!large)}>{large ? <Minimize2 size={14} /> : <Maximize2 size={14} />}</button>}
      </header>
      {site.failed && <p role="alert" className="cx-site-said">{site.failed}</p>}
      {made && (
        <div className="cx-site-page">
          <iframe key={made.turn} ref={frame} title={`Preview of ${made.page}`} sandbox="allow-scripts allow-forms" srcDoc={made.srcdoc} style={{ width: phone ? 'min(390px, 100%)' : '100%' }} />
        </div>
      )}
      {site.blocked.length > 0 && (
        <div role="status" className="cx-site-said">
          <span>The page wants to load from <strong>{site.blocked.join(', ')}</strong>. It could also send there what is in it: <span title={view.inIt().all}>{view.inIt().short}</span>.</span>
          <button type="button" className="cx-btn" onClick={() => view.allow()}>Allow</button>
        </div>
      )}
      {site.outside && (
        <div role="status" className="cx-site-said">
          <span>This link leaves the preview: {site.outside}</span>
          <a className="cx-btn" href={site.outside} target="_blank" rel="noopener noreferrer" onClick={() => view.leave()}>Open <ExternalLink size={12} /></a>
        </div>
      )}
      {wrong.length > 0 && (
        <details className="cx-site-wrong">
          <summary><AlertTriangle size={13} /> {wrong.length === 1 ? 'Something in the page went wrong' : `${wrong.length} things in the page went wrong`}</summary>
          <ul>{wrong.map((w) => <li key={w}>{w}</li>)}</ul>
          {working ? <p>Cascade is still at work. Before it is done it opens the page itself and puts right what fails.</p>
            : onAsk && <button type="button" className="cx-btn" onClick={() => { setLarge(false); onAsk(view.complaint()); }}>Ask to fix it</button>}
        </details>
      )}
    </section>
  );
}
