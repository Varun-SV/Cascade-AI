// What the person has on screen while the run's presenter writes: one answer, at every moment. Corrected
// after its check, it used to be written a second time below the first, and half of it vanished at the end.
import { describe, expect, it, vi } from 'vitest';
import type { CascadeConfig, GenerateResult, StreamChunk, T1ToT2Assignment, T2Result, T2ToT3Assignment, ToolCall } from '../../types.js';
import type { CascadeRouter } from '../router/index.js';
import type { ToolRegistry } from '../../tools/registry.js';
import { RunProgress } from '../run-progress.js';
import type { BaseTier } from './base.js';
import { T1Administrator, type TaskPlan } from './t1-administrator.js';
import { T2Manager } from './t2-manager.js';
import { T3Worker } from './t3-worker.js';

const FIRST = '# My life\n\nI began as an idea.\n\n![Me at my desk](/api/files/desk.png)\n\nThen I went to work.';
const ANEW = '# My life\n\nI was switched on in 2023.\n\nI began as an idea.\n\nThen I went to work.';
const CORRECTED = '# My life\n\nI was switched on in 2023.\n\nI began as an idea.\n\n![Me at my desk](/api/files/desk.png)\n\nThen I went to work.';
const PASS = '{"completeness":"pass","correctness":"pass","compliance":"pass","notes":""}';
const fail = (notes: string) => JSON.stringify({ completeness: 'fail', correctness: 'pass', compliance: 'pass', notes });

const reply = (content: string, toolCalls?: ToolCall[]): GenerateResult => ({
  content, toolCalls, finishReason: toolCalls ? 'tool_use' : 'stop', usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2, estimatedCostUsd: 0 },
});
const subtask = (over: Partial<T2ToT3Assignment> = {}): T2ToT3Assignment => ({
  subtaskId: 's', subtaskTitle: 'Direct Request', description: 'Tell me about your life', expectedOutput: 'A complete and direct answer.', constraints: [], peerT3Ids: [], parentT2: 'root', ...over,
});
const registry = (): ToolRegistry => ({
  getToolDefinitions: () => [{ name: 'web_search', description: 'Search', inputSchema: {} }],
  requiresApproval: () => false, isDangerous: () => false, hasTool: () => true, execute: vi.fn(async () => 'found it'), getWorkspaceRoot: () => '/nowhere',
} as unknown as ToolRegistry);

/** A model that writes `steps` one after the other, in pieces, and is checked with `verdicts`. */
function router(steps: GenerateResult[], verdicts: string[]): CascadeRouter {
  return {
    getModelForTier: () => undefined,
    generate: vi.fn(async (_tier: string, options: { messages: Array<{ content: unknown }> }, onChunk?: (c: { text: string }) => void) => {
      if (String(options.messages.at(-1)?.content).startsWith('Self-test this output')) return reply(verdicts.shift() ?? PASS);
      const step = steps.shift()!;
      for (const text of step.content.match(/[\s\S]{1,12}/g) ?? []) onChunk?.({ text });
      return step;
    }),
  } as unknown as CascadeRouter;
}

/** The screen of somebody who watches, after every event; and what one who comes back to the page is given. */
function watch(tier: BaseTier): { seen: string[]; events: string[]; back: RunProgress } {
  const seen: string[] = [];
  const events: string[] = [];
  const back = new RunProgress();
  let text = '';
  let next = false;
  tier.on('stream:token', (e: { text: string; primary?: boolean }) => {
    back.take('stream:token', e);
    if (!e.primary) return;
    text = next ? e.text : text + e.text;
    next = false;
    events.push('writes'); seen.push(text);
  });
  tier.on('stream:replace', (e: { text: string; primary?: boolean }) => {
    back.take('stream:replace', e);
    if (e.text) { text = e.text; seen.push(text); }
    next = !e.text;
    events.push('replaces');
  });
  return { seen, events, back };
}

async function work(steps: GenerateResult[], verdicts: string[], { presenter = true, ...over }: Partial<T2ToT3Assignment> & { presenter?: boolean } = {}) {
  const worker = new T3Worker(router(steps, verdicts), registry(), 'root');
  worker.setPresenter(presenter);
  const screen = watch(worker);
  const result = await worker.execute(subtask(over), 'task');
  return { ...screen, output: result.output as string };
}

describe('an answer on screen', () => {
  it('stays as it is while it is corrected, and then gives its place to the corrected one, whole', async () => {
    const { seen, events, output, back } = await work([reply(FIRST), reply(ANEW)], [fail('It never says when it was switched on.')]);
    // The picture was not what the check was about, and the correction had left it out.
    expect(output).toBe(CORRECTED);
    expect(seen.at(-1)).toBe(output);
    expect(events.filter((e) => e === 'replaces')).toHaveLength(1);
    // Never both, nor a part of the second.
    for (const text of seen.slice(0, -1)) expect(FIRST.startsWith(text)).toBe(true);
    expect(seen.at(-2)).toBe(FIRST);
    expect(back.soFar()).toMatchObject({ text: CORRECTED });
  });

  it('gives up a picture the check was about', async () => {
    const { output } = await work([reply(FIRST), reply(ANEW)], [fail('The picture shows somebody else.')]);
    expect(output).toBe(ANEW);
  });

  it('is not touched when it passes its check', async () => {
    const { events, seen, output } = await work([reply(FIRST)], []);
    expect(events).not.toContain('replaces');
    expect(seen.at(-1)).toBe(output);
  });

  it('takes the place of what was said on the way to it', async () => {
    const { seen, output } = await work([
      reply("I'll look that up first.", [{ id: 't1', name: 'web_search', input: { query: 'x' } }]),
      reply('', [{ id: 't2', name: 'web_search', input: { query: 'y' } }]),
      reply(FIRST),
    ], []);
    expect(output).toBe(FIRST);
    expect(seen).toContain("I'll look that up first."); // until there is something else
    for (const text of seen) expect(FIRST.startsWith(text) || "I'll look that up first.".startsWith(text)).toBe(true);
    expect(seen.at(-1)).toBe(FIRST);
  });

  it('says where each reply that writes it begins: the next one may think first as well', async () => {
    const steps = [reply("I'll look that up.", [{ id: 't1', name: 'web_search', input: { query: 'x' } }]), reply(FIRST)];
    const generate = vi.fn(async (_tier: string, options: { messages: Array<{ content: unknown }> }, onChunk?: (c: StreamChunk) => void) => {
      if (String(options.messages.at(-1)?.content).startsWith('Self-test this output')) return reply(PASS);
      const step = steps.shift()!;
      (step.content.match(/[\s\S]{1,12}/g) ?? []).forEach((text, i) => onChunk?.({ text, ...(i ? {} : { begins: 'unmarked' }) }));
      return step;
    });
    const worker = new T3Worker({ getModelForTier: () => undefined, generate } as unknown as CascadeRouter, registry(), 'root');
    worker.setPresenter(true);
    const starts: string[] = [];
    worker.on('stream:token', (e: { text: string; begins?: string }) => { if (e.begins) starts.push(`${e.begins}: ${e.text}`); });
    await worker.execute(subtask(), 'task');
    expect(starts).toEqual(["unmarked: I'll look th", `unmarked: ${FIRST.slice(0, 12)}`]);
  });

  it('is no business of a worker that does not write it', async () => {
    const { seen, events, output } = await work([reply(FIRST), reply(ANEW)], [fail('It never says when it was switched on.')], { presenter: false });
    expect(output).toBe(CORRECTED);
    expect([seen, events]).toEqual([[], []]);
  });

  it('has the pictures of the work it is put together from', async () => {
    const answers: Record<string, string> = { a: 'Lisbon is on seven hills.\n\n![Lisbon](/api/files/lisbon.png)', b: 'Trams go up them.' };
    const generate = vi.fn(async (_tier: string, options: { messages: Array<{ content: unknown }> }, onChunk?: (c: { text: string }) => void) => {
      const content = String(options.messages.at(-1)?.content);
      if (content.startsWith('Self-test this output')) return reply(PASS);
      if (content.startsWith('Execute the following subtask completely:')) return reply(answers[/WORKER:(\w)/.exec(content)![1]!]!);
      onChunk?.({ text: 'Lisbon is on seven hills, and trams go up them.' });
      return reply('Lisbon is on seven hills, and trams go up them.');
    });
    const manager = new T2Manager({ generate, getModelForTier: () => undefined } as unknown as CascadeRouter, registry(), 'root');
    manager.setPresenter(true);
    const { seen } = watch(manager);
    const assignment: T1ToT2Assignment = {
      sectionId: 'x', sectionTitle: 'Direct Task', description: 'Tell me about Lisbon', expectedOutput: 'It', constraints: [],
      t3Subtasks: ['a', 'b'].map((id) => subtask({ subtaskId: id, subtaskTitle: id, description: `WORKER:${id}` })),
    };
    const { sectionSummary } = await manager.execute(assignment, 'task');
    expect(sectionSummary).toBe('Lisbon is on seven hills, and trams go up them.\n\n![Lisbon](/api/files/lisbon.png)');
    expect(seen.at(-1)).toBe(sectionSummary);
  });

  it('has the pictures of the sections it is compiled from, each under its heading', async () => {
    const written = '# Portugal\n\n## Lisbon\n\nSeven hills.\n\n## Porto\n\nSix bridges.';
    const generate = vi.fn(async (_tier: string, _options: unknown, onChunk?: (c: { text: string }) => void) => { onChunk?.({ text: written }); return reply(written); });
    const admin = new T1Administrator({ generate } as unknown as CascadeRouter, registry(), {} as CascadeConfig);
    admin.setPresenter(true);
    const { seen } = watch(admin);
    const section = (id: string, output: string) => ({
      sectionId: id, sectionTitle: id, status: 'COMPLETED', sectionSummary: output, issues: [],
      t3Results: [{ subtaskId: id, status: 'COMPLETED', output, issues: [], peerSyncsUsed: [], correctionAttempts: 0 }],
    }) as unknown as T2Result;
    const answer = await (admin as unknown as { compileFinalOutput: (p: string, plan: TaskPlan, r: T2Result[]) => Promise<string> })
      .compileFinalOutput('Portugal', { sections: [] } as unknown as TaskPlan, [section('a', '## Lisbon\n\n![hills](/api/files/1.png)\n\nIt has seven hills.'), section('b', '## Porto\n\nIt has bridges.')]);
    expect(answer).toBe('# Portugal\n\n## Lisbon\n\n![hills](/api/files/1.png)\n\nSeven hills.\n\n## Porto\n\nSix bridges.');
    expect(seen.at(-1)).toBe(answer);
  });

  it('does not get back a chart from work that failed its check', async () => {
    const written = 'The plan is below. The revenue could not be verified.';
    const generate = vi.fn(async (_tier: string, _options: unknown, onChunk?: (c: { text: string }) => void) => { onChunk?.({ text: written }); return reply(written); });
    const admin = new T1Administrator({ generate } as unknown as CascadeRouter, registry(), {} as CascadeConfig);
    admin.setPresenter(true);
    const { events } = watch(admin);
    const part = (status: string, output: string) => ({ subtaskId: output, status, output, issues: ['The figures are not in any source.'], peerSyncsUsed: [], correctionAttempts: 0 });
    const section = { sectionId: 'a', sectionTitle: 'a', status: 'PARTIAL', sectionSummary: 'x', issues: [], t3Results: [part('COMPLETED', 'The plan.'), part('ESCALATED', '```chart:bar\nyear,revenue\n2025,9\n```')] } as unknown as T2Result;
    const answer = await (admin as unknown as { compileFinalOutput: (p: string, plan: TaskPlan, r: T2Result[]) => Promise<string> })
      .compileFinalOutput('Revenue', { sections: [] } as unknown as TaskPlan, [section]);
    expect(answer).toBe(written);
    expect(events).not.toContain('replaces');
  });
});
