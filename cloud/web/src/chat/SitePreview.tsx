import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, ExternalLink, Globe, Maximize2, Minimize2, MousePointerClick, RotateCw, Smartphone } from 'lucide-react';
import type { BrowserSandbox } from '../sandbox/sandbox.js';
import { useSandboxKey } from '../sandbox/useSandboxKey.js';
import { bundlePage, pageFor, sitePages } from '../preview/bundle.js';
import { canContain, listen, outerPage, tell, TOO_OLD } from '../preview/frame.js';
import { allowHosts, allowedHosts, inIt, keep, withKept } from '../preview/hosts.js';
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

/** Files come one after the other while a run writes them: the page is made once they rest. */
const REST_MS = 500;
const tool = 'inline-flex h-7 min-w-7 items-center justify-center gap-1 rounded-md px-1.5 text-[12.5px] text-ink-400 hover:bg-elev/[0.06] hover:text-ink-100 aria-pressed:bg-accent-500/15 aria-pressed:text-accent-500';

/**
 * The website a run is building in this tab's sandbox, live in the chat. It runs in a frame that
 * reaches neither the app nor the network (preview/frame.ts); the run sees the same page with view_image.
 */
export default function SitePreview({ sandbox, ...more }: Props) {
  const key = useSandboxKey(sandbox);
  return sandbox && <Preview key={key} sandbox={sandbox} {...more} />;
}

function Preview({ sandbox, version, working = false, onAsk }: Props & { sandbox: NonNullable<Props['sandbox']> }) {
  const [pages, setPages] = useState<string[]>([]);
  const [chosen, setChosen] = useState<string | null>(null);
  const [made, setMade] = useState<{ same: string; srcdoc: string; page: string; missing: string[]; files: readonly string[]; own: readonly string[]; theirs: readonly string[]; parts: string[]; turn: number; life: number | undefined } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [blocked, setBlocked] = useState<string[]>([]);
  const [outside, setOutside] = useState<string | null>(null);
  const [phone, setPhone] = useState(false);
  const [large, setLarge] = useState(false);
  const [picking, setPicking] = useState(false);
  const [turn, setTurn] = useState(0);
  const frame = useRef<HTMLIFrameElement>(null);
  const page = chosen && pages.includes(chosen) ? chosen : pages[0] ?? null;

  // Which pages there are, and the one on show, made again when files changed.
  useEffect(() => {
    if (!sandbox) return;
    let gone = false;
    const timer = setTimeout(() => {
      void (async () => {
        const life = sandbox.life;
        const over = () => gone || sandbox.life !== life;
        try {
          const files = await sandbox.files();
          const all = sitePages(files);
          if (over()) return;
          setPages((old) => (old.join('\n') === all.join('\n') ? old : all));
          const show = chosen && all.includes(chosen) ? chosen : all[0];
          if (!show) return;
          const made = await bundlePage(show, { files, check: () => { if (over()) throw new Error('The files are not these any more.'); }, read: (path) => sandbox.read(path), ...(sandbox.given ? { given: () => sandbox.given!() } : {}) });
          if (over()) return;
          const { html, files: used, own, theirs } = withKept(sandbox, made);
          const hosts = allowedHosts(sandbox, own);
          // By what the page is, and not by what it kept meanwhile.
          const same = [made.html, ...hosts].join('\n');
          setFailed(canContain() ? null : TOO_OLD);
          // The same page again would only lose what the user did in it.
          setMade((old) => (old && old.same === same && old.turn === turn ? old : { same, srcdoc: outerPage(html, hosts), page: show, missing: made.missing, files: used, own, theirs, parts: made.parts, turn, life }));
        } catch (e) {
          if (!over()) setFailed(e instanceof Error ? e.message : String(e));
        }
      })();
    }, REST_MS);
    return () => { gone = true; clearTimeout(timer); };
  }, [sandbox, version, chosen, turn]);

  useEffect(() => {
    setProblems([]);
    setBlocked([]);
    setOutside(null);
    setPicking(false);
  }, [made]);

  const ask = useRef(onAsk);
  ask.current = onAsk;
  // Kept here and not believed of the page: its code can say "picked" whenever it likes. Good for one, and gone with the page.
  const armed = useRef(false);
  /** The part of the next page that a link named. */
  const part = useRef('');
  useEffect(() => { armed.current = false; }, [made, sandbox]);
  useEffect(() => {
    const el = frame.current;
    if (!el || !made) return;
    return listen(el, (m) => {
      if (m.t === 'problem') setProblems((all) => (all.includes(m.text) || all.length >= 20 ? all : [...all, m.text]));
      if (m.t === 'blocked') setBlocked((all) => (all.includes(m.host) || all.length >= 20 ? all : [...all, m.host]));
      if (m.t === 'kept' && made.life === sandbox.life) keep(sandbox, m.kept, made);
      if (m.t === 'link') {
        const to = pageFor(pages, m.path);
        if (to) { part.current = m.part; setChosen(to); }
      }
      if (m.t === 'loaded') {
        // Only a name that is in the page. With any other, one page could tell another what it knows, and that one may load from elsewhere.
        if (part.current && made.parts.includes(part.current)) tell(el, { t: 'go', part: part.current });
        part.current = '';
      }
      if (m.t === 'outside' && /^https?:\/\//i.test(m.href)) setOutside(m.href);
      if (m.t === 'picked' && armed.current) {
        armed.current = false;
        setPicking(false);
        setLarge(false);
        ask.current?.(`In ${made.page}, change this part (${m.selector}${m.text ? `, “${m.text}”` : ''}): `);
      }
    });
  }, [made, pages, sandbox]);

  useBackStep(large, () => setLarge(false));
  useEffect(() => {
    if (!large) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setLarge(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [large]);

  const point = useCallback(() => {
    if (!frame.current) return;
    armed.current = !picking;
    tell(frame.current, { t: picking ? 'unpick' : 'pick' });
    setPicking(!picking);
  }, [picking]);

  if (!sandbox || !page) return null;
  const wrong = [...(made?.missing ?? []).map((f) => `${f} is not there`), ...problems];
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
            onChange={(e) => setChosen(e.target.value)}
            className="min-w-0 max-w-[45%] truncate rounded-md bg-transparent py-0.5 font-mono text-[12.5px] text-ink-100"
          >
            {pages.map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
        ) : <span className="min-w-0 truncate font-mono text-[12.5px] text-ink-100" title={page}>{page}</span>}
        <span className="flex-1" />
        {onAsk && (
          <button type="button" onClick={point} aria-pressed={picking} className={tool} title="Click a part of the page to ask for a change to it">
            <MousePointerClick size={14} /><span className="hidden sm:inline">{picking ? 'Click a part' : 'Change a part'}</span>
          </button>
        )}
        <button type="button" onClick={() => setPhone(!phone)} aria-pressed={phone} aria-label="As on a phone" title="As on a phone" className={tool}><Smartphone size={14} /></button>
        <button type="button" onClick={() => setTurn((n) => n + 1)} aria-label="Load the page again" title="Load the page again" className={tool}><RotateCw size={14} /></button>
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
          <span className="min-w-0 flex-1">The page wants to load from <b className="font-medium [overflow-wrap:anywhere]">{blocked.join(', ')}</b>. It could also send there what is in it: <span title={(made?.files ?? []).join('\n')} className="[overflow-wrap:anywhere]">{inIt(made?.files ?? [])}</span>.</span>
          <button type="button" onClick={() => { if (!made || made.life !== sandbox.life) return; allowHosts(sandbox, blocked, made.own); setTurn((n) => n + 1); }} className="cz-chip shrink-0">Allow</button>
        </div>
      )}
      {outside && (
        <div role="status" className="flex flex-wrap items-center gap-2 px-3 py-2 text-[12.5px] text-ink-300">
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">This link leaves the preview: {outside}</span>
          <a href={outside} target="_blank" rel="noopener noreferrer" onClick={() => setOutside(null)} className="cz-chip shrink-0 no-underline">Open <ExternalLink size={12} /></a>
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
            <button type="button" className="cz-chip mt-2" onClick={() => { setLarge(false); onAsk(`${made?.page ?? page} has these errors, please fix them:\n${wrong.slice(0, 10).map((w) => `- ${w}`).join('\n')}`); }}>
              Ask to fix it
            </button>
          )}
        </details>
      )}
    </section>
  );
}
