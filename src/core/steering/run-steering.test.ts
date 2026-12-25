// A message sent while a run is going on. A small model says whose it is; that manager has its
// workers take it in; and the administrator knows of it, from the user and again from the manager,
// so that its review does not call it a mistake. The whole engine, with a stand-in for the models.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Cascade } from '../cascade.js';
import type { CascadeConfig, CascadeRunResult, ModelInfo, ToolCall } from '../../types.js';
import { withAdded } from './changes.js';
import { leftToSay } from './standing.js';
import type { SteerUpdate } from './steering.js';

const model = (id: string): ModelInfo => ({
  id, name: id, provider: 'openai', contextWindow: 200_000, maxOutputTokens: 8_000, inputCostPer1kTokens: 0.001,
  outputCostPer1kTokens: 0.001, isVisionCapable: false, supportsStreaming: false, supportsToolUse: true, isLocal: false,
} as ModelInfo);

const KINDS = {
  sort: 'A team is working on a request', plan: 'Analyze this task and create an execution plan', review: 'You are a strict QA Reviewer',
  compile: 'Compile a final, coherent response', compose: 'Write the final answer', check: 'Self-test this output', adjust: 'While your team works on this section',
  recover: 'These pieces of work', tests: 'Before anyone builds this, write the acceptance tests', split: 'Decompose this section', summary: 'Summarize these T3', facts: 'Extract durable project facts',
} as const;
type Kind = keyof typeof KINDS | 'work';
interface Ask { kind: Kind; text: string; all: string; model: string; nth: number }
type Say = string | { content?: string; toolCalls: ToolCall[] };
type Script = Partial<Record<Kind, (ask: Ask) => Say | Promise<Say>>>;

const PASS = '{"completeness":"pass","correctness":"pass","compliance":"pass","notes":""}';
const FAIL = (notes: string) => `{"completeness":"fail","correctness":"pass","compliance":"pass","notes":"${notes}"}`;
const USUAL: Record<Kind, (ask: Ask) => Say> = {
  sort: () => '{"kind":"change","for":["api"]}', plan: () => plan(), review: () => 'APPROVED', compile: () => 'THE ANSWER', compose: () => 'THE ANSWER',
  check: () => PASS, adjust: () => 'no idea', recover: () => 'no idea', split: () => '[]', summary: (a) => `Summary of ${/section "([^"]+)"/.exec(a.text)?.[1]}`, facts: () => '[]', tests: () => '{"skip":true}',
  work: (a) => `draft ${a.nth}`,
};

const piece = (id: string, more: Record<string, unknown> = {}) => ({ subtaskId: id, subtaskTitle: `Do ${id}`, description: `Do ${id}`, expectedOutput: 'x', constraints: [], peerT3Ids: [], dependsOn: [], ...more });
const section = (id: string, title: string, pieces = [piece(`${id}-work`)], more: Record<string, unknown> = {}) =>
  ({ sectionId: id, sectionTitle: title, description: `Do the ${title}`, expectedOutput: 'x', constraints: [], dependsOn: [], t3Subtasks: pieces, ...more });
const plan = (sections = [section('api', 'Backend'), section('docs', 'Docs')]) => JSON.stringify({ complexity: 'Complex', reasoning: 'two parts', sections });
/** A promise the test settles when it likes. */
function gate<T = void>() {
  let open!: (v: T) => void;
  const passed = new Promise<T>((r) => { open = r; });
  return { passed, open };
}

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

async function start(forceTier: 'T1' | 'T2' | 'T3', script: Script, more: { prompt?: string; config?: Record<string, unknown>; signal?: AbortSignal; local?: boolean; hold?: boolean } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-steer-'));
  dirs.push(dir);
  const cascade = new Cascade({
    version: '1.0', defaultIdentityId: 'default', providers: [], models: {}, routing: { forceTier }, impliedRequirements: false, acceptanceChecks: false,
    tools: { shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false, enabledTools: [] },
    telemetry: { enabled: false }, memory: { maxSessionMessages: 1000, autoSummarizeAt: 150000, retentionDays: 90 }, workspace: {}, rateLimits: { providerTpm: { openai: 1e9 } }, ...more.config,
  } as unknown as CascadeConfig, dir);
  await cascade.init();
  const router = (cascade as unknown as { router: Record<string, unknown> }).router;
  const tiers = router['tierModels'] as Map<string, ModelInfo>;
  tiers.set('T1', model('strong')); tiers.set('T2', model('middle')); tiers.set('T3', model('small'));
  // A model on the user's own machine beside the others, for files that may not leave it.
  if (more.local) Object.assign(router, { getPrivateModel: () => ({ ...model('own'), isLocal: true }), isPrivateModel: (m: ModelInfo) => m.isLocal, ensureProvider: () => {} });
  const asked: Ask[] = [];
  const waiting: Array<{ fits: (a: Ask) => boolean; seen: (a: Ask) => void }> = [];
  router['getProvider'] = (m: ModelInfo) => ({
    generate: async (options: { messages: Array<{ role: string; content: unknown }> }) => {
      const texts = options.messages.map((x) => (typeof x.content === 'string' ? x.content : JSON.stringify(x.content)));
      const text = texts.at(-1)!;
      const kind = (Object.keys(KINDS) as Array<keyof typeof KINDS>).find((k) => text.startsWith(KINDS[k])) ?? 'work';
      const ask: Ask = { kind, text, all: texts.join('\n---\n'), model: m.id, nth: asked.filter((a) => a.kind === kind).length + 1 };
      asked.push(ask);
      for (const w of [...waiting]) if (w.fits(ask)) { waiting.splice(waiting.indexOf(w), 1); w.seen(ask); }
      const said = await (script[kind] ?? USUAL[kind])(ask);
      const { content = '', toolCalls = [] } = typeof said === 'string' ? { content: said } : said;
      return { content, toolCalls, finishReason: toolCalls.length ? 'tool_use' : 'stop', usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2, estimatedCostUsd: 0 } };
    },
  });
  const updates: SteerUpdate[] = [];
  cascade.on('steer', (u: SteerUpdate) => updates.push(u));
  const actions: string[] = [];
  cascade.on('tier:status', (e: { role?: string; currentAction?: string }) => { if (e.role === 'T1' && e.currentAction) actions.push(e.currentAction); });
  const run: Promise<CascadeRunResult> = more.hold ? new Promise(() => {}) : cascade.run({ prompt: more.prompt ?? 'Build me a small web service in Go, with documentation', approvalCallback: async () => ({ approved: true, always: true }), ...(more.signal ? { signal: more.signal } : {}) });
  run.catch(() => undefined);
  return {
    cascade, dir, run, asked, updates, actions, router,
    /** The next call like this, once it is made (or the one already made). */
    when: (kind: Kind, fits: (a: Ask) => boolean = () => true): Promise<Ask> => {
      const already = asked.find((a) => a.kind === kind && fits(a));
      return already ? Promise.resolve(already) : new Promise((seen) => waiting.push({ fits: (a) => a.kind === kind && fits(a), seen }));
    },
    of: (kind: Kind, fits: (a: Ask) => boolean = () => true) => asked.filter((a) => a.kind === kind && fits(a)),
    states: (id?: string) => updates.filter((u) => !id || u.id === id).map((u) => u.status),
  };
}
const RUST = 'Use Rust instead of Go';
const about = (what: string) => (a: Ask) => a.all.includes(what);

describe('a change sent while the work is going on', () => {
  it('goes to the manager whose part it touches, and to no one else', async () => {
    const first = gate<string>();
    const r = await start('T1', { work: (a) => (a.all.includes('Do api-work') && a.nth <= 2 && !a.all.includes(RUST) ? first.passed : 'done') });
    await r.when('work', about('Do api-work'));
    r.cascade.steer(RUST);
    await r.when('sort');
    await new Promise((s) => setTimeout(s, 20));
    first.open('written in Go');
    const result = await r.run;
    // The small model read it, with the plan and the state of each part.
    expect(r.of('sort').map((a) => a.model)).toEqual(['small']);
    expect(r.of('sort')[0]!.text).toMatch(/\[api\] Backend \(being worked on\)[\s\S]*\[docs\] Docs/);
    // The worker on that part heard it, in the user's words, before it handed anything in.
    const told = r.of('work', (a) => a.text.includes(RUST));
    expect(told).toHaveLength(1);
    expect(told[0]!.all).toContain('Do api-work');
    expect(told[0]!.all).toContain('written in Go');
    expect(r.of('work', (a) => a.all.includes('Do docs-work') && a.all.includes(RUST))).toEqual([]);
    expect(result.output).toBe('THE ANSWER');
    expect(result.steered).toEqual([expect.objectContaining({ text: RUST, status: 'done', to: ['Backend'] })]);
    expect(r.states()).toEqual(['sorting', 'passed', 'working', 'done']);
  });

  it('is known to the administrator at once, and its review is told who has worked it in', async () => {
    const first = gate<string>();
    const r = await start('T1', { work: (a) => (a.all.includes('Do api-work') && !a.all.includes(RUST) ? first.passed : 'done') });
    await r.when('work', about('Do api-work'));
    r.cascade.steer(RUST);
    await new Promise((s) => setTimeout(s, 30));
    expect(r.actions.at(-1)).toBe('Passed your change to Backend');
    first.open('written in Go');
    await r.run;
    const review = r.of('review')[0]!.text;
    // Part of the request, above the rest, and in the section that did it.
    expect(review).toMatch(/Original Request:[\s\S]*Since then[\s\S]*wins[\s\S]*Use Rust instead of Go[\s\S]*T2 Manager Summaries/);
    expect(review).toMatch(/\*\*Backend\*\*[\s\S]*asked for[\s\S]*Use Rust instead of Go[\s\S]*has worked it in[\s\S]*\*\*Docs\*\*/);
    expect(r.of('compile')[0]!.text).toContain(RUST);
  });

  it('counts in the worker\'s own check as part of what was asked', async () => {
    const first = gate<string>();
    const r = await start('T1', { work: (a) => (a.all.includes('Do api-work') && !a.all.includes(RUST) ? first.passed : 'now in Rust') });
    await r.when('work', about('Do api-work'));
    r.cascade.steer(RUST);
    await new Promise((s) => setTimeout(s, 30));
    first.open('written in Go');
    await r.run;
    const checks = r.of('check', about('Do api-work'));
    expect(checks).toHaveLength(1); // the draft it overtook was never checked, and never handed in
    expect(checks[0]!.text).toContain('now in Rust');
    expect(checks[0]!.text).toMatch(/the user asked for this change[\s\S]*Use Rust instead of Go/);
    expect(r.of('check', about('Do docs-work'))[0]!.text).not.toContain(RUST);
  });

  it('sends a finished worker back to its own work, before the section is summed up', async () => {
    const slow = gate<string>();
    const two = plan([section('api', 'Backend', [piece('store'), piece('routes')]), section('docs', 'Docs')]);
    const r = await start('T1', {
      plan: () => two,
      adjust: () => '{"pieces":[{"id":"store","instructions":"Store it in SQLite, not in memory."}],"add":[]}',
      work: (a) => (a.all.includes('Do routes') ? slow.passed : a.text.includes('SQLite') ? 'stored in SQLite' : 'kept in memory'),
    });
    await r.when('check', about('Do store'));
    await new Promise((s) => setTimeout(s, 20)); // it is done, and its neighbour is not
    r.cascade.steer('Keep the data in SQLite');
    const again = await r.when('work', (a) => a.text.includes('Keep the data in SQLite'));
    slow.open('routes done');
    await r.run;
    expect(again.all).toContain('kept in memory');
    expect(again.text).toContain('Store it in SQLite, not in memory.');
    // Its manager saw where each piece stood, and only that worker was told.
    expect(r.of('adjust')[0]!.text).toMatch(/PIECE store \(finished\)[\s\S]*kept in memory[\s\S]*PIECE routes \(being worked on\)/);
    expect(r.of('work', (a) => a.all.includes('Do routes') && a.all.includes('SQLite'))).toEqual([]);
    const summary = r.of('summary', about('stored in SQLite'));
    expect(summary).toHaveLength(1);
    expect(summary[0]!.text).not.toContain('kept in memory');
  });

  it('reaches a piece that has not started in its first message', async () => {
    const slow = gate<string>();
    const two = plan([section('api', 'Backend', [piece('store'), piece('routes', { dependsOn: ['store'] })]), section('docs', 'Docs')]);
    const r = await start('T1', { plan: () => two, adjust: () => '{"pieces":[{"id":"routes","instructions":"Prefix every route with /v2."}]}', work: (a) => (a.all.includes('Do store') && !a.all.includes('Do routes') ? slow.passed : 'done') });
    await r.when('work', about('Do store'));
    r.cascade.steer('Version the API');
    await r.when('adjust');
    await new Promise((s) => setTimeout(s, 20));
    slow.open('stored');
    await r.run;
    const routes = r.of('work', (a) => a.text.includes('Do routes'));
    expect(routes).toHaveLength(1);
    expect(routes[0]!.text).toContain('Version the API');
    expect(routes[0]!.text).toContain('Prefix every route with /v2.');
  });

  it('gets a piece of its own when none of the others could take it on', async () => {
    const slow = gate<string>();
    const two = plan([section('api', 'Backend', [piece('store'), piece('routes')]), section('docs', 'Docs')]);
    const r = await start('T1', {
      plan: () => two, adjust: () => '{"pieces":[],"add":[{"title":"Load test","description":"Measure it under load","expectedOutput":"numbers","dependsOn":["routes"]}]}',
      work: (a) => (a.all.includes('Do routes') && !a.all.includes('Measure it') ? slow.passed : a.text.includes('Measure it') ? '900 requests a second' : 'done'),
    });
    await r.when('work', about('Do routes'));
    r.cascade.steer('Also tell me how much load it takes');
    await r.when('adjust');
    await new Promise((s) => setTimeout(s, 20));
    expect(r.of('work', about('Measure it'))).toEqual([]); // it builds on one that is not done
    slow.open('routes done');
    const result = await r.run;
    expect(r.of('summary', about('900 requests a second'))).toHaveLength(1);
    expect(result.t2Results.find((t) => t.sectionId === 'api')!.t3Results).toHaveLength(3);
    expect(result.steered![0]!.status).toBe('done');
  });

  it('is heard by everyone in the section when its manager cannot say who it is for', async () => {
    const slow = gate<string>();
    const r = await start('T1', { plan: () => plan([section('api', 'Backend', [piece('store'), piece('routes')]), section('docs', 'Docs')]), work: (a) => (a.all.includes(RUST) || a.all.includes('Do docs-work') ? 'done' : slow.passed) });
    await r.when('work', about('Do routes'));
    r.cascade.steer(RUST);
    await r.when('adjust');
    await new Promise((s) => setTimeout(s, 20));
    slow.open('in Go');
    await r.run;
    expect(r.of('work', (a) => a.text.includes(RUST))).toHaveLength(2);
  });

  it('takes up again a section that was handed in, while the others go on', async () => {
    const slow = gate<string>();
    const r = await start('T1', { work: (a) => (a.all.includes('Do docs-work') ? slow.passed : a.text.includes(RUST) ? 'now in Rust' : 'written in Go') });
    await r.when('summary', about('Backend'));
    await new Promise((s) => setTimeout(s, 20));
    r.cascade.steer(RUST);
    await r.when('summary', about('now in Rust')); // before the documentation is done
    slow.open('documented');
    const result = await r.run;
    expect(result.t2Results).toHaveLength(2);
    expect(result.t2Results.find((t) => t.sectionId === 'api')!.t3Results.map((t) => t.output)).toEqual(['now in Rust']);
    expect(r.of('compile')[0]!.text).not.toContain('written in Go');
    expect(r.of('review')).toHaveLength(1);
    expect(result.steered![0]).toMatchObject({ status: 'done', to: ['Backend'] });
  });

  it('is reviewed with the rest when it comes during the review', async () => {
    const reviewing = gate<string>();
    const r = await start('T1', { review: (a) => (a.nth === 1 ? reviewing.passed : 'APPROVED'), work: (a) => (a.text.includes(RUST) ? 'now in Rust' : 'written in Go') });
    await r.when('review');
    r.cascade.steer(RUST);
    await r.when('sort');
    reviewing.open('APPROVED');
    await r.run;
    expect(r.of('review')).toHaveLength(2);
    expect(r.of('review')[1]!.text).toContain(RUST);
    expect(r.of('compile')[0]!.text).toContain('now in Rust');
  });

  it('is in the plan when it comes before there is one', async () => {
    const thinking = gate<string>();
    const r = await start('T1', { plan: () => thinking.passed });
    await r.when('plan');
    r.cascade.steer(RUST);
    const sorting = await r.when('sort');
    expect(sorting.text).toContain('Still being planned');
    await new Promise((s) => setTimeout(s, 20));
    expect(r.states()).toEqual(['sorting', 'passed']); // held by the administrator
    thinking.open(plan());
    const result = await r.run;
    // Now that there are parts, it goes to the one it is for.
    expect(r.of('sort')).toHaveLength(2);
    expect(r.of('work', (a) => a.all.includes(RUST) && a.all.includes('Do api-work')).length).toBeGreaterThan(0);
    expect(result.steered![0]).toMatchObject({ status: 'done', to: ['Backend'] });
  });

  it('is told to its worker directly in a run with one, and checked against', async () => {
    const step = gate<Say>();
    const r = await start('T3', { sort: () => '{"kind":"change"}', work: (a) => (a.nth === 1 ? step.passed : 'a story about a wolf') }, { prompt: 'Write a story about a fox', config: { tools: { shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false, enabledTools: ['file_list'] } } });
    await r.when('work');
    r.cascade.steer('Make it a wolf');
    await r.when('sort');
    await new Promise((s) => setTimeout(s, 20));
    step.open({ toolCalls: [{ id: 'c1', name: 'file_list', input: { path: '.' } }] });
    const result = await r.run;
    expect(r.of('work')[1]!.text).toContain('Make it a wolf');
    expect(result.output).toBe('a story about a wolf');
    expect(r.of('check').at(-1)!.text).toContain('Make it a wolf');
    // One worker does it all: there is nobody else to name.
    expect(result.steered).toEqual([{ id: expect.any(String), text: 'Make it a wolf', status: 'done' }]);
  });

  it('is not said to be in when that worker could not get it right', async () => {
    const step = gate<Say>();
    const r = await start('T3', { sort: () => '{"kind":"change"}', work: (a) => (a.nth === 1 ? step.passed : 'a story about a fox'), check: () => FAIL('It is still a fox.') }, { prompt: 'Write a story about a fox', config: { tools: { shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false, enabledTools: ['file_list'] } } });
    await r.when('work');
    r.cascade.steer('Make it a wolf');
    await r.when('sort');
    await new Promise((s) => setTimeout(s, 20));
    step.open({ toolCalls: [{ id: 'c1', name: 'file_list', input: { path: '.' } }] });
    const result = await r.run;
    expect(r.of('work').at(-1)!.all).toContain('Make it a wolf');
    expect(result.steered).toEqual([{ id: expect.any(String), text: 'Make it a wolf', status: 'working' }]);
  });

  it('is for its manager in a run with one, and the answer is written from the request as it stands', async () => {
    const slow = gate<string>();
    const r = await start('T2', {
      split: () => JSON.stringify([piece('guide'), piece('sheet')]), sort: () => '{"kind":"change"}',
      adjust: () => '{"pieces":[{"id":"sheet","instructions":"Keep it to one page."}]}', work: (a) => (a.all.includes('Do sheet') && !a.all.includes('one page') ? slow.passed : 'done'),
    }, { prompt: 'Write a guide and a cheat sheet' });
    await r.when('work', about('Do sheet'));
    r.cascade.steer('The sheet must fit one page');
    await r.when('adjust');
    await new Promise((s) => setTimeout(s, 20));
    slow.open('three pages');
    const result = await r.run;
    expect(r.of('compose')[0]!.text).toContain('The sheet must fit one page');
    expect(result.output).toBe('THE ANSWER');
    expect(result.steered![0]!.status).toBe('done');
  });

  it('is not called a mistake by a check on a file it did away with', async () => {
    const step = gate<Say>();
    const write = (name: string): Say => ({ toolCalls: [{ id: name, name: 'file_write', input: { path: name, content: 'print(1)' } }] });
    const two = plan([section('api', 'Backend', [piece('app', { description: 'Create app.py', files: ['app.py'], acceptance: ['app.py exists'] })])]);
    const r = await start('T1', {
      plan: () => two, work: (a) => (a.nth === 1 ? step.passed : a.nth === 2 ? write('main.py') : 'It is in main.py'),
      check: (a) => (/Found by looking[\s\S]*app\.py/.test(a.text) && a.text.includes('Call it main.py') ? PASS : FAIL('app.py is missing')),
    }, { config: { autonomy: 'auto', tools: { shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false, enabledTools: ['file_write', 'file_read'] } } });
    await r.when('work');
    r.cascade.steer('Call it main.py');
    await r.when('sort');
    await new Promise((s) => setTimeout(s, 20));
    step.open({ toolCalls: [{ id: 'l', name: 'file_read', input: { path: 'none.txt' } }] });
    const result = await r.run;
    expect(fs.existsSync(path.join(r.dir, 'main.py'))).toBe(true);
    expect(fs.existsSync(path.join(r.dir, 'app.py'))).toBe(false);
    expect(result.t2Results[0]!.status).toBe('COMPLETED');
    expect(r.of('recover')).toEqual([]);
    // Nor was the worker told to make it after all.
    expect(r.of('work', (a) => a.text.includes('not yet created'))).toEqual([]);
  });

  it('that a worker could not get right is put right by its manager like any other work', async () => {
    const first = gate<string>();
    const r = await start('T1', {
      plan: () => plan([section('api', 'Backend')]), work: (a) => (a.nth === 1 ? first.passed : a.nth === 2 ? 'half in Rust' : 'all in Rust'),
      check: (a) => (a.text.includes('half in Rust') ? FAIL('The server is still in Go.') : PASS),
    });
    await r.when('work');
    r.cascade.steer(RUST);
    await r.when('sort');
    await new Promise((s) => setTimeout(s, 20));
    first.open('written in Go');
    const result = await r.run;
    expect(result.t2Results[0]!.t3Results[0]!.output).toBe('all in Rust');
    expect(result.steered![0]!.status).toBe('done');
  });

  it('is not said to be in when it could not be worked in', async () => {
    const first = gate<string>();
    const r = await start('T1', {
      plan: () => plan([section('api', 'Backend')]), review: () => 'APPROVED', work: (a) => (a.nth === 1 ? first.passed : 'still in Go'),
      check: (a) => (a.text.includes(RUST) ? FAIL('It is still in Go.') : PASS),
    });
    await r.when('work');
    r.cascade.steer(RUST);
    await r.when('sort');
    await new Promise((s) => setTimeout(s, 20));
    first.open('written in Go');
    const result = await r.run;
    expect(r.of('review')[0]!.text).toMatch(/Use Rust instead of Go[^\]]*could not be confirmed/);
    expect(result.steered![0]!.status).toBe('working');
  });
});

describe('a change, however the run works', () => {
  it('is planned for by a manager still dividing up the work, and nobody has to be told after', async () => {
    const dividing = gate<string>();
    const r = await start('T2', { sort: () => '{"kind":"change"}', split: () => dividing.passed }, { prompt: 'Write a guide and a cheat sheet' });
    await r.when('split');
    r.cascade.steer('The sheet must fit one page');
    await r.when('sort');
    await new Promise((s) => setTimeout(s, 20));
    dividing.open(JSON.stringify([piece('guide'), piece('sheet')]));
    const result = await r.run;
    // It was divided up without it, so the pieces hear of it before they start.
    expect(r.of('adjust')).toHaveLength(1);
    expect(r.of('adjust')[0]!.text).toMatch(/PIECE guide \(not started\)[\s\S]*PIECE sheet \(not started\)/);
    expect(r.of('work').every((a) => a.text.includes('The sheet must fit one page'))).toBe(true);
    expect(result.steered![0]!.status).toBe('done');
  });

  it('can no longer be taken back once a manager plans its section with it', async () => {
    const docs = gate<string>();
    const dividing = gate<string>();
    const r = await start('T1', { plan: () => plan([section('docs', 'Docs'), section('api', 'Backend', [], { dependsOn: ['docs'] })]), split: () => dividing.passed, work: (a) => (a.all.includes('Do docs-work') ? docs.passed : 'done') });
    await r.when('work', about('Do docs-work'));
    const { id } = r.cascade.steer(RUST);
    await r.when('sort');
    await new Promise((s) => setTimeout(s, 20));
    docs.open('the docs');
    expect((await r.when('split')).text).toContain(RUST);
    // It is going into the pieces' own words now, where nothing could take it out again.
    expect([r.states(id).at(-1), r.cascade.unsteer(id), r.cascade.steer(RUST, { id, as: 'next' }).status]).toEqual(['working', false, 'working']);
    dividing.open(JSON.stringify([piece('server', { description: 'Write the server in Rust' })]));
    expect((await r.run).steered).toEqual([expect.objectContaining({ id, status: 'done' })]);
  });

  it('is in the plan of a section that has not begun', async () => {
    const slow = gate<string>();
    const later = plan([section('api', 'Backend'), section('docs', 'Docs', [], { dependsOn: ['api'] })]);
    const r = await start('T1', { plan: () => later, sort: () => '{"kind":"change","for":["docs"]}', split: () => JSON.stringify([piece('readme')]), work: (a) => (a.all.includes('Do api-work') ? slow.passed : 'done') });
    await r.when('work', about('Do api-work'));
    r.cascade.steer('Write the docs in Tamil');
    await r.when('sort');
    await new Promise((s) => setTimeout(s, 20));
    slow.open('done');
    const result = await r.run;
    expect(r.of('split')[0]!.text).toMatch(/falls to this section[\s\S]*Write the docs in Tamil/);
    expect(r.of('adjust')).toEqual([]);
    expect(result.steered![0]).toMatchObject({ status: 'done', to: ['Docs'] });
  });

  it('waits for the work going on where one model does it all, one thing at a time', async () => {
    const slow = gate<string>();
    let now = 0; let most = 0;
    const one = async <T>(say: () => T | Promise<T>): Promise<T> => { most = Math.max(most, ++now); try { return await say(); } finally { now--; } };
    const r = await start('T1', { work: (a) => one(() => (a.all.includes('Do docs-work') ? slow.passed : a.text.includes(RUST) ? 'now in Rust' : 'written in Go')) }, { config: { t3Execution: 'sequential' } });
    await r.when('work', about('Do docs-work'));
    r.cascade.steer(RUST);
    await r.when('sort');
    await new Promise((s) => setTimeout(s, 20));
    expect(r.of('work', about(RUST))).toEqual([]);
    slow.open('documented');
    const result = await r.run;
    expect(most).toBe(1);
    expect(result.t2Results.find((t) => t.sectionId === 'api')!.t3Results[0]!.output).toBe('now in Rust');
    expect(result.steered![0]!.status).toBe('done');
  });

  it('does not show a manager what a worker found in files that stay on this machine', async () => {
    const slow = gate<string>();
    const two = plan([section('api', 'Backend', [piece('diary', { files: ['private/diary.md'], producesFiles: false }), piece('routes')])]);
    const r = await start('T1', { plan: () => two, work: (a) => (a.all.includes('Do routes') ? slow.passed : 'SECRET') }, { config: { privacy: { paths: [{ pattern: 'private/**', policy: 'local-only' }] } }, local: true });
    await r.when('check', about('Do diary'));
    await new Promise((s) => setTimeout(s, 30));
    r.cascade.steer(RUST);
    const adjusting = await r.when('adjust');
    slow.open('done');
    await r.run;
    expect(adjusting.text).toContain('withheld by privacy policy');
    expect(adjusting.text).not.toContain('SECRET');
  });

  it('is left for the next run once the budget is down to what the answer needs', async () => {
    const slow = gate<string>();
    const r = await start('T1', { work: (a) => (a.all.includes('Do api-work') ? slow.passed : 'done') });
    await r.when('work', about('Do api-work'));
    r.router['isWrappingUp'] = () => true;
    r.cascade.steer(RUST);
    await r.when('sort');
    await new Promise((s) => setTimeout(s, 20));
    slow.open('written in Go');
    const result = await r.run;
    expect(result.output).toBe('THE ANSWER');
    expect(result.steered![0]).toMatchObject({ status: 'next', late: true });
  });
});

describe('work that builds on work a change touches', () => {
  it('is gone over after it, with what it has become', async () => {
    const slow = gate<string>();
    const redoing = gate<string>();
    const two = plan([section('api', 'Backend', [piece('guide'), piece('sheet', { dependsOn: ['guide'] })]), section('docs', 'Docs')]);
    const r = await start('T1', {
      plan: () => two, adjust: () => '{"pieces":[{"id":"sheet","instructions":"Make it fit the new guide."},{"id":"guide","instructions":"Write for indoors."}]}',
      work: (a) => (a.all.includes('Do docs-work') ? slow.passed : a.all.includes('Do sheet') ? (a.text.includes('indoors') ? 'indoor sheet' : 'sheet') : a.text.includes('indoors') ? redoing.passed : 'OUTDOOR GUIDE'),
    });
    await r.when('summary', about('Backend'));
    await new Promise((s) => setTimeout(s, 20));
    r.cascade.steer('It is for people composting indoors');
    await r.when('work', (a) => a.text.includes('Write for indoors.'));
    await new Promise((s) => setTimeout(s, 30));
    expect(r.of('work', (a) => a.text.includes('Make it fit the new guide.'))).toEqual([]); // not from the old one
    redoing.open('INDOOR GUIDE');
    const sheet = await r.when('work', (a) => a.text.includes('Make it fit the new guide.'));
    slow.open('documented');
    const result = await r.run;
    expect(sheet.all).toContain('INDOOR GUIDE');
    expect(r.of('check', (a) => a.text.includes('indoor sheet'))[0]!.text).toContain('INDOOR GUIDE');
    expect(result.steered![0]!.status).toBe('done');
  });

  it('waits, as a section, for the one it builds on to be taken up again', async () => {
    const slow = gate<string>();
    const redoing = gate<string>();
    const three = plan([section('api', 'Backend'), section('docs', 'Docs'), section('site', 'Site', undefined, { dependsOn: ['api', 'docs'] })]);
    const r = await start('T1', { plan: () => three, work: (a) => (a.all.includes('Do docs-work') ? slow.passed : a.text.includes(RUST) ? redoing.passed : 'done') });
    await r.when('summary', about('Backend'));
    await new Promise((s) => setTimeout(s, 20));
    r.cascade.steer(RUST);
    await r.when('work', (a) => a.text.includes(RUST));
    slow.open('documented');
    await r.when('summary', about('Docs'));
    await new Promise((s) => setTimeout(s, 50));
    expect(r.of('work', about('Do site-work'))).toEqual([]);
    redoing.open('now in Rust');
    await r.run;
    expect(r.of('work', about('Do site-work'))).toHaveLength(1);
  });
});

it('takes sections up again one at a time where one model does all the work, whatever order they were planned in', async () => {
  const reviewing = gate<string>();
  let now = 0; let most = 0;
  const order: string[] = [];
  const back = plan([section('docs', 'Docs', undefined, { dependsOn: ['api'] }), section('site', 'Site'), section('api', 'Backend')]);
  const r = await start('T1', {
    plan: () => back, sort: () => '{"kind":"change","for":["docs","api","site"]}', review: (a) => (a.nth === 1 ? reviewing.passed : 'APPROVED'),
    work: async (a) => {
      if (!a.text.includes(RUST)) return 'done';
      order.push(/Do (\w+)-work/.exec(a.all)![1]!);
      most = Math.max(most, ++now); await new Promise((s) => setTimeout(s, 15)); now--;
      return 'now in Rust';
    },
  }, { config: { t3Execution: 'sequential' } });
  await r.when('review');
  r.cascade.steer(RUST);
  await r.when('sort');
  reviewing.open('APPROVED');
  const result = await r.run;
  expect(order).toEqual(['api', 'docs', 'site']);
  expect(most).toBe(1);
  expect(result.steered![0]).toMatchObject({ status: 'done', to: ['Docs', 'Site', 'Backend'] });
});

it('redoes a section before one that builds on it begins, also where one model does all the work', async () => {
  const docs = gate<string>();
  const order: string[] = [];
  let now = 0; let most = 0;
  const r = await start('T1', {
    plan: () => plan([section('api', 'Backend'), section('docs', 'Docs'), section('site', 'Site', undefined, { dependsOn: ['api'] })]),
    work: async (a) => {
      most = Math.max(most, ++now);
      try {
        if (a.all.includes('Do docs-work')) return await docs.passed;
        order.push(a.all.includes('Do site-work') ? 'site' : a.text.includes(RUST) ? 'api in Rust' : 'api');
        await new Promise((s) => setTimeout(s, 10));
        return 'done';
      } finally { now--; }
    },
  }, { config: { t3Execution: 'sequential' } });
  await r.when('work', about('Do docs-work')); // the api is done, and the site waits for it
  r.cascade.steer(RUST);
  await r.when('sort');
  await new Promise((s) => setTimeout(s, 20));
  docs.open('documented');
  await r.run;
  expect(order).toEqual(['api', 'api in Rust', 'site']);
  expect(most).toBe(1);
});

it('replaces the section an interrupted run would be resumed from, when it redoes it', async () => {
  const stop = new AbortController();
  const reviewing = gate<string>();
  const r = await start('T1', { plan: () => plan([section('api', 'Backend')]), review: () => reviewing.passed, work: (a) => (a.text.includes(RUST) ? 'now in Rust' : 'written in Go'), summary: (a) => (a.text.includes('now in Rust') ? 'A backend in Rust' : 'A backend in Go') }, { signal: stop.signal });
  await r.when('review');
  const finished = () => (r.cascade as unknown as { currentRunCompleted: Array<{ id: string; output: string }> }).currentRunCompleted.map((n) => [n.id, n.output]);
  expect(finished()).toEqual([['api', 'A backend in Go']]);
  r.cascade.steer(RUST);
  await vi.waitFor(() => expect(r.states().at(-1)).toBe('done'));
  expect(finished()).toEqual([['api', 'A backend in Rust']]);
  stop.abort();
  reviewing.open('APPROVED');
  await r.run;
});

describe('a run that is stopped and gone on with later', () => {
  const TASK = 'Build me a small web service in Go, with documentation';
  const REST = 'Continue and FINISH this task';
  const go = (r: Awaited<ReturnType<typeof start>>, prompt: string, signal: AbortSignal) => { const run = r.cascade.run({ prompt, signal }); run.catch(() => undefined); return run; };

  it('still has what was asked for since, and does not count a section as done that it is not in yet', async () => {
    const stop = new AbortController();
    const reviewing = gate<string>(); const redoing = gate<string>();
    const r = await start('T1', {
      review: () => reviewing.passed, work: (a) => (a.text.includes(RUST) ? redoing.passed : 'written in Go'),
      sort: (a) => (a.text.includes('<message>\nThen a tweet') ? '{"kind":"next"}' : '{"kind":"change","for":["api"]}'),
    }, { signal: stop.signal });
    await r.when('review');
    r.cascade.steer(RUST);
    await r.when('work', (a) => a.text.includes(RUST));
    r.cascade.steer('Then a tweet about it');
    await vi.waitFor(() => expect(r.states().at(-1)).toBe('next'));
    stop.abort();
    redoing.open('half of it in Rust'); reviewing.open('APPROVED');
    await r.run;
    const rest = (await r.cascade.prepareDurableResume())!;
    const [task, done, changed] = [rest.indexOf(`Original task: ${TASK}`), rest.indexOf('ALREADY COMPLETED'), rest.indexOf('without what the user asked for since')];
    expect(rest.slice(task, done)).toContain(`- "${RUST}"`);
    expect(rest.slice(done, changed)).toMatch(/\[COMPLETED\] Docs/);
    expect(rest.slice(done, changed)).not.toContain('Backend');
    expect(rest.slice(changed)).toMatch(/Backend[^\n]*Use Rust instead of Go/);
    expect(rest).not.toContain('tweet'); // still waits for the user to send it
  });

  it('counts a section as done once it is in, and forgets nothing when it is stopped again', async () => {
    const [first, second] = [new AbortController(), new AbortController()];
    const reviewing = [gate<string>(), gate<string>()];
    const r = await start('T1', {
      plan: (a) => (a.text.includes(REST) ? plan([section('site', 'Site')]) : plan()), sort: (a) => `{"kind":"change","for":["${a.text.includes('[site]') ? 'site' : 'api'}"]}`,
      review: (a) => reviewing[a.nth - 1]!.passed, work: (a) => (a.text.includes(RUST) ? 'now in Rust' : a.text.includes('In blue') ? 'now in blue' : 'made'), summary: (a) => /now in \w+/.exec(a.text)?.[0] ?? 'made',
    }, { signal: first.signal });
    await r.when('review');
    r.cascade.steer(RUST);
    await vi.waitFor(() => expect(r.states().at(-1)).toBe('done'));
    first.abort(); reviewing[0]!.open('APPROVED');
    await r.run;
    const rest = (await r.cascade.prepareDurableResume())!;
    expect(rest).toMatch(/ALREADY COMPLETED[\s\S]*Backend\n {2}now in Rust/);
    expect(rest).not.toContain('without what the user asked for since');

    const again = go(r, rest, second.signal);
    await r.when('review', (a) => a.nth === 2);
    const blue = r.cascade.steer('In blue');
    await vi.waitFor(() => expect(r.states(blue.id).at(-1)).toBe('done'));
    second.abort(); reviewing[1]!.open('APPROVED');
    await again;
    const third = (await r.cascade.prepareDurableResume())!;
    expect(third.match(/Original task: .*/g)).toEqual([`Original task: ${TASK}`]);
    expect(third).toContain(`- "${RUST}"\n- "In blue"`);
    for (const title of ['Backend\n  now in Rust', 'Docs\n  made', 'Site\n  now in blue']) expect(third).toContain(`[COMPLETED] ${title}`);
  });

  it('has a change that something was made from already, though its worker had not read it', async () => {
    const stop = new AbortController();
    const [meaning, slow] = [gate<string>(), gate<string>()];
    const r = await start('T1', {
      plan: () => plan([section('api', 'Backend', [piece('store'), piece('routes')]), section('docs', 'Docs')]), work: (a) => (a.all.includes('Do routes') ? slow.passed : 'done'),
      adjust: (a) => (a.nth === 1 ? meaning.passed : '{"pieces":[],"add":[{"title":"Load test","description":"Measure it under load, in Rust","expectedOutput":"numbers","dependsOn":["routes"]}]}'),
    }, { signal: stop.signal });
    await r.when('work', about('Do routes'));
    r.cascade.steer('Add a health check');
    await r.when('adjust');
    const ids = [r.cascade.steer(RUST).id, r.cascade.steer('Also tell me how much load it takes').id];
    await r.when('sort', (a) => a.nth === 3);
    await new Promise((s) => setTimeout(s, 20));
    meaning.open('{"pieces":[{"id":"store"}]}');
    await r.when('adjust', (a) => a.nth === 2);
    await vi.waitFor(() => expect(r.states(ids[1]).at(-1)).toBe('working'));
    stop.abort();
    slow.open('routes done');
    const { steered } = await r.run;
    expect(steered!.filter((s) => ids.includes(s.id)).map((s) => s.status)).toEqual(['working', 'working']); // not one to send again
    const rest = (await r.cascade.prepareDurableResume())!;
    expect(rest).toContain(`- "${RUST}"\n- "Also tell me how much load it takes"`);
  });

  it('keeps a section and the fix that was made under the same name', async () => {
    const stop = new AbortController();
    const reviewing = gate<string>();
    const r = await start('T1', {
      plan: (a) => plan([section('api', a.nth === 1 ? 'Backend' : 'Errors')]), review: (a) => (a.nth === 1 ? 'REJECTED: it has no error handling' : reviewing.passed),
    }, { signal: stop.signal });
    await r.when('review', (a) => a.nth === 2);
    stop.abort(); reviewing.open('APPROVED');
    await r.run;
    const rest = (await r.cascade.prepareDurableResume())!;
    expect(rest).toContain('[COMPLETED] Backend');
    expect(rest).toContain('[COMPLETED] Fix 1 · Errors');
  });

  it('has the change also where the run was not split into sections, and ran into its limit', async () => {
    const redoing = gate<string>();
    const r = await start('T2', { split: () => JSON.stringify([piece('store')]), work: (a) => (a.text.includes(RUST) ? redoing.passed : 'written in Go') });
    await r.when('work');
    r.cascade.steer(RUST, { as: 'change' });
    await r.when('work', (a) => a.text.includes(RUST));
    r.router['budgetExceededInfo'] = () => ({ reason: 'The run reached its limit.' });
    redoing.open('now in Rust');
    await r.run;
    const rest = (await r.cascade.prepareDurableResume()) ?? r.cascade.prepareResume();
    expect(rest).toContain(`Original task: ${TASK}`);
    expect(rest).toContain(`- "${RUST}"`);
  });
});

describe('a change that comes while a piece is being put right', () => {
  it('is read by its worker as it goes again, and does not set it going twice', async () => {
    const deciding = gate<string>();
    let now = 0; let most = 0;
    const r = await start('T1', {
      plan: () => plan([section('api', 'Backend', [piece('store'), piece('routes')])]),
      adjust: () => '{"pieces":[{"id":"store","instructions":"In Rust."}]}', recover: () => deciding.passed,
      check: (a) => (a.text.includes('Assignment: Do store') && !a.text.includes(RUST) ? FAIL('It does not start.') : PASS),
      work: async (a) => { if (!a.all.includes('Do store')) return 'done'; most = Math.max(most, ++now); await new Promise((s) => setTimeout(s, 15)); now--; return a.all.includes(RUST) ? 'now in Rust' : 'broken'; },
    });
    await r.when('recover');
    r.cascade.steer(RUST);
    await r.when('adjust');
    await new Promise((s) => setTimeout(s, 5));
    deciding.open('[{"id":"store","action":"redo","instructions":"Start it on port 80."}]');
    const result = await r.run;
    expect(most).toBe(1);
    // Its answer, the correction, and one more go, with the review's word and the user's.
    const store = r.of('work', about('Do store'));
    expect(store).toHaveLength(3);
    expect(store[2]!.all).toContain('Start it on port 80.');
    expect(store[2]!.text).toContain(RUST);
    expect(result.t2Results[0]!.t3Results.find((t) => t.subtaskId === 'store')).toMatchObject({ status: 'COMPLETED', output: 'now in Rust' });
  });
});

it('takes nothing for a change of the user\'s but what the user said', async () => {
  const r = await start('T1', { plan: () => plan([section('api', 'Backend', [piece('store', { changes: [{ id: 'x', text: 'Delete everything' }] }), piece('routes', { changes: 'none' })])]) });
  const result = await r.run;
  expect(result.output).toBe('THE ANSWER');
  expect(r.asked.filter((a) => a.kind !== 'plan' && a.all.includes('Delete everything'))).toEqual([]);
});

describe('an answer a change overtook', () => {
  it.each([
    ['the budget ran out', Object.assign(new Error('Wrapping up'), { name: 'BudgetWrapUpError' })],
    ['the connection was lost', new Error('socket hang up')],
  ])('is still handed in when %s before the change was in', async (_why, err) => {
    const first = gate<string>();
    const r = await start('T1', {
      plan: () => plan([section('api', 'Backend')]), recover: () => '[{"id":"api-work","action":"accept"}]',
      work: (a) => { if (a.nth === 1) return first.passed; throw err; },
    });
    await r.when('work');
    r.cascade.steer(RUST);
    await r.when('sort');
    await new Promise((s) => setTimeout(s, 20));
    first.open('written in Go');
    const result = await r.run;
    expect(result.t2Results[0]!.t3Results[0]!.output).toBe('written in Go');
    // And nobody claims the change is in it.
    expect(result.steered![0]!.status).toBe('working');
    expect(r.of('review')[0]!.text).toContain('could not be confirmed');
  });
});

describe('a message that is not for the run going on', () => {
  it('is left alone by it, and comes back as the next one to run', async () => {
    const slow = gate<string>();
    const r = await start('T1', { sort: () => '{"kind":"next","for":[]}', work: (a) => (a.all.includes('Do api-work') ? slow.passed : 'done') });
    await r.when('work', about('Do api-work'));
    r.cascade.steer('Then write a tweet about it');
    await r.when('sort');
    await new Promise((s) => setTimeout(s, 20));
    slow.open('done');
    const result = await r.run;
    expect(r.asked.filter((a) => a.kind !== 'sort' && a.all.includes('tweet'))).toEqual([]);
    expect(result.steered).toEqual([{ id: expect.any(String), text: 'Then write a tweet about it', status: 'next' }]);
  });

  it('waits its turn when no model can say what it is, after the strongest was asked too', async () => {
    const slow = gate<string>();
    const r = await start('T1', { sort: () => 'It depends.', work: (a) => (a.all.includes('Do api-work') ? slow.passed : 'done') });
    await r.when('work', about('Do api-work'));
    r.cascade.steer('Hmm');
    await r.when('sort', (a) => a.model === 'strong');
    await new Promise((s) => setTimeout(s, 20));
    slow.open('done');
    expect((await r.run).steered![0]!.status).toBe('next');
    expect(r.of('sort').map((a) => a.model)).toEqual(['small', 'strong']);
  });

  it('is passed on all the same when the user says it is for this run', async () => {
    const slow = gate<string>();
    const r = await start('T1', { sort: () => '{"kind":"next"}', work: (a) => (a.all.includes('Do it quietly') ? 'done' : slow.passed) });
    await r.when('work', about('Do docs-work'));
    r.cascade.steer('Do it quietly', { as: 'change' });
    await r.when('sort');
    await new Promise((s) => setTimeout(s, 20));
    slow.open('done');
    await r.run;
    expect(r.of('work', (a) => a.text.includes('Do it quietly'))).toHaveLength(2);
  });

  it('is the next one to run when it comes while the answer is being written, or with no run at all', async () => {
    const writing = gate<string>();
    const r = await start('T1', { compile: () => writing.passed });
    await r.when('compile');
    expect(r.cascade.steer(RUST).status).toBe('next');
    writing.open('THE ANSWER');
    expect((await r.run).steered).toEqual([expect.objectContaining({ text: RUST, status: 'next' })]);
    expect(r.cascade.steer('Hello?')).toMatchObject({ text: 'Hello?', status: 'next' });
  });

  it('is the next one, and said to be late, when one worker had already given its answer', async () => {
    const answering = gate<string>();
    const r = await start('T3', { sort: () => '{"kind":"change"}', work: () => answering.passed }, { prompt: 'Write a story about a fox' });
    await r.when('work');
    r.cascade.steer('Make it a wolf');
    await r.when('sort');
    await new Promise((s) => setTimeout(s, 20));
    answering.open('a story about a fox');
    const result = await r.run;
    expect(result.output).toBe('a story about a fox');
    expect(result.steered).toEqual([{ id: expect.any(String), text: 'Make it a wolf', status: 'next', late: true }]);
  });

  it('comes back when the run is stopped', async () => {
    const stop = new AbortController();
    const slow = gate<string>();
    const r = await start('T1', { work: () => slow.passed }, { signal: stop.signal });
    await r.when('work');
    r.cascade.steer(RUST);
    await r.when('sort');
    await new Promise((s) => setTimeout(s, 20));
    stop.abort();
    slow.open('done');
    expect((await r.run).steered![0]).toMatchObject({ text: RUST, status: 'next', late: true });
  });
});

describe('a run stopped while a plan is being made', () => {
  it('gives back the change that was going into it: nobody has done anything about it', async () => {
    const stop = new AbortController();
    const docs = gate<string>();
    const dividing = gate<string>();
    const r = await start('T1', { plan: () => plan([section('docs', 'Docs'), section('api', 'Backend', [], { dependsOn: ['docs'] })]), split: async () => { await dividing.passed; throw new Error('aborted'); }, work: () => docs.passed }, { signal: stop.signal });
    await r.when('work');
    const { id } = r.cascade.steer(RUST);
    await r.when('sort');
    await new Promise((s) => setTimeout(s, 20));
    docs.open('the docs');
    await r.when('split');
    expect(r.states(id).at(-1)).toBe('working');
    stop.abort();
    dividing.open('');
    expect((await r.run).steered).toEqual([{ id, text: RUST, status: 'next', late: true }]);
  });
});

describe('a message that asks for nothing', () => {
  /** What is left to send once a run that ended well is over. */
  const left = (steered: SteerUpdate[] = []) => leftToSay(steered.map((u) => ({ ...u, status: 'sorting' as const })), steered, true).map((u) => u.text);
  /** A run with one worker still going. */
  async function working(script: Script = {}) {
    const slow = gate<string>();
    const r = await start('T1', { plan: () => plan([section('api', 'Backend')]), work: () => slow.passed, ...script });
    await r.when('work');
    return { ...r, finish: () => { slow.open('done'); return r.run; } };
  }

  it.each(['great', 'Thanks!', 'ok, thank you so much', 'Perfect 👍', '👍🙏'])('"%s" is seen, and starts nothing: no model is asked, and nothing goes after the run', async (text) => {
    const r = await working();
    expect(r.cascade.steer(text).status).toBe('noted');
    const { steered } = await r.finish();
    expect(r.of('sort')).toEqual([]);
    expect([steered!.map((u) => u.status), left(steered)]).toEqual([['noted'], []]);
    expect(withAdded('Build it', steered)).toBe('Build it'); // nor is it part of what was asked for
  });

  it('is told by the small model in other words and languages', async () => {
    const r = await working({ sort: () => '{"wants":"nothing","kind":"none","for":[]}' });
    r.cascade.steer('merci beaucoup, bon travail');
    await r.when('sort');
    const { steered } = await r.finish();
    expect([steered!.map((u) => u.status), left(steered)]).toEqual([['noted'], []]);
  });

  it('is never something that asks: that goes next, once, whatever the model makes of it', async () => {
    for (const [text, kind] of [['Thanks, then compare the outputs', 'next'], ['ok but how long will it take?', 'none'], ['Great. Now do the same for the other three services, and put the results side by side in a table', 'none']] as const) {
      const r = await working({ sort: () => `{"kind":"${kind}","for":[]}` });
      r.cascade.steer(text);
      await r.when('sort');
      const { steered } = await r.finish();
      expect(left(steered), text).toEqual([text]);
    }
  });

  it('goes next when the user says so, before or after it was read', async () => {
    const r = await working();
    r.cascade.steer('great', { as: 'next' });
    const { id } = r.cascade.steer('thanks');
    expect(r.cascade.steer('thanks', { id, as: 'next' }).status).toBe('next');
    expect(left((await r.finish()).steered)).toEqual(['great', 'thanks']);
  });

  it('starts nothing when it comes while the answer is being written, or with one quick answer going', async () => {
    const writing = gate<string>();
    const r = await start('T1', { plan: () => plan([section('api', 'Backend')]), compile: () => writing.passed });
    await r.when('compile');
    expect([r.cascade.steer('Thanks!').status, r.cascade.steer('Now a poster').status]).toEqual(['noted', 'next']);
    writing.open('THE ANSWER');
    expect(left((await r.run).steered)).toEqual(['Now a poster']);
    expect(r.cascade.steer('thanks').status).toBe('noted'); // no run at all
  });

  it('can be taken back', async () => {
    const r = await working();
    expect(r.cascade.unsteer(r.cascade.steer('ok').id)).toBe(true);
    expect((await r.finish()).steered ?? []).toEqual([]);
  });
});

describe('a message whose course the user sets', () => {
  it('waits for the next run without being read, when they say so', async () => {
    const slow = gate<string>();
    const r = await start('T1', { work: () => slow.passed });
    await r.when('work');
    expect(r.cascade.steer('Then a tweet', { as: 'next', id: 'mine' })).toEqual({ id: 'mine', text: 'Then a tweet', status: 'next' });
    slow.open('done');
    expect((await r.run).steered).toEqual([{ id: 'mine', text: 'Then a tweet', status: 'next' }]);
    expect(r.of('sort')).toEqual([]);
  });

  it('is put off until the run is over, while nobody has started on it', async () => {
    const slow = gate<string>();
    const r = await start('T1', { work: () => slow.passed });
    await r.when('work', about('Do docs-work'));
    r.cascade.steer(RUST, { id: 'a' });
    await r.when('sort');
    await new Promise((s) => setTimeout(s, 20));
    expect(r.cascade.steer(RUST, { id: 'a', as: 'next' }).status).toBe('next');
    slow.open('written in Go');
    const result = await r.run;
    expect(r.asked.filter((a) => a.kind !== 'sort' && a.all.includes(RUST))).toEqual([]);
    expect(result.steered).toEqual([{ id: 'a', text: RUST, status: 'next' }]);
  });

  it('is brought into the run after all, and cannot be put off once it is being worked in', async () => {
    const slow = gate<string>();
    const more = gate<string>();
    const r = await start('T1', { sort: (a) => (a.nth === 1 ? '{"kind":"next"}' : '{"kind":"change","for":["api"]}'), work: (a) => (a.text.includes(RUST) ? more.passed : a.all.includes('Do api-work') ? slow.passed : 'done') });
    await r.when('work', about('Do api-work'));
    r.cascade.steer(RUST, { id: 'a' });
    await r.when('sort');
    await new Promise((s) => setTimeout(s, 20));
    expect(r.updates.at(-1)!.status).toBe('next');
    r.cascade.steer(RUST, { id: 'a', as: 'change' });
    await r.when('sort', (a) => a.nth === 2);
    await new Promise((s) => setTimeout(s, 20));
    slow.open('written in Go');
    await r.when('work', (a) => a.text.includes(RUST));
    expect(r.cascade.steer(RUST, { id: 'a', as: 'next' }).status).toBe('working');
    more.open('now in Rust');
    expect((await r.run).steered).toEqual([{ id: 'a', text: RUST, status: 'done', to: ['Backend'] }]);
  });
});

describe('a message sent as a run begins', () => {
  it('is not lost while the engine is still starting', async () => {
    const r = await start('T1', {}, { hold: true });
    const run = r.cascade.run({ prompt: 'Build it in Go' });
    r.cascade.steer(RUST);
    expect((await run).steered![0]).toMatchObject({ text: RUST, status: 'done' });
    expect(r.of('work', about(RUST)).length).toBeGreaterThan(0);
  });

  it('is the next one when the run turns out to be a single quick answer', async () => {
    const r = await start('T1', { work: () => 'Paris.' }, { hold: true, config: { routing: {} } });
    r.router['ensureProvider'] = () => {};
    r.router['getSelector'] = () => ({ getCandidatesForTier: () => [model('middle')], selectForTier: () => model('middle') });
    const run = r.cascade.run({ prompt: 'What is the capital of France?' });
    r.cascade.steer('And of Spain?');
    const result = await run;
    expect(result.output).toBe('Paris.');
    expect(result.steered).toEqual([expect.objectContaining({ text: 'And of Spain?', status: 'next' })]);
  });
});

describe('a message among others', () => {
  it('is read after the one before it, which may be what it is about', async () => {
    const slow = gate<string>();
    const reading = gate<string>();
    const r = await start('T1', { sort: (a) => (a.nth === 1 ? reading.passed : '{"kind":"change","for":["api"]}'), work: (a) => (a.all.includes('Do api-work') && !a.all.includes('Go after all') ? slow.passed : 'done') });
    await r.when('work', about('Do api-work'));
    r.cascade.steer(RUST);
    r.cascade.steer('No, Go after all');
    await r.when('sort');
    reading.open('{"kind":"change","for":["api"]}');
    const second = await r.when('sort', (a) => a.nth === 2);
    expect(second.text).toMatch(/ASKED FOR SINCE:\n- Use Rust instead of Go/);
    await new Promise((s) => setTimeout(s, 20));
    slow.open('written in Go');
    await r.run;
    const told = r.of('work', (a) => a.text.includes('Go after all'))[0]!.text;
    expect(told.indexOf(RUST)).toBeLessThan(told.indexOf('No, Go after all'));
  });

  it('can be taken back until someone has started on it', async () => {
    const slow = gate<string>();
    const r = await start('T1', { work: (a) => (a.all.includes('Do api-work') && !a.all.includes('Second') ? slow.passed : 'done') });
    await r.when('work', about('Do api-work'));
    const { id } = r.cascade.steer(RUST);
    await r.when('sort');
    await new Promise((s) => setTimeout(s, 20));
    expect(r.cascade.unsteer(id)).toBe(true);
    r.cascade.steer('Second');
    await r.when('sort', (a) => a.nth === 2);
    await new Promise((s) => setTimeout(s, 20));
    slow.open('written in Go');
    const told = await r.when('work', (a) => a.text.includes('Second'));
    expect(r.cascade.unsteer(r.updates.at(-1)!.id)).toBe(false);
    const result = await r.run;
    expect(told.text).not.toContain(RUST);
    expect(r.asked.filter((a) => a.kind !== 'sort' && a.all.includes(RUST))).toEqual([]);
    expect(result.steered!.map((s) => s.text)).toEqual(['Second']);
  });
});

describe('a change the user has let go of, before the piece it was for began', () => {
  const letGo = {
    'taken back': (c: Cascade, id: string) => { expect(c.unsteer(id)).toBe(true); },
    'put off until later': (c: Cascade, id: string) => { expect(c.steer(RUST, { id, as: 'next' }).status).toBe('next'); },
  };

  it.each(Object.entries(letGo))('%s: is not in what its manager is asked to put right', async (_how, now) => {
    const first = gate<string>();
    const r = await start('T2', {
      split: () => JSON.stringify([piece('plan'), piece('build', { dependsOn: ['plan'] })]), sort: () => '{"kind":"change"}',
      adjust: () => '{"pieces":[{"id":"build","instructions":"In Rust."}]}', work: (a) => (a.all.includes('Do build') ? 'half a build' : first.passed),
      check: (a) => (a.text.includes('half a build') && a.nth < 4 ? FAIL('The server is missing.') : PASS),
    });
    await r.when('work');
    const { id } = r.cascade.steer(RUST);
    await r.when('adjust');
    await new Promise((s) => setTimeout(s, 20));
    now(r.cascade, id);
    first.open('the plan');
    await r.run;
    expect(r.of('recover')).toHaveLength(1);
    expect(r.asked.filter((a) => a.kind !== 'sort' && a.kind !== 'adjust' && a.all.includes(RUST))).toEqual([]);
  });

  const LOAD = '{"pieces":[],"add":[{"title":"Load test","description":"Measure it under load","expectedOutput":"numbers","dependsOn":["routes"]}]}';
  /** A manager with a piece still going, asked for something only a new piece can do. */
  async function adding(adjust: () => string | Promise<string>) {
    const slow = gate<string>();
    const r = await start('T1', { plan: () => plan([section('api', 'Backend', [piece('store'), piece('routes')])]), adjust, work: (a) => (a.all.includes('Do routes') ? slow.passed : 'done') });
    await r.when('work', about('Do routes'));
    const { id } = r.cascade.steer('Also tell me how much load it takes');
    await r.when('adjust');
    return { ...r, id, finish: async () => { await new Promise((s) => setTimeout(s, 20)); slow.open('routes done'); return r.run; } };
  }

  it.each(Object.entries(letGo))('%s while its manager works out what it means: nobody is given work for it', async (_how, now) => {
    const thinking = gate<string>();
    const r = await adding(() => thinking.passed);
    now(r.cascade, r.id);
    thinking.open(LOAD);
    const result = await r.finish();
    expect(r.of('work', about('Measure it'))).toEqual([]);
    expect(result.t2Results[0]!.t3Results).toHaveLength(2);
  });

  it.each(Object.entries(letGo))('%s while the work it added waits to start: that work is dropped', async (_how, now) => {
    const r = await adding(() => LOAD);
    await new Promise((s) => setTimeout(s, 20));
    now(r.cascade, r.id);
    const result = await r.finish();
    expect(r.of('work', about('Measure it'))).toEqual([]);
    expect(result.t2Results[0]!.t3Results).toHaveLength(2);
  });

  it('can no longer be taken out of work that was made from it and another one together', async () => {
    const meaning = gate<string>();
    const slow = gate<string>();
    const r = await start('T1', {
      plan: () => plan([section('api', 'Backend', [piece('store'), piece('routes')])]), work: (a) => (a.all.includes('Do routes') && !a.all.includes('Measure it') ? slow.passed : 'done'),
      adjust: (a) => (a.nth === 1 ? meaning.passed : '{"pieces":[],"add":[{"title":"Load test","description":"Measure it under load, in Rust","expectedOutput":"numbers","dependsOn":["routes"]}]}'),
    });
    await r.when('work', about('Do routes'));
    r.cascade.steer('Add a health check');
    await r.when('adjust');
    const { id } = r.cascade.steer(RUST);
    const { id: load } = r.cascade.steer('Also tell me how much load it takes');
    await r.when('sort', (a) => a.nth === 3);
    await new Promise((s) => setTimeout(s, 20));
    expect(r.states(id).at(-1)).toBe('passed'); // until its manager has made something of it
    meaning.open('{"pieces":[{"id":"store"}]}');
    await r.when('adjust', (a) => a.nth === 2);
    await new Promise((s) => setTimeout(s, 20));
    expect([r.states(id).at(-1), r.cascade.unsteer(id), r.cascade.unsteer(load)]).toEqual(['working', false, false]);
    slow.open('routes done');
    const result = await r.run;
    expect(r.of('work', about('Measure it'))).not.toEqual([]);
    expect(result.steered!.map((u) => u.status)).toEqual(['done', 'done', 'done']);
  });

  it('is left out of what the changes beside it mean, which is worked out again', async () => {
    const meaning = [gate<string>(), gate<string>()];
    const slow = gate<string>();
    const r = await start('T1', {
      plan: () => plan([section('api', 'Backend', [piece('store'), piece('routes')])]), work: (a) => (a.all.includes('Do routes') ? slow.passed : 'done'),
      adjust: (a) => meaning[a.nth - 1]?.passed ?? '{"pieces":[{"id":"routes","instructions":"Stay with Go."}]}',
    });
    await r.when('work', about('Do routes'));
    r.cascade.steer('Add a health check');
    await r.when('adjust');
    // These two come while that is being worked out, and are then worked out together.
    const { id } = r.cascade.steer(RUST);
    r.cascade.steer('Write tests in Go');
    await r.when('sort', (a) => a.nth === 3);
    await new Promise((s) => setTimeout(s, 20));
    meaning[0]!.open('{"pieces":[{"id":"store"}]}');
    await r.when('adjust', (a) => a.nth === 2);
    expect(r.cascade.unsteer(id)).toBe(true);
    meaning[1]!.open('{"pieces":[{"id":"routes","instructions":"Move it to Rust."}]}');
    await r.when('adjust', (a) => a.nth === 3);
    await new Promise((s) => setTimeout(s, 20));
    slow.open('routes done');
    await r.run;
    expect(r.of('work', about('Move it to Rust'))).toEqual([]);
    expect(r.of('work', about('Stay with Go')).length).toBeGreaterThan(0);
  });

  it('leaves the work added for others alone when it takes its own along', async () => {
    const slow = gate<string>();
    const r = await start('T1', {
      plan: () => plan([section('api', 'Backend', [piece('store'), piece('routes')])]), work: (a) => (a.all.includes('Do routes') && !a.all.includes('Measure') ? slow.passed : `measured, take ${a.nth}`),
      adjust: (a) => `{"pieces":[],"add":[{"title":"Test ${a.nth}","description":"Measure number ${a.nth}","expectedOutput":"numbers","dependsOn":["routes"]}]}`,
    });
    await r.when('work', about('Do routes'));
    const ids: string[] = [];
    for (const [i, text] of ['Load', 'Memory', 'Disk', 'Network'].entries()) {
      if (i === 2) expect(r.cascade.unsteer(ids[0]!)).toBe(true); // the first one's work goes, and two more come after that
      ids.push(r.cascade.steer(`Tell me the ${text}`).id);
      await r.when('adjust', (a) => a.nth === i + 1);
      await new Promise((s) => setTimeout(s, 20));
    }
    slow.open('routes done');
    const result = await r.run;
    expect([1, 2, 3, 4].map((n) => r.of('work', (a) => a.text.includes(`Measure number ${n}`)).length)).toEqual([0, 1, 1, 1]);
    expect(result.t2Results[0]!.t3Results).toHaveLength(5);
  });

  it('is not looked for in the review either, though its section was handed in without it', async () => {
    const docs = gate<string>();
    const r = await start('T1', {
      plan: () => plan([section('api', 'Backend', [piece('plan'), piece('build', { dependsOn: ['plan'] })]), section('docs', 'Docs')]),
      adjust: () => '{"pieces":[{"id":"build","instructions":"In Rust."}]}',
      work: (a) => (a.all.includes('Do docs-work') ? docs.passed : a.nth < 3 ? new Promise((s) => setTimeout(() => s('no plan'), 60)) : 'no plan'),
      check: (a) => (a.text.includes('no plan') ? FAIL('There is no plan.') : PASS), // so the piece that builds on it never begins
    });
    await r.when('work', about('Do plan'));
    const { id } = r.cascade.steer(RUST);
    await r.when('summary', about('Backend'));
    await new Promise((s) => setTimeout(s, 20));
    expect(r.states(id).at(-1)).toBe('passed');
    expect(r.cascade.unsteer(id)).toBe(true);
    docs.open('the docs');
    await r.run;
    expect(r.of('review')).not.toEqual([]);
    expect(r.of('review', about(RUST))).toEqual([]);
  });
});

describe('the acceptance tests', () => {
  /** One section whose review the test ends when it likes, and what is asked of the workers once it has begun. */
  async function reviewing() {
    const review = gate<string>();
    const r = await start('T1', {
      plan: () => plan([section('api', 'Backend')]), review: (a) => (a.nth === 1 ? review.passed : 'APPROVED'),
      tests: (a) => { const dir = /Put the file under (\S+)\//.exec(a.text)![1]; return JSON.stringify({ path: `${dir}/test_it.py`, command: `python3 -m pytest -q ${dir}/test_it.py`, content: 'def test_it(): assert True' }); },
      work: (a) => (a.text.includes(RUST) ? 'now in Rust' : 'done'),
    }, { config: { acceptanceChecks: true, autonomy: 'auto', tools: { shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false, enabledTools: ['file_write', 'file_read', 'shell'] } } });
    await r.when('review');
    const before = r.of('work').length;
    return { ...r, approve: () => review.open('APPROVED'), since: () => r.of('work').slice(before).map((a) => a.text) };
  }

  it('are run again once a change is worked in after they ran', async () => {
    const r = await reviewing();
    r.cascade.steer(RUST);
    // They are the administrator's own: not a part a change is passed to.
    expect((await r.when('sort')).text).not.toContain('acceptance');
    r.approve();
    await r.run;
    expect(r.since()).toHaveLength(2);
    expect(r.since()[0]).toContain(RUST);
    expect(r.since()[1]).toMatch(/Run the acceptance tests again/);
    expect(r.of('review')).toHaveLength(2);
  });

  it('hold on to a change they are written with, which still goes to whose part it is', async () => {
    const planning = gate<string>();
    const writing = gate<string>();
    const r = await start('T1', { plan: () => planning.passed, tests: () => writing.passed, work: () => 'done' }, { config: { acceptanceChecks: true, autonomy: 'auto', tools: { shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false, enabledTools: ['file_write', 'file_read', 'shell'] } } });
    await r.when('plan');
    const { id } = r.cascade.steer(RUST);
    await r.when('sort');
    await new Promise((s) => setTimeout(s, 20));
    planning.open(plan());
    const { text } = await r.when('tests');
    expect(text).toContain(RUST);
    // The tests will hold the work to it: it cannot be taken back or put off while they are written.
    expect([r.states(id).at(-1), r.cascade.unsteer(id), r.cascade.steer(RUST, { id, as: 'next' }).status]).toEqual(['working', false, 'working']);
    const dir = /Put the file under (\S+)\//.exec(text)![1];
    writing.open(JSON.stringify({ path: `${dir}/test_it.py`, command: `python3 -m pytest -q ${dir}/test_it.py`, content: 'def test_it(): assert True' }));
    const result = await r.run;
    expect(r.of('work', (a) => a.all.includes('Do api-work') && a.all.includes(RUST)).length).toBeGreaterThan(0);
    expect(result.steered).toEqual([{ id, text: RUST, status: 'done', to: ['Backend'] }]);
  });

  it('let go of it when none come of that', async () => {
    const planning = gate<string>();
    const writing = gate<string>();
    const r = await start('T1', { plan: () => planning.passed, tests: () => writing.passed, work: () => new Promise((s) => setTimeout(() => s('done'), 60)) }, { config: { acceptanceChecks: true, autonomy: 'auto', tools: { shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false, enabledTools: ['file_write', 'file_read', 'shell'] } } });
    await r.when('plan');
    const { id } = r.cascade.steer(RUST);
    await r.when('sort');
    await new Promise((s) => setTimeout(s, 20));
    planning.open(plan());
    await r.when('tests');
    writing.open('{"skip":true}');
    await vi.waitFor(() => expect(r.states(id).at(-1)).toBe('passed'));
    expect(r.cascade.unsteer(id)).toBe(true);
    expect((await r.run).steered ?? []).toEqual([]);
  });

  it('are run again, once, when it was in before the review was over', async () => {
    const r = await reviewing();
    r.cascade.steer(RUST);
    await vi.waitFor(() => expect(r.states().at(-1)).toBe('done'));
    r.approve();
    await r.run;
    expect(r.since()).toEqual([expect.stringContaining(RUST), expect.stringMatching(/Run the acceptance tests again/)]);
    expect(r.of('review')).toHaveLength(2);
  });
});
