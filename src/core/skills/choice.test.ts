import { describe, expect, it } from 'vitest';
import { SkillChoice, SKILLS_AT_ONCE, SKILLS_SHOWN } from './choice.js';
import type { SkillOffer } from '../../types.js';
import { about, FAIL, model, piece, plan, section, start, gate, type Script } from '../test-support/engine.js';

const skill = (name: string, description = '', instructions = `HOW TO: ${name}`): SkillOffer => ({ id: `id-${name}`, name, description, instructions });
const report = skill('Weekly report', 'Status reports for the team, short and in bullets');
const go = skill('Go services', 'Web services written in Go: layout, errors, tests');
const poems = skill('Poems', 'Rhymes and verse for birthdays');
const LONG = 'Build me a small web service in Go that keeps the list of our books, with documentation for whoever runs it';

/** What the small model says: these. */
const fit = (...keys: string[]) => JSON.stringify({ skills: keys });
const decided = async (choice: SkillChoice, reply: string): Promise<SkillChoice> => { await choice.decide(async () => reply); return choice; };

describe('which skills it is decided between', () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => skill(`Other ${i}`, 'Something else entirely'));

  it('shows of very many those with the most in common with the request first', () => {
    const shown = new SkillChoice([...many(SKILLS_SHOWN + 30), report, go], 'Build a web service in Go').shown();
    expect(shown).toHaveLength(SKILLS_SHOWN);
    expect(shown[0]!.skill).toBe(go);
    expect(shown.map((s) => s.skill)).not.toContain(report);
  });

  // As many as one person can have on the website: 50, and four that are built in.
  it('leaves none out up to 54: which one fits is not always seen by its words', () => {
    const own = [report, poems, ...many(51), skill('Our SQL', 'Database queries the way our team writes them')];
    expect(new SkillChoice(own, 'Which customers ordered in November but not in December? Postgres.').shown().map((s) => s.skill)).toEqual(own);
  });

  it('knows a word again in its other forms', () => {
    for (const [said, asked] of [['Database queries', 'I need a query'], ['Meeting notes', 'Clean up my note'], ['Writing letters', 'Write a letter'], ['Boxes', 'What is in the box']] as const) {
      const one = skill('Mine', said);
      expect(new SkillChoice([...many(SKILLS_SHOWN + 30), one], asked).shown()[0]!.skill, said).toBe(one);
    }
  });

  it('fills up in the order given, most used first, where nothing fits by its words', () => {
    // A request in a language none of them is described in.
    const own = many(SKILLS_SHOWN + 9);
    expect(new SkillChoice(own, 'Напиши отчёт').shown().map((s) => s.skill)).toEqual(own.slice(0, SKILLS_SHOWN));
  });

  it('asks with a line of each and what the person said, and shows no instructions', async () => {
    const choice = new SkillChoice([report, go], `Now for March ${'x'.repeat(20_000)} IN GO`, ['The report for February']);
    let asked = ['', ''];
    await choice.decide(async (rules, what) => { asked = [rules, what]; return fit(); });
    expect(asked[0]).toContain('- k1: Weekly report (Status reports for the team, short and in bullets)\n- k2: Go services (');
    expect(asked.join()).not.toContain('HOW TO');
    expect(asked[1]).toMatch(/<said_before>\nThe report for February\n<\/said_before>\n<request>\nNow for March/);
    // "Thank you!" is no second request for the report, and nothing is said of it where nothing was said before.
    expect(asked[0]).toMatch(/What the user said before has been done already/);
    await new SkillChoice([report], 'Now for March').decide(async (rules) => { expect(rules).not.toMatch(/said before/); return fit(); });
    // Of a very long one its beginning and its end.
    expect(asked[1]).toContain('IN GO');
    expect(asked[1]!.length).toBeLessThan(8_000);
  });

  it('takes the ones that were named, whatever else was said, and none that does not exist', async () => {
    const said = async (reply: string) => (await decided(new SkillChoice([report, go, poems, skill('Notes'), skill('Letters')]), reply)).every();
    expect(await said(fit('k2'))).toBe('k2');
    expect(await said(`<think>{"skills":["k1"]} would be wrong.</think>\n\`\`\`json\n${fit(' K3 ', 'k1')}\n\`\`\``)).toBe('k1 k3');
    expect(await said(fit())).toBeUndefined();
    expect(await said(fit('k9', '__proto__', 'none'))).toBeUndefined();
    expect((await said(fit('k1', 'k2', 'k3', 'k4', 'k5')))!.split(' ')).toHaveLength(SKILLS_AT_ONCE);
    for (const wrong of ['', 'k2', 'The second one fits.', '{"skills":"k2"}', '{"skill":["k2"]}']) await expect(said(wrong), wrong).rejects.toThrow(/could not be read/);
  });

  it('knows for a part of the work only what the request calls for, by key or by name', async () => {
    const choice = await decided(new SkillChoice([report, go, poems]), fit('k1', 'k2'));
    expect(choice.block()).toContain('Weekly report');
    expect(choice.block()).not.toContain('Poems');
    expect(choice.key('k1')).toBe('k1');
    expect(choice.key(' K2 ')).toBe('k2');
    expect(choice.key('weekly REPORT')).toBe('k1');
    // Two parts done by one agent.
    for (const both of ['k2, k1', 'k2 k1', ['k2', 'Weekly report'], ['k2', 'k9', 'k1', 'k2']]) expect(choice.get(choice.key(both))).toEqual([go, report]);
    for (const wrong of ['k3', 'Poems', 'nothing', '', undefined, 7, { k: 1 }, [], '__proto__']) expect(choice.key(wrong)).toBeUndefined();
    expect(choice.key('none')).toBe('none');
    expect(choice.get('none')).toEqual([]);
  });

  it('takes a key for a key, also where another skill has it for its name', async () => {
    const named = skill('K2');
    const choice = await decided(new SkillChoice([named, go]), fit('k1', 'k2'));
    expect(choice.get(choice.key('k2'))).toEqual([go]);
    expect(choice.get(choice.key('k1'))).toEqual([named]);
  });

  it('leaves out a skill with nothing to say, and asks nothing when there is no other', async () => {
    let calls = 0;
    await new SkillChoice([skill('Empty', 'x', '  ')]).decide(async () => { calls++; return fit('k1'); });
    expect(calls).toBe(0);
  });
});

const used = (r: Awaited<ReturnType<typeof start>>) => r.cascade.getDecisionLog().filter((d) => d.kind === 'skill').map((d) => d.detail);

describe('a run that may choose skills', () => {
  const skills = [report, go, poems];
  /** The small model says that these fit. */
  const fits = (...keys: string[]): Script => ({ skills: () => fit(...keys) });

  it('shows the planner only those that fit, by name and what they are for, and gives only those who got one the whole of it', async () => {
    const r = await start('T1', {
      ...fits('k1', 'k2'),
      plan: () => plan([
        section('api', 'Backend', [piece('api-work'), piece('api-docs', { skill: 'none' })], { skill: 'k2' }),
        section('docs', 'Docs', [piece('docs-work', { skill: 'Weekly report' }), piece('docs-more', { skill: 'k3' })]),
      ]),
    }, { skills });
    await r.run;
    const asked = r.of('plan')[0]!.all;
    expect(asked).toContain('Go services');
    expect(asked).not.toContain('Rhymes and verse for birthdays');
    expect(asked).not.toContain('HOW TO');
    const told = (id: string) => /HOW TO: [\w ]+/.exec(r.of('work', about(`Do ${id}`))[0]!.all)?.[0];
    expect(told('api-work')).toBe('HOW TO: Go services');
    expect(told('docs-work')).toBe('HOW TO: Weekly report');
    // Said to go without, though its section has one. And one that the request does not call for.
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
    const r = await start('T1', { ...fits('k1'), plan: () => plan([section('api', 'Backend', undefined, { skill: 'k1' }), section('docs', 'Docs', undefined, { skill: 'k1' })]) }, { skills });
    await r.run;
    expect(r.of('compile')[0]!.all).toContain('HOW TO: Weekly report');
    const other = await start('T1', { ...fits('k1'), plan: () => plan([section('api', 'Backend', undefined, { skill: 'k1' }), section('docs', 'Docs')]) }, { skills });
    await other.run;
    expect(other.of('compile')[0]!.all).not.toContain('HOW TO');
  });

  it('has a manager that divides the work itself choose for its workers', async () => {
    const r = await start('T2', { ...fits('k2', 'k1'), split: () => JSON.stringify([piece('one', { skill: 'k2' }), piece('two', { skill: 'k2' })]) }, { skills });
    await r.run;
    expect(r.of('split')[0]!.all).toContain('Weekly report');
    expect(r.of('work', about('Do one'))[0]!.all).toContain('HOW TO: Go services');
    expect(r.of('compose')[0]!.all).toContain('HOW TO: Go services');
  });

  it('has a manager whose section has one divide the work by it, and offers it no others', async () => {
    const r = await start('T1', {
      ...fits('k1', 'k2'),
      plan: () => plan([section('api', 'Backend', [], { skill: 'k2' })]),
      split: () => JSON.stringify([piece('one')]),
    }, { skills });
    await r.run;
    expect(r.of('split')[0]!.all).toContain('HOW TO: Go services');
    expect(r.of('split')[0]!.all).not.toContain('Weekly report');
    expect(r.of('work', about('Do one'))[0]!.all).toContain('HOW TO: Go services');
  });

  it('gives the only worker what fits right away: no list, and no step to fetch it', async () => {
    const long = skill('Go services', 'Web services written in Go', `HOW TO: Go services ${'rule. '.repeat(4000)}END`);
    const r = await start('T3', { ...fits('k2'), work: () => 'THE ANSWER' }, { skills: [report, long, poems] });
    const result = await r.run;
    expect(r.of('skills')).toHaveLength(1);
    expect(r.of('skills')[0]!.model).toBe('small');
    expect(r.of('work')).toHaveLength(1);
    const [work] = r.of('work');
    // All of it, however long it is.
    expect(work!.system + work!.all).toContain(long.instructions);
    expect(work!.system + work!.all).not.toMatch(/Weekly report|Poems/);
    expect(work!.tools ?? []).not.toContain('use_skill');
    expect(r.of('check')[0]!.all).toContain('HOW TO: Go services');
    expect(result.output).toBe('THE ANSWER');
    expect(used(r)).toEqual(['“Go services” for “Your request”']);
  });

  it('gives the only worker one for each part, and holds it to the rest of what was asked', async () => {
    const r = await start('T3', { ...fits('k1', 'k2'), work: () => 'THE ANSWER' }, { skills, hold: true });
    const shown = new Set<string | undefined>();
    r.cascade.on('tier:status', (e: { skill?: string }) => shown.add(e.skill));
    await r.cascade.run({ prompt: 'My week for the team, and the service in Go', skills });
    const told = r.of('work')[0]!.system + r.of('work')[0]!.all;
    expect(told).toContain('HOW TO: Weekly report');
    expect(told).toContain('HOW TO: Go services');
    expect([...shown]).toContain('Weekly report, Go services');
    expect(used(r)).toEqual(['“Weekly report” for “Your request”', '“Go services” for “Your request”']);
    // "Only the message, nothing else" in a skill is said of its own part.
    expect(told).toMatch(/do that as well, in full/);
    expect(told).toMatch(/<\/skill>\nThat was for its own part\. Whatever else was asked for is still to be done, in full\./);
    const check = r.of('check')[0]!.all;
    expect(check).toContain('HOW TO: Weekly report');
    expect(check).toContain('HOW TO: Go services');
    expect(check).toMatch(/fails "completeness"/);
  });

  it('gives all that fits to work a manager leaves in one piece, and to one agent that does two parts of it', async () => {
    const whole = await start('T2', { ...fits('k1', 'k2'), split: () => JSON.stringify([piece('one')]) }, { skills });
    await whole.run;
    expect(whole.of('work')[0]!.all).toMatch(/HOW TO: Weekly report[^]*HOW TO: Go services/);
    const both = await start('T2', { ...fits('k1', 'k2'), split: () => JSON.stringify([piece('one', { skill: 'k1, k2' }), piece('two')]) }, { skills });
    await both.run;
    expect(both.of('work', about('Do one'))[0]!.all).toMatch(/HOW TO: Weekly report[^]*HOW TO: Go services/);
    expect(both.of('work', about('Do two'))[0]!.all).not.toContain('HOW TO');
  });

  it('loses none of them when the plan cannot be read, and one worker does it all', async () => {
    const all = /HOW TO: Weekly report[^]*HOW TO: Go services/;
    const unread = 'I would do it in two steps.';
    const one = plan([section('all', 'All of it')]);
    for (const [depth, more] of [['T2', { split: () => unread }], ['T1', { plan: () => unread }], ['T1', { plan: () => one }]] as const) {
      const r = await start(depth, { ...fits('k1', 'k2'), ...more }, { skills });
      await r.run;
      expect(r.of('work'), depth).toHaveLength(1);
      expect(r.of('work')[0]!.all, depth).toMatch(all);
      expect(r.of('check')[0]!.all, depth).toMatch(all);
    }
    // A section of a larger plan has its own, or none.
    const parts = await start('T1', { ...fits('k1', 'k2'), plan: () => plan([section('api', 'Backend', [], { skill: 'k2' }), section('docs', 'Docs', [])]), split: () => unread }, { skills });
    await parts.run;
    const [api, docs] = [parts.of('work', about('Do the Backend'))[0]!.all, parts.of('work', about('Do the Docs'))[0]!.all];
    expect(api).toContain('HOW TO: Go services');
    expect(api).not.toContain('HOW TO: Weekly report');
    expect(docs).not.toContain('HOW TO');
  });

  it('shows what is meant for the user\'s own model to no other, also when that one does not answer', async () => {
    const own = { ...model('own'), isLocal: true };
    for (const says of [() => fit('k1'), () => { throw new Error('connect ECONNREFUSED 127.0.0.1:11434'); }]) {
      // Named for quick answers, beside a cloud model for everything else.
      const fast = await quick(() => 'Plants eat light.', says, true);
      fast.router['getSelector'] = () => ({ getCandidatesForTier: () => [model('middle')], selectForTier: (_: string, id?: string) => (id === 'own' ? own : model('middle')) });
      expect((await fast.cascade.run({ prompt: 'What is photosynthesis?', fastAnswer: true, fastAnswerModel: 'own', skills })).output).toBe('Plants eat light.');
      // The one worker of a run whose depth was set by hand.
      const worker = await start('T3', { skills: says, work: () => 'THE ANSWER' }, { hold: true, local: true });
      (worker.router['tierModels'] as Map<string, unknown>).set('T3', own);
      expect((await worker.cascade.run({ prompt: LONG, skills })).output).toBe('THE ANSWER');
      for (const r of [fast, worker]) {
        expect(r.of('skills').length).toBeGreaterThan(0);
        expect([...new Set(r.asked.map((a) => a.model))]).toEqual(['own']);
      }
    }
    // One named in the cloud is asked, too: not somebody else.
    const named = await quick(() => 'Plants eat light.', () => fit('k1'));
    named.router['getSelector'] = () => ({ getCandidatesForTier: () => [model('middle')], selectForTier: (_: string, id?: string) => model(id ?? 'middle') });
    await named.cascade.run({ prompt: 'What is photosynthesis?', fastAnswer: true, fastAnswerModel: 'other', skills });
    expect(named.asked.map((a) => a.model)).toEqual(['other', 'other']);
  });

  it('goes on without one when that could not be decided, and says so', async () => {
    const broken = async (says: Script['skills'], reason: RegExp) => {
      const r = await start('T3', { skills: says, work: () => 'THE ANSWER' }, { skills });
      expect((await r.run).output).toBe('THE ANSWER');
      expect(r.of('work')[0]!.all).not.toContain('HOW TO');
      expect(used(r)).toHaveLength(1);
      expect(used(r)[0]).toMatch(reason);
    };
    await broken(() => 'I would take the second one.', /^None: .*could not be read/);
    await broken(() => { throw new Error('400 no such thing'); }, /^None: .*400 no such thing/);
  });

  it('decides while the size of the request is judged, and waits for both', async () => {
    const size = gate<string>();
    const which = gate<string>();
    const r = await start('T3', { skills: () => which.passed, work: (a) => (a.system.includes('Simple|Moderate|Complex') ? size.passed : 'THE ANSWER') }, { hold: true, config: { routing: {} } });
    const run = r.cascade.run({ prompt: LONG, skills });
    await Promise.all([r.when('skills'), r.when('work')]);
    expect(r.asked).toHaveLength(2);
    size.open('Simple — one thing');
    which.open(fit('k2'));
    expect((await run).output).toBe('THE ANSWER');
    expect(r.of('work')[1]!.all).toContain('HOW TO: Go services');
  });

  it('stops at once when the run is stopped while it decides', async () => {
    const stop = new AbortController();
    const r = await start('T3', { skills: () => { stop.abort(); throw new DOMException('stopped', 'AbortError'); } }, { hold: true });
    await r.cascade.run({ prompt: LONG, skills, signal: stop.signal }).catch(() => undefined);
    expect(r.of('work')).toHaveLength(0);
    expect(used(r)).toEqual([]);
  });

  it('keeps the form of a part in an answer whose other parts follow another skill, or none', async () => {
    const BULLETS = '- eins\n- zwei\n- drei';
    // Writes all it gets into flowing text, unless it is told that a part goes in as it is.
    const writer = (a: { text: string }) => `${/goes into the whole as it is\.\]\n(- eins\n- zwei\n- drei)/.exec(a.text)?.[1] ?? 'It is one, two and three.'}\n\nAnd the rest.`;
    const work = (a: { all: string }) => (a.all.includes('HOW TO: Weekly report') ? BULLETS : a.all.includes('HOW TO') ? 'Code.' : 'Plain prose.');
    for (const other of [undefined, 'k2']) {
      const whole = await start('T1', { ...fits('k1', 'k2'), work, compile: writer, plan: () => plan([section('api', 'Numbers', undefined, { skill: 'k1' }), section('docs', 'Docs', undefined, { skill: other })]) }, { skills });
      const parts = await start('T2', { ...fits('k1', 'k2'), work, compose: writer, split: () => JSON.stringify([piece('one', { skill: 'k1' }), piece('two', { skill: other })]) }, { skills });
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
      ...fits('k2'),
      plan: () => plan([section('api', 'Backend', undefined, { skill: 'k2' })]),
      work: (a) => (a.text.startsWith('You are an independent critic') ? '{"sufficient":false,"notes":"too short"}' : 'a draft'),
    }, { skills, config: { reflection: { enabled: true, maxRounds: 1 } } });
    await r.run;
    expect(r.of('work', (a) => a.text.startsWith('You are an independent critic'))[0]!.text).toContain('HOW TO: Go services');
    expect(r.of('work', (a) => a.text.startsWith('Improve the following'))[0]!.text).toContain('HOW TO: Go services');
  });

  it('tells a manager that puts a piece right by what it was done', async () => {
    const r = await start('T1', { ...fits('k2'), plan: () => plan([section('api', 'Backend', undefined, { skill: 'k2' })]), check: () => FAIL('no figures') }, { skills });
    await r.run;
    expect(r.of('recover')[0]!.text).toContain('"Go services" (Web services written in Go');
  });

  it('tells the host which skills were used, once each, and shows them on the agents', async () => {
    const r = await start('T1', { ...fits('k2'), plan: () => plan([section('api', 'Backend', undefined, { skill: 'k2' }), section('docs', 'Docs')]) }, { skills, hold: true });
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
    const [asked] = r.of('skills');
    expect(asked!.text).toContain('<said_before>\nWrite the weekly status report for February\n</said_before>\n<request>\nAnd now the same for March\n</request>');
    const list = asked!.system;
    expect(list).toContain('Weekly report');
    // By the person's words, not by what the host put around them.
    expect(list).not.toContain('Poems');
  });

  /** One whose depth is not set: a short question gets a quick answer. */
  const quick = async (work: Script['work'], says?: Script['skills'], local = false) => {
    const r = await start('T3', { work, ...(says ? { skills: says } : {}) }, { hold: true, local, config: { routing: {} } });
    r.router['getSelector'] = () => ({ getCandidatesForTier: () => [model('middle')], selectForTier: () => model('middle') });
    r.router['ensureProvider'] = () => {};
    return r;
  };

  it('has a quick answer follow the one that fits, after it was decided', async () => {
    const biology = skill('Biology teacher', 'Teaches biology to children');
    for (const [prompt, more] of [['What is photosynthesis?', {}], ['Tell me all about photosynthesis', { fastAnswer: true }]] as const) {
      const r = await quick(() => 'Plants eat light.', () => fit('k1'));
      const said: string[] = [];
      const by: Array<string | undefined> = [];
      r.cascade.on('skill:used', (e: { id: string }) => said.push(e.id));
      r.cascade.on('tier:status', (e: { skill?: string }) => by.push(e.skill));
      const { output, usage } = await r.cascade.run({ prompt, ...more, skills: [biology, poems] });
      expect(output).toBe('Plants eat light.');
      expect(r.asked.map((a) => a.kind)).toEqual(['skills', 'work']);
      expect(r.of('work')[0]!.system).toContain('HOW TO: Biology teacher');
      expect(r.of('work')[0]!.system).not.toContain('Poems');
      expect(said).toEqual([biology.id]);
      expect(by.at(-1)).toBe('Biology teacher');
      expect(usage.totalTokens).toBe(4); // Both calls.
      expect(usage.inputTokens + usage.outputTokens).toBe(4);
    }
    // None that fits, or nothing to be read: it is answered all the same.
    for (const says of [fit(), fit('k7'), 'Hm.']) {
      const none = await quick(() => 'It is how plants live.', () => says);
      expect((await none.cascade.run({ prompt: 'What is photosynthesis?', skills: [biology, poems] })).output).toBe('It is how plants live.');
      expect(none.of('work').map((a) => /HOW TO|Biology teacher/.test(a.system))).toEqual([false]);
    }
    // A greeting is only answered.
    const hi = await quick(() => 'Hello!');
    await hi.cascade.run({ prompt: 'hi', skills: [biology] });
    expect(hi.asked.map((a) => a.kind)).toEqual(['work']);
  });

  it('asks for nothing of the kind where there are none', async () => {
    for (const depth of ['T1', 'T2', 'T3'] as const) {
      const r = await start(depth, { split: () => JSON.stringify([piece('one', { skill: 'k1' })]) });
      await r.run;
      expect(r.asked.map((a) => a.all).join('\n')).not.toMatch(/skill/i);
    }
  });
});
