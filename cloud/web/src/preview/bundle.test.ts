import { describe, expect, it, vi } from 'vitest';
import { digest } from '../../../../src/preview/browser/digest';
import { MAX_SITE_BYTES, SITE, aroundImport, bundlePage, candidates, pageFor, resolveRef, sitePages } from '@cascade/preview';

const site = (files: Record<string, string>) => ({
  files: Object.entries(files).map(([path, text]) => ({ path, size: text.length })),
  read: vi.fn(async (path: string) => new TextEncoder().encode(files[path]!)),
});
const parsed = (html: string) => new DOMParser().parseFromString(html, 'text/html');
const decoded = (url: string) => atob(new URL(url).pathname.split(',')[1]!);

describe('the pages of a sandbox', () => {
  it('begins with index.html, highest first, and leaves out what packages brought', () => {
    expect(sitePages(['a.html', 'sub/index.html', 'index.html', 'node_modules/x/index.html', '.cache/index.html', 'b.txt', 'sub/z.htm'].map((path) => ({ path, size: 1 }))))
      .toEqual(['index.html', 'sub/index.html', 'a.html', 'sub/z.htm']);
  });

  it('resolves what a page names within the sandbox only', () => {
    expect(resolveRef('../img/a%20b.png?v=2#x', 'site/css/main.css')).toBe('site/img/a b.png');
    expect(resolveRef('/a.css', 'site/index.html')).toBe('a.css');
    for (const ref of ['https://a.test/x.js', '//a.test/x.js', 'data:text/css,', 'blob:x', '#top', '', '../../../etc/passwd', 'javascript:alert(1)']) expect(resolveRef(ref, 'site/index.html'), ref).toBeNull();
  });
});

describe('one page out of a site', () => {
  it('gives different files different module instances even when their bytes match', async () => {
    const code = 'export default {};';
    const { html } = await bundlePage('index.html', site({
      'index.html': '<script type="module">import "./a.js"; import "./b.js"; const name = "./lazy.js"; import(name);</script>',
      'a.js': code, 'b.js': code, 'lazy.js': code,
    }));
    const modules = JSON.parse(parsed(html).querySelector('script[type=importmap]')!.textContent!).imports as Record<string, string>;
    expect(new Set(['a.js', 'b.js', 'lazy.js'].map(path => modules[SITE + path])).size).toBe(3);
    for (const path of ['a.js', 'b.js']) {
      expect(modules['cascade-site/' + path]).toBe(modules[SITE + path]);
      expect(decoded(modules[SITE + path]!)).toBe(code);
    }
  });

  it('resolves static dependencies from a scoped URL used only by a computed import', async () => {
    const { html } = await bundlePage('index.html', site({
      'index.html': '<script type="importmap">{"imports":{"theme":"./light.js"},"scopes":{"./config.js?dark":{"theme":"./dark.js"}}}</script><script type="module">const mode = "dark"; import("./config.js?" + mode);</script>',
      'config.js': 'import "theme"; export default import.meta.url;',
      'light.js': '1', 'dark.js': '2',
    }));
    const modules = JSON.parse(parsed(html).querySelector('script[type=importmap]')!.textContent!).imports as Record<string, string>;
    expect(decoded(modules[SITE + 'config.js']!)).toContain('import "cascade-site/light.js"');
    expect(modules[SITE + 'config.js?dark']).toBeDefined();
    expect(decoded(modules[SITE + 'config.js?dark']!)).toBe('import "cascade-site/dark.js"; export default "' + SITE + 'config.js?dark";');
  });

  it('matches an import-map scope against the whole module URL, including the query', async () => {
    const { html } = await bundlePage('index.html', site({
      'index.html': '<script type="importmap">{"imports":{"theme":"./light.js"},"scopes":{"./@shop/config+.js?dark":{"theme":"./dark.js"}}}</script><script type="module">import "./@shop/config+.js?dark";</script>',
      '@shop/config+.js': 'import "theme"; import(name);',
      'light.js': '1', 'dark.js': '2',
    }));
    const modules = JSON.parse(parsed(html).querySelector('script[type=importmap]')!.textContent!).imports as Record<string, string>;
    const url = modules['cascade-site/@shop/config+.js?dark']!;
    expect(decoded(url)).toContain('import "cascade-site/dark.js"');
    expect(modules[SITE + '@shop/config+.js?dark']).toBe(url);
  });

  it('reads a module once but keeps its query and fragment in each identity and import.meta.url', async () => {
    const source = site({
      'index.html': '<script type="importmap">{"imports":{"alias":"./config.js?value=a#one"}}</script><script type="module" src="config.js?value=a#one"></script><script type="module">import "alias"; import "./config.js?value=b#two"; import("./config.js?value=a#two"); import(name);</script>',
      'config.js': 'export default import.meta.url; import "./same.js?value=a"; import "./same.js?value=b";',
      'same.js': 'window.count++;',
    });
    const { html, missing } = await bundlePage('index.html', source);
    const doc = parsed(html);
    const modules = JSON.parse(doc.querySelector('script[type=importmap]')!.textContent!).imports as Record<string, string>;
    expect(missing).toEqual([]);
    expect(source.read.mock.calls.filter(([path]) => path === 'config.js')).toHaveLength(1);
    expect(doc.querySelector('script[type=module]')!.textContent).toBe('import "cascade-site/config.js?value=a#one";');
    for (const suffix of ['?value=a#one', '?value=b#two', '?value=a#two']) {
      const url = modules['cascade-site/config.js' + suffix]!;
      expect(modules[SITE + 'config.js' + suffix]).toBe(url);
      expect(decoded(url)).toContain('export default "' + SITE + 'config.js' + suffix + '"');
    }
    expect(modules['cascade-site/same.js?value=a']).not.toBe(modules['cascade-site/same.js?value=b']);
  });

  it.each(['localStorage', 'sessionStorage'] as const)('exposes the keys of %s to the in operator', async (name) => {
    const { html } = await bundlePage('index.html', site({ 'index.html': '<p>Menu</p>' }));
    const frame = document.body.appendChild(document.createElement('iframe'));
    try {
      // Run the preview's script in its own window. jsdom lacks these SVG constructors.
      const w = frame.contentWindow as Window & typeof globalThis;
      Object.assign(w, { SVGImageElement: class {}, SVGUseElement: class {} });
      w.eval(parsed(html).querySelector('script')!.textContent!);
      const store = w[name];
      expect('theme' in store).toBe(false);
      store.setItem('theme', '');
      expect('theme' in store).toBe(true);
      store.removeItem('theme');
      expect('theme' in store).toBe(false);
      store['theme'] = 'dark';
      expect('theme' in store).toBe(true);
      store.clear();
      expect('theme' in store).toBe(false);
      for (const key of ['length', 'getItem', 'setItem', 'removeItem', 'key', 'clear']) expect(key in store, key).toBe(true);
    } finally { frame.remove(); }
  });

  it('puts styles, their imports and pictures into it', async () => {
    const { html, missing } = await bundlePage('site/index.html', site({
      'site/index.html': '<link rel="stylesheet" href="/css/main.css" media="screen"><img src="a.png" srcset="a.png 1x, b.png 2x"><img src="gone.png"><div style="background:url(a.png)"></div>',
      'site/css/main.css': '@import url("base.css") print; h1{background:url(../a.png)} i{background:url(https://cdn.test/x.png)}',
      'site/css/base.css': '@import "main.css"; body{margin:0}', 'site/a.png': 'AAA', 'site/b.png': 'BBB',
    }));
    const doc = parsed(html);
    const link = doc.querySelector('link')!;
    expect(link.media).toBe('screen');
    const css = { textContent: decoded(link.href) };
    expect([...doc.querySelectorAll('[data-cascade-file]')].map((el) => [el.tagName, el.getAttribute('data-cascade-file')])).toEqual([['LINK', 'site/css/main.css'], ['IMG', 'site/a.png']]);
    expect(css.textContent).toContain('@media print{');
    expect(css.textContent).toContain('body{margin:0}');
    expect(css.textContent).toContain(`url("data:image/png;base64,${btoa('AAA')}")`);
    expect(css.textContent).toContain('url(https://cdn.test/x.png)');
    const [img, gone] = doc.querySelectorAll('img');
    expect(decoded(img!.getAttribute('src')!)).toBe('AAA');
    expect(img!.srcset).toBe(`data:image/png;base64,${btoa('AAA')} 1x, data:image/png;base64,${btoa('BBB')} 2x`);
    expect(gone!.getAttribute('src')).toBe('data:,');
    expect(doc.querySelector('div')!.getAttribute('style')).toContain('data:image/png');
    expect(missing).toEqual(['site/gone.png']);
  });

  it('wires modules by an import map, and keeps scripts from ending early', async () => {
    const { html } = await bundlePage('index.html', site({
      'index.html': '<script type="module" src="js/a.js"></script><script src="js/plain.js" defer></script><script type="module">import "./js/b.js"; const s = "x";</script>',
      'js/a.js': 'import { b } from "./b.js"; import React from "react"; const c = import("./c.js");', 'js/b.js': 'import "./a.js"; export const b = "</script>";', 'js/c.js': 'export default 1', 'js/plain.js': 'let x',
    }));
    const doc = parsed(html);
    const { imports } = JSON.parse(doc.querySelector('script[type=importmap]')!.textContent!) as { imports: Record<string, string> };
    expect(Object.keys(imports).sort()).toEqual(['cascade-site/js/a.js', 'cascade-site/js/b.js', 'cascade-site/js/c.js']);
    expect(decoded(imports['cascade-site/js/a.js']!)).toBe('import { b } from "cascade-site/js/b.js"; import React from "react"; const c = import("cascade-site/js/c.js");');
    const [src, inline] = [...doc.querySelectorAll('script[type=module]')];
    expect(src!.textContent).toBe('import "cascade-site/js/a.js";');
    expect(inline!.textContent).toContain('import "cascade-site/js/b.js"');
    expect(doc.querySelector('script[defer]')!.getAttribute('src')).toMatch(/^data:text\/javascript/);
    // The map stands before the first module, and what runs beside the page before all of it.
    const order = [...doc.querySelectorAll('script')].map((s) => s.type);
    expect(order.slice(0, 2)).toEqual(['', 'importmap']);
  });

  it('keeps every JavaScript MIME type external and resolves its imports from the script', async () => {
    const types = ['application/ecmascript', 'application/javascript', 'application/x-ecmascript', 'application/x-javascript',
      'text/ecmascript', 'text/javascript', 'text/javascript1.0', 'text/javascript1.1', 'text/javascript1.2', 'text/javascript1.3',
      'text/javascript1.4', 'text/javascript1.5', 'text/jscript', 'text/livescript', 'text/x-ecmascript', 'text/x-javascript'];
    const { html, files, missing } = await bundlePage('index.html', site({
      'index.html': types.map(type => `<script type=" ${type.toUpperCase()} " defer src="js/main.js"></script>`).join('') +
        '<script id="data" type="text/javascript-template" src="template.txt"></script>',
      'js/main.js': 'import("./dep.js");', 'js/dep.js': 'export default 1;', 'template.txt': 'template',
    }));
    expect(files).toContain('js/dep.js');
    expect(missing).toEqual([]);
    const doc = parsed(html);
    const scripts = doc.querySelectorAll('script[defer][src]');
    expect(scripts).toHaveLength(types.length);
    for (const script of scripts) expect(decoded(script.getAttribute('src')!)).toBe('import("cascade-site/js/dep.js");');
    expect(doc.querySelector('#data')!.textContent).toBe('template');
  });

  it('recognizes module types with mixed case and ASCII whitespace without changing them', async () => {
    const { html, files, missing } = await bundlePage('index.html', site({
      'index.html': '<script type="IMPORTmap">{"imports":{"extra":"./other.js"}}</script><script id="main" type="MODULE" src="js/main.js"></script><script id="inline" type=" \tMoDuLe\n">import "extra";</script>',
      'js/main.js': 'import "./dep.js";', 'js/dep.js': 'export const n = 1;', 'other.js': '',
    }));
    expect(files.sort()).toEqual(['index.html', 'js/dep.js', 'js/main.js', 'other.js']);
    expect(missing).toEqual([]);
    const doc = parsed(html);
    const map = JSON.parse(doc.querySelector('script[type=importmap]')!.textContent!).imports as Record<string, string>;
    expect(decoded(map['cascade-site/js/main.js']!)).toBe('import "cascade-site/js/dep.js";');
    expect(doc.querySelector('#main')!.textContent).toBe('import "cascade-site/js/main.js";');
    expect(doc.querySelector('#main')!.getAttribute('type')).toBe('MODULE');
    expect(doc.querySelector('#inline')!.getAttribute('type')).toBe(' \tMoDuLe\n');
    expect(doc.querySelector('#inline')!.textContent).toBe('import "cascade-site/other.js";');
  });

  it('discovers a worker resolved beside the original module, including a mapped name', async () => {
    const { html, files, missing } = await bundlePage('site/index.html', site({
      'site/index.html': '<script type="importmap">{"imports":{"job":"./jobs/work.js"}}</script><script type="module" src="js/main.js"></script>',
      'site/js/main.js': 'new Worker(import.meta.resolve("./worker.js")); new Worker(import.meta.resolve("job"));',
      'site/js/worker.js': 'postMessage(1);', 'site/jobs/work.js': 'postMessage(2);',
    }));
    const map = JSON.parse(parsed(html).querySelector('script[type=importmap]')!.textContent!).imports as Record<string, string>;
    expect(decoded(map['cascade-site/site/js/main.js']!)).not.toContain('import.meta.resolve');
    expect(files).toEqual(expect.arrayContaining(['site/js/worker.js', 'site/jobs/work.js']));
    expect(missing).toEqual([]);
  });

  it('discovers worker paths with queries and keeps resolved binary files in their own format', async () => {
    const { html, files, missing } = await bundlePage('site/index.html', site({
      'site/index.html': '<script type="importmap">{"imports":{"binary":"./models/cat.wasm","unused":"./unused.js"}}</script><script type="module" src="js/main.js"></script>',
      'site/js/main.js': 'new Worker(import.meta.resolve("./worker.js?mode=dark")); fetch(import.meta.resolve("binary"));',
      'site/js/worker.js': 'postMessage(1);', 'site/models/cat.wasm': 'raw', 'site/unused.js': 'import "./absent.js";',
    }));
    expect(files).toContain('site/js/worker.js');
    expect(html).toContain('data:application/wasm;base64,cmF3');
    expect(files).not.toContain('site/unused.js');
    expect(missing).toEqual([]);
  });

  it('uses the decoded name of escaped imports and re-exports when finding files', async () => {
    const { html, files, missing } = await bundlePage('index.html', site({
      'index.html': '<script type="module" src="js/main.js"></script>',
      'js/main.js': String.raw`import './de\u0070.js'; export * from "./\x61.js"; import('./c\u{6f}de.js');`,
      'js/dep.js': 'export const dep = 1;', 'js/a.js': 'export const a = 2;', 'js/code.js': 'export {}',
    }));
    const map = JSON.parse(parsed(html).querySelector('script[type=importmap]')!.textContent!).imports as Record<string, string>;
    expect(decoded(map['cascade-site/js/main.js']!)).toBe('import "cascade-site/js/dep.js"; export * from "cascade-site/js/a.js"; import("cascade-site/js/code.js");');
    expect(files).toEqual(expect.arrayContaining(['js/dep.js', 'js/a.js', 'js/code.js']));
    expect(missing).toEqual([]);
  });

  it('finds imports as a browser does, and changes no other text', async () => {
    const code = `import { x } from /* helper */ './x.js';
export * from "./y.js";
const label = 'import "./x.js"'; // import './x.js'
const all = \`from './x.js' \${import(\`./y.js\`)}\`;
const re = /["'] import '.\\/x.js'/;
import(/* webpackChunkName: "y" */ './y.js');
import data from './d.json' with { type: 'json' };
import(name); import('left-pad'); import.meta.url;`;
    const { html, missing } = await bundlePage('index.html', site({ 'index.html': '<script type="module" src="a.js"></script>', 'a.js': code, 'x.js': 'export const x = 1', 'y.js': '', 'd.json': '{"a":1}' }));
    const { imports } = JSON.parse(parsed(html).querySelector('script[type="importmap"]')!.textContent!) as { imports: Record<string, string> };
    expect(decoded(imports['cascade-site/a.js']!)).toBe(code
      .replace("/* helper */ './x.js'", '/* helper */ "cascade-site/x.js"').replace('* from "./y.js"', '* from "cascade-site/y.js"')
      .replace('import(`./y.js`)', 'import("cascade-site/y.js")').replace(`"y" */ './y.js'`, '"y" */ "cascade-site/y.js"').replace('import.meta.url', '"https://site.invalid/a.js"')
      .replace("data from './d.json'", 'data from "cascade-site/d.json"').replace('import(name)', 'import(globalThis.cascadeImport(name, "https://site.invalid/a.js"))'));
    expect(imports['cascade-site/d.json']).toMatch(/^data:application\/json/);
    expect(missing).toEqual([]);
  });

  it('gives plain scripts the modules they load, and leaves a broken one as it is', async () => {
    const { html } = await bundlePage('index.html', site({ 'index.html': `<script>import('./app.js')</script><script src="js/main.js"></script><script>import( './app.js' </script>`, 'app.js': '1', 'js/main.js': 'import("./more.js")', 'js/more.js': '2' }));
    const page = parsed(html);
    expect(Object.keys((JSON.parse(page.querySelector('script[type="importmap"]')!.textContent!) as { imports: object }).imports).sort()).toEqual(['cascade-site/app.js', 'cascade-site/js/more.js']);
    expect(html).toContain('<script>import("cascade-site/app.js")</script>');
    expect(html).toContain("<script>import( './app.js' </script>");
    expect(atob(page.querySelector('script[src]')!.getAttribute('src')!.split(',')[1]!)).toBe('import("cascade-site/js/more.js")');
  });

  it('is not held up by a script made of comments', async () => {
    const odd = `import(${'/**//*'.repeat(20_000)}x)`;
    const begun = performance.now();
    await bundlePage('index.html', site({ 'index.html': `<script>${odd}</script><script>import(${'/**/'.repeat(20_000)}'./a.js'${'/**/'.repeat(20_000)}+1)</script>`, 'a.js': '' }));
    expect(performance.now() - begun).toBeLessThan(2_000);
  });

  it('knows what a page does on a click, and which part of a picture is meant', async () => {
    const { html, files } = await bundlePage('index.html', site({
      'index.html': `<button onclick="fetch('data.json').then(show); import('./more.js')">x</button><img src="icons.svg#check"><img style="background:url(icons.svg?v=1#cross)">`,
      'data.json': '{"a":1}', 'more.js': '', 'icons.svg': '<svg/>',
    }));
    expect(files.sort()).toEqual(['data.json', 'icons.svg', 'index.html', 'more.js']);
    const page = parsed(html);
    expect(page.querySelector('button')!.getAttribute('onclick')).toBe(`fetch('data.json').then(show); import("cascade-site/more.js")`);
    expect(page.querySelector('img')!.getAttribute('src')).toBe(`data:image/svg+xml;base64,${btoa('<svg/>')}#check`);
    expect(page.querySelectorAll('img')[1]!.getAttribute('style')).toMatch(/#cross"\)$/);
  });

  it('finds the page that a link means', () => {
    const pages = ['index.html', 'about.html', 'blog/index.html'];
    expect(['', 'about', 'about.html', 'blog', 'gone'].map((p) => pageFor(pages, p))).toEqual(['index.html', 'about.html', 'about.html', 'blog/index.html', undefined]);
    expect(pageFor(['.html', 'x.html'], '')).toBeUndefined();
    const old = ['index.htm', 'docs/index.htm', 'news.htm'];
    expect(['', 'docs', 'news'].map((p) => pageFor(old, p))).toEqual(old);
  });

  it('leaves a script that begins as a comment, and still ends it where it ends', async () => {
    const script = `<!--\nout.push(1);\nconst script = 2, text = '<!-- <script>', is = /<script/.test(text);\nout.push(text, is, 1<script);\n//-->`;
    const { html } = await bundlePage('index.html', site({ 'index.html': `<script src="a.js"></script><script type="text/babel" src="b.js"></script><p id="after"></p>`, 'a.js': '1', 'b.js': script }));
    const page = new DOMParser().parseFromString(html, 'text/html');
    expect(page.querySelector('#after')).not.toBeNull();
    const code = page.querySelector('script[type="text/babel"]')!.textContent!;
    expect(code.startsWith('<!--\n')).toBe(true);
    const out: unknown[] = [];
    new Function('out', code)(out);
    expect(out).toEqual([1, '<!-- <script>', true, true]);
  });

  it('shares the cached entry source only when a script asks for it', async () => {
    const source = async (code: string) => {
      const files = site({ 'site/index.html': `<a href="index.html">Back to home</a><script>${code}</script>` });
      const { html } = await bundlePage('site/index.html', files);
      expect(files.read).toHaveBeenCalledTimes(1);
      return parsed(html).querySelector('script')!.textContent!;
    };
    expect(await source('fetch("index.html")')).toContain('Back to home');
    expect(await source('console.log("hello")')).not.toContain('Back to home');
  });

  it('hands over the pictures and data that scripts name, and only those', async () => {
    const { html } = await bundlePage('index.html', site({
      'index.html': '<script src="app.js"></script>', 'app.js': 'fetch("data/items.json")', 'data/items.json': '[{"img":"img/bread.png"}]', 'data/secret.json': '{"k":1}', 'img/bread.png': 'B', 'img/other.png': 'O',
    }));
    const beside = parsed(html).querySelector('script')!.textContent!;
    expect(beside).toContain('"data/items.json"');
    expect(beside).toContain('"img/bread.png":"data:image/png');
    expect(beside).not.toContain('secret');
    // All of a folder that the page names, as long as they are few: a script may put the rest together.
    expect(beside).toContain('"img/other.png"');
    const many = site({ 'index.html': '<script>"img/" + "a.png"</script>', 'img/a.png': 'A', 'img/b.png': 'B' });
    many.files[2]!.size = 5 * 1024 * 1024;
    const some = parsed((await bundlePage('index.html', many)).html).querySelector('script')!.textContent!;
    expect(some).toContain('"img/a.png"');
    expect(some).not.toContain('"img/b.png"');
  });

  it('takes nothing of the sandbox that the page does not name, and says what it took', async () => {
    const all = { 'attached/me.jpg': 'M', 'attached/hero.png': 'H', 'attached/notes.json': 'N', 'charts/x.png': 'X', 'private.png': 'P', 'hero.png': 'S', 'cat.png': 'C', 'sprites/run1.png': 'R', 'notes.json': '{}' };
    const code = 'hero.src = "hero.png"; fetch("notes.json"); for (const n of ["cat"]) add(n + ".png"); run.src = "sprites/run" + 1 + ".png"';
    const taken = async (entry: string, text: string, more = {}) => (await bundlePage(entry, site({ ...all, ...more, [entry]: `<script>${text}</script>` }))).files.sort();
    expect(await taken('index.html', code)).toEqual(['cat.png', 'hero.png', 'index.html', 'notes.json', 'sprites/run1.png']);
    // An attachment by its own path alone, not with its folder, nor because another file has its name.
    expect(await taken('index.html', 'a.src = "attached/me.jpg"')).toEqual(['attached/me.jpg', 'index.html']);
    expect(await taken('site/index.html', 'a.src = "../attached/me.jpg"')).toEqual(['attached/me.jpg', 'site/index.html']);
    expect(await taken('index.html', 'a.src = "attached/" + name')).toEqual(['index.html']);
    // A page of its own folder takes nothing from around it, and an address elsewhere names no file here.
    expect(await taken('site/index.html', 'a.src = "logo.png"; b = "https://x.test/charts/x.png"', { 'site/logo.png': 'L' })).toEqual(['site/index.html', 'site/logo.png']);
    expect((await bundlePage('index.html', site({ ...all, 'index.html': '<a href="attached/a.html"></a><script>1</script>', 'attached/a.html': '' }))).html).toContain('"pages":["index.html"]');
  });

  it('hands over what a page shares with others beside its folder', async () => {
    const { html } = await bundlePage('site/pages/about.html', site({
      'site/pages/about.html': '<img id="i"><script>fetch("../data.json"); i.src = "../img/logo.png"</script>', 'site/data.json': '{}', 'site/img/logo.png': 'L', 'site/node_modules/x/data.json': 'no',
    }));
    const beside = parsed(html).querySelector('script')!.textContent!;
    expect(beside).toContain('"site/data.json"');
    expect(beside).toContain('"site/img/logo.png":"data:image/png');
    expect(beside).not.toContain('node_modules');
  });

  it('reads a srcset with and without spaces, and leaves commas within an address', () => {
    expect(candidates('small.png 1x,large.png 2x')).toEqual([{ ref: 'small.png', size: '1x' }, { ref: 'large.png', size: '2x' }]);
    expect(candidates(' a.png, b.png 300w ,data:image/png;base64,AA== 2x')).toEqual([{ ref: 'a.png', size: '' }, { ref: 'b.png', size: '300w' }, { ref: 'data:image/png;base64,AA==', size: '2x' }]);
    expect(candidates('')).toEqual([]);
  });

  it('follows the names of the page\'s own import map to files of the site', async () => {
    const { html, missing } = await bundlePage('site/index.html', site({
      'site/index.html': '<script type="importmap">{"imports":{"helper":"./js/helper.js","lib/":"./vendor/","far":"https://cdn.test/far.js"}}</script><script type="module">import { h } from "helper"; import "lib/a.js"; import "far"; import "unknown";</script>',
      'site/js/helper.js': 'import "lib/a.js"; export const h = 1', 'site/vendor/a.js': 'export {}',
    }));
    const doc = parsed(html);
    expect(doc.querySelectorAll('script[type=importmap]')).toHaveLength(1);
    const { imports } = JSON.parse(doc.querySelector('script[type=importmap]')!.textContent!) as { imports: Record<string, string> };
    expect(imports['far']).toBe('https://cdn.test/far.js');
    expect(decoded(imports['cascade-site/site/js/helper.js']!)).toBe('import "cascade-site/site/vendor/a.js"; export const h = 1');
    expect(doc.querySelector('script[type=module]')!.textContent).toBe('import { h } from "cascade-site/site/js/helper.js"; import "cascade-site/site/vendor/a.js"; import "far"; import "unknown";');
    expect(missing).toEqual([]);
  });

  it('knows a page that has to be built or filled in first', async () => {
    const unbuilt = async (files: Record<string, string>) => (await bundlePage('index.html', site(files))).unbuilt;
    expect(await unbuilt({ 'index.html': '<script type="module" src="/src/main.tsx"></script>', 'src/main.tsx': 'x' })).toBe(true);
    expect(await unbuilt({ 'index.html': '<script type="module">import React from "react"</script>' })).toBe(true);
    // Markup in a script is no JavaScript: with a package's name it is a build's, without one it is a mistake.
    expect(await unbuilt({ 'index.html': '<script type="module" src="a.js"></script>', 'a.js': 'import React from "react"; export default () => <p>x</p>' })).toBe(true);
    expect(await unbuilt({ 'index.html': '<script type="module" src="a.js"></script>', 'a.js': 'import x from "./x.js"; export default () => <p>x</p>', 'x.js': '' })).toBe(false);
    expect(await unbuilt({ 'index.html': '<script type="module" src="main.js"></script>', 'main.js': 'import "./style.css"', 'style.css': 'a{}' })).toBe(true);
    // Native CSS modules have been bundled already. They need no build.
    for (const code of ["import sheet from './style.css' with { type: 'css' }", "await import('./style.css', { with: { type: 'css' } })"]) {
      expect(await unbuilt({ 'index.html': `<script type="module">${code}</script>`, 'style.css': 'a{}' }), code).toBe(false);
    }
    expect(await unbuilt({ 'index.html': '<p>{{ user.name }}</p>' })).toBe(true);
    expect(await unbuilt({ 'index.html': '<h1><?php echo 1 ?></h1>' })).toBe(true);
    expect(await unbuilt({ 'index.html': '<p title="{{ x }}"><% if (y) %></p>' })).toBe(true);
    expect(await unbuilt({ 'index.html': '<script>const t = "<% x %> {{ y }}"</script >' })).toBe(false);
    expect(await unbuilt({ 'index.html': '<script type="module">import "https://cdn.test/a.js"; import "./a.js"; const t = `{{x}}`</script>', 'a.js': '' })).toBe(false);
  });

  it('reports unavailable browser features and worker ordering as preview limits, separate from script errors', async () => {
    const { html } = await bundlePage('index.html', site({
      'index.html': '<script>new Worker("a.js", { type: "module" })</script>',
      'a.js': 'import { n } from "./b.js"; export function read() { return n; }',
      'b.js': 'import { read } from "./a.js"; export let n = 1; n++;',
    }));
    const doc = parsed(html);
    const frame = document.body.appendChild(document.createElement('iframe'));
    const post = vi.spyOn(frame.contentWindow!.parent.parent, 'postMessage').mockImplementation(() => {});
    try {
      // Run the preview's own script in a separate window. jsdom has no workers or SVG images.
      const w = frame.contentWindow as Window & typeof globalThis;
      Object.assign(w, { SVGImageElement: class {}, SVGUseElement: class {}, Worker: class extends w.EventTarget { terminate() {} } });
      const created: string[] = [], revoked: string[] = [];
      w.URL.createObjectURL = () => {
        const url = 'blob:test-' + created.length;
        created.push(url);
        return url;
      };
      w.URL.revokeObjectURL = (url) => { revoked.push(url); };
      w.document.head.append(w.document.importNode(doc.querySelector('script[type=importmap]')!, true));
      w.eval(doc.querySelector('script')!.textContent!);
      expect([w.indexedDB, w.caches, w.confirm('OK?'), w.prompt('Name?'), w.alert('Hi')]).toEqual([undefined, undefined, false, null, undefined]);
      const worker = new w.Worker('a.js', { type: 'module' });
      expect(created.length).toBeGreaterThan(0);
      worker.terminate();
      expect(revoked.sort()).toEqual(created.sort());
      w.dispatchEvent(new w.ErrorEvent('error', { message: 'Script failed' }));
      const notices = post.mock.calls.map(([msg]) => msg).filter((m) => m.t === 'problem');
      expect(notices.map((m) => m.text)).toEqual(['IndexedDB', 'cache storage', 'confirm(', 'prompt(', 'alert(', 'may start earlier', 'Script failed'].map((text) => expect.stringContaining(text)));
      expect(notices.map((m) => m.kind)).toEqual(['server', 'server', 'server', 'server', 'server', 'server', 'error']);
    } finally {
      post.mockRestore();
      frame.remove();
    }
  });

  it('combines import maps in order and keeps the first mapping for each normalized name', async () => {
    const { html, files, missing } = await bundlePage('site/index.html', site({
      'site/index.html': `<script type="importmap">{"imports":{"theme":"./first.js","./js/alias.js":"./a.js"}}</script>
        <script type="importmap">broken</script>
        <script type="importmap">{"imports":{"theme":"./wrong.js","/site/js/alias.js":"./wrong.js","lib/":"./library/"}}</script>
        <script type="module" src="js/main.js"></script>`,
      'site/js/main.js': 'import "theme"; import "./alias.js"; import "lib/part.js";',
      'site/first.js': '1', 'site/a.js': '2', 'site/library/part.js': '3',
    }));
    const maps = parsed(html).querySelectorAll('script[type=importmap]');
    expect(maps).toHaveLength(1);
    const imports = JSON.parse(maps[0]!.textContent!).imports as Record<string, string>;
    expect(imports['/site/js/alias.js']).toBeUndefined();
    expect(decoded(imports['cascade-site/site/js/main.js']!)).toBe('import "cascade-site/site/first.js"; import "cascade-site/site/a.js"; import "cascade-site/site/library/part.js";');
    expect(files).toContain('site/library/part.js');
    expect(missing).toEqual([]);
  });

  it('merges equivalent scopes across import maps for static and computed imports', async () => {
    const { html, missing } = await bundlePage('site/index.html', site({
      'site/index.html': `<script type="importmap">{"scopes":{"./js/":{"a":"./first.js"}}}</script>
        <script type="IMPORTMAP">{"imports":{"b":"./top.js"},"scopes":{"/site/js/":{"a":"./wrong.js","b":"./second.js"},"./js/deep/":{"a":"./deep.js"}}}</script>
        <script type="module" src="js/main.js"></script>`,
      'site/js/main.js': 'import "a"; import "b"; import(name);',
      'site/first.js': '1', 'site/second.js': '2', 'site/deep.js': '3', 'site/top.js': '4',
    }));
    const imports = JSON.parse(parsed(html).querySelector('script[type=importmap]')!.textContent!).imports as Record<string, string>;
    expect(decoded(imports['cascade-site/site/js/main.js']!)).toContain('import "cascade-site/site/first.js"; import "cascade-site/site/second.js";');
    const given = /"names":(\[.*?\]\]),"drawings"/.exec(html)![1]!;
    expect(JSON.parse(given)).toEqual([
      [SITE + 'site/js/deep/', { a: 'cascade-site/site/deep.js' }],
      [SITE + 'site/js/', { a: 'cascade-site/site/first.js', b: 'cascade-site/site/second.js' }],
      ['', { b: 'cascade-site/site/top.js' }],
    ]);
    expect(missing).toEqual([]);
  });

  it('resolves remote URL aliases before a local module loses its base URL', async () => {
    const imports = {
      './js/alias.js': 'https://cdn.test/real.js', './js/lib/': '//cdn.test/v2/',
      '/old.js': 'https://cdn.test/new.js', 'https://old.test/a.js': 'https://cdn.test/a.js',
      pkg: 'https://cdn.test/pkg.js', 'vendor/': 'https://cdn.test/vendor/',
    };
    const { html, missing } = await bundlePage('index.html', site({
      'index.html': `<script type="importmap">${JSON.stringify({ imports })}</script><script type="module" src="js/main.js"></script>`,
      'js/main.js': 'import "./alias.js"; import("../js/lib/item.js?v=1#part"); export * from "/old.js"; import("https://old.test/a.js"); import "pkg"; import("vendor/x.js");',
    }));
    const map = JSON.parse(parsed(html).querySelector('script[type=importmap]')!.textContent!).imports as Record<string, string>;
    expect(decoded(map['cascade-site/js/main.js']!)).toBe('import "https://cdn.test/real.js"; import("https://cdn.test/v2/item.js?v=1#part"); export * from "https://cdn.test/new.js"; import("https://cdn.test/a.js"); import "pkg"; import("vendor/x.js");');
    expect(map).toMatchObject(imports);
    expect(missing).toEqual([]);
  });

  it('applies a remote alias only once even if its destination also has an import-map entry', async () => {
    const imports = { './alias.js': 'https://a.test/x.js', './lib/': 'https://a.test/', 'https://a.test/x.js': 'https://b.test/y.js' };
    const { html } = await bundlePage('index.html', site({
      'index.html': `<script type="importmap">${JSON.stringify({ imports })}</script><script type="module" src="js/main.js"></script>`,
      'js/main.js': 'import "../alias.js"; import("../lib/x.js"); import "https://a.test/x.js"; import(name);',
    }));
    const map = JSON.parse(parsed(html).querySelector('script[type=importmap]')!.textContent!).imports as Record<string, string>;
    expect(map).toMatchObject(imports);
    expect(decoded(map['cascade-site/js/main.js']!)).toContain(`import "${SITE}alias.js"; import("${SITE}lib/x.js"); import "https://b.test/y.js";`);
    const given = /"names":(\[.*?\]\]),"drawings"/.exec(html)![1]!;
    expect(JSON.parse(given)).toEqual([['', { [SITE + 'alias.js']: SITE + 'alias.js', [SITE + 'lib/']: SITE + 'lib/', 'https://a.test/x.js': 'https://b.test/y.js' }]]);
  });

  it('keeps scoped destinations separate from global aliases for the same URL', async () => {
    const imports = { 'https://a.test/x.js': 'https://b.test/y.js' };
    const scopes = { './js/': { theme: 'https://a.test/x.js', 'lib/': 'https://a.test/' } };
    const { html } = await bundlePage('site/index.html', site({
      'site/index.html': `<script type="importmap">${JSON.stringify({ imports, scopes })}</script><script type="module" src="js/main.js"></script>`,
      'site/js/main.js': 'import "theme"; import(name);',
    }));
    const map = JSON.parse(parsed(html).querySelector('script[type=importmap]')!.textContent!).imports as Record<string, string>;
    const specifier = decoded(map['cascade-site/site/js/main.js']!).split('"')[1]!;
    expect(map[specifier]).toBe('https://a.test/x.js');
    const given = JSON.parse(/"names":(\[.*?\]\]),"drawings"/.exec(html)![1]!);
    expect(map[given[0][1]['lib/']]).toBe('https://a.test/');
    expect(map).toMatchObject(imports);
  });

  it('keeps the same remote prefix for an import whose path is computed at runtime', async () => {
    const { html } = await bundlePage('index.html', site({
      'index.html': '<script type="importmap">{"imports":{"./js/lib/":"//cdn.test/v2/"}}</script><script type="module" src="js/main.js"></script>',
      'js/main.js': 'const part = "item"; import("./lib/" + part + ".js");',
    }));
    const given = /"names":(\[.*?\]\]),"drawings"/.exec(html)![1]!;
    expect(JSON.parse(given)).toEqual([['', { [SITE + 'js/lib/']: 'https://cdn.test/v2/' }]]);
  });

  it('puts in the pictures of a drawing', async () => {
    const { html, missing } = await bundlePage('index.html', site({ 'index.html': '<svg><image href="a.png"/><image xlink:href="b.png"/><image href="gone.png"/><use href="#x"/></svg>', 'a.png': 'A', 'b.png': 'B' }));
    const [a, b, gone] = [...parsed(html).querySelectorAll('image')];
    expect([decoded(a!.getAttribute('href')!), decoded(b!.getAttribute('xlink:href')!), gone!.getAttribute('href')]).toEqual(['A', 'B', 'data:,']);
    expect(missing).toEqual(['gone.png']);
  });

  it('leaves no frame in it, wherever one stands', async () => {
    const { html } = await bundlePage('index.html', site({ 'index.html': '<iframe srcdoc="<script>1</script>"></iframe><IFRAME src="https://a.test"></IFRAME><template><iframe></iframe></template><svg><foreignObject><iframe></iframe></foreignObject></svg><object data="x"></object><embed src="x"><p title="a"><iframe-like>stays</iframe-like>' }));
    expect(html).not.toMatch(/<(iframe|object|embed)[\s>]/i);
    expect(html).toContain('<iframe-like>stays</iframe-like>');
    expect(html).toContain('<p title="a">');
  });

  it('keeps the layer, the condition and the media of an import', () => {
    expect(aroundImport('', 'a{}')).toBe('a{}');
    expect(aroundImport(' print and (color)', 'a{}')).toBe('@media print and (color){a{}}');
    expect(aroundImport('layer(theme.base)', 'a{}')).toBe('@layer theme.base{a{}}');
    expect(aroundImport('layer', 'a{}')).toBe('@layer {a{}}');
    expect(aroundImport('supports(display: grid)', 'a{}')).toBe('@supports (display: grid){a{}}');
    expect(aroundImport('supports(not (display: grid)) screen', 'a{}')).toBe('@media screen{@supports not (display: grid){a{}}}');
    expect(aroundImport('layer(x) supports((a: b) and (c: d)) print', 'a{}')).toBe('@media print{@supports (a: b) and (c: d){@layer x{a{}}}}');
  });

  it('takes out what would break the frame\'s rules or tell a host early', async () => {
    const { html } = await bundlePage('index.html', site({
      'index.html': '<head><base href="https://evil.test/"><meta http-equiv="refresh" content="0;url=https://evil.test"><meta http-equiv="Content-Security-Policy" content="x"><link rel="dns-prefetch preconnect" href="https://evil.test"><link rel="preload" href="https://evil.test/x"></head><p>hi',
    }));
    const doc = parsed(html);
    expect(doc.querySelector('base')!.getAttribute('href')).toBe(SITE);
    // A page in a folder believes to be in it.
    expect(parsed((await bundlePage('a b/c/x.html', site({ 'a b/c/x.html': '<p>' }))).html).querySelector('base')!.getAttribute('href')).toBe(`${SITE}a%20b/c/`);
    expect(doc.querySelectorAll('base')).toHaveLength(1);
    expect(doc.querySelectorAll('meta, link')).toHaveLength(0);
  });

  it('gives a module its own address, and what it names from there', async () => {
    const { html, files, missing } = await bundlePage('site/index.html', site({
      'site/index.html': '<script type="module" src="js/a b.js"></script>', 'site/js/hero.png': 'H', 'site/js/d.json': '{}', 'site/img/other.png': 'O',
      'site/js/a b.js': 'const u = new URL("./hero.png", import.meta.url); fetch(new URL(`d.json`, import.meta.url)); new URL("gone.png", import.meta.url); import.meta.env; import.meta.urls; "import.meta.url"',
    }));
    const { imports } = JSON.parse(parsed(html).querySelector('script[type="importmap"]')!.textContent!) as { imports: Record<string, string> };
    const own = '"https://site.invalid/site/js/a%20b.js"';
    expect(decoded(Object.values(imports)[0]!)).toBe(`const u = new URL("./hero.png", ${own}); fetch(new URL(\`d.json\`, ${own})); new URL("gone.png", ${own}); import.meta.env; import.meta.urls; "import.meta.url"`);
    expect(files.sort()).toEqual(['site/index.html', 'site/js/a b.js', 'site/js/d.json', 'site/js/hero.png']);
    expect(missing).toEqual(['site/js/gone.png']);
  });

  it('puts in what a script reads that is no JavaScript, and a collection of icons once', async () => {
    const icons = '<svg xmlns="http://www.w3.org/2000/svg"><symbol id="cart"><path d="M0 0"/></symbol><symbol id="x"/></svg>';
    const { html, missing } = await bundlePage('index.html', site({
      'index.html': '<script type="text/babel" src="app.jsx"></script><svg><use href="icons.svg#cart"/></svg><svg><use xlink:href="icons.svg#x"/><use href="#own"/><use href="gone.svg#a"/></svg>', 'app.jsx': 'draw(<p>hi</p>)', 'icons.svg': icons,
    }));
    const page = parsed(html);
    expect(page.querySelector('script[type="text/babel"]')!.outerHTML).toBe('<script type="text/babel">draw(<p>hi</p>)</script>');
    expect(page.querySelectorAll('symbol#cascade-1-cart')).toHaveLength(1);
    expect([...page.querySelectorAll('use')].map((u) => u.getAttribute('href') ?? u.getAttribute('xlink:href'))).toEqual(['#cascade-1-cart', '#cascade-1-x', '#own', 'gone.svg#a']);
    expect(missing).toEqual(['gone.svg']);
  });

  it('discovers CSS rule URLs from the actual link path without taking siblings or attachments', async () => {
    const source = site({
      'index.html': `<link rel="stylesheet" href="css&#47;theme.css"><link rel="stylesheet" href="attached/theme.css">
        <script>document.styleSheets[0].cssRules[0].style.backgroundImage = 'url("hero.svg")'</script>`,
      'css/theme.css': 'p{}', 'css/hero.svg': 'picture', 'css/private.svg': 'unrelated',
      'attached/theme.css': 'b{}', 'attached/hero.svg': 'private',
    });
    const { html, files } = await bundlePage('index.html', source);
    expect(files.sort()).toEqual(['attached/theme.css', 'css/hero.svg', 'css/theme.css', 'index.html']);
    expect(parsed(html).querySelector('script')!.textContent).toContain('"css/hero.svg":"data:image/svg+xml');
  });

  it('leaves a stylesheet its switches, and gives scripts those that they name', async () => {
    const { html, files } = await bundlePage('index.html', site({
      'index.html': '<link id="theme" rel="stylesheet" href="css/light.css" integrity="x"><link rel="alternate stylesheet" title="Big" href="big.css"><link rel="stylesheet" href="dark.css" disabled><script>theme.href = "css/night.css"</script>',
      'css/light.css': 'a{}', 'css/night.css': 'b{background:url(n.png)}', 'css/n.png': 'N', 'big.css': 'c{}', 'dark.css': 'd{}', 'other.css': 'e{}',
    }));
    const links = [...parsed(html).querySelectorAll('link')];
    expect(links.map((l) => [l.id, l.rel, l.title, l.hasAttribute('disabled'), decoded(l.getAttribute('href')!)])).toEqual([['theme', 'stylesheet', '', false, 'a{}'], ['', 'alternate stylesheet', 'Big', false, 'c{}'], ['', 'stylesheet', '', true, 'd{}']]);
    expect(links[0]!.hasAttribute('integrity')).toBe(false);
    expect(files).toContain('css/n.png');
    expect(files).not.toContain('other.css');
    expect(parsed(html).querySelector('script')!.textContent).toContain('"css/night.css":"data:text/css');
  });

  it('follows the scopes of an import map, the narrowest first', async () => {
    const { html, missing, files } = await bundlePage('site/index.html', site({
      'site/index.html': `<script type="importmap">${JSON.stringify({
        imports: { helper: './top.js', './js/old.js': './js/new.js', 'far/': 'https://cdn.test/' },
        scopes: { './js/': { helper: './js/helper.js', web: 'https://cdn.test/web.js' }, './js/deep/': { helper: './deep.js' }, './js/one.js': { helper: './one-only.js' } },
      })}</script><script type="module" src="js/main.js"></script><script type="module">import 'helper'; import 'web'</script>`,
      'site/js/main.js': "import 'helper'; import 'web'; import './deep/a.js'; import './one.js'; import './old.js'; import 'far/x.js'", 'site/js/deep/a.js': "import 'helper'", 'site/js/one.js': "import 'helper'",
      'site/top.js': 't', 'site/js/helper.js': 'h', 'site/deep.js': 'd', 'site/one-only.js': 'o', 'site/js/new.js': 'n', 'site/js/old.js': 'no',
    }));
    const page = parsed(html);
    const map = (JSON.parse(page.querySelector('script[type="importmap"]')!.textContent!) as { imports: Record<string, string> }).imports;
    const code = (name: string) => decoded(map[`cascade-site/site/${name}`]!);
    expect(code('js/main.js')).toBe('import "cascade-site/site/js/helper.js"; import "https://cdn.test/web.js"; import "cascade-site/site/js/deep/a.js"; import "cascade-site/site/js/one.js"; import "cascade-site/site/js/new.js"; import \'far/x.js\'');
    expect([code('js/deep/a.js'), code('js/one.js')]).toEqual(['import "cascade-site/site/deep.js"', 'import "cascade-site/site/one-only.js"']);
    expect(page.querySelectorAll('script[type="module"]')[1]!.textContent).toBe(`import "cascade-site/site/top.js"; import 'web'`);
    expect(map['far/']).toBe('https://cdn.test/');
    expect(files).not.toContain('site/js/old.js');
    expect(missing).toEqual([]);
  });

  it('gives scripts any file that they name by its path', async () => {
    const { files } = await bundlePage('index.html', site({
      'index.html': `<script>fetch('fonts/own.woff2'); load("models/cup.glb"); WebAssembly.instantiateStreaming(fetch('x.wasm')); fetch('notes.bin')</script>`,
      'fonts/own.woff2': 'F', 'fonts/other.ttf': 'O', 'models/cup.glb': 'G', 'models/other.glb': 'no', 'x.wasm': 'W', 'notes.bin': 'B', 'other.bin': 'no', 'attached/x.bin': 'no',
    }));
    expect(files.sort()).toEqual(['fonts/other.ttf', 'fonts/own.woff2', 'index.html', 'models/cup.glb', 'notes.bin', 'x.wasm']);
  });

  it('leaves URL lookalikes inside quoted CSS and comments alone', async () => {
    const literal = String.raw`p::before{content:"url(icon.svg)"} b{--caption:'url("icon.svg")'} i{content:"say \"url(icon.svg)\""}
      /* url(missing.svg) @import "comment.css"; image-set("ignored.svg" 1x) */
      u{--choice:"image-set('ignored.svg' 1x)";--example:'@import "hidden.css";'}`;
    const { html, files, missing } = await bundlePage('index.html', site({
      'index.html': `<style>${literal}</style><p style="--caption:'url(icon.svg)'">Hello</p>`,
      'icon.svg': 'icon', 'hidden.css': 'a{}', 'comment.css': 'b{}', 'ignored.svg': 'unused',
    }));
    expect(files).toEqual(['index.html']);
    expect(missing).toEqual([]);
    expect(parsed(html).querySelector('style')!.textContent).toBe(literal);
    expect(parsed(html).querySelector('p')!.getAttribute('style')).toBe("--caption:'url(icon.svg)'");
  });

  it('resolves real imports and pictures beside quoted CSS examples', async () => {
    const example = `p::before{content:'url(icon.svg)'} /* @import "missing.css"; */`;
    const { html, missing } = await bundlePage('index.html', site({
      'index.html': '<link rel="stylesheet" href="main.css">',
      'main.css': `@import "part.css"; a{background:image-set("icon.svg" 1x,url("icon.svg") 2x)}`,
      'part.css': `${example} b{background:url(icon.svg)}`, 'icon.svg': 'icon',
    }));
    expect(missing).toEqual([]);
    const url = `url("data:image/svg+xml;base64,${btoa('icon')}")`;
    expect(decoded(parsed(html).querySelector('link')!.href)).toBe(`${example} b{background:${url}} a{background:image-set(${url} 1x,${url} 2x)}`);
  });

  it('decodes CSS escapes in imports and local URLs before resolving them', async () => {
    const { html, files, missing } = await bundlePage('index.html', site({
      'index.html': '<link rel="stylesheet" href="css/main.css">',
      'css/main.css': String.raw`@import "theme\20 one.css" screen; @import url(sub/other\ sheet.css);
        a{background:url("hero\20 image.svg")} b{background:url(hero\000020 image.svg)}
        i{background:image-set("a\"b.png" 1x, url(icon\(2\).png) 2x)}`,
      'css/theme one.css': 'p{color:red}', 'css/sub/other sheet.css': String.raw`u{background:url('../hero\ image.svg')}`,
      'css/hero image.svg': 'H', 'css/a"b.png': 'A', 'css/icon(2).png': 'I',
    }));
    expect(missing).toEqual([]);
    expect(files.sort()).toEqual(['css/a"b.png', 'css/hero image.svg', 'css/icon(2).png', 'css/main.css', 'css/sub/other sheet.css', 'css/theme one.css', 'index.html']);
    const css = decoded(parsed(html).querySelector('link')!.getAttribute('href')!);
    expect(css).toContain('@media screen{p{color:red}}');
    expect(css.match(/data:image\/svg\+xml;base64,SA==/g)).toHaveLength(3);
    expect(css).toContain('image-set(url("data:image/png;base64,QQ==") 1x, url("data:image/png;base64,SQ==") 2x)');
  });

  it('keeps escaped remote CSS URLs remote and escapes CSS fragments when embedding a local file', async () => {
    const { html, missing } = await bundlePage('index.html', site({
      'index.html': String.raw`<style>a{background:url("\2f /example.test/hero\20 image.svg")} b{background:url("hero.svg#icon\22 \3c ")} </style>`,
      'hero.svg': 'H',
    }));
    expect(missing).toEqual([]);
    const css = parsed(html).querySelector('style')!.textContent!;
    expect(css).toContain(String.raw`url("https:\2f /example.test/hero\20 image.svg")`);
    expect(css).toContain(String.raw`url("data:image/svg+xml;base64,SA==#icon\22 \3c ")`);
  });

  it('takes addresses in quotes with brackets in them', async () => {
    const { html, files, missing } = await bundlePage('index.html', site({
      'index.html': `<link rel="stylesheet" href="a.css"><p style="background:url('img/hero (1).png')">`,
      'a.css': '@import url("b (2).css") screen; @import "c.css"\n;i{background:url( "img/hero (1).png" )} b{background:url(img/x.png)} u{background:url(\'no (3).png\')}',
      'b (2).css': 'a{}', 'c.css': 'b{}', 'img/hero (1).png': 'H', 'img/x.png': 'X',
    }));
    expect(files.sort()).toEqual(['a.css', 'b (2).css', 'c.css', 'img/hero (1).png', 'img/x.png', 'index.html']);
    expect(missing).toEqual(['no (3).png']);
    const css = decoded(parsed(html).querySelector('link')!.getAttribute('href')!);
    expect(css).toContain(`i{background:url("data:image/png;base64,${btoa('H')}")}`);
    expect(css).toContain('@media screen{a{}}');
    expect(parsed(html).querySelector('p')!.getAttribute('style')).toContain('data:image/png');
  });

  it('follows data from one list to the next', async () => {
    const { files } = await bundlePage('index.html', site({
      'index.html': '<script>fetch("lists/all.json")</script>', 'lists/all.json': '{"path":"data/items.json","near":"more.csv"}',
      'data/items.json': '[{"model":"models/robot.glb","photo":"photos/a.png","next":"data/last.json"}]', 'lists/more.csv': 'x', 'data/last.json': '{"back":"lists/all.json"}',
      'models/robot.glb': 'G', 'models/other.glb': 'O', 'photos/a.png': 'P', 'data/unnamed.json': '1', 'attached/secret.json': '2',
    }));
    expect(files.sort()).toEqual(['data/items.json', 'data/last.json', 'index.html', 'lists/all.json', 'lists/more.csv', 'models/robot.glb', 'photos/a.png']);
  });

  it('takes what is in a folder where a script puts their names together', async () => {
    const all = { 'lang/en.json': '{}', 'lang/de.json': '{}', 'lang/old/fr.json': '{}', 'parts/top.html': '<b>', 'notes/a.json': '{}', 'attached/lang/x.json': '{}', 'root.json': '{}', 'themes/dark.css': 'b{}', 'pages/shop.js': '1', 'models/car.glb': 'G', 'other/x.glb': 'G' };
    const { files } = await bundlePage('index.html', site({ 'index.html': "<script src=\"app.js\"></script>", 'app.js': "const l = navigator.language; fetch('lang/' + l + '.json'); fetch(`./parts/${l}.html`); const by = '/'; fetch('attached/lang/' + l); link.href = 'themes/' + l + '.css'; script.src = `pages/${l}.js`; load('models/' + l + '.glb')", ...all }));
    expect(files.sort()).toEqual(['app.js', 'index.html', 'lang/de.json', 'lang/en.json', 'models/car.glb', 'pages/shop.js', 'parts/top.html', 'themes/dark.css']);
  });

  it('writes addresses without a scheme in full where they would lose it', async () => {
    const { html } = await bundlePage('index.html', site({
      'index.html': '<link rel="stylesheet" href="a.css"><script type="module" src="a.js"></script>',
      'a.css': "@import '//fonts.test/f.css'; @import url(//fonts.test/g.css) print; b{background:url(//pics.test/a.png)} i{background:image-set('//pics.test/b.png' 1x)} u{background:url(https://pics.test/c.png)}",
      'a.js': "import { x } from '//cdn.test/x.js'; import 'https://cdn.test/y.js'; import('//cdn.test/z.js');",
    }));
    const page = parsed(html);
    const css = atob(page.querySelector('link')!.getAttribute('href')!.split(',')[1]!);
    expect(css.match(/[^"'(\s]*\/\/[^"')\s]*/g)).toEqual(['https://fonts.test/f.css', 'https://fonts.test/g.css', 'https://pics.test/a.png', 'https://pics.test/b.png', 'https://pics.test/c.png']);
    const js = decoded((JSON.parse(page.querySelector('script[type="importmap"]')!.textContent!) as { imports: Record<string, string> }).imports['cascade-site/a.js']!);
    expect(js.match(/[^"'(\s]*\/\/[^"')\s]*/g)).toEqual(['https://cdn.test/x.js', 'https://cdn.test/y.js', 'https://cdn.test/z.js']);
  });

  it('keeps imports in front of all rules where one of them leads elsewhere', async () => {
    const sheet = async (main: string): Promise<string> => atob(parsed((await bundlePage('index.html', site({
      'index.html': '<link rel="stylesheet" href="main.css">', 'main.css': main, 'a.css': 'a{}', 'deep.css': '@import url(https://far.test/f.css);b{}',
    }))).html).querySelector('link')!.getAttribute('href')!.split(',')[1]!);
    const data = (css: string) => `@import url("data:text/css;base64,${btoa(css)}")`;
    expect(await sheet('@import "a.css"; @import url(https://far.test/f.css); c{}')).toBe(`${data('a{}')}; @import url(https://far.test/f.css); c{}`);
    expect(await sheet('@import "deep.css" layer(x) supports(display: grid) screen; c{}')).toBe(`${data('@import url(https://far.test/f.css);b{}')} layer(x) supports(display: grid) screen; c{}`);
    // Otherwise it stays one text, whose rules scripts and the picture can read.
    expect(await sheet('@import "a.css" screen; c{}')).toBe('@media screen{a{}} c{}');
  });

  it.each(['new Worker', 'const W = Worker; new W'])('keeps the URL locations for %s even without a dynamic import', async (start) => {
    const { html } = await bundlePage('index.html', site({
      'index.html': `<script>${start}("work.js?mode=dark", { type: "module" })</script>`,
      'work.js': 'postMessage(new URL(import.meta.url).search);',
    }));
    expect(html).toContain('"meta":{"https://site.invalid/work.js":[20]}');
  });

  it('takes such names of a worker from its own folder', async () => {
    const { files } = await bundlePage('index.html', site({
      'index.html': "<script>new Worker('workers/main.js')</script>", 'workers/main.js': "fetch('lang/' + navigator.language + '.json'); fetch(`../models/${name}.bin`); importScripts('parts/' + name + '.js')",
      'workers/lang/en.json': '{}', 'workers/lang/old/fr.json': '{}', 'models/car.bin': 'B', 'workers/parts/a.js': '1', 'workers/notes.json': '{}', 'attached/lang/en.json': '{}',
    }));
    expect(files.sort()).toEqual(['index.html', 'models/car.bin', 'workers/lang/en.json', 'workers/main.js', 'workers/parts/a.js']);
  });

  it('gives data and styles an address for an import by a name that is made', async () => {
    const pages = { 'index.html': '<script type="module" src="js/main.js"></script>', 'js/lang/en.json': '{"a":1}', 'js/lang/en.css': 'b{}', 'js/lang/note.txt': 'x' };
    const map = async (code: string) => Object.keys((JSON.parse(parsed((await bundlePage('index.html', site({ ...pages, 'js/main.js': code }))).html).querySelector('script[type="importmap"]')!.textContent!) as { imports: object }).imports).filter((name) => !/\.js$/.test(name)).sort();
    expect(await map("const l = 'en'; import('./lang/' + l + '.json', { with: { type: 'json' } }); import(`./lang/${l}.css`, { with: { type: 'css' } });")).toEqual(['https://site.invalid/js/lang/en.css', 'https://site.invalid/js/lang/en.json']);
    // Without that no import can take them, and they may be large.
    expect(await map("const l = 'en'; import('./lang/' + l + '.js'); fetch('js/lang/' + l + '.json');")).toEqual([]);
  });

  it('takes a style that a module imports', async () => {
    const { html, files } = await bundlePage('index.html', site({ 'index.html': '<script type="module" src="js/main.js"></script>', 'js/main.js': "import sheet from './card.css' with { type: 'css' };", 'js/card.css': '.a{color:red}' }));
    expect(files.sort()).toEqual(['index.html', 'js/card.css', 'js/main.js']);
    expect(html).toContain(`"cascade-site/js/card.css":"data:text/css;base64,${btoa('.a{color:red}')}#${encodeURIComponent(SITE + 'js/card.css')}"`);
  });

  it('takes a style that lies beside the module that asks for it', async () => {
    const { files } = await bundlePage('index.html', site({
      'index.html': '<script type="module" src="js/main.js"></script>', 'js/main.js': "const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = new URL('./theme.css', import.meta.url); document.head.append(l);",
      'js/theme.css': 'b{}', 'js/other.css': 'i{}',
    }));
    expect(files.sort()).toEqual(['index.html', 'js/main.js', 'js/theme.css']);
  });

  it('follows a list to styles, scripts and what those name', async () => {
    const { files } = await bundlePage('index.html', site({
      'index.html': '<script>fetch("site.json")</script>', 'site.json': '{"theme":"themes/dark.css","plugin":"plugins/clock.js"}', 'themes/dark.css': 'b{color:red}', 'themes/light.css': 'b{}',
      'plugins/clock.js': 'fetch("plugins/times.csv")', 'plugins/times.csv': '1', 'plugins/other.js': '',
    }));
    expect(files.sort()).toEqual(['index.html', 'plugins/clock.js', 'plugins/times.csv', 'site.json', 'themes/dark.css']);
  });

  it('takes the parts of a model and of a playlist with it', async () => {
    const { files } = await bundlePage('index.html', site({
      'index.html': '<script>load("models/scene.gltf"); load("models/car.obj"); play("film/all.m3u8")</script>',
      'models/scene.gltf': '{"buffers":[{"uri":"scene.bin"},{"uri":"data:;base64,AAAA"}],"images":[{"uri":"maps/my%20wall.png"}]}', 'models/scene.bin': 'B', 'models/maps/my wall.png': 'P', 'models/unnamed.bin': 'U',
      'models/car.obj': 'mtllib car.mtl\nv 0 0 0', 'models/car.mtl': 'map_Kd maps/red.jpg', 'models/maps/red.jpg': 'R', 'film/all.m3u8': '#EXTINF:1\none.ts', 'film/one.ts': 'T',
    }));
    expect(files.sort()).toEqual(['film/all.m3u8', 'film/one.ts', 'index.html', 'models/car.mtl', 'models/car.obj', 'models/maps/my wall.png', 'models/maps/red.jpg', 'models/scene.bin', 'models/scene.gltf']);
  });

  it('takes in the captions of a video', async () => {
    const { html, missing } = await bundlePage('index.html', site({ 'index.html': '<video src="a.mp4"><track src="a.vtt" kind="captions" default><track src="no.vtt"></video>', 'a.mp4': 'V', 'a.vtt': 'WEBVTT' }));
    expect(parsed(html).querySelector('track')!.getAttribute('src')).toBe(`data:text/vtt;base64,${btoa('WEBVTT')}`);
    expect(missing).toEqual(['no.vtt']);
  });

  it('takes in what a template names, also one within another', async () => {
    const { html, missing } = await bundlePage('index.html', site({
      'index.html': '<template id="t"><link rel="stylesheet" href="theme.css"><img src="a.png"><template><p style="background:url(a.png)"></p><script src="late.js"></script></template></template>',
      'theme.css': 'p{color:red}', 'a.png': 'A', 'late.js': 'go()',
    }));
    const outer = (page: ParentNode) => page.querySelector('template')!.content;
    const t = outer(parsed(html));
    expect(decoded(t.querySelector('link')!.getAttribute('href')!)).toBe('p{color:red}');
    expect(t.querySelector('img')!.getAttribute('src')).toBe(`data:image/png;base64,${btoa('A')}`);
    expect(outer(t).querySelector('p')!.getAttribute('style')).toContain(`data:image/png;base64,${btoa('A')}`);
    expect(decoded(outer(t).querySelector('script')!.getAttribute('src')!)).toBe('go()');
    expect(missing).toEqual([]);
  });

  it('takes in the pictures a stylesheet lets the screen choose from', async () => {
    const { html, missing } = await bundlePage('index.html', site({
      'index.html': `<style>a{background:image-set("a.png" 1x, 'b (2).png' type("image/png") 2x, url("a.png") 3x, linear-gradient(rgb(1,2,3), red) 4x)}</style><p style="background:-webkit-image-set('a.png' 1x)">"no.png"</p><i style="quotes:'(' ')'">`,
      'a.png': 'A', 'b (2).png': 'B',
    }));
    const a = `url("data:image/png;base64,${btoa('A')}")`;
    expect(html).toContain(`a{background:image-set(${a} 1x, url("data:image/png;base64,${btoa('B')}") type("image/png") 2x, ${a} 3x, linear-gradient(rgb(1,2,3), red) 4x)}`);
    expect(parsed(html).querySelector('p')!.getAttribute('style')).toBe(`background:-webkit-image-set(${a} 1x)`);
    expect(missing).toEqual([]);
    // Many of them unclosed take no longer than they should.
    const from = Date.now();
    await bundlePage('index.html', site({ 'index.html': `<style>${'image-set(("a" '.repeat(20_000)}</style>` }));
    expect(Date.now() - from).toBeLessThan(3_000);
  });

  it('gives a page the scripts that it puts in later, with what those put in', async () => {
    const { html, files } = await bundlePage('index.html', site({
      'index.html': `<script src="main.js"></script><div id="app"></div>`, 'main.js': `const s = document.createElement('script'); s.src = './js/one.js'; document.getElementById("app").append(s)`,
      'js/one.js': `load('js/' + 'two.js'); new Worker('js/work.js'); import('./three.js')`, 'js/two.js': `load('js/one.js')`, 'js/three.js': '', 'js/work.js': 'importScripts("lib/a.js", `../b.js`)', 'js/lib/a.js': '', 'b.js': '', 'a.js': 'no', 'app.js': 'no', 'lib/other.js': 'no',
    }));
    expect(files.sort()).toEqual(['b.js', 'index.html', 'js/lib/a.js', 'js/one.js', 'js/three.js', 'js/two.js', 'js/work.js', 'main.js']);
    expect(parsed(html).querySelector('script:not([src]):not([type])')!.textContent).toContain('"js/one.js":"data:text/javascript;base64,');
  });

  it('names the files of the user that are in it, by what is in them, and reads nothing for that', async () => {
    const image = '.cascade/inputs/r1/image-1.png';
    const mark = (text: string) => digest(new TextEncoder().encode(text));
    // Many of the same size, and what the user gave: two that lie there, and one that a run has moved.
    const many = Object.fromEntries(Array.from({ length: 30 }, (_, n) => [`img/${n}.png`, `PIC${String(n).padStart(2, '0')}`]));
    const all = { [image]: 'PHOTO', 'attached/list.json': '[1,2]', 'hero.png': 'PHOTO', 'moved.png': 'GONE1', 'data.json': '[1,2]', ...many };
    const gave = new Map([[await mark('PHOTO'), image], [await mark('[1,2]'), 'attached/list.json'], [await mark('GONE1'), 'attached/gone.png']]);
    const look = async (html: string, given = true) => {
      const source = site({ ...all, 'index.html': html });
      const read: string[] = [];
      const page = await bundlePage('index.html', { files: source.files, read: (path) => { read.push(path); return source.read(path); }, ...(given ? { given: async () => gave } : {}) });
      expect(new Set(read).size).toBe(read.length);
      return { files: page.files.sort(), own: page.own, read: read.sort() };
    };
    expect(await look(`<img src="${image}">`)).toEqual({ files: [image, 'index.html'], own: [await mark('PHOTO')], read: [image, 'index.html'] });
    expect(await look('<img src="hero.png">')).toEqual({ files: [image, 'hero.png', 'index.html'], own: [await mark('PHOTO')], read: ['hero.png', 'index.html'] });
    expect(await look('<img src="moved.png">')).toEqual({ files: ['attached/gone.png', 'index.html', 'moved.png'], own: [await mark('GONE1')], read: ['index.html', 'moved.png'] });
    expect((await look('<script>fetch("data.json")</script>')).files).toEqual(['attached/list.json', 'data.json', 'index.html']);
    const pictures = await look('<script>a.src = "img/" + n + ".png"</script>');
    expect(pictures.own).toEqual([]);
    expect(pictures.read).toEqual([...Object.keys(many), 'index.html'].sort());
    // In a folder of the user's nobody knows what was given: all but the page's own code is theirs.
    expect((await look(`<script>a.src = "${image}"</script>`, false)).own).toEqual([await mark('PHOTO')]);
    expect((await look('<img src="hero.png">', false)).own).toEqual([await mark('PHOTO')]);
    expect((await look('<script>1</script><p>x</p>', false)).own).toEqual([]);
  });

  it('counts what is written into the page, also a stylesheet that is there already', async () => {
    const links = (n: number) => bundlePage('index.html', site({ 'index.html': '<link rel="stylesheet" href="a.css">'.repeat(n), 'a.css': 'a{background:url(b.png)}', 'b.png': 'B'.repeat(12_000) }), 120_000);
    expect((await links(3)).html.match(/data:text\/css/g)).toHaveLength(3);
    await expect(links(6)).rejects.toThrow(/grows too large/);
  });

  it('keeps the names of two collections of icons apart', async () => {
    const icons = (color: string) => `<svg xmlns="http://www.w3.org/2000/svg"><style>#g{fill:${color}} .a{color:#fff}</style><linearGradient id="g"/><symbol id="icon"><path fill="url(#g)"/><use href="#g"/><use href="#none"/></symbol></svg>`;
    const { html } = await bundlePage('index.html', site({ 'index.html': '<p id="icon">own</p><svg><use href="a.svg#icon"/><use href="b.svg#icon"/></svg>', 'a.svg': icons('red'), 'b.svg': icons('blue') }));
    const page = parsed(html);
    expect([...page.querySelectorAll('[id]')].map((el) => el.id).sort()).toEqual(['cascade-1-g', 'cascade-1-icon', 'cascade-2-g', 'cascade-2-icon', 'icon']);
    expect([...page.querySelectorAll('body > svg:last-of-type > use')].map((u) => u.getAttribute('href'))).toEqual(['#cascade-1-icon', '#cascade-2-icon']);
    const second = page.querySelector('#cascade-2-icon')!;
    expect([second.querySelector('path')!.getAttribute('fill'), ...[...second.querySelectorAll('use')].map((u) => u.getAttribute('href'))]).toEqual(['url(#cascade-2-g)', '#cascade-2-g', '#none']);
    // Its styles for itself alone, where the browser can do that.
    const style = async (can: unknown) => {
      vi.stubGlobal('CSSScopeRule', can);
      try { return parsed((await bundlePage('index.html', site({ 'index.html': '<svg><use href="b.svg#icon"/></svg>', 'b.svg': icons('blue') }))).html).querySelector('svg style')!.textContent; } finally { vi.unstubAllGlobals(); }
    };
    expect(await style(class {})).toBe('@scope ([data-cascade-drawings="cascade-1-"]) {#cascade-1-g{fill:blue} .a{color:#fff}}');
    expect(await style(undefined)).toBe('#cascade-1-g{fill:blue} .a{color:#fff}');
  });

  it('has the collections that a script takes drawings from', async () => {
    const icons = '<svg xmlns="http://www.w3.org/2000/svg"><script>no()</script><symbol id="a"/></svg>';
    const page = async (script: string) => parsed((await bundlePage('index.html', site({ 'index.html': `<script src="a.js"></script>`, 'a.js': script, 'icons.svg': icons, 'photo.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>' }))).html);
    const taken = await page("el.innerHTML = '<svg><use href=\"icons.svg#' + name + '\"></use></svg>'; x.src = 'photo.svg'");
    expect([...taken.querySelectorAll('[data-cascade-drawings]')].map((el) => el.innerHTML)).toEqual(['<symbol id="cascade-1-a"></symbol>']);
    expect(taken.querySelector('script')!.textContent).toContain('"drawings":{"icons.svg":"cascade-1-"}');
    // A picture is only a picture.
    expect((await page("x.src = 'icons.svg'")).querySelector('[data-cascade-drawings]')).toBeNull();
  });

  it('finds what a collection of icons names from where it lies', async () => {
    const { html, missing } = await bundlePage('index.html', site({
      'index.html': '<svg><use href="icons/all.svg#photo"/></svg>',
      'icons/all.svg': '<svg xmlns="http://www.w3.org/2000/svg"><style>.a{fill:url(dots.png)}</style><symbol id="photo"><image href="thumb.png"/><path style="mask:url(dots.png)"/><use href="more/other.svg#x"/></symbol></svg>',
      'icons/more/other.svg': '<svg xmlns="http://www.w3.org/2000/svg"><symbol id="x"><image href="../thumb.png"/></symbol></svg>',
      'icons/thumb.png': 'T', 'icons/dots.png': 'D',
    }));
    const page = parsed(html);
    const [t, d] = ['T', 'D'].map((x) => `data:image/png;base64,${btoa(x)}`);
    expect([...page.querySelectorAll('image')].map((el) => el.getAttribute('href'))).toEqual([t, t]);
    expect(page.querySelector('path')!.getAttribute('style')).toContain(d!);
    expect(page.querySelector('svg style')!.textContent).toContain(d!);
    expect(page.querySelector('#cascade-1-photo use')!.getAttribute('href')).toBe('#cascade-2-x');
    expect(missing).toEqual([]);
  });

  it('has modules by their address where a script makes the name, and what a worker names from its own folder', async () => {
    const { html, files } = await bundlePage('index.html', site({
      'index.html': `<script>const path = './feature.js'; import(path)</script><script type="module" src="js/main.js"></script><script>new Worker('workers/work.js')</script>`,
      'feature.js': 'export default 1', 'js/main.js': `import './part one.js'; import(new URL('./late.js', import.meta.url)); const other = './other.js'; import(other)`, 'js/part one.js': '1', 'js/late.js': '2', 'js/other.js': '3',
      'workers/work.js': `fetch('engine.wasm')`, 'workers/engine.wasm': 'W', 'workers/other.wasm': 'O',
    }));
    const page = parsed(html);
    const { imports } = JSON.parse(page.querySelector('script[type="importmap"]')!.textContent!) as { imports: Record<string, string> };
    expect(Object.keys(imports).filter((k) => k.startsWith('https:')).sort()).toEqual(['feature.js', 'js/late.js', 'js/main.js', 'js/other.js', 'js/part%20one.js', 'workers/work.js'].map((f) => `https://site.invalid/${f}`));
    expect(html).toContain('import(globalThis.cascadeImport(path, "https://site.invalid/index.html"))');
    expect(files).toContain('workers/engine.wasm');
    // One within another, and each script still one that can be read.
    const nested = await bundlePage('index.html', site({
      'index.html': '<script type="module" src="js/main.js"></script>',
      'js/main.js': "import('./a.js').then(() => import(new URL('./b.js', import.meta.url))); import(import.meta.url); import(at ? './a.js' : (await import('./a.js')).other // or that\n); import(await import(name));",
      'js/a.js': '1', 'js/b.js': '2',
    }));
    const { imports: by } = JSON.parse(parsed(nested.html).querySelector('script[type="importmap"]')!.textContent!) as { imports: Record<string, string> };
    const own = '"https://site.invalid/js/main.js"';
    expect(decoded(by['cascade-site/js/main.js']!)).toBe(`import("cascade-site/js/a.js").then(() => import(globalThis.cascadeImport(new URL('./b.js', ${own}), ${own}))); import(globalThis.cascadeImport(${own}, ${own})); import(globalThis.cascadeImport(at ? './a.js' : (await import("cascade-site/js/a.js")).other, ${own}) // or that\n); import(globalThis.cascadeImport(await import(globalThis.cascadeImport(name, ${own})), ${own}));`);
    expect(by).toHaveProperty(['https://site.invalid/js/b.js']);

    // Names of the page's own map, also those for some modules only and those for a folder.
    const byMap = await bundlePage('index.html', site({
      'index.html': `<script type="importmap">{"imports":{"feature":"./feature.js","lib/":"./libs/","far":"https://a.test/far.js"},"scopes":{"./js/":{"feature":"./js/own.js"}}}</script><script>const name = 'feature'; import(name)</script>`,
      'feature.js': '1', 'js/own.js': '2', 'libs/a.js': '3', 'libs/deep/b.js': '4', 'other.js': '5',
    }));
    const given = /"names":(\[.*?\]\]),"drawings"/.exec(byMap.html.replace(/&quot;/g, '"'))![1]!;
    expect(JSON.parse(given)).toEqual([
      ['https://site.invalid/js/', { feature: 'cascade-site/js/own.js' }],
      ['', { feature: 'cascade-site/feature.js', 'lib/': 'https://site.invalid/libs/', far: 'https://a.test/far.js' }],
    ]);
    expect(byMap.files.sort()).toEqual(['feature.js', 'index.html', 'js/own.js', 'libs/a.js', 'libs/deep/b.js']);

    // Names put together: all that they can be, and nothing of the user's.
    const { files: all } = await bundlePage('index.html', site({
      'index.html': '<script type="module" src="js/main.js"></script>',
      'js/main.js': "import(`./lang/${l}.js`); import('./views/' + v + '.js'); import('../top' + '.js')",
      'js/lang/en.js': '1', 'js/lang/de.mjs': '1', 'js/lang/old/fr.js': '1', 'js/views/cart.js': '1', 'js/other.js': '1', 'top.js': '1', 'attached/x.js': '1',
    }));
    expect(all.sort()).toEqual(['index.html', 'js/lang/de.mjs', 'js/lang/en.js', 'js/main.js', 'js/views/cart.js', 'top.js']);
    expect(files).not.toContain('workers/other.wasm');
  });

  it('does not grow without end from few files', async () => {
    const sheets = Object.fromEntries(Array.from({ length: 24 }, (_, n) => [`${n}.css`, `@import "${n + 1}.css";@import "${n + 1}.css";`]));
    const begun = performance.now();
    await expect(bundlePage('index.html', site({ 'index.html': '<style>@import "0.css";</style>', ...sheets, '24.css': 'a{}' }))).rejects.toThrow(/grows too large/);
    expect(performance.now() - begun).toBeLessThan(3_000);
    const picture = site({ 'index.html': '<img src="a.png">'.repeat(40), 'a.png': 'A' });
    picture.files[1]!.size = 2 * 1024 * 1024;
    await expect(bundlePage('index.html', picture)).rejects.toThrow(/grows too large/);
  });

  it('says so when a site is too large', async () => {
    const source = site({ 'index.html': '<img src="big.png">', 'big.png': '' });
    source.files[1]!.size = MAX_SITE_BYTES + 1;
    await expect(bundlePage('index.html', source)).rejects.toThrow(/more than 24 MB/);
  });
});
