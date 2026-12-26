import { test, expect, type Page } from '@playwright/test';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

// An answer whose check finds something is written again. It used to be written below the first one, and
// half of the page vanished at the end, with the picture when the model had left it out the second time.

const PARTS = [1, 2, 3].map((n) => `Chapter ${n} tells how it went, with the people who were there.`);
const FIRST = ['# My life as an AI', PARTS[0], '![Me at my desk](/api/files/desk.png)', ...PARTS.slice(1)].join('\n\n');
const ANEW = ['# My life as an AI', 'I was first switched on in 2023.', ...PARTS].join('\n\n');
const verdict = (completeness: string, notes: string) => JSON.stringify({ completeness, correctness: 'pass', compliance: 'pass', notes });

/** A model on this computer that gives the first answer, finds it wanting, and then writes it anew without its picture. */
function startModel(): Promise<{ url: string; asked: string[]; close: () => Promise<void> }> {
  const asked: string[] = [];
  const answerTo = (message: string): string => {
    if (message.startsWith('Self-test this output')) {
      asked.push('check');
      return asked.filter((a) => a === 'check').length === 1 ? verdict('fail', 'It never says when it was switched on.') : verdict('pass', '');
    }
    if (message.startsWith('The following output failed these checks')) { asked.push('correct'); return ANEW; }
    if (message.includes('Execute the following subtask')) { asked.push('answer'); return FIRST; }
    return 'OK';
  };
  const server = http.createServer((req, res) => {
    if (req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'stub-model' }] }));
      return;
    }
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', async () => {
      const { messages } = JSON.parse(body) as { messages: Array<{ content: string | Array<{ text?: string }> }> };
      const last = messages.at(-1)!.content;
      const text = answerTo(typeof last === 'string' ? last : last.map((p) => p.text ?? '').join(''));
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const chunk = (delta: object, finish_reason: string | null = null) =>
        `data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 1, model: 'stub-model', choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
      for (const piece of text.match(/[\s\S]{1,20}/g) ?? []) {
        res.write(chunk({ content: piece }));
        await new Promise((r) => setTimeout(r, 15));
      }
      res.end(`${chunk({}, 'stop')}data: [DONE]\n\n`);
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({
      url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, asked, close: () => new Promise((r) => server.close(() => r())),
    }));
  });
}

interface Seen { seen: string[] }
/** Notes how often the answer is there, by its title, and how many pictures it has, and whether it is the corrected one, whenever that changes. */
async function watchAnswer(page: Page) {
  await page.evaluate(() => {
    const seen: string[] = (window as unknown as Seen).seen = [];
    const look = () => {
      const answers = [...document.querySelectorAll('[data-role="assistant"]')];
      const text = answers.map((a) => a.textContent).join('\n');
      const pictures = answers.reduce((n, a) => n + a.querySelectorAll('img[alt="Me at my desk"]').length, 0);
      const now = `${text.split('My life as an AI').length - 1} title, ${pictures} picture${text.includes('2023') ? ', corrected' : ''}`;
      if (seen.at(-1) !== now) seen.push(now);
    };
    look();
    new MutationObserver(look).observe(document.body, { childList: true, subtree: true, characterData: true });
  });
}

test('a corrected answer takes the place of the first one, with its picture', async ({ page }) => {
  const model = await startModel();
  try {
    await page.route('**/api/files/desk.png', (route) => route.fulfill({
      contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="120"><rect width="300" height="120" fill="teal"/></svg>',
    }));
    await page.goto('/');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.getByPlaceholder('Your name').fill(`Corrected ${Date.now()}`);
    await page.getByText('Dev login').click();
    await page.getByRole('button', { name: 'Account' }).click();
    await page.getByRole('menuitem', { name: 'API keys' }).click();
    await page.getByRole('radio', { name: /OpenAI-compatible/ }).check();
    await page.getByLabel('Address (base URL)').fill(model.url);
    await page.getByRole('button', { name: 'Save and start' }).click();

    // One worker, whose own answer is on the page.
    await page.getByRole('button', { name: /^Auto/ }).click();
    await page.getByRole('menuitemradio', { name: /^Quick/ }).click();
    await page.keyboard.press('Escape');
    await page.getByPlaceholder('Ask Cascade anything').fill('Write an autobiography of yourself as an AI, one page long, in three chapters.');
    await watchAnswer(page);
    await page.keyboard.press('Enter');
    await expect(page.getByRole('button', { name: /\/why/ })).toBeVisible({ timeout: 25_000 });
    await page.waitForTimeout(300);

    expect(model.asked.slice(0, 3)).toEqual(['answer', 'check', 'correct']);
    // One title at every moment, and the picture from when it was written to the end.
    const seen = await page.evaluate(() => (window as unknown as Seen).seen);
    expect(seen).toEqual(['0 title, 0 picture', '1 title, 0 picture', '1 title, 1 picture', '1 title, 1 picture, corrected']);
  } finally {
    await model.close();
  }
});
