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

describe('a request over the length limit', () => {
  const LONG = `Build the reporting service. ${'Every report row needs its own audited line. '.repeat(400)}Totals use two decimals.`;

  it('adds nothing when the description is that whole request', () => {
    expect(LONG.length).toBeGreaterThan(ORIGINAL_REQUEST_MAX_CHARS);
    expect(originalRequestBlock(LONG, LONG, 'manager')).toBe('');
  });

  it('is cut once, with one note giving the right count', () => {
    const block = originalRequestBlock(LONG, 'Write the totals module', 'worker');
    const notes = block.match(/\[… (\d+) characters of the request left out here …\]/g) ?? [];
    expect(notes).toHaveLength(1);
    const kept = boundOriginalRequest(LONG);
    expect(block).toContain(kept);
    expect(Number(/(\d+) characters/.exec(notes[0]!)![1])).toBe(LONG.length - (kept.length - notes[0]!.length - 2));
  });
});

describe('the planner\'s unstated requirements', () => {
  const NOTES = ['An expense dated in the future is refused', 'Nobody approves their own expense'];

  it('come after the request in a block of their own, marked as below it', () => {
    const block = originalRequestBlock(REQUEST, 'Write the POST /items handler', 'worker', NOTES);
    expect(block.indexOf('</original_request>')).toBeLessThan(block.indexOf('<planner_notes>'));
    expect(block).toContain('- An expense dated in the future is refused');
    expect(block).toMatch(/not from the user, and never above the request/);
  });

  it('take nothing from a near-limit request, which still arrives whole', () => {
    const half = 'Each row of the export lists the order and its totals. '.repeat(70);
    const nearLimit = `${half}The JSON field is named exactly fulfilment_ref. ${half}`.slice(0, ORIGINAL_REQUEST_MAX_CHARS - 100);
    expect(nearLimit).toContain('fulfilment_ref');
    const block = originalRequestBlock(nearLimit, 'Write the exporter', 'worker', NOTES);
    expect(block).toContain(nearLimit.trim());
    expect(block).not.toMatch(/characters of the request left out here/);
    expect(block).toContain('<planner_notes>');
  });

  it('leave the end of a long request (the latest instructions) as long as before', () => {
    const LONG = `Earlier context. ${'Older notes about the project. '.repeat(500)}Latest: name the field fulfilment_ref.`;
    const withNotes = originalRequestBlock(LONG, 'Write the exporter', 'worker', NOTES);
    const without = originalRequestBlock(LONG, 'Write the exporter', 'worker');
    expect(withNotes.startsWith(without)).toBe(true);
    expect(withNotes).toContain(boundOriginalRequest(LONG));
    expect(withNotes).toContain('Latest: name the field fulfilment_ref.');
  });

  it('still reach a worker whose description is the request', () => {
    expect(originalRequestBlock(REQUEST, REQUEST, 'worker', NOTES)).toMatch(/^Unstated requirements the planner added/);
  });

  it('reach every worker\'s first prompt through the manager, the request kept whole beside them', async () => {
    const half = 'Each row of the export lists the order and its totals. '.repeat(70);
    const nearLimit = `${half}The JSON field is named exactly fulfilment_ref. ${half}`.slice(0, ORIGINAL_REQUEST_MAX_CHARS - 100);
    const workerPrompts: string[] = [];
    const router = {
      generate: vi.fn(async (_tier: string, options: { messages: Array<{ content: unknown }> }) => {
        const latest = options.messages[options.messages.length - 1];
        const content = typeof latest?.content === 'string' ? latest.content : '';
        if (content.startsWith('Execute the following subtask completely:')) { workerPrompts.push(content); return makeResult('done'); }
        if (content.startsWith('Self-test this output')) {
          return makeResult('{"completeness":"pass","correctness":"pass","compliance":"pass","notes":"ok"}');
        }
        return makeResult('ok');
      }),
      getModelForTier: () => undefined,
    } as unknown as CascadeRouter;
    const assignment: T1ToT2Assignment = {
      sectionId: 's1', sectionTitle: 'Export', description: 'Build the exporter', expectedOutput: 'exporter', constraints: [],
      t3Subtasks: [{ subtaskId: 'x', subtaskTitle: 'Exporter', description: 'Write the exporter', expectedOutput: 'code', constraints: [], peerT3Ids: [] }],
      originalRequest: nearLimit,
      impliedRequirements: NOTES,
    };
    await new T2Manager(router, makeToolRegistry(), 't1-root').execute(assignment, 'task-1');
    expect(workerPrompts).toHaveLength(1);
    expect(workerPrompts[0]).toContain('The JSON field is named exactly fulfilment_ref.');
    expect(workerPrompts[0]).not.toMatch(/characters of the request left out here/);
    expect(workerPrompts[0]).toContain('- Nobody approves their own expense');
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

  it('on the Moderate route, gives a long request to the workers once and not again to the manager', async () => {
    const LONG = `Build the reporting service. ${'Every report row needs its own audited line. '.repeat(400)}Totals use two decimals.`;
    const workerPrompts: string[] = [];
    const managerPrompts: string[] = [];
    const router = {
      generate: vi.fn(async (tier: string, options: { messages: Array<{ content: unknown }> }) => {
        const latest = options.messages[options.messages.length - 1];
        const content = typeof latest?.content === 'string' ? latest.content : '';
        if (content.startsWith('Execute the following subtask completely:')) { workerPrompts.push(content); return makeResult('done'); }
        if (content.startsWith('Self-test this output')) {
          return makeResult('{"completeness":"pass","correctness":"pass","compliance":"pass","notes":"ok"}');
        }
        if (content.startsWith('Decompose this section')) {
          managerPrompts.push(content);
          return makeResult(JSON.stringify([
            { subtaskId: 'a', subtaskTitle: 'Rows', description: 'Write the row writer', expectedOutput: 'rows', constraints: [], peerT3Ids: [] },
          ]));
        }
        return makeResult(tier === 'T2' ? 'summary' : 'ok');
      }),
      getModelForTier: () => undefined,
    } as unknown as CascadeRouter;
    // As cascade.ts builds the root manager's assignment: the request is its description.
    const assignment: T1ToT2Assignment = {
      sectionId: 'task', sectionTitle: 'Direct Task', description: LONG,
      expectedOutput: 'A complete resolution of the task.', constraints: [], t3Subtasks: [],
      originalRequest: LONG,
    };
    await new T2Manager(router, makeToolRegistry(), 'root').execute(assignment, 'task-1');

    expect(managerPrompts[0]).not.toContain('<original_request>');
    expect(workerPrompts).toHaveLength(1);
    expect(workerPrompts[0]!.match(/characters of the request left out here/g)).toHaveLength(1);
    expect(workerPrompts[0]).toContain('Totals use two decimals.');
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
