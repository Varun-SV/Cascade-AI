import { describe, expect, it } from 'vitest';
import { SkillChoice, SKILLS_SHOWN } from './choice.js';
import type { SkillOffer } from '../../types.js';
import { about, piece, plan, section, start } from '../test-support/engine.js';

const skill = (name: string, description = '', instructions = `HOW TO: ${name}`): SkillOffer => ({ id: `id-${name}`, name, description, instructions });
const report = skill('Weekly report', 'Status reports for the team, short and in bullets');
const go = skill('Go services', 'Web services written in Go: layout, errors, tests');
const poems = skill('Poems', 'Rhymes and verse for birthdays');

describe('which skills are shown', () => {
  it('shows a few, those with the most in common with the work first', () => {
    const many = Array.from({ length: 40 }, (_, i) => skill(`Other ${i}`, 'Something else entirely'));
    const choice = new SkillChoice([...many, report, go], 'Build a web service in Go');
    const shown = choice.fitting();
    expect(shown).toHaveLength(SKILLS_SHOWN);
    expect(shown[0]!.skill).toBe(go);
    expect(shown.map((s) => s.skill)).not.toContain(report);
    // One part of it can be about something else.
    expect(choice.fitting('A weekly status report on it').map((s) => s.skill)).toEqual(expect.arrayContaining([go, report]));
  });

  it('fills up in the order given, most used first, where nothing fits by its words', () => {
    // A request in a language none of them is described in.
    const many = Array.from({ length: 9 }, (_, i) => skill(`Skill ${i}`, 'Something'));
    expect(new SkillChoice(many, 'Напиши отчёт').fitting().map((s) => s.skill)).toEqual(many.slice(0, SKILLS_SHOWN));
  });

  it('knows a skill by the key it was shown under or by its name, and nothing else', () => {
    const choice = new SkillChoice([report, go]);
    expect(choice.block()).toContain('Weekly report');
    expect(choice.key('k1')).toBe('k1');
    expect(choice.key(' K2 ')).toBe('k2');
    expect(choice.key('weekly REPORT')).toBe('k1');
    for (const wrong of ['k3', 'nothing', '', undefined, 7, { k: 1 }, '__proto__']) expect(choice.key(wrong)).toBeUndefined();
    expect(choice.key('none')).toBe('none');
  });

  it('leaves out a skill with nothing to say, and has none to show then', () => {
    expect(new SkillChoice([skill('Empty', 'x', '  ')]).block()).toBe('');
  });
});

const used = (r: Awaited<ReturnType<typeof start>>) => r.cascade.getDecisionLog().filter((d) => d.kind === 'skill').map((d) => d.detail);

describe('a run that may choose skills', () => {
  const skills = [report, go, poems];

  it('has the planner choose, by name and what it is for, and gives only those who got one the whole of it', async () => {
    const r = await start('T1', {
      plan: () => plan([
        section('api', 'Backend', [piece('api-work'), piece('api-docs', { skill: 'none' })], { skill: 'k2' }),
        section('docs', 'Docs', [piece('docs-work', { skill: 'Weekly report' }), piece('docs-more', { skill: 'k9' })]),
      ]),
    }, { skills });
    await r.run;
    const asked = r.of('plan')[0]!.all;
    expect(asked).toContain('Go services');
    expect(asked).toContain('Rhymes and verse for birthdays');
    expect(asked).not.toContain('HOW TO');
    const told = (id: string) => /HOW TO: [\w ]+/.exec(r.of('work', about(`Do ${id}`))[0]!.all)?.[0];
    expect(told('api-work')).toBe('HOW TO: Go services');
    expect(told('docs-work')).toBe('HOW TO: Weekly report');
    // Said to go without, though its section has one. And one that does not exist.
    expect(told('api-docs')).toBeUndefined();
    expect(told('docs-more')).toBeUndefined();
    // Its check knows how it was to be done.
    expect(r.of('check', about('Do api-work'))[0]!.all).toContain('HOW TO: Go services');
    // Whoever checks the whole is told which, not how.
    expect(r.of('review')[0]!.all).toContain('"Go services" (Web services written in Go');
    expect(r.of('review')[0]!.all).not.toContain('HOW TO');
    expect(used(r)).toEqual(expect.arrayContaining(['“Go services” for “Backend”', '“Go services” for “Do api-work”', '“Weekly report” for “Do docs-work”']));
    expect(used(r)).toHaveLength(3);
  });

  it('has whoever writes the whole keep to a skill all of it was done by', async () => {
    const r = await start('T1', { plan: () => plan([section('api', 'Backend', undefined, { skill: 'k1' }), section('docs', 'Docs', undefined, { skill: 'k1' })]) }, { skills });
    await r.run;
    expect(r.of('compile')[0]!.all).toContain('HOW TO: Weekly report');
    const other = await start('T1', { plan: () => plan([section('api', 'Backend', undefined, { skill: 'k1' }), section('docs', 'Docs')]) }, { skills });
    await other.run;
    expect(other.of('compile')[0]!.all).not.toContain('HOW TO');
  });

  it('has a manager that divides the work itself choose for its workers', async () => {
    const r = await start('T2', { split: () => JSON.stringify([piece('one', { skill: 'k2' }), piece('two', { skill: 'k2' })]) }, { skills });
    await r.run;
    expect(r.of('split')[0]!.all).toContain('Weekly report');
    expect(r.of('work', about('Do one'))[0]!.all).toContain('HOW TO: Go services');
    expect(r.of('compose')[0]!.all).toContain('HOW TO: Go services');
  });

  it('has a manager whose section has one divide the work by it, and offers it no others', async () => {
    const r = await start('T1', {
      plan: () => plan([section('api', 'Backend', [], { skill: 'k2' })]),
      split: () => JSON.stringify([piece('one')]),
    }, { skills });
    await r.run;
    expect(r.of('split')[0]!.all).toContain('HOW TO: Go services');
    expect(r.of('split')[0]!.all).not.toContain('Weekly report');
    expect(r.of('work', about('Do one'))[0]!.all).toContain('HOW TO: Go services');
  });

  it('lets the only worker take one up when it sees that it fits', async () => {
    const r = await start('T3', {
      work: (a) => (a.nth === 1 ? { toolCalls: [{ id: 'c1', name: 'use_skill', input: { skill: 'k2' } }] } : 'THE ANSWER'),
    }, { skills });
    const result = await r.run;
    const [first, second] = r.of('work');
    expect(first!.tools).toContain('use_skill');
    expect(first!.all).toContain('Go services');
    expect(first!.all).not.toContain('HOW TO');
    expect(second!.all).toContain('HOW TO: Go services');
    expect(second!.all).not.toContain('HOW TO: Weekly report');
    expect(r.of('check')[0]!.all).toContain('HOW TO: Go services');
    expect(result.output).toBe('THE ANSWER');
    expect(used(r)).toEqual(['“Go services” for “Your request”']);
  });

  it('tells the host which skills were used, once each, and shows them on the agents', async () => {
    const r = await start('T1', { plan: () => plan([section('api', 'Backend', undefined, { skill: 'k2' }), section('docs', 'Docs')]) }, { skills, hold: true });
    const said: string[] = [];
    const shown = new Map<string, string | undefined>();
    r.cascade.on('skill:used', (e: { id: string }) => said.push(e.id));
    r.cascade.on('tier:status', (e: { label?: string; skill?: string }) => { if (e.label) shown.set(e.label, e.skill); });
    await r.cascade.run({ prompt: 'Build me a web service in Go, with documentation', skills });
    expect(said).toEqual([go.id]);
    expect(shown.get('Backend')).toBe('Go services');
    expect(shown.get('Do api-work')).toBe('Go services');
    expect(shown.get('Docs')).toBeUndefined();
    // The next run has none, unless it is given some.
    await r.cascade.run({ prompt: 'Build me a web service in Go, with documentation' });
    expect(r.of('plan').at(-1)!.all).not.toContain('Go services');
    expect(r.cascade.getDecisionLog().some((d) => d.kind === 'skill')).toBe(false);
  });

  it('finds what a follow-up is about in what was said before it', async () => {
    const many = Array.from({ length: 30 }, (_, i) => skill(`Other ${i}`, 'Something else entirely'));
    const r = await start('T1', {}, { hold: true });
    await r.cascade.run({
      prompt: 'HOST: guidance on birthdays\n\nAnd now the same for March', routingPrompt: 'And now the same for March', skills: [...many, poems, report],
      conversationHistory: [{ role: 'user', content: 'Write the weekly status report for February' }, { role: 'assistant', content: 'Here it is.' }],
    });
    const list = /SKILLS the user has[^]*?\n\n/.exec(r.of('plan')[0]!.all)![0];
    expect(list).toContain('Weekly report');
    // By the person's words, not by what the host put around them.
    expect(list).not.toContain('Poems');
  });

  it('asks for nothing of the kind where there are none', async () => {
    for (const depth of ['T1', 'T2', 'T3'] as const) {
      const r = await start(depth, { split: () => JSON.stringify([piece('one', { skill: 'k1' })]) });
      await r.run;
      expect(r.asked.map((a) => a.all).join('\n')).not.toMatch(/skill/i);
      expect(r.asked.flatMap((a) => a.tools ?? [])).not.toContain('use_skill');
    }
  });
});
