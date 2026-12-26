import { useCallback, useEffect, useState } from 'react';
import { AppWindow, Check, Copy, KeyRound } from 'lucide-react';
import {
  createAppKey, fetchConnectedApps, removeAppProviderKeys, revokeAppGrant, saveAppProviderKeys,
  type AppGrant, type AppProviderKeys, type SavedProviderSummary,
} from '../lib/api.js';
import type { ProviderConfig } from '../lib/types.js';
import { toast } from '../lib/toast.js';

const code = (text: string) => <code className="rounded bg-sunk px-1">{text}</code>;

function when(ts: number, now: number): string {
  const mins = Math.round((now - ts) / 60_000);
  if (mins < 60) return `${Math.max(1, mins)} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 48) return `${hours} h ago`;
  return new Date(ts).toLocaleDateString();
}

const PROVIDER_NAMES: Record<string, string> = {
  anthropic: 'Anthropic', openai: 'OpenAI', gemini: 'Gemini', azure: 'Azure OpenAI', 'openai-compatible': 'OpenAI-compatible', openrouter: 'OpenRouter', ollama: 'Ollama',
};

function providerLine(p: SavedProviderSummary): string {
  const name = p.label ?? PROVIDER_NAMES[p.type] ?? p.type;
  return [name, p.host ? `(${p.host})` : null, p.hint ? `…${p.hint}` : null].filter(Boolean).join(' ');
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      aria-label={copied ? 'Copied' : label}
      title={label}
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        }, () => toast('Could not copy. Select it and copy instead.'));
      }}
      className="cz-ib cz-ib-sm shrink-0"
    >
      {copied ? <Check size={15} /> : <Copy size={15} />}
    </button>
  );
}

/**
 * Settings → Connected apps: keys for outside apps (Open WebUI, AnythingLLM, a
 * script) to call Cascade's OpenAI-compatible API. A key opens /v1 and nothing
 * else, is shown once when made, and is listed afterwards only by its name and
 * last four characters.
 */
export default function ConnectedAppsSettings({ providers = [], origin = window.location.origin, now = Date.now }: {
  /** The provider keys in this browser, which the user may save for apps. */
  providers?: ProviderConfig[];
  origin?: string;
  now?: () => number;
}) {
  const [grants, setGrants] = useState<AppGrant[] | null>(null);
  const [saved, setSaved] = useState<AppProviderKeys | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [fresh, setFresh] = useState<{ name: string; key: string } | null>(null);
  const baseUrl = `${origin}/v1`;

  const load = useCallback(async () => {
    try {
      const apps = await fetchConnectedApps();
      setGrants(apps.grants);
      setSaved(apps.providerKeys);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load your keys.');
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function create() {
    const n = name.trim();
    if (!n) return;
    setBusy('create');
    try {
      const made = await createAppKey(n);
      setFresh({ name: made.grant.name, key: made.key });
      setName('');
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not make a key.');
    } finally {
      setBusy(null);
    }
  }

  async function revoke(g: AppGrant) {
    const ask = g.kind === 'app'
      ? `Sign “${g.name}” out? It loses access to Cascade at once.`
      : `Revoke “${g.name}”? Apps using it stop working at once.`;
    if (!window.confirm(ask)) return;
    setBusy(g.id);
    try {
      await revokeAppGrant(g.id);
      toast(g.kind === 'app' ? 'App signed out' : 'Key revoked');
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not revoke it.');
    } finally {
      setBusy(null);
    }
  }

  async function saveProviders() {
    const n = providers.length;
    if (!window.confirm(`Save the ${n} provider key${n === 1 ? '' : 's'} in this browser for your apps and scheduled tasks? They are kept encrypted on the server and used only for calls made with your API keys and for your scheduled tasks.`)) return;
    setBusy('providers');
    try {
      setSaved(await saveAppProviderKeys(providers));
      toast('Provider keys saved for apps');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save them.');
    } finally {
      setBusy(null);
    }
  }

  async function removeProviders() {
    if (!window.confirm('Remove the provider keys saved on the server? Apps then have to send their own, and your scheduled tasks stop working.')) return;
    setBusy('providers');
    try {
      setSaved(await removeAppProviderKeys());
      toast('Provider keys removed');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not remove them.');
    } finally {
      setBusy(null);
    }
  }

  const t = now();
  const keys = grants?.filter((g) => g.kind === 'key') ?? null;
  const signedIn = grants?.filter((g) => g.kind === 'app') ?? null;
  const row = (g: AppGrant, icon: React.ReactNode, detail: string) => (
    <li key={g.id} className="flex items-center gap-3 py-2.5">
      {icon}
      <div className="min-w-0 flex-1">
        <div className="truncate text-[14px] text-ink-50">{g.name}</div>
        <div className="truncate text-[12px] text-ink-500">
          {detail} · {g.lastUsedAt ? `Last used ${when(g.lastUsedAt, t)}` : 'Never used'}
        </div>
      </div>
      <button
        type="button" aria-label={`Revoke ${g.name}`} disabled={busy === g.id}
        onClick={() => void revoke(g)} className="cz-btn cz-btn-ghost cz-btn-sm"
      >
        Revoke
      </button>
    </li>
  );
  return (
    <div className="space-y-4">
      <p className="text-[13px] leading-snug text-ink-300">
        Use Cascade from apps that speak the OpenAI API, such as Open WebUI, AnythingLLM or your own scripts.
        A key here opens Cascade&apos;s model API and nothing else: it can&apos;t read your chats, memories or files.
      </p>

      <section aria-labelledby="apps-url-heading">
        <h3 id="apps-url-heading" className="mb-1 text-[13px] font-semibold text-ink-100">Base URL</h3>
        <div className="flex items-center gap-1.5">
          <code className="min-w-0 flex-1 truncate rounded-lg bg-sunk px-2 py-1.5 text-[13px]">{baseUrl}</code>
          <CopyButton text={baseUrl} label="Copy the base URL" />
        </div>
        <p className="mt-1 text-[12.5px] leading-snug text-ink-500">
          Models: {code('cascade')}, {code('cascade-fast')} and {code('cascade-quality')}. Each call is a run on your plan.
        </p>
      </section>

      <section aria-labelledby="apps-keys-heading">
        <h3 id="apps-keys-heading" className="mb-1 text-[13px] font-semibold text-ink-100">API keys</h3>

        {fresh && (
          <div role="status" className="mb-2.5 space-y-1.5 rounded-[10px] bg-sunk/60 px-3 py-2.5">
            <p className="m-0 text-[12.5px] text-ink-100">Your key for “{fresh.name}”. Copy it now: you won&apos;t see it again.</p>
            <div className="flex items-center gap-1.5">
              <code aria-label="New API key" className="min-w-0 flex-1 break-all rounded bg-sunk px-2 py-1 text-[12.5px]">{fresh.key}</code>
              <CopyButton text={fresh.key} label="Copy the key" />
            </div>
            <button type="button" onClick={() => setFresh(null)} className="cz-btn cz-btn-ghost cz-btn-sm">Done</button>
          </div>
        )}

        <form onSubmit={(e) => { e.preventDefault(); void create(); }} className="flex items-center gap-1.5">
          <label htmlFor="apps-key-name" className="sr-only">Key name</label>
          <input
            id="apps-key-name" value={name} maxLength={60} spellCheck={false} placeholder="Name it, e.g. Open WebUI"
            onChange={(e) => setName(e.target.value)}
            className="cz-field h-[32px] min-w-0 flex-1 text-[14px]"
          />
          <button type="submit" disabled={!name.trim() || busy === 'create'} className="cz-btn cz-btn-sm">Create key</button>
        </form>

        {error && <p role="alert" className="mt-1.5 text-[12.5px] text-red-400">{error}</p>}
        {grants === null && !error && <p className="mt-1.5 text-[12.5px] text-ink-500">Loading…</p>}
        {keys?.length === 0 && <p className="mt-1.5 text-[12.5px] text-ink-500">No keys yet.</p>}
        {keys && keys.length > 0 && (
          <ul className="mt-1 divide-y divide-elev/10">
            {keys.map((g) => row(g, <KeyRound size={17} aria-hidden className="shrink-0 text-ink-300" />, `csk_…${g.hint}`))}
          </ul>
        )}
      </section>

      {signedIn && signedIn.length > 0 && (
        <section aria-labelledby="apps-signed-in-heading">
          <h3 id="apps-signed-in-heading" className="mb-1 text-[13px] font-semibold text-ink-100">Apps you signed in to</h3>
          <p className="text-[12.5px] leading-snug text-ink-300">Apps you allowed with Sign in with Cascade. Revoking signs the app out at once.</p>
          <ul className="mt-1 divide-y divide-elev/10">
            {signedIn.map((g) => row(g, <AppWindow size={17} aria-hidden className="shrink-0 text-ink-300" />, g.host ?? 'Unknown address'))}
          </ul>
        </section>
      )}

      {saved?.enabled && (
        <section aria-labelledby="apps-providers-heading">
          <h3 id="apps-providers-heading" className="mb-1 text-[13px] font-semibold text-ink-100">Provider keys for apps and scheduled tasks</h3>
          <p className="text-[12.5px] leading-snug text-ink-300">
            An app&apos;s runs need model keys too, and so do your scheduled tasks. Your keys normally stay in this browser, so save them here for those to use.
            They are kept encrypted on the server, used only for calls made with your API keys and for your scheduled tasks, and never shown again.
          </p>
          {saved.saved ? (
            <>
              <ul aria-label="Saved for apps" className="mt-1.5 space-y-0.5 text-[13px] text-ink-100">
                {saved.saved.map((p, i) => <li key={`${p.type}-${i}`}>{providerLine(p)}</li>)}
              </ul>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                <button type="button" disabled={busy === 'providers' || providers.length === 0} onClick={() => void saveProviders()} className="cz-btn cz-btn-ghost cz-btn-sm">Update from this browser</button>
                <button type="button" disabled={busy === 'providers'} onClick={() => void removeProviders()} className="cz-btn cz-btn-ghost cz-btn-sm">Remove</button>
              </div>
            </>
          ) : (
            <div className="mt-1.5">
              <button type="button" disabled={busy === 'providers' || providers.length === 0} onClick={() => void saveProviders()} className="cz-btn cz-btn-sm">Save keys from this browser</button>
              {providers.length === 0 && <p className="mt-1 text-[12.5px] text-ink-500">Add a provider key under API keys first.</p>}
            </div>
          )}
        </section>
      )}

      <p className="text-[12.5px] leading-snug text-ink-500">
        {saved && !saved.enabled
          ? "This server doesn't keep provider keys for apps, so an app's request has to carry its own, unless this is a server you host for yourself with keys in its settings. "
          : null}
        Setup for each app is in <a href="/docs/other-apps" target="_blank" rel="noopener noreferrer" className="text-accent-500 underline">Use Cascade from other apps</a>.
      </p>
    </div>
  );
}
