import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { build, type Rollup } from 'vite';

/**
 * What the agents see of a page is a copy, drawn as a picture. Each of these pages has to look in it exactly like
 * another one that says the same in the plainest way, and unlike one that does not.
 */
const SOURCE = join(dirname(fileURLToPath(import.meta.url)), '../src/preview');

const DOT = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><circle r="40" fill="green"/></svg>';
const row = (n: number): string => `<div style="height:30px;background:${n % 2 ? '#c33' : '#36c'};color:#fff">Line ${n}</div>`;
const rows = (from: number, to: number): string => Array.from({ length: to - from }, (_, n) => row(from + n)).join('');
const box = (inner: string): string => `<div id="b" style="width:200px;height:90px;overflow:hidden;position:relative">${inner}</div>`;
const text = '<p>שלום world, 123!</p><div style="display:flex;gap:5px"><i style="width:40px;height:20px;background:red"></i><i style="width:40px;height:20px;background:blue"></i></div>';
const dot = '<div style="width:90px;height:90px" id="d"></div>';
const css = 'h2{color:#a00;margin:10px}';
const face = '@font-face{font-family:Mine;src:url(mine.woff2)}';
/** Three icons out of one collection: in the colours of where they are, of a style, and of their own. */
const icons = '<style>.a{fill:currentColor}.b{fill:#06c;stroke:none}</style>';
const parts = (color: string): string => `<circle cx="5" cy="5" r="4" ${color}/><path class="a" d="M0 0h4v4z"/><path class="b" d="M10 10h-4v-4z"/><path fill="currentColor" d="M10 0h-3v3z"/>`;
const symbols = `<symbol id="i" viewBox="0 0 10 10">${parts('')}</symbol>`;
const icon = (inner: string, style = 'color:#c33;fill:#3a3;stroke:#333'): string => `<svg viewBox="0 0 10 10" width="90" height="90" style="${style}">${inner}</svg>`;
const drawn = icons + icon(parts('')) + icon(parts(''), 'color:#0aa;fill:none;stroke:#a0a');
const used = icon('<use href="#i"/>') + icon('<use href="#i"/>', 'color:#0aa;fill:none;stroke:#a0a');
const mine = '<style>p{font:30px Mine,monospace}</style><p>Fonts differ</p>';

const same: Array<[name: string, html: string, plain: string, other: string]> = [
  ['a page from right to left', `<html dir="rtl"><body>${text}`, `<html><body dir="rtl">${text}`, `<html><body>${text}`],
  ['a narrow page from right to left', `<html dir="rtl"><body style="max-width:200px;margin:0">${text}`, `<html><body dir="rtl" style="max-width:200px;margin:0 0 0 auto">${text}`, `<html dir="rtl"><body>${text}`],
  ['a list that is scrolled', `${box(rows(0, 20))}<script>b.scrollTop = 300</script>`, box(rows(10, 20)), box(rows(0, 20))],
  ['a scrolled list with a header that stays', `${box(`<div style="position:sticky;top:0;height:30px;background:#222;z-index:1"></div>${rows(0, 20)}`)}<script>b.scrollTop = 300</script>`, box(`<div style="height:30px;background:#222"></div>${rows(10, 20)}`), box(rows(10, 20))],
  ['a scrolled list with a heading that does not stick yet', `${box(`<div style="height:100px;background:#eee"></div><div style="position:sticky;top:0;height:30px;background:#222"></div>${rows(0, 20)}`)}<script>b.scrollTop = 60</script>`, box(`<div style="height:40px;background:#eee"></div><div style="height:30px;background:#222"></div>${rows(0, 20)}`), box(`<div style="height:100px;background:#eee"></div>${rows(0, 20)}`)],
  ['a scrolled list with a heading that sticks within a part', `${box(`<section>${rows(0, 4)}</section><section><div style="position:sticky;top:0;height:30px;background:#222"></div>${rows(4, 20)}</section>`)}<script>b.scrollTop = 240</script>`, box(`<div style="height:30px;background:#222"></div>${rows(8, 20)}`), box(rows(8, 20))],
  ['pictures from a host that was allowed', '<style>p{width:40px;height:40px;background:url(https://pics.test/dot.svg?a=1&amp;b=2)}</style><img src="https://pics.test/dot.svg"><p></p>', '<style>p{width:40px;height:40px;background:url(dot.svg)}</style><img src="dot.svg"><p></p>', '<img width="40" height="40"><p></p>'],
  ['a font from a host that was allowed', `<link rel="stylesheet" href="https://pics.test/fonts.css">${mine}`, `<style>${face}</style>${mine}`, mine],
  ['a choice of pictures', `<style>#d{background:image-set("dot.svg" 1x)}</style>${dot}`, `<style>#d{background:url(dot.svg)}</style>${dot}`, dot],
  ['a choice of pictures that a script makes', `${dot}<script>const s = document.createElement('style'); s.textContent = '#d{background:image-set("dot.svg" 1x)}'; document.head.append(s)</script>`, `<style>#d{background:url(dot.svg)}</style>${dot}`, dot],
  ['icons out of a hidden collection', `${icons}<svg style="display:none">${symbols}</svg>${used}`, drawn, icons + icon('') + icon('')],
  ['icons out of a collection in a hidden part', `${icons}<div style="display:none"><svg><defs>${symbols}</defs></svg></div>${used}`, drawn, icons + icon('') + icon('')],
  ['icons out of a collection without a size', `${icons}<svg style="position:absolute;width:0;height:0">${symbols}</svg>${used}`, drawn, icons + icon('') + icon('')],
  ['a shade and a cut that a drawing keeps for itself', '<style>stop{stop-color:#c33}.z{stop-color:#36c}</style><svg width="90" height="90"><defs><linearGradient id="g"><stop/><stop class="z" offset="1"/></linearGradient><clipPath id="c"><circle cx="45" cy="45" r="40"/></clipPath></defs><rect width="90" height="90" fill="url(#g)" clip-path="url(#c)"/></svg>', '<svg width="90" height="90"><linearGradient id="g"><stop stop-color="#c33"/><stop stop-color="#36c" offset="1"/></linearGradient><circle cx="45" cy="45" r="40" fill="url(#h)"/><linearGradient id="h" gradientUnits="userSpaceOnUse" x1="0" x2="90" y1="0" y2="0"><stop stop-color="#c33"/><stop stop-color="#36c" offset="1"/></linearGradient></svg>', '<svg width="90" height="90"><rect width="90" height="90"/></svg>'],
  ['icons out of two files that use the same classes', '<svg width="90" height="90"><use href="red.svg#i"/></svg><svg width="90" height="90"><use href="blue.svg#i"/></svg><style>.b{width:40px;height:40px;border:1px solid}</style><p class="b"></p>', '<svg width="90" height="90"><circle r="40" fill="red"/></svg><svg width="90" height="90"><circle r="40" fill="blue"/></svg><style>.b{width:40px;height:40px;border:1px solid}</style><p class="b"></p>', '<svg width="90" height="90"></svg><svg width="90" height="90"></svg><p></p>'],
  ...([
    ['that a script puts in', '<div id="app"></div><script>app.innerHTML = \'<svg width="90" height="90"><use href="red.svg#i"/></svg>\'</script>'],
    ['that a script puts in the older way', `<svg id="s" width="90" height="90"></svg><script>const u = document.createElementNS('http://www.w3.org/2000/svg', 'use'); u.setAttributeNS('http://www.w3.org/1999/xlink', 'xlink:href', 'red.svg#i'); s.append(u)</script>`],
    ['of a component', `<x-icon></x-icon><script>customElements.define('x-icon', class extends HTMLElement { connectedCallback() { this.attachShadow({ mode: 'closed' }).innerHTML = '<svg width="90" height="90"><use href="./red.svg#i"/></svg>'; } })</script>`],
    ['in a page that a script replaces', `<p>Loading</p><script>document.body.innerHTML = '<svg width="90" height="90"><use href="red.svg#i"/></svg>'</script>`],
    ['that change with what they were', `<svg width="90" height="90"><use id="u" href="blue.svg#i"/></svg><script>if (u.getAttribute('href') === 'blue.svg#i') u.setAttribute('href', 'red.svg#i')</script>`],
  ] as const).map(([name, html]): [string, string, string, string] => [`icons ${name}`, html, '<svg width="90" height="90"><circle r="40" fill="red"/></svg>', '<svg width="90" height="90"></svg>']),
  ['a scene in 3D', `<canvas id="c" width="90" height="90"></canvas><script>const g = c.getContext('webgl', { alpha: false }); if (g) { g.clearColor(0, .4, .8, 1); g.clear(g.COLOR_BUFFER_BIT); } else c.style.background = 'rgb(0, 102, 204)';</script>`, '<canvas style="background:rgb(0, 102, 204)" width="90" height="90"></canvas>', '<canvas width="90" height="90"></canvas>'],
  ['a component with insides of its own', `<x-card><b>slotted</b></x-card><script>customElements.define('x-card', class extends HTMLElement { connectedCallback() { this.attachShadow({ mode: 'closed' }).innerHTML = '<style>${css}</style><h2>Inside</h2><slot></slot>'; } })</script>`, `<style>${css}</style><h2>Inside</h2><b>slotted</b>`, '<b>slotted</b>'],
  ['a font from a stylesheet without an element', `<script>const s = new CSSStyleSheet(); s.replaceSync('${face}'); document.adoptedStyleSheets = [s]</script>${mine}`, `<style>${face}</style>${mine}`, mine],
];

let code = '';
let font = '';
test.beforeAll(async () => {
  const made = await build({
    configFile: false, logLevel: 'silent',
    plugins: [{ name: 'entry', resolveId: (id) => (id.endsWith('pictures.ts') ? join(SOURCE, 'pictures.ts') : null), load: (id) => (id === join(SOURCE, 'pictures.ts') ? "export { bundlePage } from './bundle.ts'; export { checkPage } from './frame.ts';" : null) }],
    build: { write: false, minify: false, lib: { entry: 'pictures.ts', formats: ['iife'], name: 'preview' } },
  }) as Rollup.RollupOutput[];
  // One of the app's own fonts.
  const fonts = join(dirname(createRequire(import.meta.url).resolve('@fontsource-variable/source-serif-4/package.json')), 'files');
  font = readFileSync(join(fonts, readdirSync(fonts).find((f) => /-latin-wght-normal\.woff2$/.test(f))!)).toString('base64');
  code = made[0]!.output[0].code;
});

for (const [name, html, plain, other] of same) test(`the picture shows ${name} as it is`, async ({ page }) => {
  await page.route('http://pictures.test/', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><body>' }));
  const fonts: string[] = [];
  await page.route('https://pics.test/**', (r) => r.fulfill({ contentType: 'image/svg+xml', headers: { 'access-control-allow-origin': '*' }, body: DOT }));
  // As the large hosts of fonts do it: a stylesheet with the parts, of which a page only loads what it has letters for.
  await page.route('https://pics.test/fonts.css', (r) => r.fulfill({ contentType: 'text/css', headers: { 'access-control-allow-origin': '*' }, body: '@font-face{font-family:"Mine";font-style:normal;font-weight:400;src:url(files/latin.woff2) format("woff2");unicode-range:U+0000-00FF, U+0131}@font-face{font-family:"Mine";font-style:normal;font-weight:400;src:url(files/greek.woff2) format("woff2");unicode-range:U+0370-03FF}' }));
  await page.route('https://pics.test/files/*.woff2', (r) => { fonts.push(r.request().url()); return r.fulfill({ contentType: 'font/woff2', headers: { 'access-control-allow-origin': '*' }, body: Buffer.from(font, 'base64') }); });
  await page.goto('http://pictures.test/');
  await page.addScriptTag({ content: code });
  const picture = (html: string): Promise<string> => page.evaluate(async ({ html, font, DOT }) => {
    const collection = (color: string): string => `<svg xmlns="http://www.w3.org/2000/svg"><style>.b{fill:${color}}circle{stroke:none}</style><symbol id="i"><circle class="b" r="40"/></symbol></svg>`;
    const files: Record<string, string> = { 'red.svg': collection('red'), 'blue.svg': collection('blue'), 'mine.woff2': font, 'index.html': `<!doctype html>${html}<!-- dot.svg -->`, 'dot.svg': DOT };
    const { bundlePage, checkPage } = (window as unknown as { preview: { bundlePage: (entry: string, source: object) => Promise<{ html: string }>; checkPage: (html: string, opts: object) => Promise<{ picture: string }> } }).preview;
    const bundled = await bundlePage('index.html', { files: Object.entries(files).map(([path, t]) => ({ path, size: t.length })), read: async (path: string) => (path === 'mine.woff2' ? Uint8Array.from(atob(font), (c) => c.charCodeAt(0)) : new TextEncoder().encode(files[path])) });
    return (await checkPage(bundled.html, { width: 400, height: 220, hosts: ['pics.test'] })).picture;
  }, { html, font, DOT });
  const [it, as, not] = [await picture(html), await picture(plain), await picture(other)];
  expect(it === as, 'looks as it should').toBe(true);
  expect(it !== not, 'and that can be told').toBe(true);
  expect(fonts.filter((url) => url.includes('greek'))).toEqual([]);
});

test('a page that is looked at is gone as soon as nobody may look any more', async ({ page }) => {
  await page.route('http://pictures.test/', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><body>' }));
  await page.goto('http://pictures.test/');
  await page.addScriptTag({ content: code });
  const got = await page.evaluate(async () => {
    const { checkPage } = (window as unknown as { preview: { checkPage: (html: string, opts: object) => Promise<unknown> } }).preview;
    const out: string[] = [];
    const frames = () => document.querySelectorAll('iframe').length;
    const end = new AbortController();
    const look = checkPage('<!doctype html><head></head><p>hi</p>', { signal: end.signal }).catch((e: Error) => { out.push(e.message); });
    out.push(`open ${frames()}`);
    end.abort(new Error('it is over'));
    out.push(`then ${frames()}`);
    await look;
    await checkPage('<!doctype html><head></head><p>hi</p>', { signal: end.signal }).catch((e: Error) => { out.push(`never, ${e.message}`); });
    return [...out, `last ${frames()}`];
  });
  expect(got).toEqual(['open 1', 'then 0', 'it is over', 'never, it is over', 'last 0']);
});

test('the look says what the page has and its picture cannot', async ({ page }) => {
  await page.route('http://pictures.test/', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><body>' }));
  await page.route('https://pics.test/**', (r) => r.fulfill({ contentType: 'image/svg+xml', headers: { 'access-control-allow-origin': 'https://pics.test' }, body: DOT }));
  await page.goto('http://pictures.test/');
  await page.addScriptTag({ content: code });
  const look = await page.evaluate(async () => {
    const { bundlePage, checkPage } = (window as unknown as { preview: { bundlePage: (entry: string, source: object) => Promise<{ html: string }>; checkPage: (html: string, opts: object) => Promise<{ without?: string[]; blocked: string[]; problems: string[] }> } }).preview;
    const html = '<!doctype html><img src="https://pics.test/a.svg"><img src="https://other.test/b.svg"><a href="https://pics.test/c">c</a>';
    const { without, blocked, problems } = await checkPage((await bundlePage('index.html', { files: [{ path: 'index.html', size: html.length }], read: async () => new TextEncoder().encode(html) })).html, { hosts: ['pics.test'] });
    return { without, blocked, problems };
  });
  expect(look).toEqual({ without: ['https://pics.test/a.svg'], blocked: ['other.test'], problems: [] });
});
