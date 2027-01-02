// The desktop's window as a person uses it: built, in a real browser, with a backend that plays a part.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser } from 'playwright';
import { build } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { CHANGES, startWindow, type Window } from '../test/window.js';

const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let dist = '';
let browser: Browser;
let backend: Awaited<ReturnType<typeof startWindow>>;
const opened: Window[] = [];
const open: typeof backend.open = async (how) => { const w = await backend.open(how); opened.push(w); return w; };

beforeAll(async () => {
  dist = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-window-'));
  await build({ root: app, configFile: path.join(app, 'vite.config.ts'), logLevel: 'error', build: { outDir: dist, emptyOutDir: true, reportCompressedSize: false } });
  browser = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
  backend = await startWindow(dist, browser);
}, 120_000);
afterAll(async () => { await backend?.close(); await browser?.close(); fs.rmSync(dist, { recursive: true, force: true }); });
afterEach(async () => {
  const windows = opened.splice(0);
  try {
    await Promise.all(browser.contexts().map((context) => context.close()));
  } finally {
    backend.forget();
  }
  for (const w of windows) expect(w.problems).toEqual([]);
});

const box = (w: Window) => w.getByLabel('Message Cascade');
const openChat = async (w: Window, title = 'Fix session refresh') => {
  await w.getByRole('navigation').getByRole('button', { name: title, exact: true }).click();
  await w.locator('.cx-crumbs strong', { hasText: title }).waitFor();
  await w.locator('[data-role="assistant"]').first().waitFor();
};
const send = async (w: Window, text: string) => { await box(w).fill(text); await box(w).press('Enter'); await expect.poll(() => backend.wasTold('cascade:run').length).toBeGreaterThan(0); };

describe('the desktop window', () => {
  it('lists the chats by project, and opens one with the folder it works in', async () => {
    const w = await open();
    await w.getByRole('heading', { name: 'What are we building in cascade?' }).waitFor();
    const side = w.getByRole('navigation');
    // The project that is open shows its chats, another one when it is opened.
    expect(await side.getByRole('button', { name: 'Investigate audio clipping', exact: true }).count()).toBe(0);
    await side.getByRole('button', { name: 'audio', exact: true }).click();
    await openChat(w, 'Investigate audio clipping');
    expect(await w.evaluate(() => (window as unknown as { calls: unknown }).calls)).toEqual([['setWorkspace', '/home/v/audio']]);
    expect(await w.locator('.cx-crumbs').innerText()).toMatch(/audio\s*\/\s*Investigate audio clipping/);
    expect(await w.locator('[data-role="assistant"] table').count()).toBe(1);
  }, 30_000);

  it('says in which folder a message works, where that is not the one of its chat', async () => {
    const w = await open({ refuses: '/home/v/audio' });
    await w.getByRole('navigation').getByRole('button', { name: 'audio', exact: true }).click();
    await openChat(w, 'Investigate audio clipping');
    // It can be read, but the app still works in the other folder.
    expect(await w.locator('.cx-crumbs').innerText()).toMatch(/^cascade\s*\/\s*Investigate audio clipping/);
    await w.getByText('This chat belongs to audio. What you send now works in cascade').waitFor();
    await openChat(w);
    expect(await w.getByText('This chat belongs to').count()).toBe(0);
  }, 30_000);

  it('works in the folder of the chat that was picked last, though another was still being opened', async () => {
    const w = await open({ slow: 400 });
    const side = w.getByRole('navigation');
    await side.getByRole('button', { name: 'audio', exact: true }).click();
    await side.getByRole('button', { name: 'Investigate audio clipping', exact: true }).click();
    await openChat(w);
    await w.waitForTimeout(500);
    expect(await w.evaluate(() => (window as unknown as { calls: unknown[][] }).calls.map((c) => c[1]))).toEqual(['/home/v/audio', '/home/v/cascade']);
    expect(await w.locator('.cx-crumbs').innerText()).toMatch(/^cascade\s*\/\s*Fix session refresh/);
    // Those passed over meanwhile are not opened at all.
    for (const name of ['Investigate audio clipping', 'Write release notes', 'Fix session refresh']) await side.getByRole('button', { name, exact: true }).click();
    await w.waitForTimeout(1_000);
    expect(await w.locator('.cx-crumbs').innerText()).toMatch(/^cascade\s*\/\s*Fix session refresh/);
    expect(await w.getByText('This chat belongs to').count()).toBe(0);
  }, 30_000);

  it('shows several agents at work beside the chat by itself, and what the run came to over its answer', async () => {
    const w = await open();
    await openChat(w);
    await send(w, 'Run the tests on Windows too');
    const run = backend.run('fix');
    const beside = w.getByRole('complementary', { name: 'Agents' });
    run.agent('m', 'T2', 'Session refresh', 'ACTIVE', undefined, 'Reading the results');
    await w.getByRole('status').getByText('Reading the results').waitFor();
    expect(await beside.count()).toBe(0); // one alone is told of in the chat
    run.team();
    await beside.getByText('2 of 4 done').waitFor();
    run.says('All 12 tests pass.');
    run.ends('All 12 tests pass on Windows.');
    const line = w.getByRole('button', { name: '4 agents worked for 1m 24s · $0.031' });
    await line.click();
    await w.getByText('$0.021').waitFor();
    // Put away for this chat, they stay away; in another one the choice does not hold.
    await beside.getByRole('button', { name: 'Close' }).click();
    run.agent('b', 'T3', 'Write the test', 'ACTIVE', 'm');
    await w.waitForTimeout(150);
    expect(await beside.count()).toBe(0);
    await openChat(w, 'Write release notes');
    await openChat(w);
    await beside.waitFor();
  }, 30_000);

  it('counts for an answer those who worked on it, not those of the answers before', async () => {
    const w = await open();
    await openChat(w);
    const beside = w.getByRole('complementary', { name: 'Agents' });
    await send(w, 'Run the tests');
    backend.run('fix').team();
    backend.run('fix').ends('They pass.');
    await w.getByRole('button', { name: /^4 agents worked/ }).waitFor();
    backend.forget();
    await send(w, 'Thanks. What is 2 + 2?');
    await w.waitForTimeout(150);
    expect(await beside.count()).toBe(1); // it does not come and go while the next one gets under way
    backend.run('fix').agent('quick', 'T3', 'Direct request', 'ACTIVE', undefined, 'Answering');
    backend.run('fix').ends('4');
    await w.getByRole('button', { name: /^1 agent worked/ }).waitFor();
    expect(await w.getByRole('button', { name: /^4 agents worked/ }).count()).toBe(0);
    expect(await beside.count()).toBe(0);
  }, 30_000);

  it('shows a live status answer in chat and keeps the current run going without starting another', async () => {
    const w = await open();
    await openChat(w);
    await send(w, 'Run the tests');
    const run = backend.run('fix');
    run.team();
    const text = 'What are the workers doing?';
    const answer = 'A worker is checking the tests.';
    await box(w).fill(text);
    await box(w).press('Enter');
    await expect.poll(() => backend.wasTold('session:steer')).toMatchObject([{ sessionId: 'fix', message: text }]);
    const update = { id: backend.wasTold('session:steer')[0]!['id'], text, status: 'answered', answer };
    run.answered(update);
    await w.getByRole('status').filter({ hasText: answer }).waitFor();
    expect(await w.getByRole('list', { name: 'Up next' }).count()).toBe(0);
    run.ends('All tests passed.', {}, false, [update]);
    await w.getByText('All tests passed.').waitFor();
    expect(await w.getByText(answer).count()).toBe(1);
    expect(await w.getByText(text).count()).toBe(1);
    expect(backend.wasTold('cascade:run')).toHaveLength(1);
    expect(await w.getByRole('list', { name: 'Up next' }).count()).toBe(0);
  }, 30_000);

  it('removes withdrawn command summaries and keeps the next decision with its command', async () => {
    const w = await open();
    await openChat(w);
    await send(w, 'Run the build');
    const run = backend.run('fix');
    run.asks('npm install', { commandSummary: 'Installs packages.' });
    run.asks('npm run build', { commandSummary: 'Runs the build script.' });
    const question = w.getByRole('alertdialog', { name: 'Allow shell?' });
    await question.getByText('npm install', { exact: true }).waitFor();
    run.withdraw('npm install');
    await question.getByText('npm run build', { exact: true }).waitFor();
    expect(await question.innerText()).not.toContain('Installs packages.');
    expect(await question.innerText()).toContain('Runs the build script.');
    await question.getByRole('button', { name: 'Deny' }).click();
    await expect.poll(() => backend.wasTold('permission:decision')).toEqual([{ requestId: 'ask npm run build', approved: false, always: false }]);
  }, 30_000);

  it('shows command summaries as text beside the exact command while waiting for a decision', async () => {
    const w = await open();
    await openChat(w);
    await send(w, 'Clean the build');
    const run = backend.run('fix');
    const commandSummary = 'Removes the build folder and its contents, including <b>all</b> local changes.';
    run.asks('rm -r build', { commandSummary, risk: { level: 'risky', reason: 'deletes build' } });
    const question = w.getByRole('alertdialog', { name: 'Allow shell?' });
    await question.getByText('rm -r build', { exact: true }).waitFor();
    expect(await question.innerText()).toContain(commandSummary);
    expect(await question.innerText()).toContain('deletes build');
    expect(backend.wasTold('permission:decision')).toEqual([]);
    await question.getByRole('button', { name: 'Deny' }).click();
    await expect.poll(() => backend.wasTold('permission:decision')).toEqual([{ requestId: 'ask rm -r build', approved: false, always: false }]);
    run.asks('npm install', { commandSummary, localOnly: true });
    await question.getByText('npm install', { exact: true }).waitFor();
    expect(await question.innerText()).not.toContain(commandSummary);
  }, 30_000);

  it('asks in the chat whether a tool may be used, and no key typed below answers it', async () => {
    const w = await open();
    await openChat(w);
    await send(w, 'Run the tests');
    const run = backend.run('fix');
    run.asks('npm test');
    const question = w.getByRole('alertdialog', { name: 'Allow shell?' });
    await question.getByText('npm test').waitFor();
    // The person goes on typing: this is a message to the run, not leave to use the tool.
    await box(w).fill('only the fast ones');
    await box(w).press('Enter');
    await box(w).press('Enter');
    await box(w).press('Escape');
    await expect.poll(() => backend.wasTold('session:steer').length).toBe(1);
    expect(backend.wasTold('permission:decision')).toEqual([]);
    await question.getByRole('button', { name: 'Allow once' }).click();
    run.asks('rm -r build');
    await question.getByText('rm -r build').waitFor();
    await question.getByRole('button', { name: 'Deny' }).click();
    run.asks('ls');
    await question.getByRole('button', { name: 'Allow commands for this run' }).click();
    await expect.poll(() => backend.wasTold('permission:decision')).toEqual([
      { requestId: 'ask npm test', approved: true, always: false }, { requestId: 'ask rm -r build', approved: false, always: false }, { requestId: 'ask ls', approved: true, always: true },
    ]);
    expect(await question.count()).toBe(0);
  }, 30_000);

  it('asks in the corner where the chat is not on screen, and leads there', async () => {
    const w = await open();
    await w.getByRole('button', { name: 'Insights', exact: true }).click();
    backend.run('fix').asks('npm test');
    const corner = w.locator('.cx-corner');
    await corner.getByText('Fix session refresh is waiting').waitFor();
    // Over what covers a chat, too.
    await w.keyboard.press('Control+k');
    await w.getByPlaceholder(/Search your chats/).waitFor();
    expect(await corner.getByRole('button', { name: 'Allow once' }).isVisible()).toBe(true);
    // It leads to the chat with nothing left over it.
    await corner.getByRole('button', { name: /is waiting/ }).click();
    expect(await w.getByPlaceholder(/Search your chats/).count()).toBe(0);
    await w.locator('.cx-ask').getByRole('alertdialog', { name: 'Allow shell?' }).waitFor();
    expect(await corner.count()).toBe(0);
    await w.getByRole('button', { name: 'Allow once' }).click();
    await expect.poll(() => backend.wasTold('permission:decision').length).toBe(1);
  }, 30_000);

  it('asks in the corner, too, while the agents have the whole window', async () => {
    const w = await open();
    await openChat(w);
    await send(w, 'Run the tests');
    backend.run('fix').team();
    await w.getByRole('button', { name: 'Over the whole window' }).click();
    expect(await box(w).count()).toBe(0);
    backend.run('fix').asks('npm test');
    await w.locator('.cx-corner').getByRole('button', { name: /is waiting/ }).click();
    await w.locator('.cx-ask').getByRole('button', { name: 'Allow once' }).click();
    await expect.poll(() => backend.wasTold('permission:decision').length).toBe(1);
  }, 30_000);

  it('asks in words, with the lines that would go and come', async () => {
    const w = await open();
    await openChat(w);
    await send(w, 'Fix it');
    backend.run('fix').edits();
    const question = w.getByRole('alertdialog');
    await question.getByText('Cascade wants to change src/auth/session.ts.').waitFor();
    expect((await question.locator('.cx-part').innerText()).split('\n').map((l) => l.trim()).filter(Boolean)).toEqual(['-', 'return refreshToken();', '+', 'pending ??= refreshToken();', '+', 'return pending;']);
    await question.getByRole('button', { name: 'Allow edits for this run' }).click();
    await expect.poll(() => backend.wasTold('permission:decision')).toEqual([{ requestId: 'edit', approved: true, always: true }]);
  }, 30_000);

  it('shows under the answer what became of the files, line by line, to be kept or undone', async () => {
    const w = await open();
    await openChat(w);
    await send(w, 'Fix it');
    backend.changed.set('fix', [...CHANGES]);
    const card = w.getByRole('region', { name: 'Changed files' });
    expect(await card.count()).toBe(0);
    backend.run('fix').ends('Done.');
    await card.getByText('3 files changed').waitFor();
    expect((await card.innerText()).replace(/\s+/g, ' ')).toBe('3 files changed +6 −1 src/auth/session.ts +4 −1 src/auth/session.test.ts new +2 −0 docs/flow.png changed Review changes');
    await card.getByRole('button', { name: 'Review changes' }).click();

    const beside = w.getByRole('complementary', { name: 'Changes' });
    const diff = beside.locator('.cx-diff');
    await diff.getByText('pending ??= refreshToken()').waitFor();
    // Each line with its number before and now.
    expect(await diff.locator('.is-removed').innerText()).toMatch(/^4\s*-\s*return refreshToken\(\);$/);
    expect(await diff.locator('.cx-part').nth(1).innerText()).toMatch(/^41\s*44\s*\/\/ The end\.$/);

    await beside.getByRole('option', { name: /flow\.png/ }).click();
    await beside.getByText('This file can’t be compared line by line. It can be undone all the same.').waitFor();
    await beside.getByRole('button', { name: 'Undo this file' }).click();
    expect(backend.wasTold('revert-file')).toEqual([]);
    await beside.getByRole('alertdialog').getByRole('button', { name: 'Undo' }).click();
    await expect.poll(() => beside.getByRole('option').count()).toBe(2);
    expect(backend.wasTold('revert-file')).toEqual([{ filePath: '/home/v/cascade/docs/flow.png', force: false }]);

    await beside.getByRole('option', { name: /session\.test\.ts/ }).click();
    await beside.getByRole('button', { name: 'Keep this file' }).click();
    await expect.poll(() => beside.getByRole('option').count()).toBe(1);
    await beside.getByRole('button', { name: 'Keep', exact: true }).click();
    await beside.getByText('Kept.').waitFor();
    expect(backend.wasTold('keep-changes')).toEqual([{ filePath: '/home/v/cascade/src/auth/session.test.ts' }, {}]);
    expect(await card.count()).toBe(0);
  }, 30_000);

  it('says that a file was changed by hand since, before that is undone too', async () => {
    const w = await open();
    backend.changed.set('fix', [{ ...CHANGES[0]!, edited: true }, CHANGES[1]!]);
    await openChat(w);
    await w.getByRole('region', { name: 'Changed files' }).getByRole('button', { name: /session\.ts/ }).click();
    const beside = w.getByRole('complementary', { name: 'Changes' });
    await beside.getByRole('button', { name: 'Undo this file' }).click();
    await beside.getByText('session.ts was changed since. Undoing it takes that away too.').waitFor();
    await beside.getByRole('button', { name: 'Cancel' }).click();
    await beside.getByRole('button', { name: 'Undo all' }).click();
    await beside.getByText('Put 2 files back as they were before?').waitFor();
    await beside.getByRole('alertdialog').getByRole('button', { name: 'Undo' }).click();
    await beside.getByText('2 files put back.').waitFor();
    expect([backend.wasTold('revert-file'), backend.wasTold('rollback')]).toEqual([[], [{}]]);
  }, 30_000);

  it('is up to date, too, when they were undone from the list of chats', async () => {
    const w = await open();
    backend.changed.set('fix', [...CHANGES]);
    await openChat(w);
    await w.getByRole('button', { name: 'Review changes' }).click();
    const beside = w.getByRole('complementary', { name: 'Changes' });
    expect(await beside.getByRole('option').count()).toBe(3);
    await w.getByRole('button', { name: 'More for Fix session refresh' }).click();
    await w.getByRole('menuitem', { name: 'Undo its file changes' }).click();
    await w.getByRole('button', { name: 'Undo changes' }).click();
    await w.getByRole('navigation').getByText('2 files put back.').waitFor();
    await expect.poll(() => beside.getByRole('option').count()).toBe(0);
    expect(await w.getByRole('region', { name: 'Changed files' }).count()).toBe(0);
  }, 30_000);

  it('goes on from a change: a word on it, in the message box', async () => {
    const w = await open();
    backend.changed.set('fix', [...CHANGES]);
    await openChat(w);
    await w.getByRole('button', { name: 'Review changes' }).click();
    await w.getByRole('button', { name: 'Over the whole window' }).click();
    // The message box has the keyboard in that same moment, so that no letter typed after it is lost.
    expect(await w.getByRole('button', { name: 'Ask for changes' }).evaluate((button: HTMLElement) => { button.click(); return document.activeElement?.tagName; })).toBe('TEXTAREA');
    await w.keyboard.type('use a lock');
    expect(await box(w).inputValue()).toBe('In src/auth/session.ts: use a lock');
    await box(w).press('Enter');
    // Nothing is undone while it works on them; what there is to see are those at work.
    await w.getByRole('complementary', { name: 'Agents' }).waitFor();
    await w.getByRole('tab', { name: /Changes/ }).click();
    expect(await w.getByRole('button', { name: 'Undo all' }).isDisabled()).toBe(true);
  }, 30_000);

  it('can be asked for all of a long change before it is allowed', async () => {
    const w = await open();
    await openChat(w);
    await send(w, 'Rewrite it');
    backend.run('fix').asks('', { toolName: 'file_edit', input: { path: '/home/v/cascade/a.ts', old_string: 'old line\n'.repeat(260), new_string: 'the new one' } });
    const question = w.getByRole('alertdialog');
    await question.getByText('old line').first().waitFor();
    expect(await question.getByText('the new one').count()).toBe(0);
    await question.getByRole('button', { name: 'Show the other 61 lines' }).click();
    await question.getByText('the new one').waitFor();
    expect(await question.locator('.is-removed').count()).toBe(260);
    await question.getByRole('button', { name: 'Allow once' }).click();
    expect(backend.wasTold('permission:decision')).toMatchObject([{ approved: true, always: false }]);
  }, 30_000);

  it('has the files of the editor open again after the changes were looked at from there', async () => {
    const w = await open();
    backend.changed.set('fix', [CHANGES[0]!]);
    await openChat(w);
    const code = () => w.getByRole('navigation').getByRole('button', { name: 'Code' }).click();
    await code();
    await w.getByText('b.ts', { exact: true }).click();
    const tab = w.locator('main').getByText('b.ts', { exact: true });
    await expect.poll(() => tab.count()).toBeGreaterThan(1); // in the list of files, and as the open one
    await w.getByTitle('Toggle chat panel').click();
    await w.getByRole('region', { name: 'Changed files' }).getByRole('button', { name: /session\.ts/ }).first().click();
    await w.getByRole('complementary', { name: 'Changes' }).waitFor();
    await code();
    await expect.poll(() => tab.count()).toBeGreaterThan(1);
  }, 30_000);

  it('says with a question what makes it one, and why auto mode asks about everything where it has to', async () => {
    const w = await open();
    await openChat(w);
    await send(w, 'Tidy up');
    backend.run('fix').asks('rm -rf dist', { risk: { level: 'risky', category: 'delete', reason: 'deletes dist' }, unrecorded: 'Git was not found on this computer' });
    const question = w.getByRole('alertdialog');
    await question.getByText('Why it asks: deletes dist.').waitFor();
    expect(await question.getByText('Auto mode asks').count()).toBe(0);
    await question.getByRole('button', { name: 'Allow once' }).click();
    backend.run('fix').asks('npm test', { risk: { level: 'recoverable', reason: 'runs the project' }, unrecorded: 'Git was not found on this computer' });
    await question.getByText('because Cascade could not record this folder first, to be able to undo it: Git was not found on this computer.').waitFor();
  }, 30_000);

  it('says that nobody can tell, where a file changed while a command was running', async () => {
    const w = await open();
    backend.changed.set('fix', [{ ...CHANGES[0]!, edited: true, unsure: true }]);
    await openChat(w);
    await w.getByRole('button', { name: 'Review changes' }).click();
    const beside = w.getByRole('complementary', { name: 'Changes' });
    await beside.getByRole('button', { name: 'Undo', exact: true }).click();
    await beside.getByText('session.ts changed while a command was running, by it or by you. Undoing it takes that away too.').waitFor();
    await beside.getByRole('alertdialog').getByRole('button', { name: 'Undo' }).click();
    await expect.poll(() => backend.wasTold('revert-file')).toMatchObject([{ filePath: CHANGES[0]!.filePath, force: true }]);
  }, 30_000);

  it('leads from the card beside the code to the changes, and says of a file why it can\'t be undone', async () => {
    const w = await open();
    backend.changed.set('fix', [CHANGES[0]!, { filePath: '/home/v/cascade/big.bin', added: 0, removed: 0, parts: [], noText: true, lost: true }, { filePath: '/home/v/cascade/link.ts', added: 0, removed: 0, parts: [], noText: true, moved: true }, { filePath: '/home/v/cascade/run.sh', added: 0, removed: 0, parts: [], mode: ['644', '755'] }]);
    await openChat(w);
    await w.getByRole('navigation').getByRole('button', { name: 'Code' }).click();
    await w.getByTitle('Toggle chat panel').click();
    await w.getByRole('region', { name: 'Changed files' }).getByRole('button', { name: /big\.bin/ }).click();
    const beside = w.getByRole('complementary', { name: 'Changes' });
    await beside.getByText('too large to keep as it was').waitFor();
    expect(await beside.getByRole('button', { name: 'Undo this file' }).count()).toBe(0);
    await beside.getByRole('option', { name: /link\.ts/ }).click();
    await beside.getByText('leads somewhere else now').waitFor();
    await beside.getByRole('option', { name: /run\.sh.*permissions/ }).click();
    await beside.getByText('644 before, 755 now').waitFor();
    // What can be is offered: two of the four.
    await beside.getByRole('button', { name: 'Undo all' }).click();
    await beside.getByText(/2 files/).first().waitFor();
  }, 30_000);

  it('lists a large team by its sections, and one of them as closely as in the graph', async () => {
    const w = await open();
    await openChat(w);
    await send(w, 'Get the release ready');
    const run = backend.run('fix');
    run.team();
    const beside = w.getByRole('complementary', { name: 'Agents' });
    await beside.locator('.react-flow__node').first().waitFor();
    run.largeTeam();
    const section = beside.getByRole('region', { name: 'Tests', exact: true });
    await section.waitFor();
    expect(await beside.locator('.react-flow').count()).toBe(0);
    expect(await section.getByRole('button').count()).toBe(4);
    await section.getByRole('button', { name: /^Do the work/ }).click();
    // With less room for them, they are scrolled through, not pressed together.
    expect(await section.evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0);
    await beside.getByRole('region', { name: 'Do the work (Tests)', exact: true }).getByText('What it wrote').waitFor();
    await beside.getByRole('button', { name: 'Show as a graph' }).click();
    await beside.locator('.react-flow__node').first().waitFor();
  }, 30_000);

  it('keeps a message half written, pictures and all, while something else has its place', async () => {
    const w = await open();
    await openChat(w);
    await box(w).fill('And check the ');
    const taken = backend.holdUploads();
    await w.locator('input[type="file"]').setInputFiles({ name: 'shot.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64') });
    await w.getByRole('button', { name: 'Agents', exact: true }).click();
    await w.getByRole('button', { name: 'Over the whole window' }).click();
    expect(await box(w).count()).toBe(0);
    taken();
    await w.getByRole('button', { name: 'Beside the chat' }).click();
    expect(await box(w).inputValue()).toBe('And check the ');
    await w.locator('.cx-files').getByText('shot.png').waitFor();
    await box(w).pressSequentially('login');
    await w.getByRole('navigation').getByRole('button', { name: 'Insights' }).click();
    await box(w).waitFor({ state: 'detached' });
    await w.getByRole('navigation').getByRole('button', { name: 'Fix session refresh', exact: true }).click();
    expect(await box(w).inputValue()).toBe('And check the login');
    await box(w).press('Enter');
    await expect.poll(() => backend.wasTold('cascade:run').at(-1)).toMatchObject({ prompt: 'And check the login', attachmentIds: ['pic'] });
    expect(await box(w).inputValue()).toBe('');
    expect(await w.locator('.cx-files').count()).toBe(0);
  }, 30_000);

  it('keeps the files in the editor while something else has its place, and no edit is lost without a question', async () => {
    const w = await open();
    const disk = (write?: [string, string]) => w.evaluate((to) => { const { disk } = window as unknown as { disk: Record<string, string> }; if (to) disk[to[0]] = to[1]; return disk; }, write);
    const [a, b] = ['/home/v/cascade/a.ts', '/home/v/cascade/b.ts'];
    const SLOW = { timeout: 8_000 }; // the editor is read in when it is first needed
    const outside: string[] = [];
    w.on('request', (r) => { if (!r.url().startsWith('http://localhost') && !/^(data|blob):/.test(r.url())) outside.push(r.url()); });
    const go = (name: string) => w.getByRole('navigation').getByRole('button', { name, exact: true }).click();
    const text = () => w.locator('.view-lines').innerText().then((t) => t.replace(/\u00a0/g, ' ').trim());
    const type = async (words: string) => { await w.locator('.view-lines').click(); await w.keyboard.press('Control+Home'); await w.keyboard.type(words); };
    await go('Code');
    await w.getByText('a.ts', { exact: true }).click();
    await expect.poll(text, SLOW).toBe('export const a = 1;');
    await type('// mine ');
    await go('Insights');
    await go('Code');
    await w.getByRole('tab', { name: 'a.ts, not saved' }).waitFor();
    await expect.poll(text, SLOW).toBe('// mine export const a = 1;');

    // A run writes the same file: it is neither shown over the edits nor written over by them.
    await disk([a!, 'export const a = 3;\n']);
    await w.locator('.view-lines').click();
    await w.keyboard.press('Control+s');
    await w.getByRole('alert').getByText('a.ts was changed by something else while you were editing it.').waitFor();
    expect((await disk())[a!]).toBe('export const a = 3;\n');
    await w.getByRole('button', { name: 'Take that version' }).click();
    await expect.poll(text, SLOW).toBe('export const a = 3;');

    // A tab is not closed over edits, either.
    await type('// more ');
    await w.getByRole('button', { name: 'Close a.ts' }).click();
    await w.getByRole('alertdialog').getByRole('button', { name: 'Save' }).click();
    await expect.poll(() => w.getByRole('tab').count()).toBe(0);
    expect((await disk())[a!]).toBe('// more export const a = 3;\n');

    // One without edits shows what a run made of it.
    await w.locator('main').getByText('b.ts', { exact: true }).click();
    await expect.poll(text, SLOW).toBe('export const b = 2;');
    await go('Insights');
    await disk([b!, 'export const b = 4;\n']);
    await go('Code');
    await expect.poll(text, SLOW).toBe('export const b = 4;');
    expect(outside).toEqual([]);
  }, 45_000);

  it('keeps what is written, and a picture on its way, with the chat it is for', async () => {
    const w = await open();
    await openChat(w);
    await box(w).fill('For the refresh');
    const taken = backend.holdUploads();
    await w.locator('input[type="file"]').setInputFiles({ name: 'shot.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64') });
    await w.getByText('Adding…').waitFor();
    await w.getByRole('navigation').getByRole('button', { name: 'Insights' }).click();
    await openChat(w, 'Write release notes');
    expect(await box(w).inputValue()).toBe('');
    await box(w).fill('For the notes');
    taken();
    await w.waitForTimeout(150);
    expect(await w.locator('.cx-files').count()).toBe(0);
    await openChat(w);
    expect(await box(w).inputValue()).toBe('For the refresh');
    await w.locator('.cx-files').getByText('shot.png').waitFor();
    // What was typed before a first message goes along to another project.
    await w.getByRole('navigation').getByRole('button', { name: 'New chat', exact: true }).click();
    await box(w).fill('Something new');
    await w.getByRole('button', { name: 'New chat in audio' }).click();
    await w.getByRole('heading', { name: 'What are we building in audio?' }).waitFor();
    expect(await box(w).inputValue()).toBe('Something new');
  }, 30_000);

  it('leaves the questions of a chat alone when the run of another one ends, and its costs', async () => {
    const w = await open();
    await openChat(w, 'Write release notes');
    await send(w, 'Write them');
    backend.run('docs').ends('Written.');
    const cost = w.locator('.run-cost');
    await cost.waitFor();
    await openChat(w);
    expect(await cost.count()).toBe(0); // nothing was run here yet
    backend.forget();
    await send(w, 'Build it');
    backend.run('fix').asks('npm test');
    backend.run('fix').plans();
    await w.getByRole('alertdialog', { name: 'Is this plan right?' }).waitFor();
    backend.run('docs').ends('Written once more.');
    backend.run('docs').fails('No network');
    await w.waitForTimeout(150);
    await w.getByRole('button', { name: 'Go ahead', exact: true }).click();
    await w.getByRole('alertdialog', { name: 'Allow shell?' }).getByRole('button', { name: 'Allow once' }).click();
    await expect.poll(() => backend.wasTold('permission:decision').length).toBe(1);
    expect(await cost.count()).toBe(0);
  }, 30_000);

  it('keeps what was put into a question, wherever that is asked', async () => {
    const w = await open();
    await openChat(w);
    await send(w, 'Build it');
    backend.run('fix').plans();
    await w.locator('.cx-ask').getByRole('button', { name: 'Leave out: Web app' }).click();
    await w.locator('.cx-ask').getByRole('button', { name: 'Change it' }).click();
    await w.getByLabel('What should be different?').fill('Add a changelog');
    await w.getByRole('navigation').getByRole('button', { name: 'Insights' }).click();
    const corner = w.locator('.cx-corner');
    expect(await corner.getByLabel('What should be different?').inputValue()).toBe('Add a changelog');
    await corner.getByRole('button', { name: 'Back', exact: true }).click();
    await corner.getByRole('button', { name: /is waiting/ }).click();
    await w.locator('.cx-ask').getByRole('button', { name: 'Go ahead with 2 of 3' }).click();
    await expect.poll(() => backend.wasTold('plan:decision').length).toBe(1);
    expect(backend.wasTold('plan:decision')[0]).toMatchObject({ approved: true, editedPlan: { sections: [{ sectionTitle: 'Backend' }, { sectionTitle: 'Tests' }] } });
    // A plan made anew is another.
    backend.run('fix').plans();
    await w.locator('.cx-ask').getByRole('button', { name: 'Go ahead', exact: true }).click();

    backend.run('fix').stops();
    await w.locator('.cx-ask').getByRole('radio').first().click();
    await w.getByLabel('Notes for Backend').fill('Use port 8080');
    await w.keyboard.press('Control+k');
    const search = w.getByPlaceholder(/Search your chats/);
    await expect.poll(() => search.evaluate((el) => el === document.activeElement)).toBe(true);
    expect(await corner.getByLabel('Notes for Backend').inputValue()).toBe('Use port 8080');
    // The search is closed by Escape from anywhere, the notes in the corner too.
    await corner.getByLabel('Notes for Backend').click();
    await w.keyboard.press('Escape');
    await search.waitFor({ state: 'detached' });
    expect(await w.locator('.cx-ask').getByLabel('Notes for Backend').inputValue()).toBe('Use port 8080');
  }, 30_000);

  it('takes a key for one question alone, that of the chat on screen, where another waits in the corner', async () => {
    const w = await open();
    await openChat(w);
    backend.run('fix').stops();
    backend.run('docs').stops();
    await w.locator('.cx-corner').getByRole('alertdialog').waitFor();
    await w.locator('.cx-ask').getByRole('alertdialog').waitFor();
    await w.locator('.cx-crumbs').click();
    await w.keyboard.press('s');
    await w.keyboard.press('Enter');
    await expect.poll(() => backend.wasTold('escalation:decide')).toMatchObject([{ sessionId: 'fix', action: 'skip' }]);
    await w.locator('.cx-ask').getByRole('alertdialog').waitFor({ state: 'detached' });
    expect(await w.locator('.cx-corner').getByRole('radio', { checked: true }).count()).toBe(0);
    // Once it is the only one, the keys are its own.
    await w.keyboard.press('s');
    await w.keyboard.press('Enter');
    await expect.poll(() => backend.wasTold('escalation:decide').map((d) => d.sessionId)).toEqual(['fix', 'docs']);
  }, 30_000);

  it('sends nothing while another chat is still being opened, and then to that one', async () => {
    const w = await open({ slow: 200 });
    await openChat(w);
    const come = backend.holdChats();
    const side = w.getByRole('navigation');
    await side.getByRole('button', { name: 'audio', exact: true }).click();
    await side.getByRole('button', { name: 'Investigate audio clipping', exact: true }).click();
    const tryToSend = async () => { await box(w).fill('Go on'); await box(w).press('Enter'); await w.waitForTimeout(120); };
    await tryToSend(); // its folder is being opened
    await w.locator('.cx-crumbs').getByText('Investigate audio clipping').waitFor();
    await tryToSend(); // its messages are on their way
    expect(backend.wasTold('cascade:run')).toEqual([]);
    come();
    await expect.poll(async () => { await box(w).press('Enter'); return backend.wasTold('cascade:run').map((r) => [r.sessionId, r.prompt]); }).toEqual([['audio', 'Go on']]);
  }, 30_000);

  it('never sends to the chat before, where one can\'t be read', async () => {
    const w = await open();
    await openChat(w);
    backend.lose('docs');
    await w.getByRole('navigation').getByRole('button', { name: 'Write release notes', exact: true }).click();
    await w.getByText('This chat could not be loaded').waitFor();
    expect(await w.locator('[data-role="assistant"]').count()).toBe(0);
    await send(w, 'Still there?');
    expect(backend.wasTold('cascade:run')[0]).toMatchObject({ sessionId: 'docs' });
  }, 30_000);

  it('goes back to the folder of a chat picked in the search, after another was opened beside the code', async () => {
    const w = await open();
    await openChat(w);
    await w.getByRole('navigation').getByRole('button', { name: 'Code' }).click();
    await w.getByRole('button', { name: /open (a )?folder/i }).first().click();
    const folders = () => w.evaluate(() => (window as unknown as { calls: unknown[][] }).calls.map((c) => c[1]));
    await expect.poll(folders).toEqual(['/home/v/notes']);
    await w.keyboard.press('Control+k');
    const search = w.getByPlaceholder(/search/i);
    await search.fill('Write release notes');
    await search.press('Enter');
    await expect.poll(folders).toEqual(['/home/v/notes', '/home/v/cascade']);
  }, 30_000);

  it('shows a chat asked for from the code: beside it where it has a place there, else in the chat view', async () => {
    const w = await open();
    await openChat(w);
    const code = () => w.getByRole('navigation').getByRole('button', { name: 'Code' }).click();
    const find = async (what: string) => { await w.keyboard.press('Control+k'); const search = w.getByPlaceholder(/search/i); await search.fill(what); await search.press('Enter'); };
    await code();
    await w.getByRole('navigation').getByRole('button', { name: 'New chat', exact: true }).click();
    await w.getByRole('heading', { name: 'What are we building in cascade?' }).waitFor();
    await code();
    await find('Write release notes');
    await w.locator('.cx-crumbs strong', { hasText: 'Write release notes' }).waitFor();
    // With the chat beside the code, both stay.
    await code();
    await w.getByTitle('Toggle chat panel').click();
    await find('Fix session refresh');
    await expect.poll(() => w.getByRole('combobox', { name: 'Chat' }).inputValue()).toBe('fix');
    await box(w).waitFor();
    // From the sidebar, a new one and another one are shown in the chat view: beside the code, an empty chat looks as if nothing had happened.
    await w.getByRole('navigation').getByRole('button', { name: 'New chat', exact: true }).click();
    await w.getByRole('heading', { name: 'What are we building in cascade?' }).waitFor();
    // It can be written in at once, also where it was asked for once more.
    await w.getByRole('navigation').getByRole('button', { name: 'New chat', exact: true }).click();
    await expect.poll(() => box(w).evaluate((e) => e === document.activeElement)).toBe(true);
    await code();
    await w.getByRole('navigation').getByRole('button', { name: 'Write release notes', exact: true }).click();
    await w.locator('.cx-crumbs strong', { hasText: 'Write release notes' }).waitFor();
  }, 30_000);

  it('keeps the sidebar beside the code as the person left it, and makes room only in a small window', async () => {
    const w = await open();
    const side = w.getByRole('navigation', { name: 'Cascade' });
    const wide = async () => (await side.boundingBox())!.width;
    const code = () => side.getByRole('button', { name: 'Code' }).click();
    await code();
    await w.getByTitle('Toggle chat panel').click();
    expect(await wide()).toBe(256);
    await w.getByRole('button', { name: 'Hide the sidebar' }).click();
    expect(await wide()).toBe(52);
    await w.getByRole('button', { name: 'Show the sidebar' }).click();
    await w.setViewportSize({ width: 1000, height: 700 });
    await expect.poll(wide).toBe(52);
    await w.getByTitle('Toggle chat panel').click();
    await expect.poll(wide).toBe(256);
  }, 30_000);

  it('says as a run begins what it could not record, and not again with the next one', async () => {
    const w = await open();
    await openChat(w);
    await send(w, 'Build it');
    backend.unrecorded('fix', ['data/shop.db', 'vendor/'], 4);
    const card = w.getByRole('status').filter({ hasText: 'Some changes can’t be undone here' });
    await card.waitFor();
    expect(await card.innerText()).toMatch(/could not read data\/shop\.db, vendor\/ and 2 more before it began\. .* A build or a test run goes ahead/);
    backend.run('fix').ends('Built.');
    await w.getByText('Built.').waitFor();
    expect(await card.count()).toBe(1);
    // Of another chat it says nothing.
    await openChat(w, 'Write release notes');
    expect(await card.count()).toBe(0);
    await openChat(w);
    await send(w, 'Once more');
    expect(await card.count()).toBe(0);
    // A window that only looks on has it for as long as it holds: until another run begins, whichever window that was.
    backend.unrecorded('fix', ['data/shop.db'], 1);
    await card.waitFor();
    backend.unrecorded('fix', [], 0);
    await expect.poll(() => card.count()).toBe(0);
  }, 30_000);

  it('confirms Complete Autonomous for the open folder once and keeps Stop visible', async () => {
    const w = await open();
    await openChat(w);
    await box(w).fill('Run the test suite');
    const review = async () => {
      await w.getByRole('button', { name: 'Options' }).click();
      await w.getByRole('button', { name: /Complete Autonomous/ }).click();
      await w.getByText('Run the test suite', { exact: true }).last().waitFor();
      await w.getByRole('dialog', { name: 'Options' }).getByText('/home/v/cascade').waitFor();
    };
    await review();
    await w.getByRole('button', { name: 'Cancel', exact: true }).click();
    expect(backend.wasTold('cascade:run')).toEqual([]);
    await review();
    await w.getByRole('button', { name: 'Run without prompts' }).click();
    await expect.poll(() => backend.wasTold('cascade:run')).toMatchObject([{ prompt: 'Run the test suite', completeIn: 'folder:/home/v/cascade' }]);
    await w.getByText(/Running without prompts/).waitFor();
    await w.locator('.cx-box').getByRole('button', { name: 'Stop', exact: true }).click();
    await expect.poll(() => backend.wasTold('session:halt')).toEqual([{ sessionId: 'fix' }]);
    backend.run('fix').ends('Done');
    await w.getByText(/Running without prompts/).waitFor({ state: 'hidden' });
    await send(w, 'A normal task');
    await expect.poll(() => backend.wasTold('cascade:run').length).toBe(2);
    expect(backend.wasTold('cascade:run')[1]).not.toHaveProperty('completeIn');
  }, 30_000);

  it('works in the Python sandbox where that is chosen, says that it starts, and has its files to be saved', async () => {
    const w = await open({ python: true });
    await openChat(w);
    await w.getByRole('button', { name: 'Works in: This computer' }).click();
    await w.getByRole('dialog', { name: 'Where it works' }).getByRole('button', { name: /^Python sandbox/ }).click();
    await send(w, 'Add them up');
    expect(backend.wasTold('cascade:run')).toMatchObject([{ prompt: 'Add them up', sandbox: 'python' }]);
    const call = backend.opensSandbox('fix');
    await w.getByText('Starting the Python sandbox').waitFor();
    await expect.poll(() => backend.wasTold('sandbox:frame').map((f) => JSON.parse(f['frame'] as string))).toMatchObject([{ t: 'ready', label: 'Python sandbox in the Cascade app' }]);
    expect(await w.getByText('Starting the Python sandbox').count()).toBe(0);
    call('shell', { command: 'ls' });
    await expect.poll(() => JSON.parse(backend.wasTold('sandbox:frame').at(-1)!['frame'] as string)).toMatchObject({ t: 'result', ok: true, output: 'ran {"command":"ls"}' });
    backend.run('fix').ends('It is 1234, in `out/sum.csv`.', {}, false);
    const files = w.getByRole('region', { name: 'Files in the Python sandbox' });
    const [saved] = await Promise.all([w.waitForEvent('download'), files.getByRole('button', { name: 'Save out/sum.csv' }).click()]);
    expect([saved.suggestedFilename(), fs.readFileSync(await saved.path(), 'utf8')]).toEqual(['sum.csv', 'total\n1234\n']);
    // They are the files of that chat, and no other one's.
    await openChat(w, 'Write release notes');
    expect(await files.count()).toBe(0);
    // Back on this computer, nothing is said of a sandbox.
    await w.getByRole('button', { name: 'Works in: Python sandbox' }).click();
    await w.getByRole('dialog', { name: 'Where it works' }).getByRole('button', { name: /^This computer/ }).click();
    backend.forget();
    await send(w, 'And now here');
    expect(backend.wasTold('cascade:run')[0]).not.toHaveProperty('sandbox');
  }, 30_000);

  it('looks at files in one tab, and keeps those that are asked for twice', async () => {
    const w = await open();
    await w.evaluate(() => { Object.assign((window as unknown as { disk: Record<string, string> }).disk, { '/home/v/cascade/c.ts': 'export const c = 3;\n', '/home/v/cascade/d.ts': 'export const d = 4;\n' }); });
    await w.getByRole('navigation').getByRole('button', { name: 'Code' }).click();
    const file = (name: string) => w.locator('.cx-file', { hasText: name });
    /** The tabs, those only looked at in brackets, and which one is shown. */
    const tabs = () => w.getByRole('tab').evaluateAll((all) => all.map((t) => {
      const name = t.textContent!.trim();
      return `${t.getAttribute('aria-selected') === 'true' ? '>' : ''}${getComputedStyle(t).fontStyle === 'italic' ? `(${name})` : name}`;
    }).join(' '));
    await file('a.ts').click();
    await expect.poll(tabs).toBe('>(a.ts)');
    await file('b.ts').click();
    await expect.poll(tabs).toBe('>(b.ts)');
    await file('b.ts').dblclick();
    await expect.poll(tabs).toBe('>b.ts');
    await file('a.ts').click();
    await expect.poll(tabs).toBe('b.ts >(a.ts)');
    await file('c.ts').click();
    await expect.poll(tabs).toBe('b.ts >(c.ts)');
    // By its tab, too.
    await w.getByRole('tab', { name: 'c.ts' }).dblclick();
    await file('d.ts').click();
    await expect.poll(tabs).toBe('b.ts c.ts >(d.ts)');
    // One that is typed in stays as well.
    await w.locator('.monaco-editor').first().click();
    await w.keyboard.type('x');
    await expect.poll(tabs).toBe('b.ts c.ts >d.ts');
    await file('a.ts').click();
    await expect.poll(tabs).toBe('b.ts c.ts d.ts >(a.ts)');
    // One that is open is only shown.
    await file('b.ts').click();
    await expect.poll(tabs).toBe('>b.ts c.ts d.ts (a.ts)');
    // The others go, but not over what was typed.
    await w.getByRole('tab', { name: 'b.ts' }).click({ button: 'right' });
    await w.getByRole('menuitem', { name: 'Close the others' }).click();
    await expect.poll(tabs).toBe('>b.ts d.ts');
  }, 40_000);

  it('opens a chat file link in Code without navigating the desktop window', async () => {
    const w = await open();
    await openChat(w);
    await send(w, 'Point me to the source');
    const run = backend.run('fix');
    const answer = 'See [the source](./a.ts#L1), [the docs](https://example.com/docs) or [write](mailto:team@example.org).';
    run.says(answer);
    const source = w.getByRole('link', { name: 'the source' });
    await source.waitFor();
    run.ends(answer);
    expect(await w.getByRole('link', { name: 'the docs' }).getAttribute('href')).toBe('https://example.com/docs');
    expect(await w.getByRole('link', { name: 'write', exact: true }).getAttribute('href')).toBe('mailto:team@example.org');
    const url = w.url();
    await source.click();
    expect(w.url()).toBe(url);
    await w.getByRole('tab', { name: 'a.ts' }).waitFor();
    await w.locator('.monaco-editor').first().waitFor();
  }, 30_000);

  it('keeps chat file links that cannot be opened from reloading the chat or losing the draft', async () => {
    const w = await open();
    await openChat(w);
    await send(w, 'Give me download links');
    backend.run('fix').ends('[Sandbox](sandbox:/mnt/data/output.csv) [Missing](gone.ts) [Bad](javascript:alert) [Drive](C:/src/demo.ts) [Local](file:///tmp/missing.txt)');
    const calls = () => w.evaluate(() => (window as unknown as { calls: string[][] }).calls.filter(([name]) => name === 'chatFile').map(([, path]) => path));
    await w.getByRole('link', { name: 'Missing' }).waitFor();
    expect(await calls()).toEqual([]);
    await box(w).fill('Keep writing');
    for (const name of ['Sandbox', 'Missing', 'Bad', 'Drive', 'Local']) {
      await w.getByRole('link', { name, exact: true }).press('Enter');
      expect(await box(w).inputValue({ timeout: 2000 })).toBe('Keep writing');
    }
    await expect.poll(calls).toEqual(['gone.ts', 'C:/src/demo.ts', 'file:///tmp/missing.txt']);
    await expect.poll(() => w.getByRole('status').filter({ hasText: 'open this file' }).count()).toBe(5);
  }, 30_000);

  it('stays in chat if the target of a chat file link disappears before Code can read it', async () => {
    const w = await open();
    await openChat(w);
    await send(w, 'Show the source');
    backend.run('fix').ends('[Source](file:///home/v/cascade/a.ts)');
    await w.evaluate(() => {
      window.cascade!.fs.fileInfo = async () => { throw new Error('ENOENT'); };
    });
    await w.getByRole('link', { name: 'Source', exact: true }).click();
    await expect.poll(() => w.getByRole('status').filter({ hasText: 'open this file' }).count()).toBe(1);
    expect(await box(w).isVisible()).toBe(true);
  }, 30_000);

  it('shows a Markdown file as the page it makes, with the pictures and files beside it, and its text when asked', async () => {
    const w = await open();
    await w.evaluate(() => { Object.assign((window as unknown as { disk: Record<string, string> }).disk, { '/home/v/cascade/README.md': [
      '---', 'title: for programs', '---', '<p align="center"><img src="docs/logo.png" alt="The logo"><script>window.ran = 1</script></p>', '', '# Getting started', '', 'See [the code](a.ts), [the web](https://example.com/x) or [below](#how-it-works).', '',
      '| One | Two |', '|---|---|', '| 1 | 2 |', '', '![tracked](https://elsewhere.example/p.png)', '', '## How it works', '', '<img src=x onerror="window.ran = 1">',
    ].join('\n') }); });
    await w.getByRole('navigation').getByRole('button', { name: 'Code' }).click();
    await w.locator('main').getByText('README.md', { exact: true }).click();
    await w.getByRole('heading', { name: 'Getting started' }).waitFor();
    expect([await w.locator('main table').count(), await w.getByText('for programs').count(), await w.getByRole('button', { name: 'Show picture' }).count()]).toEqual([1, 0, 1]);
    await w.getByRole('img', { name: 'The logo' }).waitFor();
    const calls = (name: string) => w.evaluate((n) => (window as unknown as { calls: unknown[][] }).calls.filter((c) => c[0] === n).map((c) => c[1]), name);
    expect(await calls('readPicture')).toContain('/home/v/cascade/docs/logo.png');
    expect(await w.evaluate(() => (window as unknown as { ran?: number }).ran)).toBeUndefined();
    await w.getByRole('link', { name: 'the web' }).click();
    expect(await calls('browser.openExternal')).toEqual(['https://example.com/x']);
    // Its text can be changed, and the page shows that.
    await w.getByRole('radio', { name: 'Text' }).click();
    await w.locator('.monaco-editor').first().click();
    await w.keyboard.press('Control+End');
    await w.keyboard.type('Written here.');
    await w.getByRole('radio', { name: 'Page' }).click();
    await w.getByText('Written here.').waitFor();
    await w.getByRole('link', { name: 'the code' }).click();
    await w.getByRole('tab', { name: 'a.ts', selected: true }).waitFor();
  }, 40_000);

  const SITE = {
    'site/index.html': '<!doctype html><title>Bakery</title><link rel="stylesheet" href="main.css"><h1>Bakery</h1><button onclick="this.textContent = \'Sold\'">Buy</button><a href="about.html">About</a><script>localStorage.x = 1; setTimeout(() => { throw new Error("no oven"); }, 10)</script>',
    'site/main.css': 'h1 { color: rgb(1, 2, 3) }', 'site/about.html': '<h1>About us</h1>',
  };
  /** What went wrong in the previewed page is its own affair, and nothing of the app's. */
  const forgive = (w: Window, what: string) => { w.problems = w.problems.filter((p) => p !== what); };
  const inside = (card: ReturnType<Window['getByRole']>) => card.frameLocator('iframe').frameLocator('iframe');

  it('shows the affected page for asset-only changes during a run and when reopening a chat', async () => {
    backend.hasSite({
      'index.html': '<h1>Other site</h1>', 'shop/index.html': '<link rel="stylesheet" href="main.css"><h1>Shop</h1>',
      'shop/main.css': 'h1 { color: red }', 'menu.html': '<h1>Menu</h1><script>fetch("menu.json")</script>',
      'menu.json': '[]', 'report.json': '{}', 'report.js': 'const x = 1;',
    });
    const w = await open();
    await openChat(w);
    await send(w, 'Update the shop styles');
    const run = backend.run('fix');
    run.assetsChanged(['shop/main.css']);
    const card = w.getByRole('region', { name: 'Website preview' });
    const heading = () => inside(card).locator('h1').innerText({ timeout: 5000 });
    expect(await heading()).toBe('Shop');
    const changed = (name: string) => [{ filePath: '/home/v/cascade/' + name, added: 1, removed: 1, parts: [] }];
    backend.changed.set('fix', changed('menu.json'));
    run.ends('Done');
    await openChat(w, 'Write release notes');
    await openChat(w);
    expect(await heading()).toBe('Menu');
    const reads = () => backend.wasTold('site:read').filter((m) => m.path === 'menu.html').length;
    const before = reads();
    backend.changed.set('docs', [...changed('report.json'), ...changed('report.js')]);
    await openChat(w, 'Write release notes');
    // Wait for dependency discovery to reach the last page before checking the result.
    await expect.poll(reads, { timeout: 5_000 }).toBeGreaterThan(before);
    expect(await card.count()).toBe(0);
  }, 30_000);

  it('reopens the page that used a deleted asset without selecting a deleted page or hidden dependency', async () => {
    backend.hasSite({
      'index.html': '<link rel="stylesheet" href=".private/theme.css"><script src="vendor/app.js"></script><script>fetch("attached/data.json")</script><h1>Other site</h1>',
      'shop/index.html': '<link rel="stylesheet" href="main.css"><h1>Shop</h1>',
    });
    const gone = (name: string) => ({ filePath: '/home/v/cascade/' + name, added: 0, removed: 1, gone: true, parts: [] });
    backend.changed.set('fix', ['removed.html', '.private/theme.css', 'vendor/app.js', 'attached/data.json', 'shop/main.css'].map(gone));
    const w = await open();
    await openChat(w);
    const card = w.getByRole('region', { name: 'Website preview' });
    expect(await inside(card).locator('h1').innerText({ timeout: 5000 })).toBe('Shop');
    expect(backend.wasTold('site:read').map((m) => m.path)).not.toContain('shop/main.css');

    const reads = () => backend.wasTold('site:read').filter((m) => m.path === 'shop/index.html').length;
    const before = reads();
    backend.changed.set('docs', ['removed.html', 'unrelated.js'].map(gone));
    await openChat(w, 'Write release notes');
    await expect.poll(reads, { timeout: 5000 }).toBeGreaterThan(before);
    expect(await card.count()).toBe(0);
  }, 30_000);

  it('follows a new page and edits in a running chat without the Changes pane', async () => {
    const w = await open();
    await openChat(w);
    await send(w, 'Make a page');
    const card = w.getByRole('region', { name: 'Website preview' });
    const run = backend.run('fix');
    for (const word of ['Blue', 'Pink']) {
      backend.hasSite({ 'site/index.html': '<h1>' + word + '</h1>' });
      run.siteChanged('site/index.html');
      await inside(card).getByRole('heading', { name: word }).waitFor();
    }
    await box(w).fill('Keep the photo.');
    await card.getByRole('button', { name: 'Change a part' }).click();
    await inside(card).locator('h1').click();
    await expect.poll(() => box(w).inputValue()).toBe('Keep the photo.\nIn site/index.html, change this part (h1, “Pink”): ');
    await box(w).press('Enter');
    await expect.poll(() => backend.wasTold('session:steer')).toMatchObject([{ sessionId: 'fix', message: expect.stringContaining('Pink') }]);
  }, 30_000);

  it('follows files in a sandbox opened after the run started', async () => {
    const w = await open({ python: true });
    await openChat(w);
    await w.getByRole('button', { name: 'Works in: This computer' }).click();
    await w.getByRole('dialog', { name: 'Where it works' }).getByRole('button', { name: /^Python sandbox/ }).click();
    await send(w, 'Make a page');
    const call = backend.opensSandbox('fix');
    await expect.poll(() => backend.wasTold('sandbox:frame').map((f) => JSON.parse(f['frame'] as string))).toMatchObject([{ t: 'ready' }]);
    const card = w.getByRole('region', { name: 'Website preview' });
    for (const word of ['Blue', 'Pink']) {
      call('file_write', { path: 'index.html', content: '<h1>' + word + '</h1>' });
      await inside(card).getByRole('heading', { name: word }).waitFor();
    }
  }, 30_000);

  it('shows the website that a chat built in the folder, live, and puts a part of it or its errors into the message', async () => {
    backend.hasSite(SITE);
    backend.changed.set('fix', [{ filePath: '/home/v/cascade/site/index.html', added: 9, removed: 0, made: true, parts: [] }]);
    const w = await open();
    await openChat(w);
    const card = w.getByRole('region', { name: 'Website preview' });
    const heading = inside(card).locator('h1');
    await heading.waitFor();
    await expect.poll(() => heading.evaluate((h) => getComputedStyle(h).color)).toBe('rgb(1, 2, 3)');
    await inside(card).getByRole('button', { name: 'Buy' }).click();
    await inside(card).getByRole('button', { name: 'Sold' }).waitFor();
    await card.getByRole('button', { name: 'Change a part' }).click();
    await heading.click();
    await expect.poll(() => box(w).inputValue()).toBe('In site/index.html, change this part (h1, “Bakery”): ');
    await box(w).fill('');
    await card.getByText('Something in the page went wrong').click();
    await card.getByRole('button', { name: 'Ask to fix it' }).click();
    await expect.poll(() => box(w).inputValue()).toContain('Error: no oven');
    forgive(w, 'no oven');
    // The longer message shrinks the thread. Let it finish scrolling before clicking inside its moving frame.
    await w.waitForFunction(() => {
      const thread = document.querySelector('.cx-thread')!;
      return thread.scrollHeight - thread.clientHeight - thread.scrollTop <= 1;
    });
    await inside(card).getByRole('link', { name: 'About' }).click();
    await card.getByTitle('Preview of site/about.html').waitFor();
    await inside(card).getByRole('heading', { name: 'About us' }).waitFor();
    await card.getByRole('button', { name: 'Larger' }).click();
    const back = card.getByRole('button', { name: 'Back to the chat' });
    await back.waitFor();
    const title = (await w.locator('.cx-title').boundingBox())!;
    const top = title.y + title.height;
    // The native buttons sit over the title strip, even above a fixed-position preview.
    expect((await back.boundingBox())!.y).toBeGreaterThanOrEqual(top);
    expect(await card.boundingBox()).toEqual({ x: 0, y: top, width: 1440, height: 900 - top });
    if (process.env.CAPTURE_DIR) await w.screenshot({ path: path.join(process.env.CAPTURE_DIR, 'app-site-large.png') });
    await back.click();
    await card.getByRole('button', { name: 'Larger' }).click();
    await w.keyboard.press('Escape');
    await card.getByRole('button', { name: 'Larger' }).waitFor();
    if (process.env.CAPTURE_DIR) { await card.scrollIntoViewIfNeeded(); await w.waitForTimeout(300); await w.screenshot({ path: path.join(process.env.CAPTURE_DIR, 'app-site.png') }); }
    // It is this chat's: another one, which changed nothing, shows none.
    await openChat(w, 'Write release notes');
    expect(await card.count()).toBe(0);
  }, 40_000);

  const previewInCode = async (file: string, saved: string, draft?: string) => {
    const w = await open();
    const name = path.basename(file);
    await w.evaluate(({ file, saved }) => { (window as unknown as { disk: Record<string, string> }).disk[file] = saved; }, { file, saved });
    await w.getByRole('navigation').getByRole('button', { name: 'Code' }).click();
    await w.locator('.cx-file', { hasText: name }).click();
    if (draft !== undefined) {
      await w.locator('.monaco-editor').first().click();
      await w.keyboard.press('Control+a');
      await w.keyboard.insertText(draft);
      await w.getByRole('tab', { name: `${name}, not saved` }).waitFor();
    }
    await w.getByRole('radio', { name: 'Page' }).click();
    return w;
  };

  it('previews the active HTML edits in Code without saving them', async () => {
    const saved = '<h1>Saved</h1>';
    backend.hasSite({ 'site/story.html': saved, 'site/story.css': 'h1 { color: rgb(1, 2, 3) }' });
    const w = await previewInCode('/home/v/cascade/site/story.html', saved, '<link rel="stylesheet" href="story.css"><h1>Edited here</h1>');
    const card = w.getByRole('region', { name: 'Website preview' });
    const heading = inside(card).locator('h1');
    expect(await heading.innerText()).toBe('Edited here');
    expect(await heading.evaluate((h) => getComputedStyle(h).color)).toBe('rgb(1, 2, 3)');
    expect(backend.wasTold('site:read')).toContainEqual({ folder: '/home/v/cascade', path: 'site/story.html' });
    expect(await w.evaluate(() => (window as unknown as { disk: Record<string, string> }).disk['/home/v/cascade/site/story.html'])).toBe(saved);
    await card.getByRole('button', { name: 'Change a part' }).click();
    await heading.click();
    await expect.poll(() => box(w).inputValue()).toBe('In site/story.html, change this part (h1, “Edited here”): ');
  }, 40_000);

  it('does not show a draft from another folder differing only in case', async () => {
    backend.hasSite({ 'story.html': '<h1>Here</h1>' });
    const w = await previewInCode('/home/v/Cascade/story.html', '<h1>Elsewhere</h1>', '<h1>Private draft</h1>');
    const card = w.getByRole('region', { name: 'Website preview' });
    await card.or(w.getByRole('alert')).first().waitFor();
    expect(await card.count()).toBe(0);
    expect(backend.wasTold('site:read')).toEqual([]);
  }, 40_000);

  it('does not substitute the first site page when Code opens an excluded HTML file', async () => {
    backend.hasSite({ 'index.html': '<h1>Another page</h1>' });
    const w = await previewInCode('/home/v/cascade/vendor/example.html', '<h1>Excluded</h1>');
    const card = w.getByRole('region', { name: 'Website preview' });
    const warning = w.getByRole('alert').filter({ hasText: 'vendor/example.html' });
    await card.or(warning).first().waitFor();
    expect(await card.count()).toBe(0);
    expect(await warning.isVisible()).toBe(true);
    expect(backend.wasTold('site:read')).toEqual([]);
  }, 40_000);

  for (const view of ['chat', 'Code']) it(`uses the ${view} preview’s allowed host and saved state for a look in that chat and folder only`, async () => {
    const folder = '/home/v/cascade';
    const shop = `<h1>Cart</h1>
      <button onclick="localStorage.item='apple'; this.textContent='Added'">Add</button>
      <script src="https://shop.test/widget.js"></script>
      <script>console.error('Cart item', localStorage.item || 'empty')</script>`;
    backend.hasSite({ 'shop.html': shop });
    if (view === 'chat') {
      for (const id of ['fix', 'docs']) backend.changed.set(id, [{ filePath: folder + '/shop.html', added: 4, removed: 0, made: true, parts: [] }]);
    }
    const w = await open();
    let requests = 0;
    await w.route('https://shop.test/widget.js', (route) => {
      requests++;
      return route.fulfill({ contentType: 'application/javascript', body: 'document.querySelector("h1").textContent="Cart ready"' });
    });
    await openChat(w);
    if (view === 'Code') {
      await w.evaluate((shop) => { (window as unknown as { disk: Record<string, string> }).disk['/home/v/cascade/shop.html'] = shop; }, shop);
      await w.getByRole('navigation').getByRole('button', { name: 'Code' }).click();
      await w.getByTitle('Toggle chat panel').click();
      await w.locator('.cx-file', { hasText: 'shop.html' }).click();
      await w.getByRole('radio', { name: 'Page' }).click();
    }
    const card = w.getByRole('region', { name: 'Website preview' });
    await card.getByRole('button', { name: 'Allow', exact: true }).click();
    await inside(card).getByRole('heading', { name: 'Cart ready' }).waitFor();
    await inside(card).getByRole('button', { name: 'Add' }).click();
    await inside(card).getByRole('button', { name: 'Added' }).waitFor();
    expect(requests).toBe(1);

    const notes = async (look: string, options: { folder?: string; sessionId?: string; press?: boolean } = {}) => {
      backend.looksAt({ look, folder, sessionId: 'fix', path: 'shop.html', ...options });
      const reply = () => backend.wasTold('site:looked').find((m) => m.look === look);
      await expect.poll(() => reply()?.ok, { timeout: 15_000 }).toBe(true);
      // Folder identity is for the preview state. Only the look authorizes file access.
      if (view === 'Code' || look === 'switched') {
        // The visible preview can refresh at the same time as a look during a chat switch.
        expect(backend.wasTold('site:files').filter((m) => m.look === look)).toEqual([{ look }]);
        expect(backend.wasTold('site:read').filter((m) => m.look === look)).toEqual([{ look, path: 'shop.html' }]);
      } else {
        expect(backend.wasTold('site:files').at(-1)).toEqual({ look });
        expect(backend.wasTold('site:read').at(-1)).toEqual({ look, path: 'shop.html' });
      }
      return (JSON.parse(reply()!.output as string) as { notes: string }).notes;
    };
    for (const other of [await notes('project', { folder: '/home/v/audio' }), await notes('chat', { sessionId: 'docs' })]) {
      expect(other).toContain('Cart item empty');
      expect(other).toContain('shop.test');
    }
    expect(await notes('repair', { press: true })).toContain('shop.test');
    expect(requests).toBe(1);
    const same = await notes('view');
    expect(same).toContain('Cart item apple');
    expect(same).not.toContain('shop.test');
    expect(requests).toBe(2);

    // The editor stays open on the same saved page when the chat beside it changes.
    if (view === 'Code') {
      const release = backend.holdChats();
      try {
        await Promise.all([
          w.waitForRequest((r) => new URL(r.url()).pathname === '/api/sessions/docs'),
          w.getByRole('combobox', { name: 'Chat' }).selectOption('docs'),
        ]);
        // A late look from the previous chat must already have lost access.
        const pending = await notes('pending');
        expect(pending).toContain('Cart item empty');
        expect(pending).toContain('shop.test');
      } finally { release(); }
    } else await openChat(w, 'Write release notes');
    await expect.poll(() => backend.wasTold('join:session')).toContainEqual({ sessionId: 'docs' });
    await inside(card).getByRole('heading', { name: /Cart/ }).waitFor();
    const switched = await notes('switched', { sessionId: 'docs' });
    expect(switched).toContain('Cart item empty');
    expect(switched).toContain('shop.test');
    expect(requests).toBe(2);
    await card.getByRole('button', { name: 'Allow', exact: true }).waitFor();
  }, 45_000);

  it('keeps an approved host offline when a look starts or becomes local-only', async () => {
    const folder = '/home/v/cascade';
    backend.hasSite({
      'shop.html': '<h1>Shop</h1><script src="prices.js"></script><script src="https://shop.test/widget.js"></script>',
      'prices.js': 'window.price = 42',
    });
    backend.changed.set('fix', [{ filePath: folder + '/shop.html', added: 1, removed: 0, made: true, parts: [] }]);
    const w = await open();
    let requests = 0;
    await w.route('https://shop.test/widget.js', (route) => {
      requests++;
      return route.fulfill({ contentType: 'application/javascript', body: 'document.querySelector("h1").textContent = "Price " + window.price' });
    });
    await openChat(w);
    const card = w.getByRole('region', { name: 'Website preview' });
    await card.getByRole('button', { name: 'Allow', exact: true }).click();
    await inside(card).getByRole('heading', { name: 'Price 42' }).waitFor();
    expect(requests).toBe(1);

    backend.offline.set('local', () => ({ ok: true, value: true }));
    // This worker becomes local-only when it reads a dependency, after reading the HTML.
    backend.offline.set('late', () => ({ ok: true, value: backend.wasTold('site:read').some((m) => m.look === 'late' && m.path === 'prices.js') }));
    backend.offline.set('failed', () => ({ ok: false, error: 'look expired' }));
    backend.offline.set('missing', () => ({ ok: true }));
    const notes: string[] = [];
    for (const look of backend.offline.keys()) {
      backend.looksAt({ look, folder, sessionId: 'fix', path: 'shop.html' });
      const reply = () => backend.wasTold('site:looked').find((m) => m.look === look);
      await expect.poll(() => reply()?.ok, { timeout: 15_000 }).toBe(true);
      expect(backend.wasTold('site:read')).toContainEqual({ look, path: 'prices.js' });
      notes.push((JSON.parse(reply()!.output as string) as { notes: string }).notes);
    }
    expect(requests).toBe(1);
    expect(backend.wasTold('site:offline')).toEqual([...backend.offline.keys()].map((look) => ({ look })));
    for (const note of notes) expect(note).toContain('shop.test');
  }, 45_000);

  it('shows a web page in the Code view when asked, and looks at one for a run', async () => {
    backend.hasSite({ 'a.html': '<h1>From the folder</h1><script>throw new Error("broken")</script>' });
    const w = await open();
    await w.evaluate(() => { Object.assign((window as unknown as { disk: Record<string, string> }).disk, { '/home/v/cascade/a.html': '<h1>From the folder</h1>' }); });
    await w.getByRole('navigation').getByRole('button', { name: 'Code' }).click();
    await w.locator('main').getByText('a.html', { exact: true }).click();
    // Its text first: a file is opened here to be worked on.
    await w.locator('.monaco-editor').first().waitFor();
    await w.getByRole('radiogroup', { name: 'Show the web page as' }).getByRole('radio', { name: 'Page' }).click();
    await inside(w.getByRole('region', { name: 'Website preview' })).getByRole('heading', { name: 'From the folder' }).waitFor();
    if (process.env.CAPTURE_DIR) await w.screenshot({ path: path.join(process.env.CAPTURE_DIR, 'app-site-code.png') });
    backend.looksAt({ look: 'l1', path: 'a.html', width: 390 });
    await expect.poll(() => backend.wasTold('site:looked').length, { timeout: 15_000 }).toBe(1);
    const [said] = backend.wasTold('site:looked') as [{ look: string; ok: boolean; output: string }];
    const picture = JSON.parse(said.output) as { mime: string; width: number; notes: string };
    expect([said.look, said.ok, picture.mime, picture.width]).toEqual(['l1', true, 'image/jpeg', 390]);
    expect(picture.notes).toContain('Error: broken');
    // The files for it were read in the name of that look.
    expect(backend.wasTold('site:read')).toContainEqual({ path: 'a.html', look: 'l1' });
    backend.looksAt({ look: 'l2', path: 'none.html' });
    await expect.poll(() => backend.wasTold('site:looked').at(-1), { timeout: 5_000 }).toMatchObject({ look: 'l2', ok: false });
    forgive(w, 'broken');
  }, 40_000);

  it('has a menu of its own for the right button, by what is under it', async () => {
    const w = await open();
    await openChat(w);
    const side = w.getByRole('navigation', { name: 'Cascade' });
    const menu = w.getByRole('menu');
    const says = () => menu.getByRole('menuitem').allInnerTexts();
    await side.getByRole('button', { name: 'Write release notes', exact: true }).click({ button: 'right' });
    expect(await says()).toEqual(['Review changes', 'Undo its file changes', 'Export', 'Delete']);
    await w.keyboard.press('Escape');
    expect(await menu.count()).toBe(0);
    // In a field, the system does it there, and the field is typed in still.
    await box(w).fill('some words');
    await box(w).selectText();
    await box(w).click({ button: 'right' });
    expect(await says()).toEqual(expect.arrayContaining(['Paste', 'Select all']));
    await menu.getByRole('menuitem', { name: 'Paste' }).click();
    await expect.poll(() => w.evaluate(() => (window as unknown as { calls: unknown[][] }).calls.filter(([name]) => name === 'edit'))).toEqual([['edit', 'paste', 'Message Cascade']]);
    // In the corner of the window all of it can be seen.
    const { width, height } = w.viewportSize()!;
    await w.locator('.cx-title').click({ button: 'right', position: { x: width - 200, y: 10 } });
    expect(await says()).toEqual(['New chat', 'Search', 'Settings']);
    const at = (await menu.boundingBox())!;
    expect([at.x + at.width <= width, at.y + at.height <= height]).toEqual([true, true]);
    await menu.getByRole('menuitem', { name: 'New chat' }).click();
    await w.getByRole('heading', { name: 'What are we building in cascade?' }).waitFor();
  }, 30_000);

  it('deletes a project with its chats after a question, and never one that is being worked in', async () => {
    const w = await open();
    await openChat(w);
    const side = w.getByRole('navigation', { name: 'Cascade' });
    const remove = async (name: string) => {
      await side.getByRole('button', { name, exact: true }).click({ button: 'right' });
      await w.getByRole('menuitem', { name: 'Delete the project' }).click();
      await w.getByText(`Delete the project "${name}" and all its chats, those from the terminal too? The folder and its files stay on your computer.`).waitFor();
      await w.getByRole('button', { name: 'Delete', exact: true }).click();
    };
    backend.works('fix');
    await remove('cascade');
    await side.getByText('Cascade is at work in cascade. Stop that first.').waitFor();
    expect(backend.wasTold('DELETE project')).toEqual([]);
    backend.works('');
    // The one that is open: the app goes on in the other one.
    await remove('cascade');
    await expect.poll(() => side.getByRole('button', { name: 'cascade', exact: true }).count()).toBe(0);
    expect(backend.wasTold('DELETE project')).toEqual([{ folder: '/home/v/cascade', ids: ['fix', 'docs'] }]);
    await w.getByRole('heading', { name: 'What are we building in audio?' }).waitFor();
    // The last one: its chats go, and its folder is still the one that is open.
    await remove('audio');
    await side.getByText('audio is the folder that is open, so it stays listed').waitFor();
    expect(backend.wasTold('DELETE project').at(-1)).toEqual({ folder: '/home/v/audio', ids: ['audio'] });
  }, 30_000);

  it('searches Connections and signs in on this computer without passing a token to the window', async () => {
    const w = await open();
    await w.evaluate(() => {
      const f = window as unknown as { calls: unknown[]; cascade: Record<string, unknown> };
      f.cascade.connections = {
        status: async () => ({ login: null, ready: false, busy: false }),
        change: async (id: string, off: boolean) => {
          f.calls.push(['connection', id, !!off]);
          return { login: !off && id === 'huggingface' ? 'tester' : null, ready: !off && id === 'huggingface', busy: false, message: 'Done' };
        },
      };
      f.cascade.mcp = { list: async () => ({ servers: [] }) };
    });
    await w.getByRole('button', { name: 'Settings', exact: true }).click();
    const settings = w.getByRole('dialog', { name: 'Settings' });
    await settings.getByRole('button', { name: 'Connections', exact: true }).click();
    const search = settings.getByRole('searchbox', { name: 'Search connections' });
    await search.fill('google drive');
    await settings.getByRole('button', { name: 'Connect Google Drive' }).click();
    await search.fill('azure openai');
    await settings.getByRole('button', { name: 'Check Azure OpenAI access' }).click();
    await search.fill('gitlab');
    await settings.getByRole('button', { name: 'Connect GitLab' }).click();
    expect(await settings.getByText('Linear', { exact: true }).count()).toBe(0);
    await search.fill('hugging');
    await settings.getByRole('button', { name: 'Sign in with Hugging Face' }).click();
    await settings.getByText('@tester', { exact: false }).waitFor();
    await settings.getByRole('button', { name: 'Disconnect Hugging Face' }).click();
    await settings.getByRole('button', { name: 'Sign in with Hugging Face' }).waitFor();
    expect(await w.evaluate(() => (window as unknown as { calls: unknown[][] }).calls.filter(c => c[0] === 'connection')))
      .toEqual([['connection','google-drive-read',false], ['connection','azure-openai',false],
        ['connection','gitlab-read',false], ['connection','huggingface',false], ['connection','huggingface',true]]);
  });

  it('gives every section of the settings all the height there is', async () => {
    const w = await open();
    await w.getByRole('button', { name: 'Settings', exact: true }).click();
    const settings = w.getByRole('dialog', { name: 'Settings' });
    for (const name of await settings.getByRole('navigation').getByRole('button').allInnerTexts()) {
      await settings.getByRole('navigation').getByRole('button', { name: name.trim(), exact: true }).click();
      // Only the section as a whole scrolls: nothing in it is cut off at a height of its own.
      expect([name.trim(), await settings.locator('.cx-settings-body').evaluate((body) => [...body.querySelectorAll('div')].filter((e) => /auto|scroll/.test(getComputedStyle(e).overflowY)).length)]).toEqual([name.trim(), 0]);
      // Save stands only where something waits for it.
      expect([name.trim(), await settings.getByRole('button', { name: 'Save' }).count()]).toEqual([name.trim(), ['Providers', 'Models', 'Budget', 'Advanced'].includes(name.trim()) ? 1 : 0]);
    }
  }, 30_000);

  it('opens the account by a click on the name, and the documentation on the website', async () => {
    const w = await open({ user: { id: 'u', name: 'Ada Lovelace', email: 'ada@example.com', plan: 'pro' } });
    const side = w.getByRole('navigation', { name: 'Cascade' });
    await side.getByRole('button', { name: 'Account: Ada Lovelace' }).click();
    const settings = w.getByRole('dialog', { name: 'Settings' });
    await settings.getByRole('heading', { name: 'Account' }).waitFor();
    for (const text of ['ada@example.com', 'Open Cascade on the web', 'Continue a chat on another device']) await settings.getByText(text).waitFor();
    // The account's own server, which need not be ours.
    await settings.getByRole('button', { name: 'Open Cascade on the web' }).click();
    const opens = () => w.evaluate(() => (window as unknown as { calls: unknown[][] }).calls.filter(([name]) => name === 'browser.openExternal').map(([, url]) => url));
    expect(await opens()).toEqual(['https://cascade.example.org']);
    await settings.getByRole('button', { name: 'Sign out' }).click();
    await settings.getByText('Sign in to Cascade Cloud').waitFor();
    await settings.getByRole('button', { name: 'Close' }).click();
    await side.getByRole('button', { name: 'Account: Not signed in' }).waitFor();
    await side.getByRole('button', { name: 'Documentation' }).click();
    expect(await opens()).toEqual(['https://cascade.example.org', 'https://cascadeai.in/docs']);
    expect(await w.getByRole('button', { name: 'Help' }).count()).toBe(0);
  }, 30_000);

  it('shows the account also where another section of the settings is open, each time it is asked for', async () => {
    const w = await open({ user: { id: 'u', name: 'Ada', email: null } });
    await w.getByRole('button', { name: 'Settings', exact: true }).click();
    const settings = w.getByRole('dialog', { name: 'Settings' });
    for (const from of ['Budget', 'Data']) {
      await settings.getByRole('navigation').getByRole('button', { name: from }).click();
      await w.keyboard.press('Control+k');
      const search = w.getByPlaceholder(/search/i);
      await search.fill('Your account');
      await search.press('Enter');
      await settings.getByRole('heading', { name: 'Account' }).waitFor();
    }
  }, 30_000);

  it('saves and reloads the opt-in command summaries toggle in Advanced settings', async () => {
    const w = await open();
    await w.evaluate(() => {
      let advanced = {};
      const api = window.cascade!;
      const read = api.getSettings;
      api.getSettings = async () => ({ ...await read(), advanced });
      api.updateSettings = async (what) => {
        if (what.advanced) advanced = what.advanced;
        return { ok: true, advanced };
      };
    });
    const settings = w.getByRole('dialog', { name: 'Settings' });
    const toggle = settings.getByRole('checkbox', { name: 'Command summaries' });
    const show = async () => {
      await w.getByRole('button', { name: 'Settings', exact: true }).click();
      await settings.getByRole('navigation').getByRole('button', { name: 'Advanced', exact: true }).click();
    };
    await show();
    expect(await toggle.isChecked()).toBe(false);
    for (const enabled of [true, false]) {
      await toggle.setChecked(enabled);
      await settings.getByRole('button', { name: 'Save' }).click();
      await expect.poll(() => w.evaluate(async () => (await window.cascade!.getSettings()).advanced?.commandSummaries)).toBe(enabled);
      await w.keyboard.press('Escape');
      await show();
      await expect.poll(() => toggle.isChecked()).toBe(enabled);
    }
  }, 30_000);

  it('has the settings that were brought from the account in its forms, and does not save the old ones over them', async () => {
    const w = await open({ user: { id: 'u', name: 'Ada', email: null } });
    await w.getByRole('button', { name: 'Settings', exact: true }).click();
    const settings = w.getByRole('dialog', { name: 'Settings' });
    const to = (name: string) => settings.getByRole('navigation').getByRole('button', { name, exact: true }).click();
    await to('Budget');
    await expect.poll(() => settings.getByLabel('For one run', { exact: true }).inputValue()).toBe('1');
    await to('Account');
    await settings.getByRole('button', { name: /^Sync your keys/ }).click();
    await settings.getByPlaceholder('Passphrase').fill('a passphrase');
    await settings.getByRole('button', { name: 'Pull' }).click();
    await settings.getByText('Applied your synced settings here.').waitFor();
    await to('Budget');
    await expect.poll(() => settings.getByLabel('For one run', { exact: true }).inputValue()).toBe('7');
    await settings.getByRole('button', { name: 'Save' }).click();
    await expect.poll(() => w.evaluate(() => (window as unknown as { calls: unknown[][] }).calls.find(([name]) => name === 'updateSettings')?.[1])).toMatchObject({ maxCostPerRun: 7 });
  }, 30_000);

  it('brings the settings of the account in place of what was typed and not saved, which would undo them', async () => {
    const w = await open({ user: { id: 'u', name: 'Ada', email: null } });
    await w.getByRole('button', { name: 'Settings', exact: true }).click();
    const settings = w.getByRole('dialog', { name: 'Settings' });
    const to = (name: string) => settings.getByRole('navigation').getByRole('button', { name, exact: true }).click();
    await to('Budget');
    await expect.poll(() => settings.getByLabel('For one run', { exact: true }).inputValue()).toBe('1');
    await settings.getByLabel('For a day', { exact: true }).fill('3');
    // A key as well: it is never read back, so nothing else would take it out of its field.
    await to('Providers');
    await settings.getByPlaceholder('sk-…').fill('sk-abandoned');
    await to('Account');
    await settings.getByRole('button', { name: /^Sync your keys/ }).click();
    await settings.getByPlaceholder('Passphrase').fill('a passphrase');
    await settings.getByRole('button', { name: 'Pull' }).click();
    await settings.getByText('Applied your synced settings here. What you had typed and not saved is replaced.').waitFor();
    await to('Budget');
    await expect.poll(() => settings.getByLabel('For one run', { exact: true }).inputValue()).toBe('7');
    expect(await settings.getByLabel('For a day', { exact: true }).inputValue()).toBe('');
    await settings.getByRole('button', { name: 'Save' }).click();
    const saved = () => w.evaluate(() => (window as unknown as { calls: unknown[][] }).calls.find(([name]) => name === 'updateSettings'));
    await expect.poll(saved).toMatchObject(['updateSettings', { maxCostPerRun: 7 }, {}]);
    expect(JSON.stringify(await saved())).not.toContain('sk-abandoned');
  }, 30_000);

  it('does not take an older reading of the settings for the newer one, because it came later', async () => {
    const w = await open({ user: { id: 'u', name: 'Ada', email: null } });
    await w.evaluate(() => { (window as unknown as { slowReads: number[] }).slowReads.push(1_500); }); // the one when the settings open
    await w.getByRole('button', { name: 'Settings', exact: true }).click();
    const settings = w.getByRole('dialog', { name: 'Settings' });
    const to = (name: string) => settings.getByRole('navigation').getByRole('button', { name, exact: true }).click();
    await to('Account');
    await settings.getByRole('button', { name: /^Sync your keys/ }).click();
    await settings.getByPlaceholder('Passphrase').fill('a passphrase');
    await settings.getByRole('button', { name: 'Pull' }).click();
    await to('Budget');
    await expect.poll(() => settings.getByLabel('For one run', { exact: true }).inputValue()).toBe('7');
    await w.waitForTimeout(1_800);
    expect(await settings.getByLabel('For one run', { exact: true }).inputValue()).toBe('7');
  }, 30_000);

  it('opens the search empty at once, so that nothing typed into it is lost', async () => {
    const w = await open();
    const search = w.getByPlaceholder(/search/i);
    await w.keyboard.press('Control+k');
    await search.fill('Your account');
    await search.press('Escape');
    await expect.poll(() => search.count()).toBe(0);
    // Looked at right after the key, before anything that comes later could have run.
    expect(await w.evaluate(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
      for (let i = 0; i < 20; i++) await Promise.resolve();
      const box = document.querySelector<HTMLInputElement>('input[placeholder^="Search"]');
      return [box?.value, box === document.activeElement];
    })).toEqual(['', true]);
  }, 30_000);

  it('starts the new chat asked for beside the code, though another one was still being opened there', async () => {
    const w = await open({ slow: 300 });
    await openChat(w);
    await w.getByRole('navigation').getByRole('button', { name: 'Code' }).click();
    await w.getByTitle('Toggle chat panel').click();
    const pick = w.getByRole('combobox', { name: 'Chat' });
    await pick.selectOption({ label: 'Investigate audio clipping' });
    await pick.selectOption({ label: 'New chat' });
    await w.waitForTimeout(700);
    expect(await pick.inputValue()).toBe('');
    expect(await w.locator('[data-role="assistant"]').count()).toBe(0);
  }, 30_000);

  it('has room for all of the message box beside the code, whatever the model is called', async () => {
    const w = await open();
    await w.getByRole('navigation').getByRole('button', { name: 'Code' }).click();
    await w.getByTitle('Toggle chat panel').click();
    const all = (await w.locator('.cx-box').boundingBox())!;
    const inside = async (name: string, what = w.getByRole('button', { name })) => {
      const at = (await what.boundingBox())!;
      expect([name, at.x >= all.x, at.x + at.width <= all.x + all.width]).toEqual([name, true, true]);
    };
    await w.getByRole('button', { name: /^Model:/ }).click();
    await inside('the models', w.getByRole('dialog', { name: 'Model' }));
    await w.getByPlaceholder('model id or .gguf path').fill('/home/v/models/a-model-of-a-very-long-name-Q4_K_M.gguf');
    await w.getByPlaceholder('model id or .gguf path').press('Enter');
    for (const name of ['Add pictures', 'Model:', 'Options', 'Send']) await inside(name);
    await w.getByRole('button', { name: 'Options' }).click();
    await inside('the options', w.getByRole('dialog', { name: 'Options' }));
  }, 30_000);

  it('tells of each chat what its own last run cost, by its parts, and whether that is all', async () => {
    const w = await open();
    const facts = w.locator('.cx-facts');
    await openChat(w);
    await send(w, 'Fix it');
    backend.run('fix').ends('Fixed.', { 'The fix': 0.021 }, true);
    await facts.waitFor();
    const fixed = await facts.innerText();
    expect(fixed).toContain('$0.031+');
    await openChat(w, 'Write release notes');
    backend.forget();
    await send(w, 'Write them');
    backend.run('docs').ends('Written.', { 'The notes': 0.005 });
    await expect.poll(() => facts.count()).toBe(1);
    expect(await facts.innerText()).not.toBe(fixed);
    await facts.click();
    await w.getByText('The notes').waitFor();
    await openChat(w);
    await expect.poll(() => facts.innerText()).toBe(fixed);
    await facts.click();
    await w.getByText('The fix').waitFor();
    expect(await w.getByText('The notes').count()).toBe(0);
  }, 30_000);

  it('counts one agent as one, and leaves the chat to itself', async () => {
    const w = await open();
    await openChat(w);
    await send(w, 'What is this?');
    backend.run('fix').alone('A session store.');
    await w.locator('.cx-facts').waitFor();
    expect(await w.locator('.cx-facts').innerText()).toMatch(/^1 agent worked for 3s · \$0\.002$/);
    expect(await w.getByRole('complementary', { name: 'Agents' }).count()).toBe(0);
  }, 30_000);

  it('says why a run failed, and nothing of what an answer took that never came', async () => {
    const w = await open();
    await openChat(w, 'Write release notes');
    await send(w, 'Go on');
    backend.run('docs').fails('The key was refused');
    const told = w.getByRole('alert');
    await told.getByText('The key was refused').waitFor();
    await w.getByRole('button', { name: 'Send' }).waitFor();
    expect(await w.locator('.cx-facts').count()).toBe(0);

    // In its own chat, and in no other.
    await openChat(w);
    expect(await told.count()).toBe(0);
    await openChat(w, 'Write release notes');
    await told.getByRole('button', { name: 'Look at the providers' }).click();
    const settings = w.getByRole('dialog', { name: 'Settings' });
    await settings.getByRole('heading', { name: 'Providers' }).waitFor();
    await settings.getByRole('button', { name: 'Close' }).click();

    // Again, as it was sent, and gone while that goes on.
    backend.forget();
    await told.getByRole('button', { name: 'Try again' }).click();
    await expect.poll(() => backend.wasTold('cascade:run').length).toBe(1);
    expect(backend.wasTold('cascade:run')).toMatchObject([{ prompt: 'Fix the sign-in loop', sessionId: 'docs' }]);
    expect(await told.count()).toBe(0);
  }, 30_000);

  it('says which limit stopped a run, and leads to it', async () => {
    const w = await open();
    await openChat(w);
    await send(w, 'Rewrite everything');
    backend.run('fix').reaches('day', 'Today\'s limit of $5.00 is used up ($5.10 spent).');
    const told = w.getByRole('status').filter({ hasText: 'Today’s limit is used up' });
    await told.getByRole('button', { name: 'Change the limit' }).click();
    const settings = w.getByRole('dialog', { name: 'Settings' });
    await settings.getByRole('heading', { name: 'Budget' }).waitFor();
    await settings.getByRole('button', { name: 'Close' }).click();
    // A run after it that ends well, started in another window: there is nothing to say any more.
    backend.run('fix').ends('Done.');
    await told.waitFor({ state: 'detached' });
  }, 30_000);

  it('says that only this computer can answer while there is no internet', async () => {
    const w = await open();
    expect(await w.getByText('You are offline.').count()).toBe(0);
    await w.context().setOffline(true);
    await w.getByText('You are offline. Only models on this computer can answer.').waitFor();
    await w.context().setOffline(false);
    await w.getByText('You are offline.').waitFor({ state: 'detached' });
  }, 30_000);

  it('stops a run from any view', async () => {
    const w = await open();
    await openChat(w);
    await send(w, 'Go on');
    backend.run('fix').team();
    const side = w.getByRole('navigation');
    await side.getByText('2 agents at work').waitFor();
    for (const view of ['Insights', 'Code']) {
      await side.getByRole('button', { name: view, exact: true }).click();
      await side.getByRole('button', { name: /^Stop/ }).click();
    }
    await expect.poll(() => backend.wasTold('session:halt')).toEqual([{ sessionId: 'fix' }, { sessionId: 'fix' }]);
  }, 30_000);

  it('sends a message as deep as was chosen, and asks before a chat is deleted', async () => {
    const w = await open();
    await openChat(w);
    await w.getByRole('button', { name: 'Options' }).click();
    await w.getByRole('radio', { name: 'Auto' }).first().focus();
    await w.keyboard.press('ArrowRight');
    await w.keyboard.press('Escape');
    await w.getByRole('button', { name: 'Options: Quick' }).waitFor();
    await send(w, 'What is 2 + 2?');
    expect(backend.wasTold('cascade:run')[0]).toMatchObject({ prompt: 'What is 2 + 2?', sessionId: 'fix', forceTier: 'T3' });
    backend.run('fix').ends('4');

    await w.getByRole('button', { name: 'More for Write release notes' }).click();
    await w.getByRole('menuitem', { name: 'Delete' }).click();
    expect(backend.wasTold('DELETE')).toEqual([]);
    await w.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect.poll(() => backend.wasTold('DELETE')).toEqual([{ pathname: '/api/sessions/docs' }]);
    await expect.poll(() => w.getByRole('navigation').getByRole('button', { name: 'Write release notes', exact: true }).count()).toBe(0);
  }, 30_000);

  it('shows what was spent, and leads to the chat it was spent in and to the limit', async () => {
    const w = await open();
    const go = () => w.getByRole('navigation').getByRole('button', { name: 'Insights' }).click();
    await go();
    await w.getByRole('heading', { name: 'Spent in the last 30 days' }).waitFor();
    await w.getByText('$1.90 of $5.00').waitFor();
    expect(await w.getByRole('meter').getAttribute('aria-valuenow')).toBe('38');
    await w.getByRole('button', { name: 'Table', exact: true }).click();
    expect(await w.locator('.cx-table tbody tr').count()).toBe(30);
    expect(await w.locator('.cx-table tbody tr').first().innerText()).toContain('$1.90');
    await w.getByRole('button', { name: 'Change the limit' }).click();
    const settings = w.getByRole('dialog', { name: 'Settings' });
    await settings.getByRole('heading', { name: 'Budget' }).waitFor();
    await settings.getByRole('button', { name: 'Close' }).click();
    // One that is not there any more can't be opened.
    await w.getByText('A chat that was deleted').waitFor();
    expect(await w.getByRole('button', { name: /A chat that was deleted/ }).count()).toBe(0);
    await w.locator('main').getByRole('button', { name: /Write release notes/ }).click();
    await w.locator('.cx-crumbs').getByText('Write release notes').waitFor();
    // Settings opened by hand opens where it always does.
    await w.getByRole('navigation').getByRole('button', { name: 'Settings', exact: true }).click();
    await settings.getByRole('heading', { name: 'Providers' }).waitFor();
  }, 30_000);

  it('has a task done by itself when it is told in words, changed the same way, and deleted only when it is meant', async () => {
    const w = await open();
    await w.getByRole('navigation').getByRole('button', { name: 'Insights' }).click();
    await w.getByRole('tab', { name: 'Costs' }).press('ArrowRight');
    const [first, other] = [w.getByRole('region', { name: 'Commits of yesterday' }), w.getByRole('region', { name: 'Check the links' })];
    await first.getByText('Monday to Friday at 08:30').waitFor();
    await other.getByText('Paused. At 0 9 1 * * (cron)').waitFor();

    await w.getByRole('button', { name: 'New scheduled task' }).click();
    const form = w.getByRole('form');
    expect(await form.getByRole('button', { name: 'Schedule it' }).isDisabled()).toBe(true);
    await form.getByLabel('What it should do').fill('Look for old branches');
    await form.getByLabel('Name').fill('Branches');
    await form.getByLabel('How often').selectOption('Every week');
    await form.getByRole('combobox', { name: 'On', exact: true }).selectOption('Friday');
    await form.getByLabel('At', { exact: true }).fill('17:45');
    await form.getByRole('button', { name: 'Schedule it' }).click();
    await form.waitFor({ state: 'detached' });
    expect(backend.wasTold('POST /api/schedules')).toEqual([{ name: 'Branches', cronExpression: '45 17 * * 5', prompt: 'Look for old branches' }]);

    await first.getByRole('button', { name: 'Change' }).click();
    expect(await form.getByLabel('At', { exact: true }).inputValue()).toBe('08:30');
    // What words can't say is not lost on the way.
    await form.getByLabel('How often').selectOption('Something else (cron)');
    expect(await form.getByLabel('Cron expression').inputValue()).toBe('30 8 * * 1-5');
    await form.getByRole('button', { name: 'Save' }).click();
    await form.waitFor({ state: 'detached' });
    expect(backend.wasTold('PUT /api/schedules/s1')).toMatchObject([{ cronExpression: '30 8 * * 1-5', name: 'Commits of yesterday' }]);

    await other.getByRole('button', { name: 'Delete' }).click();
    await other.getByRole('button', { name: 'Keep' }).click();
    expect(backend.wasTold('DELETE /api/schedules/s2')).toEqual([]);
    await other.getByRole('button', { name: 'Delete' }).click();
    await other.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
    await expect.poll(() => backend.wasTold('DELETE /api/schedules/s2').length).toBe(1);
  }, 30_000);

  it('has the browser beside the rest: an address to go to, a page to ask about, and a way to take it over', async () => {
    const w = await open();
    const calls = () => w.evaluate(() => (window as unknown as { calls: unknown[][] }).calls.filter(([name]) => String(name).startsWith('browser.') && name !== 'browser.setBounds').map((c) => c.join(' ').trim()));
    const says = (s: object) => w.evaluate((to) => { (window as unknown as { browserSays(s: object): void }).browserSays(to); }, s);
    const address = w.getByLabel('Address');
    await w.getByRole('navigation').getByRole('button', { name: 'Browser' }).click();
    await expect.poll(() => address.inputValue()).toBe('https://example.com/prices');
    expect(await w.getByRole('button', { name: 'Forward' }).isDisabled()).toBe(true);
    await address.fill('docs.example.com');
    // Halfway through typing, the page goes on by itself: what is typed stays.
    await says({ title: 'Prices, later' });
    expect(await address.inputValue()).toBe('docs.example.com');
    await address.press('Enter');
    await expect.poll(calls).toContain('browser.navigate docs.example.com');

    await says({ agentDriving: true, agentQueueDepth: 2 });
    await w.getByText('Cascade is using this browser. 2 more steps are waiting for it.').waitFor();
    await w.getByRole('button', { name: 'Take over' }).click();
    await expect.poll(calls).toContain('browser.stopAgent');
    await says({ agentDriving: false, agentQueueDepth: 0 });

    // The page lies above everything else: it makes way for whatever is to be seen over it.
    await w.keyboard.press('Control+k');
    await expect.poll(calls).toContain('browser.hide modal');
    await w.keyboard.press('Escape');
    // For the menu of the right button as well, which opens over it from the address.
    const hidden = async () => (await calls()).filter((c) => c === 'browser.hide modal').length;
    const before = await hidden();
    await address.click({ button: 'right' });
    await w.getByRole('menuitem', { name: 'Paste' }).waitFor();
    await expect.poll(hidden).toBe(before + 1);
    await w.keyboard.press('Escape');
    await says({ error: 'The server took too long.' });
    await w.getByRole('alert').getByText('The server took too long.').waitFor();
    expect(await w.getByRole('button', { name: 'Ask about it' }).isDisabled()).toBe(true);
    await says({ error: undefined });

    await w.getByRole('button', { name: 'Ask about it' }).click();
    await expect.poll(() => box(w).inputValue()).toBe('About this page: ');
    await expect.poll(() => box(w).evaluate((el) => el === document.activeElement)).toBe(true);
    await w.keyboard.type('which plan is the cheapest?');
    expect(await box(w).inputValue()).toBe('About this page: which plan is the cheapest?');
    // What is written already is not taken away.
    await w.getByRole('navigation').getByRole('button', { name: 'Browser' }).click();
    await w.getByRole('button', { name: 'Ask about it' }).click();
    await expect.poll(() => box(w).inputValue()).toBe('About this page: which plan is the cheapest?');
  }, 30_000);

  it('says what will be there, where nothing is yet', async () => {
    backend.unused();
    const w = await open();
    await w.getByRole('navigation').getByRole('button', { name: 'Insights' }).click();
    await w.getByRole('button', { name: 'Set a daily limit' }).waitFor();
    for (const [tab, says] of [['Schedules', 'Nothing is scheduled'], ['Audit log', 'Nothing has been done yet'], ['Knowledge', 'Nothing is known of this project yet']] as const) {
      await w.getByRole('tab', { name: tab }).click();
      await w.getByRole('heading', { name: says }).waitFor();
    }
  }, 30_000);

  it.each(['light', 'dark', 'midnight'] as const)('can be read, in its smallest window and in the %s one', async (theme) => {
    const w = await open({ theme, width: 900, height: 600 });
    backend.changed.set('fix', [...CHANGES]);
    await openChat(w);
    await send(w, 'Run the tests');
    const run = backend.run('fix');
    run.team();
    run.asks('npm test');
    await w.getByRole('complementary', { name: 'Agents' }).waitFor();
    await w.getByRole('alertdialog').waitFor();
    await w.waitForTimeout(400);
    const look = () => w.evaluate(() => {
      const channels = (color: string): number[] => {
        const c = document.createElement('canvas').getContext('2d')!;
        c.fillStyle = color; c.fillRect(0, 0, 1, 1);
        const [r = 0, g = 0, b = 0, a = 0] = c.getImageData(0, 0, 1, 1).data;
        return [r, g, b, a / 255];
      };
      const light = (c: number[]): number => c.slice(0, 3).map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i]!, 0);
      /** The ground a text stands on: every half-clear one over the next. Unknown over a picture or a ramp. */
      const ground = (el: Element | null): number[] | null => {
        const over: number[][] = [];
        for (let e = el; e; e = e.parentElement) {
          const s = getComputedStyle(e);
          if (s.backgroundImage !== 'none' && !e.classList.contains('cx-graph')) return null;
          const c = channels(s.backgroundColor);
          if (c[3]! > 0) over.push(c);
          if (c[3] === 1) break;
        }
        return over.reverse().reduce((under, c) => [0, 1, 2].map((i) => c[i]! * c[3]! + under[i]! * (1 - c[3]!)), [255, 255, 255]);
      };
      const faint: string[] = [];
      let read = 0;
      for (const el of document.querySelectorAll('#root *')) {
        const says = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent!.trim()).join('');
        const at = el.getBoundingClientRect();
        if (!says || !at.width || el.closest(':disabled')) continue;
        const on = ground(el);
        if (!on) continue;
        read++;
        const [a, b] = [light(channels(el instanceof SVGElement ? getComputedStyle(el).fill : getComputedStyle(el).color)), light(on)].sort((x, y) => y - x) as [number, number];
        const ratio = (a + 0.05) / (b + 0.05);
        if (ratio < 4.5) faint.push(`${says.slice(0, 30)}: ${ratio.toFixed(2)}`);
      }
      return { read, faint, sideways: document.documentElement.scrollWidth > window.innerWidth, room: document.querySelector('.cx-column, .cx-page')!.getBoundingClientRect().width };
    });
    const check = async () => {
      const found = await look();
      expect(found.read).toBeGreaterThan(25);
      expect(found.faint).toEqual([]);
      expect(found.sideways).toBe(false);
      expect(found.room).toBeGreaterThan(440);
    };
    await check();
    await w.getByRole('tab', { name: /Changes/ }).click();
    await w.locator('.cx-diff .is-added').first().waitFor();
    await check();
    run.largeTeam();
    await w.getByRole('tab', { name: /Agents/ }).click();
    await w.getByRole('button', { name: /^Do the work \(Tests\)/ }).click();
    await check();

    await w.getByRole('navigation').getByRole('button', { name: 'Insights' }).click();
    await w.getByRole('meter').waitFor();
    await check();
    await w.getByRole('tab', { name: 'Schedules' }).click();
    await w.getByRole('button', { name: 'New scheduled task' }).click();
    await check();
    await w.getByRole('tab', { name: 'Audit log' }).click();
    await w.getByRole('button', { name: 'Check it' }).click();
    await w.getByRole('button', { name: /tool call/ }).click();
    await check();
    await w.getByRole('tab', { name: 'Knowledge' }).click();
    await w.getByRole('button', { name: 'What was known before of tests' }).click();
    await w.getByText('yarn test').waitFor();
    await check();
    await w.getByRole('navigation').getByRole('button', { name: 'Settings', exact: true }).click();
    const settings = w.getByRole('dialog', { name: 'Settings' });
    for (const section of await settings.getByRole('navigation').getByRole('button').all()) { await section.click(); await w.waitForTimeout(60); await check(); }
  }, 45_000);
});
