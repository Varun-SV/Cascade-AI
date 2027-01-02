import { useEffect, useMemo, useState } from 'react';
import { Plug, Trash2, Plus, GitBranch, Hash, Globe, ShieldCheck, Loader2, ExternalLink, LogIn, Search, Zap, ChevronDown, ChevronRight, Wrench } from 'lucide-react';
import ModelConnections, { type ModelAccounts } from '../keys/ModelConnections.js';
import Modal from './Modal.js';
import {
  type ModelCheck, fetchConnectors, fetchMcpServers, addMcpServer, setMcpServerEnabled, deleteMcpServer, startMcpOAuth,
  fetchMcpServerTools, setMcpToolEnabled, type McpToolEntry,
  startBrokerConnect, type ConnectorEntry, type McpServer,
} from '../lib/api.js';

// Small on/off pill (mirrors the Toggle used elsewhere, kept local to avoid a
// shared-import churn).
function Toggle({ on, onChange, disabled }: { on: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className={`relative h-5 w-9 shrink-0 rounded-full transition-colors disabled:opacity-40 ${on ? 'bg-accent-500' : 'bg-ink-700'}`}
    >
      <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all ${on ? 'left-[18px]' : 'left-0.5'}`} />
    </button>
  );
}

function ConnectorIcon({ id, color, name }: { id: string | null; color?: string; name?: string }) {
  if (id === 'github') return <GitBranch size={16} className="text-ink-200" />;
  if (id === 'slack') return <Hash size={16} className="text-ink-200" />;
  if (id === 'google') return <Globe size={16} className="text-ink-200" />;
  // Brand letter-badge for the rest (no lucide brand icon), tinted with the
  // connector's colour so the directory reads at a glance.
  if (id && name) {
    const c = color || '#8b8b8b';
    return (
      <span
        className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-[10px] font-bold"
        style={{ background: `${c}22`, color: c }}
      >
        {name.charAt(0).toUpperCase()}
      </span>
    );
  }
  return <Plug size={16} className="text-ink-200" />;
}

export default function ConnectorsModal({ onClose, accounts }: { onClose: () => void; accounts?: ModelAccounts }) {
  const [checks, setChecks] = useState<ModelCheck[]>([]);
  const [connectors, setConnectors] = useState<ConnectorEntry[]>([]);
  const [servers, setServers] = useState<McpServer[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [oauthBusy, setOauthBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  // The connector being configured (token/url form), or 'custom', or null.
  const [adding, setAdding] = useState<ConnectorEntry | 'custom' | null>(null);
  const [form, setForm] = useState({ name: '', url: '', token: '' });
  // A hosted OAuth connector mid one-click redirect (shows a spinner on its card).
  const [connectingId, setConnectingId] = useState<string | null>(null);
  const [advanced, setAdvanced] = useState(false);
  const [query, setQuery] = useState('');
  // Per-tool selection: which server rows are expanded, and the discovered
  // tools per server (fetched on first expand, refreshable).
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [toolsFor, setToolsFor] = useState<Record<string, { tools: McpToolEntry[]; loading?: boolean; error?: string }>>({});

  const connectorById = useMemo(() => new Map(connectors.map((c) => [c.id, c])), [connectors]);
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return connectors.filter(c => (advanced || c.readOnly) && (c.name + ' ' + c.description).toLowerCase().includes(q));
  }, [connectors, advanced, query]);

  function refresh() {
    return fetchMcpServers().then((r) => setServers(r.servers)).catch(() => setError('Could not check your saved connections.'));
  }

  useEffect(() => {
    Promise.all([fetchConnectors().then((r) => { setConnectors(r.connectors); setChecks(r.modelChecks ?? []); }).catch(() => setError('Could not load the app directory.')), refresh()])
      .finally(() => setLoading(false));
    // Returning from an OAuth connect (top-level redirect back to the app).
    const params = new URLSearchParams(window.location.search);
    const mcp = params.get('mcp');
    const hf = params.get('huggingface');
    if (hf) setNotice(hf === 'connected' ? 'Hugging Face connected. Check models to test access.' :
      hf === 'cancelled' ? 'Hugging Face sign-in cancelled.' : 'Could not connect Hugging Face. Try signing in again.');
    if (mcp === 'connected') setNotice('Sign-in saved. Open Tools to check access and choose what Cascade can use.');
    else if (mcp === 'error') setNotice('That connection could not be completed. Please try again.');
    if (mcp || hf || params.has('connections')) {
      params.delete('connections');
      params.delete('huggingface');
      params.delete('mcp');
      window.history.replaceState(window.history.state, '', `${window.location.pathname}${params.toString() ? `?${params}` : ''}`);
    }
  }, []);

  async function connectOAuth() {
    if (oauthBusy || !adding) return;
    setOauthBusy(true);
    setError(null);
    try {
      const payload = adding === 'custom'
        ? { name: form.name.trim(), url: form.url.trim() }
        : { connectorId: adding.id, url: form.url.trim() || undefined };
      const r = await startMcpOAuth(payload);
      if (r.oauth && r.authorizeUrl) { window.location.href = r.authorizeUrl; return; }
      setError('This server doesn’t offer OAuth sign-in — paste a token below instead.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not start sign-in.');
    } finally {
      setOauthBusy(false);
    }
  }

  function startAdd(target: ConnectorEntry | 'custom') {
    setError(null);
    setAdding(target);
    setForm({
      name: target === 'custom' ? '' : target.name,
      url: target === 'custom' ? '' : target.url ?? '',
      token: '',
    });
  }

  // Directory click. A hosted OAuth connector goes STRAIGHT to sign-in (no form,
  // no URL, no token) — the Claude-style one-click. Everything else (token-based
  // like GitHub, or "bring your URL" like Slack/Google) opens the config form.
  async function pickConnector(c: ConnectorEntry, reconnectId?: string) {
    if (connectingId) return;
    // Public, no-auth hosted server → add it directly, one click, no form.
    if (c.url && !c.requiresUrl && !c.oauth && !c.tokenLabel) {
      setConnectingId(c.id);
      setError(null);
      try {
        await addMcpServer({ connectorId: c.id });
        await refresh();
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Could not add that connector.');
        startAdd(c);
      } finally {
        setConnectingId(null);
      }
      return;
    }
    // Brokered one-click: our own registered OAuth app (e.g. GitHub, which can't
    // self-register). Straight to the provider's consent page — no token to paste.
    if (c.broker) {
      setConnectingId(c.id);
      setError(null);
      try {
        const r = await startBrokerConnect(c.id);
        window.location.href = r.authorizeUrl;
        return;
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Could not start sign-in.');
        if (!c.readOnly && !reconnectId) startAdd(c); // configuration issue — fall back to the token form
      } finally {
        setConnectingId(null);
      }
      return;
    }
    if (c.oauth && c.url && !c.requiresUrl) {
      setConnectingId(c.id);
      setError(null);
      try {
        const r = await startMcpOAuth({ connectorId: c.id, reconnectId });
        if (r.oauth && r.authorizeUrl) { window.location.href = r.authorizeUrl; return; }
        if (c.readOnly || reconnectId) { setError('This app did not offer sign-in. Check that your organization allows MCP, then try again.'); return; }
        startAdd(c);
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Could not start sign-in.');
        if (!c.readOnly && !reconnectId) startAdd(c);
      } finally {
        setConnectingId(null);
      }
    } else {
      startAdd(c);
    }
  }

  async function submitAdd() {
    if (busy || !adding) return;
    setBusy(true);
    setError(null);
    try {
      const payload = adding === 'custom'
        ? { name: form.name.trim(), url: form.url.trim(), token: form.token.trim() || undefined }
        : { connectorId: adding.id, url: form.url.trim() || undefined, token: form.token.trim() || undefined };
      await addMcpServer(payload);
      await refresh();
      setAdding(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not add that connector.');
    } finally {
      setBusy(false);
    }
  }

  async function toggle(s: McpServer) {
    setServers((prev) => prev.map((x) => (x.id === s.id ? { ...x, enabled: !x.enabled } : x)));
    try {
      await setMcpServerEnabled(s.id, !s.enabled);
    } catch {
      await refresh();
    }
  }

  // ── Per-tool selection ──
  //
  // A connected server usually brings dozens of tools, most irrelevant to any
  // given chat. Reported as: with GitHub connected there was no way to "fine
  // tune on what tools to be accessible and selection" — you cannot choose from
  // a list you have never been shown. Discovery is a live round trip (not a
  // cache), because the list changes when a connector is re-authorised.
  async function loadTools(s: McpServer) {
    if (toolsFor[s.id]?.loading) return;
    setToolsFor((prev) => ({ ...prev, [s.id]: { ...(prev[s.id] ?? { tools: [] }), loading: true, error: undefined } }));
    try {
      const r = await fetchMcpServerTools(s.id);
      setToolsFor((prev) => ({ ...prev, [s.id]: { tools: r.tools, loading: false, error: r.error } }));
      setServers((prev) => prev.map((x) => (x.id === s.id ? { ...x, disabledTools: r.disabledTools ?? [] } : x)));
    } catch (e) {
      setToolsFor((prev) => ({
        ...prev,
        [s.id]: { tools: [], loading: false, error: e instanceof Error ? e.message : 'Could not reach that server.' },
      }));
    }
  }

  function toggleExpanded(s: McpServer) {
    // The updater stays PURE. React StrictMode deliberately double-invokes
    // updater functions to surface impurities, and concurrent rendering may
    // replay them — so kicking off discovery inside one turned a single click
    // into two live MCP connections and two OAuth refreshes. With rotating
    // refresh tokens the second can invalidate the first, letting a late error
    // response overwrite a tool list that had already loaded fine.
    const willExpand = !expanded.has(s.id);
    setExpanded((prev) => {
      const next = new Set(prev);
      if (willExpand) next.add(s.id); else next.delete(s.id);
      return next;
    });
    if (willExpand && !toolsFor[s.id]) void loadTools(s);
  }

  // One tool per request. Sending the whole list would let a second tab open on
  // the same connector overwrite this tab's change with its own stale snapshot.
  async function toggleTool(s: McpServer, toolName: string, enable: boolean) {
    const next = enable
      ? s.disabledTools.filter((t) => t !== toolName)
      : Array.from(new Set([...s.disabledTools, toolName]));
    setServers((prev) => prev.map((x) => (x.id === s.id ? { ...x, disabledTools: next } : x)));
    try {
      await setMcpToolEnabled(s.id, toolName, enable);
    } catch {
      await refresh();
    }
  }

  async function remove(s: McpServer) {
    setServers((prev) => prev.filter((x) => x.id !== s.id));
    try {
      await deleteMcpServer(s.id);
    } catch {
      await refresh();
    }
  }

  // Which catalog connectors aren't configured yet (dedupe by connectorId).
  const configuredConnectorIds = new Set(servers.map((s) => s.connectorId).filter(Boolean));

  // Only show the "Sign in with OAuth" button when it can actually work: a custom
  // server (unknown — the user may point at an OAuth-speaking endpoint) or a
  // connector we know speaks OAuth. Token-only connectors like GitHub (no DCR)
  // just get the token field — no button that would only error.
  const showOAuth = adding === 'custom' || (!!adding && adding.oauth === true);

  return (
    <Modal title="Connections" onClose={onClose} maxWidth="max-w-xl">
      <div className="flex flex-col gap-5 p-4">
        <div className="relative">
          <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-500" />
          <input value={query} onChange={e => setQuery(e.target.value)} aria-label="Search connections"
            placeholder="Search AI models and apps…" type="search"
            className="w-full rounded-lg border border-elev/10 bg-elev/[0.06] py-2 pl-9 pr-3 text-sm text-ink-100 focus:border-accent-500" />
        </div>
        {accounts && !adding && <ModelConnections accounts={accounts} query={query} checks={checks} />}
        <div>
          <h2 className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-ink-400">Apps &amp; tools · Cloud</h2>
          <p className="text-xs leading-relaxed text-ink-400">Enabled apps can share results with the models used for your runs.
            Read-only limits apply to each connection separately. Other connections and the provider’s grant can give wider access.
            Revoke access at the provider after removing an app.</p>
        </div>
        {!adding && error && <p role="alert" className="text-xs text-danger-300">{error}</p>}
        {notice && (
          <div className="rounded-lg border border-accent-500/20 bg-accent-500/[0.06] px-3 py-2 text-xs text-ink-200">{notice}</div>
        )}

        {loading ? (
          <div className="flex items-center gap-2 text-sm text-ink-400"><Loader2 size={14} className="animate-spin" /> Loading…</div>
        ) : (
          <>
            {/* Your connections */}
            {servers.length > 0 && (
              <div className="flex flex-col gap-2">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-ink-400">Your connections</p>
                {servers.filter(s => (s.name + ' ' + s.url).toLowerCase().includes(query.trim().toLowerCase())).map((s) => {
                  const preset = s.connectorId ? connectorById.get(s.connectorId) : undefined;
                  const oldJira = preset?.id === 'atlassian' && s.url.startsWith('https://mcp.atlassian.com/v1/');
                  const isOpen = expanded.has(s.id);
                  const state = toolsFor[s.id];
                  const offCount = state ? state.tools.filter((t) => s.disabledTools.includes(t.name)).length : 0;
                  return (
                    <div key={s.id} className="rounded-xl border border-elev/10 bg-elev/[0.04]">
                      <div className="flex items-center gap-3 px-3 py-2.5">
                        <ConnectorIcon id={s.connectorId} color={s.connectorId ? connectorById.get(s.connectorId)?.color : undefined} name={s.connectorId ? connectorById.get(s.connectorId)?.name : undefined} />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="truncate text-sm font-medium text-ink-100">{s.name}</span>
                            {s.hasAuth && (
                              <span className="inline-flex items-center gap-0.5 rounded bg-emerald-500/10 px-1 py-px text-[10px] font-medium text-emerald-400">
                                <ShieldCheck size={9} /> auth
                              </span>
                            )}
                          </div>
                          <div className="truncate text-[11px] text-ink-500">{s.url}</div>
                          {preset && (oldJira || preset.readOnly) && <button disabled={!!connectingId}
                            onClick={() => void pickConnector(preset, s.id)} className="text-[11px] text-accent-300 underline">
                            {oldJira ? 'Upgrade to v2 and sign in again' : 'Reconnect'}
                          </button>}
                        </div>
                        <button
                          type="button"
                          aria-label={`${isOpen ? 'Hide' : 'Show'} tools for ${s.name}`}
                          title="Choose which tools this connection can use"
                          onClick={() => toggleExpanded(s)}
                          disabled={!s.enabled}
                          className="flex items-center gap-1 rounded-md px-1.5 py-1 text-[11px] text-ink-400 hover:bg-elev/10 hover:text-ink-200 disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          <Wrench size={12} />
                          {state && !state.loading && !state.error
                            ? `${state.tools.length - offCount}/${state.tools.length}`
                            : 'tools'}
                          {isOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                        </button>
                        <Toggle on={s.enabled} onChange={() => toggle(s)} />
                        <button
                          type="button"
                          aria-label={`Remove ${s.name}`}
                          onClick={() => remove(s)}
                          className="rounded-md p-1 text-ink-500 hover:bg-danger-500/10 hover:text-danger-300"
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>

                      {isOpen && (
                        <div className="border-t border-elev/10 px-3 py-2">
                          {state?.loading && (
                            <div className="flex items-center gap-2 py-1 text-xs text-ink-400">
                              <Loader2 size={12} className="animate-spin" /> Asking {s.name} what it offers…
                            </div>
                          )}
                          {state?.error && <p className="py-1 text-xs text-danger-300">{state.error}</p>}
                          {state && !state.loading && !state.error && state.tools.length === 0 && (
                            <p className="py-1 text-xs text-ink-400">This server advertises no tools.</p>
                          )}
                          {state && !state.loading && state.tools.length > 0 && (
                            <>
                              <p className="pb-1.5 text-[11px] leading-relaxed text-ink-500">
                                A tool you switch off is left unregistered — the model never sees it, so it
                                can&apos;t be proposed or called.
                              </p>
                              <div className="flex flex-col">
                                {state.tools.map((t) => {
                                  const on = !s.disabledTools.includes(t.name);
                                  return (
                                    <label key={t.name} className="flex cursor-pointer items-start gap-2.5 rounded-md px-1 py-1.5 hover:bg-elev/[0.05]">
                                      <input
                                        type="checkbox"
                                        checked={on}
                                        onChange={(e) => void toggleTool(s, t.name, e.target.checked)}
                                        className="mt-0.5 cursor-pointer"
                                      />
                                      <span className="min-w-0 flex-1">
                                        <span className={`block truncate text-xs font-medium ${on ? 'text-ink-100' : 'text-ink-500'}`}>{t.tool}</span>
                                        {t.description && (
                                          <span className="block text-[11px] leading-snug text-ink-500">
                                            {t.description.length > 140 ? `${t.description.slice(0, 140)}…` : t.description}
                                          </span>
                                        )}
                                      </span>
                                    </label>
                                  );
                                })}
                              </div>
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {/* Add a connector */}
            {adding ? (
              <div className="flex flex-col gap-3 rounded-xl border border-accent-500/20 bg-accent-500/[0.04] p-3">
                <div className="flex items-center gap-2 text-sm font-medium text-ink-100">
                  <ConnectorIcon id={adding === 'custom' ? null : adding.id} color={adding === 'custom' ? undefined : adding.color} name={adding === 'custom' ? undefined : adding.name} />
                  {adding === 'custom' ? 'Custom MCP server' : `Connect ${adding.name}`}
                </div>
                {adding !== 'custom' && adding.docsUrl && (
                  <a
                    href={adding.docsUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-[11px] text-accent-300 hover:underline"
                  >
                    Get your {adding.tokenLabel} <ExternalLink size={10} />
                  </a>
                )}
                {adding === 'custom' && (
                  <input
                    value={form.name}
                    onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                    placeholder="Name (e.g. My Notion)"
                    className="rounded-lg border border-elev/10 bg-elev/[0.06] px-3 py-2 text-sm text-ink-100 outline-none placeholder:text-ink-500"
                  />
                )}
                {(adding === 'custom' || adding.requiresUrl) && (
                  <input
                    value={form.url}
                    onChange={(e) => setForm((f) => ({ ...f, url: e.target.value }))}
                    placeholder="https://your-mcp-server.example.com/mcp"
                    className="rounded-lg border border-elev/10 bg-elev/[0.06] px-3 py-2 text-sm text-ink-100 outline-none placeholder:text-ink-500"
                  />
                )}
                {showOAuth && (
                  <>
                    <button
                      type="button"
                      onClick={connectOAuth}
                      disabled={oauthBusy || busy}
                      className="bg-accent-500 hover:bg-accent-600 flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-sm font-medium text-white disabled:opacity-50"
                    >
                      {oauthBusy ? <Loader2 size={14} className="animate-spin" /> : <LogIn size={14} />} Sign in with OAuth
                    </button>
                    <div className="flex items-center gap-2 text-[10px] uppercase tracking-wide text-ink-500">
                      <span className="h-px flex-1 bg-elev/10" /> or paste a token <span className="h-px flex-1 bg-elev/10" />
                    </div>
                  </>
                )}
                <input
                  type="password"
                  value={form.token}
                  onChange={(e) => setForm((f) => ({ ...f, token: e.target.value }))}
                  placeholder={adding === 'custom' ? 'Auth token (optional)' : adding.tokenLabel}
                  className="rounded-lg border border-elev/10 bg-elev/[0.06] px-3 py-2 text-sm text-ink-100 outline-none placeholder:text-ink-500"
                />
                {error && <p className="text-[11px] text-danger-300">{error}</p>}
                <div className="flex justify-end gap-2">
                  <button type="button" onClick={() => setAdding(null)} className="rounded-lg px-3 py-1.5 text-sm text-ink-400 hover:text-ink-100">
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={submitAdd}
                    disabled={busy}
                    className="bg-accent-500 hover:bg-accent-600 flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50"
                  >
                    {busy ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />} Connect
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-semibold text-ink-300">{advanced ? 'All apps · some can write' : 'Read-only apps'}</p>
                  <button className="text-xs text-accent-300 underline" aria-pressed={advanced} onClick={() => setAdvanced(!advanced)}>
                    {advanced ? 'Show read-only apps' : 'Show all apps & custom MCP'}
                  </button>
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {filtered.map((c) => {
                    const oneClick = !!c.broker || (!!c.url && !c.requiresUrl && (!!c.oauth || !c.tokenLabel));
                    return (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => pickConnector(c)}
                        disabled={!!connectingId || c.requiresRegistration}
                        className="flex items-start gap-2.5 rounded-xl border border-elev/10 bg-elev/[0.04] p-3 text-left transition-colors hover:border-accent-500/30 hover:bg-accent-500/[0.05] disabled:opacity-60"
                      >
                        {connectingId === c.id
                          ? <Loader2 size={16} className="mt-px shrink-0 animate-spin text-accent-300" />
                          : <ConnectorIcon id={c.id} color={c.color} name={c.name} />}
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 text-sm font-medium text-ink-100">
                            {c.name}
                            {configuredConnectorIds.has(c.id) && (
                              <span className="rounded bg-ink-700/60 px-1 py-px text-[9px] text-ink-300">added</span>
                            )}
                            {c.requiresRegistration && <span className="text-xs text-ink-300">Registration needed</span>}
                            {oneClick && !c.requiresRegistration && (
                              <span className="inline-flex items-center gap-0.5 rounded bg-accent-500/12 px-1 py-px text-[9px] font-medium text-accent-300">
                                <Zap size={8} /> 1-click
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] leading-snug text-ink-500">{c.description}</div>
                        </div>
                      </button>
                    );
                  })}
                  {filtered.length === 0 && (
                    <p className="col-span-full px-1 py-3 text-center text-[11px] text-ink-500">No apps in this view match “{query}”.</p>
                  )}
                  {advanced && <button
                    type="button"
                    onClick={() => startAdd('custom')}
                    className="flex items-start gap-2.5 rounded-xl border border-dashed border-elev/15 p-3 text-left transition-colors hover:border-accent-500/30 hover:bg-accent-500/[0.05]"
                  >
                    <Plus size={16} className="text-ink-300" />
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-ink-100">Custom MCP server</div>
                      <div className="text-[11px] leading-snug text-ink-500">Point at any remote (https) MCP endpoint.</div>
                    </div>
                  </button>}
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
