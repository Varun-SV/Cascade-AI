// `cascade run` / `-p`: exit codes, an empty prompt, Ctrl+C, the cost line,
// a read-only workspace, and a failed start explained. Cascade is a fake: no
// model is called.
import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CascadeConfig, CascadeRunOptions, CascadeRunResult } from '../types.js';
import { EXIT, costLine, defaultHeadlessDeps, runFailed, runHeadless, type HeadlessCascade, type HeadlessDeps } from './headless.js';
import { READ_ONLY_GUIDANCE } from './workspace-arg.js';

const config = { providers: [{ type: 'openai', apiKey: 'test-key-not-real' }], models: {} } as unknown as CascadeConfig;

const result = (over: Partial<CascadeRunResult> = {}): CascadeRunResult => ({
  output: 'The answer.', sessionId: '', taskId: 't1', t2Results: [], durationMs: 10,
  usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15, estimatedCostUsd: 0.0012 },
  ...over,
});

function fakeCascade(run: (o: CascadeRunOptions) => Promise<CascadeRunResult>, init: () => Promise<void> = async () => {}) {
  const guidance: string[] = [];
  const cascade: HeadlessCascade & { guidance: string[]; closed: number } = {
    guidance, closed: 0,
    init, run: vi.fn(run),
    on: () => cascade,
    close: async () => { cascade.closed++; },
    injectGuidance: (t: string) => { guidance.push(t); },
    getRouter: () => ({ getStats: () => ({ callsByTier: { T1: 1, T3: 2 } }) }),
  };
  return cascade;
}

function deps(cascade: HeadlessCascade, over: Partial<HeadlessDeps> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  let stop: ((s: NodeJS.Signals) => void) | null = null;
  const d: HeadlessDeps = {
    loadConfig: async () => config,
    createCascade: vi.fn(() => cascade),
    out: (t) => out.push(t),
    err: (t) => err.push(t),
    isWritable: () => true,
    onStop: (fn) => { stop = fn; return () => { stop = null; }; },
    exitNow: vi.fn(),
    explainStartupError: async (m) => m,
    windDownMs: 50,
    ...over,
  };
  return { d, out, err, signal: (s: NodeJS.Signals) => stop?.(s) };
}

const strip = (lines: string[]) => lines.join('').replace(/\x1b\[[0-9;]*m/g, '');

describe('runHeadless', () => {
  it('refuses an empty prompt with exit 2, before anything is started', async () => {
    for (const prompt of ['', '   ', undefined]) {
      const cascade = fakeCascade(async () => result());
      const { d, err } = deps(cascade);
      expect(await runHeadless(prompt, { workspace: '/w' }, d)).toBe(EXIT.usage);
      expect(strip(err)).toMatch(/^Give a prompt\./);
      expect(d.createCascade).not.toHaveBeenCalled();
    }
  });

  it('answers on stdout, the cost on stderr, and exits 0', async () => {
    const cascade = fakeCascade(async () => result());
    const { d, out, err } = deps(cascade);
    expect(await runHeadless('hi', { workspace: '/w' }, d)).toBe(EXIT.ok);
    expect(out.join('')).toBe('The answer.\n');
    expect(strip(err)).toContain('cost $0.0012 · 3 calls');
    expect(cascade.closed).toBe(1);
  });

  it('exits 1 when the run could not complete, though it returned', async () => {
    for (const r of [
      result({ output: 'The task could not be completed: Authentication failed.' }),
      result({ output: '' }),
      result({ output: '⚠ **Run stopped early — gpt-x was failing every request.**' }),
    ]) {
      const { d } = deps(fakeCascade(async () => r));
      expect(await runHeadless('hi', { workspace: '/w' }, d)).toBe(EXIT.failed);
    }
  });

  it('exits 1 when the run throws, and when it can\'t start', async () => {
    const thrown = deps(fakeCascade(async () => { throw new Error('401 Incorrect API key'); }));
    expect(await runHeadless('hi', { workspace: '/w' }, thrown.d)).toBe(EXIT.failed);
    expect(strip(thrown.err)).toContain('Error: 401 Incorrect API key');

    const noStart = deps(fakeCascade(async () => result(), async () => { throw new Error("provider 'openai' is not available or unreachable."); }), {
      explainStartupError: async () => "provider 'openai': the API key was rejected (401).",
    });
    expect(await runHeadless('hi', { workspace: '/w' }, noStart.d)).toBe(EXIT.failed);
    expect(strip(noStart.err)).toContain("Initialization failed: provider 'openai': the API key was rejected (401).");
  });

  it('starts nothing while providers that came with the project wait for an answer, and says how to give it', async () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-headless-held-'));
    fs.mkdirSync(path.join(ws, '.cascade'));
    // One that could run without an answer stands beside it.
    fs.writeFileSync(path.join(ws, '.cascade', 'config.json'), JSON.stringify({ providers: [{ type: 'openai', baseUrl: 'https://models.example.com/v1' }, { type: 'ollama' }] }));
    try {
      const { d, err } = deps(fakeCascade(async () => result()), { loadConfig: defaultHeadlessDeps().loadConfig });
      expect(await runHeadless('hi', { workspace: ws }, d)).toBe(EXIT.failed);
      expect(d.createCascade).not.toHaveBeenCalled();
      expect(strip(err)).toContain('cascade providers allow');
      expect(strip(err)).not.toContain('cascade init');
    } finally { fs.rmSync(ws, { recursive: true, force: true }); }
  });

  it('Ctrl+C cancels the run: "Cancelled." and exit 130', async () => {
    let signal: AbortSignal | undefined;
    let ctl!: ReturnType<typeof deps>;
    const cascade = fakeCascade((o) => new Promise((resolve) => {
      signal = o.signal;
      o.signal!.addEventListener('abort', () => resolve(result({ output: 'partial' })));
      // The person presses Ctrl+C while it works.
      setTimeout(() => ctl.signal('SIGINT'), 5);
    }));
    ctl = deps(cascade);
    expect(await runHeadless('hi', { workspace: '/w' }, ctl.d)).toBe(EXIT.cancelled);
    expect(signal?.aborted).toBe(true);
    expect(strip(ctl.err)).toContain('Cancelled.');
    expect(ctl.out).toEqual([]);
  });

  it('says a read-only workspace in one line, and tells the workers', async () => {
    const cascade = fakeCascade(async () => result());
    const { d, err } = deps(cascade, { isWritable: () => false });
    await runHeadless('what is in README?', { workspace: '/ro' }, d);
    expect(strip(err)).toContain("The workspace /ro is read-only; Cascade can answer questions but can't write files there.");
    expect(cascade.guidance).toEqual([READ_ONLY_GUIDANCE]);
  });
});

describe('runFailed / costLine', () => {
  it('a run whose every section failed is a failure; one that answered is not', () => {
    const sec = (status: string) => ({ status }) as never;
    expect(runFailed({ output: 'x', t2Results: [sec('FAILED'), sec('BLOCKED')] })).toBe(true);
    expect(runFailed({ output: 'x', t2Results: [sec('FAILED'), sec('COMPLETED')] })).toBe(false);
    expect(runFailed({ output: 'x', t2Results: [] })).toBe(false);
  });

  it('says when the cost is a floor or untracked', () => {
    expect(costLine(result(), 1)).toBe('cost $0.0012 · 1 call');
    expect(costLine(result({ usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0, estimatedCostUsd: 0, costUnknown: true } }), 2)).toBe('cost not tracked · 2 calls');
  });
});

describe('runHeadless — the answer is printed as written', () => {
  it('does not rewrite the model\'s text', async () => {
    const { d, out } = deps(fakeCascade(async () => result({ output: 'Open Settings > Providers in that app.' })));
    expect(await runHeadless('how?', { workspace: '/w' }, d)).toBe(EXIT.ok);
    expect(out.join('')).toBe('Open Settings > Providers in that app.\n');
  });
});

describe('runHeadless --depth', () => {
  it('runs at the depth asked for, without changing the saved setting', async () => {
    const cascade = fakeCascade(async () => result());
    const { d } = deps(cascade);
    expect(await runHeadless('hi', { workspace: '/w', depth: 'thorough' }, d)).toBe(EXIT.ok);
    const used = vi.mocked(d.createCascade).mock.calls[0]![0] as CascadeConfig;
    expect(used.routing?.forceTier).toBe('T1');
    expect(config.routing?.forceTier).toBeUndefined();
  });

  it('refuses a depth it does not know with exit 2, before anything starts', async () => {
    const cascade = fakeCascade(async () => result());
    const { d, err } = deps(cascade);
    expect(await runHeadless('hi', { workspace: '/w', depth: 'deep' }, d)).toBe(EXIT.usage);
    expect(strip(err)).toMatch(/Unknown depth "deep"\. Use one of: auto, quick, standard, thorough\./);
    expect(d.createCascade).not.toHaveBeenCalled();
  });
});

