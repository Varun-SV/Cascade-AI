import { useCallback, useEffect, useRef, useState } from 'react';
import { useContextMenuOpen } from '../components/ContextMenu.js';
import { useAppSelector } from '../store/index.js';
import { ArrowLeft, ArrowRight, ExternalLink, Globe, Home, MessageSquare, RotateCw, X } from 'lucide-react';
import { CascadeMark } from '../components/CascadeMark.js';
import { beginMessage } from '../lib/begin-message.js';

/**
 * The built-in browser.
 *
 * Only the chrome lives here. The page itself is a native WebContentsView that
 * the main process positions OVER this component at the bounds we report — an
 * <iframe> is refused outright by X-Frame-Options on most sites worth looking
 * up, so the panel would be permanently blank on exactly the pages people want.
 *
 * The consequence to keep in mind: the page floats above the React tree, so it
 * must be hidden whenever this view unmounts, or it would sit on top of
 * whatever the user switched to.
 */

// Imported rather than redeclared. This shape already exists in the preload
// bridge and in App.tsx; a third private copy here is how a field added to the
// pushed state (agentDriving, say) type-checks everywhere except the one place
// that renders it.
import type { DesktopBrowserState as BrowserState } from '../App';

const EMPTY: BrowserState = {
  open: false, url: '', title: '', loading: false, canGoBack: false, canGoForward: false,
};

export function BrowserView() {
  const api = window.cascade?.browser;
  const pageRef = useRef<HTMLDivElement>(null);

  // The native page floats ABOVE the React tree, so any modal would open behind
  // it — including the escalation prompt, which would put us right back at
  // "the run asked me something and I never saw it". Hide the page while
  // anything is asking for the user's attention.
  // EVERY overlay, not only the dialogs: the Why panel is a
  // slide-over in the same content area, reachable from the always-visible
  // chat's header and the command palette, and a React z-index cannot put it
  // above a native child view — it was simply invisible behind the page.
  const menuOpen = useContextMenuOpen();
  const covered = useAppSelector((st) =>
    st.app.showSettings
    || st.app.showPalette
    || st.app.showContinue
    || st.app.showWhyPanel
    || st.app.pendingApprovals.length > 0
    || st.app.pendingPlan !== null
    || st.app.pendingEscalations.length > 0,
  );
  const blocked = covered || menuOpen;
  const [state, setState] = useState<BrowserState>(EMPTY);
  const [address, setAddress] = useState('');
  // True while the address bar has focus, so live navigation events don't
  // overwrite what the user is halfway through typing.
  const editingRef = useRef(false);

  /** Report where the page rectangle is, in renderer CSS pixels. */
  const syncBounds = useCallback(() => {
    const el = pageRef.current;
    if (!el || !api) return;
    const r = el.getBoundingClientRect();
    void api.setBounds({ x: r.left, y: r.top, width: r.width, height: r.height });
  }, [api]);

  // A failed navigation leaves the native view blank, and it sits ON TOP of the
  // React tree — so the error message below was rendered underneath it and the
  // user saw an empty rectangle with no explanation. Preserving the error
  // (which the main process now does) achieves nothing unless the page that is
  // covering it gets out of the way. Collapse it while an error is showing;
  // the next navigation clears the error and brings the page straight back.
  const hidePage = blocked || !!state.error;
  // Read by the mount effect below, which must not re-run when visibility
  // changes — it only needs to know whether the page may be shown *right now*.
  const hidePageRef = useRef(hidePage);
  hidePageRef.current = hidePage;

  useEffect(() => {
    if (!api) return;
    // Hide, not close — the page and any signed-in session survive the modal.
    // `blocked` means a modal is covering the panel — including the approval
    // modal for a browser action. Saying so lets the host wait for the panel to
    // come back instead of counting that against the action's budget.
    if (hidePage) void api.hide(blocked ? 'modal' : undefined);
    else {
      const el = pageRef.current;
      const r = el?.getBoundingClientRect();
      if (r) void api.open(undefined, { x: r.left, y: r.top, width: r.width, height: r.height });
    }
  }, [hidePage, api]);

  useEffect(() => {
    if (!api) return;
    const offState = api.onState((s) => {
      setState(s);
      if (!editingRef.current) setAddress(s.url);
    });

    const el = pageRef.current;
    const r = el?.getBoundingClientRect();
    // Mounting with an overlay already up — the Why panel is open and the user
    // picks Browser from the sidebar — must NOT open the page. This effect
    // runs after the visibility effect above, so an unconditional open here
    // would be the last IPC call and would put the native view straight back on
    // top of the panel it was just hidden for. Read the state instead; the
    // visibility effect opens the page the moment the overlay clears.
    void (hidePageRef.current
      ? api.state()
      : api
        .open(undefined, r ? { x: r.left, y: r.top, width: r.width, height: r.height } : { x: 0, y: 0, width: 0, height: 0 })
        .then((res) => res?.state)
    ).then((s) => {
      if (!s) return;
      setState(s);
      if (!editingRef.current) setAddress(s.url);
    });

    // The native view does not participate in layout, so every way the
    // rectangle can move has to be reported explicitly.
    const ro = new ResizeObserver(syncBounds);
    if (el) ro.observe(el);
    window.addEventListener('resize', syncBounds);

    return () => {
      offState();
      ro.disconnect();
      window.removeEventListener('resize', syncBounds);
      // Hide, don't close: the page and any session the user signed into
      // survive a trip to Chat and back.
      void api.hide();
    };
  }, [api, syncBounds]);

  if (!api) return <div className="cx-empty"><Globe size={26} /><h2>There is no browser here</h2><span>It is part of the desktop app.</span></div>;

  const go = () => {
    const v = address.trim();
    if (v) void api.navigate(v);
    editingRef.current = false;
  };
  const waiting = state.agentQueueDepth ?? 0;

  return (
    <div className="cx-web">
      {/* The kill switch, and the only signal that an agent is touching this
          page. The host refuses to act at all while this panel is off screen,
          so here it is present whenever anything can happen. */}
      {(state.agentDriving || state.agentArmedSession) && (
        <div role="status" className="cx-notice">
          <i className={`cx-dot is-asking${state.agentDriving ? ' is-on' : ''}`} />
          <span>
            {state.agentDriving ? 'Cascade is using this browser.' : 'Cascade may use this browser again in this run.'}
            {/* One part of a run drives it at a time. Said, or a page that is
                queued for looks stuck; and Stop takes out the whole line. */}
            {waiting > 0 && ` ${waiting} more ${waiting === 1 ? 'step is' : 'steps are'} waiting for it.`}
          </span>
          <button type="button" className="cx-btn" title="It doesn’t use the browser any more in this run" onClick={() => void api.stopAgent()}>Take over</button>
        </div>
      )}
      <div className="cx-web-bar">
        <button type="button" className="cx-icon" aria-label="Back" title="Back" disabled={!state.canGoBack} onClick={() => void api.back()}><ArrowLeft size={16} /></button>
        <button type="button" className="cx-icon" aria-label="Forward" title="Forward" disabled={!state.canGoForward} onClick={() => void api.forward()}><ArrowRight size={16} /></button>
        <button type="button" className="cx-icon" aria-label={state.loading ? 'Stop loading' : 'Reload'} title={state.loading ? 'Stop loading' : 'Reload'} onClick={() => void (state.loading ? api.stop() : api.reload())}>{state.loading ? <X size={16} /> : <RotateCw size={15} />}</button>
        <button type="button" className="cx-icon" aria-label="Search page" title="Search page" onClick={() => void api.navigate('https://duckduckgo.com/')}><Home size={15} /></button>
        <label className="cx-web-at">
          {state.loading ? <CascadeMark size={14} /> : <Globe size={14} />}
          <input
            aria-label="Address"
            value={address}
            onChange={(e) => { editingRef.current = true; setAddress(e.target.value); }}
            onFocus={(e) => { editingRef.current = true; e.currentTarget.select(); }}
            onBlur={() => { editingRef.current = false; setAddress(state.url); }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') { e.preventDefault(); go(); e.currentTarget.blur(); }
              else if (e.key === 'Escape') { e.preventDefault(); setAddress(state.url); e.currentTarget.blur(); }
            }}
            placeholder="Search, or enter an address"
            spellCheck={false}
          />
        </label>
        <button type="button" className="cx-icon" aria-label="Open in your own browser" title="Open in your own browser" disabled={!state.url} onClick={() => void api.openExternal(state.url)}><ExternalLink size={15} /></button>
        {/* It reads what is on screen, pages behind a sign-in too: said where it is asked for. */}
        <button type="button" className="cx-btn" disabled={!state.url || !!state.error} title="Cascade reads this page as you see it, also behind a sign-in" onClick={() => beginMessage('About this page: ')}><MessageSquare size={15} /> Ask about it</button>
      </div>

      {/* The native page view is positioned over this rectangle. It must keep
          its size even while empty, or the bounds we report would be wrong. */}
      <div ref={pageRef} className="cx-web-page">
        {state.error && (
          <div className="cx-empty" role="alert">
            <Globe size={26} /><h2>This page didn’t load</h2><span>{state.error}</span>
            <button type="button" className="cx-btn" onClick={() => void api.reload()}><RotateCw size={14} /> Try again</button>
          </div>
        )}
      </div>
    </div>
  );
}
