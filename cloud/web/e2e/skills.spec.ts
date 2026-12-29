import { test, expect } from '@playwright/test';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

// "Automatic skill": one call decides which skills fit, whoever divides the work says for which part, and the page says so.

const PASS = JSON.stringify({ completeness: 'pass', correctness: 'pass', compliance: 'pass', notes: '' });
const piece = (id: string, title: string, skill?: string) => ({ subtaskId: id, subtaskTitle: title, description: title, expectedOutput: 'x', constraints: [], peerT3Ids: [], dependsOn: [], ...(skill ? { skill } : {}) });

/** A model on this computer that divides the work in two and gives the first part the skill named "Weekly numbers". */
function startModel(): Promise<{ url: string; told: string[]; close: () => Promise<void> }> {
  const told: string[] = [];
  const answerTo = (message: string, all: string): string => {
    if (message.startsWith('Which of the skills')) return JSON.stringify({ skills: [/- (k\d+): Weekly numbers/.exec(all)?.[1]] });
    if (message.startsWith('Self-test')) return PASS;
    if (message.startsWith('Decompose')) return JSON.stringify([piece('a', 'Write the numbers up', /- (k\d+): Weekly numbers/.exec(message)?.[1]), piece('b', 'Look up the suppliers')]);
    if (message.includes('Execute the following subtask')) { told.push(message); return 'One part of it.'; }
    if (message.startsWith('Write the final answer')) return 'Sales are up by a tenth, and two suppliers were late.';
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
    req.on('end', () => {
      const { messages } = JSON.parse(body) as { messages: Array<{ content: string | Array<{ text?: string }> }> };
      const last = messages.at(-1)!.content;
      const text = answerTo(typeof last === 'string' ? last : last.map((p) => p.text ?? '').join(''), body);
      const chunk = (delta: object, finish_reason: string | null = null) =>
        `data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 1, model: 'stub-model', choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end(`${chunk({ content: text })}${chunk({}, 'stop')}data: [DONE]\n\n`);
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({
      url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, told, close: () => new Promise((r) => server.close(() => r())),
    }));
  });
}

test('a run chooses a skill for a part of its work, and says so', async ({ page }) => {
  const model = await startModel();
  try {
    await page.goto('/');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.getByPlaceholder('Your name').fill(`Skills ${Date.now()}`);
    await page.getByText('Dev login').click();
    await page.getByRole('button', { name: 'Account' }).click();
    await page.getByRole('menuitem', { name: 'API keys' }).click();
    await page.getByRole('radio', { name: /OpenAI-compatible/ }).check();
    await page.getByLabel('Address (base URL)').fill(model.url);
    await page.getByRole('button', { name: 'Save and start' }).click();

    await page.getByRole('button', { name: 'Skills', exact: true }).click();
    await page.getByRole('button', { name: /New skill/ }).click();
    await page.getByPlaceholder(/Name \(e\.g\. SQL Tutor\)/).fill('Weekly numbers');
    await page.getByPlaceholder(/Instructions/).fill('Three bullets, the best news first.');
    await page.getByRole('button', { name: /^Create/ }).click();
    await expect(page.getByText('Weekly numbers')).toBeVisible();
    await page.getByRole('button', { name: 'Close', exact: true }).click();

    await page.getByRole('button', { name: 'Attach and skills' }).click();
    // What a new chat has: nothing is to be picked for it.
    await expect(page.getByRole('menuitemradio', { name: 'Automatic skill' })).toBeChecked();
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: /^Auto\b(?!matic)/ }).click();
    await page.getByRole('menuitemradio', { name: /^Standard/ }).click();
    await page.keyboard.press('Escape');

    await page.getByLabel('Message Cascade').fill('Write the weekly numbers up, and look at how our suppliers did.');
    await page.getByLabel('Send').click();
    await expect(page.locator('[data-role="assistant"]').last()).toContainText('Sales are up by a tenth', { timeout: 20_000 });
    await page.getByRole('button', { name: /1 manager · 2 workers/ }).click();
    await expect(page.getByTitle('Works by the skill “Weekly numbers”')).toHaveCount(1);
    // Only the one who was given it has read what it says.
    expect(model.told.filter((t) => t.includes('Three bullets, the best news first.')).map((t) => t.includes('Write the numbers up'))).toEqual([true]);

    // One picked by hand is that chat's own, and not the next one's.
    await page.getByRole('button', { name: 'Attach and skills' }).click();
    await page.getByRole('menuitemradio', { name: 'Code reviewer' }).click();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: 'Remove Code reviewer' })).toBeVisible();
    await page.getByRole('button', { name: /^New chat/ }).first().click();
    await expect(page.getByRole('button', { name: 'Remove Code reviewer' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Attach and skills' }).click();
    await expect(page.getByRole('menuitemradio', { name: 'Automatic skill' })).toBeChecked();
  } finally {
    await model.close();
  }
});
