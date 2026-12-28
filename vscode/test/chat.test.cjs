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
    const bytes = new TextEncoder().encode(': ready\r\n\r\n' + delta('One ') + delta('🍉') + finish + usage + done);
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
  }, { status: 400 })), /Save keys from this browser/);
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
  assert.equal(actionFor({ ...valid, question: 'a'.repeat(12001) }), undefined);
  assert.equal(actionFor({ type: 'attach', kind: 'terminal' }), undefined);
  assert.equal(actionFor({ type: 'copyText', text: 't'.repeat(240001) }), undefined);
  assert.equal(actionFor({ type: 'open', id: {} }), undefined);
});

function fixture(send = success) {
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
  const context = { workspaceState: {
    get: () => structuredClone(data),
    update: async (_, value) => { data = structuredClone(value); },
  } };
  const config = {
    context, vscode: { window, workspace: { isTrusted: true } }, send, account,
    update() {}, push(message) { notices.push(message); },
  };
  return { window, account, session: chatSession(config), reload: () => chatSession(config), notices, saved: () => data };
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
      controller.enqueue(new TextEncoder().encode(delta('Part')));
      opts.signal.addEventListener('abort', () => controller.error(opts.signal.reason));
    } }));
  });
  const { handle, state } = f.session;
  const running = handle(ask('Begin'));
  await handle(ask('Duplicate'));
  for (let i = 0; i < 100 && !f.notices.length; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(f.notices[0]?.answer, 'Part');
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
  assert.throws(() => snapshot('one', 'A'.repeat(24001)), /too large/);
  assert.throws(() => addParts([], Array.from({ length: 7 }, (_, i) => snapshot('f' + i, 'x'))), /six/);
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
