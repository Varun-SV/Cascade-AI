// Models are rated by whether their work passed its check, and workers are told where work of
// their kind fell short before.
import { describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { ModelInfo } from '../../types.js';
import { ModelPerformanceTracker } from './model-performance-tracker.js';
import type { ModelSelector } from './selector.js';
import { TaskAnalyzer } from './task-analyzer.js';

const model = (id: string, usd = 0.001): ModelInfo => ({
  id, name: id, provider: 'openai', contextWindow: 128_000, maxOutputTokens: 4096, inputCostPer1kTokens: usd, outputCostPer1kTokens: usd * 2,
  isVisionCapable: false, supportsStreaming: true, isLocal: false,
} as ModelInfo);
const [small, other, strong] = [model('small'), model('other'), model('strong', 0.01)];
const selector = (t2: ModelInfo[] = [strong], t3: ModelInfo[] = [small]): ModelSelector => ({
  getCandidatesForTier: (tier: string) => (tier === 'T2' ? t2 : t3), selectForTier: () => t3[0], selectVisionModel: () => null,
}) as unknown as ModelSelector;
const TASK = 'Refactor the TypeScript function parseConfig and fix its unit tests';
const memory = (options = {}) => new ModelPerformanceTracker('/nonexistent/perf.json', options);

describe('checked work', () => {
  it('rates each model by its own checks, whatever became of the run', async () => {
    const tracker = memory();
    const analyzer = new TaskAnalyzer(tracker);
    const { taskType } = await analyzer.select(TASK, 'T3', selector());
    await analyzer.selectAnother(TASK, selector(), new Set(['openai:small']));
    for (const id of ['small', 'strong']) analyzer.noteAttempted('T3', id, taskType);
    analyzer.noteChecked('T3', 'small', taskType, ['completeness']);
    analyzer.noteChecked('T3', 'strong', taskType, []);
    analyzer.recordRunOutcome('success', { T3: 0.4 });
    expect(tracker.observedSuccessRate('small', taskType)).toBe(0);
    expect(tracker.observedSuccessRate('strong', taskType)).toBe(1);
    expect([...tracker.getAll().values()].reduce((sum, s) => sum + s.totalCostUsd, 0)).toBeCloseTo(0.4);
  });

  it('still go by how the run ended where nothing was checked', async () => {
    const tracker = memory();
    const analyzer = new TaskAnalyzer(tracker);
    const { taskType } = await analyzer.select(TASK, 'T3', selector());
    analyzer.noteAttempted('T3', 'small', taskType);
    analyzer.recordRunOutcome('failure', {});
    expect(tracker.observedSuccessRate('small', taskType)).toBe(0);
    expect(tracker.sampleCountFor('small', taskType)).toBe(1);
  });

  it('go to another model after one fell short: a manager\'s first, and only one a call can afford', async () => {
    const analyzer = new TaskAnalyzer(memory());
    const pick = async (avoid: string[], opts = {}, s = selector([strong], [small, other])) => (await analyzer.selectAnother(TASK, s, new Set(avoid), opts))?.model?.id;
    expect(await pick(['openai:small'])).toBe('strong');
    expect(await pick(['openai:small', 'openai:strong'])).toBe('other');
    expect(await pick(['openai:small'], { maxCallUsd: 0.02 })).toBe('other');
    expect(await pick(['openai:small', 'openai:strong', 'openai:other'])).toBeUndefined();
  });

  it('warn the next worker once a kind of work has often failed a check, and not before', async () => {
    const tracker = memory();
    const analyzer = new TaskAnalyzer(tracker);
    const { type } = await analyzer.analyze(TASK);
    for (let i = 0; i < 7; i++) analyzer.noteChecked('T3', 'small', type, ['completeness']);
    expect(await analyzer.adviceFor(TASK)).toEqual([]);
    analyzer.noteChecked('T3', 'small', type, [], false); // a later go is no first one
    expect(await analyzer.adviceFor(TASK)).toEqual([]);
    analyzer.noteChecked('T3', 'small', type, []);
    expect(await analyzer.adviceFor(TASK)).toEqual([expect.stringMatching(/^Cover every part/)]);
  });

  it('are counted across runs, with nothing of what the work was, unless learning is off', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-checks-'));
    try {
      const file = path.join(dir, 'perf.json');
      for (let n = 0; n < 2; n++) {
        const tracker = new ModelPerformanceTracker(file);
        for (let i = 0; i < 4; i++) tracker.recordChecks('code', ['completeness'], ['completeness']);
        await tracker.save();
      }
      expect(JSON.parse(await fs.readFile(file, 'utf-8')).checks).toEqual({ 'code:completeness': { runs: 8, failed: 8 } });
      const next = new ModelPerformanceTracker(file, { readOnly: true });
      await next.load();
      expect(next.weakChecks('code')).toEqual(['completeness']);
      next.recordChecks('data', ['completeness'], ['completeness']);
      expect(next.weakChecks('data')).toEqual([]);
    } finally { await fs.rm(dir, { recursive: true, force: true }); }
  });
});
