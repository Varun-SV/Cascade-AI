import { useCallback, useEffect, useState } from 'react';
import { Cloud, DownloadCloud, GitBranch, Globe, KeyRound, Loader2, LogOut, RefreshCw, ShieldCheck, UploadCloud } from 'lucide-react';
import type { CloudUser } from '../App.js';
import { openOnWeb } from '../lib/docs.js';
import { setShowContinue, setShowSettings, useAppDispatch } from '../store/index.js';
import { CascadeMark } from './CascadeMark.js';

export type CloudAccount =
  | { state: 'unsupported' }
  | { state: 'loading' }
  | { state: 'signedOut'; serverUrl: string }
  | { state: 'signedIn'; user: CloudUser | null; serverUrl: string; storage: 'keychain' | 'encrypted-file' };

/** The Cascade Cloud account of this app, and how to read it anew. */
export function useCloudAccount(): [CloudAccount, () => Promise<void>] {
  const [account, setAccount] = useState<CloudAccount>({ state: 'loading' });
  const refresh = useCallback(async () => {
    const api = window.cascade?.cloud;
    if (!api) { setAccount({ state: 'unsupported' }); return; }
    try {
      const s = await api.status();
      setAccount(s.signedIn
        ? { state: 'signedIn', user: s.user, serverUrl: s.serverUrl, storage: s.storage }
        : { state: 'signedOut', serverUrl: s.serverUrl });
    } catch {
      setAccount({ state: 'unsupported' });
    }
  }, []);
  return [account, refresh];
}

/** Who is signed in to Cascade Cloud, or the ways to sign in: optional. */
export function AccountHeader({ account, onChange, onSignedIn, onPulled }: {
  account: CloudAccount;
  onChange: () => Promise<void>;
  onSignedIn?: () => void;
  /** Settings were brought here from the account. */
  onPulled?: () => void;
}) {
  const [busy, setBusy] = useState<null | 'google' | 'github'>(null);
  const [error, setError] = useState<string | null>(null);

  if (account.state === 'unsupported') return null; // renderer without the cloud bridge (e.g. plain browser)

  const wrap: React.CSSProperties = { padding: '11px 12px', borderRadius: 9, background: 'var(--bg-raised)', border: '1px solid var(--border)', marginBottom: 12 };

  if (account.state === 'loading') {
    return <div style={{ ...wrap, display: 'flex', alignItems: 'center', gap: 8, color: 'var(--text-dim)', fontSize: 11.5 }}><CascadeMark size={14} /> Checking your account…</div>;
  }

  async function signIn(provider: 'google' | 'github') {
    const api = window.cascade?.cloud;
    if (!api) return;
    setBusy(provider);
    setError(null);
    try {
      const r = await api.login(provider);
      if (!r.ok) { setError(r.error || 'Sign-in failed.'); return; }
      await onChange();
      onSignedIn?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Sign-in failed.');
    } finally {
      setBusy(null);
    }
  }

  async function signOut() {
    const api = window.cascade?.cloud;
    if (!api) return;
    await api.logout();
    await onChange();
  }

  if (account.state === 'signedIn') {
    const u = account.user;
    const label = u?.name || u?.email || 'Signed in';
    const initial = (u?.name || u?.email || '?').trim().charAt(0).toUpperCase();
    return (
      <div style={{ ...wrap, display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <div style={{ width: 30, height: 30, borderRadius: '50%', flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 13, fontWeight: 700, color: '#fff', background: 'var(--cta)' }}>{initial}</div>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{label}{u?.plan ? <span style={{ color: 'var(--text-dim)', fontWeight: 500 }}> · {u.plan}</span> : null}</div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 10, color: 'var(--text-dim)' }}>
              <ShieldCheck size={10} /> {account.storage === 'keychain' ? 'Secured by your OS keychain' : 'Encrypted on this device'}
            </div>
          </div>
          <button onClick={signOut} title="Sign out" style={{ display: 'flex', alignItems: 'center', gap: 5, background: 'none', border: '1px solid var(--border)', borderRadius: 6, color: 'var(--text-muted)', fontSize: 11, fontWeight: 500, padding: '5px 8px', cursor: 'pointer' }}>
            <LogOut size={12} /> Sign out
          </button>
        </div>
        <SyncBlock onPulled={onPulled} />
      </div>
    );
  }

  // Signed out
  const oauthBtn: React.CSSProperties = { flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 7, padding: '8px 10px', fontSize: 11.5, fontWeight: 600, borderRadius: 7, cursor: 'pointer', background: 'var(--bg-surface)', color: 'var(--text)', border: '1px solid var(--border-strong)' };
  return (
    <div style={wrap}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 7, marginBottom: 4 }}>
        <Cloud size={13} style={{ color: 'var(--accent)' }} />
        <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--text)' }}>Sign in to Cascade Cloud</span>
      </div>
      <p style={{ margin: '0 0 10px', fontSize: 11, lineHeight: 1.5, color: 'var(--text-muted)' }}>
        Optional — browse and continue the chats you started on the web. Your keys and local work stay on this machine.
      </p>
      {error && <p style={{ margin: '0 0 8px', fontSize: 11, color: 'var(--danger)' }}>{error}</p>}
      <div style={{ display: 'flex', gap: 8 }}>
        <button style={{ ...oauthBtn, opacity: busy ? 0.6 : 1 }} onClick={() => signIn('google')} disabled={!!busy}>
          {busy === 'google' ? <Loader2 size={13} className="spin" /> : <Globe size={13} />} Google
        </button>
        <button style={{ ...oauthBtn, opacity: busy ? 0.6 : 1 }} onClick={() => signIn('github')} disabled={!!busy}>
          {busy === 'github' ? <Loader2 size={13} className="spin" /> : <GitBranch size={13} />} GitHub
        </button>
      </div>
      {busy && <p style={{ margin: '8px 0 0', fontSize: 10.5, color: 'var(--text-dim)' }}>Finish signing in in the browser tab that just opened…</p>}
    </div>
  );
}

// ── Key sync (signed-in) — push/pull encrypted settings ──

function SyncBlock({ onPulled }: { onPulled?: () => void }) {
  const [open, setOpen] = useState(false);
  const [pass, setPass] = useState('');
  const [busy, setBusy] = useState<null | 'push' | 'pull'>(null);
  const [status, setStatus] = useState<string | null>(null);

  if (!window.cascade?.cloud?.syncPush) return null; // older preload — feature absent

  async function run(kind: 'push' | 'pull') {
    const api = window.cascade?.cloud;
    if (!api?.syncPush || !api.syncPull) return;
    if (!pass) { setStatus('Enter a passphrase first.'); return; }
    setBusy(kind);
    setStatus(null);
    try {
      const r = kind === 'push' ? await api.syncPush(pass) : await api.syncPull(pass);
      if (!r.ok) { setStatus(r.error || 'Sync failed.'); return; }
      if (kind === 'push') setStatus(`Synced to your account${'version' in r && r.version ? ` (v${r.version})` : ''}.`);
      else if ('empty' in r && r.empty) setStatus('Nothing synced to your account yet.');
      else {
        onPulled?.();
        // A blob pushed by an older version can carry settings this build no
        // longer supports; applySyncBundle drops them. Saying only "Applied"
        // would let a provider or a pinned tier disappear with no explanation
        // — which is what the cleanup reporting exists to prevent.
        const skipped = 'skipped' in r ? r.skipped : undefined;
        const parts: string[] = [];
        if (skipped?.removed.length) parts.push(`skipped ${skipped.removed.join(', ')} (no longer supported)`);
        // Named explicitly rather than lumped in with "no longer supported":
        // the provider is still supported, the CREDENTIAL is not, and the two
        // need different things from the user.
        if (skipped?.revokedCredentials) parts.push('discarded a linked Claude subscription token (Anthropic no longer permits third-party use)');
        // A different removal with a different cause: the token is live,
        // it just named no gateway, and a bearer is only valid at the one
        // that issued it. Reported separately or the sync says it applied
        // cleanly over a credential it discarded.
        if (skipped?.unusableCredentials) parts.push('discarded a synced gateway token that named no gateway URL');
        if (skipped?.clearedPins.length) parts.push(`reset ${skipped.clearedPins.map((t) => t.toUpperCase()).join('/')} to Auto`);
        setStatus(`Applied your synced settings here${parts.length ? ` — ${parts.join('; ')}` : ''}.${onPulled ? ' What you had typed and not saved is replaced.' : ''}`);
      }
    } catch (e) {
      setStatus(e instanceof Error ? e.message : 'Sync failed.');
    } finally {
      setBusy(null);
    }
  }

  if (!open) {
    return (
      <button onClick={() => setOpen(true)} style={{ display: 'flex', alignItems: 'center', gap: 6, background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted)', fontSize: 11, fontWeight: 600, padding: 0 }}>
        <RefreshCw size={12} /> Sync your keys &amp; settings across devices
      </button>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, borderTop: '1px solid var(--border)', paddingTop: 10 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 10.5, color: 'var(--text-dim)' }}>
        <KeyRound size={11} /> Encrypted with a passphrase only you know — we store only ciphertext.
      </div>
      <input
        type="password"
        value={pass}
        onChange={(e) => setPass(e.target.value)}
        placeholder="Passphrase"
        style={{ width: '100%', boxSizing: 'border-box', background: 'var(--bg-base)', border: '1px solid var(--border)', borderRadius: 6, color: 'var(--text)', padding: '7px 9px', fontSize: 12, outline: 'none' }}
      />
      <div style={{ display: 'flex', gap: 8 }}>
        <button onClick={() => run('push')} disabled={!!busy} style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, padding: '7px 10px', fontSize: 11.5, fontWeight: 600, borderRadius: 7, cursor: 'pointer', background: 'var(--cta)', color: '#fff', border: 'none', opacity: busy ? 0.6 : 1 }}>
          {busy === 'push' ? <Loader2 size={13} className="spin" /> : <UploadCloud size={13} />} Push
        </button>
        <button onClick={() => run('pull')} disabled={!!busy} style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, padding: '7px 10px', fontSize: 11.5, fontWeight: 500, borderRadius: 7, cursor: 'pointer', background: 'var(--bg-raised)', color: 'var(--text)', border: '1px solid var(--border)', opacity: busy ? 0.6 : 1 }}>
          {busy === 'pull' ? <Loader2 size={13} className="spin" /> : <DownloadCloud size={13} />} Pull
        </button>
      </div>
      {status && <p style={{ margin: 0, fontSize: 11, color: 'var(--text-dim)' }}>{status}</p>}
    </div>
  );
}

/** The account in the settings, where a click on one's name leads. */
export function AccountPanel({ onPulled }: { onPulled: () => void }) {
  const dispatch = useAppDispatch();
  const [account, refresh] = useCloudAccount();
  useEffect(() => { void refresh(); }, [refresh]);
  if (account.state === 'unsupported') return <p style={{ margin: 0, color: 'var(--text-muted)', fontSize: 12.5 }}>The account is available in the installed app.</p>;
  const user = account.state === 'signedIn' ? account.user : null;
  return (
    <>
      <p style={{ margin: 0, color: 'var(--text-muted)', fontSize: 12.5 }}>
        Your Cascade account is for the chats you have on the website, and for taking your settings to another computer. Cascade works here without one, too.
      </p>
      <AccountHeader account={account} onChange={refresh} onPulled={onPulled} />
      {user && (
        <dl className="cx-details">
          {user.email && <><dt>Email</dt><dd>{user.email}</dd></>}
          {user.plan && <><dt>Plan</dt><dd style={{ textTransform: 'capitalize' }}>{user.plan}</dd></>}
        </dl>
      )}
      {account.state === 'signedIn' && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 9 }}>
          <button type="button" className="cx-btn" onClick={() => openOnWeb(account.serverUrl)}>Open Cascade on the web</button>
          <button type="button" className="cx-btn" onClick={() => { dispatch(setShowSettings(false)); dispatch(setShowContinue(true)); }}>Continue a chat on another device</button>
        </div>
      )}
    </>
  );
}
