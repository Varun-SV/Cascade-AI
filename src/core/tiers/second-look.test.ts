// Finished work is gone over by somebody who did not make it, where it can be tried by running it.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { about, gate, piece, plan, section, start, type Script } from '../test-support/engine.js';
import { BaseTool } from '../../tools/base.js';
import type { ToolRegistry } from '../../tools/registry.js';
import { secondLookPrompt, worthSecondLook } from './second-look.js';

const PROMPT = 'Build a small tool for our expense claims: staff submit them, a manager approves them. Save it as claims.py';
const LOOK = '**Second look**';
const code = (first: string) => `${first}\n${'# a line of the work\n'.repeat(200)}`;
const write = (file: string, content: string) => ({ toolCalls: [{ id: `w-${file}-${content.length}`, name: 'file_write', input: { path: file, content } }] });
const withTools = (enabledTools: string[], more: Record<string, unknown> = {}) => ({ tools: { shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false, enabledTools }, ...more });
const tools = ['file_write', 'file_read', 'shell'];
/** Someone builds it, and someone else puts one thing right. */
const script = (made = code('def approve(): pass')): Script => ({
  work: (a) => {
    if (a.all.includes(LOOK)) return a.text.includes(LOOK) ? write('claims.py', code('def approve(who): refuse_own(who)')) : '**Gone over a second time.** Nobody can approve their own claim any more.';
    return a.nth === 1 ? write('claims.py', made) : 'Built. All of it is right, I am sure.';
  },
});
const looks = (r: Awaited<ReturnType<typeof start>>) => r.of('work', about(LOOK));

describe('worthSecondLook', () => {
  it('takes programs and data of some size, and neither prose, settings nor a few lines', () => {
    const big = 9_000;
    for (const p of ['claims.py', 'src/app.ts', 'data/customers.csv', 'q.sql']) expect(worthSecondLook([{ path: p, chars: big }]), p).toBe(true);
    for (const p of ['letter.md', 'logo.png', 'package-lock.json', 'package.json', 'tsconfig.app.json', '.vscode/settings.json', '.cascade/acceptance/x/test_a.py', 'node_modules/a/b.js']) expect(worthSecondLook([{ path: p, chars: big }]), p).toBe(false);
    expect(worthSecondLook([{ path: 'hello.py', chars: 300 }])).toBe(false);
    expect(worthSecondLook([{ path: 'a.py', chars: 1_500 }, { path: 'b.py', chars: 1_500 }])).toBe(true);
    // Tables that a set of documents goes by: a script can hold one against the other.
    expect(worthSecondLook([{ path: 'rota.csv', chars: 1_200 }, { path: 'handbook.md', chars: 5_000 }])).toBe(true);
    expect(worthSecondLook([{ path: 'hello.py', chars: 60 }, { path: 'README.md', chars: 9_000 }])).toBe(false);
  });
});

describe('the second look', () => {
  it('goes over what one or more workers made, and says under the answer what it put right', async () => {
    const r = await start('T2', { ...script(), split: () => JSON.stringify([piece('all')]) }, { prompt: PROMPT, config: withTools(tools) });
    const result = await r.run;
    const [first] = looks(r);
    expect(first!.text).toContain(PROMPT);
    expect(first!.text).toContain('Nobody approves or signs off their own item'); // what such requests leave unsaid
    expect(first!.text).toMatch(/Before you open their work, write down every rule/);
    expect(first!.all).not.toContain('I am sure'); // what the maker says of the work is not for its eyes
    expect(fs.readFileSync(path.join(r.dir, 'claims.py'), 'utf8')).toContain('refuse_own');
    expect(result.output).toMatch(/---\n\n\*\*Gone over a second time\.\*\* Nobody can approve/);
  });

  it('goes over what a single worker made, which Auto gave it all to', async () => {
    const r = await start('T3', { ...script(), work: (a) => (a.text.includes('Respond with the verdict word') || !a.all.includes('Execute the following') ? 'Simple — one module' : script().work!({ ...a, nth: /\n---\n/.test(a.all) ? 2 : 1 })) }, { prompt: PROMPT, config: withTools(tools, { routing: {} }) });
    const result = await r.run;
    expect(looks(r).length).toBeGreaterThan(0);
    expect(result.output).toMatch(/^Built\.[\s\S]*---\n\n\*\*Gone over a second time/);
  });

  it('is a section of a Thorough run, before the review, in place of tests written before the work', async () => {
    const r = await start('T1', { ...script(), plan: () => plan([section('api', 'Backend', [piece('api-work')])]) }, { prompt: PROMPT, config: withTools(tools, { acceptanceChecks: true }) });
    await r.run;
    expect(r.of('tests')).toHaveLength(0);
    expect(looks(r).length).toBeGreaterThan(0);
    expect(r.of('review')).toHaveLength(1);
    expect(r.of('review')[0]!.text).toMatch(/Nobody can approve their own claim any more/);
    expect(r.asked.indexOf(r.of('review')[0]!)).toBeGreaterThan(r.asked.indexOf(looks(r).at(-1)!));
  });

  it('looks again at a change that is worked in after it looked, and is no part a change is passed to', async () => {
    const review = gate<string>();
    const r = await start('T1', {
      ...script(), plan: () => plan([section('api', 'Backend', [piece('api-work')])]), review: (a) => (a.nth === 1 ? review.passed : 'APPROVED'),
    }, { prompt: PROMPT, config: withTools(tools, { autonomy: 'auto' }) });
    await r.when('review');
    const before = looks(r).length;
    r.cascade.steer('A claim needs two managers');
    expect((await r.when('sort')).text).not.toContain('Second look');
    review.open('APPROVED');
    await r.run;
    const again = looks(r).slice(before);
    expect(again[0]!.text).toMatch(/A claim needs two managers[\s\S]*Go over it once more/);
    expect(r.asked.indexOf(again[0]!)).toBeGreaterThan(r.asked.findIndex((a) => a.kind === 'work' && !a.all.includes(LOOK) && a.text.includes('two managers')));
  });

  it('is taken in a Thorough run at a few changed lines too, and leaves alone what was there before', async () => {
    const planning = gate<string>();
    const r = await start('T1', { ...script('print("claims")'), plan: () => planning.passed }, { prompt: PROMPT, config: withTools(tools) });
    fs.writeFileSync(path.join(r.dir, 'claims.py'), 'print("old")');
    planning.open(plan([section('api', 'Backend', [piece('api-work')])]));
    await r.run;
    expect(looks(r)[0]!.text).toMatch(/They made or changed: claims\.py/);
    expect(looks(r)[0]!.text).toMatch(/What was there before is not their work/);
  });

  it('is taken again at what a fix after the review changed, from the rules and script of the first', async () => {
    const r = await start('T1', {
      ...script(), plan: (a) => plan([a.nth === 1 ? section('api', 'Backend', [piece('api-work')]) : section('fix', 'Limits', [piece('fix-work')])]),
      review: (a) => (a.nth === 1 ? 'REJECTED\nSummary: No limit per claim\n- There is no limit per claim || Backend || They asked for one.' : 'APPROVED'),
    }, { prompt: PROMPT, config: withTools(tools) });
    await r.run;
    const starts = looks(r).filter((a) => a.text.includes(LOOK));
    expect(starts).toHaveLength(2);
    expect(starts[1]!.text).toMatch(/There is no limit per claim[\s\S]*rules\.md/);
    expect(r.asked.indexOf(starts[1]!)).toBeGreaterThan(r.asked.findIndex((a) => a.kind === 'work' && a.all.includes('Do fix-work')));
    expect(r.asked.indexOf(starts[1]!)).toBeLessThan(r.asked.indexOf(r.of('review')[1]!));
  });

  it('that fails is no fault of the work: nothing is planned again for it', async () => {
    const r = await start('T1', {
      ...script(), plan: () => plan([section('api', 'Backend', [piece('api-work')])]),
      work: (a) => { if (a.all.includes(LOOK)) throw new Error('the model is gone'); return script().work!(a); },
    }, { prompt: PROMPT, config: withTools(tools) });
    await r.run;
    expect(looks(r).length).toBeGreaterThan(0);
    expect([r.of('plan').length, r.of('review').length]).toEqual([1, 1]);
  });

  it('is taken at files on another machine as well, such as a sandbox of the hosted site', async () => {
    const there = new Map<string, string>();
    class There extends BaseTool {
      readonly description = 'there'; readonly inputSchema = { type: 'object', properties: {} }; override readonly remote = true;
      constructor(readonly name: string) { super(); }
      async execute(input: Record<string, unknown>) { if (this.name === 'file_write') there.set(String(input['path']), String(input['content'])); return 'ok'; }
    }
    // Held until its tools are the other machine's.
    const planning = gate<string>();
    const r = await start('T1', { ...script(), plan: () => planning.passed }, { prompt: PROMPT, config: withTools(tools) });
    const registry = (r.cascade as unknown as { toolRegistry: ToolRegistry }).toolRegistry;
    for (const name of tools) registry.register(new There(name));
    planning.open(plan([section('api', 'Backend', [piece('api-work')])]));
    await r.run;
    expect(looks(r).length).toBeGreaterThan(0);
    expect(there.get('claims.py')).toContain('refuse_own');
  });

  it('is left out where nothing can be run, and a Thorough run writes its tests beforehand then', async () => {
    const r = await start('T1', { ...script(), plan: () => plan([section('api', 'Backend', [piece('api-work')])]) }, { prompt: PROMPT, config: withTools(['file_write', 'file_read'], { acceptanceChecks: true }) });
    await r.run;
    expect([looks(r).length, r.of('tests').length]).toEqual([0, 1]);
  });

  it.each([
    ['at the Quick depth', 'T3' as const, script(), {}],
    ['when it is switched off', 'T2' as const, { ...script(), split: () => JSON.stringify([piece('all')]) }, { secondLook: false }],
    ['for a few lines', 'T2' as const, { ...script('print("hi")'), split: () => JSON.stringify([piece('all')]) }, {}],
  ])('is left out %s', async (_, depth, said, more) => {
    const r = await start(depth, said, { prompt: PROMPT, config: withTools(tools, more) });
    const result = await r.run;
    expect(looks(r)).toHaveLength(0);
    expect(result.output).not.toContain('second time');
  });
});

it('the prompt has no empty list where nothing is known of this kind of work', () => {
  expect(secondLookPrompt({ request: 'Do it', rules: [], dir: '.cascade/x', files: [] })).not.toMatch(/often left unsaid|made or changed/);
});
