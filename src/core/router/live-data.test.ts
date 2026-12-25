// ─────────────────────────────────────────────
//  Cascade AI — Live data provider + 404 detection
// ─────────────────────────────────────────────

import { describe, expect, it, vi, afterEach, beforeEach } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { LiveDataProvider, normalizeModelId } from './live-data.js';
import { isModelNotFoundError } from './index.js';
import { benchmarkScore01, setBenchmarkLiveProvider } from './benchmarks.js';
import { MODELS } from '../../constants.js';
import { resolveModelPricing } from '../../utils/cost.js';

const SNAPSHOT_URL_FRAGMENT = 'benchmark-data.json';
const OPENROUTER_FRAGMENT = 'openrouter.ai';

function snapshotResponse() {
  return {
    ok: true,
    json: async () => ({
      generatedAt: '2099-01-01T00:00:00.000Z',
      source: 'test',
      families: { 'claude-opus-4.8': { code: 99, analysis: 99, creative: 99, data: 99 } },
    }),
  };
}

function pricingResponse() {
  return {
    ok: true,
    json: async () => ({
      data: [
        {
          id: 'google/gemini-2.5-flash',
          pricing: { prompt: '0.0000003', completion: '0.0000025' },
          context_length: 1_048_576,
          supported_parameters: ['tools', 'temperature'],
          architecture: { input_modalities: ['text', 'image'] },
        },
        {
          id: 'openai/gpt-4o',
          pricing: { prompt: '0.0000025', completion: '0.00001' },
          context_length: 128_000,
          supported_parameters: ['temperature'],
        },
      ],
    }),
  };
}

function routedFetch(opts: { snapshot?: boolean; pricing?: boolean } = {}) {
  return vi.fn(async (url: string) => {
    const u = String(url);
    if (u.includes(SNAPSHOT_URL_FRAGMENT)) {
      if (opts.snapshot === false) throw new Error('offline');
      return snapshotResponse() as unknown as Response;
    }
    if (u.includes(OPENROUTER_FRAGMENT)) {
      if (opts.pricing === false) throw new Error('offline');
      return pricingResponse() as unknown as Response;
    }
    throw new Error(`unexpected url ${u}`);
  });
}

let cacheFile: string;

beforeEach(async () => {
  cacheFile = path.join(os.tmpdir(), `cascade-livedata-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
});

afterEach(async () => {
  vi.unstubAllGlobals();
  setBenchmarkLiveProvider(null);
  await fs.rm(cacheFile, { force: true });
});

describe('normalizeModelId', () => {
  it('strips vendor prefixes and date / preview suffixes', () => {
    expect(normalizeModelId('google/gemini-2.5-flash')).toBe('gemini-2.5-flash');
    expect(normalizeModelId('claude-haiku-4-5-20251001')).toBe('claude-haiku-4-5');
    expect(normalizeModelId('gemini-2.5-flash-preview-04-17')).toBe('gemini-2.5-flash');
    expect(normalizeModelId('llama3.2:3b')).toBe('llama3.2');
  });
});

describe('LiveDataProvider — live fetch', () => {
  it('fetches quality + pricing and reports source "live"', async () => {
    vi.stubGlobal('fetch', routedFetch());
    const ld = new LiveDataProvider({ cacheFile, refreshHours: 24 });
    await ld.refresh(true);

    expect(ld.getDataSource()).toBe('live');
    expect(ld.getQualityProfile('claude-opus-4.8')?.code).toBe(99);
    expect(ld.hasLivePricing()).toBe(true);

    const price = ld.getLivePrice('gemini-2.5-flash');
    expect(price?.input).toBeCloseTo(0.0003, 6);
    expect(price?.output).toBeCloseTo(0.0025, 6);
  });

  it('applies live pricing to a copy without mutating the shared catalog', async () => {
    vi.stubGlobal('fetch', routedFetch());
    const ld = new LiveDataProvider({ cacheFile });
    await ld.refresh(true);

    const original = MODELS['gemini-2.5-flash']!;
    const before = original.outputCostPer1kTokens;
    const [updated] = ld.applyLivePricing([original]);
    expect(updated!.outputCostPer1kTokens).toBeCloseTo(0.0025, 6);
    expect(original.outputCostPer1kTokens).toBe(before);
  });

  it('stays quiet when the live quote matches the bundled dataset', async () => {
    vi.stubGlobal('fetch', routedFetch());
    const ld = new LiveDataProvider({ cacheFile });
    await ld.refresh(true);

    ld.applyLivePricing([MODELS['gpt-4o']!]);
    expect(ld.getPriceDisagreements()).toHaveLength(0);
  });

  it('takes the live price but RECORDS the disagreement when the two differ', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const u = String(url);
      if (u.includes(SNAPSHOT_URL_FRAGMENT)) return snapshotResponse() as unknown as Response;
      return {
        ok: true,
        json: async () => ({
          data: [{ id: 'openai/gpt-4o', pricing: { prompt: '0.000005', completion: '0.00002' } }],
        }),
      } as unknown as Response;
    }));
    const ld = new LiveDataProvider({ cacheFile });
    await ld.refresh(true);

    const [updated] = ld.applyLivePricing([MODELS['gpt-4o']!]);
    expect(updated!.inputCostPer1kTokens).toBeCloseTo(0.005, 6);

    const drift = ld.getPriceDisagreements();
    expect(drift).toHaveLength(1);
    expect(drift[0]!.modelId).toBe('gpt-4o');
    expect(drift[0]!.dataset.input).toBeCloseTo(0.0025, 6);
    expect(drift[0]!.live.input).toBeCloseTo(0.005, 6);
    expect(drift[0]!.ratio).toBeCloseTo(2, 3);
    expect(drift[0]!.datasetAsOf).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    ld.applyLivePricing([MODELS['gpt-4o']!]);
    expect(ld.getPriceDisagreements()).toHaveLength(1);
  });

  it('refuses a live $0 quote for a paid model — never re-introduces "free"', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const u = String(url);
      if (u.includes(SNAPSHOT_URL_FRAGMENT)) return snapshotResponse() as unknown as Response;
      return {
        ok: true,
        json: async () => ({
          data: [{ id: 'openai/gpt-4o', pricing: { prompt: '0', completion: '0' } }],
        }),
      } as unknown as Response;
    }));
    const ld = new LiveDataProvider({ cacheFile });
    await ld.refresh(true);

    const [updated] = ld.applyLivePricing([MODELS['gpt-4o']!]);
    expect(updated!.inputCostPer1kTokens).toBeGreaterThan(0);
    expect(updated!.outputCostPer1kTokens).toBeGreaterThan(0);
  });

  it('clears the unknown-price flag once a live price is applied', async () => {
    vi.stubGlobal('fetch', routedFetch());
    const ld = new LiveDataProvider({ cacheFile });
    await ld.refresh(true);

    const unpriced = {
      ...MODELS['gpt-4o']!,
      inputCostPer1kTokens: 0,
      outputCostPer1kTokens: 0,
      pricingUnknown: true,
    };
    const [updated] = ld.applyLivePricing([unpriced]);
    expect(updated!.pricingUnknown).toBe(false);
    expect(updated!.inputCostPer1kTokens).toBeCloseTo(0.0025, 6);
  });

  it('gives a dated snapshot with no price of its own that of the model it is one of', async () => {
    vi.stubGlobal('fetch', routedFetch());
    const ld = new LiveDataProvider({ cacheFile });
    await ld.refresh(true);
    const snapshot = { ...MODELS['gpt-4o']!, id: 'gpt-4o-2027-01-31', inputCostPer1kTokens: 0, outputCostPer1kTokens: 0, pricingUnknown: true };
    expect(ld.applyLivePricing([snapshot])[0]).toMatchObject({ id: 'gpt-4o-2027-01-31', pricingUnknown: false, inputCostPer1kTokens: expect.closeTo(0.0025, 6) });
    // An older one can have cost something else: a price of its own stands.
    const own = { ...snapshot, id: 'gpt-4o-2024-05-13', inputCostPer1kTokens: 0.005, outputCostPer1kTokens: 0.015, pricingUnknown: false };
    expect(ld.applyLivePricing([own])[0]!.inputCostPer1kTokens).toBe(0.005);
    expect(ld.applyLivePricing([{ ...snapshot, id: 'gpt-9-2027-01-31' }])[0]!.pricingUnknown).toBe(true);
  });

  it('scales the stamped cached-input rate with a live input rate, so cached input never costs more than uncached (Codex on #397)', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const u = String(url);
      if (u.includes(SNAPSHOT_URL_FRAGMENT)) return snapshotResponse() as unknown as Response;
      return {
        ok: true,
        json: async () => ({
          data: [{ id: 'openai/gpt-6.2-sol', pricing: { prompt: '0.00000005', completion: '0.00001' } }],
        }),
      } as unknown as Response;
    }));
    const ld = new LiveDataProvider({ cacheFile });
    await ld.refresh(true);

    // A copy, as a user's own model entry or a provider's listing makes one.
    const copied = { ...MODELS['gpt-6.2-sol']! };
    const [updated] = ld.applyLivePricing([copied]);
    expect(updated!.inputCostPer1kTokens).toBeCloseTo(0.00005, 9);
    // 0.0001 against the old 0.002 input: the same 5% of the live input.
    expect(updated!.cachedInputCostPer1kTokens).toBeCloseTo(0.0000025, 10);
    const rates = resolveModelPricing(updated!);
    expect(rates.cachedInput!).toBeLessThan(rates.input);
  });

  it('persists a cache that a fresh provider loads as source "cache"', async () => {
    vi.stubGlobal('fetch', routedFetch());
    await new LiveDataProvider({ cacheFile }).refresh(true);

    const reloaded = new LiveDataProvider({ cacheFile });
    await reloaded.load();
    expect(reloaded.getDataSource()).toBe('cache');
    expect(reloaded.getQualityProfile('claude-opus-4.8')?.code).toBe(99);
  });

  it('skips the network when the cache is still fresh', async () => {
    const fetch1 = routedFetch();
    vi.stubGlobal('fetch', fetch1);
    await new LiveDataProvider({ cacheFile, refreshHours: 24 }).refresh(true);
    const callsAfterSeed = fetch1.mock.calls.length;

    const fetch2 = routedFetch();
    vi.stubGlobal('fetch', fetch2);
    const ld = new LiveDataProvider({ cacheFile, refreshHours: 24 });
    await ld.refresh();
    expect(fetch2.mock.calls.length).toBe(0);
    expect(callsAfterSeed).toBeGreaterThan(0);
  });
});

describe('LiveDataProvider — capability facts (v0.15.0)', () => {
  it('captures context window, tool support, and modalities from the same catalog fetch', async () => {
    vi.stubGlobal('fetch', routedFetch());
    const ld = new LiveDataProvider({ cacheFile });
    await ld.refresh(true);

    expect(ld.hasCapabilities()).toBe(true);
    expect(ld.getCapability('gemini-2.5-flash')).toEqual({
      contextWindow: 1_048_576,
      supportsTools: true,
      inputModalities: ['text', 'image'],
    });
    expect(ld.getCapability('gpt-4o')?.supportsTools).toBe(false);
  });

  it('applyLiveCapabilities corrects copies without mutating the shared catalog', async () => {
    vi.stubGlobal('fetch', routedFetch());
    const ld = new LiveDataProvider({ cacheFile });
    await ld.refresh(true);

    const original = MODELS['gemini-2.5-flash']!;
    const beforeCtx = original.contextWindow;
    const [updated] = ld.applyLiveCapabilities([original]);
    expect(updated!.contextWindow).toBe(1_048_576);
    expect(updated!.supportsToolUse).toBe(true);
    expect(updated!.isVisionCapable).toBe(true);
    expect(original.contextWindow).toBe(beforeCtx);

    const stranger = { ...original, id: 'totally-unknown-model' };
    expect(ld.applyLiveCapabilities([stranger])[0]).toBe(stranger);
  });

  it('capabilities persist in the disk cache and reload', async () => {
    vi.stubGlobal('fetch', routedFetch());
    await new LiveDataProvider({ cacheFile }).refresh(true);

    const reloaded = new LiveDataProvider({ cacheFile });
    await reloaded.load();
    expect(reloaded.hasCapabilities()).toBe(true);
    expect(reloaded.getCapability('gemini-2.5-flash')?.supportsTools).toBe(true);
  });
});

describe('LiveDataProvider — offline fallback', () => {
  it('keeps bundled source and null profiles when fetch fails', async () => {
    vi.stubGlobal('fetch', routedFetch({ snapshot: false, pricing: false }));
    const ld = new LiveDataProvider({ cacheFile });
    await ld.refresh(true);

    expect(ld.getDataSource()).toBe('bundled');
    expect(ld.getQualityProfile('claude-opus-4.8')).toBeNull();
    expect(ld.hasLivePricing()).toBe(false);
    const original = MODELS['gpt-4o']!;
    expect(ld.applyLivePricing([original])[0]).toBe(original);
  });
});

describe('LiveDataProvider — variant ids never set the base price', () => {
  function catalogFetch(entries: Array<{ id: string; prompt: string; completion: string }>) {
    return vi.fn(async (url: string) => {
      const u = String(url);
      if (u.includes(SNAPSHOT_URL_FRAGMENT)) return snapshotResponse() as unknown as Response;
      return {
        ok: true,
        json: async () => ({
          data: entries.map((e) => ({ id: e.id, pricing: { prompt: e.prompt, completion: e.completion } })),
        }),
      } as unknown as Response;
    });
  }
  // gpt-6-luna lists at $0.0001 / $0.0005 per 1K; its :batch variant at half that.
  const base = { id: 'openai/gpt-6-luna', prompt: '0.0000001', completion: '0.0000005' };
  const batch = { id: 'openai/gpt-6-luna:batch', prompt: '0.00000005', completion: '0.00000025' };

  for (const [label, order] of [['base first', [base, batch]], ['batch first', [batch, base]]] as const) {
    it(`gpt-6-luna live price equals the dataset price with a :batch entry present (${label})`, async () => {
      vi.stubGlobal('fetch', catalogFetch([...order]));
      const ld = new LiveDataProvider({ cacheFile });
      await ld.refresh(true);
      const dataset = MODELS['gpt-6-luna']!;
      const live = ld.getLivePrice('gpt-6-luna')!;
      expect(live.input).toBeCloseTo(dataset.inputCostPer1kTokens, 9);
      expect(live.output).toBeCloseTo(dataset.outputCostPer1kTokens, 9);
      const [updated] = ld.applyLivePricing([dataset]);
      expect(updated!.inputCostPer1kTokens).toBeCloseTo(dataset.inputCostPer1kTokens, 9);
      expect(ld.getPriceDisagreements()).toHaveLength(0);
    });
  }

  it('ignores every :suffix variant (flex, free, online, nitro, beta, extended) for pricing', async () => {
    const suffixes = ['flex', 'free', 'online', 'nitro', 'beta', 'extended', 'whatever'];
    vi.stubGlobal('fetch', catalogFetch([
      ...suffixes.map((s) => ({ id: `openai/gpt-6-luna:${s}`, prompt: '0.00000001', completion: '0.00000002' })),
      base,
      ...suffixes.map((s) => ({ id: `openai/gpt-6-luna:${s}`, prompt: '0', completion: '0' })),
    ]));
    const ld = new LiveDataProvider({ cacheFile });
    await ld.refresh(true);
    expect(ld.getLivePrice('gpt-6-luna')!.input).toBeCloseTo(0.0001, 9);
  });

  it('a model listed only as a variant gets no live price (the dataset price stays)', async () => {
    vi.stubGlobal('fetch', catalogFetch([batch]));
    const ld = new LiveDataProvider({ cacheFile });
    await ld.refresh(true);
    expect(ld.getLivePrice('gpt-6-luna')).toBeNull();
  });

  it('drops prices from a cache written before variant skipping, and re-fetches', async () => {
    await fs.writeFile(cacheFile, JSON.stringify({
      fetchedAt: Date.now(),
      prices: { 'gpt-6-luna': { input: 0.00005, output: 0.00025 } },
    }), 'utf-8');
    const ld = new LiveDataProvider({ cacheFile });
    await ld.load();
    expect(ld.getLivePrice('gpt-6-luna')).toBeNull();
    const f = catalogFetch([batch, base]);
    vi.stubGlobal('fetch', f);
    await ld.refresh();
    expect(f).toHaveBeenCalled();
    expect(ld.getLivePrice('gpt-6-luna')!.input).toBeCloseTo(0.0001, 9);
  });
});

describe('benchmarkScore01 with a live provider', () => {
  it('prefers live scores over the bundled table, and falls back when unknown', async () => {
    vi.stubGlobal('fetch', routedFetch());
    const ld = new LiveDataProvider({ cacheFile });
    await ld.refresh(true);
    setBenchmarkLiveProvider(ld);

    // Opus 4.8 resolves to the claude-opus-4.8 family the live snapshot
    // overrides; a family the live snapshot lacks falls back to the bundled one.
    expect(benchmarkScore01(MODELS['claude-opus-4-8']!, 'code')).toBeCloseTo(0.99, 5);
    expect(benchmarkScore01(MODELS['claude-opus-5-5']!, 'code')).toBeGreaterThan(0.9);
  });
});

describe('isModelNotFoundError', () => {
  it('matches the Gemini 404 the user reported, verbatim', () => {
    const msg = 'models/gemini-2.5-flash-preview-04-17 is not found for API version v1beta, ' +
      'or is not supported for generateContent. Call ModelService.ListModels ... "status": "NOT_FOUND"';
    expect(isModelNotFoundError(msg)).toBe(true);
  });

  it('matches OpenAI / Anthropic equivalents', () => {
    expect(isModelNotFoundError('The model `gpt-foo` does not exist')).toBe(true);
    expect(isModelNotFoundError('404 model_not_found')).toBe(true);
    expect(isModelNotFoundError('unknown model: claude-x')).toBe(true);
  });

  it('does not misfire on ordinary errors', () => {
    expect(isModelNotFoundError('rate limit exceeded')).toBe(false);
    expect(isModelNotFoundError('connection reset by peer')).toBe(false);
  });
});