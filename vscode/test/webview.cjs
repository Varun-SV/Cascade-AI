'use strict';

// Browser checks use the real packaged markup and scripts with a simulated
// VS Code message channel. No workspace code or credentials leave this test.
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { report, demo } = require('../report');

async function main() {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => {
      if (message.type() === 'error') errors.push(message.text());
    });
    const root = 'https://view.test';
    const assets = {
      '/': { contentType: 'text/html', body: readFileSync('media/sidebar.html', 'utf8')
        .replaceAll('{{nonce}}', 'aabbccdd').replace('{{origin}}', root)
        .replace('{{style}}', root + '/sidebar.css').replace('{{script}}', root + '/sidebar.js') },
      '/sidebar.css': { contentType: 'text/css', body: ':root{--vscode-font-size:13px;--vscode-font-family:Arial;--vscode-panel-border:#555;--vscode-foreground:#ddd;--vscode-sideBar-background:#181818;--vscode-button-background:#2271cd;--vscode-button-foreground:white}\n' + readFileSync('media/sidebar.css', 'utf8') },
      '/sidebar.js': { contentType: 'text/javascript', body: readFileSync('media/sidebar.js', 'utf8') },
      '/report': { contentType: 'text/html', body: report(demo).replace('<style>', '<style>:root{--vscode-font-family:Arial;--vscode-font-size:13px;--vscode-editor-font-family:monospace;--vscode-editor-font-size:14px}') },
    };
    await page.route('**/*', route => {
      const u = new URL(route.request().url());
      if (u.pathname === '/favicon.ico') return route.fulfill({ status: 204 });
      if (u.origin !== root || !assets[u.pathname]) {
        errors.push('Unexpected resource ' + u.href);
        return route.abort();
      }
      return route.fulfill(assets[u.pathname]);
    });
    await page.addInitScript(() => {
      window.sent = [];
      window.acquireVsCodeApi = () => ({
        getState() {}, setState() {}, postMessage: msg => window.sent.push(msg),
      });
    });
    const widthCheck = async width => {
      await page.setViewportSize({ width, height: 850 });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(overflow <= 1, 'Horizontal overflow at ' + width + 'px by ' + overflow + 'px');
    };
    const state = {
      selection: { ready: true, name: 'very-long-'.repeat(10) + 'average.js', detail: 'javascript · Lines 2–4' },
      hasKey: true, completed: 0,
    };
    const post = async data => page.evaluate(data => window.dispatchEvent(new MessageEvent('message', { data })), data);
    await page.goto(root);
    assert.ok(await page.locator('#run').isDisabled());
    const last = () => page.evaluate(() => window.sent.at(-1));
    assert.equal((await last()).type, 'ready');
    await page.locator('[data-action=demo]').click();
    assert.equal((await last()).type, 'demo');
    await post(state);
    await page.locator('label:has(input[value=ask])').click();
    assert.ok(await page.locator('#run').isDisabled());
    await page.locator('#question').fill('What happens on empty input?');
    await page.locator('#mode').selectOption('cascade-quality');
    await page.locator('#question').press('Control+Enter');
    assert.deepEqual(await last(), { type: 'run', task: 'ask', mode: 'cascade-quality', question: 'What happens on empty input?' });
    await post({ ...state, busy: true, running: true });
    await page.locator('#cancel').click();
    assert.equal((await last()).type, 'cancel');
    await post({ ...state, completed: 1, recent: { title: '<input>', meta: state.selection.name } });
    assert.equal(await page.locator('#question').inputValue(), '');
    assert.equal(await page.locator('#latest').textContent(), '<input>');
    for (const width of [180, 240, 320, 460]) await widthCheck(width);
    for (const type of ['latest', 'copy', 'clear', 'dashboard', 'setKey', 'check', 'forgetKey']) {
      await page.locator('[data-action=' + type + ']').first().click();
      assert.equal((await last()).type, type);
    }
    await page.goto(root + '/report');
    for (const width of [240, 420, 900]) await widthCheck(width);
    assert.ok(await page.locator('article').isVisible());
    assert.deepEqual(errors, []);
    console.log('Sidebar, report, keyboard and cancellation checks passed.');
  } finally {
    await browser.close();
  }
}
main().catch(err => { console.error(err); process.exitCode = 1; });
