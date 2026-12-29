'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { privateFile } = require('../private');
const { ignoredBy, ignoreRules, masked, projectReader } = require('../project');
const { openFolders, projectAccess, projectSession } = require('../access');

const key = 'sk-ant-' + 'a1B2'.repeat(8);
/** A folder with these files: the text by the path. */
function folder(files, t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), 'cascade-project-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), text);
  }
  return root;
}
const shop = {
  'README.md': '# Shop\n', 'src/cart.js': 'export const total = 1;\nconst tax = 2;\n// the total again\n', 'src/deep/er/util.ts': 'let total;\n',
  'src/logo.png': 'x', 'data.bin.txt': 'a\0b', '.env': 'TOKEN=1', '.github/workflows/ci.yml': 'total', 'node_modules/x/index.js': 'total',
  'config/secrets/prod.json': 'total', 'config/client_secret_12.json': 'total', 'config/server.pem': 'total', 'config/app.json': '{"total": 1}',
  '.gitignore': 'local/\n*.log\n!keep.log\n/only-here.txt\n', 'local/notes.txt': 'total', 'debug.log': 'total', 'keep.log': 'total',
  'only-here.txt': 'total', 'src/only-here.txt': 'total', 'src/.gitignore': 'made.js\n', 'src/made.js': 'total', 'made.js': 'total',
};
const reader = (root, name = 'shop') => projectReader([{ name, path: root }]);
const refused = (promise, how) => assert.rejects(promise, err => {
  assert.match(err.message, how);
  assert.doesNotMatch(err.message, /cascade-project-/, 'no path of this computer');
  return true;
});

test('the agents see the project without what is hidden, ignored or private', async t => {
  const root = folder(shop, t);
  const read = reader(root);
  const all = (await read('glob', { pattern: '**/*' })).output.split('\n');
  assert.deepEqual(all, ['README.md', 'config/app.json', 'data.bin.txt', 'keep.log', 'made.js', 'src/cart.js', 'src/deep/er/util.ts', 'src/only-here.txt']);
  assert.equal((await read('file_list', {})).output, '      README.md\n[DIR] config\n      data.bin.txt\n      keep.log\n      made.js\n[DIR] src\n(7 not shown: hidden, ignored, a link, not text, or it may hold secrets.)');
  assert.match((await read('file_list', { path: './config/' })).output, /^ {6}app\.json\n\(3 not shown/);
  const found = await read('grep', { pattern: 'total', output_mode: 'files_with_matches' });
  assert.deepEqual(found.output.split('\n'), ['config/app.json', 'keep.log', 'made.js', 'src/cart.js', 'src/deep/er/util.ts', 'src/only-here.txt']);
  for (const file of ['.env', 'config/secrets/prod.json', 'config/client_secret_12.json', 'config/server.pem', 'local/notes.txt', 'debug.log', 'only-here.txt',
    'src/made.js', '.github/workflows/ci.yml', 'node_modules/x/index.js', '.gitignore', 'src/../.env']) {
    await refused(read('file_read', { path: file }), /not shown|relative to it/);
    await refused(read('grep', { pattern: 'total', path: file }), /not shown|relative to it/);
  }
  await refused(read('file_list', { path: 'config/secrets' }), /not shown/);
  await refused(read('glob', { pattern: '*', path: 'local' }), /not shown/);
});

test('files are private by what their name says, however long it is', () => {
  for (const name of ['client_secret_123.json', 'prod-credentials.yaml', 'passwords.txt', 'my secret notes.txt', 'app-service_account.json', 'x-firebase-adminsdk-ab12.json', 'Secret.JSON', 'config.env', 'a.tfvars', 'id_rsa']) assert.ok(privateFile('conf/' + name), name);
  for (const name of ['password-reset.ts', 'secretary.txt', 'passwords.js', 'accounts.json', 'service.json', 'keys.ts', 'credentialed.md']) assert.ok(!privateFile('src/' + name), name);
  const from = Date.now();
  privateFile('secret ' + ' credential '.repeat(40000));
  assert.ok(Date.now() - from < 500);
});

test('nothing outside the project is reached, by a path or by a link', async t => {
  const outside = folder({ 'key.txt': 'outside', 'dir/a.js': 'outside' }, t);
  const root = folder({ 'a.js': 'inside', 'secrets.json': 'private', 'src/b.js': 'inside' }, t);
  fs.symlinkSync(path.join(outside, 'key.txt'), path.join(root, 'link.txt'));
  fs.symlinkSync(path.join(outside, 'dir'), path.join(root, 'linked'));
  fs.symlinkSync(path.join(root, 'secrets.json'), path.join(root, 'fine.txt'));
  fs.symlinkSync(path.join(root, 'src/b.js'), path.join(root, 'short.js'));
  fs.symlinkSync(root, path.join(root, 'src/round'));
  const read = reader(root);
  for (const given of ['../' + path.basename(outside) + '/key.txt', path.join(outside, 'key.txt'), 'src/../../x', '~/x', 'C:\\x', '..', 'a\0b', '\\\\server\\x']) {
    await refused(read('file_read', { path: given }), /relative to it/);
  }
  await refused(read('file_read', { path: 'link.txt' }), /out of the project/);
  await refused(read('file_read', { path: 'linked/a.js' }), /out of the project/);
  await refused(read('file_list', { path: 'linked' }), /out of the project/);
  await refused(read('file_read', { path: 'fine.txt' }), /not shown/);
  assert.equal((await read('file_read', { path: 'short.js' })).output, '1\tinside');
  assert.equal((await read('glob', { pattern: '**' })).output, 'a.js\nsrc/b.js');
  assert.doesNotMatch((await read('grep', { pattern: 'side' })).output, /outside/);
  await refused(read('file_read', { path: 'gone.js' }), /no such file/);
  await refused(read('file_read', { path: 'src' }), /is a folder/);
  await refused(read('file_read', {}), /path of a file/);
  for (const tool of ['shell', 'file_write', 'constructor', '__proto__']) await refused(read(tool, { path: 'a.js' }), /only be read/);
});

test('a long file comes in parts, and what is no text is said', async t => {
  const long = Array.from({ length: 30000 }, (_, i) => 'line ' + (i + 1)).join('\n');
  const root = folder({ 'long.txt': long, 'wide.js': 'x'.repeat(150000) + '\nend', 'bytes.dat': 'a\0b', 'empty.txt': '', 'huge.txt': 'y'.repeat(8_000_001), 'win.txt': 'one\r\ntwo\r\n' }, t);
  const read = reader(root);
  let next = 1, lines = 0;
  for (let part = 0; part < 9 && next; part++) {
    const { output, seen } = await read('file_read', { path: 'long.txt', offset: next });
    assert.ok(output.length < 100200);
    assert.equal(seen, 'long.txt');
    assert.ok(output.startsWith(next + '\tline ' + next + '\n'));
    lines += output.split('\n').filter(l => /^\d+\tline/.test(l)).length;
    next = Number(/Go on with offset (\d+)/.exec(output)?.[1]);
  }
  assert.equal(lines, 30000);
  assert.equal((await read('file_read', { path: 'long.txt', offset: 5, limit: 2 })).output, '5\tline 5\n6\tline 6\n\n(Lines 5 to 6 of 30000. Go on with offset 7.)');
  assert.match((await read('file_read', { path: 'wide.js' })).output, /x… \(the line goes on\)\n\n\(Lines 1 to 1 of 2/);
  assert.equal((await read('file_read', { path: 'empty.txt' })).output, '1\t');
  assert.equal((await read('file_read', { path: 'win.txt' })).output, '1\tone\n2\ttwo\n3\t');
  await refused(read('file_read', { path: 'bytes.dat' }), /no text file/);
  await refused(read('file_read', { path: 'huge.txt' }), /too large/);
  await refused(read('file_read', { path: 'win.txt', offset: 9 }), /has 3 lines/);
  assert.match((await read('grep', { pattern: 'y' })).output, /\(Too large, so not searched: huge\.txt\)$/);
});

test('a search shows lines, paths or counts, and stays small', async t => {
  const root = folder({ 'a.js': 'one\ntwo\nthree\nfour\nfive\nTWO\n', 'b/c.ts': 'two\n', 'b/d.js': 'x'.repeat(1000) + 'two' + 'y'.repeat(1000), 'many.txt': 'hit\n'.repeat(5000) }, t);
  const read = reader(root);
  const { output, seen } = await read('grep', { pattern: '^two$', context: 1 });
  assert.equal(output, 'a.js-1-one\na.js:2:two\na.js-3-three\nb/c.ts:1:two\nb/c.ts-2-');
  assert.deepEqual(seen, ['a.js', 'b/c.ts']);
  assert.equal((await read('grep', { pattern: 'two', case_insensitive: true, glob: '*.js', output_mode: 'count' })).output, 'a.js:2\nb/d.js:1');
  const cut = (await read('grep', { pattern: 'two', path: 'b/d.js' })).output;
  assert.ok(cut.length < 450 && cut.includes('xtwoy'));
  assert.equal((await read('glob', { pattern: '{a,b/*}.{js,ts}' })).output, 'a.js\nb/c.ts\nb/d.js');
  assert.equal((await read('glob', { pattern: '*.ts', path: 'b' })).output, 'b/c.ts');
  assert.match((await read('grep', { pattern: 'hit' })).output, /There is more/);
  assert.match((await read('grep', { pattern: 'nowhere' })).output, /^Nothing matches nowhere in 4 files/);
  await refused(read('grep', { pattern: '(' }), /not valid/);
});

test('what looks like a key is hidden, and cannot be searched for', async t => {
  const pem = '-----BEGIN RSA PRIVATE KEY-----\nMIIEabc\nxyz=\n-----END RSA PRIVATE KEY-----';
  const root = folder({ 'conf.js': `const a = '${key}';\nconst db = 'postgres://me:hunter22@db.example.com/x';\nconst pem = \`${pem}\`;\nconst last = 1;\n` }, t);
  const read = reader(root);
  const { output } = await read('file_read', { path: 'conf.js' });
  for (const secret of [key, 'hunter22', 'MIIEabc', 'xyz=']) assert.ok(!output.includes(secret), secret);
  assert.match(output, /db\.example\.com/);
  assert.match(output, /\n7\tconst last = 1;/, 'the lines keep their numbers');
  assert.match((await read('grep', { pattern: 'sk-ant-a1' })).output, /^Nothing matches/);
  const fine = 'class="sk-folding-cube-container-big" https://example.com:8080/a@b npm_config_registry_of_mine `postgres://${user}:${password}@host` sk-learn';
  assert.equal(masked(fine), fine);
});

test('.gitignore is read as git reads it', t => {
  const names = ['a', 'b', 'a.log', 'x.txt', 'foo', 'a b', '[x]', 'é.log', 'Foo'];
  const files = {};
  for (const one of names) for (const two of [...names, '']) for (const three of ['', 'foo', 'a.log']) files[['d', one, two && 'e' + two, three].filter(Boolean).join('/') + '/f.txt'] = '1';
  for (const one of names) files['top/' + one] = '1';
  const root = folder(files, t);
  execFileSync('git', ['init', '-q', root]);
  const all = Object.keys(files);
  const lists = ['*.log', 'foo', '/foo', 'foo/', 'top/*', 'top/*\n!top/foo', 'd/**/foo', '**/foo', 'd/foo/**', '**/efoo/foo', 'top/[ab]', 'top/[!ab]', 'top/[a-c].log', 'top/\\[x\\]',
    'top/a\\ b', 'top/a b   ', '# foo', '\\#foo', 'd/*/foo', 'd/?', 'd/??o', 'top/f*o', 'd/foo\n!d/foo/efoo', '*\n!*/\n!*.txt', 'top/**', 'd/**', 'a.log/', 'top/[a', 'top/{a,b}', '/d/a/../foo', 'top/a.*', 'top/[[]x]', 'top/[]x]', '**', '!foo', 'd/**foo', 'top/é*', 'top/[^a]*', 'd/x[[:alpha:]]o', 'top/[[:alpha:]]*', 'top/[![:upper:]]*', 'top/?.log', 'top/??.log'];
  let hits = 0;
  for (const list of lists) {
    fs.writeFileSync(path.join(root, '.gitignore'), list + '\n');
    let out = '';
    try { out = execFileSync('git', ['-c', 'core.excludesFile=', '-c', 'core.ignoreCase=' + ['win32', 'darwin'].includes(process.platform), 'check-ignore', '-z', '--no-index', '--stdin'], { cwd: root, input: all.join('\0'), stdio: ['pipe', 'pipe', 'ignore'] }).toString(); } catch { /* none */ }
    const git = new Set(out.split('\0').filter(Boolean));
    if (git.size) hits++;
    const rules = ignoreRules(list);
    // Git doesn't look into a folder it ignores, nor do we.
    const ours = all.filter(name => name.split('/').some((_, i, parts) => {
      return ignoredBy(rules, parts.slice(0, i + 1).join('/'), i < parts.length - 1);
    }));
    assert.deepEqual(ours, all.filter(name => git.has(name)), JSON.stringify(list));
  }
  assert.ok(hits > 24, 'git ignored something for most of them: ' + hits);
});

test('a folder that the repository around it ignores is not shown when it is opened itself', async t => {
  const root = folder({ '.gitignore': 'local/\n/tools/made\n', 'local/notes.txt': 'words', 'local/in/deep.txt': 'words', 'tools/made/x.txt': 'words', 'app/a.txt': 'words' }, t);
  execFileSync('git', ['init', '-q', root]);
  for (const at of ['local', 'local/in', 'tools/made']) {
    const read = reader(path.join(root, at), 'opened');
    for (const [tool, input] of [['glob', { pattern: '**' }], ['grep', { pattern: 'words' }], ['file_list', {}], ['file_read', { path: 'notes.txt' }]]) {
      await refused(read(tool, input), /opened is ignored by the repository it lies in/);
    }
  }
  // Beside another folder of the project it is left out, and the other one is there.
  const both = projectReader([{ name: 'local', path: path.join(root, 'local') }, { name: 'app', path: path.join(root, 'app') }]);
  assert.equal((await both('grep', { pattern: 'words' })).output, 'app/a.txt:1:words');
  // A repository of its own in there has only its own rules, as in Git.
  execFileSync('git', ['init', '-q', path.join(root, 'local')]);
  assert.equal((await reader(path.join(root, 'local'))('glob', { pattern: '**' })).output, 'in/deep.txt\nnotes.txt');
});

test('a file that has become a link since it was listed is not searched', async t => {
  const outside = folder({ 'key.txt': 'outside words' }, t);
  const root = folder({ 'ok.txt': 'fine words', 'dir/a.txt': 'fine words', 'secrets.json': 'private words' }, t);
  const read = reader(root);
  assert.equal((await read('grep', { pattern: 'words' })).output, 'dir/a.txt:1:fine words\nok.txt:1:fine words');
  fs.rmSync(path.join(root, 'ok.txt'));
  fs.symlinkSync(path.join(outside, 'key.txt'), path.join(root, 'ok.txt'));
  fs.rmSync(path.join(root, 'dir'), { recursive: true });
  fs.symlinkSync(outside, path.join(root, 'dir'));
  fs.writeFileSync(path.join(outside, 'a.txt'), 'outside words');
  assert.match((await read('grep', { pattern: 'words' })).output, /^Nothing matches/);
  fs.rmSync(path.join(root, 'ok.txt'));
  fs.symlinkSync(path.join(root, 'secrets.json'), path.join(root, 'ok.txt'));
  assert.match((await read('grep', { pattern: 'words' })).output, /^Nothing matches/);
});

test('random rules mean the same as in Git', t => {
  // Always the same ones. Each list stands in a folder of its own, so that Git is asked once for all.
  let seed = 7;
  const random = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 2147483648 * n); };
  const bits = ['a', 'b', 'a', 'b', '1', '.', '.txt', '*', '*', '?', '/', '/', '**', '**/', '/**', '/**/', '[ab]', '[!a]', '[^b]', '[a-b]', '[]a]', '[a', ']', '\\', '\\*', '\\ ', ' ', '-', '!', '#',
    '[[:digit:]]', '[[:alpha:]b]', '[![:alnum:]]', '[[:nope:]]', '[[:digit:]', '[a[:]', '[\\]]', '[a-]', '[b-a]', '[a\\-b]', 'é', '[é]', '{a,b}', '\t', '(a)', '$', '\r'];
  const make = () => (random(6) ? '' : '!') + Array.from({ length: 1 + random(5) }, () => bits[random(bits.length)]).join('') + (random(6) ? '' : '/');
  const lists = Array.from({ length: 1500 }, () => Array.from({ length: random(4) ? 1 : 3 }, make).join('\n') + '\n');
  const names = ['a', 'b', 'ab', 'a1', '1', 'a.txt', '.txt', 'a b', 'b ', '[a', ']', '[', '*', 'é', 'aé', '-', '!a', '#', '{a,b}', '(a)', '$', 'a\t', ':', '\\'];
  const all = [...names, ...Array.from({ length: 120 }, () => Array.from({ length: 2 + random(3) }, () => names[random(names.length)]).join('/'))];
  const root = folder(Object.fromEntries(lists.map((list, n) => ['r' + n + '/.gitignore', list])), t);
  execFileSync('git', ['init', '-q', root]);
  const asked = lists.flatMap((_, n) => all.map(name => 'r' + n + '/' + name));
  const git = new Set(execFileSync('git', ['-c', 'core.excludesFile=', '-c', 'core.ignoreCase=' + ['win32', 'darwin'].includes(process.platform), 'check-ignore', '-z', '--no-index', '--stdin'],
    { cwd: root, input: asked.join('\0'), stdio: ['pipe', 'pipe', 'ignore'], maxBuffer: 1e8 }).toString().split('\0'));
  assert.ok(git.size > 12000, 'Git ignored many of them: ' + git.size);
  const wrong = [];
  for (const [n, list] of lists.entries()) {
    const rules = ignoreRules(list);
    const ours = all.filter(name => name.split('/').some((_, i, parts) => ignoredBy(rules, parts.slice(0, i + 1).join('/'), i < parts.length - 1)));
    const theirs = all.filter(name => git.has('r' + n + '/' + name));
    // Versions of Git differ in what "**" right behind other characters means. There we leave out what any of them does.
    const differs = /^!?[^*?[\\\n]*[^*?[\\\n/]\*\*/m.test(list);
    const off = [...theirs.filter(name => !ours.includes(name)).map(name => 'only Git: ' + name), ...(differs ? [] : ours.filter(name => !theirs.includes(name)).map(name => 'only we: ' + name))];
    if (off.length) wrong.push([list, ...off.slice(0, 3)]);
  }
  // All at once: another version of Git may see several things in its own way.
  assert.deepEqual(wrong.slice(0, 25), [], execFileSync('git', ['--version']).toString().trim() + ', ' + wrong.length + ' lists');
});

test('where versions of Git differ, what one of them ignores is left out', () => {
  const says = (list, name) => ignoredBy(ignoreRules(list), name, false);
  // Up to 2.43 at least "**" stood for any number of folders here, in 2.56 for a part of one name.
  for (const name of ['d/ax/b', 'd/a/b', 'd/ab', 'd/ax/y/b']) assert.equal(says('d/a**/b', name), true, name);
  assert.equal(says('d/**\n!d/a**/b', 'd/ax/b'), false);
  for (const name of ['d/ab', 'd/ax/y/b']) assert.equal(says('d/**\n!d/a**/b', name), true, name);
});

test('a folder that has become a link is not listed, nor is a project that was replaced by one', async t => {
  const outside = folder({ 'outside-name.txt': 'x', 'in/outside-too.txt': 'x' }, t);
  const root = folder({ 'shop/a.txt': 'x', 'shop/dir/b.txt': 'x' }, t);
  const shop = path.join(root, 'shop');
  const read = reader(shop);
  const names = async () => [(await read('glob', { pattern: '**' })).output, (await read('file_list', {})).output, (await read('file_list', { path: 'dir' }).catch(err => ({ output: err.message }))).output].join('\n');
  assert.match(await names(), /^a\.txt\ndir\/b\.txt\n {6}a\.txt\n\[DIR\] dir\n {6}b\.txt$/);
  fs.renameSync(path.join(shop, 'dir'), path.join(root, 'moved'));
  fs.symlinkSync(outside, path.join(shop, 'dir'));
  assert.doesNotMatch(await names(), /outside-/);
  assert.match(await names(), /^a\.txt\n/);

  fs.renameSync(shop, path.join(root, 'shop-moved'));
  fs.symlinkSync(outside, shop);
  for (const [tool, input] of [['glob', { pattern: '**' }], ['file_list', {}], ['grep', { pattern: 'x' }], ['file_read', { path: 'outside-name.txt' }]]) {
    await refused(read(tool, input), /another folder than the one the user allowed/);
  }
  // A thread that starts later has the place that was allowed, not the one the path leads to now.
  await refused(projectReader([{ name: 'shop', path: shop, real: shop }])('glob', { pattern: '**' }), /another folder/);
  // With another folder beside it, that one is still there.
  const both = projectReader([{ name: 'shop', path: shop, real: shop }, { name: 'moved', path: path.join(root, 'moved') }]);
  assert.equal((await both('glob', { pattern: '**' })).output, 'moved/b.txt');
});

test('a folder that is swapped for a link while it is being listed shows none of what lies there', async t => {
  const outside = folder({ 'outside-name.txt': 'words' }, t);
  const root = folder({ 'dir/b.txt': 'words' }, t);
  const at = path.join(root, 'dir'), aside = path.join(root, '.aside');
  const { readdir, readFile } = fs.promises;
  t.after(() => Object.assign(fs.promises, { readdir, readFile }));
  const swap = () => { fs.renameSync(at, aside); fs.symlinkSync(outside, at); };
  const back = () => { fs.unlinkSync(at); fs.renameSync(aside, at); };
  // The worst moment: right after it was looked at, and before it is read.
  fs.promises.readdir = async (dir, ...rest) => { if (dir === at) swap(); return readdir(dir, ...rest); };
  await refused(reader(root)('file_list', { path: 'dir' }), /has just changed/);
  back();
  assert.match((await reader(root)('glob', { pattern: '**' })).output, /^No file matches/);
  back();
  fs.promises.readdir = readdir;
  fs.writeFileSync(path.join(outside, 'b.txt'), 'outside words');
  fs.promises.readFile = async (file, ...rest) => { if (file === path.join(at, 'b.txt')) swap(); return readFile(file, ...rest); };
  await refused(reader(root)('file_read', { path: 'dir/b.txt' }), /has just changed/);
});

test('what is ignored is asked for each time, and a list that cannot be read hides what it may name', async t => {
  const root = folder({ 'plan.txt': 'words', 'dir/other.txt': 'words' }, t);
  const read = reader(root);
  assert.equal((await read('file_read', { path: 'plan.txt' })).output, '1\twords');
  assert.equal((await read('glob', { pattern: '**' })).output, 'dir/other.txt\nplan.txt');
  fs.writeFileSync(path.join(root, '.gitignore'), 'plan.txt\n');
  await refused(read('file_read', { path: 'plan.txt' }), /not shown/);
  assert.equal((await read('glob', { pattern: '**' })).output, 'dir/other.txt');
  assert.equal((await read('grep', { pattern: 'words' })).output, 'dir/other.txt:1:words');
  assert.doesNotMatch((await read('file_list', {})).output, /plan/);
  // A link in a circle: it is there, and nobody can read it.
  fs.symlinkSync('.gitignore', path.join(root, 'dir/.gitignore'));
  assert.match((await read('grep', { pattern: 'words' })).output, /^Nothing matches/);
  await refused(read('file_read', { path: 'dir/other.txt' }), /not shown/);
  fs.rmSync(path.join(root, 'dir/.gitignore'));
  fs.rmSync(path.join(root, '.gitignore'));
  assert.equal((await read('glob', { pattern: '**' })).output, 'dir/other.txt\nplan.txt');
});

test('a linked worktree and a submodule have their own excludes, as in Git', async t => {
  const root = folder({ 'main/a.js': '1', 'main/local-data.txt': '1' }, t);
  const git = (...args) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-C', path.join(root, 'main'), ...args], { stdio: 'ignore' });
  git('init', '-q');
  git('add', 'a.js');
  git('commit', '-qm', 'one');
  fs.mkdirSync(path.join(root, 'main/.git/info'), { recursive: true });
  fs.writeFileSync(path.join(root, 'main/.git/info/exclude'), 'local-data.txt\n');
  git('worktree', 'add', '-q', path.join(root, 'linked'));
  fs.writeFileSync(path.join(root, 'linked/local-data.txt'), '1');
  for (const at of ['main', 'linked']) {
    assert.equal((await reader(path.join(root, at))('glob', { pattern: '**' })).output, 'a.js', at);
    await refused(reader(path.join(root, at))('file_read', { path: 'local-data.txt' }), /not shown/);
  }
  // A submodule: its metadata lies in the outer repository, by a relative path.
  const files = { 'outer/.git/modules/sub/info/exclude': 'mine.txt\n', 'outer/sub/.git': 'gitdir: ../.git/modules/sub\n', 'outer/sub/mine.txt': '1', 'outer/sub/b.js': '1' };
  assert.equal((await reader(path.join(folder(files, t), 'outer/sub'))('glob', { pattern: '**' })).output, 'b.js');
});

test('a folder inside a repository follows the rules above it, and several folders keep their names', async t => {
  const root = folder({ '.git/info/exclude': 'mine.txt\n', '.gitignore': '/app/gen/\nskip.js\n', 'app/a.js': '1', 'app/gen/b.js': '1', 'app/skip.js': '1', 'app/mine.txt': '1', 'other/skip.js': '1', 'other/c.js': '2' }, t);
  assert.equal((await reader(path.join(root, 'app'))('glob', { pattern: '**' })).output, 'a.js');
  const read = projectReader([{ name: 'app', path: path.join(root, 'app') }, { name: 'other', path: path.join(root, 'other') }]);
  assert.equal((await read('file_list', {})).output, '[DIR] app\n[DIR] other');
  assert.equal((await read('glob', { pattern: '*.js' })).output, 'app/a.js\nother/c.js');
  assert.equal((await read('file_read', { path: 'other/c.js' })).output, '1\t2');
  assert.equal((await read('grep', { pattern: '2', path: 'other' })).output, 'other/c.js:1:2');
  await refused(read('file_read', { path: 'a.js' }), /several folders/);
  await refused(read('file_read', { path: 'app/skip.js' }), /not shown/);
});

// ── The permission ──────────────────────────────────────

const uri = fsPath => ({ scheme: 'file', fsPath });
const memory = () => { const all = new Map(); return { get: k => all.get(k), update: async (k, v) => void all.set(k, v) }; };

test('the permission holds for the folder itself, not for a path that leads elsewhere tomorrow', async t => {
  const root = folder({ 'one/a.txt': '1', 'two/b.txt': '1' }, t);
  const link = path.join(root, 'current');
  fs.symlinkSync(path.join(root, 'one'), link);
  const access = projectAccess({ workspaceState: memory() }, { workspace: { isTrusted: true, workspaceFolders: [{ name: 'shop', uri: uri(link) }] }, window: { showWarningMessage: async () => 'Allow' } });
  await access.ask('me');
  const agreed = access.agreed('me');
  assert.deepEqual(agreed, [{ name: 'shop', path: link, real: path.join(root, 'one') }]);
  assert.equal((await projectReader(agreed)('glob', { pattern: '**' })).output, 'a.txt');
  fs.unlinkSync(link);
  fs.symlinkSync(path.join(root, 'two'), link);
  assert.equal(access.state('me'), 'ask');
  assert.equal(access.agreed('me'), undefined);
  await refused(projectReader(agreed)('glob', { pattern: '**' }), /another folder/);
});

test('a project is asked about once, for each account and each set of folders', async () => {
  const asked = [];
  let answer = 'Allow';
  const workspace = { isTrusted: true, workspaceFolders: [{ name: 'shop', uri: uri('/x/shop') }] };
  const access = projectAccess({ workspaceState: memory() }, { workspace, window: { showWarningMessage: async (msg, options, ...buttons) => { asked.push([msg, options.detail, buttons]); return answer; } } });
  assert.equal(access.state('me'), 'ask');
  assert.equal(await access.ask('me'), true);
  assert.match(asked[0][1], /“shop”[^]*\.gitignore[^]*cannot change[^]*The web is off/);
  assert.equal(access.state('me'), 'on');
  assert.equal(access.state('someone else'), 'ask');
  workspace.workspaceFolders = [...workspace.workspaceFolders, { name: 'private', uri: uri('/x/private') }];
  assert.equal(access.state('me'), 'ask', 'another folder was not agreed to');
  answer = 'Answer without it';
  assert.equal(await access.ask('me'), false);
  assert.equal(access.state('me'), 'off');
  answer = undefined;
  assert.equal(await access.ask('me'), undefined);
  assert.equal(access.state('me'), 'off');
  // Who has let them search the web is told what that means before saying yes.
  workspace.getConfiguration = () => ({ get: name => name === 'webSearchWithProject' ? true : undefined });
  await access.ask('me');
  assert.match(asked.at(-1)[1], /search service and can contain words from your project/);
  workspace.workspaceFolders = [{ name: 'far', uri: { scheme: 'vscode-remote', fsPath: '/x' } }];
  assert.equal(access.state('me'), 'none');
});

// ── A run that asks ─────────────────────────────────────

function session(root, over = {}, t) {
  const sent = [], seen = [], waiting = [];
  const stop = new AbortController();
  const read = projectSession({
    folders: [{ name: 'shop', path: root }], workspace: { textDocuments: [] }, owner: 'me', signal: stop.signal,
    account: async () => ({ id: 'me', access: 'token' }), onSeen: names => seen.push(...names),
    send: async (url, options) => {
      assert.equal(url, 'https://cascadeai.in/v1/workspace');
      assert.equal(options.headers.Authorization, 'Bearer token');
      assert.equal(options.redirect, 'error');
      sent.push(JSON.parse(options.body));
      for (const go of waiting.splice(0)) go();
      return new Response(null, { status: 204 });
    }, ...over,
  });
  t.after(() => read.dispose());
  const until = async n => { while (sent.length < n) await new Promise(resolve => waiting.push(resolve)); return sent; };
  const call = (id, tool, input) => read.take({ key: 'k', frame: JSON.stringify({ v: 1, t: 'call', id, tool, input }) });
  return { read, sent, seen, until, call, stop };
}

test('a run reads the project, unsaved changes too, and says which files', async t => {
  const root = folder({ 'a.js': 'saved', 'b.js': 'b' }, t);
  const s = session(root, { workspace: { textDocuments: [
    { isDirty: true, uri: uri(path.join(root, 'a.js')), getText: () => 'typed just now' }, { isDirty: true, uri: { scheme: 'untitled', fsPath: 'x' }, getText: () => 'other' }] } }, t);
  s.call('early', 'file_read', { path: 'a.js' });
  s.read.take({ key: 'k', open: true });
  await s.until(1);
  assert.equal(s.sent[0].key, 'k');
  assert.equal(s.sent[0].frame.label, 'shop');
  assert.deepEqual(s.sent[0].frame.tools.map(one => one.name), ['file_list', 'file_read', 'glob', 'grep']);
  s.call('1', 'file_read', { path: 'a.js' });
  await s.until(2);
  assert.deepEqual(s.sent[1].frame, { v: 1, t: 'result', id: '1', ok: true, output: '1\ttyped just now' });
  s.call('2', 'grep', { pattern: 'typed|b' });
  s.call('3', 'shell', { command: 'ls' });
  await s.until(4);
  const by = id => s.sent.find(one => one.frame.id === id).frame;
  assert.equal(by('2').output, 'a.js:1:typed just now\nb.js:1:b');
  assert.equal(by('3').ok, false);
  assert.deepEqual([...new Set(s.seen)], ['a.js', 'b.js']);
  // Another run's key, and what is no frame.
  s.read.take({ key: 'other', frame: '{"v":1,"t":"call","id":"4","tool":"file_read","input":{"path":"a.js"}}' });
  s.read.take({ key: 'k', frame: '{' });
  s.read.take({ key: 'k', closed: true });
  s.call('5', 'file_read', { path: 'a.js' });
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.equal(s.sent.length, 4);
});

test('of a file that is not saved, the saved text is never given as if it were the current one', async t => {
  const root = folder({ 'app.js': 'saved', 'big.log': 'saved', 'c.js': 'saved' }, t);
  const doc = (name, text) => ({ isDirty: true, uri: uri(path.join(root, name)), getText: () => text });
  const s = session(root, { workspace: { textDocuments: [doc('big.log', 'typed '.repeat(3_000_000)), doc('app.js', 'typed'), { ...doc('c.js', 'x'), isDirty: false }] } }, t);
  s.read.take({ key: 'k', open: true });
  s.call('app', 'file_read', { path: 'app.js' });
  s.call('big', 'file_read', { path: 'big.log' });
  s.call('all', 'grep', { pattern: 'saved|typed' });
  await s.until(4);
  const by = id => s.sent.find(one => one.frame.id === id).frame;
  assert.equal(by('app').output, '1\ttyped');
  assert.match(by('big').error, /big\.log is open with changes that are not saved, and too large/);
  assert.equal(by('all').output, 'app.js:1:typed\nc.js:1:saved\n(Too large, so not searched: big.log)');
});

test('a search that never ends is stopped, and the others are answered', async t => {
  const root = folder({ 'a.txt': 'a'.repeat(60) + '!', 'b.txt': 'fine' }, t);
  const s = session(root, { limit: 700 }, t);
  s.read.take({ key: 'k', open: true });
  s.call('slow', 'grep', { pattern: '^(a+)+$' });
  await new Promise(resolve => setTimeout(resolve, 200));
  s.call('quick', 'file_read', { path: 'b.txt' });
  await s.until(3);
  const by = id => s.sent.find(one => one.frame.id === id).frame;
  assert.match(by('slow').error, /took too long/);
  assert.equal(by('quick').output, '1\tfine');
});

test('a cancelled search is stopped, too, and neither answered nor begun again', async t => {
  const root = folder({ 'a.txt': 'a'.repeat(60) + '!', 'b.txt': 'fine' }, t);
  const s = session(root, { limit: 900 }, t);
  s.read.take({ key: 'k', open: true });
  s.call('slow', 'grep', { pattern: '^(a+)+$' });
  await new Promise(resolve => setTimeout(resolve, 200));
  s.read.take({ key: 'k', frame: '{"v":1,"t":"cancel","id":"slow"}' });
  const from = Date.now();
  s.call('quick', 'file_read', { path: 'b.txt' });
  await s.until(2);
  assert.equal(s.sent[1].frame.output, '1\tfine');
  assert.ok(Date.now() - from < 1600, 'after one time limit, not two');
  await new Promise(resolve => setTimeout(resolve, 1000));
  assert.equal(s.sent.length, 2);
  assert.deepEqual(s.seen, ['b.txt']);
});

test('folders with the same name are told apart', () => {
  const named = name => ({ name, uri: uri('/x') });
  assert.deepEqual(openFolders({ workspaceFolders: [named('a/b'), named('a/b'), named('a b 2'), { name: 'far', uri: { scheme: 'vscode-remote' } }] }).map(f => f.name), ['a b', 'a b 2', 'a b 2 2']);
});

test('a reader that breaks is said, not waited for', async t => {
  const s = session(folder({ 'a.js': 'x' }, t), { file: 'no-such-worker.js' }, t);
  s.read.take({ key: 'k', open: true });
  s.call('1', 'file_read', { path: 'a.js' });
  s.call('2', 'file_read', { path: 'a.js' });
  await s.until(3);
  assert.deepEqual(s.sent.slice(1).map(one => one.frame.ok), [false, false]);
});

test('nothing goes out for another account, after a stop, or once the run is over', async t => {
  const root = folder({ 'a.js': 'x' }, t);
  let id = 'me', status = 204;
  const posts = [];
  const s = session(root, { account: async () => ({ id, access: 'token' }), send: async (_, options) => { posts.push(JSON.parse(options.body)); return new Response(null, { status }); } }, t);
  const quiet = () => new Promise(resolve => setTimeout(resolve, 250));
  s.read.take({ key: 'k', open: true });
  await quiet();
  assert.equal(posts.length, 1);
  id = 'someone else';
  s.call('1', 'file_read', { path: 'a.js' });
  await quiet();
  id = 'me';
  s.call('2', 'file_read', { path: 'a.js' });
  await quiet();
  assert.equal(posts.length, 1, 'it does not go on after the account changed');

  const ended = session(root, { send: async (_, options) => { posts.push(options.body); return new Response(null, { status: 404 }); } }, t);
  ended.read.take({ key: 'k', open: true });
  await quiet();
  ended.call('1', 'file_read', { path: 'a.js' });
  await quiet();
  assert.equal(posts.length, 2);

  const stopped = session(root, {}, t);
  stopped.stop.abort();
  stopped.read.take({ key: 'k', open: true });
  await quiet();
  assert.equal(stopped.sent.length, 0);
});

test('an answer is sent again when the network fails', async t => {
  const root = folder({ 'a.js': 'x' }, t);
  let tries = 0;
  const s = session(root, { send: async () => { if (++tries === 1) throw new Error('offline'); return new Response(null, { status: tries === 2 ? 503 : 204 }); } }, t);
  s.read.take({ key: 'k', open: true });
  await new Promise(resolve => setTimeout(resolve, 2300));
  assert.equal(tries, 3);
});
