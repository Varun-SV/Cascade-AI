// Work goes on with what was done before it: a section that builds on another is given what that one
// made, the final review reads the work and not only its summary, and a fix is given what it fixes.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { T2Manager } from './t2-manager.js';
import type { ModelInfo } from '../../types.js';
import { FAIL, PASS, about, gate, piece, plan, section, start, type Ask } from '../test-support/engine.js';

const MENU = 'Cold brew ₹220, filter coffee ₹90';
const cafe = (posts = section('posts', 'Posts', undefined, { dependsOn: ['menu'] })) => plan([section('menu', 'Menu'), posts, section('team', 'Team')]);
const work = (a: Ask) => (a.all.includes('Do menu-work') ? MENU : 'done');
const CORRECTION = 'The previous execution plan failed';
afterEach(() => { vi.restoreAllMocks(); });

describe('a section that builds on another', () => {
  it('has its workers given what that one made, and no other section\'s', async () => {
    const r = await start('T1', { plan: () => cafe(), work });
    await r.run;
    expect(r.of('work', about('Do posts-work'))[0]!.all).toMatch(/<earlier_work from="Menu">\nCold brew ₹220, filter coffee ₹90\n<\/earlier_work>[\s\S]*Do posts-work/);
    expect(r.of('work', about('Do team-work'))[0]!.all).not.toContain('Cold brew');
    // Its check can tell what was handed over from what was made up.
    expect(r.of('check').map((a) => a.text).filter((t) => t.includes('Do posts-work'))[0]).toMatch(/Work handed to this subtask[\s\S]*section "Menu": Cold brew ₹220/);
  });

  it('is planned with it, when its manager divides it up', async () => {
    const r = await start('T1', { plan: () => cafe(section('posts', 'Posts', [], { dependsOn: ['menu'] })), split: () => JSON.stringify([piece('one'), piece('two')]), work });
    await r.run;
    expect(r.of('split')[0]!.text).toContain(MENU);
    for (const id of ['one', 'two']) expect(r.of('work', about(`Do ${id}`))[0]!.all, id).toContain(MENU);
  });

  it('is planned with as much of it as its manager can read, whatever its workers can', async () => {
    const r = await start('T1', { plan: () => cafe(section('posts', 'Posts', [], { dependsOn: ['menu'] })), split: () => JSON.stringify([piece('one'), piece('two')]), work: (a) => (a.all.includes('Do menu-work') ? `Cold brew ₹220. ${'Filter coffee and more. '.repeat(1_500)}Chai ₹60.` : 'done') });
    const tiers = r.router['tierModels'] as Map<string, ModelInfo>;
    tiers.set('T2', { ...tiers.get('T2')!, contextWindow: 8_000 });
    tiers.set('T3', { ...tiers.get('T3')!, contextWindow: 200_000 });
    await r.run;
    const [split, worker] = [r.of('split')[0]!.text, r.of('work', about('Do one'))[0]!.all];
    expect(/<earlier_work from="Menu">([\s\S]*?)<\/earlier_work>/.exec(split)![1]!.length).toBeLessThan(5_000);
    expect(split).toMatch(/Cold brew ₹220\.[\s\S]*characters left out here[\s\S]*Chai ₹60\./);
    expect(/<earlier_work from="Menu">([\s\S]*?)<\/earlier_work>/.exec(worker)![1]!.length).toBeGreaterThan(20_000);
  });

  it('is put right with it in view, so what was handed over is not taken for made up', async () => {
    let reviewed = false;
    const r = await start('T1', { plan: () => cafe(), work: (a) => (a.all.includes('Do menu-work') ? MENU : 'Come and try our cold brew for ₹220'), check: (a) => (a.text.includes('Do posts-work') && !reviewed ? FAIL('One post is missing.') : PASS), recover: () => { reviewed = true; return 'no idea'; } });
    await r.run;
    expect(r.of('recover')[0]!.text).toMatch(/handed by the work it builds on[\s\S]*Cold brew ₹220/);
  });
});

describe('the final review', () => {
  it('reads the work, not only its summary, which leaves things out', async () => {
    const r = await start('T1', { plan: () => plan([section('menu', 'Menu')]), work, summary: () => 'A menu with cold brew.' });
    await r.run;
    expect(r.of('review')[0]!.text).toMatch(/\*\*Menu\*\*\n<work>\nCold brew ₹220, filter coffee ₹90\n<\/work>/);
    expect(r.of('review')[0]!.text).not.toContain('A menu with cold brew.');
  });
});

describe('a fix', () => {
  it('is given the work it fixes, by its planner\'s leave, and what an earlier fix made of it', async () => {
    let plans = 0;
    const r = await start('T1', {
      plan: (a) => (plans++ ? plan([section('fix', a.text.includes('still no tea') ? 'Tea' : 'Prices')]) : plan([section('menu', 'Menu')])),
      review: (a) => (a.nth < 3 ? `REJECTED: ${a.nth === 1 ? 'the prices are too low' : 'there is still no tea'}` : 'APPROVED'),
      work: (a) => (a.all.includes('Do fix-work') ? `${MENU.replace('90', '120')}, take ${a.nth}` : MENU),
    });
    await r.run;
    expect(r.of('plan', (a) => a.text.includes(CORRECTION))[0]!.text).toMatch(/given the work done so far/);
    const fixes = r.of('work', about('Do fix-work'));
    expect(fixes).toHaveLength(2);
    expect(fixes[0]!.all).toMatch(/<earlier_work from="Menu">\nCold brew ₹220, filter coffee ₹90\n/);
    // The next review checks what the last one found.
    expect(r.of('review')[0]!.text).not.toContain('An earlier check found');
    expect(r.of('review')[1]!.text).toMatch(/An earlier check found[\s\S]*the prices are too low/);
    expect(fixes[1]!.all).toMatch(/<earlier_work from="Menu">[\s\S]*<earlier_work from="Fix 1 · Prices">\nCold brew ₹220, filter coffee ₹120, take 2\n/);
  });
});

describe('the review after a fix', () => {
  it('does not send the work back again for a section that failed before it, and sees that nothing came of that one', async () => {
    const r = await start('T1', {
      plan: (a) => (a.text.includes(CORRECTION) ? plan([section('fix', 'Menu')]) : plan([section('menu', 'Menu'), section('team', 'Team')])),
      work: (a) => { if (a.all.includes('Do menu-work')) throw new Error('the model is gone'); return a.all.includes('Do fix-work') ? MENU : 'done'; },
    });
    const result = await r.run;
    expect(result.t2Results.map((t) => [t.sectionTitle, t.status])).toEqual([['Menu', 'FAILED'], ['Team', 'COMPLETED'], ['Fix 1 · Menu', 'COMPLETED']]);
    expect(r.of('plan')).toHaveLength(2); // the plan and one correction
    expect(r.of('review')).toHaveLength(1);
    expect(r.of('review')[0]!.text).toMatch(/\*\*Menu\*\*\n<work>\nNothing was made\.\n<\/work>[\s\S]*\*\*Fix 1 · Menu\*\*\n<work>\nCold brew ₹220/);
  });

  it('looks at all of the work when nothing but a failed section had been found before it', async () => {
    const r = await start('T1', {
      plan: (a) => (a.text.includes(CORRECTION) ? plan([section('fix', 'Menu')]) : plan([section('menu', 'Menu'), section('team', 'Team')])),
      work: (a) => { if (a.all.includes('Do menu-work')) throw new Error('the model is gone'); return 'done'; },
    });
    await r.run;
    expect(r.of('review')).toHaveLength(1);
    expect(r.of('review')[0]!.text).not.toContain('An earlier check found');
  });

  it('is asked for no more than its model can read, and says what it could not see', async () => {
    const r = await start('T1', { plan: () => plan([section('menu', 'Menu')]), work: () => 'Cold brew and filter coffee. '.repeat(2_000), review: () => 'CHECK: a price → not shown\n\nAPPROVED' });
    const tiers = r.router['tierModels'] as Map<string, ModelInfo>;
    tiers.set('T1', { ...tiers.get('T1')!, contextWindow: 8_000 });
    await r.run;
    expect(r.of('review')[0]!.text.length).toBeLessThan(16_000);
    expect(r.of('review')[0]!.text).toContain('characters left out here');
    expect(r.of('plan')).toHaveLength(1);
    expect(r.actions).toContain('Checked, but for what was too long to show: a price');
    expect(r.actions).not.toContain('Review passed');
  });

  it('looks at all of the work when the user has asked for something since the last one', async () => {
    const fixing = gate<string>();
    const r = await start('T1', {
      plan: (a) => (a.text.includes(CORRECTION) ? plan([section('fix', 'Prices')]) : plan([section('menu', 'Menu')])), sort: () => '{"kind":"change","for":["menu"]}',
      review: (a) => (a.nth === 1 ? 'REJECTED: the prices are too low' : 'APPROVED'), work: (a) => (a.all.includes('Do fix-work') ? fixing.passed : MENU),
    });
    await r.when('work', about('Do fix-work'));
    r.cascade.steer('Tea instead of coffee');
    await r.when('work', (a) => a.text.includes('Tea instead of coffee'));
    fixing.open('Higher prices');
    await r.run;
    expect(r.of('review')).toHaveLength(2);
    expect(r.of('review')[1]!.text).toContain('Tea instead of coffee');
    expect(r.of('review')[1]!.text).not.toContain('An earlier check found');
  });
});

it('writes the answer from all the work the review read, also from what did not pass its check', async () => {
  const GUIDE = 'The guide, page after page.';
  const r = await start('T1', {
    plan: () => plan([section('guide', 'Guide', [piece('text'), piece('cover')])]), work: (a) => (a.all.includes('Do text') ? GUIDE : 'A cover'),
    check: (a) => (a.text.includes('Do text') ? FAIL('It has no index.') : PASS), summary: () => 'A guide and a cover.',
  });
  await r.run;
  expect(r.of('review')[0]!.text).toContain(GUIDE);
  expect(r.of('compile')[0]!.text).toMatch(/This part did not pass its check: It has no index\]\nThe guide, page after page\./);
});

describe('a final review that breaks off before its verdict', () => {
  const CUT = 'CHECK: a menu → "Cold brew"\nCHECK: a team → nobody is named';
  const once = plan([section('menu', 'Menu')]);

  it('is asked for the verdict once more, with what it had found', async () => {
    const r = await start('T1', { plan: (a) => (a.text.includes(CORRECTION) ? plan([section('team', 'Team')]) : once), work, review: (a) => (a.nth === 1 ? CUT : 'APPROVED'), verdict: () => 'REJECTED\nSummary: Nobody is named.\n- The team is missing || all || They asked for one.' });
    const result = await r.run;
    expect(r.of('verdict')).toHaveLength(1);
    expect(r.of('verdict')[0]!.all).toContain('nobody is named');
    expect(result.t2Results.map((t) => t.sectionTitle)).toEqual(['Menu', 'Fix 1 · Team']);
    expect(r.actions).toContain('Review passed');
  });

  it('is asked for it with what it found alone when its model has no room for the work as well', async () => {
    const found = `${Array.from({ length: 150 }, (_, i) => `CHECK: price ${i} → "Cold brew ₹${i}", as it was asked for in the request`).join('\n')}\nCHECK: a team → nobody is named`;
    const r = await start('T1', { plan: () => once, work: () => 'Cold brew and filter coffee. '.repeat(2_000), review: () => found });
    const tiers = r.router['tierModels'] as Map<string, ModelInfo>;
    tiers.set('T1', { ...tiers.get('T1')!, contextWindow: 8_000 });
    await r.run;
    const [first, again] = [r.of('review')[0]!, r.of('verdict')[0]!];
    for (const a of [first, again]) expect(a.all.length / 4 + a.maxTokens!, a.kind).toBeLessThan(8_000);
    expect(again.all).toContain('nobody is named');
    expect(again.all).toContain('Build me a small web service in Go'); // what they asked for
    expect(again.all).not.toContain('Cold brew and filter coffee.');
  });

  it('keeps what it found wrong in view for that, however late it found it', async () => {
    const found = `${Array.from({ length: 150 }, (_, i) => `CHECK: price ${i} → "Cold brew ₹${i}", copied as it stands there in the work`).join('\n')}\nCHECK: coffee price → "₹290" instead of ₹220`;
    let plans = 0;
    const r = await start('T1', {
      plan: () => (plans++ ? plan([section('fix', 'Prices')]) : once), work, review: (a) => (a.nth === 1 ? found : 'APPROVED'),
      verdict: (a) => (a.all.includes('₹290') ? 'REJECTED\nSummary: The coffee is too dear.\n- The coffee price is wrong || Menu || It says ₹290.' : 'APPROVED'),
    }, { prompt: `Make me a menu for my café. ${'Every drink has a price of its own, as we agreed on the phone. '.repeat(130)}` });
    const tiers = r.router['tierModels'] as Map<string, ModelInfo>;
    tiers.set('T1', { ...tiers.get('T1')!, contextWindow: 8_000 });
    const result = await r.run;
    expect(result.t2Results.map((t) => t.sectionTitle)).toEqual(['Menu', 'Fix 1 · Prices']);
  });

  it('still says what it could not see when the verdict comes afterwards', async () => {
    const r = await start('T1', { plan: () => once, work, review: () => 'CHECK: a menu → "Cold brew"\nCHECK: a price → not shown' });
    await r.run;
    expect(r.of('verdict')).toHaveLength(1);
    expect(r.actions).toContain('Checked, but for what was too long to show: a price');
    expect(r.actions).not.toContain('Review passed');
  });

  it('is not said to have passed when there is none then either, nor when it could not be asked', async () => {
    for (const review of [() => CUT, () => '', () => { throw new Error('the model is gone'); }]) {
      const r = await start('T1', { plan: () => once, work, review, verdict: () => '' });
      expect((await r.run).output).toBe('THE ANSWER');
      expect(r.of('plan')).toHaveLength(1);
      expect(r.actions).toContain('The final check could not be finished');
      expect(r.actions).not.toContain('Review passed');
    }
  });
});

describe('a section that is redone for a change the user asks for', () => {
  const TEA = 'Tea instead of coffee';
  const redone = (a: Ask) => (a.all.includes('Do menu-work') ? (a.text.includes(TEA) ? 'Masala chai ₹60' : MENU) : undefined);
  const sort = () => '{"kind":"change","for":["menu"]}';

  it('takes what builds on it with it: that is gone over with what it is now', async () => {
    const reviewing = gate<string>();
    const r = await start('T1', { plan: () => cafe(), sort, review: (a) => (a.nth === 1 ? reviewing.passed : 'APPROVED'), work: (a) => redone(a) ?? (a.text.includes('Masala chai') ? 'Try our chai for ₹60' : 'Try our cold brew') });
    await r.when('review'); // all are handed in
    r.cascade.steer(TEA);
    const told = await r.when('work', (a) => a.all.includes('Do posts-work') && a.text.includes('Masala chai'));
    expect(told.text).toMatch(/The work this builds on has changed since\. It is now:\n\n\[section "Menu"\]:\nMasala chai ₹60/);
    reviewing.open('APPROVED');
    const result = await r.run;
    expect(r.of('review')).toHaveLength(2);
    expect(r.of('review')[1]!.text).toMatch(/Masala chai ₹60[\s\S]*Try our chai for ₹60/);
    expect(r.of('work', about('Do posts-work'))).toHaveLength(2);
    expect(r.of('work', about('Do team-work'))).toHaveLength(1); // builds on neither
    expect(result.steered![0]!.status).toBe('done');
  });

  it('takes one with it that is being summed up just then', async () => {
    const summing = gate<string>();
    const r = await start('T1', { plan: () => cafe(), sort, summary: (a) => (a.text.includes('section "Posts"') && !a.text.includes('chai') ? summing.passed : 'Done.'), work: (a) => redone(a) ?? (a.text.includes('Masala chai') ? 'Try our chai for ₹60' : 'Try our cold brew') });
    await r.when('summary', about('section "Posts"')); // its workers are done
    r.cascade.steer(TEA);
    await r.when('work', (a) => a.all.includes('Do menu-work') && a.text.includes(TEA));
    await new Promise((s) => setTimeout(s, 60));
    summing.open('Posts about cold brew.');
    const result = await r.run;
    expect(result.t2Results.find((t) => t.sectionId === 'posts')!.t3Results[0]!.output).toBe('Try our chai for ₹60');
    expect(r.of('review').at(-1)!.text).toContain('Try our chai for ₹60');
  });

  it('has a piece gone over again for what another piece became by it, also when it had read the change itself', async () => {
    const poster = gate<string>();
    const r = await start('T1', {
      plan: () => cafe(section('posts', 'Posts', [piece('one'), piece('two', { dependsOn: ['one'] })], { dependsOn: ['menu'] })), sort,
      work: (a) => redone(a) ?? (a.all.includes('Do two') ? (a.text.includes('Chai time') ? 'Poster: chai time, ₹60' : a.text.includes('Masala chai') ? 'Poster: brew time, ₹60' : poster.passed)
        : a.text.includes('Masala chai') ? 'Chai time' : 'Brew time'),
    });
    await r.when('work', about('Do two')); // the first piece is done
    r.cascade.steer(TEA);
    await r.when('work', (a) => a.all.includes('Do menu-work') && a.text.includes(TEA));
    await new Promise((s) => setTimeout(s, 60));
    poster.open('Poster: brew time, ₹220');
    const result = await r.run;
    expect(result.t2Results.find((t) => t.sectionId === 'posts')!.t3Results.map((t) => t.output)).toEqual(['Chai time', 'Poster: chai time, ₹60']);
    expect(r.of('work', (a) => a.all.includes('Do one') && !a.all.includes('Do two'))).toHaveLength(2);
  });

  it('and comes to nothing no longer stands for what builds on it', async () => {
    const reviewing = gate<string>();
    const r = await start('T1', {
      plan: () => cafe(), sort, review: (a) => (a.nth === 1 ? reviewing.passed : 'APPROVED'),
      work: (a) => (a.all.includes('Do menu-work') ? MENU : a.text.includes('no longer holds') ? 'Our menu is being made' : 'Try our cold brew for ₹220'),
    });
    await r.when('review');
    const goOver = T2Manager.prototype.workIn;
    vi.spyOn(T2Manager.prototype, 'workIn').mockImplementation(function (this: T2Manager, before) {
      return before.sectionId !== 'menu' ? goOver.call(this, before)
        : Promise.resolve({ ...before, status: 'FAILED', sectionSummary: 'It failed.', t3Results: before.t3Results.map((t) => ({ ...t, status: 'FAILED', output: 'the model is gone', noDraft: true })) });
    });
    r.cascade.steer(TEA);
    const told = await r.when('work', (a) => a.all.includes('Do posts-work') && a.text.includes('no longer holds'));
    expect(told.text).toMatch(/\[section "Menu"\]:\n[^\n]*no longer holds/);
    expect(told.text).not.toContain('₹220');
    reviewing.open('APPROVED');
    const result = await r.run;
    expect(result.t2Results.find((t) => t.sectionId === 'posts')!.t3Results[0]!.output).toBe('Our menu is being made');
    // Nor does its check take the old figures for handed over.
    const check = r.of('check').map((a) => a.text).find((t) => t.includes('Output to test:\nOur menu is being made'))!;
    expect(check).toContain('no longer holds');
    expect(check).not.toContain('₹220');
  });

  it('is read at the next step by a worker that is still at it, and nothing is gone over twice', async () => {
    const step = gate<{ toolCalls: never[] | Array<{ id: string; name: string; input: Record<string, unknown> }> }>();
    const r = await start('T1', { plan: () => cafe(), sort, work: (a) => redone(a) ?? (a.all.includes('Do posts-work') ? (a.text.includes('Masala chai') ? 'Try our chai for ₹60' : step.passed) : 'done') }, { config: { tools: { shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false, enabledTools: ['file_list'] } } });
    await r.when('work', about('Do posts-work'));
    r.cascade.steer(TEA);
    await r.when('work', (a) => a.all.includes('Do menu-work') && a.text.includes(TEA));
    await new Promise((s) => setTimeout(s, 40));
    step.open({ toolCalls: [{ id: 'c', name: 'file_list', input: { path: '.' } }] });
    const result = await r.run;
    expect(r.of('work', about('Do posts-work'))).toHaveLength(2);
    expect(result.t2Results.find((t) => t.sectionId === 'posts')!.t3Results[0]!.output).toBe('Try our chai for ₹60');
  });
});
