// A Thorough run's plan: a cheaper model drafts it, the strongest checks it.

import { describe, expect, it, vi } from 'vitest';
import { T1Administrator, type TaskPlan } from './t1-administrator.js';
import { CascadeRouter } from '../router/index.js';
import type { ToolRegistry } from '../../tools/registry.js';
import type { CascadeConfig, GenerateResult, ModelInfo } from '../../types.js';
import { CascadeCancelledError } from '../../utils/retry.js';

const model = (id: string, inPer1k: number, outPer1k: number): ModelInfo => ({
  id, name: id, provider: 'openai', contextWindow: 128_000, maxOutputTokens: 4096,
  inputCostPer1kTokens: inPer1k, outputCostPer1kTokens: outPer1k, isVisionCapable: false, supportsStreaming: true, isLocal: false,
} as ModelInfo);
const BIG = model('big', 0.002, 0.01);
const MID = model('mid', 0.001, 0.005);
const SMALL = model('small', 0.0001, 0.0005);

const plan = (title: string): TaskPlan => ({
  complexity: 'Complex', reasoning: 'r',
  sections: [{ sectionId: 's1', sectionTitle: title, description: 'd', expectedOutput: 'o', constraints: [], dependsOn: [],
    t3Subtasks: [{ subtaskId: 'w1', subtaskTitle: 'w', description: 'd', expectedOutput: 'o', constraints: [], peerT3Ids: [] }] }],
});
const reply = (content: string): GenerateResult => ({ content, finishReason: 'stop', usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2, estimatedCostUsd: 0 } });

function admin(pair: { drafter: ModelInfo; reviewer: ModelInfo } | null, answer: (model: string | undefined, prompt: string) => string | Error) {
  const calls: Array<{ model?: string; prompt: string }> = [];
  const router = {
    isWrappingUp: () => false, getModelForTier: () => undefined,
    planningPair: vi.fn(async () => pair),
    generate: vi.fn(async (_tier: string, opts: { model?: ModelInfo; messages: Array<{ content: unknown }> }) => {
      const prompt = String(opts.messages[0]?.content ?? '');
      calls.push({ model: opts.model?.id, prompt });
      const a = answer(opts.model?.id, prompt);
      if (a instanceof Error) throw a;
      return reply(a);
    }),
  } as unknown as CascadeRouter;
  const registry = { getToolDefinitions: () => [], getWorkspaceRoot: () => process.cwd() } as unknown as ToolRegistry;
  const t1 = new T1Administrator(router, registry, {} as CascadeConfig);
  return { t1: t1 as unknown as { planWithReview: (p: string) => Promise<TaskPlan> }, calls };
}

describe('planWithReview', () => {
  it('keeps the draft when the strong model approves it, at the cost of a one-word answer', async () => {
    const { t1, calls } = admin({ drafter: SMALL, reviewer: BIG }, (m) => (m === 'small' ? JSON.stringify(plan('Drafted')) : 'APPROVED'));
    const result = await t1.planWithReview('Build an expense tool');
    expect(result.sections[0]!.sectionTitle).toBe('Drafted');
    expect(calls.map((c) => c.model)).toEqual(['small', 'big']);
    expect(calls[1]!.prompt).toContain('DRAFT PLAN:');
    expect(calls[1]!.prompt).toContain('"sectionTitle": "Drafted"');
  });

  it('takes the strong model\'s corrected plan when it returns one', async () => {
    const { t1 } = admin({ drafter: SMALL, reviewer: BIG }, (m) => JSON.stringify(plan(m === 'small' ? 'Drafted' : 'Corrected')));
    expect((await t1.planWithReview('Build an expense tool')).sections[0]!.sectionTitle).toBe('Corrected');
  });

  it('keeps the draft when the review answers neither APPROVED nor a plan', async () => {
    const { t1 } = admin({ drafter: SMALL, reviewer: BIG }, (m) => (m === 'small' ? JSON.stringify(plan('Drafted')) : 'Looks fine to me overall.'));
    expect((await t1.planWithReview('Build an expense tool')).sections[0]!.sectionTitle).toBe('Drafted');
  });

  it('lets the strong model plan when the draft fell back to one section', async () => {
    const { t1, calls } = admin({ drafter: SMALL, reviewer: BIG }, (m) => (m === 'small' ? 'no json here' : JSON.stringify(plan('Planned by big'))));
    expect((await t1.planWithReview('Build an expense tool')).sections[0]!.sectionTitle).toBe('Planned by big');
    expect(calls.map((c) => c.model)).toEqual(['small', 'big']);
    expect(calls[1]!.prompt).not.toContain('DRAFT PLAN:');
  });

  it('keeps the validated draft when the review call itself fails', async () => {
    const { t1 } = admin({ drafter: SMALL, reviewer: BIG }, (m) => (m === 'small' ? JSON.stringify(plan('Drafted')) : new Error('reviewer provider unavailable after retries')));
    expect((await t1.planWithReview('Build an expense tool')).sections[0]!.sectionTitle).toBe('Drafted');
  });

  it('plans in one call when the draft call itself fails', async () => {
    const { t1, calls } = admin({ drafter: SMALL, reviewer: BIG }, (m) => (m === 'small' ? new Error('drafter down') : JSON.stringify(plan('Single'))));
    expect((await t1.planWithReview('Build an expense tool')).sections[0]!.sectionTitle).toBe('Single');
    expect(calls.map((c) => c.model)).toEqual(['small', undefined]);
  });

  it('still stops on cancellation, from either call', async () => {
    const cancelReview = admin({ drafter: SMALL, reviewer: BIG }, (m) => (m === 'small' ? JSON.stringify(plan('Drafted')) : new CascadeCancelledError('stopped')));
    await expect(cancelReview.t1.planWithReview('Build an expense tool')).rejects.toBeInstanceOf(CascadeCancelledError);
    const cancelDraft = admin({ drafter: SMALL, reviewer: BIG }, () => new CascadeCancelledError('stopped'));
    await expect(cancelDraft.t1.planWithReview('Build an expense tool')).rejects.toBeInstanceOf(CascadeCancelledError);
  });

  it('still stops on a budget stop from the review', async () => {
    const stop = Object.assign(new Error('budget reached'), { name: 'BudgetExceededError' });
    const { t1 } = admin({ drafter: SMALL, reviewer: BIG }, (m) => (m === 'small' ? JSON.stringify(plan('Drafted')) : stop));
    await expect(t1.planWithReview('Build an expense tool')).rejects.toThrow('budget reached');
  });

  it('plans with one call, as before, when the router names no pair', async () => {
    const { t1, calls } = admin(null, () => JSON.stringify(plan('Single')));
    expect((await t1.planWithReview('Build an expense tool')).sections[0]!.sectionTitle).toBe('Single');
    expect(calls).toHaveLength(1);
    expect(calls[0]!.model).toBeUndefined();
  });
});

describe('the router\'s planning pair', () => {
  type PairThis = Record<string, unknown>;
  const pairWith = (over: PairThis, ranked: ModelInfo[]) => CascadeRouter.prototype.planningPair.call({
    config: { cascadeAuto: true },
    explicitTierModels: new Map(),
    selector: {},
    taskAnalyzer: { rankByBelief: async () => ranked },
    runBudget: () => ({}),
    ...over,
  } as unknown as CascadeRouter, 'Build an expense tool');

  it('reviews with the best-ranked model and drafts with the best one at least four times cheaper', async () => {
    expect(await pairWith({}, [BIG, MID, SMALL])).toEqual({ drafter: SMALL, reviewer: BIG });
  });

  it('names none when no candidate is cheap enough, T1 is pinned, Auto is off, or it is turned off', async () => {
    expect(await pairWith({}, [BIG, MID])).toBeNull();
    expect(await pairWith({ explicitTierModels: new Map([['T1', BIG]]) }, [BIG, SMALL])).toBeNull();
    expect(await pairWith({ config: { cascadeAuto: false } }, [BIG, SMALL])).toBeNull();
    expect(await pairWith({ config: { cascadeAuto: true, planDraftReview: false } }, [BIG, SMALL])).toBeNull();
  });

  it('names none when the two calls would take more than a tenth of a capped run\'s work budget', async () => {
    expect(await pairWith({ runBudget: () => ({ workRemainingUsd: 0.05 }) }, [BIG, SMALL])).toBeNull();
    expect(await pairWith({ runBudget: () => ({ workRemainingUsd: 5 }) }, [BIG, SMALL])).toEqual({ drafter: SMALL, reviewer: BIG });
  });
});

describe('a model there is no price for', () => {
  const UNPRICED = { ...model('gpt-5.2-2025-12-11', 0, 0), pricingUnknown: true } as ModelInfo;
  const LOCAL = { ...model('own', 0, 0), isLocal: true } as ModelInfo;
  const pairOf = async (...ranked: ModelInfo[]) => {
    const router = new CascadeRouter();
    Object.assign(router, { config: { cascadeAuto: true }, taskAnalyzer: { rankByBelief: async () => ranked } });
    const pair = await router.planningPair('Build an expense tool');
    return pair && [pair.drafter.id, pair.reviewer.id];
  };

  it('is not taken for a cheap one to draft the plan with', async () => {
    expect(await pairOf(BIG, UNPRICED, MID, SMALL)).toEqual(['small', 'big']);
    expect(await pairOf(BIG, UNPRICED, MID)).toBeNull();
    expect(await pairOf(BIG, UNPRICED, LOCAL)).toEqual(['own', 'big']); // that one is free
  });
});

it('names the model that is at work on the plan, not the one that answered last', async () => {
  const { t1 } = admin({ drafter: SMALL, reviewer: BIG }, (m) => (m === 'small' ? JSON.stringify(plan('Drafted')) : 'APPROVED'));
  const seen: Array<[string | undefined, string | undefined]> = [];
  (t1 as unknown as T1Administrator).on('tier:status', (e: { currentAction?: string; model?: string }) => { if (/the plan/.test(e.currentAction ?? '')) seen.push([e.currentAction, e.model]); });
  await t1.planWithReview('Build an expense tool');
  expect(seen).toEqual([['Drafting the plan (small)', 'openai:small'], ['Checking the plan (big)', 'openai:big']]);
});

