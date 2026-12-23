// Work that does not pass its check is put right by the run itself; the person is asked only for
// what nobody else has. A manager and its real workers, with a stand-in for the models.
import { describe, expect, it, vi } from 'vitest';
import type { EscalationContext, EscalationDecision, GenerateResult, T1ToT2Assignment, T3Result } from '../../types.js';
import type { CascadeRouter } from '../router/index.js';
import type { ToolRegistry } from '../../tools/registry.js';
import { T2Manager } from './t2-manager.js';
import { CriticalToolError, T3Worker, describeFailedCheck, readVerdict } from './t3-worker.js';
import { betterOf, readPlans, reasonForPerson, type StuckWork } from './recovery.js';

const reply = (content: string): GenerateResult => ({
  content, finishReason: 'stop', usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2, estimatedCostUsd: 0 },
});
const PASS = '{"completeness":"pass","correctness":"pass","compliance":"pass","notes":""}';
const fail = (notes = 'No phone numbers.', check = 'completeness') => JSON.stringify({ completeness: 'pass', correctness: 'pass', compliance: 'pass', [check]: 'fail', notes });

interface Script {
  /** The grader's reply to an answer. */
  grade: (answer: string, nth: number, prompt: string) => string;
  /** The manager's reply about what is stuck. */
  review?: (prompt: string, nth: number) => string;
  /** The worker's answer to its last message. */
  work?: (message: string, all: string) => string;
  /** The combined answer's prompt, and its reply. */
  compose?: (prompt: string) => string;
  another?: { model: { provider: string; id: string }; taskType: string } | null;
}

async function run(script: Script, subtasks: Array<{ id: string; needs?: string[] }> = [{ id: 'list' }], decide: EscalationDecision = { action: 'skip' }, presenter = false) {
  const seen = { work: [] as string[], models: [] as Array<string | undefined>, graded: 0, reviews: [] as string[], checked: [] as unknown[][], avoided: [] as string[][] };
  const router = {
    generate: vi.fn(async (tier: string, options: { messages: Array<{ role: string; content: unknown }>; model?: { id: string } }) => {
      const message = String(options.messages.at(-1)?.content ?? '');
      if (message.startsWith('Self-test this output')) return reply(script.grade(/Output to test:\n([\s\S]*?)\n\nTool calls/.exec(message)?.[1] ?? '', ++seen.graded, `${tier}\n${message}`));
      if (message.startsWith('These pieces of work')) { seen.reviews.push(message); return reply(script.review?.(message, seen.reviews.length) ?? 'no idea'); }
      if (message.startsWith('Write the final answer') || message.startsWith('Summarize these')) return reply(script.compose?.(message) ?? 'SUMMARY');
      seen.work.push(message);
      seen.models.push(options.model?.id);
      return reply(script.work?.(message, options.messages.map((m) => String(m.content)).join('\n')) ?? `answer ${seen.work.length}`);
    }),
    getModelForTier: () => ({ provider: 'openai', id: 'first-model' }),
    selectModelForSubtask: async () => null,
    selectAnotherModel: async (_t: string, avoid: Set<string>) => { seen.avoided.push([...avoid]); return script.another ?? null; },
    noteChecked: (...args: unknown[]) => { seen.checked.push(args); },
  } as unknown as CascadeRouter;
  const tools = { getToolDefinitions: () => [], requiresApproval: () => false, isDangerous: () => false, hasTool: () => false, execute: vi.fn() } as unknown as ToolRegistry;
  const manager = new T2Manager(router, tools, 'root');
  manager.setPresenter(presenter);
  const asked: EscalationContext[] = [];
  manager.setEscalationCallback(async (ctx) => { asked.push(ctx); return decide; });
  const assignment: T1ToT2Assignment = {
    sectionId: 's', sectionTitle: 'Shortlist', description: 'A shortlist of companies in Bangalore', expectedOutput: 'A list', constraints: [], executionMode: 'parallel',
    t3Subtasks: subtasks.map(({ id, needs }) => ({ subtaskId: id, subtaskTitle: `Do ${id}`, description: `Do ${id} for the shortlist`, expectedOutput: 'x', constraints: [], peerT3Ids: [], dependsOn: needs ?? [] })),
  };
  return { result: await manager.execute(assignment, 'task'), seen, asked };
}

describe('work that does not pass its check', () => {
  it('is corrected from what the check found, not only from its name', async () => {
    const { result, seen, asked } = await run({ grade: (_a, n) => (n === 1 ? fail() : PASS) });
    expect(seen.work[1]).toContain('completeness');
    expect(seen.work[1]).toContain('No phone numbers.');
    expect(result.status).toBe('COMPLETED');
    expect(seen.reviews).toEqual([]);
    expect(asked).toEqual([]);
  });

  it('goes on with new instructions and another model when that was not enough, without asking', async () => {
    const { result, seen, asked } = await run({
      grade: (_a, n) => (n <= 2 ? fail() : PASS),
      review: () => '[{"id":"list","action":"redo","instructions":"Open each company page and copy its number.","limits":["Numbers behind a login"]}]',
      another: { model: { provider: 'anthropic', id: 'stronger' }, taskType: 'analysis' },
    });
    expect(result.status).toBe('COMPLETED');
    expect(asked).toEqual([]);
    expect(seen.reviews).toHaveLength(1);
    expect(seen.reviews[0]).toContain('No phone numbers.');
    // The same worker, with its earlier work in front of it, and what changed.
    expect(seen.work[2]).toContain('Open each company page and copy its number.');
    expect(seen.work[2]).toContain('Numbers behind a login');
    expect(seen.avoided).toEqual([['openai:first-model']]);
    expect(seen.models).toEqual([undefined, undefined, 'stronger']);
    expect(result.t3Results[0]!.output).toBe('answer 3');
  });

  it('is not marked down for a part no tool here can do, once that is accepted', async () => {
    const grades: string[] = [];
    await run({
      grade: (_a, n, prompt) => { grades.push(prompt); return n <= 2 ? fail() : PASS; },
      review: () => '[{"id":"list","action":"redo","limits":["Numbers behind a login"]}]',
    });
    expect(grades[0]).not.toContain('Already accepted as not possible');
    expect(grades[2]).toMatch(/Already accepted as not possible[\s\S]*Numbers behind a login/);
  });

  it('is kept when no go passes, saying what is missing, and still nobody is asked', async () => {
    const { result, seen, asked } = await run({ grade: () => fail(), review: () => '[{"id":"list","action":"redo","instructions":"Try the directory."}]' });
    expect(asked).toEqual([]);
    expect(seen.reviews).toHaveLength(2);
    expect(seen.work).toHaveLength(4); // the answer, its correction, and two more goes
    expect(result.status).toBe('PARTIAL');
    expect(result.userSkipped).toBeUndefined();
    expect(result.issues.map(reasonForPerson)).toEqual(['No phone numbers']);
  });

  it('is asked about when only the person has what is missing, with the question itself', async () => {
    const { seen, asked } = await run({ grade: () => fail(), review: () => '[{"id":"list","action":"ask","question":"Which budget should it fit?"}]' });
    expect(asked).toHaveLength(1);
    expect(asked[0]!.question).toBe('Which budget should it fit?');
    expect(seen.work).toHaveLength(2); // not tried again without the answer
  });

  it('is done again with the answer, told what it answers', async () => {
    const { seen } = await run({ grade: () => fail(), review: () => '[{"id":"list","action":"ask","question":"Which budget should it fit?"}]' },
      [{ id: 'list' }], { action: 'guidance', note: 'Under 5 lakh' });
    expect(seen.work.join('\n')).toContain('Asked: Which budget should it fit?\nThe person answered: Under 5 lakh');
  });

  it('is asked about when every go left nothing to show', async () => {
    const { asked } = await run({ grade: () => PASS, work: () => { throw new Error('socket hang up'); } });
    expect(asked).toHaveLength(1);
    expect(asked[0]!.question).toBeUndefined();
  });

  it('is accepted when the check was wrong, but never when something in it may be invented', async () => {
    const accept = () => '[{"id":"list","action":"accept","why":"It does list them."}]';
    const wrong = await run({ grade: () => fail(), review: accept });
    expect(wrong.result.status).toBe('COMPLETED');
    expect(wrong.seen.work).toHaveLength(2);
    const invented = await run({ grade: () => fail('The figures have no source.', 'correctness'), review: accept });
    expect(invented.result.status).toBe('PARTIAL');
    expect(invented.asked).toEqual([]);
  });

  it('is accepted as the draft the manager read, not a later go that was worse', async () => {
    const { result } = await run({
      // The first two lack something; the go after that also makes something up.
      grade: (answer) => (answer === 'answer 3' ? JSON.stringify({ completeness: 'fail', correctness: 'fail', compliance: 'pass', notes: 'Invented.' }) : fail()),
      review: (prompt, nth) => (nth === 1 ? '[{"id":"list","action":"redo","instructions":"Again."}]' : prompt.includes('answer 2') ? '[{"id":"list","action":"accept"}]' : 'no'),
    });
    expect(result.status).toBe('COMPLETED');
    expect(result.t3Results[0]!.output).toBe('answer 2');
  });

  it('is not gone at again once a tool failed for good, though the earlier draft is the one kept', async () => {
    let paid = 0;
    const execute = vi.spyOn(T3Worker.prototype as unknown as { runAgentLoop: (...a: unknown[]) => Promise<unknown> }, 'runAgentLoop');
    execute.mockImplementation(async function () {
      if (execute.mock.calls.length <= 2) return { output: 'the draft', toolCalls: [] };
      paid++;
      throw new CriticalToolError('refused after billing', 'generate_image');
    });
    try {
      const { result, seen } = await run({ grade: () => fail(), review: () => '[{"id":"list","action":"redo","instructions":"Draw it."}]' });
      expect(paid).toBe(1);
      expect(seen.reviews).toHaveLength(1);
      expect(result.status).toBe('PARTIAL');
      expect(result.t3Results[0]!.output).toBe('the draft');
      expect(result.issues.join(' ')).toContain('refused after billing');
    } finally { execute.mockRestore(); }
  });

  it('keeps its reasons beside finished work, so the answer can say what is missing', async () => {
    const prompts: string[] = [];
    const script: Script = {
      grade: (_a, _n, prompt) => (prompt.includes('Assignment: Do phones') ? fail() : PASS),
      review: () => '[{"id":"phones","action":"redo"}]',
      compose: (prompt) => { prompts.push(prompt); return 'SUMMARY'; },
    };
    for (const presenter of [true, false]) await run(script, [{ id: 'list' }, { id: 'phones' }], { action: 'skip' }, presenter);
    expect(prompts.at(-1)).toContain('No phone numbers');
    expect(prompts.filter((p) => p.startsWith('Write the final answer')).at(-1)).toContain('No phone numbers');
  });

  it('lets what waited for it start once it is right', async () => {
    let listed = 0;
    const { result, asked } = await run({
      grade: (_a, _n, prompt) => (prompt.includes('Assignment: Do list') && ++listed <= 2 ? fail() : PASS),
      review: () => '[{"id":"list","action":"redo","instructions":"Again."}]',
      work: (_m, all) => (all.includes('Do rank for') ? 'ranked' : 'listed'),
    }, [{ id: 'list' }, { id: 'rank', needs: ['list'] }]);
    expect(result.t3Results.map((r) => [r.subtaskId, r.status, r.output])).toEqual([['list', 'COMPLETED', 'listed'], ['rank', 'COMPLETED', 'ranked']]);
    expect(asked).toEqual([]);
  });

  it('rates the model that wrote it, each go by itself', async () => {
    const { seen } = await run({ grade: (_a, n) => (n <= 2 ? fail() : PASS) });
    expect(seen.checked).toEqual([['T3', 'first-model', undefined, ['completeness'], true], ['T3', 'first-model', undefined, [], false]]);
  });
});

describe('a check whose verdict cannot be read', () => {
  it('is asked again of the tier above, with more room, and the work is not sent back for it', async () => {
    const tiers: string[] = [];
    const { result, seen } = await run({ grade: (_a, n, prompt) => { tiers.push(prompt.split('\n')[0]!); return n === 1 ? 'Let me think about whether' : PASS; } });
    expect(tiers).toEqual(['T3', 'T2']);
    expect(seen.work).toHaveLength(1);
    expect(result.status).toBe('COMPLETED');
  });

  it('leaves it to the manager when there is none at all, and rates no model by it', async () => {
    const { result, seen, asked } = await run({ grade: () => 'hm', review: () => '[{"id":"list","action":"accept"}]' });
    expect(seen.work).toHaveLength(1); // nothing was found wrong, so nothing is "corrected"
    expect(seen.reviews[0]).toContain('could not be checked');
    expect(seen.checked).toEqual([]);
    expect(result.status).toBe('COMPLETED');
    expect(asked).toEqual([]);
  });

  it('is one that lacks a verdict on every check', () => {
    expect(readVerdict('{"completeness":"pass"}')).toBeNull();
    expect(readVerdict('nothing')).toBeNull();
    expect(readVerdict(PASS)).toMatchObject({ failed: [] });
    expect(readVerdict(`<think>{"completeness":"pass"}</think>${fail('a\n b')}`)).toMatchObject({ failed: ['completeness'], notes: 'a b' });
  });
});

describe('the rules', () => {
  const result = (over: Partial<T3Result>): T3Result => ({ subtaskId: 'a', status: 'ESCALATED', output: 'x', testResults: { checksRun: ['completeness'], passed: [], failed: ['completeness'] }, issues: [], peerSyncsUsed: [], correctionAttempts: 0, ...over });

  it('keep the better of two goes', () => {
    const one = result({ output: 'one' });
    const checks = (failed: string[]) => ({ checksRun: ['completeness'], passed: [], failed });
    expect(betterOf(one, result({ output: 'two' })).output).toBe('two');
    expect(betterOf(one, result({ output: 'two', testResults: checks(['completeness', 'correctness']) })).output).toBe('one');
    expect(betterOf(one, result({ output: 'two', testResults: { checksRun: [], passed: [], failed: [] } })).output).toBe('one');
    expect(betterOf(one, result({ output: 'socket hang up', noDraft: true })).output).toBe('one');
    expect(betterOf(result({ noDraft: true }), result({ output: 'two' })).output).toBe('two');
    // Whichever is kept: that there is no going again, and what broke the later one off.
    const broke = betterOf(one, result({ output: 'x', final: true, issues: ['Check failed: completeness', 'refused'], testResults: { checksRun: [], passed: [], failed: [] } }));
    expect(broke).toMatchObject({ output: 'one', final: true, issues: ['Check failed: completeness', 'refused'] });
  });

  it('do not do again what a tool may already have done or billed', async () => {
    const { canRevise } = await import('./recovery.js');
    expect(canRevise(result({ final: true }))).toBe(false);
    expect(canRevise(result({ issues: ['Check failed: completeness'] }))).toBe(true);
    expect(canRevise(result({ blockedBy: 'b' }))).toBe(false);
  });

  it('take a reply that makes no sense as "do it again"', () => {
    const stuck = [{ assignment: { subtaskId: 'a' }, result: result({}), work: '', tools: [] }] as unknown as StuckWork[];
    for (const said of ['', 'sure', '[{"id":"a","action":"ask"}]', '[{"id":"a","action":"dance"}]', '[null]']) expect(readPlans(said, stuck).get('a')).toEqual({ action: 'redo' });
  });

  it('tell the person what is missing, in words', () => {
    expect(reasonForPerson(describeFailedCheck({ failed: ['completeness', 'compliance'], notes: 'No prices — and no dates.' }))).toBe('No prices — and no dates');
    expect(reasonForPerson('Check failed: completeness')).toBe('it does not cover everything asked for');
    expect(reasonForPerson('Execution error: x')).toBe('Execution error: x');
  });
});
