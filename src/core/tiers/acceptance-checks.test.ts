import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { T1Administrator, type TaskPlan } from './t1-administrator.js';
import type { CascadeRouter } from '../router/index.js';
import type { ToolRegistry } from '../../tools/registry.js';
import type { CascadeConfig, GenerateResult, T1ToT2Assignment, T2Result } from '../../types.js';
import { ACCEPTANCE_DIR, acceptanceChecksPrompt, parseAcceptanceChecks, withAcceptanceChecks } from './acceptance-checks.js';

const CHECKS = { path: `${ACCEPTANCE_DIR}/test_acceptance.py`, command: `python3 -m pytest -q ${ACCEPTANCE_DIR}/test_acceptance.py`, content: 'def test_future_date_refused():\n    assert True\n' };
const section = (id: string, deps: string[] = []): T1ToT2Assignment => ({
  sectionId: id, sectionTitle: `Section ${id}`, description: 'd', expectedOutput: 'o', constraints: [], dependsOn: deps,
  t3Subtasks: [{ subtaskId: `${id}-w`, subtaskTitle: 'w', description: 'd', expectedOutput: 'o', constraints: ['keep it small'], peerT3Ids: [], files: [`${id}.py`] }],
});

describe('parseAcceptanceChecks', () => {
  it('reads the tests, with words around the JSON', () => {
    expect(parseAcceptanceChecks(`Here:\n${JSON.stringify(CHECKS)}`)).toEqual(CHECKS);
  });

  it('gives none for a skip, or anything outside the rules', () => {
    for (const reply of [
      '{"skip": true}', 'no json', '[]',
      JSON.stringify({ ...CHECKS, path: 'tests/test_x.py' }),
      JSON.stringify({ ...CHECKS, path: `${ACCEPTANCE_DIR}/../../etc/x.py` }),
      JSON.stringify({ ...CHECKS, command: 'pytest\nrm -rf /' }),
      JSON.stringify({ ...CHECKS, command: '' }),
      JSON.stringify({ ...CHECKS, content: '  ' }),
    ]) expect(parseAcceptanceChecks(reply)).toBeNull();
  });
});

describe('withAcceptanceChecks', () => {
  it('tells every worker about the tests and runs them last, after every section', () => {
    const plan = withAcceptanceChecks({ sections: [section('a'), section('b', ['a'])] }, CHECKS);
    expect(plan.sections.map((s) => s.sectionId)).toEqual(['a', 'b', 'acceptance-checks']);
    for (const s of plan.sections.slice(0, 2)) {
      expect(s.t3Subtasks[0]!.constraints).toEqual(['keep it small', expect.stringContaining(`${CHECKS.path} (run with: ${CHECKS.command})`)]);
    }
    const run = plan.sections[2]!;
    expect(run.dependsOn).toEqual(['a', 'b']);
    expect(run.t3Subtasks[0]!.description).toContain(CHECKS.command);
    expect(run.t3Subtasks[0]!.description).toMatch(/fix the code it tests \(never the test\)/);
    expect(run.t3Subtasks[0]!.constraints).toEqual(['Never edit, skip or delete the acceptance tests.']);
  });

  it('replaces an earlier run step rather than adding a second, and names a fix pass\'s own', () => {
    const once = withAcceptanceChecks({ sections: [section('a')] }, CHECKS);
    const again = withAcceptanceChecks(once, CHECKS, '-fix-1');
    expect(again.sections.map((s) => s.sectionId)).toEqual(['a', 'acceptance-checks-fix-1']);
  });
});

describe('acceptanceChecksPrompt', () => {
  it('gives the request and the planned files, and allows a skip', () => {
    const p = acceptanceChecksPrompt('Build an expense tool. Unstated requirements: refuse future dates', { sections: [section('api')] });
    expect(p).toContain('refuse future dates');
    expect(p).toContain('files: api.py');
    expect(p).toMatch(/Invent no names/);
    expect(p).toContain('{"skip": true}');
  });
});

// ── through T1 ──────────────────────────────────────────────────────────
type T1Internals = {
  decomposeTask: (p: string, c?: string) => Promise<TaskPlan>;
  dispatchT2Managers: (s: T1ToT2Assignment[]) => Promise<T2Result[]>;
  reviewT2Outputs: (p: string, plan: TaskPlan, r: T2Result[]) => Promise<{ approved: boolean; gaps: unknown[] }>;
  compileFinalOutput: (p: string, plan: TaskPlan, r: T2Result[]) => Promise<string>;
};
const reply = (content: string): GenerateResult => ({ content, finishReason: 'stop', usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2, estimatedCostUsd: 0 } });

let dir = '';
afterEach(() => { if (dir) fs.rmSync(dir, { recursive: true, force: true }); dir = ''; });

function admin(opts: { config?: Partial<CascadeConfig>; remote?: boolean; tools?: string[]; answer?: string }) {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-acceptance-'));
  const prompts: string[] = [];
  const router = {
    isWrappingUp: () => false, getModelForTier: () => undefined,
    generate: vi.fn(async (_t: string, o: { messages: Array<{ content: unknown }> }) => {
      const p = String(o.messages[0]?.content ?? '');
      prompts.push(p);
      return reply(p.startsWith('Before anyone builds this') ? (opts.answer ?? JSON.stringify(CHECKS)) : '[]');
    }),
  } as unknown as CascadeRouter;
  const registry = {
    getWorkspaceRoot: () => dir,
    getToolDefinitions: () => (opts.tools ?? ['file_read', 'file_write', 'shell']).map((name) => ({ name, description: name, inputSchema: { type: 'object' } })),
    getTool: (name: string) => (name === 'file_write' ? { remote: opts.remote === true } : undefined),
  } as unknown as ToolRegistry;
  const t1 = new T1Administrator(router, registry, (opts.config ?? {}) as CascadeConfig);
  const inner = t1 as unknown as T1Internals;
  inner.decomposeTask = vi.fn(async () => ({ complexity: 'Complex', reasoning: 'r', sections: [section('api')] }) as TaskPlan);
  inner.dispatchT2Managers = vi.fn(async (s: T1ToT2Assignment[]) => s.map((x) => ({ sectionId: x.sectionId, sectionTitle: x.sectionTitle, status: 'COMPLETED', t3Results: [], sectionSummary: 'ok', issues: [] }) as T2Result));
  inner.reviewT2Outputs = vi.fn(async () => ({ approved: true, gaps: [] }));
  inner.compileFinalOutput = vi.fn(async () => 'the answer');
  return { t1, inner, prompts };
}

describe('a Thorough run that builds files', () => {
  it('writes the tests into the workspace and runs them as the last section', async () => {
    const { t1, inner } = admin({});
    await t1.execute('Build an expense tool', 'task');
    expect(fs.readFileSync(path.join(dir, CHECKS.path), 'utf8')).toBe(CHECKS.content);
    const dispatched = vi.mocked(inner.dispatchT2Managers).mock.calls[0]![0];
    expect(dispatched.map((s) => s.sectionId)).toEqual(['api', 'acceptance-checks']);
    expect(dispatched[0]!.t3Subtasks[0]!.constraints.join(' ')).toContain(CHECKS.path);
  });

  it('goes on without tests when they are off, files are remote, nothing writes files, or the planner skips', async () => {
    for (const opts of [
      { config: { acceptanceChecks: false } },
      { remote: true },
      { tools: ['web_search', 'file_read'] },
      { answer: '{"skip": true}' },
    ]) {
      const { t1, inner } = admin(opts);
      await t1.execute('Build an expense tool', 'task');
      expect(vi.mocked(inner.dispatchT2Managers).mock.calls[0]![0].map((s) => s.sectionId)).toEqual(['api']);
      expect(fs.existsSync(path.join(dir, ACCEPTANCE_DIR))).toBe(false);
    }
  });
});
