import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { T1Administrator, type TaskPlan } from './t1-administrator.js';
import type { CascadeRouter } from '../router/index.js';
import type { ToolRegistry } from '../../tools/registry.js';
import type { CascadeConfig, GenerateResult, T1ToT2Assignment, T2Result } from '../../types.js';
import { ACCEPTANCE_DIR, acceptanceChecksPrompt, acceptanceDirFor, acceptanceStatus, parseAcceptanceChecks, withAcceptanceChecks } from './acceptance-checks.js';
import { T3Worker, shouldRequireArtifact } from './t3-worker.js';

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

  it('asks for Python tests that run with nothing installed, and the command it names does', () => {
    const p = acceptanceChecksPrompt('Build an expense tool', { sections: [section('api')] }, `${ACCEPTANCE_DIR}/run1`);
    expect(p).not.toMatch(/pytest: /);
    const command = /for Python, (python3? -m unittest discover -s \S+?)[;)]/.exec(p)![1]!;
    // From the workspace, with the work under test beside Cascade's own folder.
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-unittest-'));
    try {
      fs.mkdirSync(path.join(ws, ACCEPTANCE_DIR, 'run1'), { recursive: true });
      fs.writeFileSync(path.join(ws, 'work.py'), 'def two():\n    return 2\n');
      const test = path.join(ws, ACCEPTANCE_DIR, 'run1', 'test_acceptance.py');
      const run = (expected: number) => { fs.writeFileSync(test, `import unittest\nimport work\nclass T(unittest.TestCase):\n    def test_two(self):\n        self.assertEqual(work.two(), ${expected})\n`); return spawnSync('sh', ['-c', command], { cwd: ws, encoding: 'utf8' }); };
      const good = run(2);
      expect([good.status, good.stderr]).toEqual([0, expect.stringContaining('Ran 1 test')]);
      expect(run(333).status).not.toBe(0);
    } finally { fs.rmSync(ws, { recursive: true, force: true }); }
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

const RUN_DIR = acceptanceDirFor('task');
const RUN_CHECKS = { ...CHECKS, path: `${RUN_DIR}/test_acceptance.py`, command: `python3 -m pytest -q ${RUN_DIR}/test_acceptance.py` };

function admin(opts: { config?: Partial<CascadeConfig>; remote?: boolean; tools?: string[]; answer?: string; before?: (dir: string) => void }) {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-acceptance-'));
  opts.before?.(dir);
  const prompts: string[] = [];
  const router = {
    isWrappingUp: () => false, getModelForTier: () => undefined,
    generate: vi.fn(async (_t: string, o: { messages: Array<{ content: unknown }> }) => {
      const p = String(o.messages[0]?.content ?? '');
      prompts.push(p);
      return reply(p.startsWith('Before anyone builds this') ? (opts.answer ?? JSON.stringify(RUN_CHECKS)) : '[]');
    }),
  } as unknown as CascadeRouter;
  const registry = {
    getWorkspaceRoot: () => dir,
    getToolDefinitions: () => (opts.tools ?? ['file_read', 'file_write', 'shell']).map((name) => ({ name, description: name, inputSchema: { type: 'object' } })),
    getTool: (name: string) => (name === 'file_write' ? { remote: opts.remote === true } : undefined),
    isProtected: () => false,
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
    expect(fs.readFileSync(path.join(dir, RUN_CHECKS.path), 'utf8')).toBe(CHECKS.content);
    const dispatched = vi.mocked(inner.dispatchT2Managers).mock.calls[0]![0];
    expect(dispatched.map((s) => s.sectionId)).toEqual(['api', 'acceptance-checks']);
    expect(dispatched[0]!.t3Subtasks[0]!.constraints.join(' ')).toContain(RUN_CHECKS.path);
  });

  it('asks for the tests in this run\'s own folder, and refuses a path outside it', async () => {
    const { t1, inner, prompts } = admin({ answer: JSON.stringify(CHECKS) });
    await t1.execute('Build an expense tool', 'task');
    expect(prompts.find((p) => p.startsWith('Before anyone builds this'))).toContain(`${RUN_DIR}/`);
    expect(vi.mocked(inner.dispatchT2Managers).mock.calls[0]![0].map((s) => s.sectionId)).toEqual(['api']);
  });

  it('never writes over a file that is already there', async () => {
    const { t1, inner } = admin({ before: (d) => { fs.mkdirSync(path.join(d, RUN_DIR), { recursive: true }); fs.writeFileSync(path.join(d, RUN_CHECKS.path), 'theirs'); } });
    await t1.execute('Build an expense tool', 'task');
    expect(fs.readFileSync(path.join(dir, RUN_CHECKS.path), 'utf8')).toBe('theirs');
    expect(vi.mocked(inner.dispatchT2Managers).mock.calls[0]![0].map((s) => s.sectionId)).toEqual(['api']);
  });

  it('fails closed when the folder leads outside the workspace', async () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-outside-'));
    try {
      const { t1, inner } = admin({ before: (d) => { fs.mkdirSync(path.join(d, ACCEPTANCE_DIR), { recursive: true }); fs.symlinkSync(outside, path.join(d, RUN_DIR)); } });
      await t1.execute('Build an expense tool', 'task');
      expect(fs.readdirSync(outside)).toEqual([]);
      expect(vi.mocked(inner.dispatchT2Managers).mock.calls[0]![0].map((s) => s.sectionId)).toEqual(['api']);
    } finally { fs.rmSync(outside, { recursive: true, force: true }); }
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

// ── whether they ran, by what the tool reported ─────────────────────────
const step = (id: string, runs: Array<{ command: string; ok: boolean }> | undefined): T2Result => ({
  sectionId: id, sectionTitle: id, status: 'COMPLETED', sectionSummary: 'All tests pass!', issues: [],
  t3Results: [{ subtaskId: 'w', status: 'COMPLETED', output: 'All tests pass!', testResults: { checksRun: [], passed: [], failed: [] }, issues: [], peerSyncsUsed: [], correctionAttempts: 0, commandRuns: runs }],
});

describe('acceptanceStatus', () => {
  it('is what the last run of the test command exited with', () => {
    expect(acceptanceStatus([step('acceptance-checks', [{ command: CHECKS.command, ok: false }, { command: CHECKS.command, ok: true }])], CHECKS)).toBe('passed');
    expect(acceptanceStatus([step('acceptance-checks', [{ command: CHECKS.command, ok: true }, { command: CHECKS.command, ok: false }])], CHECKS)).toBe('failed');
    expect(acceptanceStatus([step('acceptance-checks', [{ command: `cd . &&   ${CHECKS.command}`, ok: true }])], CHECKS)).toBe('passed');
  });

  it('is not run when no worker ran it, whatever the summary says', () => {
    expect(acceptanceStatus([step('acceptance-checks', undefined)], CHECKS)).toBe('not run');
    expect(acceptanceStatus([step('acceptance-checks', [{ command: 'ls', ok: true }])], CHECKS)).toBe('not run');
    expect(acceptanceStatus([step('api', [{ command: CHECKS.command, ok: true }])], CHECKS)).toBe('not run');
  });

  it('is not run when the command only appears as text, is piped, or has more around it', () => {
    for (const command of [
      `echo "${CHECKS.command}"`,
      `printf '%s\\n' '${CHECKS.command}'`,
      `${CHECKS.command} | tail -3`,
      `${CHECKS.command} || true`,
      `${CHECKS.command}; echo done`,
      `cd . && ls && ${CHECKS.command}x`,
      `cd $(mktemp -d) && ${CHECKS.command}`,
    ]) {
      expect(acceptanceStatus([step('acceptance-checks', [{ command, ok: true }])], CHECKS), command).toBe('not run');
    }
  });

  it('counts the command run exactly, or after cd steps only', () => {
    expect(acceptanceStatus([step('acceptance-checks', [{ command: `  ${CHECKS.command}  `, ok: true }])], CHECKS)).toBe('passed');
    expect(acceptanceStatus([step('acceptance-checks', [{ command: `cd /work/app && cd . && ${CHECKS.command}`, ok: false }])], CHECKS)).toBe('failed');
  });

  it('reads the latest run step: a fix pass\'s', () => {
    const results = [step('acceptance-checks', [{ command: CHECKS.command, ok: false }]), step('acceptance-checks-fix-1', [{ command: CHECKS.command, ok: true }])];
    expect(acceptanceStatus(results, CHECKS)).toBe('passed');
  });
});

describe('the final review', () => {
  it('is told the status the tool reported, never that the tests ran when nothing shows it', async () => {
    const prompts: string[] = [];
    const router = { generate: vi.fn(async (_t: string, o: { messages: Array<{ content: unknown }> }) => { prompts.push(String(o.messages[0]?.content ?? '')); return reply('APPROVED'); }) } as unknown as CascadeRouter;
    const t1 = new T1Administrator(router, {} as ToolRegistry, {} as CascadeConfig);
    const internals = t1 as unknown as { acceptance: typeof CHECKS; reviewT2Outputs: (p: string, plan: TaskPlan, r: T2Result[]) => Promise<unknown> };
    internals.acceptance = CHECKS;
    const plan = { complexity: 'Complex', reasoning: '', sections: [] } as unknown as TaskPlan;
    await internals.reviewT2Outputs('goal', plan, [step('acceptance-checks', undefined)]);
    await internals.reviewT2Outputs('goal', plan, [step('acceptance-checks', [{ command: CHECKS.command, ok: false }])]);
    await internals.reviewT2Outputs('goal', plan, [step('acceptance-checks', [{ command: CHECKS.command, ok: true }])]);
    expect(prompts[0]).toMatch(/were NOT RUN/);
    expect(prompts[1]).toMatch(/FAILED on their last run/);
    expect(prompts[2]).toMatch(/PASSED on their last run/);
  });
});

describe('a worker\'s command runs', () => {
  it('records each shell command and whether it exited successfully', async () => {
    const execute = vi.fn()
      .mockResolvedValueOnce('3 passed in 0.1s')
      .mockResolvedValueOnce('Exit 1:\n1 failed')
      .mockRejectedValueOnce(new Error('spawn failed'));
    const registry = {
      getToolDefinitions: () => [{ name: 'shell', description: 's', inputSchema: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] } }],
      requiresApproval: () => false, isDangerous: () => false, hasTool: () => true, execute, getTool: () => undefined,
    } as unknown as ToolRegistry;
    const router = { getModelForTier: () => undefined } as unknown as CascadeRouter;
    const w = new T3Worker(router, registry, 't2') as unknown as {
      tools: unknown[]; executeTool: (tc: { id: string; name: string; input: Record<string, unknown> }) => Promise<string>;
      buildResult: (...a: unknown[]) => { commandRuns?: Array<{ command: string; ok: boolean }> };
    };
    w.tools = registry.getToolDefinitions();
    for (const command of ['pytest -q', 'pytest -q', 'pytest -q']) await w.executeTool({ id: command, name: 'shell', input: { command } }).catch(() => undefined);
    expect(w.buildResult('COMPLETED', 'out', { checksRun: [], passed: [], failed: [] }, [], 0).commandRuns).toEqual([
      { command: 'pytest -q', ok: true }, { command: 'pytest -q', ok: false }, { command: 'pytest -q', ok: false },
    ]);
  });
});

describe('the run step is not a file to make', () => {
  it('requires no file of the worker that runs the tests, though its text names the test file', () => {
    const run = withAcceptanceChecks({ sections: [section('a')] }, CHECKS).sections[1]!.t3Subtasks[0]!;
    expect(run.producesFiles).toBe(false);
    expect(shouldRequireArtifact(run, ['file_write', 'shell'])).toBe(false);
    // Without the flag, the same text would demand the file.
    expect(shouldRequireArtifact({ ...run, producesFiles: undefined }, ['file_write', 'shell'])).toBe(true);
  });

  it('reads a dot-folder path whole, dot included', () => {
    const w = new T3Worker({ getModelForTier: () => undefined } as unknown as CascadeRouter, {} as ToolRegistry, 't2') as unknown as {
      extractArtifactPaths: (a: { description: string; expectedOutput: string; files?: string[] }) => string[];
    };
    expect(w.extractArtifactPaths({ description: 'Write .github/settings.json and .cascade/acceptance/r/test_a.py', expectedOutput: 'done' }))
      .toEqual(['.github/settings.json', '.cascade/acceptance/r/test_a.py']);
    expect(w.extractArtifactPaths({ description: 'Create src/app.py', expectedOutput: 'report.md' })).toEqual(['src/app.py', 'report.md']);
  });
});

