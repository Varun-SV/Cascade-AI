'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { fits, options, searchKeys } = require('../options');
const { runSettings } = require('../settings');
const { actionFor } = require('../sidebar');
const manifest = require('../package.json').contributes.configuration.properties;

const usual = Object.fromEntries(Object.entries(manifest).map(([key, { default: value }]) => [key.slice('cascadeAi.'.length), value]));

/** The settings as VS Code has them, and its questions answered one after the other. */
function host({ values = {}, answers = [], here = false, there = ['chatgpt', 'openai'], keys = [], send, models = [] } = {}) {
  const all = { ...usual, ...values }, saved = new Map(), asked = [], targets = [];
  const next = () => answers.shift();
  const window = {
    showQuickPick: async (items, opts) => { const want = next(); asked.push({ title: opts.title, items: items.map(i => i.id || i.label), placeHolder: opts.placeHolder }); return items.find(i => i.label === want || i.id === want); },
    showInputBox: async opts => { const value = next(); asked.push({ title: opts.title, password: opts.password, wrong: value && opts.validateInput(value) }); return asked.at(-1).wrong ? undefined : value; },
    withProgress: async (_, work) => work(),
  };
  const secrets = { get: async k => saved.get(k), store: async (k, v) => { saved.set(k, v); } };
  const set = new Set(Object.keys(values));
  const workspace = { getConfiguration: () => ({ get: name => all[name], inspect: name => ({ globalValue: set.has(name) ? all[name] : undefined }),
    update: async (name, value, target) => { targets.push(target); if (value === undefined) { set.delete(name); all[name] = usual[name]; } else { set.add(name); all[name] = value; } } }) };
  const vscode = { window, workspace, env: { openExternal: async () => {} }, Uri: { parse: u => u }, ProgressLocation: {}, ConfigurationTarget: { Global: 1 } };
  const page = options({ secrets }, vscode, { onComputer: () => here, place: () => here ? { providers: there } : undefined, local: { models: async () => models }, keys: async () => keys, send });
  const settings = runSettings({ secrets }, vscode, send, page.searchService);
  return { all, page, saved, asked, targets, cascade: async (...how) => (await settings.forRequest(0, ...how)).cascade };
}

test('what is new changes nothing for those who set nothing, but for the skills', async () => {
  assert.deepEqual(await host().cascade(), { skills: 'auto', extended_context: true });
});

test('Advanced offers command summaries for new terminals without changing read-only sidebar requests', async () => {
  for (const here of [true, false]) {
    const h = host({ here });
    const option = async () => (await h.page.view()).find(section => section.group === 'Advanced')?.items.find(item => item.name === 'commandSummaries');
    assert.equal((await option())?.value, false);
    assert.equal((await option()).kind, 'toggle');
    assert.match((await option()).help, /new .*terminals/i);
    const before = await h.cascade(false, false, here);
    await h.page.set('commandSummaries', true);
    assert.equal((await option()).value, true);
    assert.deepEqual(h.targets, [1]);
    assert.deepEqual(await h.cascade(false, false, here), before);
    assert.equal(actionFor({ type: 'set', name: 'commandSummaries', value: 'true' }), undefined);
  }
});

test('each setting goes along as the run takes it', async () => {
  const h = host({ values: { thinking: 'high', prefer: 'cost', automaticSkills: false, modelPlan: 'anthropic:claude-opus-5-6', modelWork: 'openai:gpt-5.4-mini', dailyLimit: 3, spendingLimit: 1, onlyUse: ['chatgpt'], extendedContext: false } });
  const all = { thinking: 'high', prefer: 'cost', models: { plan: 'anthropic:claude-opus-5-6', work: 'openai:gpt-5.4-mini' }, max_cost_usd: 1, max_cost_per_day_usd: 3 };
  assert.deepEqual(await h.cascade(), all);
  // What may be used on this computer is for this computer.
  assert.deepEqual(await h.cascade(false, false, true), { ...all, use: ['chatgpt'] });
  await assert.rejects(host({ values: { dailyLimit: 0.01 } }).cascade(), /limit for a day/);
});

test('the key of a search service goes along only where something may be searched', async () => {
  const h = host({ values: { searchService: 'tavily' } });
  await assert.rejects(h.cascade(), /search with Tavily, but its key is missing/);
  h.saved.set(searchKeys, JSON.stringify({ tavily: 'tvly-1' }));
  assert.deepEqual((await h.cascade()).web_search_service, { tavily_key: 'tvly-1' });
  const reading = await h.cascade(true);
  assert.deepEqual([reading.web_search, reading.web_search_service], [false, undefined]);
  h.all.webSearchWithProject = true;
  assert.deepEqual((await h.cascade(true)).web_search_service, { tavily_key: 'tvly-1' });
  h.all.webSearch = false;
  assert.equal((await h.cascade()).web_search_service, undefined);
  assert.deepEqual((await host({ values: { searchService: 'searxng', searxngUrl: 'https://s.example' } }).cascade()).web_search_service, { searxng_url: 'https://s.example' });
});

test('a search service is chosen with its key, kept hidden, and not without', async () => {
  const h = host({ answers: ['I have a key', undefined] });
  await h.page.set('searchService', 'brave');
  assert.equal(h.all.searchService, 'usual');
  const again = host({ answers: ['I have a key', 'BSA-secret'] });
  await again.page.set('searchService', 'brave');
  assert.equal(again.all.searchService, 'brave');
  assert.deepEqual(JSON.parse(again.saved.get(searchKeys)), { brave: 'BSA-secret' });
  assert.ok(again.asked.at(-1).password);
  // In the user's settings, never in a project's, and the page is not given the key.
  assert.deepEqual(again.targets, [1]);
  assert.doesNotMatch(JSON.stringify(await again.page.view()), /BSA/);
});

test('a model is picked from what the providers list for the keys here, without those that cannot chat', async () => {
  const calls = [];
  const send = async (url, { headers }) => {
    calls.push([url, headers.Authorization || headers['x-goog-api-key']]);
    return Response.json(url.includes('google') ? { models: [{ name: 'models/gemini-3-pro', displayName: 'Gemini 3 Pro', supportedGenerationMethods: ['generateContent'] }, { name: 'models/aqa', supportedGenerationMethods: ['generateAnswer'] }] }
      : url.includes('openrouter') ? { data: [{ id: 'maker/big:free', name: 'Maker: Big (free)' }] }
      : { data: [{ id: 'gpt-5.4' }, { id: 'text-embedding-3' }, { id: 'whisper-1' }, { id: 'gpt-image-2' }] });
  };
  const keys = [{ type: 'openai', apiKey: 'k1' }, { type: 'gemini', apiKey: 'k2' }, { type: 'openrouter', apiKey: 'k3' }];
  const h = host({ keys, send, answers: ['openrouter:maker/big:free'] });
  await h.page.pickModel('modelManage');
  assert.deepEqual(h.asked[0].items, ['auto', 'gemini:gemini-3-pro', 'openai:gpt-5.4', 'openrouter:maker/big:free', '$(edit) Type a name…']);
  assert.equal(h.all.modelManage, 'openrouter:maker/big:free');
  assert.deepEqual(calls.map(c => c[0]), ['https://api.openai.com/v1/models', 'https://generativelanguage.googleapis.com/v1beta/models', 'https://openrouter.ai/api/v1/models/user']);
  assert.deepEqual((await h.cascade()).models, { manage: 'openrouter:maker/big:free' });
});

test('on this computer the program there gives the list, and a name can be typed where there is none', async () => {
  const h = host({ here: true, models: [{ id: 'chatgpt:gpt-5.4', name: 'GPT-5.4' }], answers: ['chatgpt:gpt-5.4', 'auto'], send: () => assert.fail('no provider is asked from here') });
  await h.page.pickModel('modelPlan');
  assert.equal(h.all.modelPlan, 'chatgpt:gpt-5.4');
  await h.page.pickModel('modelPlan');
  assert.equal(h.all.modelPlan, 'auto');
  const typed = host({ answers: ['$(edit) Type a name…', 'openai:gpt-6'] });
  await typed.page.pickModel('modelWork');
  assert.equal(typed.all.modelWork, 'openai:gpt-6');
  const wrong = host({ answers: ['$(edit) Type a name…', 'gpt-6'] });
  await wrong.page.pickModel('modelWork');
  assert.equal(wrong.all.modelWork, 'auto');
});

test('the page can set what it shows, and nothing else', () => {
  for (const [name, value] of [['thinking', 'high'], ['webSearch', false], ['dailyLimit', 0], ['dailyLimit', 2.5], ['onlyUse', []], ['onlyUse', ['chatgpt']], ['searchService', 'brave']]) assert.ok(fits(name, value), name);
  for (const [name, value] of [['thinking', 'most'], ['webSearch', 'no'], ['dailyLimit', 0.01], ['dailyLimit', 5000], ['dailyLimit', NaN], ['onlyUse', ['__proto__']], ['onlyUse', 'chatgpt'], ['program', '/tmp/x'], ['runOn', 'computer'], ['modelPlan', 'openai:x'], ['constructor', true]]) {
    assert.ok(!fits(name, value), name + ' ' + value);
    assert.equal(actionFor({ type: 'set', name, value }), undefined);
  }
  assert.deepEqual(actionFor({ type: 'model', name: 'modelPlan', id: 'x' }), { type: 'model', name: 'modelPlan' });
  assert.equal(actionFor({ type: 'model', name: 'program' }), undefined);
});

test('all that the page shows is a setting of the user alone, with a default it can show', async () => {
  for (const { items } of await host({ here: true }).page.view()) for (const item of items) {
    const setting = manifest['cascadeAi.' + item.name];
    assert.equal(setting?.scope, 'application', item.name);
    if (item.kind === 'model') assert.equal(setting.default, 'auto');
    else assert.ok(fits(item.name, setting.default), item.name);
    if (item.kind === 'choice') assert.deepEqual(item.choices.map(c => c.value).filter(v => v !== 'inherit'), setting.enum, item.name);
  }
  assert.ok(!(await host().page.view()).some(({ items }) => items.some(i => i.name === 'onlyUse')));
});

test('what may be used on this computer can be chosen among the keys in VS Code as well', async () => {
  const some = async h => (await h.page.view()).flatMap(({ items }) => items).find(i => i.name === 'onlyUse').choices.map(c => c.value);
  assert.deepEqual(await some(host({ here: true, keys: [{ type: 'anthropic', apiKey: 'k' }, { type: 'openai', apiKey: 'k' }] })), ['chatgpt', 'openai', 'anthropic']);
});

test('on this computer with keys only in VS Code, the list comes from their providers', async () => {
  const send = async () => Response.json({ data: [{ id: 'gpt-5.4' }] });
  const keys = [{ type: 'openai', apiKey: 'k1' }];
  const h = host({ here: true, there: [], keys, send, answers: ['openai:gpt-5.4'] });
  await h.page.pickModel('modelWork');
  assert.equal(h.all.modelWork, 'openai:gpt-5.4');
  // Where something is set up there, the program uses that and not these keys.
  const own = host({ here: true, keys, send: () => assert.fail('not asked'), answers: [undefined] });
  await own.page.pickModel('modelWork');
  assert.deepEqual(own.asked[0].items, ['inherit', 'auto', '$(edit) Type a name…']);
});

test('on this computer Automatic goes before what the terminal program is set to, and what is not set here leaves it', async () => {
  const h = host({ here: true, answers: ['auto', 'inherit'] });
  const items = async () => Object.fromEntries((await h.page.view()).flatMap(({ items: all }) => all).map(i => [i.name, i]));
  assert.deepEqual([(await items()).prefer.value, (await items()).modelPlan.value, (await items()).thinking.choices[0].value], ['inherit', 'inherit', 'inherit']);
  assert.deepEqual(await h.cascade(false, false, true), { skills: 'auto', extended_context: true });
  await h.page.pickModel('modelPlan');
  await h.page.set('prefer', 'balanced');
  await h.page.set('thinking', 'auto');
  assert.deepEqual([(await items()).prefer.value, (await items()).modelPlan.value], ['balanced', 'auto']);
  assert.deepEqual(await h.cascade(false, false, true), { thinking: 'auto', prefer: 'balanced', models: { plan: 'auto' }, skills: 'auto', extended_context: true });
  // The website has nothing of its own to go before.
  assert.deepEqual(await h.cascade(), { skills: 'auto', extended_context: true });
  await h.page.pickModel('modelPlan');
  await h.page.set('prefer', 'inherit');
  assert.deepEqual(await h.cascade(false, false, true), { thinking: 'auto', skills: 'auto', extended_context: true });
  assert.ok(!(await host().page.view()).flatMap(({ items: all }) => all).some(i => i.value === 'inherit' || i.choices?.some(c => c.value === 'inherit')));
});
