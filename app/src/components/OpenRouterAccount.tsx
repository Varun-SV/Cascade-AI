import { useEffect, useState } from 'react';

/** What the main process says of the OpenRouter account (app/electron/openrouter-account.ts). */
export interface OpenRouterViewState { connected: boolean; connecting: boolean }

export function useOpenRouter(): OpenRouterViewState | null {
  const [view, setView] = useState<OpenRouterViewState | null>(null);
  useEffect(() => {
    const bridge = window.cascade?.openrouter;
    void bridge?.status().then(setView).catch(() => undefined);
    return bridge?.onChanged(setView);
  }, []);
  return view;
}

const open = (page: 'keys' | 'privacy' | 'credits'): void => { void window.cascade?.openrouter?.open(page); };
const muted: React.CSSProperties = { fontSize: 11.5, margin: 0, color: 'var(--text-muted)', lineHeight: 1.45 };
const link: React.CSSProperties = { background: 'none', border: 'none', padding: 0, color: 'var(--accent)', cursor: 'pointer', fontSize: 'inherit', textDecoration: 'underline' };
const btn = (primary: boolean): React.CSSProperties => ({
  padding: '7px 14px', fontSize: 13, borderRadius: 6, cursor: 'pointer', color: primary ? '#fff' : 'var(--text)',
  background: primary ? 'linear-gradient(135deg, var(--accent), var(--accent-2))' : 'var(--bg-raised)', border: primary ? 'none' : '1px solid var(--border)',
});

/** Shown before somebody signs in: what is free, and where what they ask goes. */
function Notice() {
  return (
    <>
      <p style={muted}>Free models answer 50 requests a day without a card. A task done by several agents takes many: start with Quick.</p>
      <p style={muted}>
        What you ask is sent to OpenRouter and on to whoever runs the model. Those who run free models may keep it and train on it;{' '}
        <button type="button" style={link} onClick={() => open('privacy')}>your privacy settings there</button> decide.
      </p>
    </>
  );
}

function useConnect(onDone?: () => void) {
  const [error, setError] = useState<string | null>(null);
  const run = (what: 'connect' | 'disconnect', then?: () => void) => (): void => {
    setError(null);
    void window.cascade?.openrouter?.[what]().then((r) => { if (r.ok) then?.(); else if (r.error !== 'Stopped.') setError(r.error); });
  };
  return { error, connect: run('connect', onDone), disconnect: run('disconnect'), cancel: () => { void window.cascade?.openrouter?.cancel(); } };
}

/** Settings → Providers. */
export function OpenRouterSection() {
  const view = useOpenRouter();
  const { error, connect, disconnect, cancel } = useConnect();
  const [left, setLeft] = useState<string[] | null>(null);
  const connected = view?.connected ?? false;
  useEffect(() => { if (!connected) setLeft(null); }, [connected]);
  if (!view) return null;
  const showLeft = (): void => {
    setLeft(['One moment…']);
    void window.cascade?.openrouter?.left().then((r) => setLeft(r.ok ? r.lines : [r.error]));
  };
  return (
    <div style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
      <label style={{ fontSize: 11, color: 'var(--text-muted)' }}>
        OpenRouter{connected && <span style={{ color: 'var(--success)', marginLeft: 6 }}>• connected</span>}
      </label>
      {view.connecting ? (
        <div role="status" style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <p style={{ ...muted, flex: 1 }}>Allow Cascade in your browser. This window waits.</p>
          <button type="button" style={btn(false)} onClick={cancel}>Cancel</button>
        </div>
      ) : connected ? (
        <>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="button" style={btn(false)} onClick={showLeft}>What is left today</button>
            <button type="button" style={btn(false)} onClick={disconnect}>Disconnect</button>
          </div>
          {left && <ul role="status" style={{ ...muted, paddingLeft: 16 }}>{left.map((line) => <li key={line}>{line}</li>)}</ul>}
          <p style={muted}>
            <button type="button" style={link} onClick={() => open('keys')}>Your keys</button>{' · '}
            <button type="button" style={link} onClick={() => open('credits')}>Credits</button>{' · '}
            <button type="button" style={link} onClick={() => open('privacy')}>Privacy</button>
          </p>
        </>
      ) : (
        <>
          <p style={muted}>Many makers&apos; models behind one account, some of them free. There is no key to copy.</p>
          <div><button type="button" style={btn(true)} onClick={connect}>Sign in with OpenRouter</button></div>
          <Notice />
        </>
      )}
      {error && <p role="alert" style={{ ...muted, color: 'var(--danger, #e5484d)' }}>{error}</p>}
    </div>
  );
}

/** The step of the first start. */
export function OpenRouterConnect({ view, onBack, onDone }: { view: OpenRouterViewState; onBack: () => void; onDone: () => void }) {
  const { error, connect, cancel } = useConnect(onDone);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {view.connecting ? <p role="status" style={{ ...muted, fontSize: 12.5 }}>Allow Cascade in your browser. This window waits.</p>
        : view.connected ? <p style={{ fontSize: 12.5, margin: 0, color: 'var(--success)' }}>OpenRouter is connected.</p>
          : <><p style={{ fontSize: 12.5, color: 'var(--text-muted)', margin: 0 }}>Your browser opens to sign in or make an account. There is no key to copy.</p><Notice /></>}
      {error && <p role="alert" style={{ ...muted, color: 'var(--danger, #e5484d)' }}>{error}</p>}
      <div style={{ display: 'flex', gap: 8 }}>
        <button type="button" style={btn(false)} onClick={view.connecting ? cancel : onBack}>{view.connecting ? 'Cancel' : 'Back'}</button>
        <button type="button" style={{ ...btn(true), flex: 1, opacity: view.connecting ? 0.5 : 1 }} disabled={view.connecting} onClick={view.connected ? onDone : connect}>
          {view.connecting ? 'Waiting…' : view.connected ? 'Continue' : 'Sign in with OpenRouter'}
        </button>
      </div>
    </div>
  );
}
