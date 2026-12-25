import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { TpmLimiter, limitIn, sleepUnlessAborted, waitBefore } from './tpm-limiter.js';

describe('TpmLimiter', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('allows requests within the per-minute budget without waiting', async () => {
    const limiter = new TpmLimiter({ openai: 1000 });
    await limiter.acquire('openai', 400);
    await limiter.acquire('openai', 500);
    // Remaining should be ~100
    const snap = limiter.snapshot();
    expect(snap['openai']!.available).toBeLessThanOrEqual(100);
  });

  it('refills the bucket over time', async () => {
    const limiter = new TpmLimiter({ openai: 600 }); // 10/sec
    await limiter.acquire('openai', 600);
    expect(limiter.snapshot()['openai']!.available).toBeLessThan(10);

    vi.setSystemTime(Date.now() + 30_000); // 30s → +300 tokens
    const snap = limiter.snapshot();
    expect(snap['openai']!.available).toBeGreaterThanOrEqual(290);
    expect(snap['openai']!.available).toBeLessThanOrEqual(310);
  });

  it('skips limiting when TPM is Infinity (ollama default)', async () => {
    const limiter = new TpmLimiter();
    const start = Date.now();
    await limiter.acquire('ollama', 10_000_000);
    expect(Date.now()).toBe(start); // no wait
  });

  it('refund returns unused tokens to the bucket', async () => {
    const limiter = new TpmLimiter({ openai: 1000 });
    await limiter.acquire('openai', 500);
    limiter.refund('openai', 200);
    expect(limiter.snapshot()['openai']!.available).toBeGreaterThanOrEqual(700);
  });

  it('setLimit adjusts both the cap and the available budget', () => {
    const limiter = new TpmLimiter({ openai: 1000 });
    limiter.setLimit('openai', 500);
    const snap = limiter.snapshot();
    expect(snap['openai']!.tokensPerMinute).toBe(500);
    expect(snap['openai']!.available).toBeLessThanOrEqual(500);
  });

  it('holds nobody back until a provider says it is too much', async () => {
    const limiter = new TpmLimiter();
    const start = Date.now();
    for (let i = 0; i < 50; i++) await limiter.acquire('openai', 128_000);
    expect(Date.now()).toBe(start);
    limiter.slowDown('openai');
    let through = 0;
    for (let i = 0; i < 3; i++) void limiter.acquire('openai', 5_000).then(() => { through++; });
    await vi.advanceTimersByTimeAsync(9_000);
    expect(through).toBe(0); // it was just refused: from empty
    await vi.advanceTimersByTimeAsync(25_000);
    expect(through).toBe(3);
    await limiter.acquire('anthropic', 1_000_000); // of that provider's calls only
  });

  it('keeps to the lower one of what the user set and what the provider names', async () => {
    const limiter = new TpmLimiter({ openai: 200_000 });
    const limit = () => limiter.snapshot()['openai']!.tokensPerMinute;
    limiter.slowDown('openai'); // names none: the user's stands
    expect(limit()).toBe(200_000);
    limiter.slowDown('openai', 1_000);
    expect(limit()).toBe(1_000);
    limiter.slowDown('openai'); // says nothing new
    expect(limit()).toBe(1_000);
    limiter.slowDown('openai', 500_000); // a larger account since: up to the user's own
    expect(limit()).toBe(200_000);
  });

  it('paces to the limit the provider names, and never past the one the user set', async () => {
    const limiter = new TpmLimiter({ anthropic: 1_000 });
    limiter.slowDown('openai', 200_000);
    limiter.slowDown('anthropic', 200_000);
    expect(limiter.snapshot()).toMatchObject({ openai: { tokensPerMinute: 200_000, available: 0 }, anthropic: { tokensPerMinute: 1_000, available: 0 } });
  });

  it('counts what a call used, not the longest answer it could have given', async () => {
    const limiter = new TpmLimiter({ openai: 10_000 });
    await limiter.acquire('openai', 4_608);
    limiter.settle('openai', 4_608, 700);
    expect(limiter.snapshot()['openai']!.available).toBe(9_300);
    await limiter.acquire('openai', 4_608);
    limiter.settle('openai', 4_608, 12_000); // a long prompt: what follows waits for it
    expect(limiter.snapshot()['openai']!.available).toBe(-2_700);
  });
});

describe('a call larger than the limit', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('sets aside all there is, and no more is given back for it than that', async () => {
    const limiter = new TpmLimiter({ openai: 1_000 });
    const setAside = await limiter.acquire('openai', 4_608);
    expect(setAside).toBe(1_000);
    limiter.settle('openai', setAside, 700);
    expect(limiter.snapshot()['openai']!.available).toBe(300);
  });

  it('that went out before there was a limit sets nothing aside: what it used counts', async () => {
    const limiter = new TpmLimiter();
    const setAside = await limiter.acquire('openai', 4_608);
    expect(setAside).toBe(0);
    limiter.slowDown('openai', 60_000);
    limiter.settle('openai', setAside, 700);
    expect(limiter.snapshot()['openai']!.available).toBe(-700);
  });

  it('goes through once the limit is lowered while it waits', async () => {
    const limiter = new TpmLimiter();
    limiter.slowDown('openai', 600_000);
    let setAside = 0;
    void limiter.acquire('openai', 128_000).then((n) => { setAside = n; });
    limiter.slowDown('openai'); // names no limit: the careful one
    await vi.advanceTimersByTimeAsync(130_000);
    expect(setAside).toBe(30_000);
  });
});

it('does not wait at all once it has been stopped', async () => {
  const stopped = new AbortController();
  stopped.abort();
  const before = Date.now();
  await sleepUnlessAborted(5_000, stopped.signal);
  expect(Date.now() - before).toBeLessThan(1_000);
}, 2_000);

describe('the limit a refusal names', () => {
  it('is read from the headers of OpenAI and Anthropic, and is none where there is none', () => {
    const refused = (headers: unknown) => Object.assign(new Error('429'), { status: 429, headers });
    expect(limitIn(refused(new Headers({ 'x-ratelimit-limit-tokens': '200000' })))).toBe(200_000);
    expect(limitIn(refused({ 'Anthropic-Ratelimit-Tokens-Limit': '80000' }))).toBe(80_000);
    expect(limitIn(refused({ 'anthropic-ratelimit-input-tokens-limit': '50000' }))).toBe(50_000);
    for (const e of [refused(new Headers()), refused({ 'x-ratelimit-limit-tokens': '0' }), refused(undefined), new Error('429'), null, 'x']) expect(limitIn(e)).toBeUndefined();
  });

  it('says how long to wait, or a little longer each time where it does not, and never more than a minute', () => {
    const refused = (after?: string) => Object.assign(new Error('429'), { headers: new Headers(after ? { 'retry-after': after } : {}) });
    expect([1, 2, 3].map((n) => waitBefore(n, refused()))).toEqual([2_000, 8_000, 32_000]);
    expect([waitBefore(1, refused('7')), waitBefore(1, refused('900')), waitBefore(2, refused('Wed, 21 Oct 2026 07:28:00 GMT'))]).toEqual([7_000, 60_000, 8_000]);
  });
});

describe('cancellation', () => {
  it('stops waiting when the signal aborts, instead of sitting out the refill', async () => {
    // A caller can be held here for most of a refill interval. When the run
    // that was waiting has already been cancelled or has spent its budget,
    // waiting out the window admits a call that is thrown away immediately.
    const limiter = new TpmLimiter({ anthropic: 1_000 });
    await limiter.acquire('anthropic', 1_000);          // drain the bucket

    const ac = new AbortController();
    const blocked = limiter.acquire('anthropic', 1_000, ac.signal);
    ac.abort(new Error('run budget spent'));
    await expect(blocked).rejects.toThrow('run budget spent');
  });

  it('refuses immediately when the signal is already aborted', async () => {
    const limiter = new TpmLimiter({ anthropic: 1_000 });
    await expect(limiter.acquire('anthropic', 10, AbortSignal.abort(new Error('gone'))))
      .rejects.toThrow('gone');
  });

  it('is unaffected when no signal is supplied', async () => {
    const limiter = new TpmLimiter({ anthropic: 1_000 });
    await expect(limiter.acquire('anthropic', 10)).resolves.toBe(10);
  });
});
