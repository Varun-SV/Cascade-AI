import { describe, expect, it } from 'vitest';
import { askedFor, HeldReply, SkillChoice, SKILLS_SHOWN } from './choice.js';
import type { SkillOffer, ToolCall } from '../../types.js';
import { BaseTool } from '../../tools/base.js';
import { about, FAIL, model, piece, plan, section, start, type Script } from '../test-support/engine.js';

const skill = (name: string, description = '', instructions = `HOW TO: ${name}`): SkillOffer => ({ id: `id-${name}`, name, description, instructions });
const report = skill('Weekly report', 'Status reports for the team, short and in bullets');
const go = skill('Go services', 'Web services written in Go: layout, errors, tests');
const poems = skill('Poems', 'Rhymes and verse for birthdays');

describe('which skills are shown', () => {
  it('shows a few, those with the most in common with the work first', () => {
    const many = Array.from({ length: SKILLS_SHOWN + 30 }, (_, i) => skill(`Other ${i}`, 'Something else entirely'));
    const choice = new SkillChoice([...many, report, go], 'Build a web service in Go');
    const shown = choice.fitting();
    expect(shown).toHaveLength(SKILLS_SHOWN);
    expect(shown[0]!.skill).toBe(go);
    expect(shown.map((s) => s.skill)).not.toContain(report);
    // One part of it can be about something else.
    expect(choice.fitting('A weekly status report on it').map((s) => s.skill)).toEqual(expect.arrayContaining([go, report]));
  });

  // As many as one person can have on the website: 50, and four that are built in.
  it('leaves none out up to 54: which one fits is not always seen by its words', () => {
    const own = [report, poems, ...Array.from({ length: 51 }, (_, i) => skill(`Other ${i}`, 'Something else entirely')), skill('Our SQL', 'Database queries the way our team writes them')];
    expect(new SkillChoice(own, 'Which customers ordered in November but not in December? Postgres.').fitting()).toHaveLength(own.length);
  });

  it('knows a word again in its other forms', () => {
    const many = Array.from({ length: SKILLS_SHOWN + 30 }, (_, i) => skill(`Other ${i}`, 'Something else entirely'));
    for (const [said, asked] of [['Database queries', 'I need a query'], ['Meeting notes', 'Clean up my note'], ['Writing letters', 'Write a letter'], ['Boxes', 'What is in the box']] as const) {
      const one = skill('Mine', said);
      expect(new SkillChoice([...many, one], asked).fitting()[0]!.skill, said).toBe(one);
    }
  });

  it('fills up in the order given, most used first, where nothing fits by its words', () => {
    // A request in a language none of them is described in.
    const many = Array.from({ length: SKILLS_SHOWN + 9 }, (_, i) => skill(`Skill ${i}`, 'Something'));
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

  it('takes a key for a key, also where another skill has it for its name', () => {
    const named = skill('K2');
    const choice = new SkillChoice([named, go]);
    expect(choice.get(choice.key('k2'))).toBe(go);
    expect(choice.get(choice.key('k1'))).toBe(named);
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

  it('lets the only worker take up one for each part, and holds it to the rest of what was asked', async () => {
    const calls = (...keys: string[]) => ({ toolCalls: keys.map((k) => ({ id: `c-${k}`, name: 'use_skill', input: { skill: k } })) });
    const r = await start('T3', { work: (a) => (a.nth === 1 ? calls('k1', 'k2') : a.nth === 2 ? calls('k2') : 'THE ANSWER') }, { skills, hold: true });
    const shown = new Set<string | undefined>();
    r.cascade.on('tier:status', (e: { skill?: string }) => shown.add(e.skill));
    await r.cascade.run({ prompt: 'My week for the team, and the service in Go', skills });
    const last = r.of('work').at(-1)!.all;
    expect(last).toContain('HOW TO: Weekly report');
    expect(last).toContain('HOW TO: Go services');
    expect([...shown]).toContain('Weekly report, Go services');
    expect(used(r)).toEqual(['“Weekly report” for “Your request”', '“Go services” for “Your request”']);
    // "Only the message, nothing else" in a skill is said of its own part.
    expect(last).toMatch(/do that as well, in full/);
    // And once more where it is read last, right before the work begins.
    expect(last.trimEnd()).toMatch(/<\/skill>\nThat was for its own part\. Whatever else was asked for is still to be done, in full\.$/);
    const check = r.of('check')[0]!.all;
    expect(check).toContain('HOW TO: Weekly report');
    expect(check).toContain('HOW TO: Go services');
    expect(check).toMatch(/fails "completeness"/);
  });

  it('gives the only worker all of it, however long it is', async () => {
    const long = skill('Go services', 'Web services written in Go', `START ${'rule. '.repeat(2000)}THE MIDDLE ${'rule. '.repeat(2000)}END`);
    const r = await start('T3', { work: (a) => (a.nth === 1 ? { toolCalls: [{ id: 'c1', name: 'use_skill', input: { skill: 'k1' } }] } : 'THE ANSWER') }, { skills: [long] });
    await r.run;
    expect(r.of('work')[1]!.all).toContain(long.instructions);
  });

  /** A tool of the host's own, which happens to have the same name. */
  class HostTool extends BaseTool {
    readonly name = 'use_skill';
    readonly description = 'Looks a craftsman up by a skill';
    readonly inputSchema = { type: 'object', properties: { skill: { type: 'string' } } };
    isDangerous() { return false; }
    async execute(input: Record<string, unknown>) { return `HOST FOUND A ${String(input['skill'])}`; }
  }

  it('leaves a tool of the host with the same name alone', async () => {
    const calls = (name: string, skill: string): { toolCalls: ToolCall[] } => ({ toolCalls: [{ id: `c-${name}`, name, input: { skill } }] });
    for (const depth of ['T3', 'T2'] as const) {
      const r = await start(depth, { split: () => JSON.stringify([piece('one')]), work: (a) => (a.nth === 1 ? calls('use_skill', 'plumber') : 'THE ANSWER') }, { hold: true });
      r.cascade.getToolRegistry().register(new HostTool());
      await r.cascade.run({ prompt: 'Find me a plumber for the kitchen', approvalCallback: async () => ({ approved: true, always: true }) });
      expect(r.of('work')[1]!.all, depth).toContain('HOST FOUND A plumber');
    }
    // Both in one run: the host's keeps its name, and each does its own.
    const r = await start('T3', { work: (a) => (a.nth === 1 ? calls('use_skill', 'plumber') : a.nth === 2 ? calls('cascade_use_skill', 'k2') : 'THE ANSWER') }, { hold: true });
    r.cascade.getToolRegistry().register(new HostTool());
    await r.cascade.run({ prompt: 'Find me a plumber for the kitchen', skills, approvalCallback: async () => ({ approved: true, always: true }) });
    const [first, second, third] = r.of('work');
    expect(first!.tools!.filter((t) => t.endsWith('use_skill')).sort()).toEqual(['cascade_use_skill', 'use_skill']);
    expect(first!.all).toContain('call cascade_use_skill with its key');
    expect(second!.all).toContain('HOST FOUND A plumber');
    expect(second!.all).not.toContain('HOW TO');
    expect(third!.all).toContain('HOW TO: Go services');
  });

  it('keeps the form of a part in an answer whose other parts follow another skill, or none', async () => {
    const BULLETS = '- eins\n- zwei\n- drei';
    // Writes all it gets into flowing text, unless it is told that a part goes in as it is.
    const writer = (a: { text: string }) => `${/goes into the whole as it is\.\]\n(- eins\n- zwei\n- drei)/.exec(a.text)?.[1] ?? 'It is one, two and three.'}\n\nAnd the rest.`;
    const work = (a: { all: string }) => (a.all.includes('HOW TO: Weekly report') ? BULLETS : a.all.includes('HOW TO') ? 'Code.' : 'Plain prose.');
    for (const other of [undefined, 'k2']) {
      const whole = await start('T1', { work, compile: writer, plan: () => plan([section('api', 'Numbers', undefined, { skill: 'k1' }), section('docs', 'Docs', undefined, { skill: other })]) }, { skills });
      const parts = await start('T2', { work, compose: writer, split: () => JSON.stringify([piece('one', { skill: 'k1' }), piece('two', { skill: other })]) }, { skills });
      for (const [r, kind] of [[whole, 'compile'], [parts, 'compose']] as const) {
        expect((await r.run).output, `${kind}, ${other}`).toContain(BULLETS);
        const asked = r.of(kind)[0]!.text;
        expect(asked.match(/goes into the whole as it is\.\]/g)).toHaveLength(other ? 2 : 1);
        // By name: the instructions would be taken for the whole answer's.
        expect(asked).not.toContain('HOW TO');
        expect(asked).toMatch(/Do not carry them over/);
      }
    }
    // Nothing of the kind where no part has one.
    const none = await start('T1', { work }, { skills });
    await none.run;
    expect(none.of('compile')[0]!.text).not.toMatch(/as it is\.\]|carry them over/);
  });

  it('has the critic judge by it, and a second version keep to it', async () => {
    const r = await start('T1', {
      plan: () => plan([section('api', 'Backend', undefined, { skill: 'k2' })]),
      work: (a) => (a.text.startsWith('You are an independent critic') ? '{"sufficient":false,"notes":"too short"}' : 'a draft'),
    }, { skills, config: { reflection: { enabled: true, maxRounds: 1 } } });
    await r.run;
    expect(r.of('work', (a) => a.text.startsWith('You are an independent critic'))[0]!.text).toContain('HOW TO: Go services');
    expect(r.of('work', (a) => a.text.startsWith('Improve the following'))[0]!.text).toContain('HOW TO: Go services');
  });

  it('tells a manager that puts a piece right by what it was done', async () => {
    const r = await start('T1', { plan: () => plan([section('api', 'Backend', undefined, { skill: 'k2' })]), check: () => FAIL('no figures') }, { skills });
    await r.run;
    expect(r.of('recover')[0]!.text).toContain('"Go services" (Web services written in Go');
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
    const many = Array.from({ length: SKILLS_SHOWN + 30 }, (_, i) => skill(`Other ${i}`, 'Something else entirely'));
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

  /** One whose depth is not set: a short question gets a quick answer. */
  const quick = async (work: Script['work']) => {
    const r = await start('T3', { work }, { hold: true, config: { routing: {} } });
    r.router['getSelector'] = () => ({ getCandidatesForTier: () => [model('middle')], selectForTier: () => model('middle') });
    r.router['ensureProvider'] = () => {};
    return r;
  };

  it('lets a quick answer take one up: one call where none fits, a second one with it where one does', async () => {
    const biology = skill('Biology teacher', 'Teaches biology to children');
    for (const [prompt, more] of [['What is photosynthesis?', {}], ['Tell me all about photosynthesis', { fastAnswer: true }]] as const) {
      const r = await quick((a) => (/HOW TO/.test(a.system) ? 'Plants eat light.' : '[[skill:k1]]'));
      const said: string[] = [];
      const by: Array<string | undefined> = [];
      r.cascade.on('skill:used', (e: { id: string }) => said.push(e.id));
      r.cascade.on('tier:status', (e: { skill?: string }) => by.push(e.skill));
      const { output, usage } = await r.cascade.run({ prompt, ...more, skills: [biology, poems] });
      expect(output).toBe('Plants eat light.');
      expect(r.asked.map((a) => [a.system.includes('Teaches biology to children'), a.system.includes('HOW TO: Biology teacher')])).toEqual([[true, false], [false, true]]);
      expect(r.asked[0]!.system).not.toContain('HOW TO');
      expect(said).toEqual([biology.id]);
      expect(by.at(-1)).toBe('Biology teacher');
      expect(usage.totalTokens).toBe(4); // Both calls.
      expect(usage.inputTokens + usage.outputTokens).toBe(4);
    }
    const none = await quick(() => 'It is how plants live.');
    expect((await none.cascade.run({ prompt: 'What is photosynthesis?', skills: [biology, poems] })).output).toBe('It is how plants live.');
    expect(none.asked).toHaveLength(1);
    // One that does not exist is no reason for no answer.
    const wrong = await quick((a) => (a.nth === 1 ? '[[skill:k7]]' : 'An answer.'));
    expect((await wrong.cascade.run({ prompt: 'What is photosynthesis?', skills: [biology] })).output).toBe('An answer.');
    expect(wrong.asked[1]!.system).not.toMatch(/SKILLS the user has|HOW TO/);
    // A greeting is only answered.
    const hi = await quick(() => 'Hello!');
    await hi.cascade.run({ prompt: 'hi', skills: [biology] });
    expect(hi.asked.map((a) => a.system).join()).not.toContain('Biology');
  });

  it('shows of a quick answer all but the asking for a skill, whatever pieces it comes in', () => {
    const shown = (...pieces: string[]) => { const h = new HeldReply(); const now = pieces.map((p) => h.push(p)); return { now, end: askedFor(pieces.join('')) === undefined ? h.rest() : '' }; };
    expect(shown('Plants', ' eat', ' light.')).toEqual({ now: ['Plants', ' eat', ' light.'], end: '' });
    expect(shown('[[', 'ski', 'll:k', '1]]')).toEqual({ now: ['', '', '', ''], end: '' });
    expect(shown('`[[skill:k1]]`').now).toEqual(['']);
    // Asked for, and gone on all the same.
    expect(shown('[[skill:k1]]', '\nPlants').now).toEqual(['', '']);
    // Begins alike, and is an answer.
    expect(shown('[[', '1, 2], [3, 4]]')).toEqual({ now: ['', '[[1, 2], [3, 4]]'], end: '' });
    expect(shown('[[')).toEqual({ now: [''], end: '[[' });
    // What it thinks is shown as it comes, and nothing of the asking after it: also where the model's own template opened the thinking.
    expect(shown('<th', 'ink>', 'Biology fits.', '</think>', '[[skill:k1]]').now.join('')).toBe('<think>Biology fits.</think>');
    expect(shown('Biology fits.\n', '</think>\n', '[[skill:k1]]').now.join('')).toBe('Biology fits.\n</think>');
    expect(shown('That is one for the teacher: ', '[[sk', 'ill:k1]]').now.join('')).toBe('That is one for the teacher:');
    // Named in what it thought, and not asked for.
    const thought = ['<think>Not [[skill:', 'k1]] here.', '</think>', 'Plants'];
    expect(shown(...thought)).toEqual({ now: ['<think>Not', '', ' [[skill:k1]] here.</think>', 'Plants'], end: '' });
    // Nothing of an answer is lost.
    const odd = 'A list `[[` of [[s]] and\n\n  "[[skills" **[**. ';
    for (const size of [1, 2, 3, 7]) {
      const { now, end } = shown(...(odd.match(new RegExp(`[^]{1,${size}}`, 'g')) ?? []));
      expect(now.join('') + end, String(size)).toBe(odd);
    }
    expect([askedFor('[[skill: K1 ]]'), askedFor('<think>x</think>\n[[skill:k2]]'), askedFor('x\n</think>\n[[skill:k2]]'), askedFor('Use [[skill:k2]]'), askedFor('<think>[[skill:k2]]</think>Plants'), askedFor('')])
      .toEqual(['K1', 'k2', 'k2', 'k2', undefined, undefined]);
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
