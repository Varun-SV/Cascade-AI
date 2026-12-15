import { useEffect, useState } from 'react';
import Segmented from './Segmented.js';
import {
  fetchBrowserPrefs, fetchRelayDevices, removeBrowserEndpoint, saveBrowserEndpoint, setBrowserDevice, setBrowserSource,
  type BrowserPrefs, type BrowserSource, type RelayDevice,
} from '../lib/api.js';

const LABEL: Record<BrowserSource, string> = { device: 'My devices', endpoint: 'My CDP endpoint', desktop: 'Run on my desktop' };
const KIND: Record<RelayDevice['kind'], string> = { extension: 'Chrome extension', cli: 'Cascade CLI', desktop: 'desktop app' };

/**
 * Settings → Browser: where runs that use the Browser switch get one. The user's own
 * devices through the relay, their own CDP endpoint, or their desktop app, which the
 * chat is handed to. Whatever is chosen, it's the user's own browser. The devices
 * themselves are listed, renamed and removed in Settings → Environments.
 */
export default function BrowserSettings({ onChange, onOpenEnvironments }: { onChange?: (prefs: BrowserPrefs) => void; onOpenEnvironments?: () => void }) {
  const [prefs, setPrefs] = useState<BrowserPrefs | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [url, setUrl] = useState('');
  const [saving, setSaving] = useState(false);

  const apply = (p: BrowserPrefs) => { setPrefs(p); setError(null); onChange?.(p); };
  useEffect(() => {
    fetchBrowserPrefs().then(apply, (e: unknown) => setError(e instanceof Error ? e.message : 'Could not load your browser settings.'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The paired devices, to choose which one browser runs use. Only where the relay is on.
  const [devices, setDevices] = useState<RelayDevice[] | null>(null);
  const relayOn = prefs?.source === 'device' && prefs.offers.device;
  useEffect(() => {
    if (!relayOn) return;
    fetchRelayDevices().then(setDevices, () => setDevices([]));
  }, [relayOn]);

  if (!prefs) {
    return error ? <p role="alert" className="text-[12.5px] text-red-400">{error}</p> : <p className="text-[12.5px] text-ink-500">Loading…</p>;
  }
  // "device" is always a choice: with the relay off it is this server's own browser, if
  // it has one, so a user who picked another source can come back to it.
  const sources: BrowserSource[] = ['device', ...(['endpoint', 'desktop'] as const).filter((s) => prefs.offers[s])];
  const label = (s: BrowserSource) => (s === 'device' && !prefs.offers.device ? 'This server' : LABEL[s]);
  const choose = (s: BrowserSource) => { setBrowserSource(s).then(apply, (e: unknown) => setError(e instanceof Error ? e.message : 'Could not change it.')); };

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      apply(await saveBrowserEndpoint(url));
      setUrl('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save it.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-4">
      {sources.length > 1 && (
        <Segmented label="Where runs get a browser" value={prefs.source} onChange={choose} options={sources.map((s) => ({ value: s, label: label(s) }))} />
      )}
      {error && <p role="alert" className="text-[12.5px] text-red-400">{error}</p>}

      {prefs.source === 'endpoint' && (
        <section aria-labelledby="browser-endpoint-heading" className="space-y-2">
          <h3 id="browser-endpoint-heading" className="text-[13px] font-semibold text-ink-100">Your CDP endpoint</h3>
          <p className="text-[12.5px] leading-snug text-ink-300">
            A browser you run yourself: Steel, Browserless or a Chrome, by its WebSocket connect address. Runs browse in it as they
            would in any browser, with the usual approvals before paying, deleting or sending. It isn't policed by Cascade, so use one
            meant for it, not the browser you sign in with.
          </p>
          {prefs.endpoint ? (
            <div className="flex items-center gap-3">
              <span className="min-w-0 flex-1 truncate text-[14px] text-ink-50">{prefs.endpoint.host}</span>
              <button type="button" className="cz-btn cz-btn-ghost cz-btn-sm" onClick={() => { removeBrowserEndpoint().then(apply, () => setError('Could not remove it.')); }}>
                Remove
              </button>
            </div>
          ) : (
            <form onSubmit={(e) => void save(e)} className="flex flex-wrap gap-2">
              <label htmlFor="browser-endpoint-url" className="sr-only">Connect address</label>
              <input
                id="browser-endpoint-url" value={url} onChange={(e) => setUrl(e.target.value)} spellCheck={false} autoComplete="off"
                placeholder={prefs.privateEndpoints ? 'wss:// or ws:// address' : 'wss://…'}
                className="cz-field h-[34px] min-w-0 flex-1 text-[14px]"
              />
              <button type="submit" disabled={saving || !url.trim()} className="cz-btn cz-btn-sm">{saving ? 'Saving…' : 'Save'}</button>
            </form>
          )}
          <p className="text-[12px] text-ink-500">
            Stored encrypted and shown back only as its host. {prefs.privateEndpoints ? '' : 'Only public addresses: this server doesn\'t connect into private networks.'}
          </p>
        </section>
      )}

      {prefs.source === 'desktop' && (
        <p className="text-[12.5px] leading-snug text-ink-300">
          When a message needs the browser, this chat is handed to the Cascade desktop app with a one-time code, and the run
          happens there, in the app&apos;s own browser. Its reply comes back to this chat when the app syncs.
        </p>
      )}

      {prefs.source === 'device' && prefs.offers.device && (
        <div className="space-y-3">
          <p className="text-[13px] leading-snug text-ink-300">
            Runs that use the Browser switch open a window in one of your own browsers, on sites you allow each time.
            Nothing runs without your yes on that device.
          </p>
          <section aria-labelledby="browser-device-heading" className="space-y-1.5">
            <h3 id="browser-device-heading" className="text-[13px] font-semibold text-ink-100">Browser runs use</h3>
            <div role="radiogroup" aria-labelledby="browser-device-heading" className="space-y-1">
              {[{ id: null as string | null, label: 'Whichever device was online most recently', sub: null as string | null, online: null as boolean | null },
                ...(devices ?? []).map((d) => ({ id: d.id as string | null, label: d.name, sub: KIND[d.kind] ?? d.kind, online: d.online as boolean | null }))].map((o) => {
                const checked = (prefs.deviceId ?? null) === o.id;
                const aria = o.sub ? `${o.label}, ${o.sub}, ${o.online ? 'online' : 'offline'}` : o.label;
                return (
                  <button
                    key={o.id ?? 'most-recent'} type="button" role="radio" aria-checked={checked} aria-label={aria}
                    onClick={() => { if (!checked) setBrowserDevice(o.id).then(apply, (e: unknown) => setError(e instanceof Error ? e.message : 'Could not change it.')); }}
                    className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[13px] ${checked ? 'bg-sunk text-ink-50' : 'text-ink-300 hover:text-ink-50'}`}
                  >
                    <span aria-hidden className={`h-3 w-3 shrink-0 rounded-full border ${checked ? 'border-accent-500 bg-accent-500' : 'border-ink-500'}`} />
                    <span className="min-w-0 flex-1 truncate">{o.label}</span>
                    {o.sub && (
                      <span className="flex shrink-0 items-center gap-1 text-[12px] text-ink-500">
                        <span aria-hidden className={`h-1.5 w-1.5 rounded-full ${o.online ? 'bg-emerald-500' : 'bg-ink-500'}`} />
                        {o.sub}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
            <p className="text-[12px] leading-snug text-ink-500">
              A device chosen here is the only one asked: when it is offline, a run goes on without a browser and says so.
            </p>
          </section>
          <p className="text-[12.5px] leading-snug text-ink-300">
            Your paired devices, and how to add one, are in{' '}
            {onOpenEnvironments
              ? <button type="button" onClick={onOpenEnvironments} className="text-accent-500 underline">Settings → Environments</button>
              : 'Settings → Environments'}.
          </p>
          <section aria-labelledby="browser-egress-heading">
            <h3 id="browser-egress-heading" className="mb-1 text-[13px] font-semibold text-ink-100">What leaves your device during a run</h3>
            <ul className="list-disc space-y-1 pl-5 text-[12.5px] leading-snug text-ink-300">
              <li>The addresses, text and structure of pages in the run's window, and what the run types into them.</li>
              <li>No screenshots and no live picture: you watch and take over on the device itself.</li>
              <li>Pages on sites you didn't allow don't load in the run's window.</li>
            </ul>
          </section>
        </div>
      )}
    </div>
  );
}
