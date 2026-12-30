import { test, expect, type Page } from '@playwright/test';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { PASS, startModel, type Say } from './model';

// A website that a run builds in the sandbox is live in the chat, and the run looks at it with view_image. With the
// real Python sandbox and the real frames, in this browser.

const HOME = `<!doctype html><title>Bakery</title><link rel="stylesheet" href="css/main.css"><h1>Bakery</h1><button id="b">Buy</button><p id="n">none</p><a href="about.html">About us</a><img src="gone.png"><script type="module" src="js/app.js"></script>`;
const FILES: Record<string, string> = {
  'index.html': HOME,
  'css/main.css': 'body{background:rgb(1, 2, 3);color:#fff}',
  'js/app.js': `import { one } from './one.js';\nlet n = 0;\ndocument.getElementById('b').onclick = () => { n += one; document.getElementById('n').textContent = n + ' in the basket'; };\nlocalStorage.setItem('x', '1');\nsetTimeout(() => { broken.here(); }, 20);`,
  'js/one.js': 'export const one = 1;',
  'about.html': '<h1>About the bakery</h1>',
};

const answerTo = (steps: Array<{ name: string; args: object }>) => {
  let at = 0;
  return (last: string, tools: string[]): Say => {
    if (tools.includes('echo')) return { name: 'echo', args: { text: 'ping' } };
    if (last.startsWith('Self-test')) return PASS;
    if (last.startsWith('Does this request need something to be run?')) return '{"use":"python","why":"To build the website"}';
    if (tools.includes('file_write') && at < steps.length) return steps[at++]!;
    return 'The website is ready.';
  };
};

async function start(page: Page, url: string, name: string): Promise<void> {
  await page.goto('/');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.getByPlaceholder('Your name').fill(`${name} ${Date.now()}`);
  await page.getByText('Dev login').click();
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
    ...Object.entries(FILES).map(([path, content]) => ({ name: 'file_write', args: { path, content } })),
    { name: 'view_image', args: { image: 'index.html', width: 390 } },
  ]));
  try {
    await start(page, model.url, 'preview');
    const card = page.getByRole('region', { name: 'Website preview' });
    await expect(card).toBeVisible({ timeout: 90_000 });
    await expect(page.locator('[data-role="assistant"]').last()).toContainText('The website is ready.', { timeout: 60_000 });
    const site = card.frameLocator('iframe').frameLocator('iframe');

    // Styles from a file, and scripts that work: a module, with one that it imports.
    await expect(site.locator('body')).toHaveCSS('background-color', 'rgb(1, 2, 3)');
    await site.getByRole('button', { name: 'Buy' }).click();
    await expect(site.locator('#n')).toHaveText('1 in the basket');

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
    await expect(site.getByRole('heading')).toHaveText('About the bakery');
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

test('a website that a script writes appears while the run still works', async ({ page }) => {
  test.setTimeout(120_000);
  let go!: () => void;
  const held = new Promise<void>((r) => { go = r; });
  const model = await startModel(answerTo([{ name: 'run_code', args: { language: 'python', code: "open('index.html', 'w').write('<h1>Written by a script</h1>')" } }]),
    // Once the script has run, the model takes its time.
    (body) => (body.includes('"role":"tool"') && body.includes('Written by a script') ? held : undefined));
  try {
    await start(page, model.url, 'preview-script');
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
  const files = Object.fromEntries(Object.entries(tries).map(([name, code]) => [`${name}.html`, `<!doctype html><title>${name}</title><body><p id="here">tried</p><script>try { ${code} } catch (e) { document.title = 'refused' }</script>`]));
  const model = await startModel(answerTo(Object.entries(files).map(([path, content]) => ({ name: 'file_write', args: { path, content } }))));
  try {
    await start(page, model.url, 'preview-out');
    const card = page.getByRole('region', { name: 'Website preview' });
    await expect(page.locator('[data-role="assistant"]').last()).toContainText('The website is ready.', { timeout: 90_000 });
    const asked: string[] = [];
    page.on('request', (r) => { if (/\/api\/me/.test(r.url())) asked.push(r.url()); });
    for (const name of Object.keys(tries)) {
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
