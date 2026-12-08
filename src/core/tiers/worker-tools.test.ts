import { describe, expect, it, vi } from 'vitest';
import type { GenerateResult, T2ToT3Assignment, ToolDefinition } from '../../types.js';
import type { CascadeRouter } from '../router/index.js';
import type { ToolRegistry } from '../../tools/registry.js';
import { fitToolsToSubtask, groupsFor } from './worker-tools.js';
import { T3Worker } from './t3-worker.js';

const def = (name: string): ToolDefinition => ({ name, description: name, inputSchema: { type: 'object', properties: {} } });
const ALL = [
  'file_read', 'file_write', 'file_edit', 'file_list', 'file_delete', 'glob', 'grep', 'shell', 'run_code', 'git', 'peer_message',
  'annotate_image', 'find_image', 'generate_image', 'image_analyze', 'generate_video', 'generate_document', 'pdf_create',
  'generate_speech', 'transcribe_audio', 'web_search', 'web_fetch', 'browser', 'github', 'mcp__notion__search', 'my_runtime_tool',
].map(def);

const task = (over: Partial<T2ToT3Assignment>): T2ToT3Assignment => ({
  subtaskId: 's', subtaskTitle: 'Write the handler', description: 'Implement POST /expenses with validation',
  expectedOutput: 'app.py', constraints: [], peerT3Ids: [], parentT2: 't2', ...over,
});
const names = (tools: ToolDefinition[]) => tools.map((t) => t.name);

describe('fitToolsToSubtask', () => {
  it('gives a coding subtask the core tools and leaves out media, documents, web and GitHub', () => {
    const fitted = names(fitToolsToSubtask(ALL, task({})));
    expect(fitted).toEqual(expect.arrayContaining(['file_read', 'file_write', 'file_edit', 'glob', 'grep', 'shell', 'run_code', 'git', 'peer_message']));
    for (const t of ['generate_image', 'generate_video', 'pdf_create', 'generate_speech', 'web_search', 'browser', 'github']) {
      expect(fitted).not.toContain(t);
    }
  });

  it('always keeps tools it does not know: connectors and tools made at runtime', () => {
    expect(names(fitToolsToSubtask(ALL, task({})))).toEqual(expect.arrayContaining(['mcp__notion__search', 'my_runtime_tool']));
  });

  it('adds a group when the subtask, its files or the request call for it', () => {
    expect([...groupsFor(task({ description: 'Research the latest pricing online and cite sources' }))]).toContain('web');
    expect([...groupsFor(task({ files: ['out/report.pdf'] }))]).toContain('documents');
    expect([...groupsFor(task({ files: ['assets/logo.png'] }))]).toContain('images');
    expect([...groupsFor(task({ originalRequest: 'Make a short narrated video about our product' }))]).toEqual(expect.arrayContaining(['video', 'audio']));
    expect([...groupsFor(task({ description: 'Open a pull request with the fix' }))]).toContain('github');
  });

  it('adds nothing for a plain coding subtask', () => {
    expect([...groupsFor(task({}))]).toEqual([]);
  });
});

describe('a worker\'s tools', () => {
  function worker(fit: boolean | undefined, seen: string[][]) {
    const result: GenerateResult = { content: 'done', finishReason: 'stop', usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2, estimatedCostUsd: 0 } };
    const router = {
      generate: vi.fn(async (_tier: string, opts: { tools?: ToolDefinition[]; messages: Array<{ content: unknown }> }) => {
        const content = String(opts.messages[opts.messages.length - 1]?.content ?? '');
        if (content.startsWith('Execute the following subtask completely:')) seen.push(names(opts.tools ?? []));
        if (content.startsWith('Self-test this output')) return { ...result, content: '{"completeness":"pass","correctness":"pass","compliance":"pass","notes":"ok"}' };
        return result;
      }),
      getModelForTier: () => undefined,
      ...(fit === undefined ? {} : { getWorkerToolsConfig: () => ({ fitToSubtask: fit }) }),
    } as unknown as CascadeRouter;
    const registry = {
      getToolDefinitions: () => ALL, requiresApproval: () => false, isDangerous: () => false, hasTool: () => true, execute: vi.fn(),
    } as unknown as ToolRegistry;
    return new T3Worker(router, registry, 't2');
  }

  it('is fitted to the subtask by default', async () => {
    const seen: string[][] = [];
    await worker(undefined, seen).execute(task({}), 'task');
    expect(seen[0]).toContain('file_edit');
    expect(seen[0]).not.toContain('generate_image');
  });

  it('is every tool when tools.fitToSubtask is off', async () => {
    const seen: string[][] = [];
    await worker(false, seen).execute(task({}), 'task');
    expect(seen[0]).toEqual(names(ALL));
  });

  it('gains a tool it was not offered when it calls it', async () => {
    const seen: string[][] = [];
    const w = worker(undefined, seen);
    const internals = w as unknown as { tools: ToolDefinition[]; assignment?: T2ToT3Assignment; executeTool: (tc: { id: string; name: string; input: Record<string, unknown> }) => Promise<string> };
    internals.tools = fitToolsToSubtask(ALL, task({}));
    internals.assignment = task({});
    expect(names(internals.tools)).not.toContain('web_search');
    await internals.executeTool({ id: '1', name: 'web_search', input: { query: 'x' } }).catch(() => undefined);
    expect(names(internals.tools)).toContain('web_search');
  });
});

describe('a worker\'s instructions', () => {
  it('leave the subtask to the first message, so they are the same for every worker', async () => {
    const systems: string[] = [];
    const firsts: string[] = [];
    const result: GenerateResult = { content: 'done', finishReason: 'stop', usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2, estimatedCostUsd: 0 } };
    const router = {
      generate: vi.fn(async (_tier: string, opts: { systemPrompt?: string; cacheKey?: string; messages: Array<{ content: unknown }> }) => {
        const content = String(opts.messages[opts.messages.length - 1]?.content ?? '');
        if (content.startsWith('Execute the following subtask completely:')) { systems.push(opts.systemPrompt ?? ''); firsts.push(content); }
        if (content.startsWith('Self-test this output')) return { ...result, content: '{"completeness":"pass","correctness":"pass","compliance":"pass","notes":"ok"}' };
        return result;
      }),
      getModelForTier: () => undefined,
    } as unknown as CascadeRouter;
    const registry = { getToolDefinitions: () => ALL, requiresApproval: () => false, isDangerous: () => false, hasTool: () => true, execute: vi.fn() } as unknown as ToolRegistry;
    await new T3Worker(router, registry, 't2').execute(task({ description: 'Implement POST /expenses', files: ['app.py'] }), 'task');
    await new T3Worker(router, registry, 't2').execute(task({ description: 'Write the monthly report endpoint', files: ['report.py'] }), 'task');
    expect(systems).toHaveLength(2);
    expect(systems[0]).toBe(systems[1]);
    expect(systems[0]).not.toContain('Implement POST /expenses');
    expect(firsts[0]).toContain('Implement POST /expenses');
    expect(firsts[0]).toContain('app.py');
  });

  it('carry one cache key per worker', async () => {
    const keys: string[] = [];
    const result: GenerateResult = { content: 'done', finishReason: 'stop', usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2, estimatedCostUsd: 0 } };
    const router = {
      generate: vi.fn(async (_tier: string, opts: { cacheKey?: string; messages: Array<{ content: unknown }> }) => {
        const content = String(opts.messages[opts.messages.length - 1]?.content ?? '');
        if (content.startsWith('Execute the following subtask completely:') && opts.cacheKey) keys.push(opts.cacheKey);
        if (content.startsWith('Self-test this output')) return { ...result, content: '{"completeness":"pass","correctness":"pass","compliance":"pass","notes":"ok"}' };
        return result;
      }),
      getModelForTier: () => undefined,
    } as unknown as CascadeRouter;
    const registry = { getToolDefinitions: () => ALL, requiresApproval: () => false, isDangerous: () => false, hasTool: () => true, execute: vi.fn() } as unknown as ToolRegistry;
    await new T3Worker(router, registry, 't2').execute(task({}), 'run-1');
    await new T3Worker(router, registry, 't2').execute(task({}), 'run-1');
    expect(keys).toHaveLength(2);
    expect(keys[0]).toMatch(/^cascade-run-1-/);
    expect(keys[0]).not.toBe(keys[1]);
  });
});

