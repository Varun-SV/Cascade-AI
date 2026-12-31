'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { pageHtml, sitePreview } = require('../preview');

const uri = (path, scheme = 'mem') => ({ scheme, fsPath: path, path, toString: () => scheme + '://' + path });
/** A project with these files, open in VS Code. */
function host(files, { active, dirty = {} } = {}) {
  const folder = { uri: uri('/p') };
  const posted = [], opened = [], asked = [], watchers = {}, panels = [];
  const on = name => fn => { watchers[name] = fn; return { dispose: () => { delete watchers[name]; } }; };
  const vscode = {
    FileType: { File: 1, Directory: 2, SymbolicLink: 64 },
    ViewColumn: { Beside: -2 },
    RelativePattern: class { constructor(base, pattern) { Object.assign(this, { base, pattern }); } },
    Uri: { joinPath: (base, ...parts) => uri(base.scheme === 'file' ? path.join(base.path, ...parts) : [base.path, ...parts].join('/'), base.scheme), parse: u => u },
    env: { openExternal: async u => { opened.push(u); } },
    window: {
      activeTextEditor: active && { document: { uri: uri('/p/' + active) } },
      createWebviewPanel: () => {
        const panel = { reveal: () => { panel.shown = (panel.shown || 0) + 1; }, dispose: () => panel.gone(), onDidDispose: fn => { panel.gone = fn; },
          webview: { cspSource: 'https://media.test', asWebviewUri: u => 'https://media.test' + u.path, onDidReceiveMessage: on('message'), postMessage: async m => { posted.push(m); return true; } } };
        panels.push(panel);
        return panel;
      },
    },
    workspace: {
      workspaceFolders: [folder],
      textDocuments: Object.entries(dirty).map(([path, text]) => ({ isDirty: true, uri: uri('/p/' + path), getText: () => text })),
      getWorkspaceFolder: u => u.path.startsWith('/p/') ? folder : undefined,
      asRelativePath: u => u.path.replace('/p/', ''),
      findFiles: async () => Object.keys(files).map(path => uri('/p/' + path)),
      fs: { stat: async u => { const text = files[u.path.slice(3)]; if (text === null) throw new Error('gone'); return { type: 1, size: text.length }; }, readFile: async u => Buffer.from(files[u.path.slice(3)]) },
      createFileSystemWatcher: () => ({ onDidChange: on('change'), onDidCreate: on('create'), onDidDelete: on('delete'), dispose() {} }),
      onDidChangeTextDocument: on('type'),
    },
  };
  const preview = sitePreview({ extensionUri: uri('/ext') }, vscode, { ask: async text => { asked.push(text); } });
  const say = async message => { await watchers.message(message); return posted.at(-1); };
  return { asked, opened, panels, posted, preview, say, watchers, vscode };
}

test('the panel gets the files of the site, as they are in the editor, and no other', async () => {
  const h = host({ 'index.html': '<p>', 'a.css': 'saved', '.env': 'KEY=1', 'x/.git/a.json': '', 'gone.js': null }, { active: 'index.html', dirty: { 'a.css': 'typed' } });
  await h.preview.show();
  assert.match(h.panels[0].webview.html, /data-start="index\.html"/);
  // Nothing is given out that was not listed first.
  assert.match((await h.say({ type: 'read', id: 1, path: 'a.css' })).error, /no such file/);
  assert.deepEqual((await h.say({ type: 'files', id: 2 })).value, [{ path: 'index.html', size: 3 }, { path: 'a.css', size: 5 }]);
  assert.equal(Buffer.from((await h.say({ type: 'read', id: 3, path: 'a.css' })).value).toString(), 'typed');
  assert.equal(Buffer.from((await h.say({ type: 'read', id: 4, path: 'index.html' })).value).toString(), '<p>');
  for (const path of ['.env', '../x', '/etc/passwd', null, 'x/.git/a.json']) assert.match((await h.say({ type: 'read', id: 5, path })).error, /no such file/, String(path));
});

test('the preview budgets for the UTF-8 bytes of unsaved edits instead of the disk versions', async () => {
  const dirty = { 'data.json': '["café"]', 'app.js': 'show("🌷")' };
  const h = host({ 'data.json': ' '.repeat(2 * 1024 * 1024) + '[]', 'app.js': '' }, { dirty });
  await h.preview.show();
  const files = (await h.say({ type: 'files', id: 1 })).value;
  for (const { path, size } of files) {
    const bytes = (await h.say({ type: 'read', id: 2, path })).value;
    assert.equal(size, Buffer.byteLength(dirty[path]));
    assert.equal(size, bytes.byteLength);
  }
  assert.equal(files.length, 2);
});

test('requests identify the previewed project when two roots have the same name and page', async t => {
  const base = await fs.mkdtemp(path.join(tmpdir(), 'cascade-preview-'));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const folders = ['client', 'admin'].map(name => ({ name: 'web', uri: uri(path.join(base, name), 'file') }));
  const page = folder => uri(path.join(folder.uri.fsPath, 'index.html'), 'file');
  for (const folder of folders) {
    await fs.mkdir(folder.uri.fsPath);
    await fs.writeFile(page(folder).fsPath, 'Hello');
  }
  const h = host({});
  const w = h.vscode.workspace;
  w.workspaceFolders = folders;
  w.getWorkspaceFolder = u => folders.find(f => path.dirname(u.fsPath) === f.uri.fsPath);
  w.asRelativePath = u => path.basename(u.fsPath);
  w.findFiles = async pattern => [page(pattern.base)];
  await h.preview.show(page(folders[1]));
  assert.deepEqual((await h.say({ type: 'files', id: 1 })).value, [{ path: 'index.html', size: 5 }]);
  await h.say({ type: 'ask', page: 'index.html', text: 'In index.html, change this part (h1): ' });
  await h.say({ type: 'ask', page: 'index.html', text: 'index.html has these errors, please fix them:\n- fault' });
  assert.deepEqual(h.asked, ['In web 2/index.html, change this part (h1): ', 'web 2/index.html has these errors, please fix them:\n- fault']);
});

test('an HTML editor outside the workspace never opens or reveals an unrelated project', async () => {
  const h = host({ 'index.html': '<p>First project</p>' });
  const outside = uri('/other/landing.html');
  h.vscode.window.activeTextEditor = { document: { uri: outside } };
  await assert.rejects(h.preview.show(), /Open the folder/);
  assert.equal(h.panels.length, 0);
  await h.preview.show(uri('/p/index.html'));
  await assert.rejects(h.preview.show(outside), /Open the folder/);
  assert.equal(h.panels[0].shown, undefined);
  assert.deepEqual(h.posted, []);
});

test('the search and live watcher both include captions, models and WebAssembly files', async () => {
  const names = ['index.html', 'clip.vtt', 'scene.glb', 'mesh.gltf', 'buffer.bin', 'engine.wasm'];
  const h = host(Object.fromEntries(names.map(name => [name, 'x'])));
  const w = h.vscode.workspace;
  const watch = w.createFileSystemWatcher;
  let watched;
  w.createFileSystemWatcher = glob => { watched = glob.pattern; return watch(glob); };
  w.findFiles = async glob => names.filter(name => path.posix.matchesGlob(name, glob.pattern)).map(name => uri('/p/' + name));
  await h.preview.show();
  assert.deepEqual((await h.say({ type: 'files', id: 1 })).value.map(f => f.path), names);
  for (const name of names) assert.ok(path.posix.matchesGlob(name, watched), name);
});

test('local files stay in the opened project, including after a file or an ancestor becomes a link', async t => {
  const base = await fs.mkdtemp(path.join(tmpdir(), 'cascade-preview-'));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const local = name => uri(path.join(base, name), 'file');
  const root = { uri: local('project') };
  await fs.mkdir(local('project/dir').fsPath, { recursive: true });
  await fs.writeFile(local('project/index.html').fsPath, 'OK');
  await fs.writeFile(local('project/dir/style.css').fsPath, 'css');
  await fs.writeFile(local('style.css').fsPath, 'outside');
  await fs.symlink(local('style.css').fsPath, local('project/linked.css').fsPath);
  await fs.symlink(base, local('project/linked').fsPath, 'dir');
  const h = host({});
  const w = h.vscode.workspace;
  w.workspaceFolders = [root];
  w.getWorkspaceFolder = u => u.fsPath.startsWith(root.uri.fsPath + path.sep) ? root : undefined;
  w.asRelativePath = u => path.relative(root.uri.fsPath, u.fsPath).split(path.sep).join('/');
  w.findFiles = async () => ['index.html', 'dir/style.css', 'linked.css', 'linked/style.css'].map(name => local('project/' + name));
  w.fs = { stat: u => fs.stat(u.fsPath), readFile: u => fs.readFile(u.fsPath) };
  await h.preview.show();
  assert.deepEqual((await h.say({ type: 'files', id: 1 })).value, [{ path: 'index.html', size: 2 }, { path: 'dir/style.css', size: 3 }]);
  assert.equal(Buffer.from((await h.say({ type: 'read', id: 2, path: 'index.html' })).value).toString(), 'OK');
  await fs.rename(local('project/dir').fsPath, local('project/old').fsPath);
  await fs.symlink(base, local('project/dir').fsPath, 'dir');
  await fs.rename(local('project/index.html').fsPath, local('project/old.html').fsPath);
  await fs.symlink(local('style.css').fsPath, local('project/index.html').fsPath);
  w.textDocuments = [{ isDirty: true, uri: local('project/index.html'), getText: () => 'opened through the link' }];
  for (const path of ['dir/style.css', 'index.html']) assert.match((await h.say({ type: 'read', id: 3, path })).error, /no such file/);
});

test('virtual providers must still report an ordinary file in this folder and no linked ancestor', async () => {
  const h = host({});
  const w = h.vscode.workspace;
  w.asRelativePath = u => u.path.slice(3);
  w.findFiles = async () => ['/p/sub/index.html', '/q/other.html', '/p/link.js', '/p/link/data.js', '/p/vendor/code.js'].map(p => uri(p));
  let moved = false;
  w.fs.stat = async u => ({ size: 1, type: ({ '/p/sub': moved ? 66 : 2, '/p/link': 66, '/p/link.js': 65 })[u.path] ?? 1 });
  w.fs.readFile = async () => Buffer.from('a');
  await h.preview.show();
  assert.deepEqual((await h.say({ type: 'files', id: 1 })).value, [{ path: 'sub/index.html', size: 1 }]);
  assert.equal(Buffer.from((await h.say({ type: 'read', id: 2, path: 'sub/index.html' })).value).toString(), 'a');
  moved = true;
  assert.match((await h.say({ type: 'read', id: 3, path: 'sub/index.html' })).error, /no such file/);
});

test('a project switch drops late lists and reads and starts with no listed names', async () => {
  const h = host({ 'index.html': 'first' });
  const w = h.vscode.workspace;
  const other = { uri: uri('/q') };
  w.getWorkspaceFolder = u => u.path.startsWith('/q/') ? other : w.workspaceFolders[0];
  w.asRelativePath = u => u.path.slice(3);
  await h.preview.show();
  await h.say({ type: 'files', id: 1 });
  let finishList, finishRead;
  const listing = new Promise(resolve => { finishList = resolve; });
  const reading = new Promise(resolve => { finishRead = resolve; });
  w.findFiles = () => listing;
  w.fs.readFile = () => reading;
  const read = h.watchers.message({ type: 'read', id: 2, path: 'index.html' });
  const list = h.watchers.message({ type: 'files', id: 3 });
  await new Promise(r => setImmediate(r));
  await h.preview.show(uri('/q/index.html'));
  finishList([uri('/p/index.html')]);
  finishRead(Buffer.from('from the first project'));
  await Promise.all([read, list]);
  assert.deepEqual(h.posted.map(m => m.id), [1]);
  assert.match((await h.say({ type: 'read', id: 4, path: 'index.html' })).error, /no such file/);
});

test('it follows the project, also what is typed and not saved yet', async () => {
  const h = host({ 'index.html': '<p>' });
  await h.preview.show();
  await h.say({ type: 'files', id: 1 });
  for (const name of ['change', 'create', 'delete']) h.watchers[name]();
  h.watchers.type({ document: { uri: uri('/p/index.html') } });
  h.watchers.type({ document: { uri: uri('/p/notes.py') } });
  assert.equal(h.posted.filter(m => m.type === 'changed').length, 4);
});

test('it stays one panel, and goes to the page that is asked for', async () => {
  const h = host({ 'index.html': '', 'about.html': '' });
  await h.preview.show();
  await h.preview.show(uri('/p/about.html'));
  assert.equal(h.panels.length, 1);
  assert.deepEqual(h.posted.at(-1), { type: 'show', page: 'about.html' });
  h.panels[0].gone();
  assert.deepEqual(Object.keys(h.watchers), []);
  await h.preview.show();
  assert.equal(h.panels.length, 2);
  await assert.rejects(async () => { const none = host({}); none.vscode.workspace.workspaceFolders = undefined; await none.preview.show(); }, /Open the folder/);
});

test('it takes from its page only words for the message box and addresses to open', async () => {
  const h = host({ 'index.html': '' });
  await h.preview.show();
  await h.say({ type: 'ask', text: 'x'.repeat(9000) });
  await h.say({ type: 'open', url: 'https://example.org/' });
  for (const odd of [{ type: 'open', url: 'command:evil' }, { type: 'open', url: 'file:///etc/passwd' }, { type: 'ask', text: 1 }, { type: 'run', id: 1 }, { type: 'files' }, null]) await h.say(odd);
  assert.deepEqual(h.asked.map(t => t.length), [4000]);
  assert.deepEqual(h.opened, ['https://example.org/']);
  assert.equal(h.posted.length, 0);
});

test('a page name cannot become part of the panel\'s own HTML', () => {
  const html = pageHtml({ script: 'https://m.test/preview.js', start: '"><script>alert(1)</script>.html', cspSource: 'https://m.test' });
  assert.ok(!html.includes('<script>alert'));
  assert.equal(html.match(/<script/g).length, 1);
});

test('the parent policy supports secure WebSockets only for connections', () => {
  const html = pageHtml({ script: 'https://m.test/preview.js', start: 'index.html', cspSource: 'https://m.test' });
  const policy = html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)[1];
  assert.match(policy, /connect-src [^;]*\bwss:/);
  assert.equal(policy.match(/\bwss:/g).length, 1);
  assert.doesNotMatch(policy, /\b(?:http|ws):/);
});
