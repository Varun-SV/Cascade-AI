import { useState, useEffect, useRef } from 'react';
import type { Socket } from 'socket.io-client';
import { addressableEndpoints, endpointAfterSnapshot } from '../lib/endpoints';
import { fieldFromSnapshot, numberFieldFromSnapshot } from '../lib/snapshot-apply';
import { canHydrate, canSerialize, type SettingsSection } from '../lib/form-state';
import { Boxes, Cloud, Database, Download, FolderOpen, KeyRound, List, Monitor, Moon, Palette, Plug, RefreshCw, SlidersHorizontal, Sparkles, Sun, UserRound, Wallet, X } from 'lucide-react';
import { useAppDispatch, useAppSelector, type ThemePref } from '../store/index.js';
import { setShowSettings } from '../store/index.js';
import { AccountPanel } from '../components/Account.js';
import { ReadAloudRow } from '../components/ReadAloud.js';
import { MODEL_SIZE, hasModelFiles, isModelDownloaded, pageDictation } from '@cascade/speech';
import { setThemePreference } from '../theme/useTheme.js';
import { RelaySettingsPanel } from './RelaySettingsPanel.js';
import { WorkspaceSettingsPanel } from './WorkspaceSettingsPanel.js';
import { UpdatesPanel } from './UpdatesPanel.js';
import { WORK_SERVICES } from '../../../src/connections/catalog.js';
import { APP_CONNECTIONS, legacyAtlassian } from '../../../src/mcp/directory.js';
import { ChatGptPlanSection } from '../components/ChatGptPlan.js';
import { CopilotPlanSection } from '../components/CopilotPlan.js';
import { OpenRouterSection } from '../components/OpenRouterAccount.js';
import { KeyHelp } from '../components/KeyHelp.js';
import { refreshOnPlanChange } from '../lib/chatgpt-plan.js';
import { COMMANDS_HINT, COMMANDS_LABELS, COMMANDS_OPTIONS } from '../lib/commands-setting.js';
import { DEPTHS, DEPTH_HINT, DEPTH_LABELS } from '../lib/depth.js';

type Tab = 'keys' | 'models' | 'budget' | 'connectors' | 'cloudRuns' | 'workspaces' | 'advanced' | 'data' | 'appearance' | 'updates' | 'account';
type Bias = 'balanced' | 'quality' | 'cost';

const SECTIONS: ReadonlyArray<{ id: Tab; label: string; icon: typeof X }> = [
  { id: 'keys', label: 'Providers', icon: KeyRound }, { id: 'models', label: 'Models', icon: Boxes }, { id: 'budget', label: 'Budget', icon: Wallet },
  { id: 'appearance', label: 'Appearance', icon: Palette }, { id: 'connectors', label: 'Connections', icon: Plug }, { id: 'cloudRuns', label: 'Cloud runs', icon: Cloud },
  { id: 'workspaces', label: 'Workspaces', icon: FolderOpen }, { id: 'advanced', label: 'Advanced', icon: SlidersHorizontal }, { id: 'data', label: 'Data', icon: Database },
  { id: 'updates', label: 'Updates', icon: Download }, { id: 'account', label: 'Account', icon: UserRound },
];

/** What is changed in these waits for Save; all else is done as it is chosen. */
const SAVED: ReadonlySet<Tab> = new Set(['keys', 'models', 'budget', 'advanced']);

/** Advanced config knobs surfaced 1:1 from the core schema. */
interface AdvancedSettings {
  autonomy: 'manual' | 'auto';
  commandSummaries: boolean | undefined;
  planApproval: 'never' | 'complex' | 'all' | 'always';
  approvalTimeoutMs: number;
  t3Execution: 'auto' | 'parallel' | 'sequential';
  localConcurrency: number;
  localInferenceTimeoutMs: number;
  cloudInferenceTimeoutMs: number;
  /** null (unset) unless the user sets it: unset, a changed Cloud timeout still caps streams as before. */
  cloudStallTimeoutMs: number | null;
  secondLook: boolean;
  reflectionEnabled: boolean;
  cascadeAuto: boolean;
  forceTier: 'auto' | 'T1' | 'T2' | 'T3';
  benchmarksLive: boolean;
  dynamicToolSandbox: 'isolate' | 'wasm' | 'auto';
  commands: 'sandboxed' | 'ask' | 'never';
  agentBrowserControl: boolean;
  factsExtraction: boolean;
  rememberSessions: boolean;
  enableToolCreation: boolean;
  persistDynamicTools: boolean;
  telemetryEnabled: boolean;
}

const ADVANCED_DEFAULTS: AdvancedSettings = {
  autonomy: 'manual',
  // Keep an unset preference unset when saving another setting.
  commandSummaries: undefined,
  planApproval: 'complex',
  approvalTimeoutMs: 600_000,
  t3Execution: 'auto',
  localConcurrency: 1,
  localInferenceTimeoutMs: 300_000,
  cloudInferenceTimeoutMs: 120_000,
  cloudStallTimeoutMs: null,
  secondLook: true,
  reflectionEnabled: false,
  cascadeAuto: true,
  forceTier: 'auto',
  benchmarksLive: true,
  dynamicToolSandbox: 'auto',
  commands: 'sandboxed',
  agentBrowserControl: false,
  factsExtraction: true,
  rememberSessions: false,
  enableToolCreation: true,
  persistDynamicTools: true,
  telemetryEnabled: false,
};

// Provider → ProviderType key used by the Cascade core + the curated models
// each one exposes in the tier pickers. 'auto' means "let routing decide".
interface ProviderDef { id: string; label: string; models: string[]; freeText?: boolean }
const TIER_PROVIDERS: ProviderDef[] = [
  { id: 'auto', label: 'Auto (best model)', models: [] },
  { id: 'anthropic', label: 'Anthropic', models: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'] },
  { id: 'openai', label: 'OpenAI', models: ['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6-luna'] },
  { id: 'azure', label: 'Azure OpenAI', models: [], freeText: true },
  { id: 'gemini', label: 'Google Gemini', models: ['gemini-4-carbon', 'gemini-helium', 'gemini-3.5-flash-lite'] },
  // No static catalog (models.github.ai's catalog is fully live-discovered),
  // same treatment as azure/openai-compatible/ollama below.
  { id: 'openai-compatible', label: 'OpenAI-Compatible', models: [], freeText: true },
  { id: 'openrouter', label: 'OpenRouter', models: [], freeText: true },
  { id: 'huggingface', label: 'Hugging Face', models: [], freeText: true },
  { id: 'ollama', label: 'Ollama (local)', models: [], freeText: true },
];

interface TierSel { provider: string; model: string }

/** One Azure OpenAI deployment row — Azure is the only provider type that can
 * have more than one entry (each its own resource/endpoint), so unlike every
 * other provider it gets its own repeating editor instead of a single field. */
interface AzureDeploymentDraft {
  id: string; // client-side only, for React keys / row identity — never sent
  label: string;
  baseUrl: string;
  apiKey: string; // blank + hasKey=true means "leave blank to keep"
  deploymentName: string;
  apiVersion: string;
  hasKey: boolean;
}
const emptyAzureRow = (): AzureDeploymentDraft => ({
  id: crypto.randomUUID(), label: '', baseUrl: '', apiKey: '', deploymentName: '', apiVersion: '', hasKey: false,
});

// Parse a stored override ('auto' | 'provider:model' | bare model id) into a
// { provider, model } selection for the two dropdowns.
function parseOverride(val: string | undefined): TierSel {
  if (!val || val === 'auto') return { provider: 'auto', model: '' };
  if (val.includes(':')) {
    const [provider, ...rest] = val.split(':');
    if (TIER_PROVIDERS.some((p) => p.id === provider)) return { provider, model: rest.join(':') };
  }
  const lower = val.toLowerCase();
  if (lower.includes('claude')) return { provider: 'anthropic', model: val };
  if (lower.startsWith('gpt') || lower.startsWith('o1') || lower.startsWith('o3')) return { provider: 'openai', model: val };
  if (lower.includes('gemini')) return { provider: 'gemini', model: val };
  return { provider: 'openai-compatible', model: val };
}

// Compose a { provider, model } selection back into a stored override string.
function composeOverride(sel: TierSel): string {
  if (sel.provider === 'auto') return 'auto';
  if (!sel.model) return 'auto';
  return `${sel.provider}:${sel.model}`;
}

interface Props { socket: Socket | null }

export function SettingsView({ socket }: Props) {
  const dispatch = useAppDispatch();
  const at = useAppSelector((s) => s.app.settingsAt);
  const [tab, setTab] = useState<Tab>('keys');
  // Also while they are open. What was typed stays, whichever section is in sight.
  useEffect(() => { const to = SECTIONS.find(({ id }) => id === at?.section); if (to) setTab(to.id); }, [at]);
  /** Something was typed or chosen since it was last saved. */
  const [touched, setTouched] = useState(false);
  const themePref = useAppSelector((s) => s.app.themePref);

  // API keys (sent under the Cascade ProviderType used by the core)
  const [anthropicKey, setAnthropicKey] = useState('');
  const [openaiKey, setOpenaiKey] = useState('');
  const [geminiKey, setGeminiKey] = useState('');
  const [providersWithKey, setProvidersWithKey] = useState<string[]>([]);
  // OpenAI-compatible (vLLM / llama.cpp / LM Studio …) key + endpoint, and Ollama endpoint.
  const [ocKey, setOcKey] = useState('');
  const [ocUrl, setOcUrl] = useState('');
  // Gateway endpoints for the providers that have a public host of their own.
  // Blank means "the provider's own API" — an explicit statement, which is the
  // point: without these fields a key typed here carried no information about
  // which host issued it, and Cascade had to either guess (it guessed wrong in
  // both directions across two releases) or refuse the save.
  const [anthropicUrl, setAnthropicUrl] = useState('');
  const [openaiUrl, setOpenaiUrl] = useState('');
  const [geminiUrl, setGeminiUrl] = useState('');
  /**
   * Whether a snapshot carrying endpoints has actually arrived.
   *
   * These fields start blank and are filled asynchronously, while the save
   * payload sends every endpoint property and a present-but-empty one is an
   * explicit CLEAR. Between mount and the first snapshot the two combine into a
   * clear the user never made: hitting Save — or pasting a rotated gateway key
   * and saving — retired the credential paired with a gateway still sitting in
   * the config.
   *
   * Until it lands, only fields the user actually touched are sent. Omitting a
   * property means "this surface cannot address that provider", which is the
   * honest description of not knowing yet, and the write layer treats it as
   * `preserve` rather than acting on it.
   */
  /**
   * Which sections have loaded, and which the user has edited.
   *
   * Per SECTION rather than per field, and covering all of them rather than
   * endpoints alone — every round that added the rule to one place found
   * another place that needed it. See `lib/form-state.ts` for what each answers.
   *
   * Refs, not state: both hydration callbacks are asynchronous and would
   * otherwise read the sets captured when they were registered.
   */
  /**
   * Which individual endpoint FIELDS the user has edited.
   *
   * Finer than the section flag beside it: one gateway URL being typed must not
   * stop the others hydrating, and `addressableEndpoints` decides per provider
   * which entries a save may carry.
   */
  const touchedEndpoints = useRef<Set<string>>(new Set());
  const hydratedSections = useRef<Set<SettingsSection>>(new Set());
  const touchedSections = useRef<Set<SettingsSection>>(new Set());
  const [, forceFormState] = useState(0);
  const markTouched = (section: SettingsSection): void => {
    if (touchedSections.current.has(section)) return;
    touchedSections.current.add(section);
    forceFormState((n) => n + 1); // Save's payload depends on this.
  };
  const sectionState = () => ({ hydrated: hydratedSections.current, touched: touchedSections.current });

  /**
   * A setter that records which section the user just edited.
   *
   * Every writeable control goes through one of these, because the dirty flag
   * decides two things a form cannot get right on its own: whether a save may
   * serialize the section, and whether a snapshot arriving later may replace
   * it.
   */
  /**
   * A save the backend acknowledged is the commit boundary: the form is no
   * longer newer than the server, so it stops refusing snapshots.
   *
   * Cleared BEFORE the authoritative snapshot is applied, or that snapshot —
   * the one describing what was actually stored — would itself be ignored, and
   * the panel would keep showing what it sent rather than what was kept. Left
   * uncleared entirely (as it was), one edit made a section deaf to every later
   * snapshot for the lifetime of the panel: server-side changes stayed
   * invisible, normalisation could not correct the form, and the next unrelated
   * Save wrote the stale value back over them.
   */
  const commitSections = (): void => {
    touchedSections.current.clear();
    touchedEndpoints.current.clear();
    forceFormState((n) => n + 1);
  };

  const edits = <T,>(section: SettingsSection, set: (value: T) => void) => (value: T): void => {
    markTouched(section);
    set(value);
  };

  const touchEndpoint = (type: string, set: (v: string) => void) => (value: string) => {
    touchedEndpoints.current.add(type);
    markTouched('endpoints');
    set(value);
  };
  const [ollamaUrl, setOllamaUrl] = useState('');
  // Web-search backends (tools.webSearch) — without one configured, the
  // web_search tool uses the free Open Web sources (src/tools/open-web).
  const [searxngUrl, setSearxngUrl] = useState('');
  const [braveKey, setBraveKey] = useState('');
  const [tavilyKey, setTavilyKey] = useState('');
  // Outbound proxy (config.proxy). Empty address: HTTPS_PROXY / HTTP_PROXY from the environment.
  const [proxyUrl, setProxyUrl] = useState('');
  const [proxyUser, setProxyUser] = useState('');
  const [proxyPass, setProxyPass] = useState('');
  const [proxyHasPass, setProxyHasPass] = useState(false);
  const [noProxy, setNoProxy] = useState('');
  const [proxyFromEnv, setProxyFromEnv] = useState('');
  const [searchKeysSet, setSearchKeysSet] = useState<{ brave: boolean; tavily: boolean }>({ brave: false, tavily: false });
  // Azure configuration — multiple deployments, each its own resource/endpoint.
  const [azureDeployments, setAzureDeployments] = useState<AzureDeploymentDraft[]>([]);
  const updateAzureRow = (id: string, patch: Partial<AzureDeploymentDraft>) => {
    markTouched('azure');
    setAzureDeployments((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  };
  const addAzureRow = () => { markTouched('azure'); setAzureDeployments((prev) => [...prev, emptyAzureRow()]); };
  const removeAzureRow = (id: string) => { markTouched('azure'); setAzureDeployments((prev) => prev.filter((r) => r.id !== id)); };

  // Per-tier provider + model
  const [t1, setT1] = useState<TierSel>({ provider: 'auto', model: '' });
  const [t2, setT2] = useState<TierSel>({ provider: 'auto', model: '' });
  const [t3, setT3] = useState<TierSel>({ provider: 'auto', model: '' });

  // Budget
  const [maxCost, setMaxCost] = useState('');
  const [bias, setBias] = useState<Bias>('balanced');
  const [dailyBudget, setDailyBudget] = useState('');
  const [sessionBudget, setSessionBudget] = useState('');
  const [maxTokens, setMaxTokens] = useState('');
  const [warnAt, setWarnAt] = useState('');

  // Advanced (1:1 with core config fields; see ADVANCED_DEFAULTS)
  const [adv, setAdv] = useState<AdvancedSettings>(ADVANCED_DEFAULTS);
  const setAdvField = <K extends keyof AdvancedSettings>(key: K, value: AdvancedSettings[K]) => {
    markTouched('advanced');
    setAdv((prev) => ({ ...prev, [key]: value }));
  };

  // Data (export/import)
  const { backendPort, authToken } = useAppSelector((s) => s.app);
  const [includeMemories, setIncludeMemories] = useState(true);
  const [dataStatus, setDataStatus] = useState('');

  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState('');

  // Real models discovered from the user's endpoints (Ollama tags +
  // OpenAI-compatible / llama.cpp /v1/models), used to populate the per-tier
  // pickers so a local model id never has to be typed by hand (and matches
  // exactly what the server reports, which is what routing needs).
  const [dynModels, setDynModels] = useState<Array<{ id: string; provider: string }>>([]);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [ocProbe, setOcProbe] = useState<{ status?: number; count?: number; error?: string } | undefined>();
  const [customTiers, setCustomTiers] = useState<Record<string, boolean>>({});

  // Apply a redacted config snapshot to the panel (the keys themselves are never
  // sent back — only which providers already have one).
  const applyConfig = (cfg: {
    models?: Record<string, string>;
    budget?: { maxCostPerRun?: number; autoBias?: string; dailyBudgetUsd?: number; sessionBudgetUsd?: number; maxTokensPerRun?: number; warnAtPct?: number };
    providersWithKey?: string[];
    endpoints?: Record<string, string>;
    azureDeployments?: Array<{ label?: string; baseUrl?: string; deploymentName?: string; apiVersion?: string; hasKey: boolean }>;
    webSearch?: { searxngUrl?: string; hasBraveKey: boolean; hasTavilyKey: boolean };
    proxy?: { url?: string; username?: string; hasPassword: boolean; noProxy?: string; fromEnv: string };
    advanced?: Record<string, unknown>;
  }) => {
    if (cfg.models && canHydrate('models', touchedSections.current)) {
      hydratedSections.current.add('models');
      setT1(parseOverride(cfg.models.t1));
      setT2(parseOverride(cfg.models.t2));
      setT3(parseOverride(cfg.models.t3));
    }
    // A section that is PRESENT is authoritative for every field in it,
    // including the ones that are unset. Applying only the values that happened
    // to be numbers made this a merge: a budget cap cleared elsewhere stayed in
    // the form, and the next unrelated Save wrote it straight back.
    if (cfg.budget && canHydrate('budget', touchedSections.current)) {
      hydratedSections.current.add('budget');
      setMaxCost(numberFieldFromSnapshot(cfg.budget.maxCostPerRun));
      setBias(cfg.budget.autoBias === 'quality' || cfg.budget.autoBias === 'cost' ? cfg.budget.autoBias : 'balanced');
      setDailyBudget(numberFieldFromSnapshot(cfg.budget.dailyBudgetUsd));
      setSessionBudget(numberFieldFromSnapshot(cfg.budget.sessionBudgetUsd));
      setMaxTokens(numberFieldFromSnapshot(cfg.budget.maxTokensPerRun));
      setWarnAt(numberFieldFromSnapshot(cfg.budget.warnAtPct));
    }
    // Read-only status, so no dirty rule applies.
    if (cfg.providersWithKey) setProvidersWithKey(cfg.providersWithKey);
    // ONLY when the snapshot actually carries endpoints. Two different
    // payloads reach this function — the IPC `getSettings` reply, which is
    // complete, and the socket's `config:current`, which is partial. Blanking
    // the fields from a payload that simply omits them turns a reconnect into
    // an endpoint clear on the next save, and an explicit clear now retires the
    // credential paired with that host: a rotated gateway key typed after a
    // reconnect would have been written to the provider's public API.
    if (cfg.endpoints) {
      hydratedSections.current.add('endpoints');
      // FUNCTIONAL updates, so `current` is what React holds now rather than
      // what this callback captured when it was registered. Both hydration
      // paths are async — `getSettings()` resolves through a mount-time closure
      // and the socket listener lives as long as its socket — so reading the
      // values from the enclosing render wrote back a stale empty string and
      // erased an edit the dirty flag had correctly protected.
      const fromSnapshot = (type: string) => (current: string) =>
        endpointAfterSnapshot(current, cfg.endpoints?.[type], touchedEndpoints.current.has(type));
      setAnthropicUrl(fromSnapshot('anthropic'));
      setOpenaiUrl(fromSnapshot('openai'));
      setGeminiUrl(fromSnapshot('gemini'));
      setOcUrl(fromSnapshot('openai-compatible'));
      setOllamaUrl(fromSnapshot('ollama'));
    }
    if (cfg.webSearch && canHydrate('webSearch', touchedSections.current)) {
      hydratedSections.current.add('webSearch');
      // Replaced, not merged: a SearXNG URL removed elsewhere would otherwise
      // survive in the form and be recreated by the next save.
      setSearxngUrl(fieldFromSnapshot(cfg.webSearch.searxngUrl, ''));
      setSearchKeysSet({ brave: cfg.webSearch.hasBraveKey, tavily: cfg.webSearch.hasTavilyKey });
    }
    if (cfg.proxy && canHydrate('proxy', touchedSections.current)) {
      hydratedSections.current.add('proxy');
      setProxyUrl(fieldFromSnapshot(cfg.proxy.url, ''));
      setProxyUser(fieldFromSnapshot(cfg.proxy.username, ''));
      setProxyPass('');
      setProxyHasPass(cfg.proxy.hasPassword);
      setNoProxy(fieldFromSnapshot(cfg.proxy.noProxy, ''));
      setProxyFromEnv(cfg.proxy.fromEnv ?? '');
    }
    if (cfg.azureDeployments && canHydrate('azure', touchedSections.current)) {
      hydratedSections.current.add('azure');
      setAzureDeployments(cfg.azureDeployments.map((d) => ({
        id: crypto.randomUUID(),
        label: d.label ?? '',
        baseUrl: d.baseUrl ?? '',
        apiKey: '', // never sent back — blank + hasKey means "leave blank to keep"
        deploymentName: d.deploymentName ?? '',
        apiVersion: d.apiVersion ?? '',
        hasKey: d.hasKey,
      })));
    }
    if (cfg.advanced && typeof cfg.advanced === 'object' && canHydrate('advanced', touchedSections.current)) {
      hydratedSections.current.add('advanced');
      setAdv((prev) => {
        const next = { ...prev };
        for (const key of Object.keys(ADVANCED_DEFAULTS) as Array<keyof AdvancedSettings>) {
          const v = cfg.advanced![key];
          // An unset knob falls back to its DEFAULT rather than keeping
          // whatever the form last held. Skipping it made this a merge, so a
          // value reset elsewhere came back from renderer state on the next
          // save.
          (next as Record<string, unknown>)[key] = fieldFromSnapshot(v, ADVANCED_DEFAULTS[key]);
        }
        return next;
      });
    }
  };

  // Pre-load via the Electron IPC bridge first — this works even when the
  // Socket.IO backend never started, so the panel always reflects reality.
  /** Which reading of the settings counts: one begun before a pull must not come after it with the old ones. */
  const reading = useRef(0);
  const readSaved = () => {
    const mine = ++reading.current;
    return window.cascade?.getSettings?.().then((cfg) => { if (mine === reading.current) applyConfig(cfg); }).catch(() => { /* no backend yet */ });
  };
  useEffect(() => { void readSaved(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // Settings came from the account: what the forms hold is the old ones, which a save must not write over them.
  // Nor what was typed into them and not saved: a section is saved whole, with the old values beside it.
  // Keys are never read back, so one that was typed would stay, and be saved over the one just brought here.
  const broughtHere = () => {
    for (const forget of [setAnthropicKey, setOpenaiKey, setGeminiKey, setOcKey, setBraveKey, setTavilyKey, setProxyPass]) forget('');
    setTouched(false);
    commitSections();
    hydratedSections.current.clear();
    void readSaved();
    void fetchModels();
  };

  // Pull the user's REAL available models from their configured endpoints. This
  // runs a fresh discovery over the saved config (no backend restart needed), so
  // an OpenAI-compatible / Ollama endpoint's models appear as soon as it's saved.
  const fetchModels = async () => {
    if (!window.cascade?.listModels) return;
    setModelsLoading(true);
    try { const res = await window.cascade.listModels(); setDynModels(res?.models ?? []); setOcProbe(res?.ocProbe); }
    catch { setDynModels([]); setOcProbe(undefined); }
    finally { setModelsLoading(false); }
  };
  useEffect(() => { fetchModels(); }, []);
  // The model lists follow the ChatGPT account: a sign-in, sign-out or switch fetches them again.
  useEffect(() => refreshOnPlanChange(window.cascade?.chatgpt, () => { void fetchModels(); }), []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => window.cascade?.copilot?.onChanged((v) => { if (!v.connecting) void fetchModels(); }), []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => window.cascade?.openrouter?.onChanged((v) => { if (!v.connecting) void fetchModels(); }), []); // eslint-disable-line react-hooks/exhaustive-deps

  // Also listen to the live backend snapshot when a socket is connected.
  useEffect(() => {
    if (!socket) return;
    const onCurrent = (cfg: {
      models?: Record<string, string>;
      budget?: { maxCostPerRun?: number; autoBias?: Bias };
      providersWithKey?: string[];
    }) => applyConfig(cfg);
    socket.on('config:current', onCurrent);
    socket.emit('config:get');
    return () => { socket.off('config:current', onCurrent); };
  }, [socket]);

  // Close on Escape
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') dispatch(setShowSettings(false)); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [dispatch]);

  const save = async () => {
    setSaveError('');
    // Each section is included only if this panel can actually speak for it —
    // it has loaded, or the user has edited it. A mount-time default is not a
    // statement, and every field here is applied as authoritative by the
    // writer, so sending one prematurely DELETES what is configured: `models:
    // auto` clears every tier pin, `azureDeployments: []` clears every row, a
    // blank SearXNG URL clears the URL, and the advanced defaults overwrite the
    // lot — including `planApproval`, whose form default differs from the
    // schema's, so a no-op Save turned plan approval on.
    const speaks = (section: SettingsSection): boolean => canSerialize(section, sectionState());
    const payload = {
      // Keys are not a hydrated section: they are write-only, never sent back,
      // and a blank one already means "keep the existing key".
      keys: { anthropic: anthropicKey || undefined, openai: openaiKey || undefined, gemini: geminiKey || undefined, 'openai-compatible': ocKey || undefined },
      ...(speaks('models') ? {
        models: { t1: composeOverride(t1), t2: composeOverride(t2), t3: composeOverride(t3) },
      } : {}),
      ...(speaks('budget') ? {
        budget: {
          maxCostPerRun: maxCost ? parseFloat(maxCost) : undefined,
          autoBias: bias,
          dailyBudgetUsd: dailyBudget ? parseFloat(dailyBudget) : undefined,
          sessionBudgetUsd: sessionBudget ? parseFloat(sessionBudget) : undefined,
          maxTokensPerRun: maxTokens ? parseInt(maxTokens, 10) : undefined,
          warnAtPct: warnAt ? parseFloat(warnAt) : undefined,
        },
      } : {}),
      // Per PROVIDER rather than per section: one gateway typed early is the
      // user's statement about that provider and nothing else.
      endpoints: addressableEndpoints(
        [
          ['anthropic', anthropicUrl], ['openai', openaiUrl], ['gemini', geminiUrl],
          ['openai-compatible', ocUrl], ['ollama', ollamaUrl],
        ],
        { hydrated: hydratedSections.current.has('endpoints'), touched: touchedEndpoints.current },
      ),
      ...(speaks('webSearch') ? {
        webSearch: { searxngUrl: searxngUrl.trim(), braveApiKey: braveKey || undefined, tavilyApiKey: tavilyKey || undefined },
      } : {}),
      ...(speaks('proxy') ? {
        proxy: { url: proxyUrl.trim(), username: proxyUser.trim(), password: proxyPass || undefined, noProxy: noProxy.trim() },
      } : {}),
      ...(speaks('azure') ? {
        azureDeployments: azureDeployments
          .filter((d) => d.label.trim() || d.baseUrl.trim() || d.apiKey.trim() || d.deploymentName.trim())
          .map((d) => ({
            label: d.label.trim() || undefined,
            apiKey: d.apiKey.trim() || undefined,
            baseUrl: d.baseUrl.trim() || undefined,
            deploymentName: d.deploymentName.trim() || undefined,
            apiVersion: d.apiVersion.trim() || undefined,
          })),
      } : {}),
      ...(speaks('advanced') ? { advanced: { ...adv } } : {}),
    };

    // Primary path: persist via the Electron IPC bridge. This works even when the
    // Socket.IO backend never started — the old code emitted only on the socket
    // and silently did nothing when it was null (the "can't save keys" bug).
    let persisted = false;
    try {
      if (window.cascade?.updateSettings) {
        const res = await window.cascade.updateSettings(payload);
        if (res?.ok) {
          persisted = true;
          commitSections();
          applyConfig(res);
          // A save can succeed for models and budget while DECLINING to store a
          // key whose host it could not determine. That must not read as "✓
          // Saved" — it is the one case where the user has to act.
          if (res.error) { setSaveError(res.error); return; }
        } else if (res?.error && res.error !== 'backend-unavailable') setSaveError(res.error);
      }
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err));
    }

    // Also notify the live backend (when connected) so the running session picks
    // up the new keys/models immediately, with no restart.
    //
    // AWAITED, because the backend can decline to store a key whose host it
    // cannot determine. Emitting and moving on reported success and cleared the
    // input over a value that was never saved — which is the standalone
    // `cascade dashboard` path in full, and the desktop's whenever the IPC
    // bridge is unavailable. The timeout keeps an older backend, which sends no
    // acknowledgement at all, from hanging the save.
    if (socket?.connected) {
      // `null` means NO acknowledgement — a disconnect mid-flight, a handler
      // that threw, or a backend too old to reply. That is NOT the same as
      // `{ refused: [] }`, and collapsing the two reported a successful save
      // and cleared the typed keys over a socket that had confirmed nothing.
      const ack = await new Promise<{ refused?: Array<{ message: string }>; snapshot?: unknown; error?: string } | null>((resolve) => {
        const timer = setTimeout(() => resolve(null), 3000);
        socket.emit('config:update', payload, (result: { refused?: Array<{ message: string }>; snapshot?: unknown; error?: string }) => {
          clearTimeout(timer);
          resolve(result ?? {});
        });
      });

      if (ack === null) {
        // With no IPC bridge this was the only writer, so nothing is known to
        // have been stored — say so and keep what the user typed. With one, the
        // config IS saved and only the live sync failed, which costs a restart
        // rather than the settings.
        if (!persisted) {
          setSaveError('The backend did not confirm the save. Check that Cascade is still running and try again.');
          return;
        }
        setSaveError('Saved, but the running session did not pick it up — restart Cascade to apply it live.');
        return;
      }

      persisted = true;
      // The disk write is what makes an acknowledgement mean "saved". Without
      // this, a read-only config path produced a mutated live object, a failed
      // write, a cheerful ACK, and settings that vanished at the next restart.
      if (ack.error) {
        setSaveError(ack.error);
        return;
      }
      if (ack.refused?.length) {
        setSaveError(ack.refused.map((r) => r.message).join(' '));
        return;
      }
      // Re-hydrate from what was actually stored, not from what we sent.
      commitSections();
      if (ack.snapshot) applyConfig(ack.snapshot as Parameters<typeof applyConfig>[0]);
    }

    void fetchModels(); // re-discover endpoint models after saving (no restart)

    if (!persisted) {
      setSaveError('Could not save — the Cascade backend is unavailable. Try restarting the app.');
      return;
    }

    // Keys are now stored; clear the inputs so placeholders show "key set".
    setAnthropicKey(''); setOpenaiKey(''); setGeminiKey(''); setOcKey('');
    setSaved(true);
    setTouched(false);
    setTimeout(() => setSaved(false), 2000);
  };

  return (
    // A click beside it closes it, but never over something that was typed: a key is not quickly had again.
    <div className="cx-over" onMouseDown={(e) => { if (e.target === e.currentTarget && !touched) dispatch(setShowSettings(false)); }}>
      <div className="cx-settings" role="dialog" aria-modal="true" aria-label="Settings" onInput={() => setTouched(true)}>
        <nav aria-label="Settings">
          <h1>Settings</h1>
          {SECTIONS.map(({ id, label, icon: Icon }) => (
            <button key={id} type="button" className="cx-row" aria-current={tab === id ? 'page' : undefined} onClick={() => setTab(id)}><Icon size={16} /> {label}</button>
          ))}
        </nav>
        <div className="cx-settings-head">
          <h2>{SECTIONS.find((x) => x.id === tab)?.label}</h2>
          <button type="button" className="cx-icon" aria-label="Close" title="Close (Esc)" onClick={() => dispatch(setShowSettings(false))}><X size={16} /></button>
        </div>

        {/* It scrolls; what is around it, the way to save above all, stays in sight. */}
        <div className="cx-settings-body" key={tab}>
          {tab === 'keys' && (
            <>
              <p style={{ fontSize: 12.5, color: 'var(--text-muted)', margin: 0 }}>
                Keys are stored in your local Cascade config and never sent to any server other than the model provider.
              </p>
              <ChatGptPlanSection />
              <CopilotPlanSection />
              <OpenRouterSection />
              {[
                { id: 'anthropic', label: 'Anthropic', val: anthropicKey, set: setAnthropicKey, placeholder: 'sk-ant-…', url: anthropicUrl, setUrl: touchEndpoint('anthropic', setAnthropicUrl) },
                { id: 'openai', label: 'OpenAI', val: openaiKey, set: setOpenaiKey, placeholder: 'sk-…', url: openaiUrl, setUrl: touchEndpoint('openai', setOpenaiUrl) },
                { id: 'gemini', label: 'Google', val: geminiKey, set: setGeminiKey, placeholder: 'AIza…', url: geminiUrl, setUrl: touchEndpoint('gemini', setGeminiUrl) },
              ].map(({ id, label, val, set, placeholder, url, setUrl }) => (
                <div key={label}>
                  <label style={{ fontSize: 12.5, color: 'var(--text-muted)', display: 'block', marginBottom: 4 }}>
                    {label}
                    {providersWithKey.includes(id) && (
                      <span style={{ color: 'var(--success)', marginLeft: 6 }}>• key set</span>
                    )}
                  </label>
                  <input type="password" value={val} onChange={(e) => set(e.target.value)}
                    placeholder={providersWithKey.includes(id) ? '•••••••• (leave blank to keep)' : placeholder}
                    style={{ width: '100%', background: 'var(--bg-raised)', border: '1px solid var(--border)', borderRadius: 6, color: 'var(--text)', padding: '7px 10px', fontSize: 13, outline: 'none', boxSizing: 'border-box' }} />
                  <input type="text" value={url} onChange={(e) => setUrl(e.target.value)}
                    placeholder={`Gateway URL — blank for ${label}'s own API`}
                    style={{ width: '100%', marginTop: 4, background: 'var(--bg-raised)', border: '1px solid var(--border)', borderRadius: 6, color: 'var(--text-muted)', padding: '6px 10px', fontSize: 12.5, fontFamily: 'var(--font-mono)', outline: 'none', boxSizing: 'border-box' }} />
                  {!providersWithKey.includes(id) && <KeyHelp provider={id} name={label} apiKey={val} />}
                </div>
              ))}
              <div style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 10, display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ display: 'flex', alignItems: 'center' }}>
                  <label style={{ fontSize: 12.5, color: 'var(--text-muted)', flex: 1 }}>
                    Azure OpenAI — each deployment is its own resource/endpoint
                  </label>
                  <button onClick={addAzureRow} type="button" style={{
                    background: 'none', border: '1px solid var(--border)', borderRadius: 5, cursor: 'pointer',
                    color: 'var(--text-muted)', fontSize: 12.5, padding: '3px 8px',
                  }}>+ Add deployment</button>
                </div>
                {azureDeployments.length === 0 && (
                  <p style={{ fontSize: 12.5, color: 'var(--text-dim)', margin: 0 }}>No Azure deployments configured yet.</p>
                )}
                {azureDeployments.map((row, i) => (
                  <div key={row.id} style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: 8, background: 'var(--bg-raised)', borderRadius: 6 }}>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                      <input type="text" value={row.label} onChange={(e) => updateAzureRow(row.id, { label: e.target.value })}
                        placeholder={`Label (e.g. prod-${i + 1})`}
                        style={{ flex: 1, background: 'var(--bg-overlay)', border: '1px solid var(--border)', borderRadius: 5, color: 'var(--text)', padding: '6px 8px', fontSize: 12.5, outline: 'none', boxSizing: 'border-box' }} />
                      <button onClick={() => removeAzureRow(row.id)} title="Remove this deployment" type="button" style={{
                        background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-dim)', fontSize: 15, lineHeight: 1, padding: '0 4px',
                      }}>×</button>
                    </div>
                    <input type="text" value={row.baseUrl} onChange={(e) => updateAzureRow(row.id, { baseUrl: e.target.value })}
                      placeholder="https://your-resource.openai.azure.com"
                      style={{ width: '100%', background: 'var(--bg-overlay)', border: '1px solid var(--border)', borderRadius: 5, color: 'var(--text)', padding: '6px 8px', fontSize: 12.5, outline: 'none', boxSizing: 'border-box' }} />
                    <div style={{ display: 'flex', gap: 8 }}>
                      <input type="password" value={row.apiKey} onChange={(e) => updateAzureRow(row.id, { apiKey: e.target.value })}
                        placeholder={row.hasKey ? '•••••••• (leave blank to keep)' : 'API Key'}
                        style={{ flex: 1, background: 'var(--bg-overlay)', border: '1px solid var(--border)', borderRadius: 5, color: 'var(--text)', padding: '6px 8px', fontSize: 12.5, outline: 'none', boxSizing: 'border-box' }} />
                      <input type="text" value={row.deploymentName} onChange={(e) => updateAzureRow(row.id, { deploymentName: e.target.value })}
                        placeholder="Deployment name"
                        style={{ flex: 1, background: 'var(--bg-overlay)', border: '1px solid var(--border)', borderRadius: 5, color: 'var(--text)', padding: '6px 8px', fontSize: 12.5, outline: 'none', boxSizing: 'border-box' }} />
                    </div>
                    <input type="text" value={row.apiVersion} onChange={(e) => updateAzureRow(row.id, { apiVersion: e.target.value })}
                      placeholder="API version (default 2024-08-01-preview)"
                      style={{ width: '100%', background: 'var(--bg-overlay)', border: '1px solid var(--border)', borderRadius: 5, color: 'var(--text)', padding: '6px 8px', fontSize: 12.5, outline: 'none', boxSizing: 'border-box' }} />
                  </div>
                ))}
              </div>
              <div>
                <label style={{ fontSize: 12.5, color: 'var(--text-muted)', display: 'block', marginBottom: 4 }}>
                  OpenAI-Compatible (vLLM / llama.cpp / LM Studio …)
                  {providersWithKey.includes('openai-compatible') && (<span style={{ color: 'var(--success)', marginLeft: 6 }}>• key set</span>)}
                </label>
                <input type="password" value={ocKey} onChange={(e) => setOcKey(e.target.value)}
                  placeholder={providersWithKey.includes('openai-compatible') ? '•••••••• (leave blank to keep)' : 'API key (optional for local servers)'}
                  style={{ width: '100%', background: 'var(--bg-raised)', border: '1px solid var(--border)', borderRadius: 6, color: 'var(--text)', padding: '7px 10px', fontSize: 13, outline: 'none', boxSizing: 'border-box' }} />
                <input type="text" value={ocUrl} onChange={(e) => touchEndpoint('openai-compatible', setOcUrl)(e.target.value)}
                  placeholder="Base URL — e.g. http://localhost:8000/v1"
                  style={{ width: '100%', marginTop: 6, background: 'var(--bg-raised)', border: '1px solid var(--border)', borderRadius: 6, color: 'var(--text)', padding: '7px 10px', fontSize: 13, outline: 'none', boxSizing: 'border-box' }} />
              </div>
              <div>
                <label style={{ fontSize: 12.5, color: 'var(--text-muted)', display: 'block', marginBottom: 4 }}>Ollama endpoint</label>
                <input type="text" value={ollamaUrl} onChange={(e) => touchEndpoint('ollama', setOllamaUrl)(e.target.value)}
                  placeholder="http://localhost:11434"
                  style={{ width: '100%', background: 'var(--bg-raised)', border: '1px solid var(--border)', borderRadius: 6, color: 'var(--text)', padding: '7px 10px', fontSize: 13, outline: 'none', boxSizing: 'border-box' }} />
              </div>
              <div style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
                <label style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>
                  Web search works without any of these: the <code>web_search</code> tool searches the Open Web, several free
                  sources at once (DuckDuckGo, Wikipedia, and Stack Overflow, GitHub, arXiv and others when a question is theirs),
                  with no key. A backend below gives fuller, steadier results, and the Open Web stays the fallback if it fails.
                </label>
                <span aria-live="polite" style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>
                  Now using:{' '}
                  <b style={{ color: 'var(--text)' }}>
                    {searxngUrl.trim() ? 'SearXNG' : braveKey.trim() || searchKeysSet.brave ? 'Brave Search' : tavilyKey.trim() || searchKeysSet.tavily ? 'Tavily' : 'Free: Open Web (DuckDuckGo, Wikipedia and more), no key needed'}
                  </b>
                </span>
                <input type="text" value={searxngUrl} onChange={(e) => edits('webSearch', setSearxngUrl)(e.target.value)}
                  placeholder="SearXNG URL (self-hosted) — e.g. https://searx.example.com"
                  style={{ width: '100%', background: 'var(--bg-overlay)', border: '1px solid var(--border)', borderRadius: 5, color: 'var(--text)', padding: '6px 8px', fontSize: 12.5, outline: 'none', boxSizing: 'border-box' }} />
                <div style={{ display: 'flex', gap: 8 }}>
                  <input type="password" value={braveKey} onChange={(e) => edits('webSearch', setBraveKey)(e.target.value)}
                    placeholder={searchKeysSet.brave ? 'Brave key •••• (blank to keep)' : 'Brave Search API key'}
                    style={{ flex: 1, background: 'var(--bg-overlay)', border: '1px solid var(--border)', borderRadius: 5, color: 'var(--text)', padding: '6px 8px', fontSize: 12.5, outline: 'none', boxSizing: 'border-box' }} />
                  <input type="password" value={tavilyKey} onChange={(e) => edits('webSearch', setTavilyKey)(e.target.value)}
                    placeholder={searchKeysSet.tavily ? 'Tavily key •••• (blank to keep)' : 'Tavily API key'}
                    style={{ flex: 1, background: 'var(--bg-overlay)', border: '1px solid var(--border)', borderRadius: 5, color: 'var(--text)', padding: '6px 8px', fontSize: 12.5, outline: 'none', boxSizing: 'border-box' }} />
                </div>
              </div>
              <div style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
                <label style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>
                  <b style={{ color: 'var(--text)' }}>Proxy.</b> Behind a company proxy? Put its address here and Cascade sends everything through
                  it: model providers, web search and web fetch, and the browser. Leave it empty to use the <code>HTTPS_PROXY</code> /
                  {' '}<code>HTTP_PROXY</code> / <code>NO_PROXY</code> variables set outside Cascade. Models on this computer (localhost, such as
                  Ollama or LM Studio) never go through it.
                </label>
                <span aria-live="polite" style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>
                  Now using:{' '}
                  <b style={{ color: 'var(--text)' }}>
                    {proxyUrl.trim() ? 'the address below' : proxyFromEnv ? `the environment (${proxyFromEnv})` : 'no proxy'}
                  </b>
                </span>
                <input type="text" value={proxyUrl} onChange={(e) => edits('proxy', setProxyUrl)(e.target.value)}
                  placeholder="Proxy address — e.g. http://proxy.example.com:3128"
                  style={{ width: '100%', background: 'var(--bg-overlay)', border: '1px solid var(--border)', borderRadius: 5, color: 'var(--text)', padding: '6px 8px', fontSize: 12.5, outline: 'none', boxSizing: 'border-box' }} />
                <div style={{ display: 'flex', gap: 8 }}>
                  <input type="text" value={proxyUser} onChange={(e) => edits('proxy', setProxyUser)(e.target.value)}
                    placeholder="User name (if it asks)" autoComplete="off"
                    style={{ flex: 1, background: 'var(--bg-overlay)', border: '1px solid var(--border)', borderRadius: 5, color: 'var(--text)', padding: '6px 8px', fontSize: 12.5, outline: 'none', boxSizing: 'border-box' }} />
                  <input type="password" value={proxyPass} onChange={(e) => edits('proxy', setProxyPass)(e.target.value)}
                    placeholder={proxyHasPass ? 'Password •••• (blank to keep)' : 'Password'} autoComplete="new-password"
                    style={{ flex: 1, background: 'var(--bg-overlay)', border: '1px solid var(--border)', borderRadius: 5, color: 'var(--text)', padding: '6px 8px', fontSize: 12.5, outline: 'none', boxSizing: 'border-box' }} />
                </div>
                <input type="text" value={noProxy} onChange={(e) => edits('proxy', setNoProxy)(e.target.value)}
                  placeholder="No-proxy list — e.g. internal.example.com, 10.0.0.0/8"
                  style={{ width: '100%', background: 'var(--bg-overlay)', border: '1px solid var(--border)', borderRadius: 5, color: 'var(--text)', padding: '6px 8px', fontSize: 12.5, outline: 'none', boxSizing: 'border-box' }} />
              </div>
            </>
          )}

          {tab === 'models' && (
            <>
              <p style={{ fontSize: 12.5, color: 'var(--text-muted)', margin: 0 }}>
                Choose a provider and model per tier. <code>Auto</code> lets Cascade pick the best model dynamically.
              </p>
              {([['T1 (Planner)', t1, edits('models', setT1)], ['T2 (Manager)', t2, edits('models', setT2)], ['T3 (Worker)', t3, edits('models', setT3)]] as const).map(([label, sel, setSel]) => {
                const def = TIER_PROVIDERS.find((p) => p.id === sel.provider) ?? TIER_PROVIDERS[0];
                return (
                  <div key={label}>
                    <label style={{ fontSize: 12.5, color: 'var(--text-muted)', display: 'block', marginBottom: 4 }}>{label}</label>
                    <div style={{ display: 'flex', gap: 8, minWidth: 0 }}>
                      <select value={sel.provider}
                        onChange={(e) => {
                          const next = TIER_PROVIDERS.find((p) => p.id === e.target.value)!;
                          setSel({ provider: next.id, model: next.models[0] ?? '' });
                          fetchModels();
                        }}
                        style={{ flex: 1, minWidth: 0, maxWidth: '100%', background: 'var(--bg-raised)', border: '1px solid var(--border)', borderRadius: 6, color: 'var(--text)', padding: '7px 10px', fontSize: 13, outline: 'none' }}>
                        {TIER_PROVIDERS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                      </select>
                      {sel.provider !== 'auto' && (() => {
                        const fieldStyle = { flex: 1, minWidth: 0, maxWidth: '100%', background: 'var(--bg-raised)', border: '1px solid var(--border)', borderRadius: 6, color: 'var(--text)', padding: '7px 10px', fontSize: 13, outline: 'none', boxSizing: 'border-box' as const };
                        const btnStyle = { flexShrink: 0, width: 32, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--bg-raised)', border: '1px solid var(--border)', borderRadius: 6, color: 'var(--text-muted)', cursor: 'pointer' };
                        // EVERY provider offers its live-discovered models (cloud
                        // catalogs, Azure deployments, local endpoint tags), with
                        // the curated list as fallback — previously only the
                        // free-text providers used discovery, so Google/Anthropic/
                        // OpenAI were stuck on a hardcoded set and Azure showed
                        // nothing at all.
                        const discovered = dynModels.filter((m) => m.provider === sel.provider).map((m) => m.provider === 'huggingface' ? m.id.replace(/^huggingface:/, '') : m.id);
                        const opts = Array.from(new Set([...discovered, ...def.models]));
                        const showInput = (customTiers[label] ?? false) || opts.length === 0;
                        return (
                          <div style={{ flex: 1, display: 'flex', gap: 6 }}>
                            {showInput ? (
                              <input value={sel.model} onChange={(e) => setSel({ ...sel, model: e.target.value })}
                                placeholder={modelsLoading ? 'Loading from endpoint…'
                                  : sel.provider === 'azure' ? 'deployment name (add deployments in Providers)'
                                  : 'model id (endpoint unreachable?)'}
                                style={fieldStyle} />
                            ) : (
                              <select value={opts.includes(sel.model) ? sel.model : '__custom__'}
                                onChange={(e) => { if (e.target.value === '__custom__') setCustomTiers((c) => ({ ...c, [label]: true })); else setSel({ ...sel, model: e.target.value }); }}
                                style={fieldStyle}>
                                {sel.model && !opts.includes(sel.model) && <option value={sel.model}>{sel.model}</option>}
                                {opts.map((m) => <option key={m} value={m}>{m}</option>)}
                                <option value="__custom__">Custom…</option>
                              </select>
                            )}
                            <button type="button" title="Refresh models from endpoint" onClick={fetchModels} style={btnStyle}>
                              <RefreshCw size={13} />
                            </button>
                            {showInput && opts.length > 0 && (
                              <button type="button" title="Pick from discovered list" onClick={() => setCustomTiers((c) => ({ ...c, [label]: false }))} style={btnStyle}>
                                <List size={13} />
                              </button>
                            )}
                          </div>
                        );
                      })()}
                    </div>
                    {def.freeText && sel.provider === 'openai-compatible' && !modelsLoading
                      && dynModels.filter((m) => m.provider === 'openai-compatible').length === 0
                      && ocProbe && (() => {
                        // A probe that got a 2xx with a real model count still falls through to
                        // here when the router's own discovery didn't pick up any models (e.g. a
                        // transient hiccup on an earlier check) — surface that instead of nothing,
                        // so a reachable-but-not-yet-listed endpoint is never silently unexplained.
                        const reason = ocProbe.error
                          ? `couldn't reach endpoint — ${ocProbe.error}`
                          : (ocProbe.status != null && (ocProbe.status < 200 || ocProbe.status >= 300))
                            ? `endpoint returned HTTP ${ocProbe.status}`
                            : ocProbe.count === 0
                              ? 'endpoint reachable, but it returned 0 models'
                              : `endpoint reachable${ocProbe.count && ocProbe.count > 0 ? ` (found ${ocProbe.count} model${ocProbe.count === 1 ? '' : 's'})` : ''} — click Refresh to reload`;
                        return reason ? (
                          <span style={{ fontSize: 11.5, color: 'var(--text-muted)', display: 'block', marginTop: 4 }}>
                            {reason}. Check the OpenAI-Compatible Base URL in the Providers tab.
                          </span>
                        ) : null;
                      })()}
                  </div>
                );
              })}
            </>
          )}

          {tab === 'connectors' && <ConnectionsPanel onKeys={() => setTab('keys')} onChanged={() => { void fetchModels(); }} />}
          {tab === 'cloudRuns' && <RelaySettingsPanel />}
          {tab === 'workspaces' && <WorkspaceSettingsPanel onPair={() => setTab('cloudRuns')} />}

          {tab === 'updates' && <UpdatesPanel />}
          {tab === 'account' && <AccountPanel onPulled={broughtHere} />}

          {tab === 'appearance' && (
            <>
              <p style={{ fontSize: 12.5, color: 'var(--text-muted)', margin: 0 }}>
                Choose how Cascade looks. <code>System</code> follows your OS light/dark setting automatically.
              </p>
              <label style={{ fontSize: 12.5, color: 'var(--text-muted)', display: 'block' }}>Theme</label>
              <div style={{ display: 'flex', gap: 8 }}>
                {([
                  { id: 'system', label: 'System', Icon: Monitor },
                  { id: 'light', label: 'Light', Icon: Sun },
                  { id: 'dark', label: 'Dark', Icon: Moon },
                  { id: 'midnight', label: 'Midnight', Icon: Sparkles },
                ] as { id: ThemePref; label: string; Icon: typeof Monitor }[]).map(({ id, label, Icon }) => {
                  const active = themePref === id;
                  return (
                    <button key={id} onClick={() => setThemePreference(dispatch, id)} style={{
                      flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6,
                      padding: '14px 10px', cursor: 'pointer',
                      background: active ? 'var(--accent-soft)' : 'var(--bg-raised)',
                      border: `1px solid ${active ? 'var(--accent)' : 'var(--border)'}`,
                      borderRadius: 'var(--radius-md)',
                      color: active ? 'var(--accent)' : 'var(--text-muted)',
                      fontSize: 13, fontWeight: active ? 600 : 400,
                      transition: 'all var(--dur) var(--ease)',
                    }}>
                      <Icon size={18} />
                      {label}
                    </button>
                  );
                })}
              </div>
            </>
          )}

          {tab === 'budget' && (
            <>
              <div className="cx-form">
                <p>The most that may be spent, in dollars. Empty is no limit. At 80% no new work is begun, and the rest pays for writing the answer from what is done.</p>
                <div>
                  {[
                    { label: 'For one run', val: maxCost, set: edits('budget', setMaxCost), step: '0.01' },
                    { label: 'For one chat', val: sessionBudget, set: edits('budget', setSessionBudget), step: '0.5' },
                    { label: 'For a day', val: dailyBudget, set: edits('budget', setDailyBudget), step: '0.5' },
                  ].map(({ label, val, set, step }) => (
                    <label key={label}>{label}<input type="number" min="0" step={step} value={val} placeholder="No limit" onChange={(e) => set(e.target.value)} /></label>
                  ))}
                </div>
                <p>These hold the work in this project. For the day, all that is spent on this computer counts, in every project and in the terminal, from midnight to midnight. A model whose price is not known can’t be counted. One on this computer, or a plan you pay for elsewhere, costs nothing here.</p>
                <div>
                  <label>Most tokens for one run<input type="number" min="0" step="1000" value={maxTokens} placeholder="200000" onChange={(e) => edits('budget', setMaxTokens)(e.target.value)} /></label>
                  <label>Warn at this part of a limit (%)<input type="number" min="0" step="5" value={warnAt} placeholder="80" onChange={(e) => edits('budget', setWarnAt)(e.target.value)} /></label>
                </div>
              </div>
              <div>
                <label style={{ fontSize: 12.5, color: 'var(--text-muted)', display: 'block', marginBottom: 8 }}>What matters more when a model is chosen</label>
                {(['balanced', 'quality', 'cost'] as Bias[]).map((b) => (
                  <label key={b} style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', marginBottom: 8, fontSize: 13 }}>
                    <input type="radio" name="bias" checked={bias === b} onChange={() => edits('budget', setBias)(b)} />
                    <span style={{ fontWeight: bias === b ? 600 : 400, color: bias === b ? 'var(--accent)' : 'var(--text)' }}>
                      {b.charAt(0).toUpperCase() + b.slice(1)}
                    </span>
                    <span style={{ color: 'var(--text-muted)', fontSize: 12.5 }}>
                      {b === 'balanced' ? 'Good results for the money' : b === 'quality' ? 'The best results, at a higher cost' : 'The cheapest one that can do it'}
                    </span>
                  </label>
                ))}
              </div>
            </>
          )}

          {tab === 'advanced' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <p style={{ fontSize: 12.5, color: 'var(--text-muted)', margin: 0 }}>
                Power knobs, written to the same project config the CLI uses. Hover a label for what it does.
              </p>
              <AdvGroup title="Commands">
                <AdvSelect label="Commands" hint={COMMANDS_HINT} value={adv.commands} options={[...COMMANDS_OPTIONS]} labels={COMMANDS_LABELS} onChange={(v) => setAdvField('commands', v as AdvancedSettings['commands'])} />
                <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', fontSize: 13 }}>
                  <span style={{ flex: 1 }}>Command summaries</span>
                  <input type="checkbox" checked={adv.commandSummaries === true} aria-describedby="summary-hint" onChange={(e) => setAdvField('commandSummaries', e.target.checked)} />
                </label>
                <p id="summary-hint" style={{ fontSize: 12.5, lineHeight: 1.5, color: 'var(--text-muted)', margin: 0 }}>
                  A separate agent explains risky shell and Git commands before you decide. The model provider may receive the command and charge for the extra call.
                </p>
              </AdvGroup>
              <AdvGroup title="Autonomy & approvals">
                <p style={{ fontSize: 12.5, lineHeight: 1.5, color: 'var(--text-muted)', margin: 0 }}>
                  To run one task without prompts, type it in chat and choose Options → Complete Autonomous. Your usual mode resumes afterwards.
                </p>
                <AdvSelect label="Autonomy" hint="auto = hands-off: plan gate and non-dangerous tools auto-approve; dangerous tools still ask" value={adv.autonomy} options={['manual', 'auto']} onChange={(v) => setAdvField('autonomy', v as AdvancedSettings['autonomy'])} />
                <AdvSelect label="Plan approval" hint="When to pause for the boardroom plan review before workers spawn" value={adv.planApproval} options={['never', 'complex', 'all', 'always']} onChange={(v) => setAdvField('planApproval', v as AdvancedSettings['planApproval'])} />
                <AdvNumber label="Approval timeout (s)" hint="Seconds to wait on a tool-approval decision before DENYING for safety" value={adv.approvalTimeoutMs / 1000} onChange={(n) => setAdvField('approvalTimeoutMs', Math.round(n * 1000))} />
              </AdvGroup>
              <AdvGroup title="Execution">
                <AdvSelect label="T3 execution" hint="Run workers within a wave in parallel or sequentially (auto = sequential on local models)" value={adv.t3Execution} options={['auto', 'parallel', 'sequential']} onChange={(v) => setAdvField('t3Execution', v as AdvancedSettings['t3Execution'])} />
                <AdvNumber label="Local concurrency" hint="Max concurrent local-model inferences (1 for a single GPU)" value={adv.localConcurrency} onChange={(n) => setAdvField('localConcurrency', Math.max(1, Math.round(n)))} />
                <AdvNumber label="Local timeout (s)" hint="Timeout for one local-model call" value={adv.localInferenceTimeoutMs / 1000} onChange={(n) => setAdvField('localInferenceTimeoutMs', Math.round(n * 1000))} />
                <AdvNumber label="Cloud timeout (s)" hint="Timeout for one cloud-model call made without streaming. Until a stall timeout is set, a value other than 120 also caps each streamed call in total" value={adv.cloudInferenceTimeoutMs / 1000} onChange={(n) => setAdvField('cloudInferenceTimeoutMs', Math.round(n * 1000))} />
                <AdvOptionalNumber label="Cloud stall timeout (s)" hint="How long a streaming cloud model may send nothing before the call counts as stalled (a streamed call is capped at 3x this). Leave empty for the default" value={adv.cloudStallTimeoutMs === null ? undefined : adv.cloudStallTimeoutMs / 1000} placeholder={String(effectiveStallSeconds(adv.cloudInferenceTimeoutMs))} onChange={(n) => setAdvField('cloudStallTimeoutMs', n === undefined ? null : Math.round(n * 1000))} />
                <AdvToggle label="Second look" hint="Another worker tries the finished work and puts right what does not hold. For programs and data; not at the Quick depth. Costs a few more minutes and cents" value={adv.secondLook} onChange={(v) => setAdvField('secondLook', v)} />
                <AdvToggle label="Reflection" hint="Self-critique pass revising a worker's output against the goal (extra calls)" value={adv.reflectionEnabled} onChange={(v) => setAdvField('reflectionEnabled', v)} />
              </AdvGroup>
              <AdvGroup title="Routing">
                <AdvToggle label="Cascade Auto" hint="Pick the best-value model per task from live benchmarks + pricing" value={adv.cascadeAuto} onChange={(v) => setAdvField('cascadeAuto', v)} />
                <AdvSelect label="Depth" hint={`How much of the organization each run uses. ${DEPTH_HINT}`} value={adv.forceTier} options={DEPTHS.map((d) => d.value)} labels={DEPTH_LABELS} onChange={(v) => setAdvField('forceTier', v as AdvancedSettings['forceTier'])} />
                <AdvToggle label="Live benchmarks" hint="Refresh public benchmark scores + prices from the network" value={adv.benchmarksLive} onChange={(v) => setAdvField('benchmarksLive', v)} />
              </AdvGroup>
              <AdvGroup title="Sandbox & knowledge">
                <AdvSelect label="Dynamic-tool sandbox" hint="Every choice confines agent-written tools. wasm = WebAssembly sandbox (always available); isolate = hard V8 isolate where installed, else wasm; auto = isolate when available" value={adv.dynamicToolSandbox} options={['auto', 'wasm', 'isolate']} onChange={(v) => setAdvField('dynamicToolSandbox', v as AdvancedSettings['dynamicToolSandbox'])} />
                <AdvToggle label="Facts extraction" hint="Distill worker outputs into the queryable project knowledge graph" value={adv.factsExtraction} onChange={(v) => setAdvField('factsExtraction', v)} />
                <AdvToggle label="Remember sessions" hint="Opt-in: after a run, distill the whole conversation into durable project knowledge (undoable from Insights → Knowledge). Off by default." value={adv.rememberSessions} onChange={(v) => setAdvField('rememberSessions', v)} />
                <AdvToggle label="Agent browser control" hint="Let a run click, type and submit in the built-in browser — the session you are signed into, not a throwaway one. Every run still asks first, and the Browser tab has a Stop control while it acts. Off by default." value={adv.agentBrowserControl} onChange={(v) => setAdvField('agentBrowserControl', v)} />
                <AdvToggle label="Tool creation" hint="Let workers generate new tools at runtime when none fits" value={adv.enableToolCreation} onChange={(v) => setAdvField('enableToolCreation', v)} />
                <AdvToggle label="Persist dynamic tools" hint="Reload created tools next run (always as untrusted)" value={adv.persistDynamicTools} onChange={(v) => setAdvField('persistDynamicTools', v)} />
              </AdvGroup>
              <AdvGroup title="Telemetry">
                <AdvToggle label="Telemetry" hint="Anonymous usage analytics (off by default)" value={adv.telemetryEnabled} onChange={(v) => setAdvField('telemetryEnabled', v)} />
              </AdvGroup>
            </div>
          )}

          {tab === 'data' && (
            <>
              <p style={{ fontSize: 12.5, color: 'var(--text-muted)', margin: 0, lineHeight: 1.5 }}>
                Export your chats — optionally with memories (the project knowledge the AI has learned, plus your identities) — as a portable JSON bundle.
                Bundles are <b>plaintext</b> (knowledge is decrypted for portability); treat the file like private data. API keys are never included.
                Importing never overwrites: chats come in as new sessions, newer facts win, existing identities are kept.
              </p>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, cursor: 'pointer' }}>
                <input type="checkbox" checked={includeMemories} onChange={(e) => setIncludeMemories(e.target.checked)} />
                Include memories (knowledge graph + identities)
              </label>
              <div style={{ display: 'flex', gap: 8 }}>
                <button onClick={async () => {
                  setDataStatus('Exporting…');
                  try {
                    const res = await fetch(`http://localhost:${backendPort}/api/export?sessions=all${includeMemories ? '&memories=1' : ''}`, {
                      headers: { Authorization: `Bearer ${authToken}` },
                    });
                    if (!res.ok) throw new Error(`export failed (HTTP ${res.status})`);
                    const bundle = await res.text();
                    const name = `cascade-export-${new Date().toISOString().slice(0, 10)}.json`;
                    const saveRes = await window.cascade?.saveJson?.(name, bundle);
                    setDataStatus(saveRes?.ok ? `Exported to ${saveRes.path}` : saveRes?.canceled ? '' : `Save failed: ${saveRes?.error ?? 'unknown'}`);
                  } catch (err) {
                    setDataStatus(err instanceof Error ? err.message : String(err));
                  }
                }} style={{ flex: 1, background: 'var(--bg-raised)', border: '1px solid var(--border)', borderRadius: 6, color: 'var(--text)', padding: '9px 12px', fontSize: 13, cursor: 'pointer', fontWeight: 600 }}>
                  Export all chats…
                </button>
                <button onClick={async () => {
                  setDataStatus('');
                  try {
                    const open = await window.cascade?.openJson?.();
                    if (!open?.ok || !open.content) { if (!open?.canceled) setDataStatus(open?.error ?? 'Could not read the file.'); return; }
                    setDataStatus('Importing…');
                    const res = await fetch(`http://localhost:${backendPort}/api/import`, {
                      method: 'POST',
                      headers: { Authorization: `Bearer ${authToken}`, 'Content-Type': 'application/json' },
                      body: open.content,
                    });
                    const out = await res.json() as { ok?: boolean; error?: string; imported?: { sessions: number; facts: number; logEntries: number; identities: number } };
                    if (!res.ok || !out.ok) throw new Error(out.error ?? `import failed (HTTP ${res.status})`);
                    const i = out.imported!;
                    setDataStatus(`Imported ${i.sessions} chat${i.sessions === 1 ? '' : 's'}${i.facts || i.logEntries ? `, ${i.facts} facts, ${i.logEntries} log entries` : ''}${i.identities ? `, ${i.identities} identities` : ''}.`);
                  } catch (err) {
                    setDataStatus(err instanceof Error ? err.message : String(err));
                  }
                }} style={{ flex: 1, background: 'var(--bg-raised)', border: '1px solid var(--border)', borderRadius: 6, color: 'var(--text)', padding: '9px 12px', fontSize: 13, cursor: 'pointer', fontWeight: 600 }}>
                  Import…
                </button>
              </div>
              {dataStatus && <p style={{ fontSize: 12.5, color: 'var(--text-muted)', margin: 0, wordBreak: 'break-all' }}>{dataStatus}</p>}

              <SpeechModelRow />
              <ReadAloudRow />

              <div style={{ borderTop: '1px solid var(--border)', marginTop: 4, paddingTop: 12 }}>
                <p style={{ fontSize: 12.5, color: 'var(--text-muted)', margin: '0 0 8px', lineHeight: 1.5 }}>
                  Permanently delete <b>every</b> chat session and its messages from this machine. Project knowledge
                  (facts) and settings are kept — clear those from the Insights → Knowledge tab. This can’t be undone;
                  export first if you want a copy.
                </p>
                <button onClick={async () => {
                  if (!window.confirm('Delete ALL chat sessions on this machine? This cannot be undone.')) return;
                  setDataStatus('Deleting all sessions…');
                  try {
                    const res = await fetch(`http://localhost:${backendPort}/api/sessions`, {
                      method: 'DELETE',
                      headers: { Authorization: `Bearer ${authToken}` },
                    });
                    if (!res.ok) throw new Error(`delete failed (HTTP ${res.status})`);
                    setDataStatus('All chat sessions deleted.');
                  } catch (err) {
                    setDataStatus(err instanceof Error ? err.message : String(err));
                  }
                }} style={{ background: 'var(--danger-soft, rgba(239,68,68,0.1))', border: '1px solid var(--danger)', borderRadius: 6, color: 'var(--danger)', padding: '9px 12px', fontSize: 13, cursor: 'pointer', fontWeight: 600 }}>
                  Clear all chat history…
                </button>
              </div>
            </>
          )}
        </div>

        {(SAVED.has(tab) || touched || saveError) && (
          <div className="cx-settings-foot">
            {saveError && <span role="alert" style={{ flex: 1, color: 'var(--danger)', fontSize: 12.5, lineHeight: 1.4 }}>{saveError}</span>}
            <button type="button" className="cx-btn" onClick={() => dispatch(setShowSettings(false))}>Cancel</button>
            <button type="button" className="cx-btn is-main" onClick={save}>{saved ? '✓ Saved' : 'Save'}</button>
          </div>
        )}
      </div>
    </div>
  );
}

// ── Advanced-tab building blocks ────────────────────────────────────────────

function AdvGroup({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <div style={{ fontSize: 11.5, fontWeight: 700, letterSpacing: 0.8, textTransform: 'uppercase', color: 'var(--text-muted)', marginBottom: 6 }}>{title}</div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>{children}</div>
    </div>
  );
}

function AdvRow({ label, hint, children }: { label: string; hint: string; children: React.ReactNode }) {
  return (
    <div title={hint} style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
      <span style={{ fontSize: 13, flex: 1, cursor: 'help' }}>{label}</span>
      {children}
    </div>
  );
}

function AdvSelect({ label, hint, value, options, labels, onChange }: { label: string; hint: string; value: string; options: string[]; labels?: Record<string, string>; onChange: (v: string) => void }) {
  return (
    <AdvRow label={label} hint={hint}>
      <select value={value} onChange={(e) => onChange(e.target.value)}
        style={{ background: 'var(--bg-raised)', border: '1px solid var(--border)', borderRadius: 6, color: 'var(--text)', padding: '4px 8px', fontSize: 13, outline: 'none', minWidth: 110 }}>
        {options.map((o) => <option key={o} value={o}>{labels?.[o] ?? o}</option>)}
      </select>
    </AdvRow>
  );
}

function AdvNumber({ label, hint, value, onChange }: { label: string; hint: string; value: number; onChange: (n: number) => void }) {
  return (
    <AdvRow label={label} hint={hint}>
      <input type="number" value={Number.isFinite(value) ? value : ''} min={0}
        onChange={(e) => { const n = parseFloat(e.target.value); if (Number.isFinite(n)) onChange(n); }}
        style={{ background: 'var(--bg-raised)', border: '1px solid var(--border)', borderRadius: 6, color: 'var(--text)', padding: '4px 8px', fontSize: 13, outline: 'none', width: 110, boxSizing: 'border-box' }} />
    </AdvRow>
  );
}

/** The stall window in effect while `cloudStallTimeoutMs` is unset (see cloudStreamLimits). */
function effectiveStallSeconds(cloudInferenceTimeoutMs: number): number {
  return (cloudInferenceTimeoutMs === 120_000 ? 300_000 : Math.min(300_000, Math.floor(cloudInferenceTimeoutMs / 2))) / 1000;
}

/** A number that may be left empty: empty means unset, and the placeholder shows what applies. */
function AdvOptionalNumber({ label, hint, value, placeholder, onChange }: { label: string; hint: string; value: number | undefined; placeholder: string; onChange: (n: number | undefined) => void }) {
  return (
    <AdvRow label={label} hint={hint}>
      <input type="number" value={value === undefined ? '' : value} min={0} placeholder={placeholder}
        onChange={(e) => { if (e.target.value.trim() === '') { onChange(undefined); return; } const n = parseFloat(e.target.value); if (Number.isFinite(n)) onChange(n); }}
        style={{ background: 'var(--bg-raised)', border: '1px solid var(--border)', borderRadius: 6, color: 'var(--text)', padding: '4px 8px', fontSize: 13, outline: 'none', width: 110, boxSizing: 'border-box' }} />
    </AdvRow>
  );
}

function AdvToggle({ label, hint, value, onChange }: { label: string; hint: string; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <AdvRow label={label} hint={hint}>
      <input type="checkbox" checked={value} onChange={(e) => onChange(e.target.checked)} style={{ cursor: 'pointer' }} />
    </AdvRow>
  );
}

// ── Connectors (OAuth-connected MCP servers) ──

interface McpRow { readOnlyPreset?: string; name: string; target: string; kind: 'oauth' | 'token' | 'local' | 'open' }
interface McpToolRow { server: string; tool: string; name: string; description: string }
interface McpServerTools { server: string; tools: McpToolRow[]; error?: string }

function ConnectionsPanel({ onKeys, onChanged }: { onKeys: () => void; onChanged: () => void }) {
  const [query, setQuery] = useState('');
  const [account, setAccount] = useState<{ unregistered?: string[]; login: string | null; ready: boolean; busy: boolean }>();
  const [notice, inform] = useState('');
  const [pending, setPending] = useState('');
  const connections = window.cascade?.connections;
  useEffect(() => {
    let live = true;
    void connections?.status().then(v => { if (live) setAccount(v); }, () => { if (live) inform('Could not check account status.'); });
    return () => { live = false; };
  }, [connections]);
  const busy = !!pending || account?.busy;
  useEffect(() => {
    if (!connections || pending || !account?.busy) return;
    const timer = setInterval(() => void connections.status().then(setAccount, () => {}), 1500);
    return () => clearInterval(timer);
  }, [connections, pending, account?.busy]);
  const matches = (label: string) => label.toLowerCase().includes(query.trim().toLowerCase());
  const checks = WORK_SERVICES.filter(s => s.kind === 'model' && matches(s.name + ' ' + s.brand + ' ' + s.description));
  const apps = APP_CONNECTIONS.filter(app => matches(app.name + ' ' + app.description));
  const showHF = !!connections && matches('Hugging Face huggingface inference');
  const showPlan = matches('ChatGPT plan Codex');
  const showRouter = matches('OpenRouter Open Router');
  const showCopilot = matches('GitHub Copilot');
  const showKeys = matches('API keys Anthropic Claude OpenAI compatible Azure Google Gemini Ollama local models');
  const card: React.CSSProperties = { border: '1px solid var(--border)', background: 'var(--bg-raised)', borderRadius: 10, padding: 13, display: 'flex', flexDirection: 'column', gap: 7, alignItems: 'start', minWidth: 0 };
  const hint: React.CSSProperties = { fontSize: 12.5, lineHeight: 1.5, color: 'var(--text-muted)', margin: 0 };
  const heading: React.CSSProperties = { fontSize: 14, fontWeight: 600, margin: 0 };
  const [servers, setKnown] = useState<McpRow[]>([]);
  const [version, setVersion] = useState(0);
  async function change(id: string, disconnect = false) {
    if (!connections || busy) return;
    setPending(id);
    inform(disconnect ? 'Disconnecting…' : 'Finish signing in with your browser.');
    try {
      const result = await connections.change(id, disconnect);
      setAccount(result);
      inform(result.message);
      if (id === 'huggingface') onChanged();
      else setVersion(v => v + 1);
    } catch { inform('Could not update this connection. Try again.'); }
    finally { setPending(''); }
  }
  return <div style={{ display: 'flex', flexDirection: 'column', gap: 13, maxWidth: 640, fontSize: 13 }}>
    <input type="search" aria-label="Search connections" value={query} placeholder="Search AI models and apps…"
      onInput={e => e.stopPropagation()} onChange={e => setQuery(e.target.value)}
      style={{ width: '100%', boxSizing: 'border-box', background: 'var(--bg-raised)', border: '1px solid var(--border)', padding: '10px 12px', borderRadius: 8, color: 'var(--text)' }} />
    {(notice || busy) && <div role="status" style={hint}>{notice || 'Sign-in in progress.'} {busy && <button type="button" className="cx-btn" onClick={() => void connections?.cancel()}>Cancel sign-in</button>}</div>}
    {(showHF || showRouter || showPlan || showCopilot || showKeys || checks.length > 0) && <h3 style={heading}>AI models · This computer</h3>}
    {showHF && <section style={card}>
      <strong>Hugging Face {account?.login && <span style={hint}>· @{account.login}</span>}</strong>
      <p style={hint}>Prompts and tool results go to Hugging Face and its inference providers. Usage can cost money on your account.</p>
      <div style={{ display: 'flex', gap: 8 }}>
        {!account?.ready && <button type="button" className="cx-btn" disabled={busy} onClick={() => void change('huggingface')}>{account?.login ? 'Reconnect' : 'Sign in with Hugging Face'}</button>}
        {account?.login && <button type="button" className="cx-btn" disabled={busy} onClick={() => void change('huggingface', true)}>Disconnect Hugging Face</button>}
      </div>
    </section>}
    {connections && checks.map(s => <section key={s.id} style={card}>
      <strong>{s.name} · sign-in pilot</strong>
      <p style={hint}>{s.description} This check lists models only. No generation or credentials saved.</p>
      {account?.unregistered?.includes(s.id)
        ? <p style={hint}>Provider registration needed on this computer.</p>
        : <button type="button" className="cx-btn" disabled={busy} onClick={() => void change(s.id)}>Check {s.name} access</button>}
    </section>)}
    {showRouter && <OpenRouterSection />}
    {showPlan && <ChatGptPlanSection />}
    {showCopilot && <CopilotPlanSection />}
    {showKeys && <div><button type="button" className="cx-btn" onClick={onKeys}>Manage API keys and local models</button></div>}
    {connections && apps.length > 0 && <>
      <h3 style={heading}>Apps &amp; tools · Read only</h3>
      <p style={hint}>These connections allow only listed reads. Your provider and any other connections can grant wider access. Results can go to models used by your runs.</p>
      <div style={{ display: 'grid', gap: 9, gridTemplateColumns: 'repeat(auto-fit, minmax(min(220px, 100%), 1fr))' }}>
        {apps.map(app => {
          const saved = servers.some(s => s.readOnlyPreset === app.id);
          return <section key={app.id} style={card}>
            <strong>{app.name}</strong>
            <p style={{ ...hint, flex: 1 }}>{app.description}</p>
            {account?.unregistered?.includes(app.id)
              ? <p style={hint}>Provider registration needed on this computer.</p>
              : <button className="cx-btn" type="button" disabled={busy} onClick={() => void change(app.id)}>
                {pending === app.id ? 'Connecting…' : saved ? 'Reconnect ' + app.name : 'Connect ' + app.name}
              </button>}
          </section>;
        })}
      </div>
    </>}
    {servers.some(s => legacyAtlassian(s.target)) && <p style={hint}>An older Atlassian connection is active. Connect v2 above, review allowed tools and remove the old connection when ready.</p>}
    <McpConnectorsPanel key={version} query={query} onRows={setKnown} />
  </div>;
}

function McpConnectorsPanel({ query, onRows }: { query: string; onRows: (rows: McpRow[]) => void }) {
  const [servers, setServers] = useState<McpRow[]>([]);
  const [url, setUrl] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  // Per-tool selection. `disabled` is a DENY list, so a server that gains tools
  // later exposes them by default instead of staying frozen at the shape it had
  // when this panel was last opened.
  const [toolsByServer, setToolsByServer] = useState<McpServerTools[] | null>(null);
  const [disabled, setDisabled] = useState<Set<string>>(new Set());
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [loadingTools, setLoadingTools] = useState(false);
  const [toolError, setToolError] = useState<string | null>(null);

  const api = window.cascade?.mcp;

  async function refresh() {
    if (!api) return;
    try {
      const rows = (await api.list()).servers;
      setServers(rows);
      onRows(rows);
    } catch { setStatus('Could not check saved connections.'); }
  }
  useEffect(() => { void refresh(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Discovery is a real network round trip to every configured server, so it
  // runs when the user asks for it — not on every render of Settings.
  async function loadTools() {
    if (!api?.tools || loadingTools) return;
    setLoadingTools(true);
    setToolError(null);
    try {
      const r = await api.tools();
      setToolsByServer(r.servers);
      setDisabled(new Set(r.disabled ?? []));
      if (r.error) setToolError(r.error);
    } catch (e) {
      setToolError(e instanceof Error ? e.message : 'Could not list tools.');
    } finally {
      setLoadingTools(false);
    }
  }

  async function toggleTool(toolName: string, enable: boolean) {
    if (!api?.setToolEnabled) return;
    // Optimistic: the checkbox should not lag a disk write.
    setDisabled((prev) => {
      const next = new Set(prev);
      if (enable) next.delete(toolName); else next.add(toolName);
      return next;
    });
    try {
      const r = await api.setToolEnabled(toolName, enable);
      if (r?.disabled) setDisabled(new Set(r.disabled));
    } catch {
      setDisabled((prev) => {
        const next = new Set(prev);
        if (enable) next.add(toolName); else next.delete(toolName);
        return next;
      });
    }
  }

  async function connect() {
    if (!api || busy) return;
    const u = url.trim();
    if (!/^https:\/\//i.test(u)) { setStatus('Enter an https MCP server URL.'); return; }
    setBusy(true);
    setStatus('Opening your browser to authorize…');
    try {
      const r = await api.connectOAuth(u, name.trim() || undefined);
      if (!r.ok) { setStatus(r.error || 'Could not connect.'); return; }
      setStatus(`Connected “${r.name}”. Its tools are available to your runs.`);
      setUrl(''); setName('');
      await refresh();
    } catch (e) {
      setStatus(e instanceof Error ? e.message : 'Could not connect.');
    } finally {
      setBusy(false);
    }
  }

  async function remove(n: string) {
    if (!api) return;
    setServers((prev) => prev.filter((s) => s.name !== n));
    // Drop the removed server's discovered tools too. Left behind, its section
    // keeps rendering with live checkboxes — the main-process handler accepts
    // any registered name — so toggling one would re-add a denial that removal
    // had just cleared, for a connector that is no longer there.
    setToolsByServer((prev) => (prev ? prev.filter((s) => s.server !== n) : prev));
    setExpanded((prev) => {
      if (!prev.has(n)) return prev;
      const next = new Set(prev);
      next.delete(n);
      return next;
    });
    try {
      const result = await api.remove(n);
      setStatus(result.ok ? 'Removed here. Revoke access at the provider too.' : 'Could not remove this connection.');
    } catch { setStatus('Could not remove this connection.'); }
    finally { await refresh(); }
  }

  if (!api) {
    return <p style={{ fontSize: 13, color: 'var(--text-dim)' }}>Connectors are unavailable in this build.</p>;
  }

  const input: React.CSSProperties = { width: '100%', boxSizing: 'border-box', background: 'var(--bg-base)', border: '1px solid var(--border)', borderRadius: 7, color: 'var(--text)', padding: '9px 11px', fontSize: 13, outline: 'none' };

  const q = query.trim().toLowerCase();
  const visible = servers.filter(s => (s.name + ' ' + s.target).toLowerCase().includes(q));
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16, maxWidth: 560 }}>
      {visible.length > 0 && <b>Saved connections</b>}
      {status && <p role="status" style={{ margin: 0, fontSize: 12.5, color: 'var(--text-dim)' }}>{status}</p>}

      {servers.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {visible.map((s) => (
            <div key={s.name} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '9px 11px', borderRadius: 8, background: 'var(--bg-raised)', border: '1px solid var(--border)' }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--text)' }}>{s.name}</div>
                <div style={{ fontSize: 12.5, color: 'var(--text-dim)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{s.target}</div>
              </div>
              <span style={{ fontSize: 11.5, fontWeight: 600, textTransform: 'uppercase', color: s.kind === 'oauth' ? 'var(--success)' : 'var(--text-dim)' }}>{s.kind}</span>
              <button onClick={() => remove(s.name)} style={{ background: 'none', border: '1px solid var(--border)', borderRadius: 6, color: 'var(--text-muted)', fontSize: 12.5, padding: '4px 8px', cursor: 'pointer' }}>Remove</button>
            </div>
          ))}
        </div>
      )}

      {servers.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)' }}>Tools</div>
            <button
              onClick={() => void loadTools()}
              disabled={loadingTools}
              style={{ background: 'none', border: '1px solid var(--border)', borderRadius: 6, color: 'var(--text-muted)', fontSize: 12.5, padding: '4px 8px', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 5 }}
            >
              {loadingTools ? <RefreshCw size={11} className="spin" /> : <List size={11} />}
              {toolsByServer ? 'Refresh' : 'Show tools'}
            </button>
          </div>
          <p style={{ margin: 0, fontSize: 12.5, lineHeight: 1.6, color: 'var(--text-muted)' }}>
            Pick exactly which tools your runs can use. Anything you switch off is left
            unregistered — the model never sees it, so it can&apos;t be proposed or called.
          </p>

          {toolError && <p style={{ margin: 0, fontSize: 12.5, color: 'var(--danger)' }}>{toolError}</p>}

          {toolsByServer?.map((s) => {
            const isOpen = expanded.has(s.server);
            const offCount = s.tools.filter((t) => disabled.has(t.name)).length;
            return (
              <div key={s.server} style={{ borderRadius: 8, background: 'var(--bg-raised)', border: '1px solid var(--border)', overflow: 'hidden' }}>
                <button
                  onClick={() => setExpanded((prev) => {
                    const next = new Set(prev);
                    if (next.has(s.server)) next.delete(s.server); else next.add(s.server);
                    return next;
                  })}
                  style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 8, padding: '9px 11px', background: 'none', border: 'none', cursor: 'pointer', textAlign: 'left' }}
                >
                  <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--text)', flex: 1 }}>{s.server}</span>
                  {s.error ? (
                    <span style={{ fontSize: 12.5, color: 'var(--danger)' }}>unreachable</span>
                  ) : (
                    <span style={{ fontSize: 12.5, color: 'var(--text-dim)' }}>
                      {s.tools.length - offCount} of {s.tools.length} on
                    </span>
                  )}
                  <span style={{ fontSize: 12.5, color: 'var(--text-dim)' }}>{isOpen ? '▾' : '▸'}</span>
                </button>

                {isOpen && s.error && (
                  <div style={{ padding: '0 11px 10px', fontSize: 12.5, color: 'var(--text-dim)', lineHeight: 1.5 }}>
                    {s.error}
                  </div>
                )}

                {isOpen && !s.error && s.tools.length === 0 && (
                  <div style={{ padding: '0 11px 10px', fontSize: 12.5, color: 'var(--text-dim)' }}>
                    This server advertises no tools.
                  </div>
                )}

                {isOpen && s.tools.map((t) => {
                  const on = !disabled.has(t.name);
                  return (
                    <label
                      key={t.name}
                      style={{ display: 'flex', alignItems: 'flex-start', gap: 9, padding: '7px 11px', borderTop: '1px solid var(--border)', cursor: 'pointer' }}
                    >
                      <input
                        type="checkbox"
                        checked={on}
                        onChange={(e) => void toggleTool(t.name, e.target.checked)}
                        style={{ cursor: 'pointer', marginTop: 2 }}
                      />
                      <span style={{ flex: 1, minWidth: 0 }}>
                        <span style={{ display: 'block', fontSize: 13, fontWeight: 600, color: on ? 'var(--text)' : 'var(--text-dim)' }}>{t.tool}</span>
                        {t.description && (
                          <span style={{ display: 'block', fontSize: 12.5, color: 'var(--text-dim)', lineHeight: 1.45, marginTop: 1 }}>
                            {t.description.length > 160 ? `${t.description.slice(0, 160)}…` : t.description}
                          </span>
                        )}
                      </span>
                    </label>
                  );
                })}
              </div>
            );
          })}
        </div>
      )}

      {'custom mcp server'.includes(q) && <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: 12, borderRadius: 9, background: 'var(--bg-raised)', border: '1px solid var(--border)' }}>
        <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)' }}>Custom MCP server · may allow writes</div>
        <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://your-mcp-server.example.com/mcp" style={input} />
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Name (optional)" style={input} />
        <button
          onClick={connect}
          disabled={busy}
          style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, padding: '9px 12px', fontSize: 12.5, fontWeight: 600, borderRadius: 7, cursor: 'pointer', background: 'var(--cta)', color: '#fff', border: 'none', opacity: busy ? 0.6 : 1 }}
        >
          {busy ? <RefreshCw size={14} className="spin" /> : <List size={14} />} Sign in with OAuth
        </button>
      </div>}
    </div>
  );
}

/** The dictation model's space on this computer, and a way to have it back. */
function SpeechModelRow() {
  const [here, setHere] = useState<'none' | 'part' | 'all'>('none');
  useEffect(() => {
    void Promise.all([isModelDownloaded(), hasModelFiles()]).then(([all, some]) => setHere(all ? 'all' : some ? 'part' : 'none'));
  }, []);
  if (here === 'none') return null;
  return (
    <div style={{ borderTop: '1px solid var(--border)', marginTop: 4, paddingTop: 12, display: 'flex', alignItems: 'center', gap: 12 }}>
      <p style={{ fontSize: 12.5, color: 'var(--text-muted)', margin: 0, lineHeight: 1.5, flex: 1 }}>
        <b>Dictation.</b> {here === 'all'
          ? `The speech model takes ${MODEL_SIZE} on this computer. Removing it turns dictation off until you download it again.`
          : 'Part of the speech model is on this computer, from a download that did not finish. The next one goes on from there; or remove it to have the space back.'}
      </p>
      <button
        onClick={() => { void pageDictation().forgetModel().then(() => setHere('none')); }}
        style={{ background: 'var(--bg-raised)', border: '1px solid var(--border)', borderRadius: 6, color: 'var(--text)', padding: '7px 12px', fontSize: 13, cursor: 'pointer' }}
      >
        Remove
      </button>
    </div>
  );
}
