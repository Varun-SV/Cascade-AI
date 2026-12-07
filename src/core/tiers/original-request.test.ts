import { describe, expect, it, vi } from 'vitest';
import type { GenerateResult, T1ToT2Assignment, ToolDefinition } from '../../types.js';
import type { CascadeRouter } from '../router/index.js';
import type { ToolRegistry } from '../../tools/registry.js';
import { boundOriginalRequest, originalRequestBlock, ORIGINAL_REQUEST_MAX_CHARS } from './original-request.js';
import { T2Manager } from './t2-manager.js';

function makeResult(content: string): GenerateResult {
  return { content, finishReason: 'stop', usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2, estimatedCostUsd: 0 } };
}

function makeToolRegistry(): ToolRegistry {
  const definitions: ToolDefinition[] = [];
  return {
    getToolDefinitions: () => definitions,
    requiresApproval: () => false,
    isDangerous: () => false,
    hasTool: () => false,
    execute: vi.fn(),
  } as unknown as ToolRegistry;
}

const REQUEST = 'Build an inventory service. POST /items with a duplicate sku must return 409 Conflict, and quantities are integers named qty.';

describe('boundOriginalRequest', () => {
  it('passes a request under the limit through whole', () => {
    expect(boundOriginalRequest(`  ${REQUEST}\n`)).toBe(REQUEST);
  });

  it('keeps the start and a longer end of a long request, and says what was left out', () => {
    const long = `START ${'a'.repeat(20_000)} LATEST MESSAGE`;
    const bounded = boundOriginalRequest(long);
    expect(bounded.startsWith('START')).toBe(true);
    expect(bounded.endsWith('LATEST MESSAGE')).toBe(true);
    expect(bounded).toMatch(/characters of the request left out here/);
    // The cut itself is the limit; only the one-line note is added.
    expect(bounded.length).toBeLessThan(ORIGINAL_REQUEST_MAX_CHARS + 80);
  });
});

describe('originalRequestBlock', () => {
  it('marks the request as context and tells a worker to follow it on details', () => {
    const block = originalRequestBlock(REQUEST, 'Write the POST /items handler', 'worker');
    expect(block).toContain('<original_request>');
    expect(block).toContain('409 Conflict');
    expect(block).toMatch(/Do only your subtask/);
    expect(block).toMatch(/follow the request/);
  });

  it('adds nothing without a request', () => {
    expect(originalRequestBlock(undefined, 'anything', 'worker')).toBe('');
    expect(originalRequestBlock('   ', 'anything', 'manager')).toBe('');
  });

  it('adds nothing when the description already is the request', () => {
    // A run with one worker hands it the request as its description; repeating
    // it would only double the prompt.
    expect(originalRequestBlock(REQUEST, `Context first.\n${REQUEST.replace(/ /g, '\n')}`, 'worker')).toBe('');
  });
});

describe('the original request reaches every worker', () => {
  it('is in each worker\'s first prompt and in the manager\'s planning prompt', async () => {
    const workerPrompts: string[] = [];
    const managerPrompts: string[] = [];
    const router = {
      generate: vi.fn(async (tier: string, options: { messages: Array<{ content: unknown }> }) => {
        const latest = options.messages[options.messages.length - 1];
        const content = typeof latest?.content === 'string' ? latest.content : '';
        if (content.startsWith('Execute the following subtask completely:')) {
          workerPrompts.push(content);
          return makeResult('done');
        }
        if (content.startsWith('Self-test this output')) {
          return makeResult('{"completeness":"pass","correctness":"pass","compliance":"pass","notes":"ok"}');
        }
        if (content.startsWith('Decompose this section')) {
          managerPrompts.push(content);
          return makeResult(JSON.stringify([
            { subtaskId: 'a', subtaskTitle: 'Handler', description: 'Write the POST /items handler', expectedOutput: 'handler', constraints: [], peerT3Ids: [] },
            { subtaskId: 'b', subtaskTitle: 'Model', description: 'Write the item model', expectedOutput: 'model', constraints: [], peerT3Ids: [] },
          ]));
        }
        return makeResult(tier === 'T2' ? 'summary' : 'ok');
      }),
      getModelForTier: () => undefined,
    } as unknown as CascadeRouter;

    const assignment: T1ToT2Assignment = {
      sectionId: 's1',
      sectionTitle: 'API',
      description: 'Build the items API',
      expectedOutput: 'Working endpoints',
      constraints: [],
      t3Subtasks: [],
      originalRequest: REQUEST,
    };
    const result = await new T2Manager(router, makeToolRegistry(), 't1-root').execute(assignment, 'task-1');

    expect(result.status).toBe('COMPLETED');
    expect(managerPrompts).toHaveLength(1);
    expect(managerPrompts[0]).toContain('409 Conflict');
    expect(workerPrompts).toHaveLength(2);
    for (const prompt of workerPrompts) {
      expect(prompt).toContain('<original_request>');
      expect(prompt).toContain('quantities are integers named qty');
    }
  });

  it('leaves the prompts as they were when the run has no request to pass', async () => {
    const workerPrompts: string[] = [];
    const router = {
      generate: vi.fn(async (_tier: string, options: { messages: Array<{ content: unknown }> }) => {
        const latest = options.messages[options.messages.length - 1];
        const content = typeof latest?.content === 'string' ? latest.content : '';
        if (content.startsWith('Execute the following subtask completely:')) workerPrompts.push(content);
        if (content.startsWith('Self-test this output')) {
          return makeResult('{"completeness":"pass","correctness":"pass","compliance":"pass","notes":"ok"}');
        }
        return makeResult('ok');
      }),
      getModelForTier: () => undefined,
    } as unknown as CascadeRouter;
    const assignment: T1ToT2Assignment = {
      sectionId: 's1',
      sectionTitle: 'Notes',
      description: 'Write notes',
      expectedOutput: 'Notes',
      constraints: [],
      t3Subtasks: [{ subtaskId: 'x', subtaskTitle: 'Notes', description: 'Write notes', expectedOutput: 'Notes', constraints: [], peerT3Ids: [] }],
    };
    await new T2Manager(router, makeToolRegistry(), 't1-root').execute(assignment, 'task-1');
    expect(workerPrompts).toHaveLength(1);
    expect(workerPrompts[0]).not.toContain('original_request');
  });
});
