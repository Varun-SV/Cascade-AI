import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { pageFaults } from '../core/tiers/page-mend.js';
import { folderPages, lookOf, pagesAround } from './site-look.js';
import { siteResolver } from './site-paths.js';

let root: string;
const write = (files: Record<string, string>) => { for (const [f, text] of Object.entries(files)) { mkdirSync(dirname(join(root, f)), { recursive: true }); writeFileSync(join(root, f), text); } };
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'cascade-look-')); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** A window that answers each look with `say`, and what was asked of it. */
function window(say: (msg: Record<string, unknown>) => object | null) {
  const events = new EventEmitter();
  const asked: Array<Record<string, unknown>> = [];
  return { asked, events, on: events.on.bind(events), off: events.off.bind(events), emit: (event: string, msg: unknown) => {
    const m = msg as Record<string, unknown>;
    if (event === 'site:look') asked.push(m);
    const answer = event === 'site:look' ? say(m) : null;
    if (answer) setImmediate(() => events.emit('site:looked', { look: m['look'], ...answer }));
  } };
}

describe('the pages of a folder that a run may have changed', () => {
  it('are those it touched, and those that use what it touched', async () => {
    write({ 'index.html': '<link href="css/main.css"><script src="app.js">', 'about.html': '<link href="css/main.css">', 'other.html': '<p>', 'css/main.css': '', 'app.js': 'import "./lib/deep.js"', 'lib/deep.js': '', 'shop/index.html': '', 'shop/src/x.js': '', 'node_modules/a/index.html': 'main.css' });
    expect((await pagesAround(root, ['css/main.css'])).sort()).toEqual(['about.html', 'index.html']);
    expect(await pagesAround(root, ['other.html', 'gone.html', 'notes.md'])).toEqual(['other.html']);
    // Loaded by another script, not named by a page: the site it is in.
    expect(await pagesAround(root, ['lib/deep.js'])).toEqual(['index.html']);
    expect(await pagesAround(root, ['shop/src/x.js'])).toEqual(['shop/index.html']);
    expect(await pagesAround(root, ['README.md'])).toEqual([]);
  });

  it('skips oversized HTML before reading it and shares 2 MiB between pages and their dependencies', async () => {
    const limit = 2 * 1024 * 1024;
    const boot = 'import "./menu.js"';
    const menu = 'fetch("./items.json"); import "./extra.js"';
    // The page and its first two scripts fit exactly. A third script would exceed the budget.
    write({
      'archive.html': 'x'.repeat(limit + 1),
      'about.html': '<script src="boot.js"></script>'.padEnd(limit - boot.length - menu.length),
      'boot.js': boot, 'menu.js': menu, 'extra.js': 'fetch("./extra.json")',
      'items.json': '[]', 'extra.json': '[]',
    });
    const read = new Set<string>();
    const pages = await pagesAround(root, ['items.json', 'extra.json'], (file, to) => {
      if (to !== 'scan') read.add(basename(file));
      return true;
    });
    expect(pages).toEqual(['about.html']);
    expect([...read]).toEqual(['about.html', 'boot.js', 'menu.js']);
  });

  it('does not read a page that grew past the reserved bytes after listing', async () => {
    write({ 'shop.html': 'x', 'items.json': '[]' });
    const pages = await pagesAround(root, ['items.json'], (file, to) => {
      if (to !== 'scan' && file === join(root, 'shop.html')) writeFileSync(file, '<script>fetch("items.json")</script>');
      return true;
    });
    expect(pages).toEqual([]);
  });

  it('checks an index that loads the same resource indirectly as another page does directly', async () => {
    write({
      'shop/index.html': '<link href="css/main.css">', 'shop/css/main.css': '@import "./theme.css";',
      'shop/css/theme.css': 'body { background: url(../logo.svg) }', 'shop/logo.svg': '',
      'about.html': '<img src="shop/logo.svg">', 'index.html': '',
    });
    expect((await pagesAround(root, ['shop/logo.svg'])).sort()).toEqual(['about.html', 'shop/index.html']);
    const mayRead = (path: string) => path !== join(root, 'shop/css/theme.css');
    expect(await pagesAround(root, ['shop/logo.svg'], mayRead)).toEqual(['about.html']);
  });

  it('keeps a same-named script on a different site from displacing the index that uses it indirectly', async () => {
    write({
      'shop/index.html': '<script src="boot.js">', 'shop/boot.js': 'import "./app.js"', 'shop/app.js': '',
      'docs/index.html': '<script src="app.js">', 'docs/app.js': '',
    });
    expect(await pagesAround(root, ['shop/app.js'])).toEqual(['shop/index.html']);
  });

  it('resolves each changed resource from its page, including a nested site’s absolute paths', async () => {
    write({
      'index.html': '', 'shop/index.html': '', 'shop/main.css': '', 'shop/pages/item.html': '<link href=/main.css?v=2>',
      'shop/about.html': '<link href="./main.css">', 'docs/index.html': '<link href="main.css">', 'docs/main.css': '',
      'data/set one.json': '', 'shop/pages/more.html': '<script>fetch("../../data/set%20one.json#v")</script>',
    });
    expect((await pagesAround(root, ['shop/main.css', 'data/set one.json'])).sort()).toEqual(['shop/about.html', 'shop/pages/item.html', 'shop/pages/more.html']);
  });

  it.each([false, true])('checks /app.js at its former nested location (via module: %s)', async (module) => {
    const files = {
      'site/about.html': module ? '<script type="module" src="boot.js"></script>' : '<script src="/app.js"></script>',
      'site/boot.js': 'import "/app.js"', 'site/index.html': '<p>Unrelated</p>',
    };
    write(files);
    const w = window((m) => {
      const find = siteResolver(String(m['path']), new Set(Object.keys(files)), new Set(m['changed'] as string[]));
      return { ok: true, output: JSON.stringify({ missing: [find('/app.js')], faults: [] }) };
    });
    const { pages } = folderPages(root, w);
    expect(await pageFaults(pages, ['site/app.js'])).toEqual([
      { page: 'site/about.html', faults: ['It uses site/app.js, which is not there.'] },
    ]);
    expect(w.asked[0]?.['changed']).toEqual(['site/app.js']);
  });

  it('does not check a page when the removed script was shadowed by a root file', async () => {
    write({ 'site/about.html': '<script src="/app.js"></script>', 'app.js': 'root' });
    expect(await pagesAround(root, ['site/app.js'])).toEqual([]);
  });

  it('uses only missing, permitted dependencies for discovery and the window’s former locations', async () => {
    write({ 'index.html': '<script src="private.js"></script>', 'active.js': 'ok' });
    const allowed = (path: string) => path !== join(root, 'private.js');
    const hidden = ['private.js', '../outside.js', '/tmp/outside.js', '.env.js', 'node_modules/missing.js', 'gone.html', 'notes.md'];
    expect(await pagesAround(root, hidden, allowed)).toEqual([]);
    const w = window(() => ({ ok: true, output: JSON.stringify({ faults: [] }) }));
    const { pages } = folderPages(root, w);
    await pageFaults(pages, ['index.html', 'active.js', 'removed.css', ...hidden], undefined, undefined, allowed);
    expect(w.asked[0]?.['changed']).toEqual(['removed.css']);
    await pageFaults(pages, ['index.html', 'active.js', ...hidden], undefined, undefined, allowed);
    expect(w.asked[1]).not.toHaveProperty('changed');
  });

  it('excludes private pages from discovery even when touched or linked to a changed file', async () => {
    write({ 'index.html': '<p>Home</p>', 'private.html': '<link href="a.css">', 'protected.html': '<p>', 'a.css': '' });
    const w = window(() => ({ ok: true, output: JSON.stringify({ faults: [] }) }));
    const { pages } = folderPages(root, w);
    await pageFaults(pages, ['protected.html', 'a.css'], undefined, undefined, (path) => !/(private|protected)\.html$/.test(path));
    // The private page must not suppress the fallback to the site's index.
    expect(w.asked.map((m) => m['path'])).toEqual(['index.html']);
  });

  it('leaves inaccessible dependencies out of repairs while reporting missing files and independent errors', async () => {
    write({ 'index.html': '<link rel="stylesheet" href="private.css"><img src="gone.png">', 'private.css': 'p{ color: red }' });
    const missing = ['private.css', 'gone.png'];
    const w = window((m) => {
      const errors = ['SyntaxError: invalid expression'];
      const result = m['verifyMissing'] ? { missing, faults: errors } : { faults: [...missing.map((f) => `It uses ${f}, which is not there.`), ...errors] };
      return { ok: true, output: JSON.stringify(result) };
    });
    const { pages } = folderPages(root, w);
    const allowed = (path: string) => path !== join(root, 'private.css');
    expect(await pageFaults(pages, ['index.html'], undefined, undefined, allowed)).toEqual([
      { page: 'index.html', faults: ['It uses gone.png, which is not there.', 'SyntaxError: invalid expression'] },
    ]);
  });

  it('verifies explicit snapshot notes without discarding the picture, context or independent syntax errors', async () => {
    write({ 'shop.html': '<script src="private.js"></script>', 'private.js': 'function showMenu() {}' });
    const w = window((m) => {
      const syntaxErrors = ['SyntaxError: unexpected )'];
      const faults = ['ReferenceError: showMenu is not defined', ...syntaxErrors];
      const verified = { missing: ['private.js', 'missing.svg'], faults, syntaxErrors, context: 'Screen 2. Blocked cdn.test.' };
      return { ok: true, output: JSON.stringify({
        mime: 'image/png', data: 'eA==', width: 1, height: 1, notes: 'Missing private.js. ReferenceError: showMenu is not defined',
        ...(m['verifyMissing'] ? verified : {}),
      }) };
    });
    const { reader } = folderPages(root, w);
    const got = await reader('shop.html', { page: 2, mayRead: (p) => !p.endsWith('private.js') });
    expect(got?.bytes.toString()).toBe('x');
    expect(got?.notes).not.toMatch(/private\.js|showMenu|ReferenceError/);
    expect(got?.notes).toContain('Screen 2. Blocked cdn.test.');
    expect(got?.notes).toContain('not available to this preview');
    expect(got?.notes).toContain('SyntaxError: unexpected )');
    expect(got?.notes).toContain('- missing.svg');
    expect(w.asked[0]).toMatchObject({ path: 'shop.html', page: 2, verifyMissing: true });
    expect(w.asked[0]).not.toHaveProperty('press');
  });

  it('keeps ordinary notes when an explicit snapshot only has genuinely missing files', async () => {
    const w = window(() => ({ ok: true, output: JSON.stringify({
      mime: 'image/png', data: 'eA==', width: 1, height: 1, missing: ['lost.js'], notes: 'ReferenceError: menu',
    }) }));
    const got = await folderPages(root, w).reader('index.html', {});
    expect(got?.notes).toContain('ReferenceError: menu');
    expect(got?.notes).toContain('- lost.js');
    expect(got?.notes).not.toContain('not available to this preview');
  });

  it('ignores failures that depend on an unavailable script, while keeping independent syntax errors', async () => {
    write({ 'index.html': '<script src="private.js"></script><script>showMenu()</script>', 'private.js': 'function showMenu() {}' });
    const syntaxErrors = ['Uncaught SyntaxError: missing )'];
    const faults = ['ReferenceError: showMenu is not defined', 'SyntaxError: JSON parse failed', ...syntaxErrors];
    const { pages } = folderPages(root, window(() => ({ ok: true, output: JSON.stringify({
      missing: ['private.js', 'icons/real-missing.svg'], syntaxErrors, faults,
    }) })));
    expect(await pages.check('index.html', undefined, (p) => p !== join(root, 'private.js'))).toEqual([
      'It uses icons/real-missing.svg, which is not there.', ...syntaxErrors,
    ]);
  });

  it.skipIf(process.platform === 'win32')('never proposes replacing links or files left out of the scan', async () => {
    const deep = 'a/b/c/d/e/f/g/h/image.png';
    write({ 'index.html': '<img src="link.png">', 'icon.png': 'icon', [deep]: 'deep' });
    symlinkSync(join(root, 'icon.png'), join(root, 'link.png'));
    symlinkSync(join(root, 'a'), join(root, 'linked'));
    const { pages } = folderPages(root, window(() => ({ ok: true, output: JSON.stringify({
      missing: ['link.png', deep, 'linked/else.png', 'gone.png'], faults: [],
    }) })));
    expect(await pages.check('index.html')).toEqual(['It uses gone.png, which is not there.']);
  });

  it('leaves a previous failure unverified when a required script is unavailable', async () => {
    write({ 'index.html': '<script src="private.js"></script>', 'private.js': 'function showMenu() {}' });
    const pending = new Set(['index.html']);
    const { pages } = folderPages(root, window(() => ({ ok: true, output: JSON.stringify({
      missing: ['private.js'], faults: ['ReferenceError: showMenu is not defined'], syntaxErrors: [],
    }) })));
    expect(await pageFaults(pages, ['index.html'], undefined, pending, (p) => p !== join(root, 'private.js'))).toEqual([]);
    expect([...pending]).toEqual(['index.html']);
  });

  it('does not report success when the window omitted its page check', async () => {
    write({ 'index.html': '<p>Home</p>' });
    const { pages } = folderPages(root, window(() => ({ ok: true, output: '{}' })));
    const pending = new Set(['index.html']);
    expect(await pageFaults(pages, ['index.html'], undefined, pending)).toEqual([]);
    expect([...pending]).toEqual(['index.html']);
  });

  it('are opened in the window with their buttons pressed, by what the run may read', async () => {
    let may: boolean[] = [];
    const w = window((m) => { const its = lookOf(m['look'])!; may = [its.mayRead('/a'), its.mayRead('/secret')]; return { ok: true, output: JSON.stringify({ faults: ['x fails', 3] }) }; });
    const { pages } = folderPages(root, w);
    expect(await pages.check('index.html', undefined, (p) => p !== '/secret')).toEqual(['x fails']);
    expect(w.asked[0]).toMatchObject({ path: 'index.html', press: true });
    expect(may).toEqual([true, false]);
    expect(lookOf(w.asked[0]!['look'])).toBeUndefined();
    expect(w.events.listenerCount('site:looked')).toBe(0);
  });

  it('checks the explicitly named page before scanning for files it might use', async () => {
    const page = join(root, 'private.html');
    write({ 'private.html': '<p>Local only</p>' });
    let local = false;
    const w = window(() => ({ ok: local, output: JSON.stringify({ mime: 'image/png', data: 'eA==', width: 1, height: 1 }) }));
    const { reader } = folderPages(root, w);
    const image = await reader('private.html', { mayRead: (file, to) => {
      if (file === page && to !== 'scan') local = true;
      return local;
    } });
    expect(image?.width).toBe(1);
    expect(await reader('private.html', { mayRead: () => false })).toBeNull();
    expect(w.asked).toHaveLength(1);
  });

  it('say why not when the window is slow, gone or cannot', async () => {
    await expect(folderPages(root, window(() => null), 20).pages.check('a.html')).rejects.toThrow(/did not answer/);
    const leaving = window(() => { setImmediate(() => leaving.events.emit('disconnect')); return null; });
    await expect(folderPages(root, leaving).pages.check('a.html')).rejects.toThrow(/window closed/);
    await expect(folderPages(root, window(() => ({ ok: false, error: 'No such file here' }))).pages.check('a.html')).rejects.toThrow(/No such file/);
    const stop = AbortSignal.abort();
    await expect(folderPages(root, window(() => null)).pages.check('a.html', stop)).rejects.toThrow(/stopped/);
  });
});
