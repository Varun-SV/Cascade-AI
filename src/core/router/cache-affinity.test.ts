// Cache affinity: a model this run already chose for a tier is kept when it
// scores within the margin of the best, so its prompt cache keeps paying off.

import { describe, expect, it } from 'vitest';
import { TaskAnalyzer } from './task-analyzer.js';
import type { ModelSelector } from './selector.js';
import type { ModelInfo } from '../../types.js';

function model(id: string): ModelInfo {
  return {
    id, name: id, provider: 'openai', contextWindow: 128_000, maxOutputTokens: 4096,
    inputCostPer1kTokens: 0.001, outputCostPer1kTokens: 0.002, isVisionCapable: false, supportsStreaming: true, isLocal: false,
  } as ModelInfo;
}
const A = model('model-a');
const B = model('model-b');
const over = (models: ModelInfo[]) => ({
  getCandidatesForTier: () => models, selectForTier: () => models[0] ?? null, selectVisionModel: () => null,
}) as unknown as ModelSelector;

/** An analyzer whose scores are fixed, so the choice is the affinity rule's alone. */
function analyzer(scores: Record<string, number>): TaskAnalyzer {
  const a = new TaskAnalyzer();
  (a as unknown as { scoreModel: (m: ModelInfo) => number }).scoreModel = (m) => scores[m.id] ?? 0;
  return a;
}

describe('cache affinity', () => {
  it('keeps a model already in use when it is within the margin, and says why', async () => {
    const an = analyzer({ 'model-a': 1.0, 'model-b': 0.98 });
    await an.select('refactor the parser', 'T3', over([B]), { affinityMargin: 0.03 }); // B is now in use
    const pick = await an.select('refactor the lexer', 'T3', over([A, B]), { affinityMargin: 0.03 });
    expect(pick.model?.id).toBe('model-b');
    expect(pick.note).toMatch(/kept model-b, already in use this run and within 3% of model-a/);
  });

  it('takes the better model when the one in use is further behind than the margin', async () => {
    const an = analyzer({ 'model-a': 1.0, 'model-b': 0.9 });
    await an.select('refactor the parser', 'T3', over([B]), { affinityMargin: 0.03 });
    expect((await an.select('refactor the lexer', 'T3', over([A, B]), { affinityMargin: 0.03 })).model?.id).toBe('model-a');
  });

  it('always takes the best with no margin, and with nothing in use yet', async () => {
    const an = analyzer({ 'model-a': 1.0, 'model-b': 0.99 });
    expect((await an.select('refactor the lexer', 'T3', over([A, B]), { affinityMargin: 0.03 })).model?.id).toBe('model-a');
    const off = analyzer({ 'model-a': 1.0, 'model-b': 0.99 });
    await off.select('refactor the parser', 'T3', over([B]));
    expect((await off.select('refactor the lexer', 'T3', over([A, B]))).model?.id).toBe('model-a');
  });

  it('looks only at the same tier', async () => {
    const an = analyzer({ 'model-a': 1.0, 'model-b': 0.99 });
    await an.select('refactor the parser', 'T2', over([B]), { affinityMargin: 0.03 });
    expect((await an.select('refactor the lexer', 'T3', over([A, B]), { affinityMargin: 0.03 })).model?.id).toBe('model-a');
  });
});
