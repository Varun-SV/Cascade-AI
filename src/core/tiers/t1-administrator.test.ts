import { describe, it, expect, vi } from 'vitest';
import { T1Administrator, buildT1SystemPrompt, type TaskPlan } from './t1-administrator.js';
import type { CascadeRouter } from '../router/index.js';
import type { ToolRegistry } from '../../tools/registry.js';
import type { CascadeConfig, T1ToT2Assignment, T2Result } from '../../types.js';

function makeSection(id: string): T1ToT2Assignment {
  return {
    sectionId: id,
    sectionTitle: `Section ${id}`,
    description: 'd',
    expectedOutput: 'o',
    constraints: [],
    dependsOn: [],
    t3Subtasks: [],
  };
}

function makeTrackingManagers(count: number, active: { n: number; max: number }) {
  return Array.from({ length: count }, () => ({
    execute: vi.fn(async () => {
      active.n++;
      active.max = Math.max(active.max, active.n);
      await new Promise((r) => setTimeout(r, 15));
      active.n--;
      return {
        sectionId: 's', sectionTitle: 't', status: 'COMPLETED',
        t3Results: [], sectionSummary: 'ok', issues: [],
      } as T2Result;
    }),
    shareCompletedOutput: vi.fn(),
    // Real managers inherit this from BaseTier; the double has to carry it too.
    // The scheduler stamps each node's wave here before the wave runs, and a
    // double missing the method fails the whole run rather than the assertion,
    // which is a confusing way to learn the stub has drifted.
    setGraphPosition: vi.fn(),
  }));
}

describe('T1Administrator cross-section concurrency (t3Execution bug fix)', () => {
  // Bug: t3Execution only serialized T3 workers WITHIN one T2 section
  // (t2-manager.ts) — independent SECTIONS still ran fully in parallel via
  // t1-administrator.ts's executeWave, regardless of the setting.

  it('runs independent sections SEQUENTIALLY when t3Execution is sequential', async () => {
    const router = { getT3ExecutionMode: () => 'sequential' } as unknown as CascadeRouter;
    const admin = new T1Administrator(router, {} as ToolRegistry, {} as CascadeConfig);

    const sections = [makeSection('s1'), makeSection('s2'), makeSection('s3')];
    const active = { n: 0, max: 0 };
    const managers = makeTrackingManagers(sections.length, active);

    await (admin as unknown as { runT2sWithDependencies: (s: unknown, m: unknown, t: string) => Promise<T2Result[]> })
      .runT2sWithDependencies(sections, managers, 'task-seq');

    expect(active.max).toBe(1); // never more than one section in flight at once
    for (const m of managers) expect(m.execute).toHaveBeenCalledOnce();
  });

  it('still runs independent sections in PARALLEL when t3Execution is auto/parallel (unchanged behavior)', async () => {
    const router = { getT3ExecutionMode: () => 'parallel' } as unknown as CascadeRouter;
    const admin = new T1Administrator(router, {} as ToolRegistry, {} as CascadeConfig);

    const sections = [makeSection('s1'), makeSection('s2'), makeSection('s3')];
    const active = { n: 0, max: 0 };
    const managers = makeTrackingManagers(sections.length, active);

    await (admin as unknown as { runT2sWithDependencies: (s: unknown, m: unknown, t: string) => Promise<T2Result[]> })
      .runT2sWithDependencies(sections, managers, 'task-par');

    expect(active.max).toBe(3); // all three ran concurrently
  });
});

describe('T1Administrator.validatePlan (LLM plan JSON missing `constraints` bug fix)', () => {
  // `constraints` is a required string[] in T1ToT2Assignment/T3SubtaskSpec,
  // but that's a compile-time contract only — the LLM's plan JSON doesn't
  // honor it. A section or subtask with no `constraints` field crashed
  // T2Manager/T3Worker with "Cannot read properties of undefined (reading
  // 'join')" the moment anything called `.join`/`.map` on it, taking down
  // every section of the run at once.
  function validate(plan: TaskPlan): void {
    (new T1Administrator({} as CascadeRouter, {} as ToolRegistry, {} as CascadeConfig) as unknown as {
      validatePlan: (p: TaskPlan) => void;
    }).validatePlan(plan);
  }

  it('fills in a missing section-level `constraints` instead of leaving it undefined', () => {
    const plan = {
      complexity: 'Moderate',
      reasoning: 'r',
      sections: [{
        sectionId: 's1', sectionTitle: 'Baseline Research', description: 'd', expectedOutput: 'o',
        t3Subtasks: [],
      } as unknown as T1ToT2Assignment],
    } as TaskPlan;

    expect(() => validate(plan)).not.toThrow();
    expect(plan.sections[0]!.constraints).toEqual([]);
  });

  it('fills in a missing subtask-level `constraints` instead of leaving it undefined', () => {
    const plan = {
      complexity: 'Complex',
      reasoning: 'r',
      sections: [{
        sectionId: 's1', sectionTitle: 'Intervention Point 1', description: 'd', expectedOutput: 'o',
        constraints: [],
        t3Subtasks: [{ subtaskId: 't1', subtaskTitle: 'sub', description: 'd', expectedOutput: 'o', peerT3Ids: [] }],
      } as unknown as T1ToT2Assignment],
    } as TaskPlan;

    expect(() => validate(plan)).not.toThrow();
    expect(plan.sections[0]!.t3Subtasks[0]!.constraints).toEqual([]);
  });

  it('leaves an already-populated `constraints` array untouched', () => {
    const plan: TaskPlan = {
      complexity: 'Simple',
      reasoning: 'r',
      sections: [{
        sectionId: 's1', sectionTitle: 'Section', description: 'd', expectedOutput: 'o',
        constraints: ['must cite sources'],
        t3Subtasks: [],
      }],
    };

    validate(plan);
    expect(plan.sections[0]!.constraints).toEqual(['must cite sources']);
  });
});

describe('T1Administrator.summarizeCompletedSections (corrective replan grounding fix)', () => {
  it('includes completed and partial sections, with their summary text', () => {
    const admin = new T1Administrator({} as CascadeRouter, {} as ToolRegistry, {} as CascadeConfig);
    const results: T2Result[] = [
      { sectionId: 's1', sectionTitle: 'Auth module refactor', status: 'COMPLETED', t3Results: [], sectionSummary: 'JWT auth implemented and tested.', issues: [] },
      { sectionId: 's2', sectionTitle: 'Partial docs', status: 'PARTIAL', t3Results: [], sectionSummary: 'Half the docs written.', issues: [] },
      { sectionId: 's3', sectionTitle: 'Broken section', status: 'FAILED', t3Results: [], sectionSummary: '', issues: ['boom'] },
    ];

    const summary = (admin as unknown as { summarizeCompletedSections: (r: T2Result[]) => string })
      .summarizeCompletedSections(results);

    expect(summary).toContain('Auth module refactor');
    expect(summary).toContain('JWT auth implemented and tested.');
    expect(summary).toContain('Partial docs');
    expect(summary).toContain('Half the docs written.');
    expect(summary).not.toContain('Broken section'); // FAILED sections aren't "already done"
  });

  it('returns an empty string when nothing has completed yet', () => {
    const admin = new T1Administrator({} as CascadeRouter, {} as ToolRegistry, {} as CascadeConfig);
    const summary = (admin as unknown as { summarizeCompletedSections: (r: T2Result[]) => string })
      .summarizeCompletedSections([]);
    expect(summary).toBe('');
  });

  it('never claims a BLOCKED section is already done', () => {
    // A blocked section produced nothing, so telling a corrective replan "do
    // not redo this" would strand the work permanently — the one thing the
    // replan exists to pick up.
    const admin = new T1Administrator({} as CascadeRouter, {} as ToolRegistry, {} as CascadeConfig);
    const summary = (admin as unknown as { summarizeCompletedSections: (r: T2Result[]) => string })
      .summarizeCompletedSections([
        { sectionId: 's1', sectionTitle: 'Implement API', status: 'FAILED', t3Results: [], sectionSummary: '', issues: ['boom'] },
        { sectionId: 's2', sectionTitle: 'Integration tests', status: 'BLOCKED', t3Results: [], sectionSummary: '', issues: ['skipped'] },
      ]);
    expect(summary).toBe('');
  });
});

describe('T1Administrator.compileFinalOutput — blocked sections are not content', () => {
  /**
   * The regression this pins: `completedSections` was `status !== 'FAILED'`,
   * which was only accidentally correct while FAILED was the sole unproductive
   * state. Introducing BLOCKED made every skipped section read as finished
   * work — so an empty summary was fed to the compile step as though a manager
   * had written it, and a run whose first section failed stopped reporting
   * failure at all, because the sections blocked behind it looked like output.
   */
  const compile = (admin: T1Administrator, results: T2Result[]) =>
    (admin as unknown as { compileFinalOutput: (p: string, plan: unknown, r: T2Result[]) => Promise<string> })
      .compileFinalOutput('build the thing', { sections: [] }, results);

  it('reports failure when every section either failed or was blocked behind it', async () => {
    const admin = new T1Administrator({} as CascadeRouter, {} as ToolRegistry, {} as CascadeConfig);
    const out = await compile(admin, [
      { sectionId: 's1', sectionTitle: 'Implement API', status: 'FAILED', t3Results: [], sectionSummary: '', issues: ['provider 500'] },
      { sectionId: 's2', sectionTitle: 'Integration tests', status: 'BLOCKED', t3Results: [], sectionSummary: '', issues: ['Required upstream work "Implement API" failed. This section was not attempted, so no tokens were spent on it.'] },
    ]);

    expect(out).toContain('Task failed');
    expect(out).toContain('provider 500');
  });
});

describe('T1Administrator.reviewT2Outputs (preserve a user-chosen skip)', () => {
  // "Skip this section" converts an escalated section to PARTIAL and keeps its
  // output — but the reviewer only ever sees the summary text below, and
  // without a note explaining WHY it's incomplete, a strict QA reviewer has
  // every reason to reject it and trigger a correction plan that redoes
  // exactly the work the user just chose to stop.
  type ReviewFn = (p: string, plan: unknown, r: T2Result[]) => Promise<{ approved: boolean; reason?: string }>;

  function makeReviewer(captured: { prompt?: string }) {
    const router = {
      generate: vi.fn(async (_tier: string, options: { messages: Array<{ content: unknown }> }) => {
        captured.prompt = String(options.messages[0]?.content ?? '');
        return { content: 'APPROVED', finishReason: 'stop', usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0, estimatedCostUsd: 0 } };
      }),
    } as unknown as CascadeRouter;
    return new T1Administrator(router, {} as ToolRegistry, {} as CascadeConfig);
  }

  it('annotates a userSkipped section in the reviewer prompt', async () => {
    const captured: { prompt?: string } = {};
    const admin = makeReviewer(captured);
    const results: T2Result[] = [{
      sectionId: 's1', sectionTitle: 'Legacy migration', status: 'PARTIAL',
      t3Results: [], sectionSummary: 'Escalated worker output kept as-is.', issues: [],
      userSkipped: true,
    }];

    await (admin as unknown as { reviewT2Outputs: ReviewFn }).reviewT2Outputs('goal', {} as never, results);

    expect(captured.prompt).toContain('SKIP');
    expect(captured.prompt).toMatch(/user.*explicitly chose to SKIP|intentional decision, not a failure/i);
  });

  it('adds no such note for an ordinary section', async () => {
    const captured: { prompt?: string } = {};
    const admin = makeReviewer(captured);
    const results: T2Result[] = [{
      sectionId: 's1', sectionTitle: 'Auth module', status: 'COMPLETED',
      t3Results: [], sectionSummary: 'Done.', issues: [],
    }];

    await (admin as unknown as { reviewT2Outputs: ReviewFn }).reviewT2Outputs('goal', {} as never, results);

    expect(captured.prompt).not.toMatch(/explicitly chose to SKIP/i);
  });
});

describe('T1 planner prompt — media generation capability awareness', () => {
  // Live-reported bug: a video request produced script and direction sections
  // forever and never a section that called generate_video. T1 planned around a
  // capability whose shape it was never told — MultimodalRegistry.describe()
  // claimed "the planner sees this" while being wired into no prompt at all.
  type Decompose = (prompt: string, systemContext?: string) => Promise<TaskPlan>;

  function makeAdmin(captured: { systemPrompt?: string }, toolNames: string[]) {
    const router = {
      generate: vi.fn(async (_tier: string, options: { systemPrompt?: string }) => {
        captured.systemPrompt = options.systemPrompt;
        return {
          content: '{"complexity":"Simple","reasoning":"r","sections":[]}',
          finishReason: 'stop',
          usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2, estimatedCostUsd: 0 },
        };
      }),
    } as unknown as CascadeRouter;
    const toolRegistry = {
      getToolDefinitions: () => toolNames.map((name) => ({ name, description: '', inputSchema: {} })),
    } as unknown as ToolRegistry;
    return new T1Administrator(router, toolRegistry, {} as CascadeConfig);
  }

  it('tells the planner that video is one atomic billed call the plan must END on', async () => {
    const captured: { systemPrompt?: string } = {};
    const admin = makeAdmin(captured, ['file_write', 'generate_image', 'generate_video']);

    await (admin as unknown as { decomposeTask: Decompose }).decomposeTask('make me a 5-second video of a cat');

    expect(captured.systemPrompt).toContain('MEDIA GENERATION');
    expect(captured.systemPrompt).toContain('"generate_video" (video)');
    expect(captured.systemPrompt).toContain('ATOMIC tool call');
    expect(captured.systemPrompt).toContain('VIDEO PLANS MUST END IN THE TOOL CALL');
    // The pre-production the user explicitly asked to KEEP has to be sanctioned
    // by the same paragraph that demands the terminating call.
    expect(captured.systemPrompt).toMatch(/script, a shot list, direction/);
  });

  it('says nothing about generation when no generation tool is registered', async () => {
    const captured: { systemPrompt?: string } = {};
    const admin = makeAdmin(captured, ['file_write', 'web_search']);

    await (admin as unknown as { decomposeTask: Decompose }).decomposeTask('write a haiku');

    expect(captured.systemPrompt).not.toContain('MEDIA GENERATION');
    expect(captured.systemPrompt).not.toContain('generate_video');
  });
});

describe('buildT1SystemPrompt artifact capability', () => {
  const ARTIFACT_LINE = 'Ensure every plan includes explicit creation and verification steps for requested artifacts';

  it('asks for creation-and-verification steps for every tool that writes files', () => {
    // This was a hand-written disjunction — file_write || file_edit ||
    // run_code || pdf_create — sitting alongside the acceptance rung's own
    // set, and it had already drifted: `shell` and `generate_document` write
    // files and were missing, while `pdf_create` was here and missing from the
    // rung. Both now read one set, so neither can drift again.
    for (const tool of ['file_write', 'file_edit', 'run_code', 'pdf_create', 'shell', 'generate_document']) {
      expect(buildT1SystemPrompt((n) => n === tool)).toContain(ARTIFACT_LINE);
    }
  });

  it('says nothing about artifacts on a run that cannot write one', () => {
    expect(buildT1SystemPrompt((n) => n === 'web_search')).not.toContain(ARTIFACT_LINE);
  });
});

describe('T1 planner prompt — file capability awareness', () => {
  // The system prompt has been capability-aware since the media work above.
  // The USER prompt — which carries the JSON schema, the SPEC RULES, and a
  // fully worked example subtask — was not, and an example outweighs a rule.
  // On a hosted run (web_search/web_fetch only) it still showed `npm init`,
  // `"files": ["package.json"]` and `"acceptance": ["package.json exists and
  // parses as JSON"]`, so the plan came back full of scaffolding subtasks no
  // tool on the run could perform.
  type Decompose = (prompt: string, systemContext?: string) => Promise<TaskPlan>;

  function makePlanner(captured: { prompt?: string }, toolNames: string[]) {
    const router = {
      generate: vi.fn(async (_tier: string, options: { messages: Array<{ content: unknown }> }) => {
        const latest = options.messages[options.messages.length - 1];
        captured.prompt = typeof latest?.content === 'string' ? latest.content : '';
        return {
          content: '{"complexity":"Simple","reasoning":"r","sections":[]}',
          finishReason: 'stop',
          usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2, estimatedCostUsd: 0 },
        };
      }),
    } as unknown as CascadeRouter;
    const toolRegistry = {
      getToolDefinitions: () => toolNames.map((name) => ({ name, description: '', inputSchema: {} })),
    } as unknown as ToolRegistry;
    return new T1Administrator(router, toolRegistry, {} as CascadeConfig);
  }

  it('stops showing a scaffolding example to a run that cannot write files', async () => {
    const captured: { prompt?: string } = {};
    const admin = makePlanner(captured, ['web_search', 'web_fetch']);

    await (admin as unknown as { decomposeTask: Decompose })
      .decomposeTask('build a digital twin simulation with fault detection');

    expect(captured.prompt).not.toContain('npm init');
    expect(captured.prompt).not.toContain('package.json exists and parses as JSON');
    expect(captured.prompt).not.toMatch(/npm available/);
    expect(captured.prompt).toContain('"files": []');
    // The directory-prefix instruction is about paths, and there are none.
    expect(captured.prompt).not.toMatch(/python_exclusive\/filename\.ext/);
  });

  it('warns the planner up front that nothing can touch the disk', async () => {
    const captured: { prompt?: string } = {};
    const admin = makePlanner(captured, ['web_search']);

    await (admin as unknown as { decomposeTask: Decompose }).decomposeTask('analyse this dataset');

    expect(captured.prompt).toMatch(/NO file, shell, or code-execution tools/i);
    expect(captured.prompt).toMatch(/NEVER phrase one as a file existing/i);
  });

  it('still asks a hosted run with a media tool to plan the generation call', async () => {
    // The planner shape is chosen from `canProduceFiles`, which is correctly
    // false here — generation tools register outside `enabledTools`, so this
    // run has no disk. It does NOT follow that text is all it can produce: the
    // system prompt's MEDIA GENERATION block tells this same planner that the
    // generate_video call IS the deliverable. Reading "your written answer IS
    // the deliverable" in the user prompt is how a video plan goes back to
    // being a script and a storyboard with nothing that calls the tool.
    const captured: { prompt?: string } = {};
    const admin = makePlanner(captured, ['web_search', 'generate_video']);

    await (admin as unknown as { decomposeTask: Decompose }).decomposeTask('make a 10 second clip of a cat skating');

    expect(captured.prompt).toMatch(/NO file, shell, or code-execution tools/i);
    expect(captured.prompt).toContain('"files": []');
    expect(captured.prompt).not.toMatch(/written answer IS the deliverable/i);
    expect(captured.prompt).toMatch(/that call IS the deliverable/i);
  });

  it('leaves a run that CAN write files planning exactly as before', async () => {
    const captured: { prompt?: string } = {};
    const admin = makePlanner(captured, ['file_write', 'shell']);

    await (admin as unknown as { decomposeTask: Decompose }).decomposeTask('scaffold a node project');

    expect(captured.prompt).toContain('npm init');
    expect(captured.prompt).toContain('package.json exists and parses as JSON');
    expect(captured.prompt).toContain('python_exclusive/filename.ext');
    expect(captured.prompt).not.toMatch(/NO file, shell, or code-execution tools/i);
  });
});

// T1 was the only tier that MINTED its own task id instead of adopting the
// run's. Every id below it comes from that one, so a Complex run executed under
// an identity the host had never been told about — while `Cascade.run`
// announced a different id on `run:started`. Anything the host keys on that
// announcement therefore addressed a run that did not exist: the remote browser
// registers its live-view listener under the announced id and T3 asks for the
// browser under this one, so a Complex run drove a real provider session no
// client was ever shown. Simple and Standard runs were fine, because
// `Cascade.run` hands its id straight to T2/T3 — the break needs a tier in
// between.
describe('T1Administrator runs under the id it is given', () => {
  type Internals = {
    taskId: string;
    decomposeTask: (p: string, c?: string) => Promise<TaskPlan>;
    dispatchT2Managers: (s: T1ToT2Assignment[]) => Promise<T2Result[]>;
    reviewT2Outputs: (...a: unknown[]) => Promise<unknown>;
    compileFinalOutput: (...a: unknown[]) => Promise<string>;
  };

  /** A T1 whose every LLM step is replaced, so only the identity is under test. */
  function stubbed(): { admin: T1Administrator; seen: { dispatch?: string } } {
    const router = { getModelForTier: () => null } as unknown as CascadeRouter;
    const admin = new T1Administrator(router, {} as ToolRegistry, {} as CascadeConfig);
    const inner = admin as unknown as Internals;
    const seen: { dispatch?: string } = {};
    inner.decomposeTask = async () => ({
      complexity: 'Moderate', sections: [makeSection('s1')],
    } as TaskPlan);
    inner.dispatchT2Managers = async () => {
      // Captured HERE because this is the moment that matters: the id T1 holds
      // when it dispatches is the one that reaches T2, T3 and the browser.
      seen.dispatch = inner.taskId;
      return [{
        sectionId: 's1', sectionTitle: 't', status: 'COMPLETED',
        t3Results: [], sectionSummary: 'ok', issues: [],
      } as T2Result];
    };
    inner.reviewT2Outputs = async () => ({ approved: true, reason: '', gaps: [] });
    inner.compileFinalOutput = async () => 'done';
    return { admin, seen };
  }

  it('adopts the run id for the work it dispatches, rather than minting one', async () => {
    const { admin, seen } = stubbed();
    const result = await admin.execute('do the thing', 'run-abc');

    expect(seen.dispatch, 'the id T2/T3 — and the browser — will run under').toBe('run-abc');
    expect(result.taskId, 'and the id it reports back').toBe('run-abc');
  });

  it('announces its plan under the run id, not a private one', async () => {
    // The `plan` event is the first thing a host sees from T1, and it used to
    // name an id nothing else in the system had heard of.
    const { admin } = stubbed();
    const planned: string[] = [];
    admin.on('plan', (e: unknown) => planned.push((e as { taskId: string }).taskId));

    await admin.execute('do the thing', 'run-xyz');

    expect(planned, 'one plan, under the run id').toEqual(['run-xyz']);
  });
});

describe('T1Administrator tells each section where it sits in the plan', () => {
  it('a section that escalates asks with its position: Section 2 of 3', async () => {
    const { T2Manager } = await import('./t2-manager.js');
    const wrappers: Array<(ctx: never) => Promise<unknown>> = [];
    const spy = vi.spyOn(T2Manager.prototype, 'setEscalationCallback').mockImplementation(function (cb) { wrappers.push(cb as never); });
    try {
      const router = { getModelForTier: () => null } as unknown as CascadeRouter;
      const admin = new T1Administrator(router, {} as ToolRegistry, {} as CascadeConfig);
      const asked: unknown[] = [];
      admin.setEscalationCallback(async (ctx) => { asked.push(ctx); return { action: 'skip' }; });
      const inner = admin as unknown as {
        runT2sWithDependencies: (...a: unknown[]) => Promise<T2Result[]>;
        dispatchT2Managers: (s: T1ToT2Assignment[]) => Promise<T2Result[]>;
      };
      inner.runT2sWithDependencies = async () => [];
      await inner.dispatchT2Managers([makeSection('s1'), makeSection('s2'), makeSection('s3')]);
      expect(wrappers).toHaveLength(3);
      await wrappers[1]!({ sectionId: 's2', sectionTitle: 'Section s2', issues: [], summary: '' } as never);
      expect(asked).toEqual([expect.objectContaining({ sectionId: 's2', position: { index: 2, of: 3 } })]);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('the planned files are recorded before any section runs (Codex on #400)', () => {
  it('a file the first pass makes counts as made by this run', async () => {
    const fsp = await import('node:fs/promises');
    const os = await import('node:os');
    const path = await import('node:path');
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'cascade-before-'));
    try {
      const router = { getModelForTier: () => null } as unknown as CascadeRouter;
      const admin = new T1Administrator(router, { getWorkspaceRoot: () => root } as unknown as ToolRegistry, {} as CascadeConfig);
      const inner = admin as unknown as {
        decomposeTask: () => Promise<TaskPlan>;
        dispatchT2Managers: () => Promise<T2Result[]>;
        reviewT2Outputs: () => Promise<unknown>;
        compileFinalOutput: (p: string, plan: TaskPlan, r: T2Result[], s: unknown[]) => Promise<string>;
        filesOnDisk: (s: unknown[], since?: number) => Promise<string>;
        runStartedAt: number;
      };
      const section = { ...makeSection('s1'), t3Subtasks: [{ files: ['made.md'] }] } as unknown as T1ToT2Assignment;
      inner.decomposeTask = async () => ({ complexity: 'Moderate', sections: [section] } as TaskPlan);
      inner.dispatchT2Managers = async () => {
        // A write no inferred path could have seen (a script's own filename).
        await fsp.writeFile(path.join(root, 'made.md'), 'the deliverable');
        return [{ sectionId: 's1', sectionTitle: 't', status: 'FAILED', t3Results: [], sectionSummary: '', issues: ['x'] } as T2Result];
      };
      inner.reviewT2Outputs = async () => ({ approved: true, reason: '', gaps: [] });
      let written = '';
      inner.compileFinalOutput = async (_p, _plan, _r, sections) => { written = await inner.filesOnDisk(sections, inner.runStartedAt); return 'done'; };
      await admin.execute('make it', 'run-1');
      expect(written).toContain('made.md');
    } finally {
      await fsp.rm(root, { recursive: true, force: true });
    }
  });
});

describe('files a fix pass newly plans are recorded before it runs (Codex on #400)', () => {
  it('a file the correction pass makes counts as made by this run', async () => {
    const fsp = await import('node:fs/promises');
    const os = await import('node:os');
    const path = await import('node:path');
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'cascade-fixpass-'));
    try {
      // A board that saw no write: the file was made by a command whose target
      // could not be inferred (a script's own filename).
      const { RunMemory } = await import('../knowledge/run-memory.js');
      const board = new RunMemory(root);
      const router = { getModelForTier: () => null, getRunMemory: () => board } as unknown as CascadeRouter;
      const admin = new T1Administrator(router, { getWorkspaceRoot: () => root } as unknown as ToolRegistry, { maxReplanPasses: 1 } as CascadeConfig);
      const inner = admin as unknown as {
        decomposeTask: () => Promise<TaskPlan>;
        dispatchT2Managers: (s: T1ToT2Assignment[]) => Promise<T2Result[]>;
        reviewT2Outputs: () => Promise<unknown>;
        compileFinalOutput: (p: string, plan: TaskPlan, r: T2Result[], s: unknown[]) => Promise<string>;
        filesOnDisk: (s: unknown[], since?: number) => Promise<string>;
        runStartedAt: number;
      };
      const first = { ...makeSection('s1'), t3Subtasks: [{ files: ['notes.md'] }] } as unknown as T1ToT2Assignment;
      const fix = { ...makeSection('s2'), t3Subtasks: [{ files: ['fixed.md'] }] } as unknown as T1ToT2Assignment;
      let plans = 0;
      inner.decomposeTask = async () => ({ complexity: 'Complex', sections: [plans++ === 0 ? first : fix] } as TaskPlan);
      inner.dispatchT2Managers = async (sections) => {
        for (const s of sections) for (const sub of s.t3Subtasks ?? []) for (const f of sub.files ?? []) {
          if (f === 'fixed.md') await fsp.writeFile(path.join(root, f), 'made by the fix pass');
        }
        return sections.map((s) => ({ sectionId: s.sectionId, sectionTitle: s.sectionTitle, status: 'FAILED', t3Results: [], sectionSummary: '', issues: ['x'] } as T2Result));
      };
      inner.reviewT2Outputs = async () => ({ approved: false, reason: 'incomplete', gaps: ['more'] });
      let written = '';
      inner.compileFinalOutput = async (_p, _plan, _r, sections) => { written = await inner.filesOnDisk(sections, inner.runStartedAt); return 'done'; };
      await admin.execute('make it', 'run-1');
      expect(written).toContain('fixed.md');
    } finally {
      await fsp.rm(root, { recursive: true, force: true });
    }
  });
});

describe('an existing planned file a script changed counts as written (Codex on #400)', () => {
  async function written(commandRan: boolean): Promise<string> {
    const fsp = await import('node:fs/promises');
    const os = await import('node:os');
    const path = await import('node:path');
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'cascade-script-'));
    try {
      const report = path.join(root, 'report.md');
      await fsp.writeFile(report, 'from before the run');
      const longAgo = new Date(Date.now() - 3_600_000);
      await fsp.utimes(report, longAgo, longAgo);
      const { RunMemory } = await import('../knowledge/run-memory.js');
      const board = new RunMemory(root);
      const router = { getModelForTier: () => null, getRunMemory: () => board } as unknown as CascadeRouter;
      const admin = new T1Administrator(router, { getWorkspaceRoot: () => root } as unknown as ToolRegistry, {} as CascadeConfig);
      const inner = admin as unknown as {
        decomposeTask: () => Promise<TaskPlan>;
        dispatchT2Managers: () => Promise<T2Result[]>;
        reviewT2Outputs: () => Promise<unknown>;
        compileFinalOutput: (p: string, plan: TaskPlan, r: T2Result[], s: unknown[]) => Promise<string>;
        filesOnDisk: (s: unknown[], since?: number) => Promise<string>;
        runStartedAt: number;
      };
      const section = { ...makeSection('s1'), t3Subtasks: [{ files: ['report.md'] }] } as unknown as T1ToT2Assignment;
      inner.decomposeTask = async () => ({ complexity: 'Moderate', sections: [section] } as TaskPlan);
      inner.dispatchT2Managers = async () => {
        // A script rewrote it under a name only it knew; no worker's record holds it.
        if (commandRan) board.noteCommandRan();
        await fsp.writeFile(report, 'updated');
        return [{ sectionId: 's1', sectionTitle: 't', status: 'FAILED', t3Results: [], sectionSummary: '', issues: ['x'] } as T2Result];
      };
      inner.reviewT2Outputs = async () => ({ approved: true, reason: '', gaps: [] });
      let out = '';
      inner.compileFinalOutput = async (_p, _plan, _r, sections) => { out = await inner.filesOnDisk(sections, inner.runStartedAt); return 'done'; };
      await admin.execute('update the report', 'run-1');
      return out;
    } finally {
      await fsp.rm(root, { recursive: true, force: true });
    }
  }
  it('is named when a command ran, and not when nothing in the run could have changed it', async () => {
    expect(await written(true)).toContain('report.md');
    expect(await written(false)).not.toContain('report.md');
  });
});
