'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { checkConnection, dashboardUrl, requestBody, validateSelection } = require('../cascade');
const { complete } = require('../stream');
const { report, demo } = require('../report');
const { actionFor, selectionInfo } = require('../sidebar');
const { register } = require('../extension');
const manifest = require('../package.json');

const input = { code: 'const x = 4;', language: 'javascript', mode: 'cascade' };
const key = 'csk_testOnly';
const keyName = 'cascadeAi.cascadeai.in.appKey', sessionName = 'cascadeAi.cascadeai.in.oauth';
function reply(body, status = 200) {
  return { status, ok: status === 200, json: async () => body };
}
const frames = (...list) => new Response(list.map(value => 'data: ' + JSON.stringify(value) + '\n\n').join('') + 'data: [DONE]\n\n',
  { headers: { 'Content-Type': 'text/event-stream' } });
function success() {
  return frames(
    { choices: [{ delta: {}, finish_reason: null }], cascade: { activity: { id: 1, role: 'T2', status: 'ACTIVE', thinking: false } } },
    { choices: [{ delta: { content: 'Try an empty list.' }, finish_reason: null }] },
    { choices: [{ delta: {}, finish_reason: 'stop' }], cascade: { tier: 'T2', model: 'sample-model', cost_usd: 0.0023, cancelled: false } },
    { choices: [], usage: { total_tokens: 124 } });
}

test('the request uses a supported route and sends only selection context', () => {
  for (const mode of ['cascade', 'cascade-fast', 'cascade-quality']) {
    const body = requestBody({ ...input, mode, path: '/private/project', question: 'Why?' });
    assert.equal(body.model, mode);
    assert.ok(body.stream && body.stream_options.include_usage);
    assert.equal(body.messages[0].role, 'system');
    assert.ok(body.messages[1].content.includes(input.code));
    assert.ok(body.messages[1].content.includes('Why?'));
    assert.ok(!JSON.stringify(body).includes('/private/project'));
    assert.equal(body.providers, undefined);
    assert.equal(body.tools, undefined);
  }
  assert.throws(() => requestBody({ ...input, mode: 'other' }), /valid Cascade mode/);
});

test('empty, oversized and apparent private keys are rejected before transmission', () => {
  for (const s of ['', '    ', 'a'.repeat(400001), 'csk_' + 'z'.repeat(43), '-----BEGIN PRIVATE KEY-----']) {
    assert.throws(() => validateSelection(s));
  }
  assert.throws(() => requestBody({ ...input, question: 'csk_' + 'z'.repeat(43) }));
  validateSelection('a'.repeat(400000));
});

test('the answer to a review preserves cost, model, tier and token count', async () => {
  const signal = new AbortController().signal;
  const result = await complete(input, key, signal, async (url, options) => {
    assert.equal(url, 'https://cascadeai.in/v1/chat/completions');
    assert.equal(options.headers.Authorization, 'Bearer ' + key);
    assert.equal(options.method, 'POST');
    assert.equal(options.redirect, 'error');
    assert.equal(options.signal, signal);
    assert.ok(!options.body.includes(key));
    return success();
  });
  const html = report({ ...input, ...result });
  assert.doesNotMatch(html, /Not all of the selection was read/);
  assert.match(report({ ...input, ...result, info: { ...result.info, partial: true } }), /Not all of the selection was read/);
  for (const expected of ['Try an empty list.', 'T2', 'sample-model', '$0.0023', '124']) assert.ok(html.includes(expected));
  assert.ok(!html.includes(key));
});

test('HTTP and malformed responses never echo provider messages', async () => {
  for (const [status, code, expected] of [
    [401, 'invalid_api_key', 'Set API Key'], [400, 'no_provider_keys', 'Provider Keys'],
    [429, '', 'limit'], [502, '', 'HTTP 502'],
  ]) {
    await assert.rejects(complete(input, key, new AbortController().signal, async () => reply({ error: { message: key, code } }, status)),
      err => err.message.includes(expected) && !err.message.includes(key));
  }
  const { signal } = new AbortController();
  await assert.rejects(complete(input, key, signal, async () => frames({ choices: [{ delta: {}, finish_reason: 'stop' }] })), /interrupted/);
  await assert.rejects(complete(input, key, signal, async () => frames({ choices: [], cascade: { cancelled: true } })), /interrupted/);
  await assert.rejects(complete(input, key, signal, async () => new Response(key)), /unreadable/);
});

test('model and snippet markup stay inert and unknown costs stay unknown', () => {
  const payload = '</pre><script>bad()</script><img src="bad">';
  const html = report({ code: payload, language: payload, question: payload, mode: 'cascade',
    answer: '## ' + payload + '\n~~~js\n' + payload + '\n~~~', info: { model: payload } });
  assert.ok(!html.includes('<script>'));
  assert.ok(!html.includes('<img'));
  assert.ok(html.includes('&lt;script&gt;'));
  assert.ok(html.includes("default-src 'none'"));
  assert.ok(html.includes('Cost unavailable'));
  assert.ok(!html.includes('$0.0000'));
});

test('only a valid loopback port can select the local dashboard', () => {
  for (const port of [-1, 0, 3.14, 65536, '4891@other.org']) assert.throws(() => dashboardUrl(port));
  assert.equal(dashboardUrl(4891), 'http://127.0.0.1:4891/#topology');
});

// A small in-memory VS Code host. Every network call is captured here.
function host(more, local, workspace = {}) {
  const handlers = new Map(), saved = new Map(), calls = [], panels = [], notices = [], commands = [];
  const subscriptions = [];
  const selection = { start: { line: 1 }, end: { line: 4, character: 0 }, isEmpty: false, isEqual: other => selection === other };
  const doc = { fileName: '/project/average.js', getText: range => { assert.equal(range, selection); return input.code; }, languageId: input.language, version: 1 };
  const disposable = { dispose() {} };
  const ctx = {
    ...more, subscriptions, secrets: { onDidChange: () => disposable,
      store: async (k, v) => saved.set(k, v), get: async k => saved.get(k), delete: async k => saved.delete(k),
    },
  };
  const ui = {
    activeTextEditor: { document: doc, selection, selections: [selection] },
    showInputBox: async opts => opts.password ? key : 'How can I test this?',
    showInformationMessage: async msg => { notices.push(msg); return 'Enter key'; },
    showErrorMessage: async msg => { notices.push(msg); },
    showWarningMessage: async msg => { notices.push(msg); return 'Send selection'; },
    showQuickPick: async items => items[1],
    withProgress: async (_opts, callback) => callback({}, { onCancellationRequested: () => disposable }),
    setStatusBarMessage: msg => notices.push(msg),
    registerWebviewViewProvider: (id, provider) => {
      assert.equal(id, 'cascadeAi.actions');
      assert.ok(provider.resolveWebviewView);
      ui.provider = provider;
      return disposable;
    },
    createWebviewPanel: (_type, title, _col, options) => {
      let closed;
      const panel = { title, options, webview: {}, onDidDispose: fn => { closed = fn; },
        dispose: () => { panel.closed = true; closed(); }, reveal: () => { panel.revealed = true; } };
      panels.push(panel);
      return panel;
    },
  };
  const api = {
    RelativePattern: class {},
    Uri: { joinPath: (base, file) => ({ fsPath: require('node:path').join(base?.fsPath || require('node:path').dirname(__dirname), file) }) },
    window: ui, workspace: { isTrusted: true, getConfiguration: () => ({ get: (name, other) => name === 'dashboardPort' ? 4891 : other }), ...workspace },
    ViewColumn: { Beside: 2 }, ProgressLocation: { Notification: 15 },
    env: { clipboard: { writeText: async text => { ui.copied = text; } } },
    commands: {
      registerCommand: (id, fn) => { handlers.set(id, fn); return disposable; },
      executeCommand: async (id, url) => { commands.push([id, url]); },
    },
  };
  const net = { send: async () => success() };
  register(ctx, api, async (url, opts) => { calls.push({ url, opts }); return net.send(url, opts); }, local);
  const run = name => handlers.get('cascadeAi.' + name)();
  return { ctx, ui, api, doc, calls, panels, notices, commands, handlers, net, saved, subscriptions, run };
}

test('only an explicit user preference enables command summaries in new integrated terminals', () => {
  const variables = new Map();
  const collection = { persistent: true, replace: (name, value) => variables.set(name, value), delete: name => variables.delete(name) };
  const listeners = [];
  let globalValue = true;
  const workspace = {
    getConfiguration: () => ({
      get: name => name === 'commandSummaries' ? true : undefined,
      inspect: name => name === 'commandSummaries' ? { globalValue, workspaceValue: true } : undefined,
    }),
    onDidChangeConfiguration: listen => { listeners.push(listen); return { dispose() {} }; },
  };
  const h = host({ environmentVariableCollection: collection }, undefined, workspace);
  assert.deepEqual([...variables], [['CASCADE_COMMAND_SUMMARIES', '1']]);
  assert.equal(collection.persistent, false);
  assert.ok(manifest.activationEvents.includes('onStartupFinished'));
  for (globalValue of [false, undefined, 'true', true]) {
    for (const listen of listeners) listen({ affectsConfiguration: key => ['cascadeAi', 'cascadeAi.commandSummaries'].includes(key) });
    assert.deepEqual([...variables], globalValue === true ? [['CASCADE_COMMAND_SUMMARIES', '1']] : []);
  }
  assert.equal(h.calls.length, 0);
});

test('all manifest commands activate and the offline demo needs no key or request', async () => {
  const h = host();
  for (const cmd of manifest.contributes.commands) assert.ok(h.handlers.has(cmd.command));
  await h.run('demo');
  assert.equal(h.saved.size, 0);
  assert.equal(h.calls.length, 0);
  assert.equal(h.panels[0].options.enableScripts, false);
  assert.equal(h.panels[0].options.enableCommandUris, false);
  assert.equal(h.panels[0].webview.html, report(demo));
  assert.ok(h.panels[0].webview.html.includes('NaN'));
});

test('on this computer everything goes to the program there, without an account, and signing in goes back to cascadeai.in', async () => {
  const kept = new Map(), sent = [];
  const local = { program: () => undefined, dispose() {}, status: async () => ({ state: 'ready', version: '1.8.0', providers: ['chatgpt'] }), send: async (url, opts) => { sent.push({ url, opts }); return success(); } };
  const h = host({ workspaceState: { get: k => kept.get(k), update: async (k, v) => void kept.set(k, v) } }, local);
  const settings = { runOn: 'computer' };
  h.api.ConfigurationTarget = { Global: 1 };
  h.api.workspace.getConfiguration = () => ({ get: (name, other) => settings[name] ?? other, update: async (name, value, target) => { assert.equal(target, 1); settings[name] = value; } });
  const posted = [];
  let receive;
  const nothing = { dispose() {} };
  h.ui.onDidChangeActiveTextEditor = () => nothing;
  h.ui.provider.resolveWebviewView({ visible: true, onDidChangeVisibility: () => nothing, onDidDispose: () => nothing,
    webview: { cspSource: 'x', asWebviewUri: u => u, onDidReceiveMessage: fn => { receive = fn; return nothing; }, postMessage: async m => posted.push(m) } });
  receive({ type: 'ready' });
  for (let i = 0; i < 50 && posted.at(-1)?.place?.state !== 'ready'; i++) await new Promise(r => setTimeout(r, 5));
  assert.deepEqual([posted.at(-1).account, posted.at(-1).place.providers], ['computer', ['chatgpt']]);

  const asks = [];
  h.ui.showWarningMessage = async (message, { detail }) => { asks.push(message + ' ' + detail); return 'Send selection'; };
  await h.run('review');
  receive({ type: 'send', mode: 'cascade', question: 'What is a mean?' });
  for (let i = 0; i < 50 && sent.length < 2; i++) await new Promise(r => setTimeout(r, 5));
  assert.equal(h.calls.length, 0);
  assert.equal(sent.length, 2);
  assert.match(asks[0], /to your AI providers\?/);
  assert.doesNotMatch(asks[0], /cascadeai\.in|Cascade history/);
  assert.equal(h.panels.length, 1);

  await h.run('setKey');
  assert.equal(settings.runOn, 'cascade');
  await h.run('review');
  assert.deepEqual([sent.length, h.calls.length], [2, 1]);
});

test('a sign-in that does not get through says why, and leads to the settings and the details', async () => {
  const h = host({ globalState: { get() {}, update: async () => {} } });
  const lines = [], shown = [], opened = [];
  h.ui.createOutputChannel = () => ({ appendLine: line => lines.push(line), show: () => opened.push('details') });
  h.net.send = async () => { throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('self-signed certificate in certificate chain'), { code: 'SELF_SIGNED_CERT_IN_CHAIN' }) }); };
  for (const answer of ['Network settings', 'Details']) {
    h.ui.showErrorMessage = async (message, ...buttons) => { shown.push([message, buttons]); return answer; };
    await h.run('signIn');
  }
  assert.match(shown[0][0], /certificate it was shown for cascadeai\.in \(SELF_SIGNED_CERT_IN_CHAIN\)/);
  assert.deepEqual(shown[0][1], ['Network settings', 'Details']);
  assert.match(h.commands.find(([id]) => id === 'workbench.action.openSettings')[1], /http\.electronFetch/);
  assert.deepEqual(opened, ['details']);
  assert.match(lines.join('\n'), /Sign-in, first step: certificate, SELF_SIGNED_CERT_IN_CHAIN, TypeError < Error/);
  // Anything else that was not foreseen: not a word of it in the message, but in the details.
  h.api.workspace.getConfiguration = () => { throw new Error('Unable to write csk_abcdef into user settings'); };
  h.ui.showErrorMessage = async (message, ...buttons) => { shown.push([message, buttons]); };
  await h.run('where');
  assert.deepEqual(shown.at(-1)[1], ['Details', 'Setup guide']);
  assert.match(lines.at(-1), /An action: Error, (?:place|extension)\.js line \d+$/);
});

test('what was confirmed for one place goes there, whatever another window sets meanwhile', async t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), 'cascade-two-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'marker.js'), 'const inTheProject = 1;');
  for (const from of ['computer', 'cascade']) {
    const other = from === 'computer' ? 'cascade' : 'computer';
    const kept = new Map(), here = [], settings = { runOn: from };
    // A run that asks for a file, once the other window has changed the setting again.
    const answering = list => async (url, opts) => {
      list.push(url + ' ' + opts.body);
      if (url.endsWith('/v1/workspace')) return new Response(null, { status: 204 });
      if (!JSON.parse(opts.body).cascade?.workspace) return success();
      const line = value => new TextEncoder().encode('data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: null }], ...value }) + '\n\n');
      return new Response(new ReadableStream({ async start(c) {
        const until = async n => { for (let i = 0; i < 100 && list.filter(x => x.includes('/v1/workspace')).length < n; i++) await new Promise(r => setTimeout(r, 10)); };
        c.enqueue(line({ cascade: { workspace: { key: 'k', open: true } } }));
        await until(1);
        settings.runOn = other;
        c.enqueue(line({ cascade: { workspace: { key: 'k', frame: JSON.stringify({ v: 1, t: 'call', id: 'one', tool: 'file_read', input: { path: 'marker.js' } }) } } }));
        await until(2);
        c.enqueue(line({ choices: [{ delta: { content: 'Read.' }, finish_reason: 'stop' }] }));
        c.enqueue(new TextEncoder().encode('data: [DONE]\n\n'));
        c.close();
      } }), { headers: { 'Content-Type': 'text/event-stream' } });
    };
    const local = { dispose() {}, status: async () => ({ state: 'ready', providers: [] }), send: answering(here) };
    const h = host({ workspaceState: { get: k => kept.get(k), update: async (k, v) => void kept.set(k, v) } }, local);
    h.net.send = answering([]);
    const cloud = () => h.calls.map(c => c.url + ' ' + c.opts.body);
    // The list that the stand-in for the website waits on is the one of the calls.
    h.net.send = (url, opts) => { h.calls.pop(); const list = { push: () => h.calls.push({ url, opts }), filter: f => cloud().filter(f) }; return answering(list)(url, opts); };
    h.saved.set(keyName, key);
    h.saved.set('cascadeAi.providerKeys.v1', JSON.stringify([{ type: 'openai', apiKey: 'sk-MARKER-KEY' }]));
    h.api.workspace.getConfiguration = () => ({ get: (name, fallback) => settings[name] ?? fallback });
    h.api.workspace.textDocuments = [];
    // The last thing awaited before a request goes out: here the other window is quicker.
    const get = h.ctx.secrets.get;
    h.ctx.secrets.get = async name => { const value = await get(name); if (name === 'cascadeAi.providerKeys.v1') settings.runOn = other; return value; };
    h.doc.getText = () => 'const MARKER_SELECTION = 1;';
    h.ui.showWarningMessage = async (message, options, ...buttons) => buttons[0];
    let receive;
    const nothing = { dispose() {} };
    h.ui.onDidChangeActiveTextEditor = () => nothing;
    h.ui.provider.resolveWebviewView({ visible: false, onDidChangeVisibility: () => nothing, onDidDispose: () => nothing,
      webview: { cspSource: 'x', asWebviewUri: u => u, onDidReceiveMessage: fn => { receive = fn; return nothing; }, postMessage: async () => {} } });

    const lists = from === 'computer' ? [() => here, cloud] : [cloud, () => here];
    await h.run('review');
    assert.equal(lists[0]().length, 1, from);
    settings.runOn = from;
    h.api.workspace.workspaceFolders = [{ name: 'two', uri: { scheme: 'file', fsPath: root } }];
    receive({ type: 'send', mode: 'cascade', question: 'MARKER_QUESTION?' });
    for (let i = 0; i < 200 && lists[0]().length < 4; i++) await new Promise(r => setTimeout(r, 10));
    const [mine, theirs] = lists.map(list => list().join('\n'));
    for (const marker of ['MARKER_SELECTION', 'MARKER_QUESTION', 'MARKER-KEY', 'inTheProject']) assert.ok(mine.includes(marker), from + ' ' + marker);
    assert.equal(theirs, '', from + ': nothing goes to the other place');
  }
});

test('declining confirmation or switching selections sends nothing', async () => {
  const h = host();
  h.ui.showWarningMessage = async () => undefined;
  await h.run('review');
  h.ui.showWarningMessage = async () => { h.doc.version++; return 'Send selection'; };
  await h.run('review');
  h.ui.showWarningMessage = async () => { h.ui.activeTextEditor.selection = { isEqual: () => false }; return 'Send selection'; };
  await h.run('ask');
  assert.equal(h.calls.length, 0);
  assert.equal(h.panels.length, 0);
  assert.ok(h.notices.some(m => m.includes('selection changed')));
});

test('an account or a trust that changes while it asks sends nothing, and what is sent uses the sign-in of that moment', async () => {
  const h = host();
  h.saved.set(keyName, 'csk_first');
  const asks = change => { h.ui.showWarningMessage = async () => { change(); return 'Send selection'; }; };
  asks(() => h.saved.set(keyName, 'csk_second'));
  await h.run('review');
  assert.ok(h.notices.some(m => /account changed/i.test(m)));
  asks(() => h.saved.clear());
  await h.run('review');
  h.saved.set(keyName, 'csk_first');
  asks(() => { h.api.workspace.isTrusted = false; });
  await h.run('review');
  h.api.workspace.isTrusted = true;
  assert.equal(h.calls.length, 0);
  assert.equal(h.panels.length, 0);
  // The same account, whose access was renewed meanwhile.
  const session = access => JSON.stringify({ access, refresh: 'r', id: 'one', clientId: 'c', expires: Date.now() + 3600000 });
  h.saved.set(sessionName, session('old'));
  asks(() => h.saved.set(sessionName, session('renewed')));
  await h.run('review');
  assert.deepEqual(h.calls.map(c => c.opts.headers.Authorization), ['Bearer renewed']);
});

test('a review that takes CASCADE.md along has no web, and one without it has what the settings say', async t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), 'cascade-review-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'CASCADE.md'), 'Prices are in rupees.');
  for (const [on, settings, web] of [[true, {}, false], [true, { webSearchWithProject: true }, false], [false, {}, undefined], [false, { webSearch: false }, false]]) {
    const kept = new Map();
    const h = host({ workspaceState: { get: k => kept.get(k), update: async (k, v) => void kept.set(k, v) } });
    h.saved.set(keyName, key);
    h.api.workspace.workspaceFolders = [{ name: 'shop', uri: { scheme: 'file', fsPath: root } }];
    h.api.workspace.getConfiguration = () => ({ get: (name, other) => settings[name] ?? other });
    const owner = createHash('sha256').update(key).digest('hex');
    kept.set('cascadeAi.projectAccess.v1', { on, owner, folders: [root] });
    let asked;
    h.ui.showWarningMessage = async (_, options) => { asked = options.detail; return 'Send selection'; };
    await h.run('review');
    const body = JSON.parse(h.calls[0].opts.body);
    assert.equal(body.cascade.web_search, web, JSON.stringify([on, settings]));
    assert.equal(body.cascade.workspace, undefined, 'nobody here could answer what a run looks up');
    assert.equal(/rupees/.test(h.calls[0].opts.body), on);
    assert.equal(/With your notes: CASCADE\.md/.test(asked), on);
  }
});

test('untrusted workspaces, missing code and multiple ranges never access an app key', async () => {
  const h = host();
  h.api.workspace.isTrusted = false;
  await h.run('review');
  h.api.workspace.isTrusted = true;
  h.ui.activeTextEditor.selections.push({});
  await h.run('ask');
  h.ui.activeTextEditor = undefined;
  await h.run('review');
  assert.equal(h.saved.size, 0);
  assert.equal(h.calls.length, 0);
  assert.equal(h.notices.length, 3);
});

test('ask sends the chosen route after consent, then the key can be forgotten', async () => {
  const h = host();
  await h.run('ask');
  assert.equal(h.saved.size, 1);
  assert.equal(h.calls.length, 1);
  assert.equal(JSON.parse(h.calls[0].opts.body).model, 'cascade-fast');
  assert.ok(h.calls[0].opts.body.includes('How can I test this?'));
  assert.ok(h.panels[0].webview.html.includes('Try an empty list.'));
  await h.run('forgetKey');
  assert.equal(h.saved.size, 0);
});

test('cancel aborts the request and releases the single-run guard', async () => {
  const h = host();
  let cancel, started;
  const ready = new Promise(resolve => { started = resolve; });
  h.ui.withProgress = async (_opts, callback) => callback({}, {
    onCancellationRequested: listener => { cancel = listener; return { dispose() {} }; },
  });
  h.net.send = (_url, opts) => new Promise((_resolve, reject) => {
    opts.signal.addEventListener('abort', () => reject(Error('cancelled')));
    started();
  });
  const run = h.run('review');
  await ready;
  await h.run('review');
  assert.equal(h.calls.length, 1);
  cancel();
  await run;
  assert.ok(h.calls[0].opts.signal.aborted);
  assert.equal(h.panels.length, 0);
  h.net.send = async () => success();
  await h.run('review');
  assert.equal(h.panels.length, 1);
});

test('dashboard preflight never sends the cloud key and allows dashboard sign-in', async () => {
  const h = host();
  await h.run('setKey');
  h.net.send = async () => reply({}, 401);
  await h.run('dashboard');
  assert.equal(h.calls[0].url, 'http://127.0.0.1:4891/api/runtime?scope=workspace');
  assert.equal(h.calls[0].opts.headers, undefined);
  assert.equal(h.calls[0].opts.redirect, 'error');
  assert.equal(h.commands[0][0], 'simpleBrowser.show');
  assert.equal(h.commands[0][1], dashboardUrl(4891));
});

test('a missing dashboard suggests a command without executing it', async () => {
  const h = host();
  h.net.send = async () => { throw Error('offline'); };
  await h.run('dashboard');
  assert.equal(h.commands.length, 0);
  assert.ok(h.notices[0].includes('cascade dashboard --port 4891'));
});

test('selection metadata handles Windows paths and excludes the following line', () => {
  const { ui } = host();
  const editor = ui.activeTextEditor;
  editor.document.fileName = 'C:\\Users\\Example\\average.js';
  assert.equal(selectionInfo(editor).name, 'average.js');
  assert.equal(selectionInfo(editor).detail, 'javascript · Lines 2–4');
  editor.selection.end = { line: 1, character: 3 };
  assert.equal(selectionInfo(editor).detail, 'javascript · Line 2');
  assert.ok(!selectionInfo(undefined).ready);
});

test('sidebar messages have a closed action list and cannot supply code or endpoints', () => {
  for (const m of [null, {}, { type: 'executeCommand' }, { type: 'run', task: '__proto__' },
    { type: 'run', task: 'ask', mode: 'cascade', question: ' ' },
    { type: 'run', task: 'review', mode: 'bad', question: '' },
    { type: 'run', task: 'review', mode: 'cascade', question: 'a'.repeat(2001) }]) {
    assert.equal(actionFor(m), undefined);
  }
  const a = actionFor({ type: 'run', task: 'tests', mode: 'cascade-quality', question: '  node:test ',
    url: 'https://example.org', code: 'bad', key: 'bad' });
  assert.equal(a.task, 'tests');
  assert.equal(a.question, 'node:test');
  assert.equal(a.url, undefined);
  assert.equal(a.code, undefined);
  assert.equal(a.key, undefined);
});

test('explanations and test suggestions use distinct task instructions', async () => {
  const h = host();
  await h.run('explain');
  await h.run('tests');
  assert.equal(h.calls.length, 2);
  assert.ok(h.calls[0].opts.body.includes('Explain what'));
  assert.ok(h.calls[1].opts.body.includes('Propose focused tests'));
  for (const { opts } of h.calls) assert.ok(!opts.body.includes('average.js'));
  assert.ok(h.panels[0].webview.html.includes('average.js'));
});

test('reopening, copying and clearing the previous answer do not run Cascade again', async () => {
  const h = host();
  await h.run('review');
  await h.run('copy');
  assert.equal(h.ui.copied, 'Try an empty list.');
  await h.run('latest');
  assert.equal(h.panels.length, 1);
  assert.ok(h.panels[0].revealed);
  h.panels[0].dispose();
  await h.run('latest');
  assert.equal(h.panels.length, 2);
  await h.run('clear');
  assert.ok(h.panels[1].closed);
  await h.run('latest');
  assert.equal(h.panels.length, 2);
  assert.equal(h.calls.length, 1);
});

test('a cancellation during route choice and a failed connection recover on the next run', async () => {
  const h = host();
  const pick = h.ui.showQuickPick;
  h.ui.showQuickPick = async () => undefined;
  await h.run('tests');
  assert.equal(h.calls.length, 0);
  h.ui.showQuickPick = pick;
  h.net.send = async () => { throw Error('private detail'); };
  await h.run('review');
  assert.ok(!JSON.stringify(h.notices).includes('private detail'));
  h.net.send = async () => success();
  await h.run('review');
  assert.equal(h.panels.length, 1);
});

test('disposing the extension aborts its pending request', async () => {
  const h = host();
  let started;
  const ready = new Promise(resolve => { started = resolve; });
  h.net.send = (_url, opts) => new Promise((_resolve, reject) => {
    opts.signal.addEventListener('abort', () => reject(Error('stopped')));
    started();
  });
  const run = h.run('review');
  await ready;
  for (const subscription of h.subscriptions) subscription.dispose();
  await run;
  assert.ok(h.calls[0].opts.signal.aborted);
  assert.equal(h.panels.length, 0);
});

test('connection checks use the authenticated route list without sending code', async () => {
  const h = host();
  await h.run('check');
  assert.equal(h.calls.length, 0);
  await h.run('setKey');
  h.net.send = async () => reply({ data: ['cascade', 'cascade-quality', 'cascade-fast'].map(id => ({ id })) });
  await h.run('check');
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].url, 'https://cascadeai.in/v1/models');
  assert.equal(h.calls[0].opts.headers.Authorization, 'Bearer ' + key);
  assert.equal(h.calls[0].opts.method, 'GET');
  assert.equal(h.calls[0].opts.redirect, 'error');
  assert.equal(h.calls[0].opts.body, undefined);
  assert.ok(h.notices.at(-1).includes('accepted'));
  await assert.rejects(checkConnection(key, async () => reply({ data: [] })), /three Cascade routes/);
  await assert.rejects(checkConnection(key, async () => reply({}, 401)), /Access denied/);
});
test('a request from Website Preview opens Chat and waits for the composer without sending', async () => {
  const h = host();
  const dispose = () => ({ dispose() {} });
  let preview, chat, changed;
  const delivered = [];
  h.api.workspace.workspaceFolders = [{ uri: { fsPath: '/project' } }];
  h.api.workspace.createFileSystemWatcher = () => ({ onDidChange: dispose, onDidCreate: dispose, onDidDelete: dispose });
  h.api.workspace.onDidChangeTextDocument = h.ui.onDidChangeActiveTextEditor = dispose;
  h.ui.createWebviewPanel = () => ({
    onDidDispose: dispose, webview: { asWebviewUri: u => u, cspSource: 'https://media.test', onDidReceiveMessage(fn) { preview = fn; return dispose(); } },
  });
  await h.run('website');
  preview({ type: 'ask', text: 'Change the heading' });
  await new Promise(resolve => setImmediate(resolve));
  const id = manifest.contributes.views.cascadeAi.find(v => v.name === 'Chat').id;
  assert.equal(h.commands.at(-1)[0], id + '.focus');
  const view = {
    visible: true, onDidChangeVisibility(fn) { changed = fn; return dispose(); }, onDidDispose: dispose,
    webview: { asWebviewUri: u => u, cspSource: 'https://media.test', onDidReceiveMessage(fn) { chat = fn; return dispose(); }, postMessage(m) { delivered.push(m); return true; } },
  };
  h.ui.provider.resolveWebviewView(view);
  chat({ type: 'ready' });
  const drafts = () => delivered.filter(m => m.type === 'draft').map(m => m.text);
  assert.deepEqual(drafts(), ['Change the heading']);
  // A retained sidebar can become visible after the focus command has finished. It won't send another ready event.
  view.visible = false;
  preview({ type: 'ask', text: 'Fix the button' });
  await new Promise(resolve => setImmediate(resolve));
  view.visible = true;
  changed();
  changed();
  assert.deepEqual(drafts(), ['Change the heading', 'Fix the button']);
  assert.equal(h.calls.length, 0);
});

test('installed sidebar routes a plain question to streaming chat without exposing credentials or editor contents', async () => {
  const h = host();
  h.ui.activeTextEditor = undefined;
  const delivered = [];
  const dispose = () => ({ dispose() {} });
  let receive;
  const webview = {
    asWebviewUri: uri => 'https://resource.invalid/' + uri.fsPath.split(/[\\/]/).pop(),
    cspSource: 'https://resource.invalid',
    onDidReceiveMessage(listener) { receive = listener; return dispose(); },
    postMessage(message) { delivered.push(structuredClone(message)); return true; },
  };
  h.api.window.onDidChangeActiveTextEditor = dispose;
  h.ui.provider.resolveWebviewView({ visible: true, webview, onDidChangeVisibility: dispose, onDidDispose: dispose });
  assert.match(webview.html, /Ask Cascade/);
  assert.doesNotMatch(webview.html, /\{\{(script|style|nonce|origin|activity)\}\}/);
  receive({ type: 'ready' });
  await h.run('setKey');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(delivered.at(-1).account, 'key');
  h.net.send = async () => {
    receive({ type: 'website' });
    return new Response(
      'data: {"choices":[{"delta":{"content":"Hello!"}}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
      { headers: { 'Content-Type': 'text/event-stream' } });
  };
  receive({ type: 'send', question: 'Say hello', mode: 'cascade' });
  for (let i = 0; i < 100 && delivered.at(-1)?.chat?.turns[0]?.status !== 'complete'; i++) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.equal(h.calls.length, 1);
  assert.equal(JSON.parse(h.calls[0].opts.body).messages.at(-1).content, 'Say hello');
  assert.equal(delivered.at(-1).chat.turns[0].answer, 'Hello!');
  assert.equal(h.commands.at(-1)?.[0], 'cascadeAi.website');
  assert.equal(JSON.stringify(delivered).includes(key), false);
  await h.run('forgetKey');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(delivered.at(-1).chat.turns, []);
  assert.equal(delivered.at(-1).account, undefined);
});
