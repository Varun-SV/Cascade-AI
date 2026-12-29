'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { keysName, runOptions, runSettings, serviceAddress } = require('../settings');
const { streamChat } = require('../stream');
const { chatSession } = require('../chat');
const manifest = require('../package.json');

const config = values => ({ get: name => values[name] });
const usual = { thinking: 'auto', spendingLimit: 0, webSearch: true, extendedContext: true };

/** VS Code, whose questions are answered one after the other. An answer is a label, a text, or undefined for Escape. */
function host({ answers = [], values = usual, send = async () => new Response('{}') } = {}) {
  const saved = new Map(), asked = [], said = [], calls = [], opened = [];
  const next = () => { assert.ok(answers.length, 'no more questions expected after ' + JSON.stringify(asked.at(-1))); return answers.shift(); };
  const window = {
    showQuickPick: async (items, opts) => {
      asked.push({ title: opts.title, items: items.map(i => [i.label, i.description].filter(Boolean).join(' ')) });
      const label = next();
      if (label === undefined) return undefined;
      const item = items.find(i => i.label === label);
      assert.ok(item, `"${label}" is not offered in ${opts.title}`);
      return item;
    },
    showInputBox: async opts => {
      const value = next();
      const wrong = value !== undefined && opts.validateInput?.(value);
      asked.push({ title: opts.title, password: opts.password, wrong });
      return wrong ? undefined : value;
    },
    showWarningMessage: async (message, ...labels) => { said.push(message); return labels.includes(answers[0]) ? answers.shift() : undefined; },
    showInformationMessage: async message => { said.push(message); },
    setStatusBarMessage: message => said.push(message),
    withProgress: async (_opts, work) => work(),
  };
  const secrets = { get: async k => saved.get(k), store: async (k, v) => saved.set(k, v), delete: async k => saved.delete(k) };
  const vscode = { window, workspace: { getConfiguration: () => config(values) }, ProgressLocation: { Notification: 15 },
    env: { openExternal: async url => opened.push(url) }, Uri: { parse: url => url } };
  const settings = runSettings({ secrets }, vscode, async (url, opts) => { calls.push({ url, opts }); return send(url, opts); });
  return { settings, secrets, saved, asked, said, calls, opened, keys: () => JSON.parse(saved.get(keysName) || '[]') };
}

test('a key is added, checked with its provider only, and goes with the next request', async () => {
  const h = host({ answers: ['$(add) Add a key', 'OpenAI', 'I have a key', ' sk-proj-mine-1234 ', undefined] });
  assert.deepEqual(await h.settings.forRequest(0), { cascade: { extended_context: true } });
  await h.settings.manage();
  assert.deepEqual(h.keys(), [{ type: 'openai', apiKey: 'sk-proj-mine-1234' }]);
  assert.equal(await h.settings.count(), 1);
  // Asked of OpenAI itself, which gives a list for free. Nothing went to Cascade.
  assert.deepEqual(h.calls.map(c => [c.url, c.opts.method, c.opts.redirect, c.opts.headers.Authorization]),
    [['https://api.openai.com/v1/models', 'GET', 'error', 'Bearer sk-proj-mine-1234']]);
  assert.deepEqual((await h.settings.forRequest(0)).providers, [{ type: 'openai', apiKey: 'sk-proj-mine-1234' }]);
  // The key is typed hidden, and only its end is ever shown.
  assert.ok(h.asked.find(a => /OpenAI key/.test(a.title)).password);
  assert.deepEqual(h.asked.at(-1).items, ['OpenAI …1234', '$(add) Add a key']);
  assert.doesNotMatch(JSON.stringify([h.asked, h.said]), /sk-proj-mine/);
});

test('a refused key is not kept without a word, and one that cannot be checked is', async () => {
  const add = ['$(add) Add a key', 'Anthropic', 'I have a key', 'sk-ant-old'];
  const refused = host({ answers: [...add, undefined], send: async () => new Response('', { status: 401 }) });
  await refused.settings.manage();
  assert.deepEqual(refused.keys(), []);
  assert.match(refused.said[0], /Anthropic refused this key/);
  const anyway = host({ answers: [...add, 'Save anyway', undefined], send: async () => new Response('', { status: 401 }) });
  await anyway.settings.manage();
  assert.equal(anyway.keys().length, 1);
  const offline = host({ answers: [...add, undefined], send: async () => { throw new Error('offline'); } });
  await offline.settings.manage();
  assert.equal(offline.keys().length, 1);
  assert.match(offline.said.at(-1), /could not be checked/);
});

test('a key is replaced and removed, and one of another provider is noticed', async () => {
  const h = host({ answers: ['$(add) Add a key', 'Google Gemini', 'Get one', 'AIzaFirst', 'Google Gemini', 'Replace', 'AIzaSecond',
    'Google Gemini', 'Check', '$(add) Add a key', 'OpenAI', 'I have a key', 'sk-ant-wrong-box', 'Google Gemini', 'Remove', undefined] });
  await h.settings.manage();
  assert.deepEqual(h.opened, ['https://aistudio.google.com/apikey']);
  assert.ok(h.said.some(m => /Google Gemini accepted/.test(m)));
  assert.match(h.asked.find(a => a.wrong).wrong, /looks like a key of Anthropic/);
  assert.equal(h.saved.size, 0);
  assert.equal(h.calls.every(c => c.url.startsWith('https://generativelanguage.googleapis.com/')), true);
  // Never in an address, which ends up in logs.
  assert.doesNotMatch(h.calls.map(c => c.url).join(), /AIza/);
});

test('a service of another kind needs an address that Cascade can reach', async () => {
  const h = host({ answers: ['$(add) Add a key', 'Another service', 'https://api.groq.com/openai/v1/', 'gsk_mine', undefined] });
  await h.settings.manage();
  assert.deepEqual((await h.settings.forRequest(0)).providers, [{ type: 'openai-compatible', apiKey: 'gsk_mine', baseUrl: 'https://api.groq.com/openai/v1' }]);
  assert.equal(h.calls[0].url, 'https://api.groq.com/openai/v1/models');
  for (const bad of ['groq', 'http://api.groq.com/v1', 'https://localhost/v1', 'https://127.0.0.1/v1', 'https://192.168.1.4/v1', 'https://172.20.0.1',
    'https://[::1]/v1', 'https://nas.local/v1', 'https://nas/v1', 'https://me:pw@api.example.com', 'https://api.example.com/v1?key=x']) {
    assert.throws(() => serviceAddress(bad), undefined, bad);
  }
});

test('settings go out as Cascade takes them, and what is no value of theirs does not', () => {
  const of = (values, size) => runOptions(config({ ...usual, ...values }), size);
  assert.deepEqual(of({}), { extended_context: true });
  assert.deepEqual(of({ thinking: 'high', spendingLimit: 2.5, webSearch: false, extendedContext: false }), { thinking: 'high', max_cost_usd: 2.5, web_search: false });
  // A run that reads the project: no web, unless both settings say so. And room for what it reads.
  const project = values => runOptions({ get: name => ({ ...usual, ...values })[name] }, 10, true);
  assert.deepEqual(project({}), { web_search: false, extended_context: true, max_tokens_per_run: 1_000_000, workspace: true });
  assert.equal(project({ webSearchWithProject: true }).web_search, true);
  assert.equal(project({ webSearchWithProject: true, webSearch: false }).web_search, false);
  assert.equal(of({ webSearchWithProject: true }).web_search, undefined);
  // A file of the project that only goes along: no web, whatever the settings say, and no project that could be asked.
  const carried = values => runOptions(config({ ...usual, ...values }), 10, false, true);
  assert.deepEqual(carried({}), { web_search: false, extended_context: true });
  assert.deepEqual(carried({ webSearchWithProject: true }), { web_search: false, extended_context: true });
  assert.deepEqual(of({ thinking: 'lots', webSearch: 'no' }), { web_search: false, extended_context: true });
  assert.deepEqual(runOptions(config({}), 0), { extended_context: true });
  // Leaving out a limit that Cascade cannot keep would spend more than was allowed.
  for (const spendingLimit of [0.01, 400, -1, '1', NaN]) assert.throws(() => of({ spendingLimit }), /between 0.05 and 25/, String(spendingLimit));
  assert.equal(of({ spendingLimit: 0.05 }).max_cost_usd, 0.05);
  // Room for the agents that read a big file: the usual 200,000 tokens of a run are gone with one of these.
  assert.equal(of({}, 50_000).max_tokens_per_run, undefined);
  assert.equal(of({}, 350_000).max_tokens_per_run, 800_000);
  assert.equal(of({}, 1_000_000).max_tokens_per_run, 2_000_000);
  // A project's own settings file cannot raise a limit or turn the web on: these hold for the whole of VS Code.
  const { properties } = manifest.contributes.configuration;
  for (const [name, setting] of Object.entries(properties)) assert.equal(setting.scope, 'application', name);
});

test('keys that cannot be read are never taken for none: other keys would be used', async () => {
  const broken = ['{"not a list":1}', 'not json', '', '[{"type":"openai"}]', '[{"type":"gone","apiKey":"k"}]', '[null]', '[{"type":"openai-compatible","apiKey":"k"}]'];
  for (const stored of broken) {
    const h = host();
    h.saved.set(keysName, stored);
    await assert.rejects(h.settings.forRequest(0), err => /nothing was sent/.test(err.message) && !err.message.includes(stored || '~'), stored);
    assert.equal(await h.settings.count(), null);
  }
  const h = host({ answers: ['Remove them and start over', undefined] });
  const get = h.secrets.get;
  h.secrets.get = async () => { throw new Error('keychain locked'); };
  await assert.rejects(h.settings.forRequest(0), /could not read your provider keys/);
  h.secrets.get = get;
  assert.deepEqual(Object.keys(await h.settings.forRequest(0)), ['cascade']); // none is none

  // The way out: start over, only when it is asked for.
  h.saved.set(keysName, 'not json');
  await h.settings.manage();
  assert.equal(h.saved.size, 0);
  const no = host({ answers: [] });
  no.saved.set(keysName, 'not json');
  await no.settings.manage();
  assert.equal(no.saved.get(keysName), 'not json');
});

test('a chat sends the keys and settings of that moment, and keeps none of them', async () => {
  let stored;
  const sent = [];
  const h = host({ values: { ...usual, thinking: 'low' } });
  h.saved.set(keysName, JSON.stringify([{ type: 'openai', apiKey: 'sk-secret-key' }]));
  const pushed = [];
  const session = chatSession({
    context: { workspaceState: { get: () => stored, update: async (_k, v) => { stored = structuredClone(v); } } },
    vscode: { window: { showWarningMessage: async (_m, _o, label) => label }, workspace: { isTrusted: true } },
    account: { current: async () => ({ id: 'a', access: 'token' }) }, settings: h.settings, update() {}, push: m => pushed.push(m),
    send: async (_url, opts) => {
      sent.push(JSON.parse(opts.body));
      return new Response('data: {"choices":[{"delta":{"content":"Yes"}}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
    },
  });
  await session.handle({ type: 'send', mode: 'cascade', question: 'Hello' });
  assert.deepEqual(sent[0].providers, [{ type: 'openai', apiKey: 'sk-secret-key' }]);
  assert.deepEqual(sent[0].cascade, { thinking: 'low', extended_context: true });
  assert.deepEqual([sent[0].model, sent[0].stream], ['cascade', true]);
  assert.equal(session.state().turns[0].status, 'complete');
  assert.doesNotMatch(JSON.stringify([stored, pushed, session.state(), sent[0].messages]), /sk-secret/);
});

test('the box takes as long a message as is sent', () => {
  const html = require('node:fs').readFileSync(require('node:path').join(__dirname, '../media/sidebar.html'), 'utf8');
  assert.equal(Number(/id="question"[^>]*maxlength="(\d+)"/.exec(html)[1]), require('../cascade').maxQuestion);
});

test('what is over the server\'s bound is said before anything is sent', async () => {
  const context = [{ name: 'a', text: 'ü'.repeat(1_000_000) }, { name: 'b', text: 'ü'.repeat(1_000_000) }];
  await assert.rejects(streamChat({ mode: 'cascade', question: 'How?', turns: [], context }, 'k', new AbortController().signal, () => {},
    () => assert.fail('sent')), /too much for one message/);
});
