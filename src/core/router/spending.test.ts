import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { start } from '../test-support/engine.js';
import { openSqlite } from '../../utils/sqlite.js';
import type { CascadeConfig } from '../../types.js';
import { SpendLog, type Spending } from './spending.js';

const hasSqlite = (() => { try { openSqlite(':memory:').close(); return true; } catch { return false; } })();
let dir = '';
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-spent-')); });
afterEach(() => { vi.useRealTimers(); fs.rmSync(dir, { recursive: true, force: true }); });

describe.skipIf(!hasSqlite)('the log of what was spent', () => {
  it('counts a day over every run, chat and process, and a chat over all its days', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 28, 23, 50));
    const file = path.join(dir, 'spending.db');
    // Two of them open it: the app, say, and a terminal.
    const [app, terminal] = [new SpendLog(file), new SpendLog(file)];
    const [chat, other, cli] = [app.for('chat'), app.for('other'), terminal.for()];
    chat.add(1, 0.5, 100); chat.add(1, 0.25, 50); other.add(1, 1, 10); cli.add(1, 2, 20);
    // A run is told of what the others spent, its own left out: it counts that itself.
    expect(chat.besides(1)).toEqual({ todayUsd: 3, chatUsd: 0, ownEarlierUsd: 0 });
    expect(chat.besides(2)).toEqual({ todayUsd: 3.75, chatUsd: 0.75, ownEarlierUsd: 0 });
    expect(cli.besides(1)).toEqual({ todayUsd: 1.75, ownEarlierUsd: 0 });

    // Past midnight here, whatever the time in Greenwich: another day, the same chat.
    vi.setSystemTime(new Date(2026, 11, 29, 0, 10));
    expect(app.for('chat').besides(1)).toEqual({ todayUsd: 0, chatUsd: 0.75, ownEarlierUsd: 0 });
    // One that began before midnight is told how much of its cost is not of today.
    expect(chat.besides(1)).toEqual({ todayUsd: 0, chatUsd: 0, ownEarlierUsd: 0.75 });
    chat.add(2, 0.1, 5);
    expect(terminal.since('2026-12-01')).toEqual([
      { date: '2026-12-28', costUsd: 3.75, tokens: 180, runs: 3 }, { date: '2026-12-29', costUsd: 0.1, tokens: 5, runs: 1 },
    ]);
    expect([app.begun(), app.since('2026-12-29').length]).toEqual(['2026-12-28', 1]);
    app.close(); terminal.close();
  });

  it('adds what a chat spent before there was a log to what it did since, whatever became of those runs', () => {
    const file = path.join(dir, 'spending.db');
    const first = new SpendLog(file);
    // Two dollars before, then a run that fails after four: the chat's own sum never hears of these.
    first.for('chat', 2).add(1, 4, 10);
    first.close();
    const log = new SpendLog(file);
    expect(log.for('chat', 2).besides(1).chatUsd).toBe(6);
    // One that ends well is in both: it counts once.
    log.for('chat', 2).add(1, 1, 10);
    expect(log.for('chat', 3).besides(1).chatUsd).toBe(7);
    log.close();
  });

  it('goes on with what was known where it can\'t be read, or written, any more', () => {
    const log = new SpendLog(':memory:');
    const chat = log.for('chat', 4);
    expect(chat.besides(1).chatUsd).toBe(4);
    log.close();
    chat.add(1, 1, 1);
    expect(chat.besides(1)).toEqual({ todayUsd: 0, chatUsd: 4, ownEarlierUsd: 0 });
  });
});

describe('the limits of a day and of a chat', () => {
  const FILES = 4;
  /** A run that writes four files, a call for each, and an answer. Every call costs the same. */
  const run = async (budget: object, spending: Spending | undefined, each = 0.1, more: { before?: () => void } = {}) => {
    const { cascade, router, dir: folder } = await start('T3', {
      work: (a) => {
        if (a.nth === 2) more.before?.();
        return a.nth <= FILES ? { toolCalls: [{ id: `${a.nth}`, name: 'file_write', input: { path: `f${a.nth}.txt`, content: 'x' } }] } : 'Done.';
      },
    }, { hold: true, config: { budget: { warnAtPct: 80, maxTokensPerRun: 1e12, ...budget }, tools: { shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false } } as unknown as CascadeConfig });
    const provider = router['getProvider'].bind(router);
    router['getProvider'] = (m) => {
      const own = provider(m);
      return { ...own, generate: async (options: never) => { const said = await own.generate(options); return { ...said, usage: { ...said.usage, outputTokens: each * 1_000_000 } }; } } as never; // a tenth of a cent a thousand
    };
    if (spending) router.setSpending(spending);
    const warned: Array<{ limit?: string; spentUsd: number }> = [];
    cascade.on('budget:warning', (w: { limit?: string; spentUsd: number }) => warned.push(w));
    const result = await cascade.run({ prompt: 'Write four files', approvalCallback: async () => ({ approved: true, always: true }) });
    return { said: result.output, spent: result.usage.estimatedCostUsd, files: fs.readdirSync(folder).filter((f) => /^f\d/.test(f)).length, warned };
  };

  it('let a run go on that is well within them', async () => {
    const { said, files, warned } = await run({ dailyBudgetUsd: 100, sessionBudgetUsd: 100 }, new SpendLog(':memory:').for('chat'));
    expect([said, files, warned]).toEqual(['Done.', FILES, []]);
  });

  it.each([
    ['day', { dailyBudgetUsd: 5 }, 'Today\'s limit of $5.00 is used up ($5.50 spent). To go on, raise the daily limit (budget.dailyBudgetUsd), or go on tomorrow.'],
    ['chat', { sessionBudgetUsd: 5 }, 'This chat\'s limit of $5.00 is used up ($5.50 spent). To go on, raise it (budget.sessionBudgetUsd), or go on in a new chat.'],
  ])('refuse a run before it asks anything, where that of the %s is used up', async (of, budget, words) => {
    const log = new SpendLog(':memory:');
    // By another chat for the day's, by another run of this one for its own.
    log.for(of === 'day' ? 'other' : 'chat').add(1, 5.5, 1);
    expect(await run(budget, log.for('chat'))).toMatchObject({ said: expect.stringContaining(words), spent: 0, files: 0 });
    // The other one's is another matter.
    expect((await run(of === 'day' ? { sessionBudgetUsd: 5 } : { dailyBudgetUsd: 50 }, log.for('chat'))).said).toBe('Done.');
  });

  it('stop a run that reaches them, and count what runs beside it, too', async () => {
    const log = new SpendLog(':memory:');
    log.for('other').add(1, 4, 1);
    const reached = await run({ dailyBudgetUsd: 5 }, log.for('chat'), 0.4);
    expect(reached.files).toBeLessThan(FILES);
    expect(4 + reached.spent).toBeLessThanOrEqual(5.4);
    expect(reached.warned).toMatchObject([{ limit: 'day' }]);

    const beside = new SpendLog(':memory:');
    const stopped = await run({ dailyBudgetUsd: 5 }, beside.for('chat'), 0.01, { before: () => beside.for('other').add(1, 6, 1) });
    // The call that was going on is answered, and what it asks for done; there is no further one.
    expect([stopped.files, stopped.said]).toEqual([2, expect.stringContaining('Today\'s limit of $5.00')]);
  });

  it('begin anew for a run that goes on past midnight', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 28, 23, 59));
    const log = new SpendLog(':memory:');
    // Two calls of 0.35 before, and three after: 1.75 in all, of which 1.05 today.
    const over = await run({ dailyBudgetUsd: 1.4 }, log.for('chat'), 0.35, { before: () => { vi.setSystemTime(new Date(2026, 11, 29, 0, 1)); } });
    expect([over.said, over.files]).toEqual(['Done.', FILES]);
    // Without that it is over the limit.
    expect((await run({ dailyBudgetUsd: 1.4 }, new SpendLog(':memory:').for('chat'), 0.35)).said).not.toBe('Done.');
  });

  it('don\'t hold what costs nothing: a model on this computer, or a plan', async () => {
    const log = new SpendLog(':memory:');
    log.for('other').add(1, 9, 1);
    const { cascade, router } = await start('T3', { work: () => 'Done.' }, { hold: true, config: { budget: { warnAtPct: 80, dailyBudgetUsd: 5 } } as unknown as CascadeConfig });
    for (const [tier, m] of router['tierModels']) router['tierModels'].set(tier, { ...m, inputCostPer1kTokens: 0, outputCostPer1kTokens: 0, isLocal: true });
    router.setSpending(log.for('chat'));
    expect((await cascade.run({ prompt: 'Say done' })).output).toBe('Done.');
    // It was a run of today all the same, with its tokens.
    expect(log.since('2000-01-01')).toMatchObject([{ costUsd: 9, runs: 2 }]);
    expect(log.since('2000-01-01')[0]!.tokens).toBeGreaterThan(1);
  });
});
