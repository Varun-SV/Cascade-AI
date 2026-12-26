import { test, expect, type Page } from '@playwright/test';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

// An OpenAI-compatible stub that reports its token usage, so the run has
// something to put in the spend ledger. It runs on this computer, where a
// model is free, so the report shows its tokens and $0.00.
function startStubLLM(): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url?.endsWith('/models')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'stub-model' }] }));
      return;
    }
    if (req.method === 'POST' && req.url?.endsWith('/chat/completions')) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      const id = 'chatcmpl-stub';
      const created = Math.floor(Date.now() / 1000);
      const chunk = (delta: Record<string, unknown>, finishReason: string | null = null) =>
        `data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created, model: 'stub-model', choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`;
      res.write(chunk({ role: 'assistant', content: 'Hello from the spend stub.' }));
      res.write(chunk({}, 'stop'));
      res.write(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created, model: 'stub-model', choices: [], usage: { prompt_tokens: 40, completion_tokens: 12, total_tokens: 52 } })}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }
    res.writeHead(404);
    res.end();
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as AddressInfo).port;
      resolve({ url: `http://127.0.0.1:${port}/v1`, close: () => new Promise((r) => server.close(() => r())) });
    });
  });
}

async function signInWithKey(page: Page, url: string) {
  await page.goto('/');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.getByPlaceholder('Your name').fill(`Spender ${Date.now()}`);
  await page.getByText('Dev login').click();
  await expect(page.getByRole('button', { name: 'Account' })).toBeVisible();
  await page.getByRole('button', { name: 'Account' }).click();
  await page.getByRole('menuitem', { name: 'API keys' }).click();
  await page.getByRole('radio', { name: /OpenAI-compatible/ }).check();
  await page.getByLabel('Address (base URL)').fill(url);
  // The first key closes the window: there is nothing left to do in it.
  await page.getByRole('button', { name: 'Save and start' }).click();
}

interface Counted { counted: string[] }
/** Notes how many questions and answers are on the page, whenever that changes. */
async function countMessages(page: Page) {
  await page.evaluate(() => {
    const counted: string[] = (window as unknown as Counted).counted = [];
    const look = () => {
      const now = ['user', 'assistant'].map((role) => document.querySelectorAll(`[data-role="${role}"]`).length).join('/');
      if (counted.at(-1) !== now) counted.push(now);
    };
    look();
    new MutationObserver(look).observe(document.body, { childList: true, subtree: true });
  });
}

test('a run lands in the spend report, reached from the account menu and from /why', async ({ page }) => {
  const stub = await startStubLLM();
  try {
    await signInWithKey(page, stub.url);
    await page.getByPlaceholder('Ask Cascade anything').fill('hello there');
    await countMessages(page);
    const saved = page.waitForResponse((r) => /\/conversations\/[^/]+\/messages$/.test(new URL(r.url()).pathname) && r.ok(), { timeout: 20_000 });
    await page.keyboard.press('Enter');
    // Done once it has its receipt, and the saved messages have been read.
    await expect(page.getByRole('button', { name: /\/why/ })).toBeVisible({ timeout: 20_000 });
    await saved;
    await page.waitForTimeout(300);
    // One question and one answer at every moment, from the first word to the saved ones.
    expect(await page.evaluate(() => (window as unknown as Counted).counted)).toEqual(['0/0', '1/0', '1/1']);

    // From the account menu.
    await page.getByRole('button', { name: 'Account' }).click();
    await page.getByRole('menuitem', { name: 'Spend & savings' }).click();
    const report = page.getByRole('dialog', { name: 'Spend & savings' });
    await expect(report).toBeVisible();
    await expect(report.getByText('52 tokens')).toBeVisible();
    // The model that answered, with its one run, its tokens and what it cost.
    const tier = report.getByRole('button', { name: /T\d · / }).first();
    await tier.click();
    await expect(report.getByRole('listitem').filter({ hasText: 'stub-model' })).toHaveText(/stub-model\s*1\s*52\s*\$0\.00/);

    await report.getByRole('button', { name: 'Today' }).click();
    await expect(report.getByText('Spent and saved by hour')).toBeVisible();
    await page.screenshot({ path: process.env.SPEND_SHOTS ? `${process.env.SPEND_SHOTS}/report-today.png` : undefined, fullPage: false });

    // A chat in the list opens it and closes the report.
    await report.getByRole('button', { name: /Hello there/ }).click();
    await expect(report).toBeHidden();
    await expect(page.getByText('Hello from the spend stub.')).toBeVisible();

    // From the reply's /why.
    await page.getByRole('button', { name: /\/why/ }).first().click();
    await page.getByRole('button', { name: /All spending and savings/ }).click();
    await expect(page.getByRole('dialog', { name: 'Spend & savings' })).toBeVisible();
    await page.getByRole('dialog', { name: 'Spend & savings' }).getByRole('button', { name: 'Close' }).click();
  } finally {
    await stub.close();
  }
});
