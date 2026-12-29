import { test, expect, type Page } from '@playwright/test';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

// "Auto", where a chat works: a request that needs something to be run asks for the sandbox, the person turns it on
// with a button, and the run works there. With the real Python sandbox, in this browser.

const PASS = JSON.stringify({ completeness: 'pass', correctness: 'pass', compliance: 'pass', notes: '' });
const CODE = "import csv\nrows = list(csv.DictReader(open('attached/sales.csv')))\nprint('TOTAL', sum(int(r['eur']) for r in rows))";
type Say = string | { name: string; args: object };

/** A model on this computer. Asked to add the sales up it runs Python where it can, and says what came out. */
function startModel(): Promise<{ url: string; asked: string[]; close: () => Promise<void> }> {
  const asked: string[] = [];
  const answerTo = (last: string, tools: string[], all: string): Say => {
    asked.push(last);
    if (tools.includes('echo')) return { name: 'echo', args: { text: 'ping' } }; // whether it can use tools at all
    if (last.startsWith('Self-test')) return PASS;
    if (last.startsWith('Does this request need something to be run?')) return last.includes('sales.csv') ? '{"use":"python","why":"To add up the figures in sales.csv"}' : '{"use":"none"}';
    const total = /TOTAL (\d+)/.exec(all)?.[1];
    if (total) return `Together they took in ${total} euros.`;
    return tools.includes('run_code') ? { name: 'run_code', args: { language: 'python', code: CODE } } : 'I read them: about a thousand euros.';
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
      const { messages, tools = [], stream } = JSON.parse(body) as { messages: Array<{ content: unknown }>; tools?: Array<{ function: { name: string } }>; stream?: boolean };
      const text = (c: unknown): string => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((p: { text?: string }) => p.text ?? '').join('') : '');
      const say = answerTo(text(messages.at(-1)!.content), tools.map((t) => t.function.name), messages.slice(1).map((m) => text(m.content)).join('\n'));
      const call = typeof say === 'string' ? undefined : [{ index: 0, id: `call_${asked.length}`, type: 'function', function: { name: say.name, arguments: JSON.stringify(say.args) } }];
      const message = typeof say === 'string' ? { content: say } : { content: null, tool_calls: call };
      const finish = call ? 'tool_calls' : 'stop';
      if (!stream) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: 'c', object: 'chat.completion', created: 1, model: 'stub-model', choices: [{ index: 0, message: { role: 'assistant', ...message }, finish_reason: finish }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
        return;
      }
      const chunk = (delta: object, finish_reason: string | null = null) =>
        `data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 1, model: 'stub-model', choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end(`${chunk(message)}${chunk({}, finish)}data: [DONE]\n\n`);
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({
      url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, asked, close: () => new Promise((r) => { server.close(() => r()); server.closeAllConnections(); }),
    }));
  });
}

const PROMPT = 'Add up what the shops in the attached list took in this year, please, and tell me the sum.';

async function ask(page: Page, url: string, name: string): Promise<void> {
  await page.goto('/');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.getByPlaceholder('Your name').fill(`${name} ${Date.now()}`);
  await page.getByText('Dev login').click();
  await page.getByRole('button', { name: 'Account' }).click();
  await page.getByRole('menuitem', { name: 'API keys' }).click();
  await page.getByRole('radio', { name: /OpenAI-compatible/ }).check();
  await page.getByLabel('Address (base URL)').fill(url);
  await page.getByRole('button', { name: 'Save and start' }).click();
  await page.getByLabel('Message Cascade').fill(PROMPT);
  await expect(page.getByLabel('Send')).toBeEnabled(); // the model is saved
  await page.locator('input[type="file"][multiple]').setInputFiles({ name: 'sales.csv', mimeType: 'text/csv', buffer: Buffer.from('shop,eur\nNorth,700\nSouth,534\n') });
  await expect(page.getByText('sales.csv')).toBeVisible();
  await page.getByLabel('Send').click();
}
const answer = (page: Page) => page.locator('[data-role="assistant"]').last();

test('a request that needs Python asks for it, and works in it once it is turned on', async ({ page }) => {
  test.setTimeout(120_000); // the first start of Python takes a while
  const model = await startModel();
  try {
    await ask(page, model.url, 'sandbox-on');
    const offer = page.getByRole('group', { name: 'Turn on the Python sandbox?' });
    await expect(offer).toContainText('To add up the figures in sales.csv', { timeout: 20_000 });
    // It waits for the person, and says so: nobody works yet.
    await expect(page.getByText('Waiting for your answer')).toBeVisible();
    expect(model.asked.some((m) => m.includes('Execute the following subtask'))).toBe(false);
    await offer.getByRole('button', { name: 'Turn on' }).click();
    await expect(answer(page)).toContainText('Together they took in 1234 euros.', { timeout: 90_000 });
    await expect(offer).toHaveCount(0);

    // The chat stays in it: the next message is not asked about again.
    await expect(page.getByRole('button', { name: 'Remove Python sandbox' })).toBeVisible();
    const before = model.asked.filter((m) => m.startsWith('Does this request need')).length;
    await page.getByLabel('Message Cascade').fill('And once more, please, to be sure that the sum is right.');
    await page.getByLabel('Send').click();
    await expect(page.locator('[data-role="assistant"]')).toHaveCount(2, { timeout: 60_000 });
    expect(model.asked.filter((m) => m.startsWith('Does this request need')).length).toBe(before);
  } finally {
    await model.close();
  }
});

test('is answered without it after a no', async ({ page }) => {
  const model = await startModel();
  try {
    await ask(page, model.url, 'sandbox-off');
    const offer = page.getByRole('group', { name: 'Turn on the Python sandbox?' });
    await offer.getByRole('button', { name: 'Answer without it' }).click({ timeout: 20_000 });
    await expect(answer(page)).toContainText('I read them: about a thousand euros.', { timeout: 20_000 });
    await expect(page.getByRole('button', { name: 'Remove Python sandbox' })).toHaveCount(0);
  } finally {
    await model.close();
  }
});
