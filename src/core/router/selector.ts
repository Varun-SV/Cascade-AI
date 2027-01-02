// ─────────────────────────────────────────────
//  Cascade AI — Model Selector
// ─────────────────────────────────────────────

import type { ModelInfo, ProviderType, TierRole } from '../../types.js';
import {
  T1_MODEL_PRIORITY,
  T2_MODEL_PRIORITY,
  T3_MODEL_PRIORITY,
  VISION_MODEL_PRIORITY,
  MODELS,
} from '../../constants.js';
import { costsNothing, isPlanBilled, withResolvedPricing } from './pricing.js';
import { excludedFromAuto } from './lifecycle.js';
import { benchmarkScore01 } from './benchmarks.js';
import { OPENROUTER_MODEL_PREFIX, openRouterChoices } from '../../providers/openrouter/catalog.js';

/**
 * Models Cascade may choose on its own: the provider has not retired,
 * deprecated, restricted or re-routed them (router/lifecycle.ts). SOFT — when
 * every candidate is excluded, all of them stay in, because a run on a model
 * the provider is phasing out may still work and a run with no model cannot.
 * Never applied to a pinned model: pinning one is the user's call.
 */
function preferActive(models: ModelInfo[]): ModelInfo[] {
  const active = models.filter((m) => !excludedFromAuto(m));
  return active.length > 0 ? active : models;
}

/** Normalize a model id for cross-source comparison (Gemini prefixes `models/`). */
function normalizeModelId(id: string): string {
  return id.replace(/^models\//, '').toLowerCase();
}

export class ModelSelector {
  private availableProviders: Set<ProviderType>;
  private availableModels: Map<string, ModelInfo>;
  /**
   * Per-provider set of model ids the provider's own API confirmed it serves
   * (from listModels discovery). When present for a provider, AUTO selection
   * skips that provider's bundled catalog ids that aren't in the set — so a
   * stale/access-gated catalog id is never picked, then 404'd, then failed over.
   * Absent for a provider ⇒ no validation ran ⇒ behave exactly as before.
   */
  private validatedIds = new Map<ProviderType, Set<string>>();
  /**
   * Normalized ids that were added via discovery/registration but aren't in the
   * bundled catalog — i.e. genuinely new models the provider reported (a Gemini
   * flash released after the catalog was last hand-updated, an Ollama tag, etc.).
   * getCandidatesForTier lets these compete in AUTO ranking so a newer,
   * better-value model isn't invisible until someone edits constants.ts.
   */
  private discovered = new Set<string>();

  constructor(availableProviders: Set<ProviderType>) {
    this.availableProviders = availableProviders;
    this.availableModels = new Map(Object.entries(MODELS));
  }

  /**
   * Verdicts from earlier runs about ids that 404 on this account. Consulted
   * BEFORE a model enters the pool, which is the only placement that helps: a
   * T3 wave runs concurrently, so filtering after the first failure still lets
   * every other worker in the wave call the dead id.
   */
  private deadModels?: { isDead(provider: string, modelId: string): boolean };

  setDeadModelStore(store: { isDead(provider: string, modelId: string): boolean }): void {
    this.deadModels = store;
    // Prune what is already loaded — the store usually arrives after the
    // catalogue has been seeded from MODELS.
    for (const [id, m] of [...this.availableModels]) {
      if (this.deadModels.isDead(m.provider, m.id)) this.availableModels.delete(id);
    }
  }

  addDynamicModel(model: ModelInfo): void {
    // A model already known dead never enters the pool, so nothing selects it
    // and nothing pays a call to rediscover it.
    if (this.deadModels?.isDead(model.provider, model.id)) return;
    this.availableModels.set(model.id, model);
    if (!(model.id in MODELS)) this.discovered.add(normalizeModelId(model.id));
  }

  /** Record the ids a provider's API actually serves (discovery). Empty ⇒ ignored. */
  setValidatedModels(provider: ProviderType, ids: string[]): void {
    if (!ids.length) return;
    this.validatedIds.set(provider, new Set(ids.map(normalizeModelId)));
  }

  /**
   * A model is usable for AUTO selection when its provider is available AND —
   * if that provider was validated — the id is one the provider confirmed.
   */
  /**
   * Per-MODEL exclusion, for verdicts finer-grained than a provider.
   *
   * `availableProviders` can only say "all of Azure is out", which is wrong
   * when each Azure deployment carries its own resource and key. The router
   * sets this to the failover manager's permanent-verdict check, so a
   * deployment that ran out of credit stops being selected while its healthy
   * siblings stay eligible. Routed through isUsable() so every selection path
   * — selectForTier, getNextFallback, the widening fallbacks — honours it,
   * rather than each having to remember.
   */
  private modelVeto?: (model: ModelInfo) => boolean;

  setModelVeto(veto: (model: ModelInfo) => boolean): void {
    this.modelVeto = veto;
  }

  private isUsable(model: ModelInfo): boolean {
    if (this.modelVeto?.(model)) return false;
    if (!this.availableProviders.has(model.provider)) return false;
    const valid = this.validatedIds.get(model.provider);
    return !valid || valid.has(normalizeModelId(model.id));
  }

  /**
   * Whether a model somebody named may be asked. At OpenRouter only those on the account's own list: one
   * pinned while there were credits costs money that is not there, and one its privacy settings rule out
   * is not for Cascade to try.
   */
  private isOffered(model: ModelInfo): boolean {
    return model.provider !== 'openrouter' || (this.validatedIds.get('openrouter')?.has(normalizeModelId(model.id)) ?? false);
  }

  /**
   * Permanently drop a model from the available set for this session. Used by
   * the router's 404 / "model not found" self-heal so a dead id is never
   * selected again after it fails once.
   */
  removeModel(id: string): void {
    this.availableModels.delete(id);
  }

  /** Look up an available model by exact id (post-discovery/pricing lookups). */
  getModelById(id: string): ModelInfo | undefined {
    const m = this.availableModels.get(id);
    return m && this.availableProviders.has(m.provider) ? m : undefined;
  }

  getAvailableModelsForProvider(provider: ProviderType): ModelInfo[] {
    const models = new Map<string, ModelInfo>();
    for (const model of this.availableModels.values()) {
      if (model.provider === provider && this.availableProviders.has(provider)) {
        models.set(model.id, model);
      }
    }
    return [...models.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  selectForTier(
    tier: TierRole,
    overrideModelId?: string,
    requireVision = false,
  ): ModelInfo | null {
    if (overrideModelId) {
      let model = this.availableModels.get(overrideModelId);
      if (!model) {
        model = this.resolveDynamicModel(overrideModelId);
      }
      if (model && this.availableProviders.has(model.provider) && this.isOffered(model)) return model;
      return null;
    }

    if (requireVision) {
      return this.selectVisionModel();
    }

    const priority = this.getPriorityList(tier);
    const inChain = priority
      .map((key) => this.availableModels.get(key))
      .filter((m): m is ModelInfo => !!m && this.isUsable(m));
    const fromChain = inChain.find((m) => !excludedFromAuto(m));
    if (fromChain) return fromChain;

    const [chosen] = this.openRouterFor(priority);
    if (chosen) return chosen;

    // Fallback: any model from available providers, one still in service first.
    const usable = [...this.availableModels.values()].filter((m) => this.isUsable(m));
    return usable.find((m) => !excludedFromAuto(m)) ?? inChain[0] ?? usable[0] ?? null;
  }

  selectVisionModel(): ModelInfo | null {
    return this.visionModels()[0] ?? null;
  }

  /**
   * Every usable vision-capable model, best first: the order
   * selectVisionModel() picks from, for a caller that has to weigh something
   * else too, such as what a call may cost.
   */
  visionModels(): ModelInfo[] {
    const out = new Map<string, ModelInfo>();
    // isUsable(), not a bare provider check: this path resolves EVERY
    // vision-required call, and reading only `availableProviders` made it the
    // one selection route that ignored both the model veto (so a credential
    // whose quota is gone still got handed the image) and validatedIds.
    for (const key of VISION_MODEL_PRIORITY) {
      const model = this.availableModels.get(key);
      if (model && this.isUsable(model) && model.isVisionCapable) out.set(model.id, model);
    }
    for (const model of this.openRouterFor(VISION_MODEL_PRIORITY, (m) => m.isVisionCapable)) out.set(model.id, model);
    // VISION_MODEL_PRIORITY only covers the bundled static catalog — a
    // vision-capable model that's discovered live (GitHub Models has no
    // static catalog entries at all; a locally-discovered Ollama vision tag
    // like llava is in the same position) is otherwise invisible here even
    // when it's the only vision-capable model actually available, and this is
    // the sole path a vision-required call resolves through — it runs before
    // any explicit tier/vision override is even consulted. Same worst-case
    // widening selectForTier() and getNextFallback() already apply elsewhere.
    for (const model of this.availableModels.values()) {
      if (this.isUsable(model) && model.isVisionCapable && !out.has(model.id)) out.set(model.id, model);
    }
    return preferActive([...out.values()]);
  }

  getNextFallback(currentModelId: string, tier: TierRole): ModelInfo | null {
    const priority = this.getPriorityList(tier);
    const currentIdx = priority.indexOf(currentModelId);

    // The failed model IS in the tier's static priority chain (e.g. a
    // bundled-catalog model like gpt-4o) — walk the remaining static entries
    // first, same as before. currentIdx === -1 (every dynamically-resolved
    // pin: an explicit `azure:…`/`openai-compatible:…`/
    // Ollama-tag override, or a live-discovered model the bundled catalog
    // doesn't know about) skips straight past this loop to the widening below.
    // A failover is the worst moment to land on a model its provider is
    // shutting down, so in-service models are tried first on both walks.
    if (currentIdx !== -1) {
      let phasedOut: ModelInfo | null = null;
      for (let i = currentIdx + 1; i < priority.length; i++) {
        const key = priority[i]!;
        const model = this.availableModels.get(key);
        if (!model || !this.isUsable(model)) continue;
        if (!excludedFromAuto(model)) return model;
        phasedOut ??= model;
      }
      const widened = this.widenedFallback(currentModelId, true, priority);
      if (widened) return widened;
      if (phasedOut) return phasedOut;
    }

    // Reached either because the failed model was never in the static chain
    // at all, OR because it was but every remaining static entry is also
    // unavailable (e.g. a mixed OpenAI + GitHub Models config where OpenAI's
    // own failure just took out the rest of that chain too). Either way,
    // don't report "no fallback" while another configured provider could
    // still serve the tier — fall to any other usable model, the same
    // worst-case widening selectForTier() already uses.
    return this.widenedFallback(currentModelId, true, priority) ?? this.widenedFallback(currentModelId, false, priority);
  }

  /** Any other usable model; with `activeOnly`, only ones still in service. */
  private widenedFallback(currentModelId: string, activeOnly: boolean, priority: readonly string[]): ModelInfo | null {
    for (const [id, model] of this.availableModels) {
      if (id === currentModelId || !this.isUsable(model)) continue;
      if (activeOnly && excludedFromAuto(model)) continue;
      // Of the hundreds there, not whichever is listed first.
      if (model.provider === 'openrouter') return this.openRouterFor(priority, (m) => m.id !== currentModelId)[0] ?? model;
      return model;
    }
    return null;
  }

  private getPriorityList(tier: TierRole): string[] {
    switch (tier) {
      case 'T1': return T1_MODEL_PRIORITY;
      case 'T2': return T2_MODEL_PRIORITY;
      case 'T3': return T3_MODEL_PRIORITY;
    }
  }

  getAllAvailableModels(): ModelInfo[] {
    return Array.from(this.availableModels.values()).filter(m =>
      this.availableProviders.has(m.provider),
    );
  }

  /**
   * The available models a call could be routed to right now: the same set
   * narrowed by isUsable(), so a model under the veto (a credential in backoff
   * or out for the run) or one its provider did not confirm is left out.
   */
  getUsableModels(): ModelInfo[] {
    return Array.from(this.availableModels.values()).filter((m) => this.isUsable(m));
  }

  /**
   * Returns all available models eligible for the given tier, ordered by the
   * tier's priority chain. Use this as the candidate set for scored selection.
   */
  getCandidatesForTier(tier: TierRole): ModelInfo[] {
    const priority = this.getPriorityList(tier);
    const candidates: ModelInfo[] = [];
    for (const key of priority) {
      const model = this.availableModels.get(key);
      if (model && this.isUsable(model)) {
        candidates.push(model);
      }
    }
    // Live-discovered models the provider actually serves but that aren't in the
    // static priority chain (e.g. a newly released Gemini flash) — include them
    // for the providers this tier already routes to, so AUTO ranking can pick a
    // newer, better-value model instead of only ever seeing the bundled catalog.
    if (this.discovered.size) {
      const tierProviders = new Set<ProviderType>();
      for (const key of priority) { const m = MODELS[key]; if (m) tierProviders.add(m.provider); }
      // A plan's models have no place in the bundled chains; when signed in
      // they are the account's own list, and compete as discovered models.
      for (const plan of ['chatgpt', 'copilot', 'huggingface'] as const) if (this.availableProviders.has(plan)) tierProviders.add(plan);
      const have = new Set(candidates.map((c) => c.id));
      const found: ModelInfo[] = [];
      for (const model of this.availableModels.values()) {
        if (have.has(model.id)) continue;
        if (!this.discovered.has(normalizeModelId(model.id))) continue;
        // Not a general-purpose pick: Cascade Auto routed a coding section to gpt-6.1-sol-healthcare.
        if (isSpecialistVariant(model.id)) continue;
        if (tierProviders.has(model.provider) && this.isUsable(model)) found.push(model);
      }
      // A dated snapshot steps aside only for its alias in THIS tier's pool: an alias that is
      // listed elsewhere, or not usable here, replaces nothing (Codex on #408).
      const inTier = new Set([...candidates, ...found].map((m) => m.id));
      for (const model of found) {
        const alias = model.id.replace(DATED_SNAPSHOT, '');
        if (alias !== model.id && inTier.has(alias)) continue;
        candidates.push(model);
      }
    }
    // OpenRouter lists hundreds, most of which no benchmark knows: those that suit the tier compete, not all.
    // Free ones keep out of the way of what the person pays for by use: costing nothing, they would win work
    // from better models, and who runs them may keep what is asked.
    const paying = candidates.some((m) => !costsNothing(m));
    candidates.push(...this.openRouterFor(priority).filter((m) => !paying || !costsNothing(m)));
    // Local-only tier: when the only available provider is Ollama, widen the
    // candidate set to EVERY available local model — including ones discovered
    // from Ollama that aren't in the static priority chain — so "best available
    // local model" can actually be selected for the task.
    const localOnly = this.availableProviders.size > 0 &&
      Array.from(this.availableProviders).every((p) => p === 'ollama');
    if (localOnly) {
      for (const model of this.availableModels.values()) {
        if (model.isLocal && this.availableProviders.has(model.provider) &&
            !candidates.some((c) => c.id === model.id)) {
          candidates.push(model);
        }
      }
    }
    return preferActive(candidates);
  }

  private openRouterFor(chain: readonly string[], fits: (model: ModelInfo) => boolean = () => true): ModelInfo[] {
    if (!this.availableProviders.has('openrouter')) return [];
    const usable = [...this.availableModels.values()].filter((m) => m.provider === 'openrouter' && this.isUsable(m) && fits(m));
    return openRouterChoices(usable, chain, (m) => benchmarkScore01(m, 'mixed'));
  }

  isProviderAvailable(provider: ProviderType): boolean {
    return this.availableProviders.has(provider);
  }

  markProviderUnavailable(provider: ProviderType): void {
    this.availableProviders.delete(provider);
  }

  /**
   * Re-add a provider to the available set after it has recovered (e.g. after
   * a failover timeout expires or a successful call confirms recovery). Only
   * re-enables providers that were originally configured — callers should
   * guard against enabling providers that were never configured.
   */
  markProviderAvailable(provider: ProviderType): void {
    this.availableProviders.add(provider);
  }

  private resolveDynamicModel(overrideModelId: string): ModelInfo | undefined {
    let providerStr: ProviderType | null = null;
    let actualId = overrideModelId;

    if (overrideModelId.includes(':')) {
      const parts = overrideModelId.split(':');
      const prefix = parts[0]!.toLowerCase();
      const validProviders = ['anthropic', 'openai', 'gemini', 'azure', 'openai-compatible', 'openrouter', 'ollama', 'chatgpt', 'copilot', 'huggingface'];
      if (validProviders.includes(prefix)) {
        providerStr = prefix as ProviderType;
        actualId = parts.slice(1).join(':');
      }
    }

    // A model matching the STRIPPED id may already be registered under its
    // real id (e.g. an Azure deployment or an Ollama tag added via
    // addDynamicModel) with real pricing/context/tool-support metadata.
    // Prefer it over synthesizing a blank $0/generic placeholder below — this
    // is what previously discarded azureModelForDeployment()'s real model the
    // moment a user selected "azure:<deployment>" instead of the bare id.
    if (providerStr === 'huggingface') {
      const found = this.availableModels.get('huggingface:' + actualId);
      return found?.provider === 'huggingface' ? found : undefined;
    }
    const registered = this.availableModels.get(actualId);
    if (registered && (!providerStr || registered.provider === providerStr)) {
      return registered;
    }
    // A plan's models are registered as `chatgpt:<slug>` and `copilot:<id>`, because
    // each can equal an API model id and ids are the key of this map.
    if (providerStr && isPlanBilled({ provider: providerStr })) {
      const plan = this.availableModels.get(`${providerStr}:${actualId}`);
      if (plan) return plan;
    }

    if (!providerStr) {
      const lower = actualId.toLowerCase();
      // `vendor/model` is how OpenRouter names one; other gateways do too, and the first of them set up is asked as before.
      if (/^[\w.-]+\/[\w.:-]+$/.test(actualId) && !lower.endsWith('.gguf') && this.availableProviders.has('openrouter') && !this.availableProviders.has('openai-compatible')) providerStr = 'openrouter';
      else if (lower.includes('claude')) providerStr = 'anthropic';
      else if (lower.startsWith('gpt') || lower.startsWith('o1') || lower.startsWith('o3')) providerStr = 'openai';
      else if (lower.includes('gemini')) providerStr = 'gemini';
      // A `.gguf` filename or a filesystem path (POSIX `/` or Windows `\`, incl.
      // a `C:\…` absolute path) is an OpenAI-compatible / llama.cpp model id —
      // never an Ollama tag, which is always `family:tag`. Prefer the
      // OpenAI-compatible endpoint so a local model isn't mislabeled as Ollama
      // when both providers are configured.
      else if ((lower.endsWith('.gguf') || actualId.includes('/') || actualId.includes('\\')) && this.availableProviders.has('openai-compatible')) providerStr = 'openai-compatible';
      else if (this.availableProviders.has('ollama')) providerStr = 'ollama';
      else if (this.availableProviders.has('openai-compatible')) providerStr = 'openai-compatible';
      else if (this.availableProviders.size === 1) providerStr = Array.from(this.availableProviders)[0]!;
    }

    // OpenRouter's have a prefix too. Its list is complete: what is not on it is not made up here.
    if (providerStr === 'openrouter') return this.availableModels.get(`${OPENROUTER_MODEL_PREFIX}${actualId}`);
    if (providerStr && this.availableProviders.has(providerStr)) {
      // Resolve pricing for the synthesised entry: a `provider:model` override
      // the catalogue has never heard of used to be born at $0/$0, which read
      // as "free" everywhere downstream.
      const dynamicModel: ModelInfo = withResolvedPricing({
        id: isPlanBilled({ provider: providerStr }) ? `${providerStr}:${actualId}` : actualId,
        name: actualId,
        ...(isPlanBilled({ provider: providerStr }) ? { baseModelId: actualId } : {}),
        provider: providerStr,
        contextWindow: 128_000,
        isVisionCapable: false,
        inputCostPer1kTokens: 0,
        outputCostPer1kTokens: 0,
        maxOutputTokens: 8_000,
        supportsStreaming: true,
        isLocal: providerStr === 'ollama',
      });
      this.addDynamicModel(dynamicModel);
      return dynamicModel;
    }
    return undefined;
  }
}

/** A trailing release date: `-2026-03-05`, or `-20260305`. */
const DATED_SNAPSHOT = /-(?:\d{4}-\d{2}-\d{2}|\d{8})$/;

/**
 * A model tuned for one domain or one job rather than general work: right when a user pins
 * it, wrong as an automatic pick for whatever a subtask happens to be.
 */
export function isSpecialistVariant(id: string): boolean {
  return /-(?:healthcare|medical|clinical|legal|finance|search-api)(?:-|$)/i.test(id);
}
