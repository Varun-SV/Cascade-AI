import { describe, expect, it, vi } from 'vitest';
import { T1Administrator, type TaskPlan } from './t1-administrator.js';
import type { CascadeRouter } from '../router/index.js';
import type { ToolRegistry } from '../../tools/registry.js';
import type { CascadeConfig, GenerateResult, T1ToT2Assignment, T2Result } from '../../types.js';
import {
  MAX_IMPLIED_REQUIREMENTS,
  impliedRequirementsPrompt,
  parseImpliedRequirements,
  withImpliedRequirements,
} from './implied-requirements.js';

describe('parseImpliedRequirements', () => {
  it('reads a JSON array of sentences, even with words around it', () => {
    expect(parseImpliedRequirements('Here you go:\n["An expense dated in the future is refused", "A manager cannot approve their own expense"]'))
      .toEqual(['An expense dated in the future is refused', 'A manager cannot approve their own expense']);
  });

  it('keeps strings only, tidies and deduplicates them, and caps the list', () => {
    const many = Array.from({ length: 15 }, (_, i) => `Rule ${i}`);
    expect(parseImpliedRequirements(JSON.stringify(['  Amounts   are exact ', 'amounts are exact', 7, null, '', ...many])))
      .toEqual(['Amounts are exact', ...many.slice(0, MAX_IMPLIED_REQUIREMENTS - 1)]);
  });

  it('gives none for anything it cannot read', () => {
    for (const reply of ['', 'No requirements.', '[not json', '{"a": 1}', '[]']) {
      expect(parseImpliedRequirements(reply)).toEqual([]);
    }
  });
});

describe('withImpliedRequirements', () => {
  it('leaves the request as it was when there are none', () => {
    expect(withImpliedRequirements('Build it', [])).toBe('Build it');
  });

  it('adds them after the request, marked as the planner\'s, the request winning a conflict', () => {
    const text = withImpliedRequirements('Build it', ['Refuse future dates']);
    expect(text.startsWith('Build it\n\nUnstated requirements')).toBe(true);
    expect(text).toContain('- Refuse future dates');
    expect(text).toMatch(/where one conflicts with the request, the request wins/);
  });
});

describe('impliedRequirementsPrompt', () => {
  it('quotes the request and allows an empty answer for work it does not fit', () => {
    const p = impliedRequirementsPrompt('Write a poem about autumn');
    expect(p).toContain('<request>\nWrite a poem about autumn\n</request>');
    expect(p).toMatch(/return an empty list/);
    expect(p).toMatch(/Add no features/);
    expect(p).toMatch(/nothing that narrows what it asks for/);
  });
});

// ── through T1 ──────────────────────────────────────────────────────────
type T1Internals = {
  compileFinalOutput: (p: string, plan: TaskPlan, r: T2Result[]) => Promise<string>;
  decomposeTask: (p: string, c?: string) => Promise<TaskPlan>;
  dispatchT2Managers: (s: T1ToT2Assignment[]) => Promise<T2Result[]>;
  reviewT2Outputs: (p: string, plan: TaskPlan, r: T2Result[]) => Promise<{ approved: boolean; gaps: unknown[] }>;
  originalRequest: string;
};

const section: T1ToT2Assignment = { sectionId: 's1', sectionTitle: 'API', description: 'd', expectedOutput: 'o', constraints: [], t3Subtasks: [] };
const done = (): T2Result => ({ sectionId: 's1', sectionTitle: 'API', status: 'COMPLETED', t3Results: [], sectionSummary: 'ok', issues: [] });
const reply = (content: string): GenerateResult => ({ content, finishReason: 'stop', usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2, estimatedCostUsd: 0 } });

function admin(config: Partial<CascadeConfig>, generate: (...a: unknown[]) => Promise<GenerateResult>) {
  const router = { isWrappingUp: () => false, getModelForTier: () => undefined, generate: vi.fn(generate) } as unknown as CascadeRouter;
  const t1 = new T1Administrator(router, { getWorkspaceRoot: () => process.cwd() } as unknown as ToolRegistry, config as CascadeConfig);
  const inner = t1 as unknown as T1Internals;
  inner.decomposeTask = vi.fn(async () => ({ complexity: 'Complex', reasoning: '', sections: [section] }) as TaskPlan);
  inner.dispatchT2Managers = vi.fn(async () => [done()]);
  inner.reviewT2Outputs = vi.fn(async () => ({ approved: true, gaps: [] }));
  inner.compileFinalOutput = vi.fn(async () => 'the answer');
  return { t1, inner, router };
}

describe('a Thorough run', () => {
  const GOAL = 'Build us an expense tool with manager approvals.';

  it('plans, briefs its workers and reviews against the unstated requirements', async () => {
    const { t1, inner } = admin({}, async () => reply('["An expense dated in the future is refused", "Nobody approves their own expense"]'));
    await t1.execute(GOAL, 'task');

    const planned = vi.mocked(inner.decomposeTask).mock.calls[0]![0];
    expect(planned.startsWith(GOAL)).toBe(true);
    expect(planned).toContain('- An expense dated in the future is refused');
    // Managers and workers get the request alone as originalRequest, and the
    // requirements beside it, so they never take from the request's limit.
    expect(inner.originalRequest).toBe(GOAL);
    const sent = (t1 as unknown as { withRequestContext: (s: T1ToT2Assignment) => T1ToT2Assignment }).withRequestContext(section);
    expect(sent.originalRequest).toBe(GOAL);
    expect(sent.impliedRequirements).toEqual(['An expense dated in the future is refused', 'Nobody approves their own expense']);
    expect(vi.mocked(inner.reviewT2Outputs).mock.calls[0]![0]).toContain('- An expense dated in the future is refused');
    expect(t1.getImpliedRequirements()).toEqual(['An expense dated in the future is refused', 'Nobody approves their own expense']);
  });

  it('goes ahead with the request as given when the step finds nothing', async () => {
    const { t1, inner } = admin({}, async () => reply('[]'));
    await expect(t1.execute(GOAL, 'task')).resolves.toMatchObject({ output: 'the answer' });
    expect(vi.mocked(inner.decomposeTask).mock.calls[0]![0]).toBe(GOAL);
  });

  it('falls back to the built-in checklists when the step\'s call fails', async () => {
    const { t1, inner } = admin({}, async () => { throw new Error('rate limited'); });
    await expect(t1.execute(GOAL, 'task')).resolves.toMatchObject({ output: 'the answer' });
    const planned = vi.mocked(inner.decomposeTask).mock.calls[0]![0];
    expect(planned).toContain('Nobody approves, rejects, signs off or pays out their own item');
    expect(planned).toContain('never as floating point');
  });

  it('gives a question no checklist rules when the step is skipped or fails', async () => {
    const QUESTION = 'Explain how the payments API works and summarise its error codes.';
    const failing = admin({}, async () => { throw new Error('rate limited'); });
    await failing.t1.execute(QUESTION, 'task');
    expect(vi.mocked(failing.inner.decomposeTask).mock.calls[0]![0]).toBe(QUESTION);
    const priced = { id: 'p', inputCostPer1kTokens: 0.01, outputCostPer1kTokens: 0.01 } as unknown as import('../../types.js').ModelInfo;
    const skipped = admin({}, async () => reply('["x"]'));
    Object.assign(skipped.router, { runBudget: () => ({ workRemainingUsd: 0.08 }), getModelForTier: () => priced });
    await skipped.t1.execute(QUESTION, 'task');
    expect(vi.mocked(skipped.router.generate)).not.toHaveBeenCalled();
    expect(vi.mocked(skipped.inner.decomposeTask).mock.calls[0]![0]).toBe(QUESTION);
  });

  it('takes checklist topics from the latest message only, not earlier conversation', async () => {
    const FOLLOW_UP = 'Recent conversation (for context):\nUser: How do refunds and invoice payments work in our billing API?\nAssistant: ...\n\nLatest user message:\nNow implement a Markdown formatter that turns headings into HTML.';
    const failing = admin({}, async () => { throw new Error('rate limited'); });
    await failing.t1.execute(FOLLOW_UP, 'task');
    expect(vi.mocked(failing.inner.decomposeTask).mock.calls[0]![0]).not.toContain('never as floating point');
    const asked = admin({}, async () => reply('[]'));
    await asked.t1.execute(FOLLOW_UP, 'task');
    const prompt = String((vi.mocked(asked.router.generate).mock.calls[0]![1] as { messages: Array<{ content: unknown }> }).messages[0]!.content);
    expect(prompt).not.toContain('money:');
  });

  it('shows the planner the checklists for the kinds of work the request mentions', async () => {
    const { t1, router } = admin({}, async () => reply('[]'));
    await t1.execute(GOAL, 'task');
    const prompt = String((vi.mocked(router.generate).mock.calls[0]![1] as { messages: Array<{ content: unknown }> }).messages[0]!.content);
    expect(prompt).toMatch(/Common rules for the kinds of work this request mentions/);
    expect(prompt).toContain('approvals and permissions:');
  });

  it('skips the step when it would take more than a tenth of a capped run\'s work budget', async () => {
    const priced = { id: 'p', inputCostPer1kTokens: 0.01, outputCostPer1kTokens: 0.01 } as unknown as import('../../types.js').ModelInfo;
    for (const [workRemainingUsd, called] of [[0.08, false], [5, true]] as const) {
      const { t1, router, inner } = admin({}, async () => reply('["x"]'));
      Object.assign(router, { runBudget: () => ({ workRemainingUsd }), getModelForTier: () => priced });
      await t1.execute(GOAL, 'task');
      expect(vi.mocked(router.generate).mock.calls.length > 0).toBe(called);
      // Skipped for the budget, the free checklists stand in.
      if (!called) expect(vi.mocked(inner.decomposeTask).mock.calls[0]![0]).toContain('Nobody approves, rejects, signs off or pays out their own item');
    }
  });

  it('skips the step when impliedRequirements is off', async () => {
    const { t1, inner, router } = admin({ impliedRequirements: false }, async () => reply('["x"]'));
    await t1.execute(GOAL, 'task');
    expect(router.generate).not.toHaveBeenCalled();
    expect(vi.mocked(inner.decomposeTask).mock.calls[0]![0]).toBe(GOAL);
  });
});
