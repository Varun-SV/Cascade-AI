import { useId, useState, type ReactNode } from 'react';
import { ExternalLink } from 'lucide-react';
import clsx from 'clsx';
import { KEY_PAGES, keyBelongsTo } from '@cascade/key-pages';
import { canSignInToOpenRouter } from '../lib/openrouter.js';
import type { ProviderConfig, ProviderType } from '../lib/types.js';
import { OpenRouterSignIn } from './OpenRouterSignIn.js';

// Local LLMs (Ollama) are out of v1 scope — a hosted page cannot reach a
// user's local network. Only cloud providers are offered here.
export const SELECTABLE_TYPES: { value: Exclude<ProviderType, 'ollama' | 'copilot' | 'huggingface'>; label: string; name: string }[] = [
  { value: 'openai', label: 'OpenAI', name: 'OpenAI' },
  { value: 'anthropic', label: 'Anthropic (Claude)', name: 'Anthropic' },
  { value: 'gemini', label: 'Google Gemini', name: 'Google' },
  { value: 'openrouter', label: 'OpenRouter', name: 'OpenRouter' },
  { value: 'azure', label: 'Azure OpenAI', name: 'Azure' },
  { value: 'openai-compatible', label: 'OpenAI-compatible', name: 'your provider' },
];

/** Best-effort guess of the base model from an Azure deployment name. */
export function inferAzureBaseModel(deploymentName: string): string {
  const n = (deploymentName || '').toLowerCase();
  const rules: Array<[RegExp, string]> = [
    // Newest first: a bare /gpt-?5/ would otherwise claim a GPT-5.6 or 6.1
    // deployment and score it as the much weaker original GPT-5.
    [/gpt-?6\.?1.*sol/, 'gpt-6.1-sol'],
    [/gpt-?5\.6.*terra/, 'gpt-5.6-terra'], [/gpt-?5\.6.*luna/, 'gpt-5.6-luna'], [/gpt-?5\.6/, 'gpt-5.6-sol'],
    [/gpt-?5\.5/, 'gpt-5.5'], [/gpt-?5\.4.*mini/, 'gpt-5.4-mini'], [/gpt-?5\.4/, 'gpt-5.4'],
    [/gpt-?5.*nano/, 'gpt-5-nano'], [/gpt-?5.*mini/, 'gpt-5-mini'], [/gpt-?5/, 'gpt-5'],
    [/gpt-?4\.1-nano/, 'gpt-4.1-nano'], [/gpt-?4\.1-mini/, 'gpt-4.1-mini'], [/gpt-?4\.1/, 'gpt-4.1'],
    [/gpt-?4o-mini/, 'gpt-4o-mini'], [/gpt-?4o/, 'gpt-4o'],
  ];
  for (const [re, base] of rules) if (re.test(n)) return base;
  return '';
}

/** The draft without its blanks: some provider clients treat '' differently from absent, and fail. */
function filled(draft: ProviderConfig): ProviderConfig {
  const cleaned: ProviderConfig = { type: draft.type };
  for (const field of ['label', 'apiKey', 'baseUrl', 'deploymentName', 'apiVersion', 'model'] as const) {
    const value = draft[field]?.trim();
    if (value) cleaned[field] = value;
  }
  return cleaned;
}

/** Whether what is filled in is enough for a run to try. */
function complete(p: ProviderConfig): boolean {
  if (p.type === 'openai-compatible') return !!p.baseUrl;
  if (p.type === 'azure') return !!(p.apiKey && p.baseUrl && p.deploymentName);
  return !!p.apiKey;
}

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-[13px] text-ink-300">{label}</span>
      {children}
      {hint && <span className="text-[12px] leading-snug text-ink-500">{hint}</span>}
    </label>
  );
}

/**
 * Adds one provider: choose it, get a key from it, paste the key. In that order, and nothing else
 * on screen until a provider is chosen: whoever is new here has no key yet, and has to be sent to
 * the page that gives one.
 */
export default function KeyForm({ azureBaseModels, legend = 'Choose your provider', saveLabel = 'Save', onSave, onCancel }: {
  azureBaseModels: string[];
  legend?: string;
  saveLabel?: string;
  onSave: (provider: ProviderConfig) => void;
  onCancel?: () => void;
}) {
  const [draft, setDraft] = useState<ProviderConfig | null>(null);
  const group = useId();
  const set = (patch: Partial<ProviderConfig>) => setDraft((d) => d && { ...d, ...patch });
  const chosen = SELECTABLE_TYPES.find((t) => t.value === draft?.type);
  const page = draft ? KEY_PAGES[draft.type] : undefined;
  const provider = draft && filled(draft);
  const ready = !!provider && complete(provider);

  // Pasted under the wrong provider, a key is only found out by its first run failing.
  const whose = draft && (draft.type === 'openai' || draft.type === 'anthropic' || draft.type === 'gemini' || draft.type === 'openrouter') ? keyBelongsTo(draft.apiKey ?? '') : undefined;
  const mistaken = whose && whose.type !== draft?.type ? whose : undefined;
  const theirs = SELECTABLE_TYPES.find((t) => t.value === mistaken?.type);

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => { e.preventDefault(); if (ready) onSave(provider); }}
    >
      <fieldset className="m-0 border-0 p-0">
        <legend className="mb-2 p-0 text-[13px] font-medium text-ink-200">{legend}</legend>
        <div className="grid grid-cols-1 gap-1.5 min-[420px]:grid-cols-2">
          {SELECTABLE_TYPES.map((t) => (
            <label
              key={t.value}
              className={clsx(
                'flex min-h-[42px] cursor-pointer items-center gap-2.5 rounded-[10px] px-3 py-2 text-[14px] ring-1 ring-inset transition-colors focus-within:ring-2 focus-within:ring-accent-500',
                draft?.type === t.value ? 'bg-accent-500/10 text-ink-50 ring-accent-500' : 'text-ink-200 ring-elev/15 hover:bg-elev/[0.05]',
              )}
            >
              <input
                type="radio" name={group} value={t.value} checked={draft?.type === t.value}
                onChange={() => setDraft({ type: t.value })}
                className="accent-accent-500"
              />
              <span>
                {t.label}
                {t.value === 'openai-compatible' && <span className="block text-[12px] text-ink-500">Groq, Together and others</span>}
                {t.value === 'openrouter' && <span className="block text-[12px] text-ink-500">Free and paid models</span>}
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      {draft && chosen && (
        <>
          <div>
            <p className="m-0 mb-1.5 text-[13px] font-medium text-ink-200">Get a key</p>
            {draft.type === 'openrouter' && canSignInToOpenRouter() ? <OpenRouterSignIn /> : page ? (
              <>
                <a href={page.url} target="_blank" rel="noopener noreferrer" className="cz-btn cz-btn-ghost cz-btn-sm no-underline">
                  Open {chosen.name}&rsquo;s key page <ExternalLink size={13} aria-hidden="true" />
                </a>
                <p className="m-0 mt-1.5 text-[12.5px] leading-snug text-ink-400">{page.how}</p>
              </>
            ) : (
              <p className="m-0 text-[12.5px] leading-snug text-ink-400">Your provider&rsquo;s site gives you a key and an address that ends in <code>/v1</code>.</p>
            )}
          </div>

          <div className="flex flex-col gap-3">
            {(draft.type === 'azure' || draft.type === 'openai-compatible') && (
              <Field label={draft.type === 'azure' ? 'Endpoint' : 'Address (base URL)'}>
                <input className="cz-field" type="url" value={draft.baseUrl ?? ''} onChange={(e) => set({ baseUrl: e.target.value })} placeholder={draft.type === 'azure' ? 'https://your-resource.openai.azure.com' : 'https://openrouter.ai/api/v1'} />
              </Field>
            )}
            <Field label={draft.type === 'openai-compatible' ? 'API key (optional)' : draft.type === 'openrouter' && canSignInToOpenRouter() ? 'Or paste a key you have' : 'Paste your key'}>
              <input
                className="cz-field" type="password" autoComplete="off" spellCheck={false}
                value={draft.apiKey ?? ''} onChange={(e) => set({ apiKey: e.target.value })}
              />
            </Field>
            {mistaken && (
              <p role="alert" className="m-0 text-[13px] leading-snug text-warning-500">
                This looks like a key from {mistaken.name}, not {chosen.name}.{' '}
                {theirs
                  ? <button type="button" className="font-medium underline" onClick={() => setDraft({ type: theirs.value, apiKey: draft.apiKey })}>Use it for {theirs.name}</button>
                  : <>To use it, choose OpenAI-compatible above.</>}
              </p>
            )}
            {draft.type === 'azure' && (
              <Field label="Deployment name">
                <input
                  className="cz-field" value={draft.deploymentName ?? ''}
                  onChange={(e) => {
                    const name = e.target.value;
                    // Auto-fill the base model from the deployment name, but only
                    // while the user hasn't typed their own (or it still equals a
                    // prior guess) — so an explicit choice is never clobbered.
                    setDraft((d) => {
                      if (!d) return d;
                      const keepModel = d.model && d.model !== inferAzureBaseModel(d.deploymentName ?? '');
                      return { ...d, deploymentName: name, model: keepModel ? d.model : (inferAzureBaseModel(name) || undefined) };
                    });
                  }}
                />
              </Field>
            )}
            <details className="text-[13px] text-ink-400">
              <summary className="cursor-pointer">More options</summary>
              <div className="mt-2.5 flex flex-col gap-3">
                {draft.type === 'azure' ? (
                  <>
                    <Field label="Base model" hint="Which model the deployment runs, for scores and prices. Guessed from its name; change it if that is wrong.">
                      <input className="cz-field" list="azure-base-models" value={draft.model ?? ''} onChange={(e) => set({ model: e.target.value })} />
                      <datalist id="azure-base-models">{azureBaseModels.map((m) => <option key={m} value={m} />)}</datalist>
                    </Field>
                    <Field label="API version">
                      <input className="cz-field" value={draft.apiVersion ?? ''} onChange={(e) => set({ apiVersion: e.target.value })} placeholder="2024-12-01-preview" />
                    </Field>
                  </>
                ) : (
                  <Field label="Model" hint="Leave it blank and Cascade picks the right one for each part of the work.">
                    <input className="cz-field" value={draft.model ?? ''} onChange={(e) => set({ model: e.target.value })} />
                  </Field>
                )}
              </div>
            </details>
          </div>
        </>
      )}

      {(draft || onCancel) && (
        <div className="flex gap-2">
          {draft && <button type="submit" disabled={!ready} className="cz-btn flex-1">{saveLabel}</button>}
          {onCancel && <button type="button" onClick={onCancel} className="cz-btn cz-btn-ghost">Cancel</button>}
        </div>
      )}
    </form>
  );
}
