import { useEffect, useState } from 'react';
import { KeyRound, Plus, Trash2, ShieldCheck, Globe } from 'lucide-react';
import type { ProviderConfig, WebSearchSettings } from '../lib/types.js';
import { fetchConfig } from '../lib/api.js';
import type { Copilot } from '../lib/copilot.js';
import AccountSyncPanel from './AccountSyncPanel.js';
import CopilotSection from './CopilotSection.js';
import { OpenRouterLeft, StartForFree } from './OpenRouterSignIn.js';
import { canSignInToOpenRouter } from '../lib/openrouter.js';
import KeyForm, { SELECTABLE_TYPES, inferAzureBaseModel } from './KeyForm.js';

// Known base models an Azure deployment can back — powers the "Base model"
// picker so a deployment gets the right benchmark scores + pricing. Mirrors the
// SDK's inference (providers/azure.ts) for the auto-detected default.
// Fallback only. The live list comes from /api/config, which serves the SDK's
// own AZURE_BASE_MODELS — this array exists solely so the picker still renders
// if that request hasn't landed yet, and is deliberately not maintained as a
// second source of truth. It went stale here once already: gpt-5.4 and gpt-5.5
// shipped in routing and pricing while this list still ended at gpt-5.
const FALLBACK_AZURE_BASE_MODELS = [
  'gpt-6.1-sol', 'gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna',
  'gpt-5.5', 'gpt-5.4', 'gpt-5.4-mini', 'gpt-5', 'gpt-5-mini', 'gpt-5-nano',
  'gpt-4.1', 'gpt-4.1-mini', 'gpt-4.1-nano', 'gpt-4o', 'gpt-4o-mini',
];

function labelFor(p: ProviderConfig): string {
  if (p.label) return p.label;
  const found = SELECTABLE_TYPES.find((t) => t.value === p.type);
  return found?.label ?? p.type;
}

function summaryFor(p: ProviderConfig): string {
  if (p.type === 'azure') {
    if (!p.deploymentName) return 'no deployment set';
    const base = p.model || inferAzureBaseModel(p.deploymentName);
    return base ? `deployment: ${p.deploymentName} · ${base}` : `deployment: ${p.deploymentName}`;
  }
  if (p.type === 'openai-compatible') return p.baseUrl ?? 'no endpoint set';
  if (p.type === 'openrouter' && !p.model) return 'the models your account may use';
  return p.model ? `model: ${p.model}` : 'default model';
}

const WEB_SEARCH_BACKENDS: { value: WebSearchSettings['backend']; label: string }[] = [
  { value: 'brave', label: 'Brave Search' },
  { value: 'tavily', label: 'Tavily' },
  { value: 'searxng', label: 'SearXNG (self-hosted)' },
];

/** Search with no key at all, and the fallback when a configured one fails. */
const FREE_SEARCH_LABEL = 'Free: Open Web (DuckDuckGo, Wikipedia and more), no key needed';

function WebSearchSection({
  settings,
  onChange,
}: {
  settings: WebSearchSettings | null;
  onChange: (s: WebSearchSettings | null) => void;
}) {
  const backend = settings?.backend ?? 'brave';
  const value =
    backend === 'brave' ? settings?.braveApiKey ?? ''
    : backend === 'tavily' ? settings?.tavilyApiKey ?? ''
    : settings?.searxngUrl ?? '';

  function update(patch: Partial<WebSearchSettings>) {
    onChange({ backend, braveApiKey: settings?.braveApiKey, tavilyApiKey: settings?.tavilyApiKey, searxngUrl: settings?.searxngUrl, ...patch });
  }

  return (
    <div className="flex flex-col gap-2 rounded-md border border-elev/10 p-3">
      <div className="flex items-center gap-2 text-ink-200">
        <Globe size={15} className="text-ink-400" />
        <span className="font-medium">Web search</span>
      </div>
      <p className="text-xs leading-snug text-ink-400">
        Optional. The composer&apos;s <span className="text-ink-300">Web</span> toggle works without any: it searches
        the Open Web, several free sources at once (DuckDuckGo, Wikipedia, and Stack Overflow, GitHub, arXiv and
        others when a question is theirs), with no key. A backend below gives fuller, steadier results, and the
        Open Web stays the fallback if it fails.
      </p>
      <p className="text-xs text-ink-300" aria-live="polite">
        Now using:{' '}
        <span className="font-medium text-ink-100">
          {value.trim() ? WEB_SEARCH_BACKENDS.find((b) => b.value === backend)?.label : FREE_SEARCH_LABEL}
        </span>
      </p>
      <label className="flex flex-col gap-1">
        <span className="text-xs text-ink-400">Backend</span>
        <select
          aria-label="Web search backend"
          className="rounded border border-elev/10 bg-elev/[0.04] px-2 py-1.5 text-sm text-ink-100"
          value={backend}
          onChange={(e) => update({ backend: e.target.value as WebSearchSettings['backend'] })}
        >
          {WEB_SEARCH_BACKENDS.map((b) => (
            <option key={b.value} value={b.value}>{b.label}</option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1">
        <span className="text-xs text-ink-400">{backend === 'searxng' ? 'SearXNG URL' : 'API key'}</span>
        <input
          type={backend === 'searxng' ? 'text' : 'password'}
          className="rounded border border-elev/10 bg-elev/[0.04] px-2 py-1.5 text-sm text-ink-100"
          placeholder={backend === 'searxng' ? 'https://searx.example.com' : 'key…'}
          value={value}
          onChange={(e) => {
            const v = e.target.value;
            if (backend === 'brave') update({ braveApiKey: v });
            else if (backend === 'tavily') update({ tavilyApiKey: v });
            else update({ searxngUrl: v });
          }}
        />
      </label>
      {settings && (
        <button
          type="button"
          onClick={() => onChange(null)}
          className="self-start rounded-md border border-elev/10 px-2.5 py-1 text-xs text-ink-300 hover:bg-elev/[0.05] hover:text-danger-400"
        >
          Clear web search
        </button>
      )}
    </div>
  );
}

interface Props {
  keys: ProviderConfig[];
  onChange: (keys: ProviderConfig[]) => void;
  webSearch: WebSearchSettings | null;
  onWebSearchChange: (s: WebSearchSettings | null) => void;
  /** Offered to any signed-in user: sync settings E2E-encrypted through the account. */
  syncEnabled?: boolean;
  /** The first key was saved, and chatting can start. */
  onFirstKey?: () => void;
  /** The person's own GitHub Copilot plan, where this server offers it. */
  copilot?: Copilot;
}

export default function KeyVault({ keys, onChange, webSearch, onWebSearchChange, syncEnabled, onFirstKey, copilot }: Props) {
  // Fetched rather than bundled, so the picker always offers exactly what
  // routing and pricing know about. Falls back to the local list only while the
  // request is in flight or if it fails.
  const [azureBaseModels, setAzureBaseModels] = useState<string[]>(FALLBACK_AZURE_BASE_MODELS);
  useEffect(() => {
    fetchConfig()
      .then((c) => { if (c.azureBaseModels?.length) setAzureBaseModels(c.azureBaseModels); })
      .catch(() => { /* keep the fallback — a stale picker beats an empty one */ });
  }, []);

  const [adding, setAdding] = useState(false);
  const add = (provider: ProviderConfig) => {
    onChange([...keys, provider]);
    setAdding(false);
    if (keys.length === 0) onFirstKey?.();
  };

  const privacy = (
    <div className="flex items-start gap-2">
      <ShieldCheck size={16} className="mt-px shrink-0 text-ink-400" aria-hidden="true" />
      <p className="m-0 text-xs leading-snug text-ink-300">
        Your keys stay in this browser and are sent with each run you start. The server keeps one only if you choose
        to save it for scheduled tasks or connected apps, and then encrypted.
      </p>
    </div>
  );
  const sync = syncEnabled && (
    <AccountSyncPanel keys={keys} webSearch={webSearch} onRestoreKeys={onChange} onRestoreWebSearch={onWebSearchChange} />
  );

  // The first key is one thing to do, so it is the only thing here. Web search works without a
  // key, and there is nothing to sync yet but from another device.
  if (keys.length === 0) {
    return (
      <div className="flex flex-col gap-4 px-5 pb-5 pt-1 text-sm text-ink-100">
        <p className="m-0 text-[14px] leading-snug text-ink-300">
          Cascade works with your own account at an AI provider. You pay the provider directly for what you use.
        </p>
        {canSignInToOpenRouter() && <StartForFree />}
        <KeyForm azureBaseModels={azureBaseModels} legend={canSignInToOpenRouter() ? 'Or use a key you have, from' : undefined} saveLabel="Save and start" onSave={add} />
        {copilot && <CopilotSection copilot={copilot} />}
        {privacy}
        {sync && (
          <details className="text-[13px] text-ink-300">
            <summary className="cursor-pointer">Already use Cascade on another device? Bring your keys over</summary>
            {sync}
          </details>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3 p-4 text-sm text-ink-100">
      {privacy}

      <div className="flex flex-col gap-2">
        {keys.map((k, i) => (
          <div key={i} className="flex items-center justify-between rounded-md bg-elev/[0.05] px-3 py-2">
            <div className="flex items-center gap-2">
              <KeyRound size={14} className="text-ink-400" />
              <div>
                <div className="font-medium text-ink-100">{labelFor(k)}</div>
                <div className="text-xs text-ink-400">{summaryFor(k)}</div>
                {k.type === 'openrouter' && k.apiKey && <OpenRouterLeft key={k.apiKey} apiKey={k.apiKey} />}
              </div>
            </div>
            <button
              type="button"
              aria-label={`Remove ${labelFor(k)}`}
              onClick={() => onChange(keys.filter((_, at) => at !== i))}
              className="rounded p-1 text-ink-400 hover:bg-elev/10 hover:text-danger-500"
            >
              <Trash2 size={14} />
            </button>
          </div>
        ))}
      </div>

      {adding ? (
        <div className="rounded-md border border-elev/10 p-3">
          <KeyForm azureBaseModels={azureBaseModels} onSave={add} onCancel={() => setAdding(false)} />
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setAdding(true)}
          className="flex items-center justify-center gap-1 rounded-md border border-elev/10 px-3 py-2 text-xs font-medium text-ink-200 hover:bg-elev/[0.05]"
        >
          <Plus size={14} /> Add provider
        </button>
      )}

      {copilot && <CopilotSection copilot={copilot} />}

      <WebSearchSection settings={webSearch} onChange={onWebSearchChange} />

      {sync}
    </div>
  );
}
