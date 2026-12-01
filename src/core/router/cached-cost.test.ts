// A provider's cached-token count must survive the router's re-pricing: the
// router recomputes cost from tokens, so dropping the count here would undo the
// provider's discount and bring back the overstated bill.

import { describe, expect, it, vi } from 'vitest';
import { CascadeRouter } from './index.js';
import { MODELS } from '../../constants.js';
import type { CascadeConfig, ModelInfo } from '../../types.js';

async function routerServing(model: ModelInfo, usage: Record<string, number>): Promise<CascadeRouter> {
  const router = new CascadeRouter();
  (router as unknown as Record<string, unknown>)['detectAvailableProviders'] = vi.fn().mockResolvedValue(new Set());
  await router.init({ providers: [], models: {}, tools: { allowedTools: [] } } as unknown as CascadeConfig);
  const internals = router as unknown as { tierModels: Map<string, ModelInfo>; providers: Map<string, unknown> };
  internals.tierModels.set('T3', model);
  const result = async () => ({
    content: 'ok', finishReason: 'stop',
    // The provider's own figure is deliberately wrong (full rate): the router must re-price.
    usage: { ...usage, totalTokens: usage['inputTokens']! + usage['outputTokens']!, estimatedCostUsd: 99 },
  });
  internals.providers.set(`${model.provider}:${model.id}`, { generate: result, generateStream: result });
  return router;
}

describe('router stats with cached input', () => {
  it('prices a call at the cached rate and carries the cached count into the stats', async () => {
    const sol = MODELS['gpt-6.2-sol']!;
    const router = await routerServing(sol, { inputTokens: 100_000, outputTokens: 2_000, cachedInputTokens: 90_000 });
    await router.generate('T3', { messages: [{ role: 'user', content: 'hi' }] } as never);

    const expected = 10 * 0.002 + 90 * 0.0001 + 2 * 0.01;
    const stats = router.getStats();
    expect(stats.totalCostUsd).toBeCloseTo(expected, 8);
    expect(stats.costByTier['T3']).toBeCloseTo(expected, 8);
    expect(stats.inputTokensByTier['T3']).toBe(100_000);
    expect(stats.cachedInputTokensByTier?.['T3']).toBe(90_000);
    // Without the discount the same call would cost 0.2 + 0.02.
    expect(stats.totalCostUsd).toBeLessThan(100 * 0.002 + 2 * 0.01);

    const run = router.getRunStats();
    expect(run.totalCostUsd).toBeCloseTo(expected, 8);
    expect(run.cachedInputTokensByTier?.['T3']).toBe(90_000);
  });

  it('bills at the full input rate when the provider reports no cached tokens', async () => {
    const sol = MODELS['gpt-6.2-sol']!;
    const router = await routerServing(sol, { inputTokens: 100_000, outputTokens: 2_000 });
    await router.generate('T3', { messages: [{ role: 'user', content: 'hi' }] } as never);
    expect(router.getStats().totalCostUsd).toBeCloseTo(100 * 0.002 + 2 * 0.01, 8);
  });
});
