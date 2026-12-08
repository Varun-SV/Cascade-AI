import { describe, expect, it, vi } from 'vitest';
import { T1Administrator, type TaskPlan } from './t1-administrator.js';
import type { CascadeRouter } from '../router/index.js';
import type { ToolRegistry } from '../../tools/registry.js';
import type { CascadeConfig, GenerateResult, ImageAttachment, T1ToT2Assignment, T2Result } from '../../types.js';

type Internals = {
  compileFinalOutput: () => Promise<string>;
  decomposeTask: (p: string) => Promise<TaskPlan>;
  dispatchT2Managers: () => Promise<T2Result[]>;
  reviewT2Outputs: () => Promise<{ approved: boolean; gaps: unknown[] }>;
};

const section: T1ToT2Assignment = { sectionId: 's1', sectionTitle: 'Look', description: 'd', expectedOutput: 'o', constraints: [], t3Subtasks: [] };
const reply = (content: string): GenerateResult => ({ content, finishReason: 'stop', usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2, estimatedCostUsd: 0 } });
const PHOTO: ImageAttachment = { type: 'base64', data: 'AQID', mimeType: 'image/jpeg' };

function admin(generate: (...a: unknown[]) => Promise<GenerateResult>) {
  // The planner's own model cannot see images.
  const router = { isWrappingUp: () => false, getModelForTier: () => ({ id: 'text-only', isVisionCapable: false }), generate: vi.fn(generate) } as unknown as CascadeRouter;
  const t1 = new T1Administrator(router, { getWorkspaceRoot: () => process.cwd() } as unknown as ToolRegistry, { impliedRequirements: false, acceptanceChecks: false } as CascadeConfig);
  const inner = t1 as unknown as Internals;
  inner.decomposeTask = vi.fn(async () => ({ complexity: 'Complex', reasoning: '', sections: [section] }) as TaskPlan);
  inner.dispatchT2Managers = vi.fn(async () => []);
  inner.reviewT2Outputs = vi.fn(async () => ({ approved: true, gaps: [] }));
  inner.compileFinalOutput = vi.fn(async () => 'done');
  return { t1, inner, router };
}

describe('a Complex run given an image', () => {
  it('has a model that can see take a first look for planning, though the planner\'s own model cannot', async () => {
    const { t1, inner, router } = admin(async () => reply('A rocky slope; something lizard-shaped lower right, around x 0.7, y 0.8.'));
    await t1.execute('Find the camouflaged animal.', 'task', [PHOTO]);
    const call = vi.mocked(router.generate).mock.calls[0]!;
    // The fourth argument requires a model that can see.
    expect(call[3]).toBe(true);
    const planned = vi.mocked(inner.decomposeTask).mock.calls[0]![0];
    expect(planned).toContain('[A first look at the images, for planning; workers should look themselves: A rocky slope');
  });

  it('plans from the request as given when no model can look', async () => {
    const { t1, inner } = admin(async () => { throw new Error('no vision model'); });
    await t1.execute('Find the camouflaged animal.', 'task', [PHOTO]);
    expect(vi.mocked(inner.decomposeTask).mock.calls[0]![0]).toBe('Find the camouflaged animal.');
  });
});
