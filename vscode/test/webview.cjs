'use strict';

// Browser checks use the real packaged markup and scripts with a simulated
// VS Code message channel. No workspace code or credentials leave this test.
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { report, demo } = require('../report');

async function main() {
  const browser = await chromium.launch(process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN } : { channel: 'chrome' });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(30000);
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
const chat = { id: 'local', title: 'New chat', turns: [], history: [], pins: [] };
    const state = { chat, account: 'oauth' };
    const post = data => page.evaluate(data => window.dispatchEvent(new MessageEvent('message', { data })), data);
    const last = () => page.evaluate(() => window.sent.at(-1));
    const click = selector => page.locator(selector).click();
    const capture = async name => {
      if (!process.env.CAPTURE_DIR) return;
      await page.setViewportSize({ width: 329, height: 699 });
      await page.mouse.move(0, 0);
      await page.screenshot({ path: process.env.CAPTURE_DIR + '/' + name + '.png' });
    };
    await page.goto(root);
    assert.equal((await last()).type, 'ready');
    await post({ chat });
    for (const width of [180, 240, 320, 460]) await widthCheck(width);
    await capture('welcome');
    for (const action of ['demo', 'signIn', 'google', 'github', 'setKey', 'guide']) {
      await click('#welcome [data-action=' + action + ']');
      assert.equal((await last()).type, action);
    }
    await post({ chat, loginPending: true });
    await click('[data-action=cancelLogin]');
    assert.equal((await last()).type, 'cancelLogin');
    await post(state);
    assert.ok(await page.locator('#send').isDisabled());
    await capture('chat');
    const question = page.locator('#question');
    await click('[data-start=selection]');
    assert.deepEqual(await last(), { type: 'attach', kind: 'selection' });
    assert.match(await question.inputValue(), /Explain/);
    await question.fill('What about an empty input?');
    await page.locator('#mode').selectOption('cascade-quality');
    await question.press('Shift+Enter');
    assert.equal(await question.inputValue(), 'What about an empty input?\n');
    await question.press('Enter');
    assert.deepEqual(await last(), { type: 'send', mode: 'cascade-quality', question: 'What about an empty input?\n' });
    const turn = { id: 'a', status: 'streaming', question: 'What about an empty input?', answer: '', mode: 'cascade-quality', attachments: ['src/average.js:1–5'] };
    const thread = { ...chat, title: turn.question, turns: [turn], history: [{ id: 'local', title: turn.question, updated: Date.now() }] };
    await post({ ...state, chat: { ...thread, busy: true, running: true } });
    assert.equal(await question.inputValue(), '');
    await post({ type: 'partial', id: 'a', answer: '<img src="https://attacker.invalid/">partial' });
    assert.match(await page.locator('.answer').textContent(), /partial/);
    assert.equal(await page.locator('img').count(), 0);
    await click('#stop');
    assert.equal((await last()).type, 'stop');
    await post({ ...state, chat: { ...thread, turns: [{ ...turn, status: 'stopped', error: 'Stopped' }] } });
    await click('.info .link');
    assert.equal(await question.inputValue(), turn.question);
    await question.fill('');
    const attached = { ...thread, pins: [{ id: 'f', name: 'src/average.js:1–5', size: 183 }],
      turns: [{ ...turn, status: 'complete', tokens: 112, info: { model: 'Cascade', cost_usd: .0016 },
        answer: 'An empty array returns **NaN** because `0 / 0` is undefined.\n\nGuard against empty input before dividing.\n```js\nif (!values.length) return 0;\n```\n- Test the empty array.\n- Keep a case with one value.' }] };
    await post({ ...state, chat: attached });
    await capture('answer');
    assert.equal(await page.locator('pre').first().textContent(), 'if (!values.length) return 0;');
    await click('.fence button');
    assert.deepEqual(await last(), { type: 'copyText', text: 'if (!values.length) return 0;' });
    await click('.pin button:first-child');
    assert.deepEqual(await last(), { type: 'preview', id: 'f' });
    await post({ type: 'snapshot', name: 'test.js', text: '<script>throw 1</script>' });
    assert.equal(await page.locator('#snapshotPage pre').textContent(), '<script>throw 1</script>');
    await page.keyboard.press('Escape');
    await click('.pin button:last-child');
    assert.deepEqual(await last(), { type: 'unpin', id: 'f' });
    for (const kind of ['file', 'files', 'selection', 'outline']) {
      await click('#attach');
      await click('[data-kind=' + kind + ']');
      assert.deepEqual(await last(), { type: 'attach', kind });
    }
    await question.fill('Draft');
    await click('#send');
    await post({ ...state, chat: { ...attached, busy: true } });
    await post({ ...state, chat: attached });
    assert.equal(await question.inputValue(), 'Draft', 'Keep drafts after cancelled confirmation');
    await click('#history');
    await page.locator('#search').fill('unknown');
    assert.match(await page.locator('#threads').textContent(), /No matching/);
    await page.locator('#search').fill('Empty');
    for (const [label, type] of [['Rename chat', 'rename'], ['Delete chat', 'delete']]) {
      await click('[aria-label="' + label + '"]');
      assert.deepEqual(await last(), { type, id: 'local' });
    }
    await click('.thread button:first-child');
    assert.deepEqual(await last(), { type: 'open', id: 'local' });
    await page.evaluate(() => {
      document.body.classList.add('vscode-light');
      for (const [key, value] of Object.entries({ foreground: '#202124', 'sideBar-background': '#f6f7f8', 'textLink-foreground': '#005bad', 'input-background': 'white' })) {
        document.documentElement.style.setProperty('--vscode-' + key, value);
      }
    });
    await capture('light');
    for (const width of [180, 240, 320, 460]) await widthCheck(width);
    await post({ ...state, chat: attached, recent: { title: 'demo' } });
    for (const type of ['latest', 'copy', 'clear', 'dashboard', 'check', 'signOut']) {
      if (!await page.locator('#drawer').isVisible()) await click('#account');
      await click('#accountPage [data-action=' + type + ']');
      assert.equal((await last()).type, type);
    }
    await post({ chat });
    assert.equal(await page.locator('#turns').textContent(), '');
    await page.goto(root + '/report');
    for (const width of [240, 420, 900]) await widthCheck(width);
    assert.ok(await page.locator('article').isVisible());
    assert.deepEqual(errors, []);
    console.log('Sign-in, keyboard, chat, context, history, streaming, cancellation and report checks passed.');
  } finally {
    await browser.close();
  }
}
main().catch(err => { console.error(err); process.exitCode = 1; });
