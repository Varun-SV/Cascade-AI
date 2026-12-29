'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { memory, worthKeeping } = require('../memory');
const { chatBody } = require('../stream');
const { requestBody } = require('../cascade');

const key = 'sk-ant-' + 'a1B2'.repeat(8);
const uri = fsPath => ({ scheme: 'file', fsPath });

function setup(t, { config = {}, folders = 1 } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), 'cascade-memory-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = path.join(root, 'shop');
  fs.mkdirSync(project);
  const typed = [], opened = [], picks = [], inputs = [], shown = [];
  const workspace = {
    workspaceFolders: folders ? [{ name: 'shop', uri: uri(project) }] : undefined, textDocuments: [],
    getConfiguration: () => ({ get: name => config[name] }), openTextDocument: async at => ({ ...at, getText: () => '', positionAt: () => 0 }),
  };
  const window = {
    showTextDocument: async at => { opened.push((at.scheme === 'untitled' ? 'new ' : '') + at.fsPath); return { edit: async change => change({ insert: (_, text) => typed.push(text) }) }; }, showInputBox: async () => inputs.shift(),
    showQuickPick: async items => { shown.push(items); const want = picks.shift(); return want && items.find(want); },
  };
  const notes = memory({ globalStorageUri: uri(path.join(root, 'global')), storageUri: folders ? uri(path.join(root, 'local')) : undefined }, { window, workspace, Uri: { file: at => ({ ...uri(at), with: more => ({ ...uri(at), ...more }) }) } });
  return { agreed: folders ? [{ name: 'shop', path: project, real: project }] : undefined, root, project, notes, workspace, typed, opened, picks, inputs, shown, config };
}
const pick = label => item => item.label.includes(label);

test('notes are kept where the user says, as files that can be opened, and go along with a message', async t => {
  const s = setup(t);
  assert.deepEqual(await s.notes.gather(s.agreed), { text: '', from: [], project: false });
  s.picks.push(pick('All my projects'), pick('only for me'), pick('for everyone'), pick('for everyone'), undefined);
  assert.ok(await s.notes.keep('Answer in German'));
  assert.ok(await s.notes.keep('Never touch\nthe old API'));
  assert.ok(await s.notes.keep('Use tabs'));
  assert.ok(await s.notes.keep('Use tabs'), 'the same again is no second line');
  assert.equal(await s.notes.keep('Forget it'), false, 'closing the question keeps nothing');
  const md = fs.readFileSync(path.join(s.project, 'CASCADE.md'), 'utf8');
  assert.equal(md.match(/- Use tabs/g).length, 1);
  assert.ok(!md.includes('German') && !md.includes('old API'), 'what is for one person is not in the project');
  const { text, from, project } = await s.notes.gather(s.agreed);
  assert.deepEqual(from, ['All my projects', 'CASCADE.md', 'This project, only for me']);
  assert.equal(project, true);
  assert.equal((await s.notes.gather()).project, false);
  assert.match(text, /For every project of this user\n- Answer in German[^]*CASCADE\.md of the project[^]*- Use tabs[^]*alone\n- Never touch the old API$/);
  assert.doesNotMatch(text, /Change or delete what you like/, 'the words of an empty file are no note');
  assert.deepEqual((await s.notes.gather()).from, ['All my projects', 'This project, only for me'], 'no file of a project that may not be read');
  s.config.memory = false;
  assert.deepEqual(await s.notes.gather(s.agreed), { text: '', from: [], project: false });
  // Both ways to ask carry them, after Cascade's own words and before the message.
  const body = chatBody({ mode: 'cascade', question: 'Hi', turns: [], context: [], notes: text });
  assert.deepEqual(body.messages.map(m => m.role), ['system', 'system', 'user']);
  assert.equal(body.messages[1].content, text);
  assert.equal(requestBody({ code: 'x', language: 'js', mode: 'cascade', notes: text }).messages[1].content, text);
  assert.equal(requestBody({ code: 'x', language: 'js', mode: 'cascade' }).messages.length, 2);
});

test('the menu shows what there is and opens it, and an own CASCADE.md stays as it is', async t => {
  const s = setup(t);
  const file = path.join(s.project, 'CASCADE.md');
  fs.writeFileSync(file, '# Rules\r\n\r\nWe use tabs.\r\n\r\n## Tests\r\n\r\n* node:test');
  s.picks.push(pick('CASCADE.md'), pick('All my projects'), pick('Add a note'), pick('for everyone'));
  await s.notes.manage();
  assert.deepEqual(s.shown[0].map(i => [i.label, i.description]), [['$(note) All my projects', 'empty'], ['$(note) This project, only for me', 'empty'], ['$(note) CASCADE.md', '4 lines'], ['$(add) Add a note…', undefined]]);
  await s.notes.manage();
  assert.deepEqual(s.opened, [file, path.join(s.root, 'global/memory.md')]);
  assert.match(fs.readFileSync(s.opened[1], 'utf8'), /Change or delete/);
  s.inputs.push('Ship on Fridays');
  await s.notes.manage();
  assert.equal(fs.readFileSync(file, 'utf8'), '# Rules\r\n\r\nWe use tabs.\r\n\r\n## Tests\r\n\r\n* node:test\r\n- Ship on Fridays\r\n');
  // Only added to: what is no valid text stays as it is.
  const bytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('Caf'), Buffer.from([0xe9]), Buffer.from('\n')]);
  fs.writeFileSync(file, bytes);
  s.picks.push(pick('for everyone'));
  await s.notes.keep('Use tabs');
  assert.deepEqual(fs.readFileSync(file), Buffer.concat([bytes, Buffer.from('\n- Use tabs\n')]));
});

test('a file goes along as it stands there, comments too', async t => {
  const s = setup(t);
  fs.writeFileSync(path.join(s.project, 'CASCADE.md'), 'One <!-- two --> three <!-- four');
  assert.match((await s.notes.gather(s.agreed)).text, /One <!-- two --> three <!-- four$/);
});

test('keys, links and what is not saved are taken care of', async t => {
  const s = setup(t);
  const file = path.join(s.project, 'CASCADE.md');
  fs.writeFileSync(path.join(s.root, 'outside.txt'), 'private words');
  fs.symlinkSync(path.join(s.root, 'outside.txt'), file);
  assert.equal((await s.notes.gather(s.agreed)).text, '', 'a link in its place could lead anywhere');
  s.picks.push(pick('for everyone'), pick('for everyone'), pick('for everyone'));
  await assert.rejects(s.notes.keep('Use tabs'), /is a link/);
  s.picks.push(undefined);
  await s.notes.manage();
  assert.deepEqual([s.shown.at(-1)[2].description, s.shown.at(-1)[2].detail], ['not used', 'CASCADE.md leads out of the project, so it is not shown.']);
  assert.equal(fs.readFileSync(path.join(s.root, 'outside.txt'), 'utf8'), 'private words');
  fs.rmSync(file);
  await assert.rejects(s.notes.keep('The key is ' + key), /apparent key/);
  assert.ok(!fs.existsSync(file));
  fs.writeFileSync(file, 'Key: ' + key + '\n' + 'long '.repeat(3000));
  const { text, from } = await s.notes.gather(s.agreed);
  assert.ok(!text.includes(key) && text.length < 9200);
  assert.deepEqual(from, ['CASCADE.md (only its first 8,000 characters)']);
  s.workspace.textDocuments = [{ uri: uri(file), isDirty: true, getText: () => 'As typed' }];
  assert.match((await s.notes.gather(s.agreed)).text, /As typed$/);
  s.picks.push(pick('for everyone'));
  await assert.rejects(s.notes.keep('Use tabs'), /not saved/);
});

test('only the CASCADE.md of the folders that were agreed to goes along', async t => {
  const s = setup(t);
  fs.writeFileSync(path.join(s.project, 'CASCADE.md'), 'agreed words');
  fs.mkdirSync(path.join(s.root, 'other'));
  fs.writeFileSync(path.join(s.root, 'other/CASCADE.md'), 'other words');
  s.workspace.workspaceFolders = [{ name: 'other', uri: uri(path.join(s.root, 'other')) }];
  assert.match((await s.notes.gather(s.agreed)).text, /agreed words$/);
  assert.deepEqual((await s.notes.gather([...s.agreed, { name: 'other', path: path.join(s.root, 'other') }])).from, ['shop/CASCADE.md', 'other/CASCADE.md']);
});

test('a note is added only to a file by itself, and nothing waits for what is none', { skip: process.platform === 'win32', timeout: 5000 }, async t => {
  const s = setup(t);
  const file = path.join(s.project, 'CASCADE.md'), other = path.join(s.root, 'other.md');
  const keep = async (where = 'for everyone') => { s.picks.push(pick(where)); return s.notes.keep('Use tabs'); };
  // A second name for a file outside the project.
  fs.writeFileSync(other, 'other words\n');
  fs.linkSync(other, file);
  await assert.rejects(keep(), /no plain file/);
  assert.equal(fs.readFileSync(other, 'utf8'), 'other words\n');
  fs.rmSync(file);
  // A pipe, and a link to one: reading either would wait for ever.
  const pipe = path.join(s.root, 'pipe');
  execFileSync('mkfifo', [pipe, file]);
  await assert.rejects(keep(), /no plain file/);
  assert.deepEqual((await s.notes.gather(s.agreed)).from, []);
  fs.rmSync(file);
  fs.symlinkSync(pipe, file);
  await assert.rejects(keep(), /no plain file/);
  fs.rmSync(file);
  fs.mkdirSync(file);
  await assert.rejects(keep(), /no plain file/);
  fs.rmdirSync(file);
  // The same for the notes on this computer.
  fs.mkdirSync(path.join(s.root, 'global'));
  fs.linkSync(other, path.join(s.root, 'global/memory.md'));
  await assert.rejects(keep('All my projects'), /no plain file/);
  assert.equal(fs.readFileSync(other, 'utf8'), 'other words\n');
  // And as it should be.
  assert.ok(await keep());
  assert.match(fs.readFileSync(file, 'utf8'), /- Use tabs\n$/);
});

test('a file that is swapped between the look and the opening is not written to', { skip: process.platform === 'win32' }, async t => {
  const s = setup(t);
  const file = path.join(s.project, 'CASCADE.md'), other = path.join(s.root, 'other.md');
  fs.writeFileSync(file, 'own words\n');
  fs.writeFileSync(other, 'other words\n');
  const { open } = fs.promises;
  t.after(() => { fs.promises.open = open; });
  fs.promises.open = async (at, ...rest) => { if (at === file) { fs.rmSync(file); fs.renameSync(other, file); } return open(at, ...rest); };
  s.picks.push(pick('for everyone'));
  await assert.rejects(s.notes.keep('Use tabs'), /no plain file, or its folder has changed/);
  assert.equal(fs.readFileSync(file, 'utf8'), 'other words\n');
});

test('a project that was replaced by a link brings no CASCADE.md of another place', async t => {
  const s = setup(t);
  fs.writeFileSync(path.join(s.project, 'CASCADE.md'), 'own words');
  fs.mkdirSync(path.join(s.root, 'other'));
  fs.writeFileSync(path.join(s.root, 'other/CASCADE.md'), 'other words');
  const agreed = [{ ...s.agreed[0], real: s.project }];
  assert.match((await s.notes.gather(agreed)).text, /own words$/);
  fs.renameSync(s.project, s.project + '-moved');
  fs.symlinkSync(path.join(s.root, 'other'), s.project);
  assert.deepEqual(await s.notes.gather(agreed), { text: '', from: [], project: false });
});

test('a CASCADE.md that is ignored stays out like any other file, and it is said', async t => {
  const s = setup(t);
  fs.writeFileSync(path.join(s.project, 'CASCADE.md'), 'own words');
  fs.writeFileSync(path.join(s.project, '.gitignore'), 'CASCADE.md\n');
  assert.deepEqual(await s.notes.gather(s.agreed), { text: '', from: [], project: false });
  s.picks.push(undefined);
  await s.notes.manage();
  assert.equal(s.shown[0][2].description, 'not used');
  assert.match(s.shown[0][2].detail, /ignored by the project/);
});

test('opening a CASCADE.md that is not there yet makes none, and with several folders one says which', async t => {
  const s = setup(t);
  s.picks.push(pick('CASCADE.md'));
  await s.notes.manage();
  assert.deepEqual(s.opened, ['new ' + path.join(s.project, 'CASCADE.md')]);
  assert.match(s.typed[0], /^# Cascade Project Instructions/);
  assert.deepEqual(fs.readdirSync(s.project), []);
  fs.mkdirSync(path.join(s.root, 'other'));
  s.workspace.workspaceFolders.push({ name: 'other', uri: uri(path.join(s.root, 'other')) });
  s.picks.push(item => item.description === 'other');
  await s.notes.keep('Use tabs');
  assert.match(fs.readFileSync(path.join(s.root, 'other/CASCADE.md'), 'utf8'), /- Use tabs\n$/);
  assert.deepEqual(fs.readdirSync(s.project), []);
  s.config.memory = false;
  await assert.rejects(s.notes.keep('Use spaces'), /turned off/);
});

test('without a folder there is only what holds everywhere', async t => {
  const s = setup(t, { folders: 0 });
  s.picks.push(pick('All my projects'));
  await s.notes.keep('Answer briefly');
  assert.deepEqual(s.shown[0].map(i => i.label), ['All my projects']);
  assert.deepEqual((await s.notes.gather(s.agreed)).from, ['All my projects']);
});

test('only a plain wish for something lasting is offered to be kept', () => {
  for (const [message, note] of [
    ['Always use tabs in this project. Now fix the bug.', 'Always use tabs in this project.'], ['Please remember that we deploy on Fridays.', 'We deploy on Fridays.'],
    ['Fix it. And from now on, write tests first!', 'From now on, write tests first!'], ['never use semicolons', 'Never use semicolons'],
  ]) assert.equal(worthKeeping(message), note);
  for (const message of ['How do I always win?', 'Why does it never stop?', 'Never mind', 'Do you remember when we met?', 'This always fails when empty.', 'Remember me',
    'Always use this key: ' + key, '```\nAlways do this instead\n```', 'Fix the bug in cart.js']) assert.equal(worthKeeping(message), undefined, message);
});
