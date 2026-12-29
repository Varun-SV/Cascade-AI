import { test, expect, type Page, type WebSocketRoute } from '@playwright/test';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

test.use({ viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true });

test('on a phone the text box has its own line above the controls, and no sideways scroll', async ({ page }) => {
  await page.goto('/');
  // Sign-in lives in a dialog opened from the landing page.
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.getByPlaceholder('Your name').fill('E2E Phone');
  await page.getByText('Dev login').click();

  const box = page.locator('textarea').first();
  await expect(box).toBeVisible({ timeout: 15_000 });
  // In one moment: the chat may still be sliding in.
  const [text, send, plus] = await box.evaluate((el) => {
    const pane = el.closest('main')!;
    return [el, pane.querySelector('[aria-label="Send"]')!, pane.querySelector('[aria-label="Attach files"]')!].map((e) => e.getBoundingClientRect().toJSON() as DOMRect);
  }) as [DOMRect, DOMRect, DOMRect];

  // The text box sits above the row of controls and spans the composer.
  expect(text.y + text.height).toBeLessThanOrEqual(send.y);
  expect(text.y + text.height).toBeLessThanOrEqual(plus.y);
  expect(text.width).toBeGreaterThan(send.x + send.width - plus.x - 24);
  // The placeholder fits on one line.
  const fits = await box.evaluate((el) => {
    const ctx = document.createElement('canvas').getContext('2d')!;
    const cs = getComputedStyle(el);
    ctx.font = `${cs.fontSize} ${cs.fontFamily}`;
    return ctx.measureText((el as HTMLTextAreaElement).placeholder).width
      <= el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  });
  expect(fits).toBe(true);
  // An iPhone zooms into a box with smaller letters.
  expect(await box.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);
  expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);
});

/** A model on this computer. It answers once `finish` is called, and at once after that, until told to `hold` again. */
function startModel(): Promise<{ url: string; finish: () => void; hold: () => void; close: () => Promise<void> }> {
  let release = (): void => {};
  let done = Promise.resolve();
  const hold = (): void => { done = new Promise((r) => { release = r; }); };
  const finish = (): void => release();
  hold();
  const server = http.createServer((req, res) => {
    if (req.method === 'GET') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ data: [{ id: 'stub-model' }] })); return; }
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', async () => {
      const checks = body.includes('Self-test this output');
      if (!checks) await done;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const chunk = (delta: object, finish_reason: string | null = null) => `data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 1, model: 'stub-model', choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
      res.end(`${chunk({ content: checks ? '{"completeness":"pass","correctness":"pass","compliance":"pass","notes":""}' : '# Lisbon\n\nStart in **Alfama**, before the trams fill up.' })}${chunk({}, 'stop')}data: [DONE]\n\n`);
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, finish, hold, close: () => new Promise((r) => { server.closeAllConnections(); server.close(() => r()); }) }));
  });
}

async function signIn(page: Page, model: string) {
  await page.goto('/');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.getByPlaceholder('Your name').fill(`Phone ${Date.now()}`);
  await page.getByText('Dev login').click();
  // Somebody new is in an empty chat; the pages are behind it.
  await page.getByRole('button', { name: 'Back' }).click();
  await page.getByRole('button', { name: 'All tools' }).click();
  await page.getByRole('button', { name: 'API keys' }).click();
  await page.getByRole('radio', { name: /OpenAI-compatible/ }).check();
  await page.getByLabel('Address (base URL)').fill(model);
  await page.getByRole('button', { name: 'Save and start' }).click();
  await expect(page.getByRole('dialog', { name: 'API keys' })).toHaveCount(0);
}

const pages = (page: Page) => page.getByRole('navigation', { name: 'Pages' });

test('a run goes on while one looks elsewhere, its answer is new until it is read, and Back goes one step at a time', async ({ page }) => {
  const model = await startModel();
  try {
    await signIn(page, model.url);
    await page.getByRole('button', { name: 'Ask Cascade anything' }).click();
    await expect(page.getByLabel('Message Cascade')).toBeFocused();
    await page.getByLabel('Message Cascade').fill('Three days in Lisbon');
    await page.getByLabel('Send').click();
    await expect(page.getByLabel('Stop')).toBeVisible();

    await page.goBack();
    const card = page.getByRole('article', { name: 'Three days in Lisbon' });
    await expect(card).toContainText('Working');
    model.finish();
    await expect(card).toContainText('Start in Alfama, before the trams fill up.', { timeout: 20_000 });
    await expect(pages(page).getByRole('button', { name: 'Inbox, 1 new' })).toBeVisible();

    // Also after a refresh, on the page one was on.
    await pages(page).getByRole('button', { name: 'Inbox, 1 new' }).click();
    await page.reload();
    await card.getByRole('button', { name: 'Read it' }).click();
    await expect(page.locator('[data-role="assistant"]')).toContainText('before the trams fill up');

    // Back closes the sheet, then the chat, then leads to the first page; and what was read is not new any more.
    await page.getByRole('button', { name: 'Chat options' }).click();
    await expect(page.getByRole('dialog', { name: 'Three days in Lisbon' })).toBeVisible();
    await page.goBack();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.locator('[data-role="assistant"]')).toBeInViewport();
    await page.goBack();
    await expect(page.getByText('Nothing new')).toBeVisible();
    await expect(pages(page).getByRole('button', { name: 'Inbox', exact: true })).toHaveAttribute('aria-current', 'page');
    await page.goBack();
    await expect(page.getByRole('heading', { name: 'Runs', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Three days in Lisbon/ })).toBeVisible();

    // Deleted from within, it leaves the page it was opened from. Without a chat, too: that is no first visit.
    await page.getByRole('button', { name: /^Three days in Lisbon/ }).click();
    await page.getByRole('button', { name: 'Chat options' }).click();
    await page.getByRole('menuitem', { name: 'Delete chat' }).click();
    await expect(page.getByText('What Cascade does for you shows here.')).toBeInViewport();
  } finally {
    model.finish();
    await model.close();
  }
});

test('an answer stays new while another chat is being opened', async ({ page }) => {
  const model = await startModel();
  try {
    model.finish();
    await signIn(page, model.url);
    const ask = async (what: string) => {
      await page.getByRole('button', { name: 'Ask Cascade anything' }).click();
      await page.getByLabel('Message Cascade').fill(what);
      await page.getByLabel('Send').click();
    };
    await ask('Trams of Porto');
    await expect(page.locator('[data-role="assistant"]')).toContainText('before the trams fill up', { timeout: 20_000 });
    await page.goBack();
    model.hold();
    await ask('Trams of Lisbon');
    await expect(page.getByLabel('Stop')).toBeVisible();
    await page.goBack();
    model.finish();
    const inbox = pages(page).getByRole('button', { name: 'Inbox, 1 new' });
    await expect(inbox).toBeVisible({ timeout: 20_000 });

    // The other one takes a moment to come; the one that was open before is behind it all the while.
    let arrive = (): void => {};
    const slow = new Promise<void>((r) => { arrive = r; });
    await page.route('**/api/conversations/*/messages*', async (route) => { await slow; await route.continue(); });
    await page.getByRole('button', { name: /^Trams of Porto/ }).click();
    await expect(page.getByText('Loading…')).toBeInViewport();
    await page.waitForTimeout(300);
    arrive();
    await expect(page.locator('[data-role="user"]').filter({ hasText: 'Trams of Porto' })).toBeInViewport();
    await page.goBack();
    await expect(inbox).toBeVisible();
    await expect(page.getByRole('article', { name: 'Trams of Lisbon' })).toContainText('New answer');
  } finally {
    model.finish();
    await model.close();
  }
});

test('two pages of one person: an answer is read where it is shown, and then it is not new on the other either', async ({ page, context }) => {
  const model = await startModel();
  try {
    model.finish();
    await signIn(page, model.url);
    await page.getByRole('button', { name: 'Ask Cascade anything' }).click();
    await page.getByLabel('Message Cascade').fill('Trams of Lisbon');
    await page.getByLabel('Send').click();
    const answers = (p: Page) => p.locator('[data-role="assistant"]').filter({ hasText: 'before the trams fill up' });
    await expect(answers(page)).toHaveCount(1, { timeout: 20_000 });
    const other = await context.newPage();
    await other.goto('/');
    await other.getByRole('button', { name: /^Trams of Lisbon/ }).click();
    await expect(answers(other)).toHaveCount(1);

    // The one goes on with the chat that the other one shows: that has the new answer, too, before it counts as read.
    await other.getByLabel('Message Cascade').fill('And of Porto?');
    await other.getByLabel('Send').click();
    await expect(answers(other)).toHaveCount(2, { timeout: 20_000 });
    await expect(answers(page)).toHaveCount(2, { timeout: 20_000 });

    // Both on their Inbox: what the one has read is gone from the other.
    model.hold();
    await other.getByLabel('Message Cascade').fill('And of Coimbra?');
    await other.getByLabel('Send').click();
    await expect(other.getByLabel('Stop')).toBeVisible();
    for (const p of [page, other]) {
      await p.goBack();
      await pages(p).getByRole('button', { name: /^Inbox/ }).click();
    }
    model.finish();
    for (const p of [page, other]) await expect(pages(p).getByRole('button', { name: 'Inbox, 1 new' })).toBeVisible({ timeout: 20_000 });
    await page.getByRole('button', { name: 'Read it' }).click();
    await expect(answers(page)).toHaveCount(3);
    await expect(other.getByText('Nothing new')).toBeVisible();

    // The list that has the next answer as new comes to the other one late, after the one in which it is read.
    model.hold();
    await page.getByLabel('Message Cascade').fill('And of Braga?');
    await page.getByLabel('Send').click();
    await expect(page.getByLabel('Stop')).toBeVisible();
    await page.goBack();
    let arrive = (): void => {};
    const late = new Promise<void>((r) => { arrive = r; });
    const lists: boolean[] = [];
    await other.route(/\/api\/conversations$/, async (route) => {
      const response = await route.fetch();
      const nth = lists.push(((await response.json()) as { conversations: Array<{ unseen: boolean }> }).conversations[0]!.unseen);
      if (nth === 1) await late;
      await route.fulfill({ response });
    });
    model.finish();
    await page.getByRole('button', { name: 'Read it' }).click();
    await expect(answers(page)).toHaveCount(4);
    await expect.poll(() => lists.at(-1)).toBe(false);
    expect(lists[0]).toBe(true);
    arrive();
    await other.waitForTimeout(400);
    await expect(other.getByText('Nothing new')).toBeVisible();
  } finally {
    model.finish();
    await model.close();
  }
});

test('what covers the chat covers its answer: that is new until the window is closed', async ({ page }) => {
  const model = await startModel();
  try {
    model.finish();
    await signIn(page, model.url);
    await page.getByRole('button', { name: 'Ask Cascade anything' }).click();
    await page.getByLabel('Message Cascade').fill('Trams of Lisbon');
    await page.getByLabel('Send').click();
    await expect(page.getByRole('button', { name: 'Chat options' })).toBeVisible({ timeout: 20_000 });
    model.hold();
    await page.getByLabel('Message Cascade').fill('And of Porto?');
    await page.getByLabel('Send').click();
    await expect(page.getByLabel('Stop')).toBeVisible();
    await page.getByRole('button', { name: 'Chat options' }).click();
    await page.getByRole('menuitem', { name: 'Files' }).click();
    model.finish();
    const isNew = () => page.evaluate(async () => ((await (await fetch('/api/conversations')).json()) as { conversations: Array<{ unseen: boolean }> }).conversations[0]!.unseen);
    await expect.poll(isNew, { timeout: 20_000 }).toBe(true);
    await page.waitForTimeout(500);
    expect(await isNew()).toBe(true);
    await page.goBack();
    await expect.poll(isNew).toBe(false);
    await expect(page.locator('[data-role="assistant"]')).toHaveCount(2);
  } finally {
    model.finish();
    await model.close();
  }
});

test('a question about a very long text waits with its chat, and Back leads to the page where it says so', async ({ page }) => {
  const model = await startModel();
  try {
    model.finish();
    await page.addInitScript(() => localStorage.setItem('cascade-cloud-ext-context', JSON.stringify({ enabled: true, maxMultiplier: 2 })));
    await signIn(page, model.url);
    await page.getByRole('button', { name: 'Ask Cascade anything' }).click();
    await page.getByLabel('Message Cascade').fill(`Sum this up. ${'All about the trams of Lisbon. '.repeat(20_000)}`);
    await page.getByLabel('Send').click();
    const question = page.getByText('This input is larger than the model\'s window');
    await expect(question).toBeVisible({ timeout: 20_000 });
    await page.goBack();
    await expect(question).toHaveCount(0);
    await page.getByRole('article').getByRole('button', { name: 'Answer' }).click();
    await expect(question).toBeVisible();
    await page.getByRole('button', { name: 'Skip' }).click();
    await expect(page.locator('[data-role="assistant"]')).toContainText('before the trams fill up', { timeout: 20_000 });
  } finally {
    await model.close();
  }
});

test('a chat opened by a link is left by one Back, and the page by the next', async ({ page }) => {
  const model = await startModel();
  try {
    model.finish();
    await signIn(page, model.url);
    await page.getByRole('button', { name: 'Ask Cascade anything' }).click();
    await page.getByLabel('Message Cascade').fill('Trams of Lisbon');
    await page.getByLabel('Send').click();
    await expect(page.getByRole('button', { name: 'Chat options' })).toBeVisible({ timeout: 20_000 });
    const id = await page.evaluate(async () => ((await (await fetch('/api/conversations')).json()) as { conversations: Array<{ id: string }> }).conversations[0]!.id);
    // As a notification does it, with no page open.
    const linked = await page.context().newPage();
    await linked.goto('/docs');
    await linked.goto(`/?chat=${id}`);
    await expect(linked.locator('[data-role="assistant"]')).toBeInViewport({ timeout: 15_000 });
    await linked.goBack();
    await expect(linked.getByRole('heading', { name: 'Runs', exact: true })).toBeInViewport();
    expect(new URL(linked.url()).search).toBe('');
    await linked.goBack();
    await expect(linked).toHaveURL(/\/docs/);
  } finally {
    await model.close();
  }
});

test('a page that lost its connection for a while has the answers that came meanwhile', async ({ page }) => {
  const model = await startModel();
  try {
    await signIn(page, model.url);
    const other = await page.context().newPage();
    let cut = false;
    const open = new Set<WebSocketRoute>();
    await other.routeWebSocket(/socket\.io/, (ws) => {
      if (cut) { void ws.close(); return; }
      ws.connectToServer();
      open.add(ws);
    });
    await other.route(/socket\.io.*transport=polling/, (route) => (cut ? route.abort() : route.continue()));
    await other.goto('/');
    await other.getByRole('button', { name: 'Back' }).click(); // there is no chat yet, so it begins in one
    await pages(other).getByRole('button', { name: 'Inbox' }).click();
    await expect(other.getByText('Nothing new')).toBeVisible();

    await page.getByRole('button', { name: 'Ask Cascade anything' }).click();
    await page.getByLabel('Message Cascade').fill('Trams of Lisbon');
    await page.getByLabel('Send').click();
    await expect(page.getByLabel('Stop')).toBeVisible();
    await page.goBack();
    cut = true;
    for (const ws of open) ws.close().catch(() => {}); // one that is closed already never says so
    model.finish();
    await expect(pages(page).getByRole('button', { name: 'Inbox, 1 new' })).toBeVisible({ timeout: 20_000 });
    await expect(other.getByText('Nothing new')).toBeVisible();
    cut = false;
    await expect(pages(other).getByRole('button', { name: 'Inbox, 1 new' })).toBeVisible({ timeout: 15_000 });
  } finally {
    model.finish();
    await model.close();
  }
});

test('when the screen turns, the chat stays, and Back closes the window over it first', async ({ page }) => {
  const model = await startModel();
  try {
    await signIn(page, model.url);
    await page.setViewportSize({ width: 1024, height: 740 });
    // Not in the moment in which it turns: nothing can be typed in the chat before it is in sight.
    await expect(page.getByRole('button', { name: 'Close sidebar' })).toBeVisible();
    await page.getByLabel('Message Cascade').fill('Half a thought');
    await page.getByRole('button', { name: 'Account' }).click();
    await page.getByRole('menuitem', { name: 'Settings' }).click();
    const settings = page.getByRole('dialog', { name: 'Settings' });
    await expect(settings).toBeVisible();
    await page.setViewportSize({ width: 360, height: 740 });
    // The chat and the window over it.
    await expect.poll(() => page.evaluate(() => (history.state as { steps?: number } | null)?.steps)).toBe(2);
    await page.goBack();
    await expect(settings).toHaveCount(0);
    await expect(page.getByLabel('Message Cascade')).toBeInViewport();
    await expect(page.getByLabel('Message Cascade')).toHaveValue('Half a thought');
    await page.goBack();
    await expect(page.getByRole('heading', { name: 'Runs', exact: true })).toBeInViewport();
    await expect(page.getByLabel('Message Cascade')).not.toBeInViewport();
  } finally {
    await model.close();
  }
});

test('no page is wider than the phone, and each can be installed', async ({ page, request }) => {
  const model = await startModel();
  try {
    await signIn(page, model.url);
    for (const name of ['Runs', 'Chats', 'Inbox', 'Devices']) {
      await pages(page).getByRole('button', { name }).click();
      await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth || [...document.querySelectorAll('main')].some((m) => m.scrollWidth > m.clientWidth))).toBe(false);
    }
  } finally {
    await model.close();
  }
  const manifest = await (await request.get('/manifest.webmanifest')).json() as { display: string; icons: Array<{ src: string; sizes: string }> };
  expect(manifest.display).toBe('standalone');
  for (const { src, sizes } of [...manifest.icons, { src: '/icons/apple-touch-icon.png', sizes: '180x180' }]) {
    const res = await request.get(src);
    expect([res.headers()['content-type'], res.headers()['cache-control']]).toEqual(['image/png', 'no-cache']);
    const png = await res.body();
    expect(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`).toBe(sizes);
  }
  // What the browser itself says of it, but for the window of its own that every test has.
  const { installabilityErrors } = await (await page.context().newCDPSession(page)).send('Page.getInstallabilityErrors');
  expect(installabilityErrors.map((e) => e.errorId).filter((id) => id !== 'in-incognito')).toEqual([]);
});
