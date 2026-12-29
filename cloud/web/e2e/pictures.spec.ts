import { test, expect } from '@playwright/test';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

// The address of a picture in an answer is written by a model. Nothing may be fetched from another site
// before the reader has asked for it, neither for a picture nor for a diagram.

const ANSWER = [
  'Here it is.', '![Mine](/api/files/mine)', '![A chart](https://pictures.test/chart.png?q=1)',
  '```mermaid\nflowchart TD\n A[One] --> B[Two]\n```', '```mermaid\nflowchart TD\n A@{ img: "https://pictures.test/in-a-diagram.png", label: "x", w: 60, h: 60 }\n```',
  '```mermaid\n%%{init: {"themeCSS": ".node rect{background:url(https://pictures.test/in-a-style.png)}"}}%%\nflowchart TD\n C[Three]\n```',
  // An address of this very site that leads on to another one.
  '![A way out](/leads/on?q=1)',
].join('\n\n');

/** A model on this computer that gives this answer, and finds nothing wrong with it. */
function startModel(): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer((req, res) => {
    if (req.method === 'GET') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ data: [{ id: 'stub-model' }] })); return; }
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      const text = body.includes('Self-test this output') ? JSON.stringify({ completeness: 'pass', correctness: 'pass', compliance: 'pass', notes: '' }) : ANSWER;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const chunk = (delta: object, finish_reason: string | null = null) => `data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 1, model: 'stub-model', choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
      res.end(`${(text.match(/[\s\S]{1,40}/g) ?? []).map((piece) => chunk({ content: piece })).join('')}${chunk({}, 'stop')}data: [DONE]\n\n`);
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, close: () => new Promise((r) => server.close(() => r())) }));
  });
}

test('an answer fetches nothing from another site before the reader asks for it', async ({ page }) => {
  const model = await startModel();
  const asked: string[] = [];
  const image = '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="120"><rect width="300" height="120" fill="teal"/></svg>';
  try {
    await page.route('**/api/files/mine', (route) => route.fulfill({ contentType: 'image/svg+xml', body: image }));
    await page.route('https://pictures.test/**', (route) => {
      asked.push(`${new URL(route.request().url()).pathname}${route.request().headers()['referer'] ? ' with referer' : ''}`);
      return route.fulfill({ contentType: 'image/svg+xml', headers: { 'Access-Control-Allow-Origin': '*' }, body: image });
    });
    await page.route('**/leads/on**', (route) => { asked.push('/leads/on'); return route.fulfill({ status: 302, headers: { Location: 'https://pictures.test/led-on.png' } }); });
    await page.goto('/');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.getByPlaceholder('Your name').fill(`Pictures ${Date.now()}`);
    await page.getByText('Dev login').click();
    await page.getByRole('button', { name: 'Account' }).click();
    await page.getByRole('menuitem', { name: 'API keys' }).click();
    await page.getByRole('radio', { name: /OpenAI-compatible/ }).check();
    await page.getByLabel('Address (base URL)').fill(model.url);
    await page.getByRole('button', { name: 'Save and start' }).click();
    await page.getByRole('button', { name: /^Auto/ }).click();
    await page.getByRole('menuitemradio', { name: /^Quick/ }).click();
    await page.keyboard.press('Escape');
    await page.getByPlaceholder('Ask Cascade anything').fill('Draw me a chart of the year, with two diagrams.');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('button', { name: /\/why/ })).toBeVisible({ timeout: 25_000 });

    // Its own picture and the plain diagram are there. The rest waits, and says where it is from.
    const answer = page.locator('[data-role="assistant"]').last();
    await expect(answer.getByAltText('Mine')).toBeVisible();
    await expect(answer.locator('.mermaid-diagram svg')).toHaveCount(1);
    await expect(answer.getByText('pictures.test', { exact: true })).toBeVisible();
    await expect(answer.getByRole('button', { name: 'Show diagram' })).toHaveCount(2);
    await expect(answer.getByText('A way out ·')).toBeVisible();
    await page.waitForTimeout(300);
    expect(asked).toEqual([]);
    if (process.env.CAPTURE_DIR) await answer.screenshot({ path: `${process.env.CAPTURE_DIR}/pictures.png` });

    await answer.getByRole('button', { name: 'Show picture' }).first().click();
    await expect(answer.getByAltText('A chart')).toBeVisible();
    await expect.poll(() => asked).toEqual(['/chart.png']);
    await answer.getByRole('button', { name: 'Show diagram' }).first().click();
    await expect.poll(() => asked.some((a) => a.startsWith('/in-a-diagram.png'))).toBe(true);
    expect(asked.some((a) => a.includes('style'))).toBe(false);
  } finally {
    await model.close();
  }
});
