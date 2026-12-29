'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { chatBody, streamChat } = require('../stream');
const { chatSession } = require('../chat');
const { chooseContext, addParts, eligible, snapshot } = require('../context');
const { actionFor } = require('../sidebar');

const signal = new AbortController().signal;
const input = { mode: 'cascade-fast', question: 'How?', turns: [], context: [] };
const frame = value => 'data: ' + JSON.stringify(value) + '\r\n\r\n';
const delta = content => frame({ choices: [{ delta: { content }, finish_reason: null }] });
const finish = frame({
  choices: [{ delta: {}, finish_reason: 'stop' }], cascade: { model: 'test', tier: 'fast', cost_usd: 0.0003 },
});
const usage = frame({ choices: [], usage: { total_tokens: 23 } });
const activity = update => frame({ choices: [{ delta: {}, finish_reason: null }], cascade: { activity: update } });
// The first a server sends that tells of its agents. Older ones don't.
const atWork = activity({ id: 1, role: 'Fast', status: 'ACTIVE', thinking: false });
const done = 'data: [DONE]\n\n';
const response = body => new Response(body, { headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } });
const success = () => response(delta('Yes') + finish + usage + done);

test('real SSE boundaries, UTF-8, keepalives, terminal metadata and usage', async () => {
  const chunks = [];
  const result = await streamChat(input, 'test', signal, text => chunks.push(text), async (url, opts) => {
    assert.equal(url, 'https://cascadeai.in/v1/chat/completions');
    assert.equal(opts.headers.Authorization, 'Bearer test');
    assert.equal(opts.redirect, 'error');
    const payload = JSON.parse(opts.body);
    assert.ok(payload.stream && payload.stream_options.include_usage);
    assert.equal(payload.model, input.mode);
    assert.equal(payload.messages.length, 2);
    const bytes = new TextEncoder().encode(': ready\r\n\r\n' + atWork + delta('One ') + delta('🍉') + finish + usage + done);
    return response(new ReadableStream({
      start(c) {
        for (const n of bytes) c.enqueue(Uint8Array.of(n));
        c.close();
      },
    }));
  });
  assert.deepEqual(chunks, ['One ', 'One 🍉']);
  assert.deepEqual(result, { answer: 'One 🍉', info: { model: 'test', tier: 'fast', cost_usd: .0003 }, tokens: 23 });
});

test('says when part of what was sent was not read, and nothing where all of it was', async () => {
  const about = async input => (await streamChat({ mode: 'cascade-fast', question: 'How?', turns: [], context: [] }, 'test', signal, () => {},
    async () => response(delta('Yes') + frame({ choices: [{ delta: {}, finish_reason: 'stop' }], cascade: { model: 'test', input } }) + done))).info.partial;
  assert.deepEqual([await about('partial'), await about('shortened'), await about(undefined), await about({})], [true, undefined, undefined, undefined]);
});

test('an older server: a closing tag in a code example is the answer\'s, and one after thinking is not', async () => {
  const read = async text => (await streamChat({ mode: 'cascade-fast', question: 'How?', turns: [], context: [] }, 'test', signal, () => {}, async () => response(delta(text) + finish + done))).answer;
  // The same replies as in src/utils/reasoning.test.ts.
  for (const own of ['Example:\n````markdown\n</think>\n```xml\n<x/>\n```\n````\nDone.', 'Like this:\n```xml\n</think>\n```\nDone.', 'Like this:\n~~~~\n~~~\n</think>\n~~~~\nDone.', 'Like this:\n\n    </think>\n\nDone.']) assert.equal(await read(own), own);
  for (const [reply, answer] of [['Hm:\n````\nx\n</think>\nHere:\n```\ny\n```\nand\n````js\nz\n````', 'Here:\n```\ny\n```\nand\n````js\nz\n````'], ['Look:\n```\nx\n```\nweigh it.\n</think>\nYes', 'Yes'], ['Hm:\n```\nx = 1\n</think>\nHere:\n```js\ny\n```', 'Here:\n```js\ny\n```'], ['Hm:\n```\nx\n</think>\nYes', 'Yes']]) assert.equal(await read(reply), answer);
});

test('a corrected answer takes the place of what streamed', async () => {
  const shown = [];
  const result = await streamChat(input, 'key', signal, text => shown.push(text), () => response(
    atWork + delta('The first try') + frame({ choices: [{ delta: {}, finish_reason: null }], cascade: { replace: 'The right answer' } }) + finish + usage + done));
  assert.deepEqual(shown, ['The first try', 'The right answer']);
  assert.equal(result.answer, 'The right answer');
  await assert.rejects(streamChat(input, 'key', signal, () => {}, () => response(
    delta('Yes') + frame({ choices: [], cascade: { replace: 'x'.repeat(240001) } }) + finish + done)), /display limit/);
});

test('a run may take as long as it goes on, and is given up once nothing arrives any more', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const minute = 60000;
  let stream;
  const f = fixture((_, opts) => {
    opts.signal.addEventListener('abort', () => stream.error(opts.signal.reason));
    return response(new ReadableStream({ start(c) { stream = c; } }));
  });
  const tell = async text => { stream.enqueue(new TextEncoder().encode(text)); for (let i = 0; i < 20; i++) await new Promise(setImmediate); };
  const ended = f.session.handle(ask('A long one'));
  while (!stream) await new Promise(setImmediate);
  // The server's signs of life count, though they say nothing.
  for (let at = 0; at < 24; at += 4) { t.mock.timers.tick(4 * minute); await tell(': working\n\n'); }
  assert.equal(f.session.state().turns[0].status, 'streaming');
  await tell(delta('Done after 24 minutes') + finish + done);
  await ended;
  assert.equal(f.session.state().turns[0].answer, 'Done after 24 minutes');
  assert.equal(f.session.state().turns[0].status, 'complete');

  stream = undefined;
  const silent = f.session.handle(ask('Another'));
  while (!stream) await new Promise(setImmediate);
  t.mock.timers.tick(5 * minute);
  await silent;
  assert.match(f.session.state().turns[1].error, /Nothing arrived for five minutes/);
});

test('malformed, incomplete, cancelled and divergent responses never appear complete', async () => {
  for (const data of [
    delta('Hello') + finish, delta('Hello') + done, finish + done, 'data: {bad}\n\n',
    frame({ choices: [], cascade: { cancelled: true } }) + done,
    frame({ error: { message: 'private text', code: 'stream_reconciliation_failed' } }) + done,
  ]) {
    await assert.rejects(streamChat(input, 'key', signal, () => {}, () => response(data)), err => {
      assert.doesNotMatch(err.message, /private text/);
      return true;
    });
  }
  await assert.rejects(streamChat(input, 'key', signal, () => {}, () => Response.json({
    error: { message: 'raw provider message', code: 'no_provider_keys' },
  }, { status: 400 })), /Provider Keys/);
});

test('only the last ten complete pairs and current attachments leave the workspace', () => {
  const turns = Array.from({ length: 12 }, (_, i) => ({
    status: 'complete', question: 'Q' + i, answer: 'A' + i, attachments: ['old.txt'],
  }));
  turns.push({ status: 'stopped', question: 'partial', answer: 'partial' });
  const body = chatBody({ ...input, turns, context: [snapshot('lib.js', 'function x() {}')] });
  assert.equal(body.messages.length, 22);
  assert.equal(body.messages[1].content, 'Q2');
  assert.equal(body.messages.at(-2).content, 'A11');
  assert.match(body.messages.at(-1).content, /lib\.js/);
  assert.doesNotMatch(JSON.stringify(body), /old\.txt|partial/);
  assert.throws(() => chatBody({ ...input, question: 'cat_' + 'x'.repeat(40) }), /apparent key/);
});

test('sidebar actions cannot inject credentials, context, request hosts or invalid routes', () => {
  const valid = { type: 'send', question: 'test', mode: 'cascade' };
  assert.deepEqual(actionFor({ ...valid, access: 'invalid', context: ['x'], url: 'other' }), valid);
  assert.equal(actionFor({ ...valid, mode: 'other' }), undefined);
  assert.equal(actionFor({ ...valid, question: 'a'.repeat(100001) }), undefined);
  assert.equal(actionFor({ type: 'attach', kind: 'terminal' }), undefined);
  assert.equal(actionFor({ type: 'copyText', text: 't'.repeat(240001) }), undefined);
  assert.equal(actionFor({ type: 'open', id: {} }), undefined);
});

function fixture(send = success, folders, places = {}) {
  let data;
  const notices = [];
  const account = {
    async current() { return { id: 'account1', access: 'token' }; },
    read() { return this.current(); },
  };
  const window = {
    activeTextEditor: {
      document: { fileName: '/private/path/file.js', getText: () => 'const sample = 7;' },
      selection: { start: { line: 1 }, end: { line: 2, character: 0 } }, selections: [{}],
    },
    showInputBox: async () => 'Changed title',
    showWarningMessage: async (_, __, label) => label,
  };
  const other = new Map();
  const context = { ...places, workspaceState: {
    get: key => key === 'cascadeAi.chatHistory.v2' ? structuredClone(data) : other.get(key),
    update: async (key, value) => { if (key === 'cascadeAi.chatHistory.v2') data = structuredClone(value); else other.set(key, value); },
  } };
  const workspace = { isTrusted: true, ...(folders ? { workspaceFolders: folders } : {}) };
  const settings = { forRequest: async (characters, project) => ({ cascade: { ...(project ? { workspace: true } : {}) } }) };
  const config = {
    context, vscode: { window, workspace }, send, account,
    settings,
    update() {}, push(message) { notices.push(message); },
  };
  return { window, workspace, settings, account, session: chatSession(config), reload: () => chatSession(config), notices, saved: () => data };
}

const ask = question => ({ type: 'send', mode: 'cascade', question });
test('pinned text is confirmed, previewed, removable and never saved with a thread', async () => {
  const requests = [];
  const f = fixture((_, opts) => { requests.push(JSON.parse(opts.body)); return success(); });
  const { handle, state } = f.session;
  await handle({ type: 'attach', kind: 'selection' });
  const pin = state().pins[0];
  assert.equal(pin.name, 'file.js:2–2');
  assert.equal(pin.text, undefined);
  await handle({ type: 'preview', id: pin.id });
  assert.equal(f.notices[0].text, 'const sample = 7;');
  const confirm = f.window.showWarningMessage;
  f.window.showWarningMessage = async () => undefined;
  await handle(ask('cancelled'));
  assert.equal(requests.length, 0);
  assert.equal(state().history.length, 0);
  f.window.showWarningMessage = confirm;
  await handle(ask('What does this mean?'));
  assert.match(requests[0].messages.at(-1).content, /const sample/);
  assert.doesNotMatch(JSON.stringify(f.saved()), /const sample|private\/path|token"/);
  await handle({ type: 'unpin', id: pin.id });
  await handle(ask('What next?'));
  assert.equal(requests[1].messages.length, 4);
  assert.doesNotMatch(JSON.stringify(requests[1]), /const sample/);
  assert.equal(f.reload().state().turns.length, 2);
  assert.deepEqual(f.reload().state().pins, []);
});

test('history survives reload in one workspace, supports rename, open, delete, clear and account change confirmation', async () => {
  const f = fixture();
  const { handle, state } = f.session;
  await handle(ask('First'));
  const { id } = state();
  await handle({ type: 'new' });
  await handle(ask('Second'));
  assert.equal(state().history.length, 2);
  assert.equal(fixture().session.state().history.length, 0);
  await handle({ type: 'rename', id });
  await handle({ type: 'open', id });
  assert.equal(f.reload().state().title, 'Changed title');
  assert.equal(state().turns[0].question, 'First');
  f.account.current = async () => ({ id: 'other', access: 'other' });
  f.window.showWarningMessage = async (_, options) => {
    assert.match(options.detail, /different sign-in/);
    return undefined;
  };
  await handle(ask('Third'));
  assert.equal(state().turns.length, 1);
  f.window.showWarningMessage = async (_, __, label) => label;
  await handle({ type: 'delete', id });
  assert.equal(state().history.length, 1);
  assert.equal(state().turns.length, 0);
  await handle({ type: 'clearHistory' });
  assert.equal(f.reload().state().history.length, 0);
});

test('a stopped stream retains the partial reply, blocks duplicate submissions and permits a new run', async () => {
  let count = 0;
  const f = fixture((_, opts) => {
    if (++count > 1) {
      assert.equal(JSON.parse(opts.body).messages.length, 2);
      return success();
    }
    return response(new ReadableStream({ start(controller) {
      controller.enqueue(new TextEncoder().encode(atWork + delta('Part')));
      opts.signal.addEventListener('abort', () => controller.error(opts.signal.reason));
    } }));
  });
  const { handle, state } = f.session;
  const running = handle(ask('Begin'));
  await handle(ask('Duplicate'));
  for (let i = 0; i < 100 && !f.notices.length; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(f.notices.at(-1)?.answer, 'Part');
  assert.ok(state().running);
  await handle({ type: 'stop' });
  await running;
  assert.equal(count, 1);
  assert.equal(state().turns[0].status, 'stopped');
  assert.equal(state().turns[0].answer, 'Part');
  await handle(ask('Next'));
  assert.equal(state().turns.at(-1).status, 'complete');
});

test('workspace picker excludes private paths, dependency trees, binaries and symlink escapes', async t => {
  for (const name of ['.env', 'src/.env.local', '../private', 'node_modules/a/a.js', 'a/secret.key', 'id_rsa', 'db.sqlite', '.git/config', 'credentials.json']) {
    assert.equal(eligible(name), false, name);
  }
  assert.throws(() => snapshot('one', '\0'), /Binary/);
  assert.throws(() => snapshot('one', 'A'.repeat(400001)), /too large/);
  assert.equal(snapshot('big.js', 'A'.repeat(400000)).text.length, 400000);
  assert.throws(() => addParts([], Array.from({ length: 21 }, (_, i) => snapshot('f' + i, 'x'))), /20 items/);
  assert.throws(() => addParts([], ['a', 'b', 'c'].map(n => snapshot(n, 'x'.repeat(350000)))), /1,000,000/);
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'cascade-files-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const uri = name => ({ scheme: 'file', fsPath: path.join(dir, 'project', name) });
  const root = { uri: uri('') };
  await fs.mkdir(root.uri.fsPath);
  await fs.writeFile(uri('lib.js').fsPath, 'example');
  await fs.writeFile(path.join(dir, 'outside'), 'external');
  let reads = 0;
  const vscode = {
    workspace: {
      isTrusted: true, workspaceFolders: [root], getWorkspaceFolder: () => root,
      asRelativePath: item => path.relative(root.uri.fsPath, item.fsPath),
      fs: { stat: item => fs.stat(item.fsPath) },
      openTextDocument: async () => { reads++; return { getText: () => 'unsaved changes' }; },
      findFiles: async () => [uri('lib.js'), uri('.env'), uri('node_modules/index.js')],
    },
    window: { showQuickPick: async items => items },
  };
  const [outline] = await chooseContext(vscode, 'outline');
  assert.equal(outline.text, 'lib.js');
  assert.equal(reads, 0);
  const [part] = await chooseContext(vscode, 'files');
  assert.equal(part.text, 'unsaved changes');
  if (process.platform !== 'win32') {
    await fs.symlink(path.join(dir, 'outside'), uri('link.js').fsPath);
    vscode.window.activeTextEditor = { document: { uri: uri('link.js') } };
    await assert.rejects(chooseContext(vscode, 'file'), /outside/);
    assert.equal(reads, 1);
  }
  vscode.workspace.isTrusted = false;
  await assert.rejects(chooseContext(vscode, 'files'), /trusted/);
});

test('selection and project filters agree on sensitive file names and compound extensions', async () => {
  const f = fixture();
  const doc = f.window.activeTextEditor.document;
  for (const base of ['.env.production.local', 'Secrets.dev.json', 'credentials.toml', 'ID_ED25519.backup', 'Server.PEM', '.netrc']) {
    doc.fileName = 'C:\\project\\' + base;
    assert.equal(eligible('src/' + base), false);
    await assert.rejects(f.session.handle({ type: 'attach', kind: 'selection' }), /credentials/);
  }
  assert.equal(eligible('src/secretariat.js'), true);
  assert.equal(eligible('src/credentialHelpers.ts'), true);
});
test('the extension opts into activity without mixing agent summaries into answer, history prompts or usage', async () => {
  const f = fixture((_, opts) => {
    assert.equal(opts.headers['X-Cascade-Activity'], '1');
    const parent = { id: 1, role: 'T1', status: 'ACTIVE', phase: 'planning', text: 'untrusted', output: 'untrusted' };
    const worker = { id: 2, role: 'T3', status: 'ACTIVE', phase: 'testing', model: 'demo:tiny', parent: 1 };
    return response(activity(parent) + activity(worker) +
      activity({ ...worker, thinking: true, summaryDelta: 'Checking ' }) +
      activity({ ...worker, thinking: true, summaryDelta: 'two cases.' }) +
      delta('Actual ') + activity({ ...worker, status: 'COMPLETED', summaryDelta: 'untrusted' }) +
      activity({ ...parent, phase: 'writing' }) + delta('reply') + activity({ ...parent, status: 'COMPLETED', phase: 'writing' }) +
      finish + usage + done);
  });
  await f.session.handle(ask('Hello'));
  const [turn] = f.reload().state().turns;
  assert.equal(turn.status, 'complete');
  assert.equal(turn.answer, 'Actual reply');
  assert.equal(turn.tokens, 23);
  assert.equal(turn.info.cost_usd, .0003);
  assert.ok(turn.durationMs >= 0);
  assert.deepEqual(turn.agents[0].steps.map(s => s.phase), ['planning', 'writing']);
  assert.equal(turn.agents[1].parent, 1);
  assert.equal(turn.agents[1].summary, 'Checking two cases.');
  assert.equal(turn.agents[1].thinking, false);
  assert.ok(turn.agents[1].ended >= turn.agents[1].started);
  assert.doesNotMatch(JSON.stringify(f.saved()), /untrusted/);
  const body = chatBody({ ...input, turns: [turn] });
  assert.equal(body.messages.at(-2).content, 'Actual reply');
  assert.doesNotMatch(JSON.stringify(body), /Checking two cases|demo:tiny/);
});

test('activity appears before the first token, cancellation freezes it and later turns are independent', async () => {
  let count = 0;
  const f = fixture((_, opts) => {
    if (count++) return success();
    return response(new ReadableStream({ start(controller) {
      controller.enqueue(new TextEncoder().encode(activity({ id: 1, role: 'T3', status: 'ACTIVE', thinking: true })));
      opts.signal.addEventListener('abort', () => controller.error(opts.signal.reason));
    } }));
  });
  const run = f.session.handle(ask('Start'));
  for (let i = 0; i < 200 && !f.notices.length; i++) await new Promise(resolve => setTimeout(resolve, 10));
  const partial = structuredClone(f.notices[0]);
  await f.session.handle({ type: 'stop' });
  await run;
  assert.equal(partial.answer, '');
  assert.equal(partial.agents[0].thinking, true);
  assert.equal(f.session.state().turns[0].agents[0].status, 'STOPPED');
  await f.session.handle(ask('Follow up'));
  const [stopped, plain] = f.reload().state().turns;
  assert.equal(stopped.agents[0].thinking, false);
  assert.equal(stopped.agents[0].ended, stopped.durationMs);
  assert.equal(plain.agents, undefined);
  assert.equal(plain.answer, 'Yes');
});

test('malformed or excessive activity cannot break an answer and failures do not leave live agents', async () => {
  const { recordActivity, finishActivity } = require('../activity');
  const turn = { startedAt: 1000, status: 'error' };
  const update = { role: 'T2', id: 1, status: 'ACTIVE', thinking: true };
  for (const frame of [null, {}, { ...update, role: 'bad' }, { ...update, id: -1 }, { ...update, id: 61 }, { ...update, status: {} }]) {
    assert.equal(recordActivity(turn, frame, 1050), false);
  }
  assert.equal(turn.agents, undefined);
  for (let i = 0; i < 25; i++) recordActivity(turn, { ...update, phase: i % 2 ? 'working' : 'testing',
    parent: 1, summaryDelta: 'X'.repeat(400) }, 1100 + i);
  finishActivity(turn, 3000);
  assert.equal(turn.agents[0].summary.length, 4000);
  assert.equal(turn.agents[0].steps.length, 12);
  assert.equal(turn.agents[0].parent, undefined);
  assert.equal(turn.agents[0].status, 'INTERRUPTED');
  assert.equal(turn.agents[0].ended, 2000);
});
test('legacy streams cannot put leading reasoning tags into the chat, clipboard or future prompts', async () => {
  const chunks = [];
  const blocks = [' <th', 'ink>hidden', ' data</th', 'ink>', '\n<reason', 'ing>also hidden</reasoning>\n', 'Keep ', '`<think>`'];
  const result = await streamChat(input, 'test', signal, text => chunks.push(text),
    () => response(blocks.map(delta).join('') + finish + done));
  assert.deepEqual(chunks, ['Keep `<think>`']);
  assert.equal(result.answer, 'Keep `<think>`');
});

test('thinking that only shows by its closing tag is not kept, and such a tag in an answer is', async () => {
  const read = async (text, first = '') => {
    const chunks = [];
    const { answer } = await streamChat(input, 'test', signal, t => chunks.push(t), () => response(first + delta(text) + finish + done));
    assert.equal(chunks.at(-1), answer);
    return answer;
  };
  assert.equal(await read('hidden\n</think>\n\nYes'), 'Yes');
  for (const text of ['Use </think> to end a block.', '`</think>`\nis the tag', 'Write <think> and then\n</think>\nlast.']) assert.equal(await read(text), text);
  // From a server that sets thinking apart itself, all of it is the answer.
  const text = 'It ends with\n</think>\non a line of its own.';
  assert.equal(await read(text, atWork), text);
});

test('nothing of an unfinished reply is shown or kept from a server that may have thinking in it', async () => {
  for (const stop of [true, false]) {
    let stream;
    const f = fixture((_, opts) => {
      opts.signal.addEventListener('abort', () => stream.error(opts.signal.reason));
      return response(new ReadableStream({ start(c) { stream = c; } }));
    });
    const run = f.session.handle(ask('Hello'));
    while (!stream) await new Promise(setImmediate);
    stream.enqueue(new TextEncoder().encode(delta('deliberation\n</think>\nFinal') + delta(' answer')));
    await new Promise(resolve => setTimeout(resolve, 100));
    if (stop) await f.session.handle({ type: 'stop' }); else stream.close();
    await run;
    const [turn] = f.reload().state().turns;
    assert.equal(turn.status, stop ? 'stopped' : 'error');
    assert.equal(turn.answer, '');
    assert.doesNotMatch(JSON.stringify([f.saved(), f.notices]), /deliberation/);
  }
});

test('a chat is sent with the sign-in of the moment after its question', async () => {
  const sent = [];
  const f = fixture((_, opts) => { sent.push(opts.headers.Authorization); return success(); });
  await f.session.handle({ type: 'attach', kind: 'selection' });
  let id = 'account1', access = 'old';
  f.account.current = async () => ({ id, access });
  f.window.showWarningMessage = async (_, __, label) => { access = 'renewed'; return label; };
  await f.session.handle(ask('Explain'));
  assert.deepEqual(sent, ['Bearer renewed']);
  f.window.showWarningMessage = async (_, __, label) => { id = 'account2'; return label; };
  await assert.rejects(f.session.handle(ask('Again')), /account changed/);
  assert.equal(sent.length, 1);
});

test('the agents read the project once the user has allowed it, and the reply says what', async t => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'cascade-chat-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(path.join(root, 'cart.js'), 'const total = 41;');
  const folders = [{ name: 'shop', uri: { scheme: 'file', fsPath: root } }];
  const bodies = [], answers = [];
  let stream;
  const tell = text => stream.enqueue(new TextEncoder().encode(text));
  const ws = workspace => tell(frame({ choices: [{ delta: {}, finish_reason: null }], cascade: { workspace } }));
  const f = fixture(async (url, opts) => {
    if (url.endsWith('/v1/chat/completions')) {
      bodies.push(JSON.parse(opts.body));
      if (!bodies.at(-1).cascade.workspace) return response(atWork + delta('No project') + finish + done);
      const body = new ReadableStream({ start(c) { stream = c; } });
      setTimeout(() => { tell(atWork); ws({ key: 'k', open: true }); });
      return response(body);
    }
    const sent = JSON.parse(opts.body).frame;
    answers.push(sent);
    if (sent.t === 'ready') ws({ key: 'k', frame: JSON.stringify({ v: 1, t: 'call', id: '1', tool: 'file_read', input: { path: 'cart.js' } }) });
    else { ws({ key: 'k', closed: true }); tell(delta('It is 41.') + finish + usage + done); stream.close(); }
    return new Response(null, { status: 204 });
  }, folders);
  const asked = [];
  let answer = 'Allow';
  f.window.showWarningMessage = async (message, _, ...buttons) => { asked.push(message); return answer && buttons[0] && answer; };

  assert.equal(f.session.state('account1').project, 'ask');
  answer = undefined;
  await f.session.handle(ask('What is the total?'));
  assert.equal(bodies.length, 0, 'closing the question sends nothing');
  answer = 'Allow';
  await f.session.handle(ask('What is the total?'));
  assert.equal(answers[1].output, '1\tconst total = 41;');
  const [turn] = f.session.state('account1').turns;
  assert.equal(turn.answer, 'It is 41.');
  assert.deepEqual(turn.looked, ['cart.js']);
  assert.match(bodies[0].messages[0].content, /the project that is open can be read/);
  assert.doesNotMatch(JSON.stringify(f.saved()), /const total/, 'what was read is not kept');

  // Fast has no tools. It is neither asked about nor told of the project.
  await f.session.handle({ ...ask('Quick one'), mode: 'cascade-fast' });
  assert.equal(bodies[1].cascade.workspace, undefined);
  assert.match(bodies[1].messages[0].content, /Never claim you edited files, inspected a project/);
  // The button turns it off, and back on only with the question.
  await f.session.handle({ type: 'project' });
  assert.equal(f.session.state('account1').project, 'off');
  await f.session.handle(ask('Without it'));
  assert.equal(bodies[2].cascade.workspace, undefined);
  assert.equal(asked.length, 2);
  await f.session.handle({ type: 'project' });
  assert.equal(asked.length, 3);
  assert.equal(f.session.state('account1').project, 'on');
  // Another folder is another project.
  f.workspace.workspaceFolders = [...folders, { name: 'more', uri: { scheme: 'file', fsPath: tmpdir() } }];
  assert.equal(f.session.state('account1').project, 'ask');
});

test('the project that is read is the one that was agreed to, whatever is opened meanwhile', async t => {
  const make = async words => {
    const root = await fs.mkdtemp(path.join(tmpdir(), 'cascade-chat-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    await fs.writeFile(path.join(root, 'a.txt'), words);
    return { name: words, uri: { scheme: 'file', fsPath: root } };
  };
  const [first, second] = [await make('agreed'), await make('other')];
  const answers = [];
  let stream;
  const tell = text => stream.enqueue(new TextEncoder().encode(text));
  const ws = workspace => tell(frame({ choices: [{ delta: {}, finish_reason: null }], cascade: { workspace } }));
  const f = fixture(async (url, opts) => {
    if (url.endsWith('/v1/chat/completions')) {
      setTimeout(() => { tell(atWork); ws({ key: 'k', open: true }); });
      return response(new ReadableStream({ start(c) { stream = c; } }));
    }
    const sent = JSON.parse(opts.body).frame;
    answers.push(sent);
    if (sent.t === 'ready') ws({ key: 'k', frame: JSON.stringify({ v: 1, t: 'call', id: '1', tool: 'file_read', input: { path: 'a.txt' } }) });
    else { tell(delta('Done') + finish + usage + done); stream.close(); }
    return new Response(null, { status: 204 });
  }, [first]);
  f.window.showWarningMessage = async (_, __, label) => label;
  // Another folder is opened while the provider keys are read.
  f.settings.forRequest = async () => { f.workspace.workspaceFolders = [second]; return { cascade: { workspace: true } }; };
  await f.session.handle(ask('What is in it?'));
  assert.equal(answers[0].label, 'agreed');
  assert.equal(answers[1].output, '1\tagreed');
});

test('a frame that asks for the project is nothing to a run that may not read it', async () => {
  const urls = [];
  const f = fixture(async url => {
    urls.push(url);
    return response(atWork + frame({ choices: [{ delta: {}, finish_reason: null }], cascade: { workspace: { key: 'k', open: true } } }) + delta('Yes') + finish + usage + done);
  });
  await f.session.handle(ask('Hello'));
  assert.deepEqual(urls, ['https://cascadeai.in/v1/chat/completions']);
  assert.equal(f.session.state('account1').turns[0].answer, 'Yes');
  await assert.rejects(streamChat(input, 'key', signal, () => {}, () => response(
    frame({ error: { message: 'x', code: 'workspace_unavailable' } }) + done)), /could not read your project/);
});

test('a lasting wish is offered to be kept, and is known from then on', async t => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'cascade-chat-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const bodies = [];
  const f = fixture((_, opts) => { bodies.push(JSON.parse(opts.body)); return success(); }, undefined, { globalStorageUri: { scheme: 'file', fsPath: path.join(root, 'global') } });
  const asked = [];
  let pick = 0;
  f.window.showQuickPick = async (items, options) => { asked.push(options.title); return items[pick]; };
  await f.session.handle(ask('From now on, answer in German. How are you?'));
  const [turn] = f.session.state('account1').turns;
  assert.equal(turn.keep, 'From now on, answer in German.');
  assert.equal(asked.length, 0, 'nothing is kept by itself');
  pick = 9;
  await f.session.handle({ type: 'keep', id: turn.id });
  assert.ok(f.session.state('account1').turns[0].keep, 'still offered after the question was closed');
  pick = 0;
  await f.session.handle({ type: 'keep', id: turn.id });
  assert.equal(f.session.state('account1').turns[0].keep, undefined);
  await f.session.handle({ type: 'keep', id: turn.id });
  assert.equal(asked.length, 2);

  await f.session.handle({ ...ask('And now?'), mode: 'cascade-fast' });
  assert.match(bodies[1].messages[1].content, /- From now on, answer in German\./);
  assert.deepEqual(f.session.state('account1').turns[1].notes, ['All my projects']);
  // Written in the chat, a note is no message: nothing is sent.
  await f.session.handle(ask('/remember Use tabs'));
  assert.equal(bodies.length, 2);
  assert.match(asked[2], /Use tabs/);
  assert.equal(f.session.state('account1').turns.length, 2);
  assert.match(await fs.readFile(path.join(root, 'global/memory.md'), 'utf8'), /answer in German\.\n- Use tabs\n$/);
  pick = 9;
  await f.session.handle(ask('/remember'));
  assert.match(asked[3], /Memory/);

  // Whoever is asked before something is sent reads that the notes go along.
  const details = [];
  f.window.showWarningMessage = async (_, options, label) => { details.push(options.detail); return label; };
  await f.session.handle({ type: 'attach', kind: 'selection' });
  await f.session.handle(ask('What does it do?'));
  assert.match(details[0], /file\.js[^]*With your notes: All my projects/);
  await f.session.handle(ask('Never use semicolons.'));
  const last = f.session.state('account1').turns.at(-1);
  assert.ok(last.keep);
  await f.session.handle({ type: 'dismiss', id: last.id });
  assert.equal(f.session.state('account1').turns.at(-1).keep, undefined);
  assert.doesNotMatch(await fs.readFile(path.join(root, 'global/memory.md'), 'utf8'), /semicolons/);
});
