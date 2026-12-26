import { describe, it, expect } from 'vitest';
import { ModelSelector } from './selector.js';
import type { ModelInfo } from '../../types.js';

function ocModel(id: string): ModelInfo {
  return {
    id, name: id, provider: 'openai-compatible',
    contextWindow: 32_000, isVisionCapable: false,
    inputCostPer1kTokens: 0, outputCostPer1kTokens: 0,
    maxOutputTokens: 4_000, supportsStreaming: true, isLocal: false,
  };
}

describe('ModelSelector — provider attribution for local models', () => {
  it('attributes a configured .gguf model to openai-compatible, not ollama, when both are configured', () => {
    const selector = new ModelSelector(new Set(['ollama', 'openai-compatible']));
    const m = selector.selectForTier('T3', 'gemma-4-12b-it-Q4_K_M.gguf');
    expect(m).not.toBeNull();
    expect(m!.provider).toBe('openai-compatible');
  });

  it('still attributes an Ollama-style family:tag id to ollama', () => {
    const selector = new ModelSelector(new Set(['ollama', 'openai-compatible']));
    expect(selector.selectForTier('T1', 'gemma4:31b')!.provider).toBe('ollama');
    expect(selector.selectForTier('T2', 'qwen3.6:35b')!.provider).toBe('ollama');
  });

  it('prefers an exact discovered model id over the heuristic', () => {
    const selector = new ModelSelector(new Set(['ollama', 'openai-compatible']));
    selector.addDynamicModel(ocModel('mistral-7b-instruct'));
    expect(selector.selectForTier('T2', 'mistral-7b-instruct')!.provider).toBe('openai-compatible');
  });

  it('attributes a full Windows .gguf path to openai-compatible', () => {
    const selector = new ModelSelector(new Set(['ollama', 'openai-compatible']));
    const m = selector.selectForTier('T3', 'C:\\models\\gemma-4-12b-it-Q4_K_M.gguf');
    expect(m).not.toBeNull();
    expect(m!.provider).toBe('openai-compatible');
    expect(m!.id).toBe('C:\\models\\gemma-4-12b-it-Q4_K_M.gguf');
  });

  it('honors an explicit provider prefix', () => {
    const selector = new ModelSelector(new Set(['ollama', 'openai-compatible']));
    expect(selector.selectForTier('T3', 'openai-compatible:some-model')!.provider).toBe('openai-compatible');
  });

  it('prefers an already-registered model over a blank synthetic one when addressed with a "provider:id" override', () => {
    const selector = new ModelSelector(new Set(['azure']));
    const real: ModelInfo = {
      id: 'gpt-5.4-mini', name: 'Prod GPT-5.4-mini', provider: 'azure',
      contextWindow: 128_000, isVisionCapable: false,
      inputCostPer1kTokens: 0.0025, outputCostPer1kTokens: 0.01,
      maxOutputTokens: 16_000, supportsStreaming: true, isLocal: false, supportsToolUse: true,
    };
    selector.addDynamicModel(real);
    const m = selector.selectForTier('T1', 'azure:gpt-5.4-mini');
    expect(m).toBe(real);
    expect(m!.inputCostPer1kTokens).toBeGreaterThan(0);
  });

  it('still synthesizes a placeholder when no registered model matches the stripped id', () => {
    const selector = new ModelSelector(new Set(['azure']));
    const m = selector.selectForTier('T1', 'azure:some-other-deployment');
    expect(m).not.toBeNull();
    expect(m!.id).toBe('some-other-deployment');
    expect(m!.provider).toBe('azure');
  });
});

function geminiModel(id: string): ModelInfo {
  return {
    id, name: id, provider: 'gemini',
    contextWindow: 1_000_000, isVisionCapable: true,
    inputCostPer1kTokens: 0, outputCostPer1kTokens: 0,
    maxOutputTokens: 8_000, supportsStreaming: true, isLocal: false,
  };
}

describe('ModelSelector — provider model validation (discovery)', () => {
  it('auto-selection only ever picks a validated model, never an un-validated one', () => {
    const selector = new ModelSelector(new Set(['gemini']));
    selector.addDynamicModel(geminiModel('gemini-real'));
    selector.addDynamicModel(geminiModel('gemini-phantom'));
    selector.setValidatedModels('gemini', ['gemini-real']);

    for (const tier of ['T1', 'T2', 'T3'] as const) {
      const m = selector.selectForTier(tier);
      expect(m, tier).not.toBeNull();
      expect(m!.id, tier).toBe('gemini-real');
    }
  });

  it('normalizes ids so a "models/" prefix matches the bare id', () => {
    const selector = new ModelSelector(new Set(['gemini']));
    selector.addDynamicModel(geminiModel('gemini-2.5-flash'));
    selector.setValidatedModels('gemini', ['models/gemini-2.5-flash']);
    expect(selector.selectForTier('T3')!.id).toBe('gemini-2.5-flash');
  });

  it('without validation, selection is unchanged (no filtering)', () => {
    const selector = new ModelSelector(new Set(['gemini']));
    selector.addDynamicModel(geminiModel('gemini-phantom'));
    expect(selector.selectForTier('T3')).not.toBeNull();
  });

  it('an empty discovery result is ignored (keeps the static catalog usable)', () => {
    const selector = new ModelSelector(new Set(['gemini']));
    selector.addDynamicModel(geminiModel('gemini-real'));
    selector.setValidatedModels('gemini', []);
    expect(selector.selectForTier('T3')).not.toBeNull();
  });

  it('lets a live-discovered non-catalog model compete in AUTO tier candidates', () => {
    const selector = new ModelSelector(new Set(['gemini']));
    const futureModel = 'gemini-9-flash';
    expect(selector.getCandidatesForTier('T3').some((m) => m.id === futureModel)).toBe(false);
    selector.addDynamicModel(geminiModel(futureModel));
    expect(selector.getCandidatesForTier('T3').some((m) => m.id === futureModel)).toBe(true);
  });
});

describe('ModelSelector — explicit tier pin whose model id contains a slash', () => {
  it('resolves a "provider:owner/model" pin to the right provider and id', () => {
    const selector = new ModelSelector(new Set(['openai-compatible', 'anthropic']));
    const m = selector.selectForTier('T1', 'openai-compatible:openai/gpt-4o');
    expect(m).not.toBeNull();
    expect(m!.provider).toBe('openai-compatible');
    expect(m!.id).toBe('openai/gpt-4o');
  });

  it('keeps the whole owner/model id even when the prefix split could swallow it', () => {
    const selector = new ModelSelector(new Set(['openai-compatible', 'anthropic']));
    const m = selector.selectForTier('T2', 'openai-compatible:meta/Llama-3.3-70B-Instruct');
    expect(m!.id).toBe('meta/Llama-3.3-70B-Instruct');
    expect(m!.provider).toBe('openai-compatible');
  });

  it('does not synthesize a pin when the named provider is not configured', () => {
    const selector = new ModelSelector(new Set(['anthropic']));
    expect(selector.selectForTier('T1', 'openai-compatible:openai/gpt-4o')).toBeNull();
  });
});

describe('ModelSelector — a live-discovered model stays out of Cascade Auto scoring', () => {
  it('a discovered model whose provider has no static catalog entry never enters the scored pool', () => {
    const selector = new ModelSelector(new Set(['openai-compatible', 'gemini']));
    selector.addDynamicModel({
      id: 'openai/gpt-4o', name: 'OpenAI GPT-4o', provider: 'openai-compatible',
      contextWindow: 128_000, isVisionCapable: true,
      inputCostPer1kTokens: 0, outputCostPer1kTokens: 0, pricingUnknown: false,
      maxOutputTokens: 4_000, supportsStreaming: true, supportsToolUse: true, isLocal: false,
    });
    for (const tier of ['T1', 'T2', 'T3'] as const) {
      expect(selector.getCandidatesForTier(tier).some((m) => m.provider === 'openai-compatible'), tier).toBe(false);
    }
    expect(selector.selectForTier('T1', 'openai-compatible:openai/gpt-4o')!.provider).toBe('openai-compatible');
  });
});

describe('ModelSelector — getNextFallback for a dynamically-resolved pin', () => {
  it('falls over to another usable model when the failed id is not in the static priority chain', () => {
    const selector = new ModelSelector(new Set(['openai-compatible', 'anthropic']));
    selector.addDynamicModel({
      id: 'openai/gpt-4o', name: 'OpenAI GPT-4o', provider: 'openai-compatible',
      contextWindow: 128_000, isVisionCapable: true,
      inputCostPer1kTokens: 0, outputCostPer1kTokens: 0, pricingUnknown: false,
      maxOutputTokens: 4_000, supportsStreaming: true, supportsToolUse: true, isLocal: false,
    });
    const fallback = selector.getNextFallback('openai/gpt-4o', 'T1');
    expect(fallback).not.toBeNull();
    expect(fallback!.provider).toBe('anthropic');
  });

  it('still returns null when no other provider has anything usable', () => {
    const selector = new ModelSelector(new Set(['openai-compatible']));
    selector.addDynamicModel({
      id: 'openai/gpt-4o', name: 'OpenAI GPT-4o', provider: 'openai-compatible',
      contextWindow: 128_000, isVisionCapable: true,
      inputCostPer1kTokens: 0, outputCostPer1kTokens: 0, pricingUnknown: false,
      maxOutputTokens: 4_000, supportsStreaming: true, supportsToolUse: true, isLocal: false,
    });
    expect(selector.getNextFallback('openai/gpt-4o', 'T1')).toBeNull();
  });

  it('leaves the existing priority-chain walk unchanged for a statically-known model', () => {
    const selector = new ModelSelector(new Set(['anthropic', 'openai', 'gemini']));
    const next = selector.getNextFallback('claude-opus-4', 'T1');
    expect(next).not.toBeNull();
    expect(next!.id).not.toBe('claude-opus-4');
  });

  it('falls to a dynamic model when a STATIC model fails and the rest of its chain is also unusable', () => {
    const selector = new ModelSelector(new Set(['openai-compatible']));
    selector.addDynamicModel({
      id: 'openai/gpt-4o', name: 'OpenAI GPT-4o (via a local endpoint)', provider: 'openai-compatible',
      contextWindow: 128_000, isVisionCapable: true,
      inputCostPer1kTokens: 0, outputCostPer1kTokens: 0, pricingUnknown: false,
      maxOutputTokens: 4_000, supportsStreaming: true, supportsToolUse: true, isLocal: false,
    });
    const fallback = selector.getNextFallback('gpt-4o', 'T1');
    expect(fallback).not.toBeNull();
    expect(fallback!.provider).toBe('openai-compatible');
  });
});

describe('ModelSelector — selectVisionModel for a dynamically-discovered model', () => {
  it('finds a live-discovered vision-capable model when nothing in the static priority list matches', () => {
    const selector = new ModelSelector(new Set(['openai-compatible']));
    selector.addDynamicModel({
      id: 'openai/gpt-4o', name: 'OpenAI GPT-4o', provider: 'openai-compatible',
      contextWindow: 128_000, isVisionCapable: true,
      inputCostPer1kTokens: 0, outputCostPer1kTokens: 0, pricingUnknown: false,
      maxOutputTokens: 4_000, supportsStreaming: true, supportsToolUse: true, isLocal: false,
    });
    const vision = selector.selectVisionModel();
    expect(vision).not.toBeNull();
    expect(vision!.provider).toBe('openai-compatible');
    expect(vision!.id).toBe('openai/gpt-4o');
  });

  it('ignores a dynamically-discovered model with no vision capability', () => {
    const selector = new ModelSelector(new Set(['openai-compatible']));
    selector.addDynamicModel({
      id: 'meta/Llama-3.3-70B-Instruct', name: 'Llama 3.3 70B', provider: 'openai-compatible',
      contextWindow: 128_000, isVisionCapable: false,
      inputCostPer1kTokens: 0, outputCostPer1kTokens: 0, pricingUnknown: false,
      maxOutputTokens: 4_000, supportsStreaming: true, supportsToolUse: true, isLocal: false,
    });
    expect(selector.selectVisionModel()).toBeNull();
  });

  it('still prefers the static VISION_MODEL_PRIORITY list when it has a match', () => {
    const selector = new ModelSelector(new Set(['anthropic', 'openai-compatible']));
    selector.addDynamicModel({
      id: 'openai/gpt-4o', name: 'OpenAI GPT-4o', provider: 'openai-compatible',
      contextWindow: 128_000, isVisionCapable: true,
      inputCostPer1kTokens: 0, outputCostPer1kTokens: 0, pricingUnknown: false,
      maxOutputTokens: 4_000, supportsStreaming: true, supportsToolUse: true, isLocal: false,
    });
    const vision = selector.selectVisionModel();
    expect(vision).not.toBeNull();
    expect(vision!.provider).toBe('anthropic');
  });

  it('lists every usable vision model, the priority list first, each once', () => {
    const selector = new ModelSelector(new Set(['anthropic', 'openai-compatible']));
    const discovered = (id: string, isVisionCapable: boolean): ModelInfo => ({
      id, name: id, provider: 'openai-compatible', contextWindow: 128_000, isVisionCapable,
      inputCostPer1kTokens: 0, outputCostPer1kTokens: 0, pricingUnknown: false,
      maxOutputTokens: 4_000, supportsStreaming: true, supportsToolUse: true, isLocal: false,
    });
    selector.addDynamicModel(discovered('openai/gpt-4o', true));
    selector.addDynamicModel(discovered('meta/llama-text-only', false));
    const ids = selector.visionModels().map((m) => m.id);
    // The static list's anthropic entries lead; the discovered one follows; the text-only one is absent.
    expect(ids[0]).toBe(selector.selectVisionModel()!.id);
    expect(selector.visionModels().slice(0, ids.indexOf('openai/gpt-4o')).every((m) => m.provider === 'anthropic')).toBe(true);
    expect(ids).toContain('openai/gpt-4o');
    expect(ids).not.toContain('meta/llama-text-only');
    expect(new Set(ids).size).toBe(ids.length);
  });
});
describe('ModelSelector — Cascade Auto picks general models', () => {
  const openai = (id: string): ModelInfo => ({ ...geminiModel(id), provider: 'openai' });

  it('leaves domain variants out of the automatic candidates (a coding section went to a healthcare model)', async () => {
    const { isSpecialistVariant } = await import('./selector.js');
    expect(isSpecialistVariant('gpt-6.1-sol-healthcare')).toBe(true);
    expect(isSpecialistVariant('gpt-6.2-astra-healthcare')).toBe(true);
    expect(isSpecialistVariant('gpt-5-search-api-2025-10-14')).toBe(true);
    expect(isSpecialistVariant('gpt-6.1-sol')).toBe(false);
    const selector = new ModelSelector(new Set(['openai']));
    selector.addDynamicModel(openai('gpt-6.1-sol-healthcare'));
    selector.addDynamicModel(openai('gpt-9-general'));
    for (const tier of ['T1', 'T2', 'T3'] as const) {
      const ids = selector.getCandidatesForTier(tier).map((m) => m.id);
      expect(ids, tier).not.toContain('gpt-6.1-sol-healthcare');
      expect(ids, tier).toContain('gpt-9-general');
    }
  });

  it('leaves out a dated snapshot when its alias is available, but keeps a lone snapshot', () => {
    const selector = new ModelSelector(new Set(['openai']));
    selector.addDynamicModel(openai('gpt-9-general'));
    selector.addDynamicModel(openai('gpt-9-general-2026-03-05'));
    selector.addDynamicModel(openai('gpt-9-other-2026-03-05'));
    const ids = selector.getCandidatesForTier('T3').map((m) => m.id);
    expect(ids).toContain('gpt-9-general');
    expect(ids).not.toContain('gpt-9-general-2026-03-05');
    expect(ids).toContain('gpt-9-other-2026-03-05');
  });

  it('keeps a snapshot whose alias is not in this tier\'s pool (Codex on #408)', async () => {
    const { MODELS } = await import('../../constants.js');
    const selector = new ModelSelector(new Set(['openai']));
    const t3 = new Set(selector.getCandidatesForTier('T3').map((m) => m.id));
    // A bundled OpenAI model that this tier does not route to.
    const alias = Object.values(MODELS).find((m) => m.provider === 'openai' && !t3.has(m.id))!.id;
    selector.addDynamicModel(openai(`${alias}-2026-03-05`));
    const ids = selector.getCandidatesForTier('T3').map((m) => m.id);
    expect(ids).not.toContain(alias);
    expect(ids).toContain(`${alias}-2026-03-05`);
  });

  it('keeps a snapshot whose alias is listed but not usable on this account (Codex on #408)', () => {
    const selector = new ModelSelector(new Set(['openai']));
    // The catalog's gpt-5.4-mini is listed, but discovery confirmed only the dated snapshot.
    selector.addDynamicModel(openai('gpt-5.4-mini-2026-03-05'));
    selector.setValidatedModels('openai', ['gpt-5.4-mini-2026-03-05']);
    const ids = selector.getCandidatesForTier('T3').map((m) => m.id);
    expect(ids).not.toContain('gpt-5.4-mini');
    expect(ids).toContain('gpt-5.4-mini-2026-03-05');
  });
});

describe('free models at OpenRouter', () => {
  const model = (provider: ModelInfo['provider'], id: string, more: Partial<ModelInfo> = {}): ModelInfo => ({
    id, name: id, provider, contextWindow: 200_000, isVisionCapable: false, inputCostPer1kTokens: 0, outputCostPer1kTokens: 0,
    maxOutputTokens: 32_000, supportsStreaming: true, isLocal: false, supportsToolUse: true, pricingUnknown: false, ...more,
  });
  const free = model('openrouter', 'openrouter:z-ai/glm-5.3:free', { baseModelId: 'z-ai/glm-5.3:free' });
  const choices = (...models: ModelInfo[]): string[] => {
    const selector = new ModelSelector(new Set(models.map((m) => m.provider)));
    for (const m of models) selector.addDynamicModel(m);
    for (const provider of new Set(models.map((m) => m.provider))) selector.setValidatedModels(provider, models.filter((m) => m.provider === provider).map((m) => m.id));
    return selector.getCandidatesForTier('T1').map((m) => m.id);
  };

  it('are chosen where there is nothing else, or nothing that is paid by use', () => {
    expect(choices(free)).toEqual([free.id]);
    expect(choices(free, model('copilot', 'copilot:auto'))).toContain(free.id);
  });

  it('do not win over a model somebody has a key for, because they cost nothing', () => {
    expect(choices(free, model('openai', 'gpt-6.2-sol', { inputCostPer1kTokens: 0.002, outputCostPer1kTokens: 0.01 }))).toEqual(['gpt-6.2-sol']);
  });

  it('are all there is for an account without credits, whatever was pinned before', () => {
    const selector = new ModelSelector(new Set(['openrouter']));
    selector.addDynamicModel(free);
    selector.setValidatedModels('openrouter', [free.id]);
    expect(selector.selectForTier('T1', 'openrouter:z-ai/glm-5.3:free')?.id).toBe(free.id);
    // Paid, bought with the account that was there before; and the same without the provider's name.
    expect(selector.selectForTier('T1', 'openrouter:openai/gpt-6.2-sol')).toBeNull();
    expect(selector.selectForTier('T1', 'openai/gpt-6.2-sol')).toBeNull();
    // On a list from before, and not on the one of now.
    selector.addDynamicModel(model('openrouter', 'openrouter:vendor/was-here'));
    expect(selector.selectForTier('T1', 'openrouter:vendor/was-here')).toBeNull();
    expect(selector.selectForTier('T1', 'vendor/was-here')).toBeNull();
  });

  it("stay apart from another endpoint's models of the same id", () => {
    const selector = new ModelSelector(new Set(['openrouter', 'openai-compatible']));
    const mine = model('openai-compatible', 'z-ai/glm-5.3:free', { contextWindow: 32_000 });
    selector.addDynamicModel(mine);
    selector.addDynamicModel(free);
    selector.setValidatedModels('openrouter', [free.id]);
    expect(selector.selectForTier('T1', 'z-ai/glm-5.3:free')).toBe(mine);
    expect(selector.selectForTier('T1', 'openai-compatible:z-ai/glm-5.3:free')).toBe(mine);
    expect(selector.selectForTier('T1', 'openrouter:z-ai/glm-5.3:free')).toBe(free);
    expect(selector.selectForTier('T1', 'openrouter:openrouter:z-ai/glm-5.3:free')).toBe(free);
  });

  it('leave it to what is bought there, once there are credits', () => {
    expect(choices(free, model('openrouter', 'openrouter:openai/gpt-6.2-sol', { inputCostPer1kTokens: 0.002, outputCostPer1kTokens: 0.01 }))).toEqual(['openrouter:openai/gpt-6.2-sol']);
  });
});
