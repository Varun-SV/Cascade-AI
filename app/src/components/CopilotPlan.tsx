import { useEffect, useState } from 'react';

/** What the main process says of the person's GitHub Copilot plan (app/electron/copilot-plan.ts). */
export interface CopilotViewState {
  offered: boolean;
  login: string | null;
  ready: boolean;
  connecting: { code?: string; url?: string; fetched?: number } | null;
}

/** Null until the main process has answered, and where there is no desktop bridge. */
export function useCopilotPlan(): CopilotViewState | null {
  const [view, setView] = useState<CopilotViewState | null>(null);
  useEffect(() => {
    const bridge = window.cascade?.copilot;
    void bridge?.status().then(setView).catch(() => undefined);
    return bridge?.onChanged(setView);
  }, []);
  return view;
}

const open = (page: 'usage' | 'consent' | 'code'): void => { void window.cascade?.copilot?.open(page); };
const muted: React.CSSProperties = { fontSize: 11.5, margin: 0, color: 'var(--text-muted)', lineHeight: 1.45 };
const link: React.CSSProperties = { background: 'none', border: 'none', padding: 0, color: 'var(--accent)', cursor: 'pointer', fontSize: 'inherit', textDecoration: 'underline' };
const btn = (primary: boolean): React.CSSProperties => ({
  padding: '7px 14px', fontSize: 13, borderRadius: 6, cursor: 'pointer', color: primary ? '#fff' : 'var(--text)',
  background: primary ? 'linear-gradient(135deg, var(--accent), var(--accent-2))' : 'var(--bg-raised)', border: primary ? 'none' : '1px solid var(--border)',
});

/** Shown before somebody connects: where what they ask goes, and what it counts against. */
function Notice() {
  return (
    <p style={muted}>
      What you ask is sent to GitHub and counts against your Copilot plan. On a plan of your own (not one from a company), GitHub may use it to train its models unless you{' '}
      <button type="button" style={link} onClick={() => open('usage')}>switch that off</button>.
    </p>
  );
}

/** The code to type in at GitHub, and then how much of GitHub's kit has arrived. */
function Connecting({ steps }: { steps: NonNullable<CopilotViewState['connecting']> }) {
  const [copied, setCopied] = useState(false);
  const { code, fetched } = steps;
  const copy = (): void => { void navigator.clipboard.writeText(code!).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }, () => undefined); };
  return (
    <div role="status" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {code ? (
        <>
          <p style={muted}>Open GitHub and type in this code. Cascade waits here until you have.</p>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <b style={{ fontFamily: 'var(--font-mono, monospace)', fontSize: 20, letterSpacing: '0.12em', color: 'var(--text)', userSelect: 'all' }}>{code}</b>
            <button type="button" style={btn(false)} onClick={copy}>{copied ? 'Copied' : 'Copy'}</button>
            <button type="button" style={btn(true)} onClick={() => open('code')}>Open GitHub</button>
          </div>
        </>
      ) : fetched !== undefined ? (
        <>
          <p style={muted}>Fetching GitHub&apos;s Copilot kit, once (about 110 MB)…</p>
          <progress aria-label="Fetching GitHub's Copilot kit" value={fetched} max={1} style={{ width: '100%', accentColor: 'var(--accent)' }} />
        </>
      ) : <p style={muted}>One moment…</p>}
    </div>
  );
}

function useConnect(onDone?: () => void): { error: string | null; connect: () => void; disconnect: () => void } {
  const [error, setError] = useState<string | null>(null);
  const run = (what: 'connect' | 'disconnect', then?: () => void) => (): void => {
    setError(null);
    void window.cascade?.copilot?.[what]().then((r) => { if (r.ok) then?.(); else if (r.error !== 'Stopped.') setError(r.error); });
  };
  return { error, connect: run('connect', onDone), disconnect: run('disconnect') };
}

/** Settings → Providers. */
export function CopilotPlanSection() {
  const view = useCopilotPlan();
  const { error, connect, disconnect } = useConnect();
  const [left, setLeft] = useState<string[] | null>(null);
  const ready = view?.ready ?? false;
  useEffect(() => { if (!ready) setLeft(null); }, [ready]);
  if (!view?.offered) return null;
  const showLeft = (): void => {
    setLeft(['One moment…']);
    void window.cascade?.copilot?.quotas().then((r) => setLeft(r.ok ? r.lines : [`Could not be read: ${r.error}`]));
  };
  return (
    <div style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
      <label style={{ fontSize: 11, color: 'var(--text-muted)' }}>
        GitHub Copilot{ready && <span style={{ color: 'var(--success)', marginLeft: 6 }}>• connected</span>}
      </label>
      {view.connecting ? (
        <>
          <Connecting steps={view.connecting} />
          <div><button type="button" style={btn(false)} onClick={() => void window.cascade?.copilot?.cancel()}>Cancel</button></div>
        </>
      ) : ready ? (
        <>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 12.5 }}>{view.login}</span>
            <span style={{ flex: 1 }} />
            <button type="button" style={btn(false)} onClick={showLeft}>What is left</button>
            <button type="button" style={btn(false)} onClick={disconnect}>Disconnect</button>
          </div>
          {left && <ul role="status" style={{ ...muted, paddingLeft: 16 }}>{left.map((line) => <li key={line}>{line}</li>)}</ul>}
          <p style={muted}>
            The models of your Copilot plan are in the model list. <button type="button" style={link} onClick={() => open('usage')}>Your plan</button>
            {' · '}<button type="button" style={link} onClick={() => open('consent')}>Cascade&apos;s access at GitHub</button>
          </p>
        </>
      ) : (
        <>
          <p style={muted}>Use the models of your own Copilot plan. No API key is needed.</p>
          <div><button type="button" style={btn(true)} onClick={connect}>Continue with GitHub Copilot</button></div>
          {view.login && <p style={muted}>The sign-in as {view.login} has run out, or GitHub&apos;s kit has not arrived.</p>}
          <Notice />
        </>
      )}
      {error && <p role="alert" style={{ ...muted, color: 'var(--danger, #e5484d)' }}>{error}</p>}
    </div>
  );
}

/** The step of the first start. */
export function CopilotConnect({ view, onBack, onDone }: { view: CopilotViewState; onBack: () => void; onDone: () => void }) {
  const { error, connect } = useConnect(onDone);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {view.connecting ? <Connecting steps={view.connecting} /> : view.ready ? <p style={{ fontSize: 12.5, margin: 0, color: 'var(--success)' }}>Connected as {view.login}.</p> : (
        <>
          <p style={{ fontSize: 12.5, color: 'var(--text-muted)', margin: 0 }}>Use the models of your own Copilot plan. You type a code in at GitHub; no API key is needed.</p>
          <Notice />
        </>
      )}
      {error && <p role="alert" style={{ ...muted, color: 'var(--danger, #e5484d)' }}>{error}</p>}
      <div style={{ display: 'flex', gap: 8 }}>
        <button type="button" style={btn(false)} onClick={() => { if (view.connecting) void window.cascade?.copilot?.cancel(); else onBack(); }}>{view.connecting ? 'Cancel' : 'Back'}</button>
        <button type="button" style={{ ...btn(true), flex: 1, opacity: view.connecting ? 0.5 : 1 }} disabled={view.connecting !== null} onClick={view.ready ? onDone : connect}>
          {view.connecting ? 'Waiting…' : view.ready ? 'Continue' : 'Continue with GitHub Copilot'}
        </button>
      </div>
    </div>
  );
}
