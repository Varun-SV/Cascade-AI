import { test, expect, type Page } from '@playwright/test';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * Minimal OpenAI-compatible stub — a standalone copy rather than importing
 * cloud/server's test-support helper, since Playwright here runs against the
 * built SPA in its own workspace, not through cloud/server's TS toolchain.
 */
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
        `data: ${JSON.stringify({
          id, object: 'chat.completion.chunk', created, model: 'stub-model',
          choices: [{ index: 0, delta, finish_reason: finishReason }],
        })}\n\n`;
      res.write(chunk({ role: 'assistant', content: 'Hello ' }));
      res.write(chunk({ content: 'from the e2e stub model.' }));
      res.write(chunk({}, 'stop'));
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

// 1×1 transparent PNG.
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

type Login = Awaited<ReturnType<ReturnType<Page['context']>['cookies']>>;

async function openChat(page: Page, url: string, login?: Login) {
  if (login) await page.context().addCookies(login);
  await page.goto('/');

  if (!login) {
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.getByPlaceholder('Your name').fill(`E2E Tester ${Date.now()}`);
    await page.getByText('Dev login').click();
  }
  // Logged in — the account button (your name, bottom-left) shows.
  await expect(page.getByRole('button', { name: 'Account' })).toBeVisible();

  // Add a provider key, from the account menu.
  await page.getByRole('button', { name: 'Account' }).click();
  await page.getByRole('menuitem', { name: 'API keys' }).click();
  await page.getByRole('radio', { name: /OpenAI-compatible/ }).check();
  await page.getByLabel('Address (base URL)').fill(url);
  // The first key closes the window: there is nothing left to do in it.
  await page.getByRole('button', { name: 'Save and start' }).click();
}

test('dev login -> add a key -> pick a skill -> attach an image -> send -> reply; then add a memory', async ({ page }) => {
  const stub = await startStubLLM();
  try {
    await openChat(page, stub.url);

    // Exercise the skill picker (the + menu has the presets), then keep the
    // default 'general' so this send is a fast single-tier run — a heavy skill
    // prompt pushes the stub into a slow multi-tier replan loop, and only the
    // presenter's output streams now (intermediate node output is hidden).
    await page.getByRole('button', { name: 'Attach and skills' }).click();
    await page.getByRole('menuitemradio', { name: 'Code reviewer' }).click();
    // The chosen skill shows as a chip beside the menus; its x puts General back.
    await expect(page.getByRole('button', { name: 'Remove Code reviewer' })).toBeVisible();
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Remove Code reviewer' }).click();

    // Attach an image; wait for the upload thumbnail before sending.
    // The composer's picker is the only multi-file input (the sidebar's
    // import pickers take a single JSON file each).
    await page.locator('input[type="file"][multiple]').setInputFiles({ name: 'pixel.png', mimeType: 'image/png', buffer: TINY_PNG });
    await expect(page.locator('img[alt="pending"]')).toBeVisible();

    await page.getByLabel('Message Cascade').fill('review this');
    await page.getByLabel('Send').click();

    await expect(page.locator('[data-role="assistant"]').last()).toContainText('e2e stub model', { timeout: 20_000 });
    await expect(page.locator('[data-role="user"]').last()).toContainText('review this');
    // The uploaded image re-renders in the sent user message.
    await expect(page.locator('[data-role="user"] img').last()).toBeVisible();

    // Add a memory and confirm it persists in the panel. Use a unique string
    // (a repeated test has the same database) and scope to the list row span so the
    // draft textarea's value doesn't collide with the assertion.
    const memory = `e2e memory ${Date.now()}`;
    // Memory is in the account menu.
    await page.getByRole('button', { name: 'Account' }).click();
    await page.getByRole('menuitem', { name: 'Memory' }).click();
    await page.getByPlaceholder(/I prefer TypeScript/).fill(memory);
    await page.getByRole('button', { name: /^Add/ }).click();
    await expect(page.locator('span.whitespace-pre-wrap', { hasText: memory })).toBeVisible();
    await page.getByRole('button', { name: 'Close', exact: true }).click();

    // Routing and depth sit behind the composer's mode menu: both are on Auto
    // by default, and the Tools menu has Web search OFF (hosted chat is pure
    // conversation unless the user opts in).
    await page.getByRole('button', { name: /^Auto/ }).click();
    const mode = page.getByRole('menu', { name: 'Routing and depth' });
    await expect(mode.getByRole('menuitemradio', { name: 'Auto Best value per step' })).toHaveAttribute('aria-checked', 'true');
    await expect(mode.getByRole('menuitemradio', { name: 'Auto Cascade decides for each request' })).toHaveAttribute('aria-checked', 'true');
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Tools' }).click();
    await expect(page.getByRole('menuitemcheckbox', { name: /Web search/ })).toHaveAttribute('aria-checked', 'false');
    await page.keyboard.press('Escape');

    // Custom skill CRUD: create one, confirm it lists with a usage badge, and
    // that it then appears in the composer's skill picker.
    const skillName = `E2E Skill ${Date.now()}`;
    await page.getByRole('button', { name: 'Skills', exact: true }).click();
    await page.getByRole('button', { name: /New skill/ }).click();
    await page.getByPlaceholder(/Name \(e\.g\. SQL Tutor\)/).fill(skillName);
    await page.getByPlaceholder(/Instructions/).fill('You are an e2e test persona.');
    await page.getByRole('button', { name: /^Create/ }).click();
    // The new skill shows a "used N×" badge.
    await expect(page.getByText(/used 0×/).first()).toBeVisible();
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await page.getByRole('button', { name: 'Attach and skills' }).click();
    await expect(page.getByRole('menuitemradio', { name: skillName })).toHaveCount(1);
  } finally {
    await stub.close();
  }
});

// A full suite has 20 sign-ins per 15 minutes available. Reuse just the login
// for these two cases. Each gets a fresh browser context, chat and model stub.
let autonomousLogin: Login | undefined;
for (const phone of [false, true]) {
  test(`Complete Autonomous confirms the message on ${phone ? 'a phone' : 'desktop'}`, async ({ page }) => {
    const stub = await startStubLLM();
    try {
      await openChat(page, stub.url, autonomousLogin);
      autonomousLogin = await page.context().cookies();
      await expect(page.locator('[data-role="assistant"]')).toHaveCount(0);
      if (phone) await page.setViewportSize({ width: 390, height: 844 });
      const message = page.getByLabel('Message Cascade');
      await message.fill('Say hello');
      if (phone) {
        await page.getByRole('button', { name: 'Options', exact: true }).click();
        await page.getByRole('button', { name: /^Tools:/ }).click();
      } else {
        await page.getByRole('button', { name: 'Tools', exact: true }).click();
      }
      await page.getByRole('menuitem', { name: /Complete Autonomous/ }).click();
      const confirmation = page.getByRole('dialog', { name: /Complete Autonomous/ });
      await expect(confirmation).toContainText('Say hello');
      await expect(confirmation).toContainText('Some actions can’t be undone');
      await confirmation.getByRole('button', { name: 'Run without prompts' }).click();
      await expect(page.locator('[data-role="user"]').last()).toContainText('Say hello');
      await expect(page.locator('[data-role="assistant"]').last()).toContainText('e2e stub model', { timeout: 20_000 });
      await expect(page.getByText(/Running without prompts/)).toHaveCount(0);
    } finally {
      await stub.close();
    }
  });
}

test('Connections opens directly and distinguishes read-only apps from broader access on a phone', async ({ page }) => {
  const stub = await startStubLLM();
  try {
    await openChat(page, stub.url, autonomousLogin);
    autonomousLogin = await page.context().cookies();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/?connections=open');
    const search = page.getByRole('searchbox', { name: 'Search connections' });
    await expect(search).toBeVisible();
    await search.fill('GitLab');
    await expect(page.getByRole('button', { name: /GitLab · read only/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /Connect.*Linear/ })).toHaveCount(0);
    await search.fill('Notion');
    await expect(page.getByRole('button', { name: /Notion/ })).toHaveCount(1);
    await page.getByRole('button', { name: /Show all apps/ }).click();
    await expect(page.getByRole('button', { name: /Notion/ })).toHaveCount(2);
    await expect(page.getByText('Custom MCP server', { exact: true })).toBeVisible();
  } finally { await stub.close(); }
});
