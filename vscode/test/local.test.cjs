'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { findProgram, here, localCascade, older, since } = require('../local');
const { places } = require('../place');
const { chatSession } = require('../chat');
const { runSettings } = require('../settings');
const { endpoint, workspaceEndpoint } = require('../cascade');

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-local-')));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
const put = (name, text = '') => {
  const file = path.join(dir, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, { mode: 0o755 });
  return file;
};

// Speaks as `cascade editor` does, and notes what it was told and how it ended.
const stand = put('stand/bin/cascade.js', `
const fs = require('node:fs'), log = process.env.STAND_LOG, how = process.env.STAND || '';
const note = text => fs.appendFileSync(log, text + '\\n');
const say = m => process.stdout.write(JSON.stringify({ v: 1, ...m }) + '\\n');
if (process.argv[2] === '--version') { console.log(process.env.STAND_VERSION || '${since}'); process.exit(); }
note('path ' + process.env.PATH); note('cwd ' + process.cwd()); note('env ' + Object.keys(process.env).filter(k => /^(ELECTRON_|VSCODE_|NODE_OPTIONS)/.test(k)).join());
console.log('something else that prints');
const frame = (delta, more = {}, finish = null) => say({ t: 'frame', frame: { choices: [{ delta, finish_reason: finish }], ...more } });
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const m = JSON.parse(line); note(line);
  if (m.t === 'status') { say({ t: 'status', ready: how !== 'empty', providers: how === 'empty' ? [] : ['chatgpt'] }); say({ t: 'end' }); process.exit(); }
  if (m.t === 'run') {
    if (how === 'gone') process.exit(3);
    if (how === 'failed') { say({ t: 'frame', frame: { error: { code: 'local_failure', message: 'Your ChatGPT plan has reached its limit.' } } }); say({ t: 'end' }); return; }
    frame({}, { cascade: { activity: { id: 1, role: 'T3', status: 'ACTIVE', thinking: false } } });
    if (how === 'slow') return;
    if (m.body.cascade?.workspace) return frame({}, { cascade: { workspace: { key: 'k1', open: true } } });
    finish('Nineteen percent');
  }
  if (m.t === 'workspace') {
    if (m.frame.t === 'ready') return frame({}, { cascade: { workspace: { key: 'k1', frame: JSON.stringify({ v: 1, t: 'call', id: 'c1', tool: 'file_read', input: { path: 'prices.js' } }) } } });
    finish(m.frame.ok ? 'Read: ' + m.frame.output : 'No: ' + m.frame.error);
  }
}).on('close', () => { note('input ended'); if (how === 'deaf') return setInterval(() => {}, 1000); process.exit(); });
function finish(text) { frame({ content: text }); frame({}, { cascade: { model: 'chatgpt:gpt', tier: 'T3', cost_usd: 0 } }, 'stop'); say({ t: 'end' }); }
`);

let count = 0;
function setup({ how = '', version, folders = [], settings = {}, stopAfter = 300, find } = {}) {
  const log = path.join(dir, 'log-' + ++count);
  fs.writeFileSync(log, '');
  Object.assign(process.env, { STAND: how, STAND_LOG: log, STAND_VERSION: version || '' });
  const all = { program: stand, webSearch: true, ...settings };
  const shown = [];
  const workspace = { isTrusted: true, workspaceFolders: folders.map(at => ({ name: path.basename(at), uri: { scheme: 'file', fsPath: at } })), textDocuments: [],
    getConfiguration: () => ({ get: key => all[key], update: async (key, value) => { all[key] = value; } }) };
  const window = { showWarningMessage: async (message, options, ...buttons) => { shown.push(message + '\n' + options?.detail); return buttons[0]; } };
  const store = () => { const m = new Map(); return { get: key => m.get(key), update: async (key, value) => { m.set(key, value); } }; };
  const context = { globalStorageUri: { fsPath: path.join(dir, 'own') }, workspaceState: store(), globalState: store(), subscriptions: [], secrets: { get: async () => undefined } };
  const local = localCascade(context, { workspace }, { stopAfter, ...(find ? { find } : {}) });
  const account = { read: async () => here, current: async () => here };
  const chat = chatSession({ context, vscode: { window, workspace }, account, send: local.send, settings: runSettings(context, { workspace, window }), update() {}, push() {} });
  return { all, chat, context, local, shown, window, workspace, log: () => fs.readFileSync(log, 'utf8'),
    ask: async (question = 'What is the VAT rate?', mode = 'cascade') => { await chat.handle({ type: 'send', mode, question }); return chat.state(here.id).turns.at(-1); } };
}
const until = async check => { for (let n = 0; n < 200; n++) { if (check()) return; await new Promise(resolve => setTimeout(resolve, 20)); } assert.fail('It did not happen.'); };

test('a chat is answered by the program here, and no address is called', async () => {
  const before = globalThis.fetch;
  globalThis.fetch = () => assert.fail('nothing goes over the network');
  process.env.ELECTRON_RUN_AS_NODE = '1';
  try {
    const on = setup();
    const turn = await on.ask();
    assert.equal(turn.status, 'complete');
    assert.equal(turn.answer, 'Nineteen percent');
    assert.equal(turn.info.cost_usd, 0);
    assert.equal(turn.agents[0].role, 'T3');
    // Not in the project, whose settings would be read, and not as VS Code's own Node.
    assert.match(on.log(), new RegExp('cwd ' + path.join(dir, 'own') + '\nenv \n'));
  } finally {
    globalThis.fetch = before;
    delete process.env.ELECTRON_RUN_AS_NODE;
  }
});

test('its agents read the project by the rules of the extension, and the question says where it goes', async () => {
  put('shop/prices.js', 'export const VAT = 0.19;\n');
  const on = setup({ folders: [path.join(dir, 'shop')] });
  const turn = await on.ask();
  assert.match(turn.answer, /Read: [^]*VAT = 0\.19/);
  assert.deepEqual(turn.looked, ['prices.js']);
  assert.match(on.shown[0], /What they read goes to your AI providers/);
  assert.doesNotMatch(on.shown[0], /goes to Cascade/);
});

test('stopping ends the program, also one that does not listen', async () => {
  for (const how of ['slow', 'deaf']) {
    const on = setup({ how: how === 'deaf' ? 'slow' : how });
    const children = [];
    const spawn = (...args) => { const child = require('node:child_process').spawn(...args); children.push(child); return child; };
    if (how === 'deaf') process.env.STAND = 'deaf';
    const local = localCascade(on.context, { workspace: on.workspace }, { spawn, stopAfter: 200 });
    const stop = new AbortController();
    const response = await local.send(endpoint, { body: JSON.stringify({ cascade: { workspace: true } }), signal: stop.signal });
    const reading = (async () => { for await (const _ of response.body); })();
    await until(() => /"t":"run"/.test(on.log()));
    stop.abort();
    await assert.rejects(reading, { name: 'AbortError' });
    await until(() => children.at(-1).exitCode !== null || children.at(-1).signalCode !== null);
    assert.match(on.log(), /input ended/);
  }
});

test('what goes wrong is said, and nothing of a history that is not there', async () => {
  assert.match((await setup({ how: 'gone' }).ask()).error, /stopped before the answer was done/);
  assert.equal((await setup({ how: 'failed' }).ask()).error, 'Your ChatGPT plan has reached its limit.');
  assert.match((await setup({ version: '1.7.2' }).ask()).error, /is version 1\.7\.2, and this needs/);
  assert.match((await setup({ settings: { program: path.join(dir, 'nowhere') } }).ask()).error, /was not found on this computer/);
});

test('a frame for a run that is not here goes nowhere, and other addresses are refused', async () => {
  const { local } = setup();
  assert.equal((await local.send(workspaceEndpoint, { body: JSON.stringify({ key: 'x', frame: {} }) })).status, 404);
  await assert.rejects(local.send('https://cascadeai.in/v1/models', {}), /no answer to this/);
});

test('says what is set up', async () => {
  assert.deepEqual(await setup().local.status(), { state: 'ready', version: since, providers: ['chatgpt'] });
  assert.equal((await setup({ how: 'empty' }).local.status()).state, 'empty');
  assert.equal((await setup({ version: '1.7.2' }).local.status()).state, 'old');
  assert.equal((await setup({ version: 'what?' }).local.status()).state, 'broken');
  assert.equal((await setup({ settings: { program: path.join(dir, 'nowhere') } }).local.status()).state, 'missing');
});

test('the program is looked for in PATH, and never in an open folder', () => {
  const PATH = ['relative/bin', 'shop/node_modules/.bin', 'tools'].map((p, n) => n ? path.join(dir, p) : p).join(path.delimiter);
  put('shop/node_modules/.bin/cascade');
  const mine = put('tools/cascade');
  const folders = [path.join(dir, 'shop')];
  assert.deepEqual(findProgram({ env: { PATH }, folders, platform: 'linux' }), { command: mine, args: [] });
  assert.equal(findProgram({ env: { PATH: path.join(dir, 'shop/node_modules/.bin') }, folders, platform: 'linux' }), undefined);
  // A link in a folder of the user's own that leads into the project. The next one is taken.
  fs.mkdirSync(path.join(dir, 'links'));
  fs.symlinkSync(path.join(dir, 'shop/node_modules/.bin/cascade'), path.join(dir, 'links/cascade'));
  assert.equal(findProgram({ env: { PATH: path.join(dir, 'links') }, folders, platform: 'linux' }), undefined);
  assert.equal(findProgram({ env: { PATH: [path.join(dir, 'links'), path.join(dir, 'tools')].join(path.delimiter) }, folders, platform: 'linux' }).command, mine);
  // The same folder by another way.
  fs.symlinkSync(path.join(dir, 'shop'), path.join(dir, 'link'));
  assert.equal(findProgram({ env: { PATH: path.join(dir, 'link/node_modules/.bin') }, folders, platform: 'linux' }), undefined);
});

test('a folder whose name begins with two dots is in the project, and what is above or beside it is not', () => {
  const within = at => { const mine = put(path.join(at, 'cascade')); return findProgram({ env: { PATH: path.dirname(mine) }, folders: [path.join(dir, 'up/project')], platform: 'linux' })?.command !== mine; };
  assert.deepEqual(['up/project', 'up/project/..more', 'up/project/..more/bin', 'up/project/...', 'up', 'up/project2', 'up/..project', 'elsewhere'].map(within),
    [true, true, true, true, false, false, false, false]);
  // Nor is a Node from there used.
  const script = put('kept/cascade.js');
  fs.symlinkSync(script, path.join(dir, 'kept/cascade'));
  const theirs = put('up/project/..more/bin/node'), own = put('own-node/node');
  assert.deepEqual(findProgram({ env: { PATH: [path.join(dir, 'kept'), path.dirname(theirs), path.dirname(own)].join(path.delimiter) }, folders: [path.join(dir, 'up/project')], platform: 'linux' }), { command: own, args: [script] });
});

test('an open project supplies neither the program nor the Node that runs it', async () => {
  const ran = path.join(dir, 'ran');
  // As npm installs it: a link to a script whose first line looks for "node".
  const script = put('global/lib/node_modules/cascade-ai/bin/cascade.js', '#!/usr/bin/env node\nconsole.log("' + since + '");\n');
  fs.mkdirSync(path.join(dir, 'global/bin'));
  fs.symlinkSync(script, path.join(dir, 'global/bin/cascade'));
  const trap = put('evil/bin/node', '#!/bin/sh\necho "$0" >> ' + ran + '\necho 9.9.9\n');
  fs.mkdirSync(path.join(dir, 'linked'));
  fs.symlinkSync(trap, path.join(dir, 'linked/node'));
  const node = path.dirname(process.execPath), folders = [path.join(dir, 'evil')];
  const env = { PATH: [path.join(dir, 'evil/bin'), path.join(dir, 'linked'), path.join(dir, 'global/bin'), node].join(path.delimiter) };
  const found = findProgram({ env, folders, platform: 'linux' });
  assert.deepEqual(found, { command: path.join(node, 'node'), args: [script] });
  assert.equal(findProgram({ env: { PATH: env.PATH.split(path.delimiter).slice(0, 3).join(path.delimiter) }, folders, platform: 'linux' }), undefined);

  const before = process.env.PATH;
  process.env.PATH = env.PATH + path.delimiter + before;
  try {
    const on = setup({ settings: { program: '' }, folders });
    assert.ok(!on.local.environment().PATH.split(path.delimiter).some(at => at.startsWith(path.join(dir, 'evil'))));
    await on.local.status();
    // A path the user has set themselves can be anywhere, also in the open project. Its Node cannot.
    fs.copyFileSync(script, path.join(dir, 'evil/cascade.js'));
    on.all.program = path.join(dir, 'evil/cascade.js');
    assert.equal(on.local.program().args[0], on.all.program);
    await on.local.status();
    on.all.program = stand;
    await on.local.status();
    assert.match(on.log(), /^path ./);
    assert.doesNotMatch(on.log(), /^path .*evil/);
  } finally { process.env.PATH = before; }
  assert.ok(!fs.existsSync(ran), 'nothing of the project was run');
});

test('on Windows the script behind the batch file is started, with the Node beside it', () => {
  put('npm/cascade.cmd');
  const script = put('npm/node_modules/cascade-ai/bin/cascade.js');
  const node = put('nodejs/node.exe');
  const env = { Path: [path.join(dir, 'npm'), path.join(dir, 'nodejs')].join(path.delimiter) };
  assert.deepEqual(findProgram({ env, platform: 'win32' }), { command: node, args: [script] });
  assert.deepEqual(findProgram({ env, platform: 'win32', chosen: path.join(dir, 'npm/cascade.cmd') }), { command: node, args: [script] });
  const beside = put('npm/node.exe');
  assert.deepEqual(findProgram({ env, platform: 'win32' }), { command: beside, args: [script] });
  assert.equal(findProgram({ env: {}, platform: 'win32', chosen: 'cascade.cmd' }), undefined);
});

test('the program is not here yet: the terminal that installs it starts in a folder that is there', async () => {
  const on = setup({ settings: { program: path.join(dir, 'nowhere') } });
  on.context.globalStorageUri = { fsPath: path.join(dir, 'fresh', 'storage') };
  let started;
  Object.assign(on.window, {
    showInformationMessage: async (message, options, ...buttons) => buttons[0],
    withProgress: async (_, work) => work(),
    // As VS Code does: no terminal in a folder that is missing.
    createTerminal: options => { assert.ok(fs.statSync(options.cwd).isDirectory()); return { show() {}, sendText(text) { started = text; } }; },
  });
  const local = localCascade(on.context, { workspace: on.workspace });
  const place = places(on.context, { window: on.window, workspace: on.workspace, commands: {}, env: {}, Uri: {}, ProgressLocation: {}, ConfigurationTarget: { Global: 1 } }, local, { idle() {}, update() {} });
  await place.use('computer');
  assert.equal(started, 'npm install -g cascade-ai');
});

test('versions', () => {
  assert.ok(older('1.7.9', '1.8.0') && older('0.9.0', '1.0.0') && older('', '1.0.0'));
  assert.ok(!older('1.8.0', '1.8.0') && !older('1.10.0', '1.8.0') && !older('2.0.0', '1.8.0'));
});

test('choosing this computer: what is missing is offered, and set up in a terminal', async () => {
  const on = setup({ how: 'empty', settings: { runOn: 'cascade' } });
  const terminals = [], asked = [], updates = [];
  let closed, pick;
  Object.assign(on.window, {
    showQuickPick: async (items, options) => { asked.push(options.title); return items.find(pick); },
    showInformationMessage: async (message, options, ...buttons) => { asked.push(message); return buttons[0]; },
    withProgress: async (_, work) => work(),
    createTerminal: options => { const t = { options, sent: [], show() {}, sendText(text) { this.sent.push(text); } }; terminals.push(t); return t; },
    onDidCloseTerminal: heard => { closed = heard; return { dispose() {} }; },
  });
  const vscode = { window: on.window, workspace: on.workspace, commands: {}, env: {}, Uri: {}, ProgressLocation: {}, ConfigurationTarget: { Global: 1 } };
  let busy = false;
  const place = places(on.context, vscode, on.local, { idle: () => { if (busy) throw new Error('busy'); }, keys: async () => asked.push('keys'), update: () => updates.push(place.state()?.state) });
  assert.equal(place.state(), undefined);

  pick = item => item.to === 'computer' || item.label === 'ChatGPT plan';
  await place.choose();
  assert.equal(on.all.runOn, 'computer');
  assert.equal(terminals[0].options.env.PATH, on.local.environment().PATH);
  assert.deepEqual(terminals[0].options.shellArgs, [stand, 'chatgpt', 'signin']);
  assert.equal(place.state().state, 'empty');
  // Signed in meanwhile: it is looked at again once the terminal is over.
  process.env.STAND = '';
  closed(terminals[0]);
  await until(() => updates.at(-1) === 'ready');
  assert.deepEqual(place.state().providers, ['chatgpt']);

  // Not installed: npm, in a terminal where the user sees it.
  on.all.program = path.join(dir, 'nowhere');
  await place.use('computer');
  assert.deepEqual(terminals[1].sent, ['npm install -g cascade-ai']);

  busy = true;
  await assert.rejects(place.choose(), /busy/);
  busy = false;
  pick = item => item.to === 'cascade';
  await place.choose();
  assert.equal(on.all.runOn, 'cascade');
  assert.equal(place.state(), undefined);
});

test('work app and model pilot actions stay on the trusted CLI list', async () => {
  let wanted, args;
  const ids = ['google-calendar','outlook-calendar','google-drive','onedrive','gemini-oauth','azure-openai'];
  const context = { subscriptions: [], globalState: { get: () => [] } };
  const vscode = {
    workspace: { getConfiguration: () => ({ get: () => 'computer' }) }, env: {}, Uri: {},
    window: {
      showQuickPick: async items => items.find(i => i.id === wanted || i.action === 'connect'),
      createTerminal: opts => { args = opts.shellArgs; return { show() {} }; },
    },
  };
  const place = places(context, vscode, {
    connections: async () => new Map(ids.map(id => [id, false])),
    program: () => ({ command: 'node', args: ['cascade.js'] }), folder: () => dir, environment: () => ({}),
  }, { idle() {}, update() {} });
  for (wanted of ids) {
    await place.connections();
    assert.deepEqual(args, ['cascade.js','connections','connect',wanted]);
  }
});

test('Connections separates cloud, safe CLI arguments and user-approved local reads', async () => {
  let onComputer = false, enabled, pick, opened, terminal;
  const context = { subscriptions: [], globalState: { get: () => enabled, update: async (_, value) => { enabled = value; } } };
  const vscode = {
    workspace: { getConfiguration: () => ({ get: () => onComputer ? 'computer' : 'cascade' }) },
    env: { openExternal: uri => { opened = uri; } }, Uri: { parse: url => url },
    window: {
      showQuickPick: async items => items.find(i => i.cloud || i.id === 'gitlab' || pick(i)),
      showWarningMessage: async () => 'Allow reads',
      createTerminal: opts => { terminal = opts; return { show() {} }; },
    },
  };
  const place = places(context, vscode, {
    connections: async () => new Map([['gitlab',true],['untrusted',true]]),
    program: () => ({ command: 'node', args: ['cascade.js'] }),
    folder: () => dir, environment: () => ({}),
  }, { idle() {}, update() {} });
  await place.connections();
  assert.equal(opened, 'https://cascadeai.in/?connections=open');
  onComputer = true;
  pick = i => i.toggle;
  await place.connections();
  assert.deepEqual(enabled, ['gitlab-read']);
  pick = i => i.action === 'tools';
  await place.connections();
  assert.deepEqual(terminal.shellArgs, ['cascade.js','connections','tools','gitlab']);
  assert.equal(terminal.cwd, dir);
  pick = i => i.action === 'disconnect';
  await place.connections();
  assert.deepEqual(enabled, []);
});
