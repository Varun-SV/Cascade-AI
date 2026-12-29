import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { gate, model, start } from '../test-support/engine.js';
import { openSqlite } from '../../utils/sqlite.js';
import type { CascadeConfig } from '../../types.js';
import { SpendingUnknownError, SpendLog, type Spending } from './spending.js';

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
    expect(chat.besides(1)).toMatchObject({ todayUsd: 3, chatUsd: 0, ownEarlierUsd: 0 });
    expect(chat.besides(2)).toMatchObject({ todayUsd: 3.75, chatUsd: 0.75, ownEarlierUsd: 0 });
    expect(cli.besides(1)).toEqual({ todayUsd: 1.75, heldTodayUsd: 0, ownEarlierUsd: 0 });

    // Past midnight here, whatever the time in Greenwich: another day, the same chat.
    vi.setSystemTime(new Date(2026, 11, 29, 0, 10));
    expect(app.for('chat').besides(1)).toMatchObject({ todayUsd: 0, chatUsd: 0.75, ownEarlierUsd: 0 });
    // One that began before midnight is told how much of its cost is not of today.
    expect(chat.besides(1)).toMatchObject({ todayUsd: 0, chatUsd: 0, ownEarlierUsd: 0.75 });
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

  it('sets aside for one call at a time, over all processes, until it is over or its process is long gone', () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(new Date(2026, 11, 28, 12, 0));
    const file = path.join(dir, 'spending.db');
    const [app, terminal] = [new SpendLog(file), new SpendLog(file)];
    const [one, two] = [app.for('chat'), terminal.for('chat')];
    const over = one.admit(1, () => 0.8);
    // Its own router knows of it already.
    expect(one.besides(1)).toMatchObject({ heldTodayUsd: 0, heldChatUsd: 0 });
    expect(two.besides(1)).toMatchObject({ todayUsd: 0, heldTodayUsd: 0.8, heldChatUsd: 0.8 });
    // One that is not let through sets nothing aside, and stands in nobody's way.
    expect(() => two.admit(1, () => { throw new Error('too much'); })).toThrow('too much');
    expect(one.besides(1).heldTodayUsd).toBe(0);
    // However long the call takes.
    vi.advanceTimersByTime(3 * 3_600_000);
    expect(two.besides(1).heldTodayUsd).toBe(0.8);
    over();
    expect(two.besides(1).heldTodayUsd).toBe(0);
    vi.advanceTimersByTime(3 * 3_600_000);
    expect(two.besides(1).heldTodayUsd).toBe(0);
    // A process that is killed never says that its call is over.
    one.admit(2, () => 0.5);
    app.close();
    expect(two.besides(1).heldTodayUsd).toBe(0.5);
    vi.setSystemTime(Date.now() + 6 * 60_000);
    expect(two.besides(1).heldTodayUsd).toBe(0);
    terminal.close();
  });

  it('leaves what was set aside in sight of the others until the real cost is, where that comes late', () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(new Date(2026, 11, 28, 12, 0));
    const file = path.join(dir, 'spending.db');
    const [app, terminal, other] = [new SpendLog(file), new SpendLog(file), openSqlite(file)];
    const [one, two] = [app.for('one'), terminal.for('two')];
    const over = one.admit(1, () => 0.8);
    other.exec('ALTER TABLE spent RENAME TO away');
    one.add(1, 0.9, 10);
    over();
    other.exec('ALTER TABLE away RENAME TO spent');
    // The other process can read the log again, and the first has not come to it yet.
    expect(two.besides(1)).toMatchObject({ todayUsd: 0, heldTodayUsd: 0.8 });
    vi.advanceTimersByTime(61_000);
    expect(two.besides(1)).toMatchObject({ todayUsd: 0.9, heldTodayUsd: 0 });
    vi.advanceTimersByTime(3_600_000);
    expect(two.besides(1)).toMatchObject({ todayUsd: 0.9, heldTodayUsd: 0 });
    app.close(); terminal.close(); other.close();
  });

  it('says that it does not know, as long as it lacks something that was spent, and has it all once it can be written', () => {
    const file = path.join(dir, 'spending.db');
    const log = new SpendLog(file);
    const first = log.for('chat');
    first.add(1, 1, 10);
    const other = openSqlite(file);
    other.exec('ALTER TABLE spent RENAME TO away');
    // The last call of a run, whose engine is gone after it.
    first.add(1, 2, 20);
    const next = log.for('chat');
    expect(() => next.besides(1)).toThrow(SpendingUnknownError);
    expect(() => next.admit(1, () => 0.1)).toThrow(/spending\.db/);
    expect([log.since('2000-01-01'), log.begun()]).toEqual([[], undefined]);
    other.exec('ALTER TABLE away RENAME TO spent');
    expect(next.besides(1)).toMatchObject({ todayUsd: 3, chatUsd: 3 });
    expect(log.since('2000-01-01')).toMatchObject([{ costUsd: 3, tokens: 30, runs: 1 }]);
    other.close(); log.close();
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
    return { said: result.output, limit: result.limit, spent: result.usage.estimatedCostUsd, files: fs.readdirSync(folder).filter((f) => /^f\d/.test(f)).length, warned };
  };

  it('let a run go on that is well within them', async () => {
    const { said, files, warned, limit } = await run({ dailyBudgetUsd: 100, sessionBudgetUsd: 100 }, new SpendLog(':memory:').for('chat'));
    expect([said, files, warned, limit]).toEqual(['Done.', FILES, [], undefined]);
  });

  it.each([
    ['day', { dailyBudgetUsd: 5 }, 'Today\'s limit of $5.00 is used up ($5.50 spent). To go on, raise the daily limit (budget.dailyBudgetUsd), or go on tomorrow.'],
    ['chat', { sessionBudgetUsd: 5 }, 'This chat\'s limit of $5.00 is used up ($5.50 spent). To go on, raise it (budget.sessionBudgetUsd), or go on in a new chat.'],
  ])('refuse a run before it asks anything, where that of the %s is used up', async (of, budget, words) => {
    const log = new SpendLog(':memory:');
    // By another chat for the day's, by another run of this one for its own.
    log.for(of === 'day' ? 'other' : 'chat').add(1, 5.5, 1);
    expect(await run(budget, log.for('chat'))).toMatchObject({ said: expect.stringContaining(words), limit: of, spent: 0, files: 0 });
    // The other one's is another matter.
    expect((await run(of === 'day' ? { sessionBudgetUsd: 5 } : { dailyBudgetUsd: 50 }, log.for('chat'))).said).toBe('Done.');
  });

  it.each([['asked for', true], ['chosen for a short question', undefined]])('are named by a quick answer that they cut short, one that was %s', async (_, fastAnswer) => {
    const ask = async (dailyBudgetUsd: number) => {
      const { cascade, router } = await start('T2', {}, { hold: true, config: { budget: { warnAtPct: 80, maxTokensPerRun: 1e12, dailyBudgetUsd }, routing: {} } as unknown as CascadeConfig });
      const asked: number[] = [];
      router['getProvider'] = () => ({ generate: async ({ maxTokens = 0 }: { maxTokens?: number }) => {
        asked.push(maxTokens);
        return { content: 'So far', toolCalls: [], finishReason: maxTokens < 2048 ? 'length' : 'stop', usage: { inputTokens: 1, outputTokens: maxTokens, totalTokens: maxTokens + 1, estimatedCostUsd: 0 } };
      }, countTokens: async () => 10 }) as never;
      router['ensureProvider'] = (() => {}) as never;
      router['getSelector'] = () => ({ selectForTier: () => model('middle'), getCandidatesForTier: () => [model('middle')] }) as never;
      router.setSpending(new SpendLog(':memory:').for('chat'));
      const result = await cascade.run({ prompt: 'What is the capital of France?', ...(fastAnswer ? { fastAnswer } : {}) });
      return { asked, said: result.output, limit: result.limit };
    };
    // It costs a tenth of a cent for a thousand tokens.
    const cut = await ask(0.001);
    expect(cut).toEqual({ asked: [expect.any(Number)], said: expect.stringContaining('So far'), limit: 'day' });
    expect(cut.asked[0]).toBeLessThan(2048);
    expect(await ask(100)).toEqual({ asked: [2048], said: 'So far', limit: undefined });
  });

  it('are not named by a run that comes near one, and does all it meant to', async () => {
    const { said, files, spent, limit } = await run({ maxCostPerRunUsd: 0.72 }, undefined);
    expect([said, files, limit]).toEqual(['Done.', FILES, undefined]);
    // Past the four fifths that are for the work, with its last call.
    expect(spent).toBeGreaterThan(0.72 * 0.8);
    expect(spent).toBeLessThan(0.72);
  });

  it('stop a run that reaches them, and count what runs beside it, too', async () => {
    const log = new SpendLog(':memory:');
    log.for('other').add(1, 4, 1);
    const reached = await run({ dailyBudgetUsd: 5 }, log.for('chat'), 0.4);
    expect(reached.files).toBeLessThan(FILES);
    expect(4 + reached.spent).toBeLessThanOrEqual(5.4);
    expect([reached.warned, reached.limit]).toMatchObject([[{ limit: 'day' }], 'day']);

    const beside = new SpendLog(':memory:');
    const stopped = await run({ dailyBudgetUsd: 5 }, beside.for('chat'), 0.01, { before: () => beside.for('other').add(1, 6, 1) });
    // The call that was going on is answered, and what it asks for done; there is no further one.
    expect([stopped.files, stopped.said]).toEqual([2, expect.stringContaining('Today\'s limit of $5.00')]);
  });

  it.each([['of the same limit', 4.2], ['of which one is in a folder without a limit', undefined]])('let only one of two have the last of it, though neither has spent it yet: two %s', async (_, dailyBudgetUsd) => {
    // Two windows, each with its own way to the file.
    const file = path.join(dir, 'spending.db');
    const [here, there] = [new SpendLog(file), new SpendLog(file)];
    here.for('before').add(1, 4, 1);
    const long = `Sum this up: ${'word '.repeat(120_000)}`; // some 12 cents to read
    const [asked, answer] = [gate(), gate()];
    const began = await start('T3', { work: async () => { asked.open(); await answer.passed; return 'Done.'; } }, { hold: true, config: { budget: { warnAtPct: 80, maxTokensPerRun: 1e12, ...(dailyBudgetUsd ? { dailyBudgetUsd } : {}) } } as unknown as CascadeConfig });
    const second = await start('T3', { work: () => 'Done.' }, { hold: true, config: { budget: { warnAtPct: 80, maxTokensPerRun: 1e12, dailyBudgetUsd: 4.2 } } as unknown as CascadeConfig });
    began.router.setSpending(here.for('one')); second.router.setSpending(there.for('two'));
    const first = began.cascade.run({ prompt: long });
    await asked.passed;
    const refused = await second.cascade.run({ prompt: long });
    expect([refused.output, second.asked]).toEqual([expect.stringMatching(/today's limit of \$4\.20/i), []]);
    answer.open();
    expect((await first).output).toBe('Done.');
    // The first took a few hundredths of a cent in the end, so there is room again.
    expect((await second.cascade.run({ prompt: long })).output).toBe('Done.');
    here.close(); there.close();
  });

  it('let nothing through that costs something while it can\'t be told what was spent, and say so', async () => {
    const lost = new SpendLog(path.join(dir, 'spending.db'));
    const spending = lost.for('chat');
    lost.close();
    const { said, spent, files } = await run({ dailyBudgetUsd: 5 }, spending);
    expect([said, spent, files]).toEqual([expect.stringMatching(/can’t be told just now.*limit you set can’t be kept/), 0, 0]);
    // Without a limit there is nothing to keep.
    expect((await run({}, spending)).said).toBe('Done.');
  });

  it('hold for a program that sets one, from the start or later on, and note nothing for one that doesn\'t', async () => {
    const mine = path.join(dir, 'global');
    process.env['CASCADE_GLOBAL_DIR'] = mine; // put back before each test
    const plain = { budget: { warnAtPct: 80, maxTokensPerRun: 1e12 } };
    const { cascade } = await start('T3', { work: () => 'Done.' }, { hold: true, config: plain as unknown as CascadeConfig });
    expect((await cascade.run({ prompt: 'Say done' })).output).toBe('Done.');
    expect(fs.existsSync(path.join(mine, 'spending.db'))).toBe(false);
    SpendLog.ofThisComputer().for().add(1, 6, 1);
    const config = (cascade as unknown as { config: CascadeConfig }).config;
    // Its models are the test's own: only the settings are to change.
    vi.spyOn(cascade.getRouter(), 'init').mockImplementation((next) => { cascade.getRouter().adoptConfig(next); return Promise.resolve(); });
    await cascade.reconfigure({ ...config, budget: { ...config.budget, dailyBudgetUsd: 5 } });
    expect((await cascade.run({ prompt: 'Say done' })).output).toMatch(/today's limit of \$5\.00 is used up/i);
    SpendLog.ofThisComputer().close();
  });

  it('can\'t count a model whose price nobody knows, and say so', async () => {
    const { cascade, router } = await start('T3', { work: () => 'Done.' }, { hold: true, config: { budget: { warnAtPct: 80, dailyBudgetUsd: 5 } } as unknown as CascadeConfig });
    for (const [tier, m] of router['tierModels']) router['tierModels'].set(tier, { ...m, id: `nobody-knows-${tier}`, name: 'x', inputCostPer1kTokens: 0, outputCostPer1kTokens: 0 });
    router.setSpending(new SpendLog(':memory:').for('chat'));
    const told: string[] = [];
    router.on('cost:untracked', ({ reason }: { reason: string }) => told.push(reason));
    expect((await cascade.run({ prompt: 'Say done' })).output).toBe('Done.');
    expect(told).toEqual([expect.stringContaining('not counted toward your cost budget')]);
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

  it('leave a run that goes on past midnight four fifths of the new day for its work, as any other', async () => {
    const { router } = await start('T3', { work: () => 'Done.' }, { hold: true, config: { budget: { warnAtPct: 80, dailyBudgetUsd: 10 } } as unknown as CascadeConfig });
    router.beginRun();
    Object.assign(router, { runCostUsd: 7 });
    router.setSpending({ add: () => {}, admit: () => () => {}, besides: () => ({ todayUsd: 0, heldTodayUsd: 0, ownEarlierUsd: 7 }) });
    const { workRemainingUsd, remainingUsd } = router.runBudget();
    expect([workRemainingUsd, remainingUsd].map((n) => Number(n?.toFixed(2)))).toEqual([8, 10]);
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
