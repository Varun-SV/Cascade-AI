// The preview of the terminal in a real browser, from the files on the disk to what a run sees.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startPreview, type Preview, type PreviewOptions } from './serve.js';

let browser: Browser;
let code = '';
let root: string;
let preview: Preview | undefined;
const launch = () => chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
beforeAll(async () => {
  const out = await build({ entryPoints: [fileURLToPath(new URL('./browser/served.ts', import.meta.url))], bundle: true, write: false, format: 'iife', minify: true, target: 'es2022' });
  code = out.outputFiles[0]!.text;
  browser = await launch();
}, 60_000);
afterAll(async () => { await browser?.close(); });
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'cascade-preview-'));
  mkdirSync(join(root, 'css'));
  write('index.html', '<!doctype html><link rel="stylesheet" href="css/main.css"><h1>Bakery</h1><a href="about.html">About</a><a href="https://example.org/x">Out</a><script src="https://cdn.example.org/a.js"></script><script>throw new Error("no oven")</script>');
  write('css/main.css', 'h1 { color: rgb(1, 2, 3) }');
  write('about.html', '<h1>About us</h1>');
});
afterEach(async () => { await preview?.close(); preview = undefined; for (const c of browser.contexts()) await c.close(); rmSync(root, { recursive: true, force: true }); });
const write = (name: string, text: string) => writeFileSync(join(root, name), text);
const start = async (more: Partial<PreviewOptions> = {}) => { preview = await startPreview({ root, script: async () => code, ...more }); return preview; };
const picture = (bytes: Buffer) => [bytes[0], bytes[1]];

// Allow rebuilds the preview. Looking up the heading inside the outgoing
// frame can race its removal. Both the swap and the visible heading must
// finish within the same six seconds, with the original page still open.
async function allowMenuScript(page: Page) {
  const selector = 'iframe[title^="Preview of"]';
  const allow = page.getByRole('button', { name: 'Allow' });
  await allow.waitFor();
  const previous = await page.locator(selector).elementHandle();
  await allow.click();
  const deadline = performance.now() + 6000;
  await page.waitForFunction(frame => !frame.isConnected, previous, { timeout: 6000 });
  const site = page.frameLocator(selector).frameLocator('iframe');
  const remaining = Math.floor(deadline - performance.now());
  expect(remaining).toBeGreaterThan(0);
  await site.getByRole('heading', { name: 'Bakery' }).waitFor({ timeout: remaining });
  return site;
}

describe('the preview of the terminal', () => {
  it('shows the site, follows its files, and gives a part or an error of it to the terminal', async () => {
    const asked: string[] = [];
    const { url } = await start({ onAsk: (text) => { asked.push(text); return 'It is in your message.'; } });
    const page = await browser.newPage();
    await page.goto(url);
    const site = page.frameLocator('iframe[title^="Preview of"]').frameLocator('iframe');
    // A frame that gives way to the next is gone for whoever looks into it just then, so each look may fail and is taken again.
    const color = () => site.locator('h1').evaluate((h) => getComputedStyle(h).color).catch(() => '');
    await expect.poll(color, { timeout: 10_000 }).toBe('rgb(1, 2, 3)');
    write('css/main.css', 'h1 { color: rgb(9, 9, 9) }');
    await expect.poll(color, { timeout: 10_000 }).toBe('rgb(9, 9, 9)');
    await page.getByText('Something in the page went wrong').click();
    await page.getByRole('button', { name: 'Ask to fix it' }).click();
    await page.getByRole('status').getByText('It is in your message.').waitFor();
    await page.getByRole('button', { name: 'Change a part' }).click();
    await site.locator('h1').click();
    await expect.poll(() => asked.length, { timeout: 10_000 }).toBe(2);
    expect(asked[0]).toContain('Error: no oven');
    expect(asked[1]).toBe('In index.html, change this part (h1, “Bakery”): ');
    await page.getByText('The page wants to load from cdn.example.org').waitFor();
    if (process.env.CAPTURE_DIR) await page.screenshot({ path: join(process.env.CAPTURE_DIR, 'cli-preview.png') });
    await site.getByRole('link', { name: 'Out', exact: true }).click();
    await page.getByText('This link leaves the preview: https://example.org/x').waitFor();
    await site.getByRole('link', { name: 'About' }).click();
    await expect.poll(() => site.getByRole('heading', { name: 'About us' }).count().catch(() => 0), { timeout: 10_000 }).toBe(1);
    expect(await page.getByLabel('Page').inputValue()).toBe('about.html');
    await page.getByRole('button', { name: 'Phone' }).click();
    expect((await page.locator('iframe[title^="Preview of"]').boundingBox())!.width).toBe(390);
  }, 40_000);

  it('waits for a missing named page to return and lets the user choose another', async () => {
    const { url } = await start();
    const page = await browser.newPage();
    await page.goto(url + '?page=index.html');
    const site = page.frameLocator('iframe[title^="Preview of"]').frameLocator('iframe');
    await site.getByRole('heading', { name: 'Bakery' }).waitFor();
    await page.getByText('The page wants to load from cdn.example.org').waitFor();
    rmSync(join(root, 'index.html'));
    await expect.poll(() => page.locator('[role=alert]').textContent(), { timeout: 6000 }).toContain('index.html');
    expect(await page.locator('iframe[title^="Preview of"]').count()).toBe(0);
    expect(await page.getByRole('button', { name: 'Allow' }).isVisible()).toBe(false);
    expect(await page.getByRole('combobox', { name: 'Page' }).isVisible()).toBe(true);
    write('index.html', '<h1>Reopened</h1>');
    await site.getByRole('heading', { name: 'Reopened' }).waitFor({ timeout: 6000 });
    rmSync(join(root, 'index.html'));
    await page.getByRole('alert').waitFor();
    await page.getByRole('combobox', { name: 'Page' }).selectOption('about.html');
    await site.getByRole('heading', { name: 'About us' }).waitFor();
  }, 30_000);

  it('catches up with a save missed while the preview reconnects', async () => {
    const { url } = await start();
    const page = await browser.newPage();
    // End the first stream and hold the next connection until after the save. Neither sends a change.
    let saved!: () => void;
    const afterSave = new Promise<void>((done) => { saved = done; });
    let first = true;
    await page.route('**/events', async (route) => {
      const retry = first ? 50 : 60_000;
      if (!first) await afterSave;
      first = false;
      await route.fulfill({ contentType: 'text/event-stream', body: `retry: ${retry}\n\n` });
    });
    await page.goto(url + '?page=about.html');
    const site = page.frameLocator('iframe[title^="Preview of"]').frameLocator('iframe');
    await site.getByRole('heading', { name: 'About us' }).waitFor();
    write('about.html', '<h1>Our story</h1>');
    saved();
    await expect.poll(() => site.getByRole('heading', { name: 'Our story' }).count().catch(() => 0), { timeout: 5000 }).toBe(1);
  }, 20_000);

  it('lets a run look at a page in the one that is open, by the rules of the run', async () => {
    const { url, reader } = await start();
    const page = await browser.newPage();
    await page.goto(url);
    await page.locator('iframe[title^="Preview of"]').waitFor();
    const seen = await reader('index.html', { width: 390 });
    expect([seen!.mime, seen!.width, picture(seen!.bytes)]).toEqual(['image/jpeg', 390, [0xff, 0xd8]]);
    expect(seen!.notes).toMatch(/cdn\.example\.org[^]*no oven/);
    // What the run may not read, its page does not have either.
    const kept = await reader('index.html', { mayRead: (p) => !p.endsWith('main.css') });
    rmSync(join(root, 'css/main.css'));
    expect((await reader('index.html', {}))!.notes).toContain('- css/main.css');
    expect(picture(kept!.bytes)).toEqual([0xff, 0xd8]);
    expect(kept!.notes).toContain('cdn.example.org');
    expect(kept!.notes).not.toContain('main.css');
    expect(kept!.notes).toContain('not available to this preview');
    await expect(reader('none.html', {})).resolves.toBeNull();
  }, 40_000);

  it('keeps syntax errors but omits failures caused by a script the run may not read', async () => {
    write('index.html', '<h1>Bakery</h1><script src="private.js"></script><script>showMenu()</script><script>const broken = ;</script>');
    write('private.js', 'function showMenu() {}');
    const { url, reader } = await start();
    const page = await browser.newPage();
    await page.goto(url);
    await page.locator('iframe[title^="Preview of"]').waitFor();
    const kept = await reader('index.html', { mayRead: (p) => !p.endsWith('private.js') });
    expect(picture(kept!.bytes)).toEqual([0xff, 0xd8]);
    expect(kept!.notes).toContain('SyntaxError');
    expect(kept!.notes).not.toMatch(/private\.js|showMenu|ReferenceError/);
    expect(kept!.notes).toContain('not available to this preview');
  }, 40_000);

  it('uses the approved host and saved choice only while that page is on show in this tab', async () => {
    write('index.html', `<h1>Menu</h1><button onclick="localStorage.setItem('choice', 'pie'); this.textContent='Saved'">Choose pie</button>
      <script src="https://cdn.example.test/menu.js"></script>
      <script>if (localStorage.getItem('choice') !== 'pie') throw new Error('Missing choice')</script>`);
    const { url, reader } = await start();
    const context = await browser.newContext();
    const page = await context.newPage();
    let requests = 0;
    await context.route(/^https:\/\//, (route) => {
      if (route.request().url() !== 'https://cdn.example.test/menu.js') return route.abort();
      requests++;
      return route.fulfill({ headers: { 'access-control-allow-origin': '*' }, contentType: 'text/javascript', body: "document.querySelector('h1').textContent = 'Bakery'" });
    });
    await page.goto(url);
    const site = await allowMenuScript(page);
    await site.getByRole('button', { name: 'Choose pie' }).click();
    await site.getByRole('button', { name: 'Saved' }).waitFor();
    const shown = await reader('index.html', {});
    expect(shown!.notes).toContain('It reported no errors.');
    expect(requests).toBe(2);
    // A second preview connects last. Looking at the first page still belongs to its tab.
    const other = await context.newPage();
    await other.goto(url + '?page=about.html');
    await other.frameLocator('iframe[title^="Preview of"]').frameLocator('iframe').getByRole('heading', { name: 'About us' }).waitFor();
    await page.bringToFront();
    const again = await reader(join(root, 'index.html'), {});
    expect(again!.notes).toContain('It reported no errors.');
    expect(requests).toBe(3);
    await other.close();
    await page.getByLabel('Page').selectOption('about.html');
    await expect.poll(() => site.getByRole('heading', { name: 'About us' }).count().catch(() => 0), { timeout: 10_000 }).toBe(1);
    const away = await reader('index.html', {});
    expect(away!.notes).toMatch(/cdn\.example\.test[^]*Missing choice/);
    expect(requests).toBe(3);
  }, 40_000);

  it('keeps an approved host out of a look that starts or goes offline', async () => {
    write('index.html', '<link rel="stylesheet" href="css/main.css"><h1>Menu</h1><script src="https://cdn.example.test/menu.js"></script>');
    const { url, reader } = await start();
    const page = await browser.newPage();
    let requests = 0;
    await page.context().route(/^https:\/\//, (route) => {
      if (route.request().url() !== 'https://cdn.example.test/menu.js') return route.abort();
      requests++;
      return route.fulfill({ contentType: 'text/javascript', body: "document.querySelector('h1').textContent = 'Bakery'" });
    });
    await page.goto(url);
    await allowMenuScript(page);
    expect(requests).toBe(1);
    const offline = await reader('index.html', { isOffline: () => true });
    let local = false;
    const switched = await reader('index.html', {
      isOffline: () => local,
      mayRead: (path, to) => {
        if (to !== 'scan' && path.endsWith('main.css')) local = true;
        return true;
      },
    });
    expect(local).toBe(true);
    expect(requests).toBe(1);
    expect(offline!.notes).toContain('cdn.example.test');
    expect(switched!.notes).toContain('cdn.example.test');
    expect((await reader('index.html', { isOffline: () => false }))!.notes).toContain('It reported no errors.');
    expect(requests).toBe(2);
    await page.route(/\/offline\?/, (route) => route.abort());
    expect((await reader('index.html', {}))!.notes).toContain('cdn.example.test');
    expect(requests).toBe(2);
  }, 40_000);

  it('finds what fails in a page, by loading it and by pressing its buttons', async () => {
    write('shop.html', '<link rel="stylesheet" href="gone.css"><button onclick="buy()">Buy</button><button aria-label="Fine">x</button><script>fetch("/api/items")</script>');
    write('plain.html', '<button onclick="buy()">Buy</button><button>Fine</button>');
    const { pages } = await start({ openHidden: async (at) => { const b = await launch(); await (await b.newPage()).goto(at); return b; } });
    // It needs a server: what fails for lack of one is no fault, but a file that is not there is.
    expect(await pages.check('shop.html')).toEqual(['It uses gone.css, which is not there.']);
    expect(await pages.check('plain.html')).toEqual([expect.stringMatching(/^After a click on “Buy”: ReferenceError: buy is not defined/)]);
    expect(await pages.check('about.html')).toEqual([]);
    expect(await pages.list(['css/main.css'])).toEqual(['index.html']);
  }, 40_000);

  it('opens a browser out of sight for a look where none is open, once', async () => {
    let opened = 0;
    const { reader } = await start({ openHidden: async (at) => { opened++; const b = await launch(); await (await b.newPage()).goto(at); return b; } });
    const [a, b] = await Promise.all([reader('index.html', {}), reader('about.html', {})]);
    expect([a!.width, b!.notes]).toEqual([1280, 'This is the whole page.\nIt reported no errors.']);
    expect((await reader('about.html', {}))!.notes).toBe(b!.notes);
    expect(opened).toBe(1);
  }, 40_000);
});
