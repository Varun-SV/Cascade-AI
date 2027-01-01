'use strict';

// Browser checks use the real packaged markup and scripts with a simulated
// VS Code message channel. No workspace code or credentials leave this test.
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { report, demo } = require('../report');
const { actionFor } = require('../sidebar');
const { pageHtml } = require('../preview');

async function main() {
  const browser = await chromium.launch(process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN } : { channel: 'chrome' });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(30000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => {
      // The preview's rules hold one for browsers to come, which Chrome names as unknown. Its page is kept in without it.
      if (message.type() === 'error' && message.text() !== "Unrecognized Content-Security-Policy directive 'webrtc'.") errors.push(message.text());
    });
    const root = 'https://view.test';
    const assets = {
      '/': { contentType: 'text/html', body: readFileSync('media/sidebar.html', 'utf8')
        .replaceAll('{{nonce}}', 'aabbccdd').replace('{{origin}}', root)
        .replace('{{style}}', root + '/sidebar.css').replace('{{activity}}', root + '/activity.js')
        .replace('{{script}}', root + '/sidebar.js') },
      '/sidebar.css': { contentType: 'text/css', body: ':root{--vscode-font-size:13px;--vscode-font-family:Arial;--vscode-panel-border:#555;--vscode-foreground:#ddd;--vscode-sideBar-background:#181818;--vscode-button-background:#2271cd;--vscode-button-foreground:white}\n' + readFileSync('media/sidebar.css', 'utf8') },
      '/sidebar.js': { contentType: 'text/javascript', body: readFileSync('media/sidebar.js', 'utf8') },
      '/activity.js': { contentType: 'text/javascript', body: readFileSync('media/activity.js', 'utf8') },
      '/website': { contentType: 'text/html', body: pageHtml({ script: root + '/preview.js', start: 'index.html', cspSource: root }) },
      '/preview.js': { contentType: 'text/javascript', body: readFileSync('media/preview.js', 'utf8') },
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
    // A panel fills its rows once it has opened, which is a moment after the click.
    const counts = async (locator, expected) => {
      if (expected) await locator.nth(expected - 1).waitFor({ state: 'attached' });
      assert.equal(await locator.count(), expected);
    };
    const capture = async name => {
      if (!process.env.CAPTURE_DIR) return;
      await page.setViewportSize({ width: 329, height: 699 });
      await page.mouse.move(0, 0);
      await page.screenshot({ path: process.env.CAPTURE_DIR + '/' + name + '.png' });
    };
    await page.goto(root);
    assert.equal((await last()).type, 'ready');
    // A selection can open Chat before its initial status comes back.
    await post({ type: 'draft', text: 'In index.html, change this part (h1): ' });
    await post(state);
    assert.equal(await page.locator('#question').inputValue(), 'In index.html, change this part (h1): ');
    assert.equal((await last()).type, 'ready');
    await post({ chat });
    assert.equal(await page.locator('#question').inputValue(), '');
    // A signed-out selection can precede both the account update and the new chat created at sign-in.
    const signedOut = { chat: { turns: [], history: [], pins: [] } };
    await post(signedOut);
    await post({ type: 'draft', text: 'In shop.html, change this part (button): ' });
    await post({ ...signedOut, loginPending: true });
    await post({ ...state, loginPending: true });
    const signedIn = { ...state, chat: { ...chat, id: 'after-login' } };
    await post({ ...signedIn, loginPending: true });
    await post(signedIn);
    assert.equal(await page.locator('#question').inputValue(), 'In shop.html, change this part (button): ');
    assert.equal((await last()).type, 'ready');
    await post(signedOut);
    await post(state);
    assert.equal(await page.locator('#question').inputValue(), '');
    await post(signedOut);
    for (const width of [180, 240, 320, 460]) await widthCheck(width);
    await capture('welcome');
    await click('#account');
    await click('#previewActivity');
    await counts(page.locator('#example .agent'), 4);
    assert.match(await page.locator('#example .notes').textContent(), /empty array/);
    await capture('example');
    await click('#replay');
    await page.locator('#example .activity[data-status=ACTIVE]').waitFor();
    await page.locator('#example .activity[data-status=COMPLETED]').waitFor();
    await counts(page.locator('#example .agent'), 4);
    assert.equal((await last()).type, 'ready', 'Preview stays in the sidebar');
    await click('#back');
    for (const action of ['demo', 'signIn', 'google', 'github', 'setKey', 'here', 'guide']) {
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
    const turn = { id: 'a', startedAt: Date.now() - 10000, status: 'streaming', question: 'What about an empty input?', answer: '', mode: 'cascade-quality', attachments: ['src/average.js:1–5'] };
    const thread = { ...chat, title: turn.question, turns: [turn], history: [{ id: 'local', title: turn.question, updated: Date.now() }] };
    await post({ ...state, chat: { ...thread, busy: true, running: true } });
    assert.equal(await question.inputValue(), '');
    await click('#account');
    await click('[data-page=settings]');
    assert.ok(await page.locator('[data-action=website]').isEnabled());
    await click('[data-action=website]');
    assert.equal((await last()).type, 'website');
    const agents = [
      { id: 1, role: 'T1', model: 'example:planner', status: 'ACTIVE', started: 0, steps: [{ phase: 'delegating' }] },
      { id: 2, role: 'T2', parent: 1, model: 'example:manager', status: 'ACTIVE', started: 1500, steps: [{ phase: 'checking' }] },
      { id: 3, role: 'T3', parent: 2, status: 'COMPLETED', started: 3000, ended: 7300, steps: [{ phase: 'testing' }] },
      { id: 4, role: 'T3', parent: 2, status: 'ACTIVE', started: 3700, steps: [], thinking: true, summary: 'Checking how an empty array affects the result.' },
    ];
    await post({ type: 'partial', id: 'a', agents, answer: '' });
    const panel = page.locator('#turns .activity');
    assert.equal(await panel.getAttribute('open'), null);
    await click('#turns .activity > summary');
    await click('#turns .thinking > summary');
    await counts(panel.locator('.child'), 3);
    await capture('active');
    agents[3].summary += ' <img src=x> [test](command:hello)';
    await post({ type: 'partial', id: 'a', agents, answer: '' });
    assert.ok(await panel.locator('.notes').isVisible());
    assert.equal(await panel.locator('img, a').count(), 0);
    assert.match(await panel.locator('.notes').textContent(), /command:hello/);
    for (const width of [180, 240, 320, 460]) await widthCheck(width);
    await post({ type: 'partial', id: 'a', answer: '<img src="https://attacker.invalid/">partial' });
    assert.match(await page.locator('.answer').textContent(), /partial/);
    assert.equal(await page.locator('img').count(), 0);
    await click('#stop');
    assert.equal((await last()).type, 'stop');
    await post({ ...state, chat: { ...thread, turns: [{ ...turn, durationMs: 10100, status: 'stopped', error: 'Stopped' }] } });
    await post({ type: 'partial', id: 'a', answer: 'Late answer' });
    assert.doesNotMatch(await page.locator('#turns').textContent(), /Late answer/);
    await click('.info .link');
    assert.equal(await question.inputValue(), turn.question);
    await question.fill('');
    const attached = { ...thread, pins: [{ id: 'f', name: 'src/average.js:1–5', size: 183 }],
      turns: [{ ...turn, status: 'complete', durationMs: 12700, agents: agents.map(a => ({ ...a, thinking: false, ended: a.ended ?? 12000, status: 'COMPLETED' })), tokens: 112, info: { model: 'Cascade', cost_usd: .0016 },
        answer: 'An empty array returns **NaN** because `0 / 0` is undefined.\n\nGuard against empty input before dividing.\n```js\nif (!values.length) return 0;\n```\n- Test the empty array.\n- Keep a case with one value.' }] };
    await post({ ...state, chat: attached });
    assert.equal(await panel.getAttribute('open'), null);
    assert.match(await panel.locator('summary').first().textContent(), /Completed.*4 agents.*12s/);
    await capture('answer');
    assert.equal(await page.locator('pre').first().textContent(), 'if (!values.length) return 0;');
    // A file too long for its model: said under the answer, whatever the answer itself says.
    assert.equal(await page.locator('.warning').count(), 0);
    await post({ ...state, chat: { ...attached, id: 'cut', turns: [{ ...attached.turns[0], info: { ...attached.turns[0].info, partial: true } }] } });
    assert.match(await page.locator('.warning').textContent(), /Not all of what you sent was read/);
    for (const width of [180, 460]) await widthCheck(width);
    // Tables, rules and links of an answer. An address is shown to be read, and opens nothing.
    const tabled = { ...attached, turns: [{ ...attached.turns[0], answer: 'Compared:\n\n| Input | `average` | Note |\n|:--|---:|---|\n| `[]` | NaN | wrong \\| odd |\n| `[2]` | 2 |\n\nA | b is no table.\n\n---\n\nSee [the docs](https://example.com/a_(b)) and [this](command:hello).' }] };
    await post({ ...state, chat: { ...tabled, id: 'other' } });
    assert.deepEqual(await page.locator('.answer th').allTextContents(), ['Input', 'average', 'Note']);
    assert.deepEqual(await page.locator('.answer td').allTextContents(), ['[]', 'NaN', 'wrong | odd', '[2]', '2', '']);
    assert.equal(await page.locator('.answer table').count(), 1);
    assert.equal(await page.locator('.answer hr').count(), 1);
    assert.match(await page.locator('.answer').textContent(), /A \| b is no table\..*See the docs \(https:\/\/example\.com\/a_\(b\)\) and \[this\]\(command:hello\)\./s);
    assert.equal(await page.locator('.answer a').count(), 0);
    for (const width of [180, 240, 320, 460]) await widthCheck(width);
    await capture('table');
    await post({ ...state, chat: attached });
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
    // What a message asked for lastingly: offered under the reply, and gone once it is answered.
    const wish = { ...attached, id: 'wish', turns: [{ ...attached.turns[0], keep: 'Always use tabs <b>here</b>.', notes: ['All my projects', 'CASCADE.md'] }] };
    await post({ ...state, chat: wish });
    assert.match(await page.locator('.keep').textContent(), /Keep this in mind\? “Always use tabs <b>here<\/b>\.”/);
    for (const width of [180, 240, 320, 460]) await widthCheck(width);
    await click('#turns .activity > summary');
    await page.locator('#turns .activity-facts', { hasText: 'Kept in mind: All my projects, CASCADE.md' }).waitFor();
    await capture('memory');
    for (const [label, type] of [['Keep…', 'keep'], ['No', 'dismiss']]) {
      await page.locator('.keep button', { hasText: label }).click();
      assert.deepEqual(await last(), { type, id: 'a' });
    }
    // Answered late, with another message after it: the offer goes from the older reply, and the newer one keeps its own.
    const later = { ...wish.turns[0], id: 'b', question: 'And then?', keep: 'Never use semicolons.' };
    await post({ ...state, chat: { ...wish, turns: [wish.turns[0], later] } });
    assert.equal(await page.locator('.keep').count(), 2);
    await post({ ...state, chat: { ...wish, busy: true, turns: [wish.turns[0], later] } });
    assert.equal(await page.locator('.keep button:disabled').count(), 4, 'nothing can be kept while an answer is written');
    await post({ ...state, chat: { ...wish, turns: [wish.turns[0], later] } });
    await page.locator('article').first().locator('.keep button', { hasText: 'No' }).click();
    assert.deepEqual(await last(), { type: 'dismiss', id: 'a' });
    await post({ ...state, chat: { ...wish, turns: [{ ...wish.turns[0], keep: undefined }, later] } });
    assert.deepEqual(await page.locator('.keep span').allTextContents(), ['Keep this in mind? “Never use semicolons.”']);
    assert.equal(await page.locator('article').first().locator('.keep').count(), 0);
    await post({ ...state, chat: { ...wish, turns: [{ ...wish.turns[0], keep: undefined }, { ...later, keep: undefined }] } });
    assert.equal(await page.locator('.keep').count(), 0);
    // The project: its button, what it says, and the files that were read.
    const project = page.locator('#project');
    assert.ok(await project.isHidden());
    await post({ ...state, chat: { ...attached, project: 'ask' } });
    assert.equal(await project.getAttribute('aria-pressed'), 'false');
    await click('#project');
    assert.equal((await last()).type, 'project');
    await post({ ...state, chat: { ...attached, id: 'read', project: 'on', turns: [{ ...attached.turns[0], looked: ['src/cart.js', 'src/a/very/long/path/that/does/not/fit/into/a/narrow/sidebar/index.js', '<img src=x>'] }] } });
    assert.equal(await project.getAttribute('aria-pressed'), 'true');
    await page.locator('#mode').selectOption('cascade');
    assert.match(await page.locator('#help').textContent(), /Agents can read this project/);
    await page.locator('#mode').selectOption('cascade-fast');
    assert.match(await page.locator('#help').textContent(), /^Sent to Cascade/);
    await page.locator('#mode').selectOption('cascade-quality');
    await click('#turns .activity > summary');
    await page.locator('#turns .looked').waitFor();
    assert.match(await page.locator('#turns .looked summary').textContent(), /Looked into 3 files/);
    await click('#turns .looked summary');
    assert.deepEqual(await page.locator('#turns .looked .path').allTextContents(), ['src/cart.js', 'src/a/very/long/path/that/does/not/fit/into/a/narrow/sidebar/index.js', '<img src=x>']);
    for (const width of [180, 240, 320, 460]) await widthCheck(width);
    await capture('project');
    await post({ ...state, chat: attached });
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
    await click('#turns .activity > summary');
    await capture('light');
    for (const width of [180, 240, 320, 460]) await widthCheck(width);
    await post({ ...state, chat: attached, recent: { title: 'demo' } });
    for (const type of ['latest', 'copy', 'clear', 'dashboard', 'check', 'memory', 'signOut']) {
      if (!await page.locator('#drawer').isVisible()) await click('#account');
      await click('#accountPage [data-action=' + type + ']');
      assert.equal((await last()).type, type);
    }
    // On this computer: what is in use stands by the message box, or what is missing and how to get it.
    const row = page.locator('#place');
    assert.ok(!await row.isVisible());
    const onComputer = { chat, account: 'computer', keys: 0 };
    for (const [place, text, label, action] of [
      [{ state: 'ready', providers: ['chatgpt', 'openai'], version: '1.8.0' }, 'Using ChatGPT plan', 'Manage usage', 'usage'],
      [{ state: 'ready', providers: ['openai'], version: '1.8.0' }, 'On this computer', 'Models', 'where'],
      [{ state: 'empty', providers: [], version: '1.8.0' }, 'No AI provider is set up on this computer.', 'Set up', 'here'],
      [{ state: 'missing' }, 'The Cascade terminal program is not installed.', 'Set up', 'here'],
      [{ state: 'old', version: '1.7.2' }, 'Cascade on this computer is too old.', 'Update', 'here'],
    ]) {
      await post({ ...onComputer, place });
      assert.equal((await row.textContent()).trim(), text + ' ' + label);
      await row.locator('button').click();
      assert.equal((await last()).type, action);
      for (const width of [180, 240, 320]) await widthCheck(width);
      if (action === 'usage') await capture('computer');
    }
    await post({ ...onComputer, place: { state: 'ready', providers: ['chatgpt'], version: '1.8.0' } });
    assert.equal(await page.locator('#reach').textContent(), 'Sent to your AI providers');
    await click('#account');
    assert.ok(!await page.locator('#disconnect').isVisible());
    await capture('computer-account');
    await click('#accountPage [data-action=where]');
    assert.equal((await last()).type, 'where');
    // The settings page. What it shows comes from the extension, and what it sends is a name and a value.
    const { options } = require('../options');
    const manifest = require('../package.json').contributes.configuration.properties;
    const values = Object.fromEntries(Object.entries(manifest).map(([key, { default: value }]) => [key.slice('cascadeAi.'.length), value]));
    const view = async (more = {}) => options({ secrets: {} }, { window: {}, env: {}, workspace: { getConfiguration: () => ({ get: name => ({ ...values, ...more })[name], inspect: name => ({ globalValue: more[name] }) }) } },
      { onComputer: () => true, place: () => ({ providers: ['chatgpt', 'openai'] }), keys: async () => [] }).view();
    await post({ ...onComputer, place: { state: 'ready', providers: ['chatgpt', 'openai'], version: '1.9.0' }, settings: await view() });
    await click('#account');
    await click('#accountPage [data-page=settings]');
    await capture('settings');
    const option = name => page.locator('#option-' + name);
    assert.equal(await page.locator('#options h3').filter({ hasText: 'Advanced' }).count(), 1);
    assert.equal(await option('commandSummaries').isChecked(), false);
    for (const [act, sent] of [
      [() => option('startMode').selectOption('cascade-fast'), { type: 'set', name: 'startMode', value: 'cascade-fast' }],
      [() => option('commandSummaries').click(), { type: 'set', name: 'commandSummaries', value: true }],
      [() => option('webSearch').click(), { type: 'set', name: 'webSearch', value: false }],
      [() => option('modelPlan').click(), { type: 'model', name: 'modelPlan' }],
      [() => page.locator('.some label', { hasText: 'ChatGPT plan' }).click(), { type: 'set', name: 'onlyUse', value: ['chatgpt'] }],
      [async () => { await option('dailyLimit').fill('2.5'); await option('dailyLimit').press('Tab'); }, { type: 'set', name: 'dailyLimit', value: 2.5 }],
    ]) {
      await act();
      assert.deepEqual(await last(), sent);
      assert.ok(actionFor(sent), 'the extension takes it');
    }
    // An amount that cannot be is not sent.
    await option('dailyLimit').fill('0.01');
    await option('dailyLimit').press('Tab');
    assert.equal((await last()).value, 2.5);
    // An update meanwhile leaves the field that is in use, and what is typed in it.
    await option('spendingLimit').fill('1.25');
    await post({ ...onComputer, settings: await view({ modelPlan: 'chatgpt:gpt-5.4', onlyUse: ['chatgpt'] }) });
    assert.equal(await option('spendingLimit').inputValue(), '1.25');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'option-spendingLimit');
    assert.equal(await option('modelPlan').textContent(), 'gpt-5.4');
    // What was never set here is as the terminal program has it.
    assert.equal(await option('modelWork').textContent(), 'As in the terminal');
    assert.equal(await option('thinking').inputValue(), 'inherit');
    for (const width of [180, 240, 320, 460]) await widthCheck(width);
    await page.locator('#option-searchService').scrollIntoViewIfNeeded();
    await capture('settings-2');
    await click('#back');
    // A new chat begins with the mode that was chosen for it, and one that has begun keeps its own.
    await post({ ...onComputer, chat: { ...chat, id: 'another' }, settings: await view({ startMode: 'cascade-fast' }) });
    assert.equal(await page.locator('#mode').inputValue(), 'cascade-fast');
    await post({ chat });
    assert.equal(await page.locator('#turns').textContent(), '');
    // The website panel: its page asks for the files, shows the site and hands on what is pointed at.
    await page.addInitScript(() => {
      const site = { 'index.html': '<link rel="stylesheet" href="a.css"><h1>Bakery</h1><a href="https://example.org/">Out</a><a href="about.html">About</a>', 'a.css': 'h1{color:rgb(1, 2, 3)}' };
      window.said = [];
      window.site = site;
      window.acquireVsCodeApi = () => ({ postMessage: m => {
        window.said.push(m);
        const answer = value => window.parent.postMessage({ type: 'answer', id: m.id, value }, '*');
        if (m.type === 'files') answer(Object.entries(site).map(([path, text]) => ({ path, size: text.length })));
        if (m.type === 'read') answer(new TextEncoder().encode(site[m.path]));
      } });
    });
    await page.goto(root + '/website');
    const website = page.frameLocator('iframe[title^="Preview of"]').frameLocator('iframe');
    await website.locator('h1').waitFor();
    assert.equal(await website.locator('h1').evaluate(h => getComputedStyle(h).color), 'rgb(1, 2, 3)');
    const beforeEdit = await page.locator('#site iframe').elementHandle();
    await page.evaluate(() => { window.site['a.css'] = 'h1{color:rgb(9, 9, 9)}'; window.postMessage({ type: 'changed' }, '*'); });
    await page.waitForFunction(() => window.said.filter(m => m.type === 'read' && m.path === 'a.css').length > 1);
    // Reading the CSS precedes the swap. Point at the page the user actually sees after the edit.
    await beforeEdit.waitForElementState('hidden');
    assert.equal(await website.locator('h1').evaluate(h => getComputedStyle(h).color), 'rgb(9, 9, 9)');
    await capture('website');
    await page.getByRole('button', { name: 'Change a part' }).click();
    await website.locator('h1').click();
    await page.waitForFunction(() => window.said.some(m => m.type === 'ask'));
    assert.equal(await page.evaluate(() => window.said.find(m => m.type === 'ask').page), 'index.html');
    assert.equal(await page.evaluate(() => window.said.find(m => m.type === 'ask').text), 'In index.html, change this part (h1, “Bakery”): ');
    await website.getByRole('link', { name: 'Out', exact: true }).click();
    await page.getByRole('button', { name: 'Open', exact: true }).click();
    assert.equal(await page.evaluate(() => window.said.find(m => m.type === 'open').url), 'https://example.org/');
    await page.evaluate(() => { window.site['about.html'] = '<h1>About</h1>'; });
    await post({ type: 'show', page: 'missing.html' });
    await page.waitForFunction(() => document.querySelector('[role=alert]').textContent.includes('missing.html'), null, { timeout: 3000 });
    // The separate, hidden parser frame stays alive outside the preview.
    assert.equal(await page.locator('#site iframe').count(), 0);
    await page.getByRole('combobox', { name: 'Page' }).selectOption('about.html');
    await website.getByText('About', { exact: true }).waitFor();
    await post({ type: 'show', page: 'index.html' });
    await website.getByText('Bakery', { exact: true }).waitFor();
    // Once a link is followed, the destination is the selected page even if the original vanishes.
    await website.getByRole('link', { name: 'About' }).click();
    await website.getByRole('heading', { name: 'About' }).waitFor();
    await page.evaluate(() => {
      delete window.site['index.html'];
      window.site['about.html'] = '<h1>Our story</h1>';
      window.postMessage({ type: 'changed' }, '*');
    });
    await website.getByRole('heading', { name: 'Our story' }).waitFor({ timeout: 6000 });
    await page.goto(root + '/report');
    for (const width of [240, 420, 900]) await widthCheck(width);
    assert.ok(await page.locator('article').isVisible());
    assert.deepEqual(errors, []);
    console.log('Sign-in, chat, activity, summaries, context, history, streaming, cancellation and report checks passed.');
  } finally {
    await browser.close();
  }
}
main().catch(err => { console.error(err); process.exitCode = 1; });
