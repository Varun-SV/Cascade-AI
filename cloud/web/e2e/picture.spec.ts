import { readdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { build, type Rollup } from 'vite';

/**
 * What the agents see of a page is a copy, drawn as a picture. Each of these pages has to look in it exactly like
 * another one that says the same in the plainest way, and unlike one that does not.
 */
const SOURCE = join(dirname(fileURLToPath(import.meta.url)), '../../../src/preview/browser');

const DOT = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><circle r="40" fill="green"/></svg>';
const row = (n: number): string => `<div style="height:30px;background:${n % 2 ? '#c33' : '#36c'};color:#fff">Line ${n}</div>`;
const rows = (from: number, to: number): string => Array.from({ length: to - from }, (_, n) => row(from + n)).join('');
const box = (inner: string): string => `<div id="b" style="width:200px;height:90px;overflow:hidden;position:relative">${inner}</div>`;
const text = '<p>שלום world, 123!</p><div style="display:flex;gap:5px"><i style="width:40px;height:20px;background:red"></i><i style="width:40px;height:20px;background:blue"></i></div>';
const dot = '<div style="width:90px;height:90px" id="d"></div>';
const indicator = '<div id="lamp" style="width:30px;height:30px;background:#36c"></div>';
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
  ['a visible indicator with an infinite animation',
    `<style>@keyframes visible{from,to{opacity:1}}#lamp{opacity:0;animation:visible 1s infinite}</style>${indicator}`,
    indicator, `<style>#lamp{opacity:0}</style>${indicator}`],
  ['an infinite animation paused during its second iteration',
    `${indicator}<script>const motion=lamp.animate([{transform:'translateX(0)'},{transform:'translateX(80px)'}],{duration:1000,iterations:Infinity});motion.pause();motion.playbackRate=-1;motion.currentTime=1250;</script>`,
    `<style>#lamp{transform:translateX(20px)}</style>${indicator}`, indicator],
  ['the final frame of a finite animation',
    `<style>@keyframes enter{from{opacity:0}to{opacity:1}}#lamp{animation:enter 60s forwards}</style>${indicator}`,
    indicator, `<style>#lamp{opacity:0}</style>${indicator}`],
  ['a document language with a local override',
    '<html lang="tr"><body><p style="text-transform:uppercase">istanbul <span lang="en">istanbul</span></p>',
    '<p>İSTANBUL <span>ISTANBUL</span></p>', '<p>ISTANBUL <span>ISTANBUL</span></p>'],
  ['a dialog with its enclosing language',
    '<html lang="en"><body><section lang="tr"><dialog id="d" style="text-transform:uppercase">istanbul</dialog></section><script>d.showModal()</script>',
    '<dialog id="d">İSTANBUL</dialog><script>d.showModal()</script>', '<dialog id="d">ISTANBUL</dialog><script>d.showModal()</script>'],
  ['a broad important rule that matches the element measuring defaults', `<style>div:nth-of-type(1){background-color:red!important}</style>${dot}`, `<style>#d{background-color:red}</style>${dot}`, dot],
  ['quoted CSS captions next to an actual image',
    `<style>/* It's text: url(missing.svg) */ p{--caption:"url(dot.svg)"}p::before{content:"url(dot.svg)"}p::after{content:var(--caption)}i{display:block;width:40px;height:40px;background:url(dot.svg)}</style><p> / </p><i></i>`,
    '<p>url(dot.svg) / url(dot.svg)</p><img style="display:block" src="dot.svg">',
    '<p> / </p><img style="display:block" src="dot.svg">'],
  ['a page from right to left', `<html dir="rtl"><body>${text}`, `<html><body dir="rtl">${text}`, `<html><body>${text}`],
  ['a narrow page from right to left', `<html dir="rtl"><body style="max-width:200px;margin:0">${text}`, `<html><body dir="rtl" style="max-width:200px;margin:0 0 0 auto">${text}`, `<html dir="rtl"><body>${text}`],
  ['a list that is scrolled', `${box(rows(0, 20))}<script>b.scrollTop = 300</script>`, box(rows(10, 20)), box(rows(0, 20))],
  ['a scrolled list with a header that stays', `${box(`<div style="position:sticky;top:0;height:30px;background:#222;z-index:1"></div>${rows(0, 20)}`)}<script>b.scrollTop = 300</script>`, box(`<div style="height:30px;background:#222"></div>${rows(10, 20)}`), box(rows(10, 20))],
  ['a scrolled list with a heading that does not stick yet', `${box(`<div style="height:100px;background:#eee"></div><div style="position:sticky;top:0;height:30px;background:#222"></div>${rows(0, 20)}`)}<script>b.scrollTop = 60</script>`, box(`<div style="height:40px;background:#eee"></div><div style="height:30px;background:#222"></div>${rows(0, 20)}`), box(`<div style="height:100px;background:#eee"></div>${rows(0, 20)}`)],
  ['a scrolled list with a heading that sticks within a part', `${box(`<section>${rows(0, 4)}</section><section><div style="position:sticky;top:0;height:30px;background:#222"></div>${rows(4, 20)}</section>`)}<script>b.scrollTop = 240</script>`, box(`<div style="height:30px;background:#222"></div>${rows(8, 20)}`), box(rows(8, 20))],
  ['a scrolled list with something moved in it', `${box(`<div style="translate:40px 20px;height:30px;width:60px;background:#222"></div><div style="translate:50%;height:30px;width:60px;background:#c33"></div>${rows(0, 20)}`)}<script>b.scrollTop = 10</script>`, box(`<div style="margin:10px 0 0 40px;height:30px;width:60px;background:#222"></div><div style="margin:-20px 0 0 30px;height:30px;width:60px;background:#c33;position:relative"></div>${rows(0, 20)}`), box(rows(0, 20))],
  ['a scrolled list whose parts are placed by it', `${box(`<section style="height:200px;background:#eee"><i style="position:absolute;left:20px;top:70px;width:30px;height:30px;background:#c33"></i></section>${rows(0, 9)}`)}<script>b.scrollTop = 50</script>`, box(`<section style="height:150px;background:#eee"><i style="position:absolute;left:20px;top:20px;width:30px;height:30px;background:#c33"></i></section>${rows(0, 9)}`), box(`<section style="height:150px;background:#eee"></section>`)],
  ['a scrolled row that is laid out with flex', '<div id="b" style="display:flex;gap:10px;padding:5px;width:150px;overflow:hidden;border:2px solid">' + [1, 2, 3, 4].map((n) => `<i style="flex:0 0 80px;height:40px;background:${n % 2 ? 'red' : 'blue'}"></i>`).join('') + '</div><script>b.scrollLeft = 60</script>', '<div style="padding:5px;width:150px;height:40px;overflow:hidden;border:2px solid;position:relative">' + [1, 2, 3, 4].map((n) => `<i style="position:absolute;left:${5 + (n - 1) * 90 - 60}px;width:80px;height:40px;background:${n % 2 ? 'red' : 'blue'}"></i>`).join('') + '</div>', '<div style="width:150px;height:40px;border:2px solid;padding:5px"></div>'],
  ['a button that stays on screen', '<div style="height:900px;background:#eee"></div><i style="position:fixed;bottom:20px;right:20px;width:40px;height:40px;background:#c33"></i><b style="position:fixed;inset:0;z-index:-1;background:#3c3"></b>', '<style>html{overflow:hidden}</style><div style="height:900px;background:#eee"></div><i style="position:absolute;top:160px;left:340px;width:40px;height:40px;background:#c33"></i><b style="position:absolute;left:0;top:0;width:400px;height:220px;z-index:-1;background:#3c3"></b>', '<div style="height:900px;background:#eee"></div>'],
  ['a font from a stylesheet that lets a page read it', `<link rel="stylesheet" crossorigin="anonymous" href="https://pics.test/fonts.css">${mine}`, `<style>${face}</style>${mine}`, mine],
  ['a font from a stylesheet that another imports', `<style>@import url("https://pics.test/all.css") screen;</style>${mine}`, `<style>${face}</style>${mine}`, mine],
  ['pictures from a host that was allowed', '<style>p{width:40px;height:40px;background:url(https://pics.test/dot.svg?a=1&b=2)}</style><img src="https://pics.test/dot.svg"><p></p>', '<style>p{width:40px;height:40px;background:url(dot.svg)}</style><img src="dot.svg"><p></p>', '<img width="40" height="40"><p></p>'],
  ['a choice of pictures from a host that was allowed', '<picture><source media="(max-width: 10px)" srcset="none.png"><source srcset="https://pics.test/dot.svg?wide 1x"><img src="none.png"></picture>', '<img src="dot.svg">', '<img width="40" height="40">'],
  ['a dialog in front of all else', '<style>dialog{border:0;outline:0;padding:0;width:100px;height:60px;background:#c33}dialog::backdrop{background:rgb(0, 0, 0, .4)}</style><div style="position:relative;z-index:9"><dialog id="d"></dialog></div><div style="position:relative;z-index:10;height:220px;background:#3c3"></div><script>d.showModal()</script>', '<div style="height:220px;background:#3c3"></div><div style="position:absolute;inset:0;background:rgb(0, 0, 0, .4)"></div><div style="position:absolute;left:150px;top:80px;width:100px;height:60px;background:#c33"></div>', '<div style="height:220px;background:#3c3"></div>'],
  ['a page with names that XML does not know', '<div @click="go()" :class="x" v-on:click.prevent="go()" x-on:click="go()" "odd" style="width:40px;height:40px;background:#c33"></div><x:y style="display:block;width:40px;height:40px;background:#36c"></x:y>&#1;', '<div style="width:40px;height:40px;background:#c33"></div><div style="width:40px;height:40px;background:#36c"></div>', '<p></p>'],
  ['a large first letter', '<style>p::first-letter{font-size:50px;color:#c33;float:left}</style><p style="font:20px serif">Once upon a time</p>', '<p style="font:20px serif"><span style="font-size:50px;color:#c33;float:left">O</span>nce upon a time</p>', '<p style="font:20px serif">Once upon a time</p>'],
  ['a text that is cut after two lines', '<p style="font:20px monospace;margin:0;width:125px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden">aaaa bbbb cccc dddd eeee ffff</p>', '<p style="font:20px monospace;margin:0;width:125px">aaaa bbbb<br>cccc dddd<span>…</span></p>', '<p style="font:20px monospace;margin:0;width:125px">aaaa bbbb<br>cccc dddd</p>'],
  ...(['a.showModal(); b.showModal()', 'b.showModal(); a.showModal()', 'b.showModal(); a.showPopover()', 'a.showModal(); a.close(); b.showModal(); a.showModal()', 'a.showModal(); b.showModal(); a.showModal()', 'a.showPopover(); b.showModal(); try { a.showPopover() } catch {}'].map((open, n): [string, string, string, string] => {
    const lying = (first: string, second: string) => `<style>i{position:absolute;width:100px;height:100px}</style><i style="left:${first === 'red' ? 20 : 70}px;top:20px;background:${first}"></i><i style="left:${second === 'red' ? 20 : 70}px;top:20px;background:${second}"></i>`;
    const both = [lying('red', 'blue'), lying('blue', 'red')] as const;
    const top = [0, 4, 5].includes(n) ? 0 : 1; // Whether the blue one, `b`, or the red one is in front.
    return [`two dialogs, by ${open}`, `<style>dialog{margin:0;border:0;padding:0;outline:0;width:100px;height:100px;top:20px}dialog::backdrop{background:none}</style><dialog id="a" ${open.includes('Popover') ? 'popover="manual"' : ''} style="left:20px;background:red"></dialog><dialog id="b" style="left:70px;background:blue"></dialog><script>${open}</script>`, both[top], both[1 - top]];
  })),
  ['the hint in a field', '<style>input{border:0;padding:0;font:20px serif;width:200px;height:30px}input::placeholder{color:#c33;opacity:1}</style><input placeholder="Your name">', '<style>input{border:0;padding:0;font:20px serif;width:200px;height:30px;color:#c33}</style><input value="Your name">', '<input style="border:0;padding:0;font:20px serif;width:200px;height:30px;color:#c33">'],
  ['the marks of a list', '<style>li::marker{color:#c33;content:"> "}</style><ul><li>one<li>two</ul>', `<ul style="list-style-type:'> '"><li style="color:#c33"><span style="color:#000">one</span><li style="color:#c33"><span style="color:#000">two</span></ul>`, '<ul><li>one<li>two</ul>'],
  ['drawings with pictures from a host that was allowed', '<svg width="90" height="40"><image href="https://pics.test/dot.svg?new" width="40" height="40"/><image xlink:href="https://pics.test/dot.svg?old" x="45" width="40" height="40"/></svg>', '<svg width="90" height="40"><image href="dot.svg" width="40" height="40"/><image href="dot.svg" x="45" width="40" height="40"/></svg>', '<svg width="90" height="40"></svg>'],
  ['the cover of a video from a host that was allowed', '<video preload="none" width="40" height="40" poster="https://pics.test/dot.svg"></video><input type="image" src="https://pics.test/dot.svg?send">', '<img src="dot.svg"><span style="font-size:0"></span> <img src="dot.svg">'.replace('> <', '><'), '<img width="40" height="40">'],
  ['a ground that stands still from a host that was allowed', '<style>body{margin:0}div{height:50px;background:center/cover fixed url("https://pics.test/dot.svg")}</style><div></div>', '<style>body{margin:0}div{height:50px;background:center/cover fixed url(dot.svg)}</style><div></div>', '<div></div>'],
  ['a font from a host that was allowed', `<link rel="stylesheet" href="https://pics.test/fonts.css">${mine}`, `<style>${face}</style>${mine}`, mine],
  ['a choice of pictures', `<style>#d{background:image-set("dot.svg" 1x)}</style>${dot}`, `<style>#d{background:url(dot.svg)}</style>${dot}`, dot],
  ['a choice of pictures that a script makes', `${dot}<script>const s = document.createElement('style'); s.textContent = '#d{background:image-set("dot.svg" 1x)}'; document.head.append(s)</script>`, `<style>#d{background:url(dot.svg)}</style>${dot}`, dot],
  ['icons of components that call them the same', `<x-a></x-a><x-b></x-b><script>
<!--
for (const [name, color] of [['x-a', '#c33'], ['x-b', '#36c']]) customElements.define(name, class extends HTMLElement { connectedCallback() { this.attachShadow({ mode: 'closed' }).innerHTML = '<svg style="display:none"><symbol id="i"><path fill="' + color + '" d="M0 0h40v40h-40z"/></symbol></svg><svg style="display:block" width="60" height="50"><linearGradient id="g"><stop stop-color="' + color + '"/></linearGradient><use href="#i"/><path fill="url(#g)" d="M45 0h10v40h-10z"/></svg>'; } });
//-->
</script>`, ['#c33', '#36c'].map((color) => `<svg style="display:block" width="60" height="50"><path fill="${color}" d="M0 0h40v40h-40zM45 0h10v40h-10z"/></svg>`).join(''), ['#c33', '#c33'].map((color) => `<svg style="display:block" width="60" height="50"><path fill="${color}" d="M0 0h40v40h-40zM45 0h10v40h-10z"/></svg>`).join('')],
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
  ['a declarative closed shadow root', `<div id="card"><template shadowrootmode="closed"><style>${css}</style><h2>Inside</h2><slot></slot><div><template shadowrootmode="closed"><p>Nested</p><iframe hidden></iframe></template></div></template><b>Slotted</b></div>
    <script>document.body.append(document.getElementById('card').shadowRoot === null && !window.frames.length ? 'Closed' : 'Exposed')</script>`,
    `<style>${css}</style><div><h2>Inside</h2><b>Slotted</b><div><p>Nested</p></div></div>Closed`, '<div><b>Slotted</b></div>Closed'],
  ['a stylesheet made by the page from a blob', `<h2>Local</h2><script>const link = document.createElement('link'); link.rel = 'stylesheet'; link.href = URL.createObjectURL(new Blob(['${css}'], { type: 'text/css' })); document.head.append(link)</script>`, `<style>${css}</style><h2>Local</h2>`, '<h2>Local</h2>'],
  ['a font from a stylesheet without an element', `<script>const s = new CSSStyleSheet(); s.replaceSync('${face}'); document.adoptedStyleSheets = [s]</script>${mine}`, `<style>${face}</style>${mine}`, mine],
];

let code = '';
let font = '';
test.beforeAll(async () => {
  const made = await build({
    configFile: false, logLevel: 'silent',
    plugins: [{ name: 'entry', resolveId: (id) => (id.endsWith('pictures.ts') ? join(SOURCE, 'pictures.ts') : null), load: (id) => (id === join(SOURCE, 'pictures.ts') ? "export { bundlePage } from './bundle.ts'; export { checkPage, listen, outerPage } from './frame.ts'; export { pageFaults } from './notes.ts';" : null) }],
    build: { write: false, minify: false, lib: { entry: 'pictures.ts', formats: ['iife'], name: 'preview' } },
  }) as Rollup.RollupOutput[];
  // One of the app's own fonts.
  const fonts = join(dirname(createRequire(import.meta.url).resolve('@fontsource-variable/source-serif-4/package.json')), 'files');
  font = readFileSync(join(fonts, readdirSync(fonts).find((f) => /-latin-wght-normal\.woff2$/.test(f))!)).toString('base64');
  code = made[0]!.output[0].code;
});

/**
 * A request that a frame makes just as it comes into being sometimes gets past `page.route`, to the real network. Then
 * the page itself has not got the file, and its picture says nothing. So `asked` counts what came here: once for the
 * page and once for its picture. Without both, `go` is done again.
 */
async function answered<T>(asked: Map<string, number>, paths: readonly string[], go: () => Promise<T>): Promise<T> {
  for (let tries = 0; tries < 6; tries++) {
    asked.clear();
    const got = await go();
    if (paths.every((path) => (asked.get(path) ?? 0) > 1)) return got;
  }
  throw new Error(`Not all of ${paths.join(', ')} were asked for twice, but ${JSON.stringify([...asked])}`);
}
const count = (asked: Map<string, number>, url: string): number => { const { pathname, search } = new URL(url); const n = (asked.get(pathname + search) ?? 0) + 1; asked.set(pathname + search, n); return n; };

for (const [name, html, plain, other] of same) test(`the picture shows ${name} as it is`, async ({ page }) => {
  await page.route('http://pictures.test/', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><body>' }));
  const asked = new Map<string, number>();
  await page.route('https://pics.test/**', (r) => { count(asked, r.request().url()); return r.fulfill({ contentType: 'image/svg+xml', headers: { 'access-control-allow-origin': '*' }, body: DOT }); });
  // As the large hosts of fonts do it: a stylesheet with the parts, of which a page only loads what it has letters for.
  await page.route('https://pics.test/fonts.css', (r) => { count(asked, r.request().url()); return r.fulfill({ contentType: 'text/css', headers: { 'access-control-allow-origin': '*' }, body: '@font-face{font-family:"Mine";font-style:normal;font-weight:400;src:url(files/latin.woff2) format("woff2");unicode-range:U+0000-00FF, U+0131}@font-face{font-family:"Mine";font-style:normal;font-weight:400;src:url(files/greek.woff2) format("woff2");unicode-range:U+0370-03FF}' }); });
  await page.route('https://pics.test/all.css', (r) => { count(asked, r.request().url()); return r.fulfill({ contentType: 'text/css', headers: { 'access-control-allow-origin': '*' }, body: '@import "fonts.css";' }); });
  await page.route('https://pics.test/files/*.woff2', (r) => { count(asked, r.request().url()); setTimeout(() => void r.fulfill({ contentType: 'font/woff2', headers: { 'access-control-allow-origin': '*' }, body: Buffer.from(font, 'base64') }), 1_200); });
  await page.goto('http://pictures.test/');
  await page.addScriptTag({ content: code });
  const picture = (html: string): Promise<string> => page.evaluate(async ({ html, font, DOT }) => {
    const collection = (color: string): string => `<svg xmlns="http://www.w3.org/2000/svg"><style>.b{fill:${color}}circle{stroke:none}</style><symbol id="i"><circle class="b" r="40"/></symbol></svg>`;
    const files: Record<string, string> = { 'red.svg': collection('red'), 'blue.svg': collection('blue'), 'mine.woff2': font, 'index.html': `<!doctype html>${html}<!-- dot.svg -->`, 'dot.svg': DOT };
    const { bundlePage, checkPage } = (window as unknown as { preview: { bundlePage: (entry: string, source: object) => Promise<{ html: string }>; checkPage: (html: string, opts: object) => Promise<{ picture: string }> } }).preview;
    const bundled = await bundlePage('index.html', { files: Object.entries(files).map(([path, t]) => ({ path, size: t.length })), read: async (path: string) => (path === 'mine.woff2' ? Uint8Array.from(atob(font), (c) => c.charCodeAt(0)) : new TextEncoder().encode(files[path])) });
    return (await checkPage(bundled.html, { width: 400, height: 220, hosts: ['pics.test'] })).picture;
  }, { html, font, DOT });
  const from = [...html.matchAll(/https:\/\/pics\.test([^"')\s>]*)/g)].map((m) => m[1]!);
  const it = await answered(asked, html.includes('crossorigin') ? ['/files/latin.woff2'] : html.includes('.css') ? [...from, '/fonts.css', '/files/latin.woff2'] : from, () => picture(html));
  expect([...asked.keys()].filter((path) => path.includes('greek'))).toEqual([]);
  const [as, not] = [await picture(plain), await picture(other)];
  const where = it === as ? '' : await page.evaluate(async ([a, b]) => {
    const points = async (src: string) => { const img = new Image(); img.src = src; await img.decode(); const c = Object.assign(document.createElement('canvas'), { width: 400, height: 220 }); const x = c.getContext('2d')!; x.drawImage(img, 0, 0); return x.getImageData(0, 0, 400, 220).data; };
    const [p, q] = [await points(a), await points(b)];
    const off = [...Array(400 * 220).keys()].filter((n) => [0, 1, 2].some((k) => Math.abs(p[n * 4 + k]! - q[n * 4 + k]!) > 2));
    if (!off.length) return ''; // Half-transparent colours are rounded by the computer's graphics, not always the same way.
    const at = (d: Uint8ClampedArray, n: number) => [...d.slice(n * 4, n * 4 + 3)].join();
    return `${off.length} points, from ${Math.min(...off.map((n) => n % 400))},${Math.floor(off[0]! / 400)} to ${Math.max(...off.map((n) => n % 400))},${Math.floor(off.at(-1)! / 400)}; the first is ${at(p, off[0]!)} and should be ${at(q, off[0]!)}`;
  }, [it, as] as const);
  if (it !== as) for (const [which, one] of [['it', it], ['as', as]] as const) await test.info().attach(which, { contentType: 'image/png', body: Buffer.from(one.split(',')[1]!, 'base64') });
  expect(where, 'looks as it should').toBe('');
  expect(it !== not, 'and that can be told').toBe(true);
});

test('the serialized picture carries language without relying on Chromium’s -webkit-locale', async ({ page }) => {
  await page.route('http://pictures.test/', r => r.fulfill({ contentType: 'text/html', body: '<!doctype html><body>' }));
  await page.goto('http://pictures.test/');
  await page.addScriptTag({ content: code });
  const problems = await page.evaluate(async () => {
    const { bundlePage, checkPage } = (window as unknown as { preview: { bundlePage: (entry: string, source: object) => Promise<{ html: string }>; checkPage: (html: string, opts: object) => Promise<{ problems: string[] }> } }).preview;
    const source = `<!doctype html><html lang="tr"><body><p>istanbul</p><section lang="en"><dialog id="d">istanbul</dialog></section><script>
      d.showModal();
      const serialize = XMLSerializer.prototype.serializeToString;
      XMLSerializer.prototype.serializeToString = function(root) {
        const xml = serialize.call(this, root);
        if (root.querySelector?.('dialog')) {
          const doc = new DOMParser().parseFromString(xml, 'application/xml');
          console.error('languages ' + ['p', 'dialog'].map(tag => doc.querySelector(tag)?.closest('[lang]')?.getAttribute('lang')).join('/'));
        }
        return xml;
      };
    </script>`;
    const { html } = await bundlePage('index.html', { files: [{ path: 'index.html', size: source.length }], read: async () => new TextEncoder().encode(source) });
    return (await checkPage(html, {})).problems;
  });
  expect(problems).toEqual([expect.stringContaining('languages tr/en')]);
});

test('files named only by a click reach the repair check', async ({ page }) => {
  await page.route('http://pictures.test/', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><body>' }));
  await page.goto('http://pictures.test/');
  await page.addScriptTag({ content: code });
  const result = await page.evaluate(async () => {
    const { bundlePage, checkPage } = (window as unknown as { preview: typeof import('../../../src/preview/browser/bundle') & typeof import('../../../src/preview/browser/frame') }).preview;
    const source = `<button>Open</button><script>
      document.querySelector('button').onclick = () => {
        for (const tag of ['img', 'script']) {
          const el = document.createElement(tag);
          el.src = ['gone', tag === 'img' ? 'png' : 'js'].join('.') + '?v=2';
          document.body.append(el);
        }
      };
    </script>`;
    const { html, missing } = await bundlePage('site/index.html', {
      files: [{ path: 'site/index.html', size: source.length }], read: async () => new TextEncoder().encode(source),
    });
    const look = await checkPage(html, { press: true });
    return { missing, problems: look.problems, failed: look.failedResources?.sort() };
  });
  expect(result.missing).toEqual([]);
  expect(result.problems.join(' ')).toContain('could not load gone.png');
  expect(result.failed).toEqual(['gone.js?v=2', 'gone.png?v=2']);
});

test('repair presses only controls a user can reach, including SVG and below the fold', async ({ page }) => {
  await page.route('http://pictures.test/', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><body>' }));
  await page.goto('http://pictures.test/');
  await page.addScriptTag({ content: code });
  const errors = (source: string) => page.evaluate(async (source) => {
    const { bundlePage, checkPage } = (window as unknown as { preview: typeof import('../../../src/preview/browser/bundle') & typeof import('../../../src/preview/browser/frame') }).preview;
    const { html } = await bundlePage('index.html', {
      files: [{ path: 'index.html', size: source.length }], read: async () => new TextEncoder().encode(source),
    });
    return (await checkPage(html, { width: 440, height: 240, press: true })).errors;
  }, source);
  expect(await errors(`
    <button style="visibility:hidden" onclick="hiddenClick()">Hidden</button>
    <div style="visibility:hidden"><button onclick="hiddenParent()">Inherited</button></div>
    <button style="pointer-events:none" onclick="noPointer()">Blocked</button>
    <span style="opacity:0"><button onclick="transparent()">Transparent</button></span>
    <div inert><button onclick="inertClick()">Inert</button></div>
    <button disabled onclick="disabledClick()">Disabled</button>
    <div role="button" aria-disabled="true" onclick="disabledRole()">Off</div>
    <div style="position:relative"><button onclick="covered()">Covered</button><div style="position:absolute;inset:0"></div></div>
    <div style="height:18px;overflow:hidden"><div style="height:500px"></div><button onclick="clipped()">Clipped</button></div>
    <svg role="button" aria-label="Cart" width="20" height="20" onclick="cart()"></svg>
    <div style="height:500px"></div><button onclick="buy()"><span>Buy</span></button>
  `)).toEqual([
    expect.stringContaining('After a click on “Cart”: ReferenceError: cart is not defined'),
    expect.stringContaining('After a click on “Buy”: ReferenceError: buy is not defined'),
  ]);
  expect(await errors(`<button onclick="behind()">Behind</button>
    <div><template shadowrootmode="closed"><button onclick="behindModal()">Behind modal</button></template></div>
    <dialog><button onclick="confirmOrder()">Order</button></dialog><script>document.querySelector('dialog').showModal()</script>
  `)).toEqual([expect.stringContaining('After a click on “Order”: ReferenceError: confirmOrder is not defined')]);
  expect(await errors(`
    <style>body { overflow:hidden } section { height:36px; overflow:auto; scroll-behavior:smooth }</style>
    <section><div style="height:100px"></div><button onclick="moreItems()">More</button></section>
    <section style="overflow:scroll">
      <div style="height:400px"></div>
      <div><template shadowrootmode="closed">
        <div style="width:100px;overflow-x:auto"><button style="margin-left:260px" onclick="saveItem()">Save</button></div>
      </template></div>
    </section>
    <div>
      <template shadowrootmode="closed"><div style="height:36px;overflow:auto"><div style="height:100px"></div><slot></slot></div></template>
      <button onclick="addItem()">Add</button>
    </div>
    <section style="overflow-x:hidden"><div style="height:90px"></div><button style="margin-left:500px" onclick="hiddenAxis()">Hidden</button></section>
    <section style="overflow:clip"><div style="height:90px"></div><button onclick="clipped()">Clipped</button></section>
    <div style="position:relative">
      <section><div style="height:90px"></div><button onclick="covered()">Covered</button></section>
      <div style="position:absolute;inset:0"></div>
    </div>
  `)).toEqual([
    expect.stringContaining('After a click on “More”: ReferenceError: moreItems is not defined'),
    expect.stringContaining('After a click on “Save”: ReferenceError: saveItem is not defined'),
    expect.stringContaining('After a click on “Add”: ReferenceError: addItem is not defined'),
  ]);
  expect(await errors(`
    <div aria-hidden="true"><template shadowrootmode="closed"><button onclick="hiddenHost()">Hidden</button></template></div>
    <div style="position:relative">
      <div><template shadowrootmode="open"><button onclick="coveredHost()">Covered</button></template></div>
      <div style="position:absolute;inset:0"></div>
    </div>
    <div id="shop"><template shadowrootmode="open">
      <button onclick="showCart()"><span>Cart</span></button>
      <div style="position:relative">
        <div><template shadowrootmode="closed"><button onclick="coveredInside()">Covered inside</button></template></div>
        <div style="position:absolute;inset:0"></div>
      </div>
      <div style="height:500px"></div>
      <div><template shadowrootmode="closed"><button onclick="pay()">Pay</button></template></div>
      <div id="actions"></div>
    </template></div>
    <script>document.querySelector('#shop').shadowRoot.getElementById('actions').attachShadow({mode:'closed'}).innerHTML =
      '<svg role="button" aria-label="Send" width="24" height="24" onclick="sendOrder()"></svg>'</script>
  `)).toEqual([
    expect.stringContaining('After a click on “Cart”: ReferenceError: showCart is not defined'),
    expect.stringContaining('After a click on “Pay”: ReferenceError: pay is not defined'),
    expect.stringContaining('After a click on “Send”: ReferenceError: sendOrder is not defined'),
  ]);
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
  const asked = new Map<string, number>();
  await page.route('https://pics.test/**', (r) => { count(asked, r.request().url()); return r.fulfill({ contentType: 'image/svg+xml', headers: { 'access-control-allow-origin': 'https://pics.test' }, body: DOT }); });
  await page.goto('http://pictures.test/');
  await page.addScriptTag({ content: code });
  const look = await answered(asked, ['/a.svg'], () => page.evaluate(async () => {
    const { bundlePage, checkPage } = (window as unknown as { preview: { bundlePage: (entry: string, source: object) => Promise<{ html: string }>; checkPage: (html: string, opts: object) => Promise<{ without?: string[]; blocked: string[]; problems: string[] }> } }).preview;
    const html = '<!doctype html><img src="https://pics.test/a.svg"><img src="https://other.test/b.svg"><a href="https://pics.test/c">c</a>';
    const { without, blocked, problems } = await checkPage((await bundlePage('index.html', { files: [{ path: 'index.html', size: html.length }], read: async () => new TextEncoder().encode(html) })).html, { hosts: ['pics.test'] });
    return { without, blocked, problems };
  }));
  expect(look).toEqual({ without: ['https://pics.test/a.svg'], blocked: ['other.test'], problems: [] });
});

test('a picture comes in time and with what fits, however much the page has from elsewhere', async ({ page }) => {
  await page.route('http://pictures.test/', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><body>' }));
  const asked = new Map<string, number>();
  const large = DOT.replace('<circle', `<!--${'x'.repeat(30_000_000)}--><circle`);
  // The page has all of them. Asked again for the picture, the slow ones never come to an end.
  await page.route('https://pics.test/**', (r) => {
    const { pathname } = new URL(r.request().url());
    if (count(asked, r.request().url()) > 1 && pathname.startsWith('/slow')) return;
    const css = pathname.endsWith('.css');
    return r.fulfill({ contentType: css ? 'text/css' : 'image/svg+xml', headers: { 'access-control-allow-origin': '*' }, body: css ? `@font-face{font-family:Mine;src:url(data:font/woff2;base64,${font})}` : pathname === '/large.svg' ? large : DOT });
  });
  await page.goto('http://pictures.test/');
  await page.addScriptTag({ content: code });
  const look = (html: string) => page.evaluate(async (html) => {
    const { bundlePage, checkPage } = (window as unknown as { preview: { bundlePage: (entry: string, source: object) => Promise<{ html: string }>; checkPage: (html: string, opts: object) => Promise<{ without?: string[]; picture: string }> } }).preview;
    const begun = performance.now();
    const { without, picture } = await checkPage((await bundlePage('index.html', { files: [{ path: 'index.html', size: html.length }], read: async () => new TextEncoder().encode(html) })).html, { hosts: ['pics.test'], width: 400, height: 200 });
    return { without: without?.sort(), picture, took: performance.now() - begun };
  }, `<!doctype html>${html}`);
  const styles = '<link rel="stylesheet" href="https://pics.test/slow1.css"><link rel="stylesheet" href="https://pics.test/slow2.css"><link rel="stylesheet" href="https://pics.test/slow3.css">';
  const it = await answered(asked, ['/slow1.css', '/slow2.css', '/slow3.css', '/slow.svg', '/large.svg', '/dot.svg'], () => look(`${styles}${mine}<img src="https://pics.test/dot.svg"><img src="https://pics.test/large.svg"><img src="https://pics.test/slow.svg">`));
  expect(it.without).toEqual(['https://pics.test/large.svg', 'https://pics.test/slow.svg', ...[1, 2, 3].map((n) => `https://pics.test/slow${n}.css (its fonts)`)]);
  expect(it.took).toBeLessThan(11_000);
  // The one that fits is there.
  expect(it.picture).not.toBe((await look('<img width="40" height="40"><img width="40" height="40"><img width="40" height="40">')).picture);
});

test('stylesheets that import others share one queue and one time, and leave some for the rest', async ({ page }) => {
  await page.route('http://pictures.test/', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><body>' }));
  const asked = new Map<string, number>();
  let now = { open: 0, most: 0 };
  // Five that each import five, and each of those a chain. For the picture each takes half a second.
  await page.route('https://pics.test/**', async (r) => {
    const { pathname } = new URL(r.request().url());
    const again = count(asked, r.request().url()) > 1;
    const depth = pathname.split('-').length;
    const css = pathname.endsWith('.css');
    if (again && css) { const mine = now; mine.most = Math.max(mine.most, ++mine.open); await new Promise((ok) => { setTimeout(ok, 500); }); mine.open--; }
    const inner = depth === 1 ? [0, 1, 2, 3, 4] : depth < 4 ? [0] : [];
    await r.fulfill({ contentType: css ? 'text/css' : 'image/svg+xml', headers: { 'access-control-allow-origin': '*' }, body: css ? `${inner.map((n) => `@import "${pathname.slice(1, -4)}-${n}.css";`).join('')}@font-face{font-family:Mine;src:url(data:font/woff2;base64,${font})}` : DOT }).catch(() => {});
  });
  await page.goto('http://pictures.test/');
  await page.addScriptTag({ content: code });
  const { without, took } = await answered(asked, ['/dot.svg', '/s0.css', '/s4.css'], () => { now = { open: 0, most: 0 }; return page.evaluate(async (html) => {
    const { bundlePage, checkPage } = (window as unknown as { preview: { bundlePage: (entry: string, source: object) => Promise<{ html: string }>; checkPage: (html: string, opts: object) => Promise<{ without?: string[] }> } }).preview;
    const begun = performance.now();
    const look = await checkPage((await bundlePage('index.html', { files: [{ path: 'index.html', size: html.length }], read: async () => new TextEncoder().encode(html) })).html, { hosts: ['pics.test'] });
    return { without: look.without ?? [], took: performance.now() - begun };
  }, `<!doctype html>${[0, 1, 2, 3, 4].map((n) => `<link rel="stylesheet" href="https://pics.test/s${n}.css">`).join('')}${mine}<img src="https://pics.test/dot.svg">`); });
  expect(now.most).toBeGreaterThan(1);
  expect(now.most).toBeLessThanOrEqual(6);
  expect(took).toBeLessThan(8_000);
  // Some did not come in time and are named. The picture beside them did.
  expect(without.length).toBeGreaterThan(0);
  expect(without.filter((one) => !one.endsWith('.css (its fonts)'))).toEqual([]);
});

test('grounds that stand still are read once, in the same queue and time as all else', async ({ page }) => {
  await page.route('http://pictures.test/', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><body>' }));
  const asked = new Map<string, number>();
  let now = { open: 0, most: 0, seen: [] as string[] };
  // For the page they are there at once. For the picture each takes a second and a half, and twenty of them more than there is.
  await page.route('https://pics.test/**', async (r) => {
    const url = r.request().url();
    if (count(asked, url) > 1) { const mine = now; mine.seen.push(url); mine.most = Math.max(mine.most, ++mine.open); await new Promise((ok) => { setTimeout(ok, 1_500); }); mine.open--; }
    await r.fulfill({ contentType: 'image/svg+xml', headers: { 'access-control-allow-origin': '*', 'cache-control': 'no-store' }, body: '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="green"/></svg>' }).catch(() => { /* it was given up */ });
  });
  await page.goto('http://pictures.test/');
  await page.addScriptTag({ content: code });
  const urls = Array.from({ length: 20 }, (_, n) => `https://pics.test/ground.svg?n=${n}`);
  const { picture, without, took } = await answered(asked, ['/ground.svg?n=0'], () => { now = { open: 0, most: 0, seen: [] }; return page.evaluate(async (html) => {
    const { bundlePage, checkPage } = (window as unknown as { preview: { bundlePage: (entry: string, source: object) => Promise<{ html: string }>; checkPage: (html: string, opts: object) => Promise<{ picture?: string; without?: string[] }> } }).preview;
    const begun = performance.now();
    const look = await checkPage((await bundlePage('index.html', { files: [{ path: 'index.html', size: html.length }], read: async () => new TextEncoder().encode(html) })).html, { hosts: ['pics.test'] });
    return { picture: look.picture, without: look.without ?? [], took: performance.now() - begun };
  }, `<!doctype html>${urls.slice(0, 18).map((url) => `<div style="height:9px;background:url(${url}) center/cover fixed"></div>`).join('')}<div style="height:9px;background:url(${urls[18]}) fixed,url(${urls[19]}) fixed"></div>`); });
  expect(picture).toMatch(/^data:image\/png/);
  expect(took).toBeLessThan(9_000);
  expect(now.most).toBeLessThanOrEqual(6);
  expect(new Set(now.seen).size).toBe(now.seen.length);
  expect(without.length).toBeGreaterThan(0);
  expect(without.every((one) => urls.includes(one))).toBe(true);
});

test('grounds that stand still and never come do not cost the picture', async ({ page }) => {
  await page.route('http://pictures.test/', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><body>' }));
  await page.route('https://pics.test/**', () => { /* it never answers */ });
  await page.goto('http://pictures.test/');
  await page.addScriptTag({ content: code });
  const { picture, without } = await page.evaluate(async (html) => {
    const { bundlePage, checkPage } = (window as unknown as { preview: { bundlePage: (entry: string, source: object) => Promise<{ html: string }>; checkPage: (html: string, opts: object) => Promise<{ picture?: string; without?: string[] }> } }).preview;
    const look = await checkPage((await bundlePage('index.html', { files: [{ path: 'index.html', size: html.length }], read: async () => new TextEncoder().encode(html) })).html, { hosts: ['pics.test'] });
    return { picture: look.picture, without: look.without ?? [] };
  }, `<!doctype html>${Array.from({ length: 18 }, (_, n) => `<div style="height:9px;background:url(https://pics.test/${n}.svg) center/cover fixed"></div>`).join('')}`);
  expect(picture).toMatch(/^data:image\/png/);
  expect(without).toHaveLength(18);
});

test('a classic ECMAScript file runs after parsing and imports from its own directory', async ({ page }) => {
  await page.route('http://pictures.test/', r => r.fulfill({ contentType: 'text/html', body: '<!doctype html><body>' }));
  await page.goto('http://pictures.test/');
  await page.addScriptTag({ content: code });
  await page.evaluate(async () => {
    const { bundlePage, outerPage } = (window as unknown as { preview: { bundlePage: (entry: string, source: object) => Promise<{ html: string }>; outerPage: (html: string) => string } }).preview;
    const files: Record<string, string> = {
      'index.html': '<!doctype html><script type="text/ecmascript" defer src="js/main.js"></script><p>Parsed</p>',
      'js/main.js': 'const p = document.querySelector("p"); import("./dep.js").then(m => p.textContent += m.default);',
      'js/dep.js': 'export default " and loaded";',
    };
    const { html } = await bundlePage('index.html', { files: Object.entries(files).map(([path, text]) => ({ path, size: text.length })), read: async (path: string) => new TextEncoder().encode(files[path]!) });
    const frame = document.createElement('iframe');
    frame.title = 'Preview';
    frame.setAttribute('sandbox', 'allow-scripts allow-forms');
    frame.srcdoc = outerPage(html);
    document.body.append(frame);
  });
  await expect(page.frameLocator('iframe[title="Preview"]').frameLocator('iframe').locator('p')).toHaveText('Parsed and loaded');
});

test('document.write loads local scripts in parser order with their original URLs', async ({ page }) => {
  await page.route('http://pictures.test/', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><body>' }));
  await page.goto('http://pictures.test/');
  await page.addScriptTag({ content: code });
  const files: Record<string, string> = {
    'index.html': `<!doctype html><body><script>
      window.log = [];
      document.write('<textarea hidden><script src=helper.js><\\/script></textarea><scr', 'ipt data-note="a > b" src="./helper.js?a=1&amp;b=2#here"><\\/script>');
      document.writeln('<SCRIPT SRC=second.js><\\/SCRIPT><iframe hidden></iframe>');
    </script><script>document.body.append(document.title = [...log, frames.length, document.querySelector('textarea').value].join('|'))</script>`,
    'helper.js': 'log.push(document.currentScript.src, document.currentScript.getAttribute("src"), document.currentScript.dataset.note)',
    'second.js': 'log.push("second")',
  };
  const result = await page.evaluate(async (files) => {
    const { bundlePage, checkPage, outerPage } = (window as unknown as { preview: { bundlePage: (entry: string, source: object) => Promise<{ html: string }>; checkPage: (html: string, opts: object) => Promise<{ title: string; problems: string[]; blocked: string[] }>; outerPage: (html: string) => string } }).preview;
    const { html } = await bundlePage('index.html', { files: Object.entries(files).map(([path, text]) => ({ path, size: text.length })), read: async (path: string) => new TextEncoder().encode(files[path]!) });
    const frame = document.createElement('iframe');
    frame.title = 'Preview';
    frame.setAttribute('sandbox', 'allow-scripts allow-forms');
    frame.srcdoc = outerPage(html);
    document.body.append(frame);
    const { title, problems, blocked } = await checkPage(html, {});
    return { title, problems, blocked };
  }, files);
  const title = 'https://site.invalid/helper.js?a=1&b=2#here|./helper.js?a=1&b=2#here|a > b|second|0|<script src=helper.js></script>';
  expect(result).toEqual({ title, problems: [], blocked: [] });
  await expect(page.frameLocator('iframe[title="Preview"]').frameLocator('iframe').locator('body')).toHaveText(title, { useInnerText: true });
});

test('edits to existing CSS rules load local pictures in the live page and its snapshot', async ({ page }) => {
  await page.route('http://pictures.test/', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><body>' }));
  await page.goto('http://pictures.test/');
  await page.addScriptTag({ content: code });
  const result = await page.evaluate(async (hero) => {
    const { bundlePage, checkPage, outerPage } = (window as unknown as { preview: { bundlePage: (entry: string, source: object) => Promise<{ html: string }>; checkPage: (html: string, opts: object) => Promise<{ picture: string; problems: string[]; blocked: string[] }>; outerPage: (html: string) => string } }).preview;
    const cards = '<style>div{display:inline-block;width:40px;height:40px}</style>' + '<div></div>'.repeat(8);
    const bundle = async (styles: string) => {
      const files: Record<string, string> = { 'index.html': `<!doctype html>${cards}${styles}`, 'hero.svg': hero };
      return (await bundlePage('index.html', { files: Object.entries(files).map(([path, text]) => ({ path, size: text.length })), read: async (path: string) => new TextEncoder().encode(files[path]!) })).html;
    };
    // The first !important rule also matches the hidden div used to measure defaults.
    const rules = Array.from({ length: 8 }, (_, i) => `div:nth-of-type(${i + 1}){}`).join('');
    const html = await bundle(`<style id="rules">${rules}</style>
      <script>
        const [one, two, three, four, five, six, seven, eight] = document.getElementById('rules').sheet.cssRules;
        const value = 'url("hero.svg")';
        one.style.setProperty('background-image', value, 'important');
        two.style.backgroundImage = value;
        three.style['background-image'] = value;
        four.style.cssText = 'background:' + value;
        five.style = 'background:' + value;
        six.style.background = value;
        // The final letter of "hero" is a CSS hex escape with a terminator.
        const escaped = 'her' + String.fromCharCode(92) + '6f .svg';
        seven.style.backgroundImage = 'url("' + escaped + '")';
        eight.style.setProperty('background-image', 'url(' + escaped + ')');
        document.body.dataset.priority = one.style.getPropertyPriority('background-image');
        const detached = document.createElement('span').style;
        detached.backgroundImage = value;
        document.body.dataset.detached = detached.backgroundImage;
        one.style.setProperty('--caption', '"url(hero.svg)"');
        document.body.dataset.caption = one.style.getPropertyValue('--caption');
      </script>`);
    const frame = document.createElement('iframe');
    frame.title = 'Preview';
    frame.setAttribute('sandbox', 'allow-scripts allow-forms');
    frame.srcdoc = outerPage(html);
    document.body.append(frame);
    const { picture, problems, blocked } = await checkPage(html, { width: 360, height: 70 });
    const plain = await checkPage(await bundle('<style>div{background:url(hero.svg)}</style>'), { width: 360, height: 70 });
    return { same: picture === plain.picture, problems, blocked };
  }, DOT);
  const site = page.frameLocator('iframe[title="Preview"]').frameLocator('iframe');
  await expect(site.locator('body')).toHaveAttribute('data-priority', 'important');
  await expect(site.locator('body')).toHaveAttribute('data-detached', 'url("hero.svg")');
  await expect(site.locator('body')).toHaveAttribute('data-caption', '"url(hero.svg)"');
  expect(await site.locator('div').evaluateAll((cards) => cards.map((d) => getComputedStyle(d).backgroundImage.includes('data:image/svg+xml')))).toEqual(Array(8).fill(true));
  expect(result).toEqual({ same: true, problems: [], blocked: [] });
});

test('rule mutations resolve pictures beside the owning stylesheet in both previews', async ({ page }) => {
  await page.route('http://pictures.test/', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><body>' }));
  await page.goto('http://pictures.test/');
  await page.addScriptTag({ content: code });
  const result = await page.evaluate(async (hero) => {
    const { bundlePage, checkPage, outerPage } = (window as unknown as { preview: { bundlePage: (entry: string, source: object) => Promise<{ html: string }>; checkPage: (html: string, opts: object) => Promise<{ picture: string; problems: string[]; blocked: string[] }>; outerPage: (html: string) => string } }).preview;
    const bundle = async (styles: string) => {
      const files: Record<string, string> = {
        'index.html': `<!doctype html><style>i,b,u,em{display:inline-block;width:40px;height:40px}</style>${styles}<i></i><b></b><u></u><em></em>`,
        // Identical stylesheets in different folders must keep distinct base URLs.
        'css/theme.css': 'i{}@media all{}', 'alt/theme.css': 'i{}@media all{}', 'hero.svg': hero.replace('green', 'red'),
        'css/hero.svg': hero, 'alt/hero.svg': hero.replace('green', 'blue'), 'css/only.svg': hero,
      };
      return (await bundlePage('index.html', { files: Object.entries(files).map(([path, text]) => ({ path, size: text.length })), read: async (path: string) => new TextEncoder().encode(files[path]!) })).html;
    };
    const html = await bundle(`<link rel="stylesheet" href="css/theme.css?v=1"><link rel="stylesheet" href="alt/theme.css"><script>
      const [first, second] = Array.from(document.querySelectorAll('link'), link => link.sheet);
      first.cssRules[0].style.backgroundImage = 'url("hero.svg")';
      second.cssRules[0].selectorText = 'b';
      second.cssRules[0].style.setProperty('background', 'url(hero.svg)');
      first.insertRule('u{background:url("only.svg")}');
      second.cssRules[1].insertRule('em{background:url(hero.svg)}');
    </script>`);
    const frame = document.createElement('iframe');
    frame.title = 'Preview';
    frame.setAttribute('sandbox', 'allow-scripts allow-forms');
    frame.srcdoc = outerPage(html);
    document.body.append(frame);
    const size = { width: 220, height: 70 };
    const { picture, problems, blocked } = await checkPage(html, size);
    const plain = await checkPage(await bundle('<style>i{background:url(css/hero.svg)}b{background:url(alt/hero.svg)}u{background:url(css/only.svg)}em{background:url(alt/hero.svg)}</style>'), size);
    return { same: picture === plain.picture, problems, blocked };
  }, DOT);
  const site = page.frameLocator('iframe[title="Preview"]').frameLocator('iframe');
  await expect(site.locator('i,b,u,em')).toHaveCount(4);
  const images = await site.locator('i,b,u,em').evaluateAll((els) => els.map((el) => getComputedStyle(el).backgroundImage));
  const blue = DOT.replace('green', 'blue');
  expect(images).toEqual([DOT, blue, DOT, blue].map((svg) => `url("data:image/svg+xml;base64,${btoa(svg)}")`));
  expect(result).toEqual({ same: true, problems: [], blocked: [] });
});

test('snapshot counter styles cannot request unapproved symbols', async ({ page }) => {
  await page.route('http://pictures.test/', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><body>' }));
  let requests = 0;
  await page.route('https://blocked.test/**', (r) => { requests++; return r.abort(); });
  await page.goto('http://pictures.test/');
  await page.addScriptTag({ content: code });
  const { picture } = await page.evaluate(async () => {
    const { bundlePage, checkPage } = (window as unknown as { preview: { bundlePage: (entry: string, source: object) => Promise<{ html: string }>; checkPage: (html: string, opts: object) => Promise<{ picture: string }> } }).preview;
    const html = `<!doctype html><style>
        @counter-style signs { system: cyclic; symbols: url("https://blocked.test/symbol.svg"); }
        @counter-style labels { system: cyclic; symbols: "url(https://blocked.test/text.svg)"; }
      </style><ol><li style="list-style-type: signs">One<li style="list-style-type: labels">Two</ol>`;
    return checkPage((await bundlePage('index.html', { files: [{ path: 'index.html', size: html.length }], read: async () => new TextEncoder().encode(html) })).html, {});
  });
  expect(picture).toMatch(/^data:image\/png/);
  expect(requests).toBe(0);
});

test('a host that was allowed is so for open connections too', async ({ page }) => {
  await page.route('http://pictures.test/', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><body>' }));
  await page.goto('http://pictures.test/');
  await page.addScriptTag({ content: code });
  const blocked = (hosts: string[]) => page.evaluate(async (hosts) => {
    const { bundlePage, checkPage } = (window as unknown as { preview: { bundlePage: (entry: string, source: object) => Promise<{ html: string }>; checkPage: (html: string, opts: object) => Promise<{ blocked: string[] }> } }).preview;
    const html = '<!doctype html><script>new WebSocket("wss://live.test/news")</script>';
    return (await checkPage((await bundlePage('index.html', { files: [{ path: 'index.html', size: html.length }], read: async () => new TextEncoder().encode(html) })).html, { hosts })).blocked;
  }, hosts);
  expect(await blocked([])).toEqual(['live.test']);
  expect(await blocked(['other.test'])).toEqual(['live.test']);
  expect(await blocked(['live.test'])).toEqual([]);
});

test('import.meta.resolve uses the original module URL and its import map', async ({ page }) => {
  await page.route('http://pictures.test/', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><body>' }));
  await page.goto('http://pictures.test/');
  await page.addScriptTag({ content: code });
  const files = {
    'site/index.html': `<!doctype html><script type="importmap">{"imports":{"job":"./other.js","lib/":"./assets/","classic":"./tasks/plain.js?second"},"scopes":{"./js/":{"job":"./tasks/run.js?mode=dark#one"}}}</script>
      <pre></pre><script type="MoDuLe" src="./js/main.js"></script>`,
    'site/js/main.js': `const resolve = import.meta.resolve;
      const ask = url => new Promise(ok => { new Worker(url, { type: 'module' }).onmessage = e => ok(e.data); });
      let unknown = false;
      try { resolve("unknown"); } catch (e) { unknown = e instanceof TypeError; }
      document.querySelector('pre').textContent = [await ask(import.meta.resolve('./worker.js')), await ask(resolve('job')),
        await new Promise(ok => { new Worker(resolve('classic')).onmessage = e => ok(e.data); }),
        resolve('lib/' + 'cat.png?v=1'), resolve('../not-yet.js'), unknown].join(' ');`,
    'site/js/worker.js': 'postMessage(import.meta.resolve("./near.txt"));',
    'site/tasks/run.js': 'postMessage(import.meta.url);',
    'site/other.js': 'postMessage("wrong scope");',
    'site/tasks/plain.js': 'postMessage(self.location.search);',
  };
  await page.evaluate(async (files: Record<string, string>) => {
    const { bundlePage, outerPage } = (window as unknown as { preview: { bundlePage: (entry: string, source: object) => Promise<{ html: string }>; outerPage: (html: string) => string } }).preview;
    const { html } = await bundlePage('site/index.html', { files: Object.entries(files).map(([path, text]) => ({ path, size: text.length })), read: async (path: string) => new TextEncoder().encode(files[path]!) });
    const frame = document.createElement('iframe');
    frame.title = 'Preview';
    frame.setAttribute('sandbox', 'allow-scripts allow-forms');
    frame.srcdoc = outerPage(html);
    document.body.append(frame);
  }, files);
  await expect(page.frameLocator('iframe[title="Preview"]').frameLocator('iframe').locator('pre')).toHaveText('https://site.invalid/site/js/near.txt https://site.invalid/site/tasks/run.js?mode=dark#one ?second https://site.invalid/site/assets/cat.png?v=1 https://site.invalid/site/not-yet.js true');
});

test('module workers keep URL identities in circular and computed imports, directly and inside another worker', async ({ page }) => {
  // A reply after module evaluation marks the end of each worker's messages.
  const files: Record<string, string> = {
    'index.html': `<!doctype html><body><script>
      const run = url => new Promise(resolve => {
        const worker = new Worker(url, { type: 'module' });
        const seen = [];
        worker.onmessage = ({ data }) => {
          if (data === null) { worker.terminate(); resolve(seen); } else seen.push(data);
        };
        worker.onerror = e => resolve(['error: ' + e.message]);
        worker.postMessage('done');
      });
      Promise.all([run('loop.js?mode=dark'), run('nested.js'), run('self.js'), run('self.js?mode=dark#first'), run('relay.js')]).then(values => {
        document.body.appendChild(document.createElement('pre')).textContent = JSON.stringify(values);
      });
    </script>`,
    'helper.js': 'self.initialized = (self.initialized || 0) + 1; export const marker = {};',
    'self.js': `import { marker } from './helper.js';
      export { marker };
      const me = import.meta.url;
      export const instance = self.started = (self.started || 0) + 1;
      export const url = me;
      if (instance === 1) onmessage = async () => {
        const same = await import(me);
        const base = await import(me.split(/[?#]/)[0]);
        const other = await import(new URL('#second', me));
        postMessage([same.instance, base.instance, other.instance, new URL(other.url).hash, (await import(me)).instance]);
        const computed = await import('./' + 'helper.js');
        postMessage([marker === computed.marker, marker === base.marker, marker === other.marker, self.initialized]);
        postMessage(null);
      };`,
    'relay.js': `const child = new Worker('self.js?mode=dark#first', { type: 'module' });
      child.onmessage = e => postMessage(e.data);
      onmessage = e => child.postMessage(e.data);`,
    'loop.js': 'import "./other.js"; postMessage(new URL(import.meta.url).search); onmessage = () => postMessage(null);',
    'other.js': 'import "./loop.js";',
    'nested.js': `const child = new Worker('loop.js?mode=dark', { type: 'module' });
      child.onmessage = e => postMessage(e.data);
      onmessage = e => child.postMessage(e.data);`,
  };
  // Chromium can fetch a nested worker without going through page.route.
  const server = createServer((req, res) => {
    const path = (req.url ?? '').split('?')[0]!.slice(1);
    if (!Object.hasOwn(files, path)) { res.writeHead(404).end(); return; }
    res.setHeader('Content-Type', path.endsWith('.js') ? 'text/javascript' : 'text/html');
    res.end(files[path]);
  });
  try {
    await new Promise<void>((ok, no) => { server.once('error', no); server.listen(0, '127.0.0.1', ok); });
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('No worker fixture port');
    await page.goto(`http://127.0.0.1:${address.port}/index.html`);
    const native = JSON.parse(await page.locator('pre').innerText());
    const oneHelper = [true, true, true, 1];
    expect(native).toEqual([['', '?mode=dark'], ['', '?mode=dark'],
      [[1, 1, 2, '#second', 1], oneHelper], [[1, 2, 3, '#second', 1], oneHelper], [[1, 2, 3, '#second', 1], oneHelper]]);

    await page.addScriptTag({ content: code });
    await page.evaluate(async (files) => {
      const { bundlePage, outerPage } = (window as unknown as { preview: { bundlePage: (entry: string, source: object) => Promise<{ html: string }>; outerPage: (html: string) => string } }).preview;
      const { html } = await bundlePage('index.html', { files: Object.entries(files).map(([path, text]) => ({ path, size: text.length })), read: async (path: string) => new TextEncoder().encode(files[path]!) });
      const frame = document.createElement('iframe');
      frame.title = 'Preview';
      frame.setAttribute('sandbox', 'allow-scripts allow-forms');
      frame.srcdoc = outerPage(html);
      document.body.append(frame);
    }, files);
    const result = await page.frameLocator('iframe[title="Preview"]').frameLocator('iframe').locator('pre').innerText();
    expect(JSON.parse(result)).toEqual(native);
  } finally {
    await new Promise<void>((ok) => { server.close(() => ok()); server.closeAllConnections(); });
  }
});

for (const cycle of [true, false]) test(`worker churn shares files and releases scripts${cycle ? ' with a module cycle' : ''}`, async ({ page }) => {
  await page.route('http://pictures.test/', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><body>' }));
  await page.goto('http://pictures.test/');
  await page.addScriptTag({ content: code });
  const files = {
    'index.html': `<!doctype html><body><pre></pre>${cycle ? '<script type="module">import "./a.js"</script>' : ''}<script>
      const live = new Map(), create = URL.createObjectURL, revoke = URL.revokeObjectURL;
      let copies = 0, duplicates = 0, answer = '', messages = 0;
      const report = () => {
        document.querySelector('pre').textContent = JSON.stringify({answer, copies, live: [...live.values()].sort(), duplicates, messages});
      };
      URL.createObjectURL = blob => {
        const url = create(blob);
        live.set(url, blob.type);
        if (blob.type === 'application/octet-stream') copies++;
        return url;
      };
      URL.revokeObjectURL = url => {
        if (!live.delete(url)) duplicates++;
        revoke(url);
        report();
      };
      const ask = (worker, value) => new Promise((ok, no) => {
        worker.onmessage = e => { messages++; ok(e.data); };
        worker.onerror = e => no(new Error(e.message));
        worker.postMessage(value);
      });
      (async () => {
        // These both start a nested worker. One still needs its files after the others have stopped.
        const first = new Worker('parent.js', {type: 'module'});
        const last = new Worker('parent.js', {type: 'module'});
        await Promise.all([ask(first, 'ready'), ask(last, 'ready')]);
        first.terminate();
        try { new Worker('plain.js', {type: 'invalid'}); } catch {}
        const errored = w => new Promise(ok => { w.onerror = e => { e.preventDefault(); ok(); }; });
        await errored(new Worker('broken.js'));
        // A runtime exception can leave a working listener behind.
        const survivor = new Worker('survivor.js');
        await errored(survivor);
        if (await ask(survivor, 'read') !== 1) throw new Error('lost dependency');
        survivor.terminate();
        for (let i = 0; i < 6; i++) {
          const w = new Worker('plain.js?run=' + i, i % 2 ? {type: 'module'} : {});
          await ask(w, i < 2 ? 'close' : 'ping');
          if (i >= 2) { w.terminate(); w.terminate(); }
        }
        answer = await ask(last, 'read');
        last.terminate();
        report();
      })().catch(e => { answer = String(e); report(); });
    </script>`,
    ...(cycle ? { 'a.js': 'import "./b.js";', 'b.js': 'import "./a.js";' } : {}),
    'broken.js': 'function {',
    'survivor.js': `onmessage = async () => postMessage((await import('./' + 'helper.js')).value); throw new Error('recoverable');`,
    'plain.js': 'onmessage = e => { postMessage("done"); if (e.data === "close") close(); };',
    'parent.js': `const child = new Worker('child.js?x', {type: 'module'});
      child.onmessage = e => postMessage(e.data);
      onmessage = e => child.postMessage(e.data);`,
    'child.js': `onmessage = async e => {
      if (e.data === 'ready') return postMessage('ready');
      const bytes = await (await fetch('payload.bin')).arrayBuffer();
      postMessage((await import('./' + 'helper.js')).value + bytes.byteLength);
    };`,
    'helper.js': 'export const value = 1;',
    'payload.bin': 'x'.repeat(65536),
  };
  await page.evaluate(async (files: Record<string, string>) => {
    const { bundlePage, outerPage } = (window as unknown as { preview: { bundlePage: (entry: string, source: object) => Promise<{ html: string }>; outerPage: (html: string) => string } }).preview;
    const { html } = await bundlePage('index.html', { files: Object.entries(files).map(([path, text]) => ({ path, size: text.length })), read: async (path: string) => new TextEncoder().encode(files[path]!) });
    const frame = document.createElement('iframe');
    frame.title = 'Preview';
    frame.setAttribute('sandbox', 'allow-scripts allow-forms');
    frame.srcdoc = outerPage(html);
    document.body.append(frame);
  }, files);
  const report = page.frameLocator('iframe[title="Preview"]').frameLocator('iframe').locator('pre');
  await expect(report).toHaveText(JSON.stringify({ answer: 65537, copies: 1, live: ['application/octet-stream'], duplicates: 0, messages: 10 }));
});

test('a page goes on where the preview cannot give it all that a browser does', async ({ page }) => {
  await page.route('http://pictures.test/', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><body>' }));
  await page.goto('http://pictures.test/');
  await page.addScriptTag({ content: code });
  const look = (script: string) => page.evaluate(async (script) => {
    const { bundlePage, checkPage } = (window as unknown as { preview: { bundlePage: (entry: string, source: object) => Promise<{ html: string }>; checkPage: (html: string, opts: object) => Promise<{ title: string; problems: string[] }> } }).preview;
    const files: Record<string, string> = { 'index.html': `<!doctype html><link rel="stylesheet" href="css/of page.css"><script id="s" src="old.js"></script><script data-theme src="./theme.js?name=dark#a"></script><body><img src="dot.svg"><script type="module">${script}</script>`, 'css/of page.css': 'p{color:red}', 'old.js': '1', 'theme.js': `window.theme = new URL(document.currentScript.src).searchParams.get('name')`, 'dot.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>', 'same.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>', 'card.css': 'body{margin:7px}', 'sw.js': '', 'half.js': 'export const half = 21;',
      'deep/first.js': `const ask = (w, what) => new Promise((ok, no) => { w.onmessage = (e) => ok(e.data); w.onerror = (e) => no(new Error(e.message)); w.postMessage(what); });
onmessage = async (e) => postMessage([e.data, self.name, import.meta.url.split('/').pop(), await ask(new Worker(new URL('./second.js?x=1', import.meta.url), { type: 'module' }), 2), await ask(new Worker('third.js'), 0)].join(' '));`,
      'deep/second.js': `import { half } from '../half.js'; onmessage = (e) => postMessage(self.location.href.split('/').pop() + ' ' + import.meta.url.split('/').pop() + ' ' + half * e.data);`,
      'deep/third.js': `importScripts('fourth.js'); onmessage = () => new Worker(new URL('fifth.js', self.location), { type: 'module' }).onmessage = (e) => postMessage(word + ' ' + e.data);`, 'deep/fourth.js': `self.word = 'third';`,
      'deep/fifth.js': `import { half } from '../half.js'; postMessage(half);`, 'both.js': `import { half } from './half.js'; if (typeof document === 'undefined') fetch(new URL('./half.js', import.meta.url)).then(async (r) => postMessage([half * 2, import.meta.url.split('/').pop(), r.status, (await r.text()).slice(0, 12)].join(' '))); else new Worker(import.meta.url, { type: 'module' }).onmessage = (e) => console.error('from the worker: ' + e.data);`, 'lang/en.json': '{"hello":"Hello"}', 'lang/en.css': 'body{padding:3px}' };
    const { title, problems } = await checkPage((await bundlePage('index.html', { files: Object.entries(files).map(([path, text]) => ({ path, size: text.length })), read: async (path: string) => new TextEncoder().encode(files[path]!) })).html, {});
    return { title, problems };
  }, script);
  expect(await look(`if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
import sheet from './card.css' with { type: 'css' };
document.adoptedStyleSheets = [sheet];
document.title = getComputedStyle(document.body).margin`)).toEqual({ title: '7px', problems: [] });
  // Nobody has said yes to anything, neither at the start nor on a click.
  const asked = await look(`let done = 0;
document.body.innerHTML = '<button>Delete</button>';
const remove = () => { if (confirm('Delete it?')) done++; if (prompt('Your name?', 'Ann') !== null) done++; alert('Bye'); };
remove(); document.querySelector('button').onclick = remove; document.querySelector('button').click();
document.title = 'done: ' + done`);
  expect(asked.title).toBe('done: 0');
  expect(asked.problems).toEqual(['confirm(Delete it?), so it was answered with no.', 'prompt(Your name?), so it was answered with no.', 'alert(Bye).'].map((what) => expect.stringContaining(`The preview cannot show ${what} In a browser this works.`)));
  // What the page came with, by the address that its element says it has.
  expect((await look(`document.body.insertAdjacentHTML('beforeend', '<p></p>');
const read = async (what) => (await fetch(what)).text();
const x = new XMLHttpRequest(); x.open('GET', document.getElementById('s').src, false); x.send();
console.error([await read(document.querySelector('link').href), await read(document.querySelector('img').src), x.status].join(' '))`)).problems).toEqual([expect.stringContaining('p{color:red} <svg xmlns="http://www.w3.org/2000/svg"/> 200')]);
  // What follows an address is what a script is told by it.
  expect((await look(`const told = []; const tell = (el, name) => told.push(el[name].replace('https://site.invalid', '') + ' ' + el.getAttribute(name));
tell(document.querySelector('script[data-theme]'), 'src'); const i = new Image(); for (const ref of ['dot.svg?v=2#top', './dot.svg', '/dot.svg?x', 'https://site.invalid/dot.svg?y']) { i.src = ref; tell(i, 'src'); }
const p = document.createElement('link'); p.rel = 'stylesheet'; p.setAttribute('href', 'card.css?night'); tell(p, 'href'); console.error(window.theme + ' ' + told.join(', '))`)).problems)
    .toEqual([expect.stringContaining('dark /theme.js?name=dark#a ./theme.js?name=dark#a, /dot.svg?v=2#top dot.svg?v=2#top, /dot.svg ./dot.svg, /dot.svg?x /dot.svg?x, /dot.svg?y https://site.invalid/dot.svg?y, /card.css?night card.css?night')]);
  // A style that is loaded anew, and one that comes back after another.
  expect((await look(`document.body.insertAdjacentHTML('beforeend', '<p></p>');
const link = document.querySelector('link'); const own = link.href; const said = [];
const show = (href) => new Promise((ok) => { link.onload = link.onerror = () => { said.push(link.href.split('/').pop() + ' ' + getComputedStyle(document.querySelector('p')).color); ok(); }; link.href = href; });
await show(own); await show('lang/en.css'); await show(own); console.error(said.join(', '))`)).problems).toEqual([expect.stringContaining('of%20page.css rgb(255, 0, 0), en.css rgb(0, 0, 0), of%20page.css rgb(255, 0, 0)')]);
  // A worker that starts others: a module that the page has as well, and a plain script, by its own address and beside itself.
  expect((await look(`import { half } from './half.js';
const w = new Worker('deep/first.js?mode=dark#one', { type: 'module', name: 'one' }); w.onmessage = (e) => console.error(half + ' ' + e.data); w.onerror = (e) => console.error('failed ' + e.message); w.postMessage('hi');`)).problems).toEqual([expect.stringContaining('21 hi one first.js?mode=dark#one second.js?x=1 second.js?x=1 42 third 21')]);
  // A module that is its own worker.
  expect((await look(`import './both.js';`)).problems).toEqual([expect.stringContaining('from the worker: 42 both.js 200 export const')]);
  // Two files that are the same keep their own names.
  expect((await look(`const [came, made] = [document.querySelector('img'), new Image()];
made.src = 'dot.svg'; const own = made.src; made.setAttribute('src', 'same.svg');
console.error([came.src, came.getAttribute('src'), own, made.src, made.getAttribute('src')].map((one) => one.split('/').pop()).join(' '))`)).problems).toEqual([expect.stringContaining('dot.svg dot.svg dot.svg same.svg same.svg')]);
  // By names that are put together: data and styles, asked for and imported.
  expect((await look(`const l = 'en-GB'.slice(0, 2);
const asked = await (await fetch('lang/' + l + '.json')).json();
const { default: data } = await import('./lang/' + l + '.json', { with: { type: 'json' } });
const { default: sheet } = await import('./lang/' + l + '.css', { with: { type: 'css' } });
document.adoptedStyleSheets = [sheet];
console.error([asked.hello, data.hello, getComputedStyle(document.body).padding].join(' '))`)).problems).toEqual([expect.stringContaining('Hello Hello 3px')]);
  const { title, problems } = await look(`document.title = window.indexedDB ? 'kept' : 'not kept'`);
  expect(title).toBe('not kept');
  expect(problems).toEqual([expect.stringContaining('The preview has no database (IndexedDB)')]);
});

test('files of the site answer as from a server, in the page and in a worker', async ({ page }) => {
  await page.route('http://pictures.test/', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><body>' }));
  await page.goto('http://pictures.test/');
  await page.addScriptTag({ content: code });
  const ask = `async () => {
  const source = await fetch('./index.html?template#copy');
  const original = (await source.text()).startsWith('<!doctype html><body><script>/* data/more.csv */');
  const r = await fetch('data/list.json?v=1#x'); const at = (url) => url.replace('https://site.invalid', '');
  const out = [source.status, original, r.status, r.statusText, r.type, at(r.url), at(r.clone().url), r.headers.get('content-length')];
  out.push((await (await fetch(new URL('more.csv', r.url))).text()), at((await fetch(new Request('data/list.json'))).url));
  const head = await fetch('data/list.json', { method: 'HEAD' }); out.push(head.status + ':' + (await head.text()).length);
  const c = new AbortController(); const given = fetch('data/list.json', { signal: c.signal }); c.abort(); out.push(await given.then(() => 'came', (e) => e.name));
  out.push(await new Promise((ok) => { const x = new XMLHttpRequest(); const seen = []; for (const e of ['loadstart', 'progress', 'load']) x.addEventListener(e, (v) => seen.push(e + v.loaded)); x.onloadend = () => ok([at(x.responseURL), x.getResponseHeader('Content-Length'), ...seen].join('+')); x.open('GET', 'data/list.json?v=2'); x.send(); }));
  const gone = await fetch('data/none.json'); out.push(gone.status + ' ' + gone.statusText);
  const old = (method, url, kind) => new Promise((ok) => { const x = new XMLHttpRequest(); x.onloadend = () => ok([x.status, x.statusText, at(x.responseURL), kind ? x.response.byteLength : x.responseText.length, x.getResponseHeader('content-length') || 0].join(':')); x.open(method, url); x.responseType = kind; x.send(); });
  out.push(await old('HEAD', 'data/list.json', ''), await old('HEAD', 'data/list.json', 'arraybuffer'), await old('GET', 'data/none.json', ''));
  const again = new XMLHttpRequest(); for (const url of ['data/none.json', 'data/list.json']) await new Promise((ok) => { again.onloadend = ok; again.open('GET', url); again.send(); }); out.push(again.status + ':' + again.responseText.length);
  // Given up before, or in the same breath: also where the answer is made up here.
  const name = (one) => one.then(() => 'came', (e) => e.name); const late = new AbortController();
  const some = [name(fetch('data/list.json', { method: 'HEAD', signal: AbortSignal.abort() })), name(fetch('data/none.json', { signal: AbortSignal.abort() })), name(fetch(new Request('data/none.json', { signal: AbortSignal.abort() }))), name(fetch(new Request('data/list.json', { method: 'HEAD', signal: late.signal }))), name(fetch('data/none.json', { signal: late.signal }))];
  late.abort(); out.push(new Set(await Promise.all(some)).size + ' ' + (await some[0]));
  return out.join(', ');
}`;
  // As a real server answers, and Chromium tells it.
  const told = '200, OK, basic, /data/list.json?v=1, /data/list.json?v=1, 9, a,b, /data/list.json, 200:0, AbortError, /data/list.json?v=2+9+loadstart0+progress9+load9, 404 Not Found, 200:OK:/data/list.json:0:9, 200:OK:/data/list.json:0:9, 404:Not Found:/data/none.json:0:0, 200:9, 1 AbortError';
  const problems = await page.evaluate(async (ask) => {
    const { bundlePage, checkPage } = (window as unknown as { preview: { bundlePage: (entry: string, source: object) => Promise<{ html: string }>; checkPage: (html: string, opts: object) => Promise<{ problems: string[] }> } }).preview;
    const files: Record<string, string> = {
      'index.html': `<!doctype html><body><script>/* data/more.csv */ (${ask})().then((x) => console.error('page ' + x)); new Worker('worker.js').onmessage = (e) => console.error('worker ' + e.data)</script>`,
      'worker.js': `(${ask})().then(postMessage)`, 'data/list.json': '{"a":"b"}', 'data/more.csv': 'a,b',
    };
    return (await checkPage((await bundlePage('index.html', { files: Object.entries(files).map(([path, text]) => ({ path, size: text.length })), read: async (path: string) => new TextEncoder().encode(files[path]!) })).html, {})).problems;
  }, ask);
  expect(problems.filter((one) => !one.includes('no such file')).sort()).toEqual([expect.stringContaining(`page 200, true, ${told}`), expect.stringContaining(`worker 200, true, ${told}`)]);
});

test('a style of its own before one from an allowed host leaves that in force', async ({ page }) => {
  await page.route('http://pictures.test/', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><body>' }));
  await page.route('https://far.test/**', (r) => r.fulfill({ contentType: 'text/css', headers: { 'access-control-allow-origin': '*' }, body: 'p{z-index:7}' }));
  await page.goto('http://pictures.test/');
  await page.addScriptTag({ content: code });
  const problems = await page.evaluate(async () => {
    const { bundlePage, checkPage } = (window as unknown as { preview: { bundlePage: (entry: string, source: object) => Promise<{ html: string }>; checkPage: (html: string, opts: object) => Promise<{ problems: string[] }> } }).preview;
    const files: Record<string, string> = {
      'index.html': `<!doctype html><link rel="stylesheet" href="main.css"><p>x</p><script>onload = () => { const c = getComputedStyle(document.querySelector('p')); console.error([c.position, c.left, c.zIndex].join(' ')); }</script>`,
      'main.css': '@import "own.css"; @import "deep.css" screen; p{position:absolute}', 'own.css': 'p{left:4px}', 'deep.css': '@import url(https://far.test/f.css);',
    };
    return (await checkPage((await bundlePage('index.html', { files: Object.entries(files).map(([path, text]) => ({ path, size: text.length })), read: async (path: string) => new TextEncoder().encode(files[path]!) })).html, { hosts: ['far.test'] })).problems;
  });
  expect(problems).toEqual([expect.stringContaining('absolute 4px 7')]);
});

test('for the picture only those styles are read whose conditions are met', async ({ page }) => {
  await page.route('http://pictures.test/', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><body>' }));
  const asked = new Map<string, number>();
  await page.route('https://pics.test/**', async (r) => { count(asked, r.request().url()); await r.fulfill({ contentType: 'text/css', headers: { 'access-control-allow-origin': '*' }, body: '@font-face{font-family:Other;src:url(data:font/woff2;base64,AAAA)}' }); });
  await page.goto('http://pictures.test/');
  await page.addScriptTag({ content: code });
  const imports = ['supports(display: grid)', 'supports((display: grid) and (not (display: nothing))) screen', 'layer(a.b) supports(display: grid)', 'layer supports(selector(a:hover))'];
  const not = ['supports(display: nothing)', 'supports((display: nothing) or (not (display: grid)))', 'layer(a) supports(display: nothing) screen', 'supports(display: grid) print', 'print'];
  const css = [...imports.map((when, n) => `@import url(https://pics.test/yes${n}.css) ${when};`), ...not.map((when, n) => `@import url(https://pics.test/no${n}.css) ${when};`), '@import "in.css" supports(display: nothing);', '@import "in2.css" supports((display: grid));'].join('');
  await answered(asked, [...imports.map((_, n) => `/yes${n}.css`), '/within2.css'], () => page.evaluate(async (css) => {
    const { bundlePage, checkPage } = (window as unknown as { preview: { bundlePage: (entry: string, source: object) => Promise<{ html: string }>; checkPage: (html: string, opts: object) => Promise<object> } }).preview;
    const files: Record<string, string> = {
      'index.html': '<!doctype html><link rel="stylesheet" href="main.css"><p>Text</p>', 'main.css': `${css}@font-face{font-family:Mine;src:url(data:font/woff2;base64,AAAA)}`,
      'in.css': '@import url(https://pics.test/within.css);', 'in2.css': '@import url(https://pics.test/within2.css);',
    };
    await checkPage((await bundlePage('index.html', { files: Object.entries(files).map(([path, text]) => ({ path, size: text.length })), read: async (path: string) => new TextEncoder().encode(files[path]!) })).html, { hosts: ['pics.test'] });
  }, css));
  // A browser loads those for print too, and even some that it does not use. The picture asks for none of them.
  for (const path of asked.keys()) if (!/yes|within2/.test(path)) expect(asked.get(path), path).toBe(1);
  for (const path of ['/no0.css', '/no2.css', '/within.css']) expect(asked.has(path), path).toBe(false);
});

test('a font that a script makes an address for is there, in the page and in the picture', async ({ page }) => {
  await page.route('http://pictures.test/', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><body>' }));
  await page.goto('http://pictures.test/');
  await page.addScriptTag({ content: code });
  const look = (script: string) => page.evaluate(async ({ script, font }) => {
    const { bundlePage, checkPage } = (window as unknown as { preview: { bundlePage: (entry: string, source: object) => Promise<{ html: string }>; checkPage: (html: string, opts: object) => Promise<{ picture: string; problems: string[]; blocked: string[] }> } }).preview;
    const files: Record<string, Uint8Array> = { 'index.html': new TextEncoder().encode(`<!doctype html><style>p{font:30px Mine,monospace}</style><p>Fonts differ</p><script type="module">${script}</script>`), 'f.woff2': Uint8Array.from(atob(font), (c) => c.charCodeAt(0)) };
    const { picture, problems } = await checkPage((await bundlePage('index.html', { files: Object.entries(files).map(([path, bytes]) => ({ path, size: bytes.length })), read: async (path: string) => files[path]! })).html, { width: 300, height: 100 });
    return { picture, problems };
  }, { script, font });
  const none = await look('');
  const own = await look(`const f = new FontFace('Mine', 'url(f.woff2)'); document.fonts.add(await f.load());`);
  expect(own.picture).not.toBe(none.picture);
  const address = "const url = URL.createObjectURL(await (await fetch('f.woff2')).blob());";
  expect(await look(`${address} const f = new FontFace('Mine', 'url(' + url + ')'); document.fonts.add(await f.load());`)).toEqual(own);
  expect(await look(`${address} const s = document.createElement('style'); s.textContent = '@font-face{font-family:Mine;src:url(' + url + ')}'; document.head.append(s); await document.fonts.load('30px Mine');`)).toEqual(own);
});

/** What only the browser itself can say how it looks. */
const own: Array<[name: string, html: string]> = [
  ['buttons and fields without a style', '<button>Press</button> <button disabled>No</button> <input value="Ann"> <select><option>One<option selected>Two</select> <input type="checkbox" checked> <input type="radio"> <progress value=".4"></progress><hr>'],
  ['mixed checkboxes with and without a check underneath', `<style>
    .bulk:indeterminate{width:36px;height:24px;accent-color:#076}
    .custom{appearance:none;width:24px;height:24px;border:2px solid #36c}
    .custom:indeterminate::before{content:"";display:block;background:#36c;width:12px;height:4px;margin:8px 4px}
    </style><label><input type="checkbox">All</label>
    <label><input type="checkbox" checked class="bulk">Rows</label>
    <label><input type="checkbox" class="custom">Files</label>
    <script>document.querySelectorAll('input').forEach(box => box.indeterminate = true)</script>`],
  ['fields with one', '<style>input,button{border:1px solid #c33;border-radius:8px;padding:6px;background:#fee}</style><input value="Ann"><button>Go</button>'],
  ['a table with a caption', '<table border="1" style="border-collapse:collapse"><caption>All of it</caption><tr><th>A<th>B<tr><td rowspan="2">1<td>2<tr><td>3</table>'],
  ['a page in dark', '<style>:root{color-scheme:dark}body{background:#111;color:#eee}</style><p>Text</p><input value="x"><button>B</button>'],
  ['a border that is a picture', '<div style="width:50px;height:20px;border:5px solid;border-image:linear-gradient(red,blue) 5"></div>'],
  ['a layout in a grid', '<style>.g{display:grid;grid-template:"h h" 20px "s m" 60px/60px 1fr;gap:4px}.g i{background:#c33}.g :nth-child(1){grid-area:m}.g :nth-child(2){grid-area:h}</style><div class="g"><i>m</i><i>h</i><i>s</i></div>'],
  ['a page that html puts in the middle', '<style>html{display:grid;place-items:center;min-height:100vh;background:#eee}body{margin:0;width:120px;height:60px;background:#c33;position:relative;top:9px}p{margin:10px;height:20px;background:#fff}</style><p></p>'],
  ['a page that html puts to the end', '<style>html{display:flex;justify-content:flex-end;padding:12px}body{margin:5px;width:120px;background:#c33;transform:translateX(-9px)}</style><p>Text</p>'],
  ['a page with a line and room around it', '<style>html{border:6px solid #36c;padding:10px;max-width:200px;margin:0 auto}body{background:#c33}</style><p>Text</p>'],
  ['generated content on the root alongside the body', `<style>
    html{border:4px solid #36c;padding:8px;background:#eee}
    html::before{content:"Draft";position:fixed;right:8px;top:12px;padding:6px;background:#fc0}
    html::after{content:"End";display:block;background:#3c3}
    body{margin:0;width:160px;background:#eee}
    body::before{content:"Start ";color:#c33}
  </style>Text`],
  ['generated content on a transformed root', '<style>html{transform:scale(.75);transform-origin:0 0}html::before{display:block;content:"";height:24px;background:#36c}body{margin:0}</style>Text'],
  ['a scaled root with its origin at the corner', '<style>html{transform:scale(.5);transform-origin:0 0;background:#fea}body{margin:0}div{width:200px;height:200px;background:#c33}</style><div></div>'],
  ['a translated and scaled root with an offset origin', '<style>html{width:240px;height:160px;margin:10px auto;border:4px solid #36c;transform:translate(30px,18px) scale(.5);transform-origin:50% 25%;display:grid;place-items:center}body{margin:0;width:100px;height:60px;background:#c33}div{height:18px;background:#060}</style><div></div>'],
  ['a root with separate translate and scale', '<style>html{width:200px;height:100px;translate:25% 20%;scale:.5}body{margin:0}div{width:120px;height:80px;background:#36c}</style><div></div>'],
  ['a page whose colours are turned round', '<style>html{filter:invert(1);background:#fff}p{height:40px;background:#fc0}</style><p>Text</p>'],
  ['a page that is dark without a ground', '<style>:root{color-scheme:dark}</style><p>Text</p>'],
  ['a page that is dark by what it says of itself', '<meta name="color-scheme" content="dark"><p>Text</p><button>Go</button>'],
  ['a ground that begins anew where the page ends', '<style>body{margin:0;background:linear-gradient(red,blue)}</style><div style="height:70px"></div>'],
  ['grounds that stand still', `<style>body{margin:0;height:600px;background:linear-gradient(red,blue) fixed}div{margin:20px;height:50px;border:3px solid;background:center/cover fixed url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='80' height='80'%3E%3Ccircle cx='40' cy='40' r='30' fill='green'/%3E%3C/svg%3E")}div+div{background:right 10px top 30px/50% auto no-repeat fixed linear-gradient(90deg,#fff,#000),#fc0}</style><div></div><div></div>`],
  ['a page whose body is smaller than what is in it', '<style>body{margin:0;width:100px;height:30px;overflow:hidden}div{width:300px;height:90px;background:#c33}</style><div></div>'],
  ['a list that can be scrolled', '<div style="width:150px;height:80px;overflow:auto;border:1px solid"><p style="height:200px;margin:0;background:#c33">Text that needs all of the room there is in it</p></div>'],
  ['a textarea scrolled to its latest wrapped lines', `<textarea id="log" rows="3" cols="18">Old</textarea><script>
    log.value = ['First', 'Second', 'Third', 'The latest entry wraps onto the next line', 'Last'].join('\\n');
    log.scrollTop = log.scrollHeight;
  </script>`],
  ['a textarea scrolled along and down', `<textarea wrap="off" id="code" style="font:16px/22px monospace;padding:6px;border:2px solid #36c;width:150px;height:64px;resize:none">First
Second
0123456789 &lt;section&gt; contents
0123456789 &lt;/section&gt;
Last</textarea><script>code.scrollTop = 37; code.scrollLeft = 93;</script>`],
  ['custom counter styles in list markers and generated text', `<style>
    @counter-style check { system: cyclic; symbols: "✓"; suffix: " "; }
    @media screen { @supports (display: grid) { @layer tags {
      @counter-style letter { system: cyclic; symbols: "A" "B"; }
    } } }
    @media print { @counter-style letter { system: cyclic; symbols: "X"; } }
    ol { list-style-type: check; font: 22px sans-serif; }
    li::before { content: counter(list-item, letter) " "; }
  </style><ol><li>First<li>Second</ol>`],
  ['open and shut details', '<details open><summary>Open</summary>Text</details><details><summary>Shut</summary>Text</details>'],
];
for (const [name, html] of own) test(`the picture shows ${name} as the browser does`, async ({ page, context }) => {
  const live = await context.newPage();
  await live.setViewportSize({ width: 400, height: 220 });
  await live.setContent(`<!doctype html>${html}`);
  const photo = (await live.screenshot({ scale: 'css' })).toString('base64');
  await page.route('http://pictures.test/', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><body>' }));
  await page.goto('http://pictures.test/');
  await page.addScriptTag({ content: code });
  const off = await page.evaluate(async ({ html, photo }) => {
    const { bundlePage, checkPage } = (window as unknown as { preview: { bundlePage: (entry: string, source: object) => Promise<{ html: string }>; checkPage: (html: string, opts: object) => Promise<{ picture: string }> } }).preview;
    const { picture } = await checkPage((await bundlePage('index.html', { files: [{ path: 'index.html', size: html.length }], read: async () => new TextEncoder().encode(html) })).html, { width: 400, height: 220 });
    // Four by four points as one: how the edges of letters are smoothed differs from one computer to another.
    const points = async (src: string) => {
      const img = new Image();
      img.src = src;
      await img.decode();
      const canvas = Object.assign(document.createElement('canvas'), { width: 400, height: 220 });
      const x = canvas.getContext('2d')!;
      x.drawImage(img, 0, 0);
      const all = x.getImageData(0, 0, 400, 220).data;
      return Array.from({ length: 100 * 55 * 3 }, (_, n) => {
        const [k, at] = [n % 3, Math.floor(n / 3)];
        let sum = 0;
        for (let dy = 0; dy < 4; dy++) for (let dx = 0; dx < 4; dx++) sum += all[((Math.floor(at / 100) * 4 + dy) * 400 + (at % 100) * 4 + dx) * 4 + k]!;
        return sum / 16;
      });
    };
    const [a, b] = [await points(picture), await points(`data:image/png;base64,${photo}`)];
    return a.filter((one, n) => Math.abs(one - b[n]!) > 24).length;
  }, { html: `<!doctype html>${html}`, photo });
  expect(off).toBeLessThan(12);
});

test('further down, what stays on screen is on that screen', async ({ page }) => {
  await page.route('http://pictures.test/', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><body>' }));
  await page.goto('http://pictures.test/');
  await page.addScriptTag({ content: code });
  const picture = (html: string, screen: number) => page.evaluate(async ({ html, screen }) => {
    const { bundlePage, checkPage } = (window as unknown as { preview: { bundlePage: (entry: string, source: object) => Promise<{ html: string }>; checkPage: (html: string, opts: object) => Promise<{ picture: string }> } }).preview;
    return (await checkPage((await bundlePage('index.html', { files: [{ path: 'index.html', size: html.length }], read: async () => new TextEncoder().encode(html) })).html, { width: 400, height: 200, screen })).picture;
  }, { html: `<!doctype html><style>body{margin:0}</style>${html}`, screen });
  const floor = '<div style="height:200px;background:#eee"></div><div style="height:200px;background:#ddd"></div><div style="height:200px;background:#ccc"></div>';
  const it = await picture(`<header style="position:sticky;top:0;height:30px;margin-bottom:-30px;background:#36c"></header>${floor}<i id="i" style="position:fixed;right:10px;bottom:10px;width:40px;height:40px;background:#c33"></i><script>addEventListener('scroll', () => { i.style.background = '#3c3'; })</script>`, 2);
  expect(it).toBe(await picture(`${floor}<header style="position:absolute;top:200px;left:0;width:400px;height:30px;background:#36c"></header><i style="position:absolute;left:350px;top:350px;width:40px;height:40px;background:#3c3"></i>`, 2));
  expect(it).not.toBe(await picture(floor, 2));
  // Also where html turns all colours round.
  const bar = '<header style="position:fixed;top:0;left:0;width:400px;height:30px;background:#36c"></header>';
  const ends = '<style>html::before,html::after{content:"";position:fixed;left:0;width:400px;height:30px;background:#36c}html::before{top:0}html::after{bottom:0}</style>';
  expect(await picture(ends + floor, 2)).toBe(await picture(bar + floor + bar.replace('top:0', 'bottom:0'), 2));
  expect(await picture(`<style>html{filter:invert(1);background:#fff}</style>${bar}${floor}`, 2)).toBe(await picture(`<style>html{filter:invert(1);background:#fff}</style>${floor}${bar.replace('fixed;top:0', 'absolute;top:200px')}`, 2));
  // A ground that stands still is there on every screen.
  const ground = 'linear-gradient(#c33 50%,#36c 50%) no-repeat';
  expect(await picture(`<style>body{height:880px;margin:0;background:${ground} fixed}</style>`, 2)).toBe(await picture(`<style>html{overflow:hidden;height:100%}body{height:100%;margin:0;background:${ground}}</style>`, 1));
  // The end of the page is less than a screen away: the window stops there, and what stays on screen with it.
  const most = floor.replace('height:200px;background:#ccc', 'height:100px;background:#ccc');
  expect(await picture(`<header style="position:fixed;top:0;left:0;width:400px;height:30px;background:#36c"></header>${most}`, 3)).toBe(await picture(`<style>html{overflow:hidden}</style><div style="height:100px;background:#ddd"></div><div style="height:100px;background:#ccc"></div><header style="position:absolute;top:0;left:0;width:400px;height:30px;background:#36c"></header>`, 1));
});

async function repairCheck(page: Page) {
  await page.route('http://pictures.test/', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><body>' }));
  await page.goto('http://pictures.test/');
  await page.addScriptTag({ content: code });
  return (scripts: string, press = false) => page.evaluate(async ({ scripts, press }) => {
    const { bundlePage, checkPage, pageFaults } = (window as unknown as { preview: {
      bundlePage(entry: string, source: object): Promise<{ html: string }>;
      checkPage(html: string, opts: object): Promise<{ needsServer: boolean; problems: string[] }>;
      pageFaults(look: object, missing: string[], unbuilt: boolean): string[];
    } }).preview;
    const bytes = new TextEncoder().encode('<!doctype html><body>' + scripts);
    const { html } = await bundlePage('index.html', { files: [{ path: 'index.html', size: bytes.length }], read: async () => bytes });
    const seen = await checkPage(html, { width: 320, height: 180, press });
    return { needsServer: seen.needsServer, problems: seen.problems, faults: pageFaults(seen, [], false) };
  }, { scripts, press });
}

test('an alert leaves faults in the same click handler visible to repair', async ({ page }) => {
  const look = await repairCheck(page);
  const seen = await look(`<button onclick="alert('Hello'); missingFunction()">Start</button>`, true);
  expect(seen.problems).toContainEqual(expect.stringContaining('cannot show alert(Hello)'));
  expect(seen.faults).toEqual([expect.stringMatching(/Start.*ReferenceError: missingFunction/)]);
  expect(seen.needsServer).toBe(false);
  const mixed = await look(`<script>confirm('Continue?'); alert('Hello')</script>`);
  expect(mixed.needsServer).toBe(true);
});

test('an unavailable API does not trigger repairs for parsing its empty response', async ({ page }) => {
  const look = await repairCheck(page);
  const api = `<script>fetch('/api/items').then(r => r.json())</script>`;
  const unavailable = await look(api);
  expect(unavailable.needsServer).toBe(true);
  expect(unavailable.problems).toContainEqual(expect.stringContaining('SyntaxError'));
  expect(unavailable.faults).toEqual([]);
  const both = await look(`<script>fetch('/api/items').then(r => r.text()).then(JSON.parse)</script><script>const broken = ;</script>`);
  expect(both.faults).toEqual([expect.stringMatching(/SyntaxError: .*\(line \d+\)/)]);
  const xhr = await look(`<script>
    const call = new XMLHttpRequest();
    call.onload = () => JSON.parse(call.responseText);
    call.open('GET', '/api/items');
    call.send();
  </script>`);
  expect(xhr.needsServer).toBe(true);
  expect(xhr.problems).toContainEqual(expect.stringContaining('SyntaxError'));
  expect(xhr.faults).toEqual([]);
  // Rejections still count on a self-contained page.
  expect((await look('<script>Promise.reject(new SyntaxError("bad local data"))</script>')).faults).toEqual(['SyntaxError: bad local data']);
});

test('a page begins in a window that has a size, also where its frame gets one later', async ({ page }) => {
  await page.route('http://pictures.test/', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><body>' }));
  await page.goto('http://pictures.test/');
  await page.addScriptTag({ content: code });
  const said = await page.evaluate(async () => {
    interface Message { t: string; text?: string }
    const { bundlePage, listen, outerPage } = (window as unknown as { preview: { bundlePage: (entry: string, source: object) => Promise<{ html: string }>; outerPage: (html: string) => string; listen: (frame: HTMLIFrameElement, fn: (m: Message) => void) => void } }).preview;
    const text = '<!doctype html><div id="b" style="height:50px;overflow:auto"><p style="height:500px">x</p></div><script>b.scrollTop = 60; console.error(innerWidth + "x" + innerHeight + ", " + b.scrollTop)</script>';
    const { html } = await bundlePage('index.html', { files: [{ path: 'index.html', size: text.length }], read: async () => new TextEncoder().encode(text) });
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-scripts allow-forms');
    frame.style.cssText = 'width:0;height:0;border:0';
    frame.srcdoc = outerPage(html);
    const heard = new Promise<string | undefined>((ok) => { listen(frame, (m) => { if (m.t === 'problem') ok(m.text); }); });
    document.body.append(frame);
    await new Promise((r) => { setTimeout(r, 500); });
    frame.style.cssText = 'width:320px;height:200px;border:0';
    return heard;
  });
  expect(said).toContain('320x200, 60');
});
