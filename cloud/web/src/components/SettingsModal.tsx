import { useEffect, useState } from 'react';
import { SlidersHorizontal } from 'lucide-react';
import Modal from './Modal.js';
import { deleteAllConversations, fetchShares, stopSharing, type Share } from '../lib/api.js';
import { toast } from '../lib/toast.js';
import { shareUrl } from './ShareDialog.js';
import { notificationText, useNotifications } from './NotificationsRow.js';
import { MODEL_SIZE, autoRead, pageVoice, setAutoRead, type AutoRead, detectSpeechSupport, hasModelFiles, isModelDownloaded, pageDictation } from '@cascade/speech';
import { detectLocalModelCapability } from '../lib/localModel/capability.js';
import {
  localModelEnabled, setLocalModelEnabled, reduceMotionEnabled, setReduceMotionEnabled,
  fastAnswerModel, setFastAnswerModel, tierParams, setTierParams, MAX_TIER_MAX_TOKENS,
  extendedContext, setExtendedContext, shareLearning, setShareLearning,
  rememberSessions, setRememberSessions,
  commandSummaries, setCommandSummaries,
  maxTokensPerRun, setMaxTokensPerRun, maxCostPerRunUsd, setMaxCostPerRunUsd,
  defaultRoutingBias, setDefaultRoutingBias,
  defaultWebSearch, setDefaultWebSearch,
  type ThemeMode, type Density, type TierParams, type TierParam, type ExtendedContextPref, type RoutingBias,
} from '../lib/prefs.js';
import type { CloudUser, ProviderConfig } from '../lib/types.js';
import Segmented from './Segmented.js';
import BrowserSettings from './BrowserSettings.js';
import EnvironmentsSettings from './EnvironmentsSettings.js';
import ConnectedAppsSettings from './ConnectedAppsSettings.js';
import type { BrowserPrefs } from '../lib/api.js';

const TIERS: Array<{ key: 't1' | 't2' | 't3'; label: string; role: string; dot: string }> = [
  { key: 't1', label: 'T1', role: 'Planner', dot: 'bg-t1' },
  { key: 't2', label: 'T2', role: 'Manager', dot: 'bg-t2' },
  { key: 't3', label: 'T3', role: 'Worker', dot: 'bg-t3' },
];

/** One tier's max-tokens + temperature inputs. Blank = SDK default. */
function TierParamRow({ tier, value, onChange }: {
  tier: { key: 't1' | 't2' | 't3'; label: string; role: string; dot: string };
  value: TierParam; onChange: (v: TierParam) => void;
}) {
  const numOr = (s: string): number | undefined => (s.trim() === '' ? undefined : Number(s));
  return (
    <div className="flex items-center gap-2 py-1.5">
      <span className="flex w-16 shrink-0 items-center gap-1.5 text-xs text-ink-200">
        <span className={`h-2 w-2 rounded-full ${tier.dot}`} />
        <span className="font-semibold">{tier.label}</span>
      </span>
      <input
        type="number" min={1} max={MAX_TIER_MAX_TOKENS} step={64} inputMode="numeric"
        aria-label={`${tier.label} max tokens`}
        value={value.maxTokens ?? ''}
        onChange={(e) => onChange({ ...value, maxTokens: numOr(e.target.value) })}
        placeholder={`max tokens (≤${MAX_TIER_MAX_TOKENS.toLocaleString()})`}
        title={`Server limit: ${MAX_TIER_MAX_TOKENS.toLocaleString()} tokens per tier`}
        className="w-24 rounded-md border border-elev/10 bg-elev/[0.04] px-2 py-1 text-xs text-ink-100 outline-none placeholder:text-ink-500 focus:border-accent-500/40"
      />
      <input
        type="number" min={0} max={2} step={0.1} inputMode="decimal"
        aria-label={`${tier.label} temperature`}
        value={value.temperature ?? ''}
        onChange={(e) => onChange({ ...value, temperature: numOr(e.target.value) })}
        placeholder="temp 0–2"
        className="w-24 rounded-md border border-elev/10 bg-elev/[0.04] px-2 py-1 text-xs text-ink-100 outline-none placeholder:text-ink-500 focus:border-accent-500/40"
      />
    </div>
  );
}

function Toggle({ on, onChange, disabled, label }: { on: boolean; onChange: (v: boolean) => void; disabled?: boolean; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!on)}
      data-on={on}
      className="cz-switch disabled:opacity-40"
    />
  );
}

/** Every chat that can be read by its link, and ending that. */
function SharedLinks() {
  const [shares, setShares] = useState<Share[] | null>(null);
  useEffect(() => {
    let live = true;
    fetchShares().then((r) => { if (live) setShares(r.shares); }, () => {});
    return () => { live = false; };
  }, []);
  if (!shares) return null;
  const end = (s: Share) => stopSharing(s.conversationId).then(
    () => { setShares((prev) => prev?.filter((x) => x.token !== s.token) ?? null); toast('The link no longer works'); },
    () => toast('Could not stop sharing it.'),
  );
  return (
    <Row
      title="Shared chats"
      subtitle={shares.length === 0
        ? 'None. Share one from the menu at its title: anyone with the link can then read it.'
        : (
          <ul aria-label="Shared chats" className="m-0 mt-1 flex list-none flex-col gap-1 p-0">
            {shares.map((s) => (
              <li key={s.token} className="flex items-center gap-2.5">
                <a href={shareUrl(s.token)} target="_blank" rel="noopener noreferrer" className="min-w-0 flex-1 truncate text-ink-100">{s.title ?? 'Untitled chat'}</a>
                <button type="button" aria-label={`Stop sharing ${s.title ?? 'this chat'}`} onClick={() => void end(s)} className="cz-btn cz-btn-ghost cz-btn-sm shrink-0">Stop sharing</button>
              </li>
            ))}
          </ul>
        )}
    />
  );
}

function Row({ title, subtitle, right }: { title: React.ReactNode; subtitle?: React.ReactNode; right?: React.ReactNode }) {
  return (
    <div className="flex items-center gap-3.5 border-b border-elev/10 py-[11px] last:border-0 max-[520px]:flex-wrap">
      <div className="min-w-0 flex-1">
        <div className="text-[14px] text-ink-50">{title}</div>
        {subtitle && <span className="mt-0.5 block text-[12.5px] leading-snug text-ink-500">{subtitle}</span>}
      </div>
      {right && <div className="shrink-0">{right}</div>}
    </div>
  );
}

const fieldCls = 'cz-field h-[34px] w-28 text-[14px]';

interface Props {
  user: CloudUser;
  onClose: () => void;
  onOpenSkills: () => void;
  onOpenMemory: () => void;
  onOpenConnectors: () => void;
  onOpenKeyVault: () => void;
  onOpenUpgrade: () => void;
  onLogout: () => void;
  /** Reflects the current pref so App can react (e.g. toggle motion live). */
  onLocalModelChange: (v: boolean) => void;
  onReduceMotionChange: (v: boolean) => void;
  theme: ThemeMode;
  onThemeChange: (v: ThemeMode) => void;
  density: Density;
  onDensityChange: (v: Density) => void;
  runDetail: boolean;
  onRunDetailChange: (v: boolean) => void;
  /** Every chat was deleted: the parent clears its list and the open chat. */
  onChatsCleared: () => void;
  /** Whether this server lets runs use the user's own browser: shows the Browser section. */
  browserRelay?: boolean;
  /** Whether this server lets runs work in a folder on the user's own computer: lists workspace-capable devices. */
  workspaceRelay?: boolean;
  /** The user changed where their runs get a browser. */
  onBrowserPrefsChange?: (prefs: BrowserPrefs) => void;
  /** The provider keys in this browser, which Connected apps can save for apps. */
  providers?: ProviderConfig[];
}

export default function SettingsModal({
  user, onClose, onOpenSkills, onOpenMemory, onOpenConnectors, onOpenKeyVault, onOpenUpgrade, onLogout,
  onLocalModelChange, onReduceMotionChange,
  theme, onThemeChange, density, onDensityChange, runDetail, onRunDetailChange, onChatsCleared,
  browserRelay = false, workspaceRelay = false, onBrowserPrefsChange, providers = [],
}: Props) {
  const cap = detectLocalModelCapability();
  const speech = detectSpeechSupport();
  const [speechModel, setSpeechModel] = useState<'none' | 'part' | 'all'>('none');
  useEffect(() => {
    void Promise.all([isModelDownloaded(), hasModelFiles()]).then(([all, some]) => setSpeechModel(all ? 'all' : some ? 'part' : 'none'));
  }, []);
  const [aloud, setAloud] = useState<AutoRead>(() => autoRead());
  const notifications = useNotifications();
  const [localOn, setLocalOn] = useState(localModelEnabled());
  const [reduceMotion, setReduceMotion] = useState(reduceMotionEnabled());
  const [fastModel, setFastModel] = useState(fastAnswerModel());
  const [params, setParams] = useState<TierParams>(() => tierParams());
  const [extCtx, setExtCtx] = useState<ExtendedContextPref>(() => extendedContext());
  const [share, setShare] = useState<boolean>(() => shareLearning());
  const [remember, setRemember] = useState<boolean>(() => rememberSessions());
  // Read the same stored value as the next run, even if a write failed.
  const [summarySave, setSummarySave] = useState<{ account: string; ok: boolean }>();
  const [maxRunTokens, setMaxRunTokens] = useState<number>(() => maxTokensPerRun());
  const [maxRunCost, setMaxRunCost] = useState<number>(() => maxCostPerRunUsd());
  const [routingBias, setRoutingBias] = useState<RoutingBias>(() => defaultRoutingBias());
  const [webDefault, setWebDefault] = useState<boolean>(() => defaultWebSearch());
  const isPro = user.plan === 'pro';

  type Tab = 'general' | 'appearance' | 'chat' | 'environments' | 'browser' | 'apps' | 'advanced' | 'privacy';
  const [tab, setTab] = useState<Tab>('general');
  const TABS: Array<{ id: Tab; label: string }> = [
    { id: 'general', label: 'General' },
    { id: 'appearance', label: 'Appearance' },
    { id: 'chat', label: 'Chat' },
    // Always: with the relays off it says so, rather than the feature looking missing.
    { id: 'environments' as const, label: 'Environments' },
    // Always: handing a chat to the desktop app needs nothing from the server.
    { id: 'browser' as const, label: 'Browser' },
    // Keys for outside apps (Open WebUI, scripts) to call /v1.
    { id: 'apps' as const, label: 'Connected apps' },
    { id: 'advanced', label: 'Advanced' },
    { id: 'privacy', label: 'Privacy' },
  ];

  function updateTierParam(key: 't1' | 't2' | 't3', v: TierParam) {
    const next = { ...params, [key]: v };
    setParams(next);
    setTierParams(next);
  }
  function updateExtCtx(v: ExtendedContextPref) {
    setExtCtx(v);
    setExtendedContext(v);
  }

  function toggleLocal(v: boolean) {
    setLocalOn(v);
    setLocalModelEnabled(v);
    onLocalModelChange(v);
  }
  function toggleMotion(v: boolean) {
    setReduceMotion(v);
    setReduceMotionEnabled(v);
    onReduceMotionChange(v);
  }

  async function clearAll() {
    if (!window.confirm("Delete all your chats? This can't be undone.")) return;
    try {
      await deleteAllConversations();
      onChatsCleared();
      toast('All chats deleted');
    } catch {
      toast('Could not delete all chats.');
    }
  }

  const manage = (label: string, open: () => void) => (
    <button type="button" aria-label={`Manage ${label}`} onClick={() => { onClose(); open(); }} className="cz-btn cz-btn-ghost cz-btn-sm">Manage</button>
  );
  const plan = user.plan ? user.plan.charAt(0).toUpperCase() + user.plan.slice(1) : 'Free';
  const via = user.provider ? user.provider.charAt(0).toUpperCase() + user.provider.slice(1) : null;

  return (
    <Modal title="Settings" onClose={onClose} maxWidth="max-w-[720px]">
      <div className="grid min-h-[340px] gap-[18px] px-5 pb-5 pt-1.5 sm:grid-cols-[150px_1fr]">
        <nav role="tablist" aria-label="Settings sections" aria-orientation="vertical" className="flex gap-0.5 overflow-x-auto sm:flex-col">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              id={`settings-tab-${t.id}`}
              aria-selected={tab === t.id}
              aria-controls="settings-panel"
              onClick={() => setTab(t.id)}
              className={`shrink-0 rounded-lg px-2.5 py-[7px] text-left text-[14px] ${
                tab === t.id ? 'bg-sunk text-ink-50' : 'text-ink-300 hover:text-ink-50'
              }`}
            >
              {t.label}
            </button>
          ))}
        </nav>

        <div id="settings-panel" role="tabpanel" aria-labelledby={`settings-tab-${tab}`} className="min-w-0">
        {tab === 'general' && (
          <>
            <Row
              title={user.name ?? user.email ?? 'Signed in'}
              subtitle={`${via ? `Signed in with ${via} · ` : ''}${plan}${user.email && user.name ? ` · ${user.email}` : ''}`}
              right={<button type="button" onClick={() => { onClose(); onLogout(); }} className="cz-btn cz-btn-ghost cz-btn-sm">Sign out</button>}
            />
            <Row
              title="On-device assist"
              subtitle={
                cap.supported
                  ? 'Runs a small model in your browser (WebGPU) to name untitled chats and pre-classify routing complexity — so the server can skip a step and use fewer tokens. Downloads once (~a few hundred MB), then works offline; nothing leaves your device.'
                  : `Unavailable on this device — ${cap.reason}.`
              }
              right={<Toggle on={localOn && cap.supported} onChange={toggleLocal} disabled={!cap.supported} label="On-device assist" />}
            />
            <Row
              title="Notifications"
              subtitle={<>{notificationText(notifications.state)}{notifications.error && <span role="alert" className="block text-danger-500">{notifications.error}</span>}</>}
              right={(notifications.state === 'on' || notifications.state === 'off')
                && <Toggle on={notifications.state === 'on'} onChange={(on) => void notifications.change(on)} disabled={notifications.busy} label="Notifications" />}
            />
            <Row title="Skills" subtitle="Reusable personas for a chat" right={manage('Skills', onOpenSkills)} />
            <Row title="Memory" subtitle="Facts Cascade keeps across chats" right={manage('Memory', onOpenMemory)} />
            <Row title="Connectors & MCP" subtitle="Apps and MCP servers Cascade can use" right={manage('Connectors', onOpenConnectors)} />
            <Row title="API keys" subtitle="Your provider keys, encrypted on this device" right={manage('API keys', onOpenKeyVault)} />
            <Row
              title="Plan"
              subtitle={plan}
              right={<button type="button" onClick={() => { onClose(); onOpenUpgrade(); }} className="cz-btn cz-btn-ghost cz-btn-sm">Upgrade</button>}
            />
          </>
        )}

        {tab === 'appearance' && (
          <>
            <Row
              title="Theme"
              subtitle="Light, dark, or follow your system."
              right={
                <Segmented
                  label="Theme"
                  value={theme}
                  onChange={onThemeChange}
                  options={[
                    { value: 'light', label: 'Light' },
                    { value: 'dark', label: 'Dark' },
                    { value: 'system', label: 'System' },
                  ]}
                />
              }
            />
            <Row
              title="Density"
              subtitle="Comfortable spacing or a tighter, compact layout."
              right={
                <Segmented
                  label="Density"
                  value={density}
                  onChange={onDensityChange}
                  options={[
                    { value: 'comfortable', label: 'Cozy' },
                    { value: 'compact', label: 'Compact' },
                  ]}
                />
              }
            />
            <Row
              title="Run detail"
              subtitle="Show the plan and agent tree while a run works."
              right={<Toggle on={runDetail} onChange={onRunDetailChange} label="Run detail" />}
            />
            <Row
              title="Reduce motion"
              subtitle="Minimize animations and transitions."
              right={<Toggle on={reduceMotion} onChange={toggleMotion} label="Reduce motion" />}
            />
          </>
        )}

        {tab === 'chat' && (
          <>
            <Row
              title="Default routing"
              subtitle="How new chats start: Auto balances cost & quality, Quality favors stronger models, Economy favors cheaper/quicker ones. Change it per chat anytime."
              right={
                <Segmented
                  label="Default response bias"
                  value={routingBias}
                  onChange={(v) => { setRoutingBias(v); setDefaultRoutingBias(v); }}
                  options={[
                    { value: 'auto', label: 'Auto' },
                    { value: 'quality', label: 'Quality' },
                    { value: 'fast', label: 'Economy' },
                  ]}
                />
              }
            />
            <Row
              title="Web search by default"
              subtitle="Start new chats with web search & fetch enabled. Off keeps chat as pure conversation until you toggle it on."
              right={<Toggle on={webDefault} onChange={(v) => { setWebDefault(v); setDefaultWebSearch(v); }} label="Web search by default" />}
            />
            <Row
              title="Dictation"
              subtitle={
                !speech.supported
                  ? `Unavailable on this device: ${speech.reason}.`
                  : speechModel === 'all'
                    ? `The microphone in the message box. Your voice becomes text on this device and is never uploaded. The speech model takes ${MODEL_SIZE} here.`
                    : `The microphone in the message box. Your voice becomes text on this device and is never uploaded. ${speechModel === 'part'
                      ? 'Part of the speech model is here, from a download that did not finish: the next use goes on from there.'
                      : `The first use asks to download the speech model (${MODEL_SIZE}).`}`
              }
              right={speechModel !== 'none'
                ? <button type="button" onClick={() => { void pageDictation().forgetModel().then(() => setSpeechModel('none')); }} className="cz-btn cz-btn-ghost cz-btn-sm">Remove model</button>
                : null}
            />
            {pageVoice().supported() && (
              <Row
                title="Read answers aloud"
                subtitle="By themselves, once they are complete, in your device's own voice: the text is not sent anywhere for it. Every answer also has a button for it."
                right={
                  <Segmented
                    label="Read answers aloud"
                    value={aloud}
                    onChange={(v) => { setAloud(v); setAutoRead(v); }}
                    options={[{ value: 'never', label: 'Never' }, { value: 'dictated', label: 'If I spoke' }, { value: 'always', label: 'Always' }]}
                  />
                }
              />
            )}
            <Row
              title="Fast answer model"
              subtitle={
                <>
                  The model Fast answer uses. Leave blank to auto-pick a capable mid-tier model.
                  <input
                    value={fastModel}
                    onChange={(e) => { setFastModel(e.target.value); setFastAnswerModel(e.target.value); }}
                    placeholder="auto — e.g. gpt-4o-mini"
                    spellCheck={false}
                    aria-label="Fast answer model"
                    className="cz-field mt-2 h-[34px] text-[14px]"
                  />
                </>
              }
            />
          </>
        )}

        {tab === 'advanced' && (
          <>
            <Row
              title="Complete Autonomous"
              subtitle="To run one task without prompts, enter it in chat and choose Tools → Complete Autonomous. Your usual settings resume afterwards."
            />
            <Row
              title="Command summaries"
              subtitle="When a shell or Git command needs your approval, a separate reviewer explains its effects and risks. This sends the command to your configured model for an extra model call that may cost money. Check the original command before deciding, on the paired computer when using one."
              right={
                <Toggle label="Command summaries" on={commandSummaries(user.id)} disabled={!user.id}
                  onChange={(on) => setSummarySave({ account: user.id, ok: setCommandSummaries(user.id, on) })} />
              }
            />
            {summarySave && summarySave.account === user.id && !summarySave.ok && (
              <p role="alert" className="my-1 text-xs text-danger-300">Could not save command summaries. Check browser storage and try again.</p>
            )}
            <p className="m-0 flex items-center gap-1.5 pt-2 text-[11.5px] font-medium tracking-[0.02em] text-ink-500">
              <SlidersHorizontal size={12} /> Model parameters
            </p>
            <p className="mb-1 mt-1 text-[12.5px] text-ink-500">
              Per-tier limit on a <strong>single model call</strong> (its output ceiling) and sampling
              temperature. Blank = the model's default. This is not a whole-run budget — for that,
              see "Max tokens per run" and "Per-run cost cap" below.
            </p>
            <div className="rounded-[10px] bg-sunk/60 px-3 py-2">
              <div className="flex items-center gap-2 pb-1 text-[11px] font-medium text-ink-500">
                <span className="w-16">Tier</span>
                <span className="w-24">Max tokens/call</span>
                <span className="w-24">Temperature</span>
              </div>
              {TIERS.map((t) => (
                <TierParamRow
                  key={t.key}
                  tier={t}
                  value={params[t.key] ?? {}}
                  onChange={(v) => updateTierParam(t.key, v)}
                />
              ))}
            </div>

            <Row
              title="Extended context"
              subtitle="Compact history and oversized inputs so they fit the model's window — a big paste is chunked, summarized, and combined (with a one-tap confirm before the extra calls)."
              right={
                <Toggle
                  on={extCtx.enabled}
                  onChange={(on) => updateExtCtx({ ...extCtx, enabled: on })}
                  label="Extended context"
                />
              }
            />
            {extCtx.enabled && (
              <Row
                title={<span className="text-[13px] text-ink-300">Max size past the window (before truncating)</span>}
                right={
                  <Segmented
                    label="Extended context cap"
                    value={String(extCtx.maxMultiplier)}
                    onChange={(v) => updateExtCtx({ ...extCtx, maxMultiplier: v === '3' ? 3 : 2 })}
                    options={[
                      { value: '2', label: '2×' },
                      { value: '3', label: '3×' },
                    ]}
                  />
                }
              />
            )}

            <Row
              title="Max tokens per run"
              subtitle="Ceiling on total tokens a single run may spend across all tiers. At 80% it starts no new work and writes the answer from what is done; it never goes past it. Blank = the default (200k). The per-run cost cap still applies."
              right={
                <input
                  type="number" min={1000} step={1000} inputMode="numeric"
                  aria-label="Max tokens per run"
                  value={maxRunTokens || ''}
                  onChange={(e) => {
                    const v = e.target.value.trim() === '' ? 0 : Math.max(0, Number(e.target.value));
                    setMaxRunTokens(v);
                    setMaxTokensPerRun(v);
                  }}
                  placeholder="200000"
                  className={fieldCls}
                />
              }
            />

            <Row
              title="Per-run cost cap (USD)"
              subtitle="A single run plans within this: fewer sections and cheaper models when it is small. At 80% it starts no new work and writes the answer from what is done, so you still get one; it never goes past the cap. You pay providers directly with your own keys. Blank = the default ($0.50). Range $0.05–$25."
              right={
                <input
                  type="number" min={0.05} max={25} step={0.05} inputMode="decimal"
                  aria-label="Per-run cost cap in USD"
                  value={maxRunCost || ''}
                  onChange={(e) => {
                    const v = e.target.value.trim() === '' ? 0 : Math.max(0, Number(e.target.value));
                    setMaxRunCost(v);
                    setMaxCostPerRunUsd(v);
                  }}
                  placeholder="0.50"
                  className={fieldCls}
                />
              }
            />
          </>
        )}

        {tab === 'environments' && <EnvironmentsSettings browserRelay={browserRelay} workspaceRelay={workspaceRelay} />}

        {tab === 'browser' && <BrowserSettings {...(onBrowserPrefsChange ? { onChange: onBrowserPrefsChange } : {})} onOpenEnvironments={() => setTab('environments')} />}

        {tab === 'apps' && <ConnectedAppsSettings providers={providers} />}

        {tab === 'privacy' && (
          <>
            <SharedLinks />
            <Row
              title="Remember chats in Memory"
              subtitle="Opt-in: after a chat, Cascade distills durable facts (your preferences, project details) into Memory so future chats remember them. Off by default — you manage and delete these in the Memory panel."
              right={
                <Toggle
                  on={remember}
                  onChange={(v) => { setRemember(v); setRememberSessions(v); }}
                  label="Remember chats in Memory"
                />
              }
            />
            <Row
              title="Improve routing for everyone"
              subtitle={
                isPro
                  ? 'Contribute anonymous outcome stats (model, task type, success/failure, size) so Cascade routes smarter over time. No prompts or content are ever stored.'
                  : 'Anonymous outcome stats (model, task type, success/failure, size) help Cascade route smarter over time. No prompts or content are stored. Included on the free plan; upgrade to Pro to opt out.'
              }
              right={
                isPro ? (
                  <Toggle
                    on={share}
                    onChange={(v) => { setShare(v); setShareLearning(v); }}
                    label="Share anonymous performance data"
                  />
                ) : (
                  <span className="rounded-full bg-sunk px-2 py-px text-[11px] text-ink-300">Always on</span>
                )
              }
            />
            <Row
              title="Delete all chats"
              subtitle="Removes every chat and its messages. This can't be undone."
              right={<button type="button" onClick={() => void clearAll()} className="cz-btn cz-btn-danger cz-btn-sm">Delete</button>}
            />
          </>
        )}
        </div>
      </div>
    </Modal>
  );
}
