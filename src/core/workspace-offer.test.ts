import { describe, expect, it } from 'vitest';
import type { WorkspaceOffer } from '../types.js';
import { BaseTool } from '../tools/base.js';
import type { Cascade } from './cascade.js';
import { gate, model, piece, start, type Script } from './test-support/engine.js';
import { workspaceNeed, workspaceQuestion } from './workspace-offer.js';

const KINDS = [{ key: 'python', can: 'Python 3 with numpy and pandas' }, { key: 'linux', can: 'a small Linux with bash' }];
const LONG = 'Go through the sales in the attached list and make a chart of what each shop took in per month';
const need = (use: string, why = 'to draw the chart') => JSON.stringify({ use, why });

/** Python, once it is turned on. */
class There extends BaseTool {
  readonly name: string = 'run_python'; readonly description = 'Runs Python'; readonly inputSchema = { type: 'object', properties: { code: { type: 'string' } } }; override readonly remote = true;
  readonly got: Array<Record<string, unknown>> = [];
  async execute(input: Record<string, unknown>) { this.got.push(input); return '42'; }
}
class Files extends There { override readonly name = 'file_write'; override readonly inputSchema = { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' }, encoding: { type: 'string', enum: ['base64'] } } } as never; }

/** A run whose host has something to offer: what it was asked for, and what it does then. */
async function offered(depth: 'T1' | 'T2' | 'T3', script: Script, open: WorkspaceOffer['open'], more: Record<string, unknown> = {}, config: Record<string, unknown> = {}, before: (cascade: Cascade, router: Record<string, unknown>) => void = () => {}) {
  // Without a depth set by hand, as most runs are.
  const unset = 'routing' in config && !(config['routing'] as { forceTier?: string }).forceTier;
  const asked: string[][] = [];
  const r = await start(depth, { work: () => 'THE ANSWER', ...script }, { hold: true, config });
  if (unset) Object.assign(r.router, { getSelector: () => ({ getCandidatesForTier: () => [model('middle')], selectForTier: () => model('middle') }), ensureProvider: () => {} });
  before(r.cascade, r.router);
  const offer: WorkspaceOffer = { kinds: KINDS, files: ['sales.csv'], open: async (kind, why) => { asked.push([kind, why]); return open(kind, why); } };
  const run = r.cascade.run({ prompt: LONG, workspaceOffer: offer, approvalCallback: async () => ({ approved: true, always: true }), ...more });
  run.catch(() => undefined);
  return { ...r, run, opened: asked, said: () => r.cascade.getDecisionLog().filter((d) => d.kind === 'context').map((d) => d.detail) };
}

describe('the question', () => {
  const offer: WorkspaceOffer = { kinds: KINDS, files: ['sales.csv', 'a\nb.png'], open: async () => null };

  it('names what there is, the files, and what was said', () => {
    const { rules, what } = workspaceQuestion(offer, `Now for March ${'x'.repeat(20_000)}`, ['The chart for February']);
    expect(rules).toContain('- python: Python 3 with numpy and pandas\n- linux: a small Linux with bash');
    expect(what).toMatch(/^Does this request need something to be run\?\n<said_before>\nThe chart for February\n<\/said_before>\n<attached_files>\n- sales\.csv\n- a b\.png\n<\/attached_files>\n<request>\nNow for March/);
    expect(what.length).toBeLessThan(8_000);
    // The documents are read already: asked to be turned on for that, it only interrupts.
    expect(rules).toMatch(/has already read the documents that are attached/);
    expect(rules).toMatch(/What the user said before has been done already/);
    expect(workspaceQuestion(offer, 'Now for March').rules).not.toMatch(/said before/);
  });

  it('reads the reply, whatever else is around it', () => {
    expect(workspaceNeed(offer, need('python'))).toEqual({ kind: 'python', why: 'to draw the chart' });
    expect(workspaceNeed(offer, `<think>{"use":"linux"}?</think>\`\`\`json\n${need(' Python ')}\n\`\`\``)).toMatchObject({ kind: 'python' });
    expect(workspaceNeed(offer, '{"use":"python"}')).toEqual({ kind: 'python', why: '' });
    expect(workspaceNeed(offer, need('python', `${'very '.repeat(100)}long`))!.why.length).toBeLessThan(170);
    for (const none of ['none', 'NONE', 'windows', '']) expect(workspaceNeed(offer, need(none)), none).toBeUndefined();
    for (const wrong of ['', 'Yes, Python.', '{"why":"x"}', '{"use":true}']) expect(() => workspaceNeed(offer, wrong), wrong).toThrow(/could not be read/);
  });
});

describe('a run that can be given something to run things in', () => {
  const sizes: number[] = [];

  it('asks for it before the work begins, and works with it', async () => {
    for (const depth of ['T1', 'T2', 'T3'] as const) {
      const tool = new There();
      const seen: string[] = [];
      const r = await offered(depth, {
        runs: () => need('python'),
        split: () => JSON.stringify([piece('one')]),
        work: (a) => (a.nth === 1 ? { toolCalls: [{ id: 'c1', name: 'run_python', input: { code: '6*7' } }] } : 'THE ANSWER'),
      }, async () => { seen.push(...r.asked.map((a) => a.kind)); r.cascade.addRemoteTools([tool]); return { prompt: `${LONG}\n\nYOU HAVE PYTHON` }; });
      await r.run;
      expect(r.opened, depth).toEqual([['python', 'to draw the chart']]);
      // Nothing was planned or worked on before.
      expect(seen, depth).toEqual(['runs']);
      expect(r.of('work')[0]!.tools, depth).toContain('run_python');
      expect(tool.got, depth).toEqual([{ code: '6*7' }]);
      expect(r.asked.filter((a) => ['plan', 'split', 'work'].includes(a.kind))[0]!.all, depth).toContain('YOU HAVE PYTHON');
      expect(r.said(), depth).toContain('Turned on: python, to draw the chart');
    }
  });

  it('goes on without when the user says no, when it cannot be opened, and when nobody can tell', async () => {
    const without = async (runs: Script['runs'], open: WorkspaceOffer['open'], said: RegExp) => {
      const r = await offered('T3', { runs }, open);
      expect((await r.run).output).toBe('THE ANSWER');
      expect(r.of('work')[0]!.all).toContain(LONG);
      expect(r.said().join()).toMatch(said);
      return r;
    };
    await without(() => need('python'), async () => null, /Not turned on: python/);
    await without(() => need('python'), async () => { throw new Error('the tab is gone'); }, /Not turned on: python/);
    for (const runs of [() => 'I think so.', () => { throw new Error('400 no'); }]) expect((await without(runs, async () => null, /could not be decided/)).opened).toEqual([]);
  });

  it('says nothing to the user when the request needs none', async () => {
    const r = await offered('T3', {}, async () => null);
    await r.run;
    expect(r.of('runs')).toHaveLength(1);
    expect(r.opened).toEqual([]);
    expect(r.said()).toEqual([]);
  });

  it('is not even asked about for a greeting, a short question, a fast answer, or where there is nothing to offer', async () => {
    for (const more of [{ prompt: 'hi' }, { prompt: 'What is photosynthesis?' }, { fastAnswer: true }, { workspaceOffer: { kinds: [], open: async () => null } }, { workspaceOffer: undefined }]) {
      const r = await offered('T3', {}, async () => null, more, { routing: {} });
      await r.run;
      expect(r.of('runs'), JSON.stringify(more)).toEqual([]);
    }
  });

  it('is decided while the size of the request is judged', async () => {
    const size = gate<string>();
    const which = gate<string>();
    const r = await offered('T3', { runs: () => which.passed, work: (a) => (a.system.includes('Simple|Moderate|Complex') ? size.passed : 'THE ANSWER') }, async () => null, { prompt: 'Build me a small web service in Go that keeps the list of our books, and try it with a few of them' }, { routing: {} });
    await Promise.all([r.when('runs'), r.when('work')]);
    expect(r.asked).toHaveLength(2);
    size.open('Simple — one thing');
    which.open(need('linux'));
    expect((await r.run).output).toBe('THE ANSWER');
    expect(r.opened).toEqual([['linux', 'to draw the chart']]);
  });

  it('does no work when it is stopped while the user is asked', async () => {
    const stop = new AbortController();
    const r = await offered('T3', { runs: () => need('python') }, async () => { stop.abort(); return null; }, { signal: stop.signal });
    await r.run.catch(() => undefined);
    expect(r.of('work')).toEqual([]);
  });

  it('shortens a very long input once, and what it then works from: with what the host has said of the place', async () => {
    const long = 'north, 700, south, 534. '.repeat(1500);
    const r = await offered('T3', {
      runs: () => need('python'),
      work: (a) => (a.all.includes('Execute the following subtask') ? 'THE ANSWER' : a.all.includes('YOU HAVE PYTHON') ? 'SHORT. YOU HAVE PYTHON' : 'SHORT.'),
    }, async () => ({ prompt: `YOU HAVE PYTHON\n\n${LONG}\n\n${long}` }), { prompt: `${LONG}\n\n${long}`, routingPrompt: LONG }, { extendedContext: { enabled: true, maxMultiplier: 4 }, routing: { forceTier: 'T3' } }, (cascade, router) => {
      router['getReferenceContextWindow'] = () => 2_000;
      cascade.on('context:approval-required', () => { sizes.push(1); cascade.resolveContextApproval(true); });
    });
    await r.run;
    const work = r.of('work').find((a) => a.all.includes('Execute the following subtask'))!;
    expect(work.all).toContain('YOU HAVE PYTHON');
    // The request itself is there word for word, and most of what it is about is not.
    expect(work.all).toContain(LONG);
    expect(work.all.split('north, 700').length).toBeLessThan(150);
    expect(sizes).toHaveLength(1); // The user is asked about it once.
  });

  it('puts the pictures the user attached where the code can open them', async () => {
    const files = new Files();
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const r = await offered('T3', { runs: () => need('python') }, async () => { r.cascade.addRemoteTools([files]); return {}; }, { images: [{ type: 'base64', data: png, mimeType: 'image/png' }] });
    await r.run;
    expect(files.got).toHaveLength(1);
    expect(files.got[0]).toMatchObject({ content: png, encoding: 'base64' });
  });
});
