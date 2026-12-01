import { describe, it, expect } from 'vitest';
import { buildTokenUsage, calculateCost, resolveModelPricing } from './cost.js';
import { MODELS } from '../constants.js';
import { azureModelForDeployment } from '../providers/azure.js';
import { computeDelegationSavings } from '../core/router/savings.js';
import type { ModelInfo } from '../types.js';

const bare: ModelInfo = {
  id: '', name: '', provider: 'openai', contextWindow: 0, isVisionCapable: false,
  inputCostPer1kTokens: 0, outputCostPer1kTokens: 0, maxOutputTokens: 0, supportsStreaming: false, isLocal: false,
};

describe('cached input tokens in the cost math', () => {
  const m: ModelInfo = { ...bare, id: 'custom', inputCostPer1kTokens: 0.002, outputCostPer1kTokens: 0.01, cachedInputCostPer1kTokens: 0.0001 };

  it('bills (input - cached) at the input rate, cached at the cached rate', () => {
    // 100k input of which 90k cached, 10k output on gpt-6.1-sol-like rates.
    const expected = (10_000 / 1000) * 0.002 + (90_000 / 1000) * 0.0001 + (10_000 / 1000) * 0.01;
    expect(calculateCost(100_000, 10_000, m, 90_000)).toBeCloseTo(expected, 8);
    expect(calculateCost(100_000, 10_000, m, 90_000)).toBeLessThan(calculateCost(100_000, 10_000, m));
  });

  it('bills cached tokens at the full input rate when no cached rate is known', () => {
    const noCache = { ...m, cachedInputCostPer1kTokens: undefined, id: 'custom-no-cache' };
    expect(calculateCost(100_000, 0, noCache, 90_000)).toBeCloseTo(calculateCost(100_000, 0, noCache), 8);
  });

  it('clamps a cached count larger than the input', () => {
    expect(calculateCost(1_000, 0, m, 5_000)).toBeCloseTo(calculateCost(1_000, 0, m, 1_000), 10);
  });

  it('records the cached count on the usage and uses it for the cost', () => {
    const u = buildTokenUsage(100_000, 10_000, m, 90_000);
    expect(u.cachedInputTokens).toBe(90_000);
    expect(u.estimatedCostUsd).toBeCloseTo(calculateCost(100_000, 10_000, m, 90_000), 10);
    expect(buildTokenUsage(1000, 10, m).cachedInputTokens).toBeUndefined();
  });

  it('reproduces the owner report: a cached-heavy agent loop costs far less than full rate', () => {
    const sol = MODELS['gpt-6.2-sol']!;
    const full = calculateCost(200_000, 5_000, sol);
    const cached = calculateCost(200_000, 5_000, sol, 190_000);
    expect(full).toBeCloseTo(0.4 + 0.05, 6);
    expect(cached).toBeCloseTo(10 * 0.002 + 190 * 0.0001 + 0.05, 6);
    expect(cached / full).toBeLessThan(0.4);
  });

  it('applies the long-context band to the cached rate too (band follows TOTAL input)', () => {
    const sol = MODELS['gpt-6.2-sol']!;
    // 300k input > 272k: 2x input and cache rates, 1.5x output.
    const p = resolveModelPricing(sol, { inputTokens: 300_000 });
    expect(p.input).toBeCloseTo(0.004, 8);
    expect(p.cachedInput).toBeCloseTo(0.0002, 8);
    expect(p.output).toBeCloseTo(0.015, 8);
    expect(calculateCost(300_000, 0, sol, 200_000)).toBeCloseTo(100 * 0.004 + 200 * 0.0002, 8);
  });

  it('carries the cache discount into the delegation counterfactual', () => {
    const sol = MODELS['gpt-6.2-sol']!;
    const withCache = computeDelegationSavings(
      { totalCostUsd: 0, inputTokensByTier: { T1: 1_000_000 }, outputTokensByTier: {}, cachedInputTokensByTier: { T1: 900_000 } },
      sol,
    );
    const without = computeDelegationSavings(
      { totalCostUsd: 0, inputTokensByTier: { T1: 1_000_000 }, outputTokensByTier: {} },
      sol,
    );
    expect(withCache.counterfactualUsd).toBeLessThan(without.counterfactualUsd);
  });
});

describe('GPT-6 prices', () => {
  it.each([
    ['gpt-6.2-astra', 0.008, 0.04, 0.0004],
    ['gpt-6.2-sol', 0.002, 0.01, 0.0001],
    ['gpt-6-astra', 0.01, 0.05, 0.001],
    ['gpt-6.1-sol', 0.002, 0.01, 0.0001],
    ['gpt-6.1-terra', 0.001, 0.005, 0.00005],
    ['gpt-6-luna', 0.0001, 0.0005, 0.00001],
  ])('%s has input, output and cached input prices', (id, input, output, cached) => {
    const model = MODELS[id]!;
    expect(model).toBeDefined();
    const p = resolveModelPricing(model, { inputTokens: 1000 });
    expect(p.unknown).toBe(false);
    expect(p.input).toBeCloseTo(input, 10);
    expect(p.output).toBeCloseTo(output, 10);
    expect(p.cachedInput).toBeCloseTo(cached, 10);
  });
});

describe('unknown models are never given a made-up price', () => {
  it('reports an unpriced OpenAI model as unknown, not as a guess from its siblings', () => {
    const m = { ...bare, id: 'gpt-6.3-sol' };
    const u = buildTokenUsage(100_000, 1_000, m, 50_000);
    expect(u.costUnknown).toBe(true);
    expect(u.estimatedCostUsd).toBe(0);
  });

  it('does not price an unrecognised Azure deployment with a placeholder', () => {
    const m = azureModelForDeployment({ type: 'azure', deploymentName: 'prod-fast' })!;
    const u = buildTokenUsage(100_000, 1_000, m);
    expect(u.costUnknown).toBe(true);
    expect(u.estimatedCostUsd).toBe(0);
  });

  it('does not bill an Azure model with no Azure price at OpenAI\'s price', () => {
    // gpt-6.1-terra is on OpenAI's sheet and not on Azure's.
    const m = azureModelForDeployment({ type: 'azure', deploymentName: 'terra-prod', model: 'gpt-6.1-terra' })!;
    expect(m.pricingUnknown).toBe(true);
    expect(buildTokenUsage(100_000, 1_000, m).costUnknown).toBe(true);
  });
});

describe('Azure and OpenAI price the same model separately', () => {
  it('prices a gpt-6.2-sol deployment from Azure\'s sheet, with cached rate and long-context band', () => {
    const az = azureModelForDeployment({ type: 'azure', deploymentName: 'sol-prod', model: 'gpt-6.2-sol' })!;
    expect(az.pricingUnknown).toBe(false);
    const short = resolveModelPricing(az, { inputTokens: 1000 });
    expect(short).toMatchObject({ input: 0.002, output: 0.01, cachedInput: 0.0001, unknown: false });
    const long = resolveModelPricing(az, { inputTokens: 300_000 });
    expect(long.input).toBeCloseTo(0.004, 8);
    expect(long.cachedInput).toBeCloseTo(0.0002, 8);
    expect(long.output).toBeCloseTo(0.015, 8);
  });

  it("carries Azure's own cached rate, not a copy of OpenAI's", () => {
    const az = azureModelForDeployment({ type: 'azure', deploymentName: 'gpt-6.1-sol-prod' })!;
    // Azure gpt-6.1-sol cached is $0.10/M; the model carries Azure's, not a copy of OpenAI's.
    expect(az.cachedInputCostPer1kTokens).toBeCloseTo(0.0001, 10);
    const azAstra = azureModelForDeployment({ type: 'azure', deploymentName: 'astra', model: 'gpt-6-astra' })!;
    expect(azAstra.inputCostPer1kTokens).toBeCloseTo(0.01, 10);
    expect(azAstra.cachedInputCostPer1kTokens).toBeCloseTo(0.001, 10);
  });

  it('charges Data Zone deployments the Data Zone price', () => {
    const us = azureModelForDeployment({ type: 'azure', deploymentName: 'sol-dz', model: 'gpt-6.2-sol', region: 'us' })!;
    expect(us.inputCostPer1kTokens).toBeCloseTo(0.0022, 10);
    expect(us.outputCostPer1kTokens).toBeCloseTo(0.011, 10);
    const global = azureModelForDeployment({ type: 'azure', deploymentName: 'sol-gl', model: 'gpt-6.2-sol' })!;
    expect(global.inputCostPer1kTokens).toBeCloseTo(0.002, 10);
  });

  it('keeps the OpenAI price on the OpenAI model', () => {
    expect(MODELS['gpt-6.2-astra']!.inputCostPer1kTokens).toBeCloseTo(0.008, 10);
    const az = azureModelForDeployment({ type: 'azure', deploymentName: 'astra', model: 'gpt-6.2-astra', region: 'eu' })!;
    expect(az.inputCostPer1kTokens).toBeCloseTo(0.0096, 10);
  });
});
