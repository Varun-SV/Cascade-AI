import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { validateConfig } from '../config/validate.js';
import { Cascade } from '../core/cascade.js';
import { classifyProviderError, describeProviderError, enrichProviderError } from '../core/router/provider-errors.js';
import type { CascadeConfig, ModelInfo } from '../types.js';
import { buildTokenUsage } from '../utils/cost.js';
import { openRouterChoices, openRouterModels } from './openrouter/catalog.js';
import { OpenRouterError, openRouterErrorFrom } from './openrouter/errors.js';

const net = vi.hoisted(() => ({ fetch: undefined as unknown }));
vi.mock('../utils/net.js', async (original) => ({ ...(await original<object>()), nodeHttpFetch: (...args: unknown[]) => (net.fetch as (...a: unknown[]) => unknown)(...args) }));

const entry = (id: string, prompt = '0', completion = '0', more: Record<string, unknown> = {}) => ({
  id, name: id, context_length: 262_144, supported_parameters: ['tools', 'max_tokens'], expiration_date: null,
  architecture: { input_modalities: ['text'], output_modalities: ['text'] }, pricing: { prompt, completion }, top_provider: { max_completion_tokens: 131_072 }, ...more,
});
const sees = { architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] } };

/** As the list is: the newest first, free copies beside what they are copies of, and much that is not for a chat. */
const LIST = [
  entry('newlab/just-out', '0.000001', '0.000002'),
  entry('tiny/one-1b:free'),
  entry('z-ai/glm-5.3:free'), entry('z-ai/glm-5.3', '0.00000045', '0.000002'),
  entry('nvidia/nemotron-3-ultra-550b-a55b:free'), entry('nvidia/nemotron-3-ultra-550b-a55b', '0.0000003', '0.0000012'),
  entry('google/gemma-4-31b-it:free', '0', '0', sees), entry('google/gemma-4-31b-it', '0.00000007', '0.00000012', sees),
  entry('some/small-window:free', '0', '0', { context_length: 8_000 }),
  entry('some/no-tools:free', '0', '0', { supported_parameters: ['max_tokens'] }),
  entry('anthropic/claude-opus-5.5', '0.000004', '0.00002', { ...sees, pricing: { prompt: '0.000004', completion: '0.00002', input_cache_read: '0.0000004' } }),
  entry('openai/gpt-6-luna', '0.0000001', '0.0000004', sees), entry('openai/gpt-6-luna:batch', '0.00000005', '0.0000002'),
  entry('~anthropic/claude-opus-latest', '0.000004', '0.00002'),
  entry('openrouter/auto', '-1', '-1'), entry('openrouter/free'),
  entry('google/lyria-4', '0', '0', { pricing: { prompt: '0', completion: '0', request: '0.1' }, architecture: { input_modalities: ['text'], output_modalities: ['text', 'audio'] } }),
  entry('unclear/nothing-asked'), entry('gone/last-year', '0.000001', '0.000001', { expiration_date: '2026-01-01' }),
  null, { id: 7 },
];
const plain = (model: ModelInfo): string => { expect(model.id).toBe(`openrouter:${model.baseModelId}`); return model.baseModelId!; };
const ids = (models: readonly ModelInfo[]): string[] => models.map(plain);

describe("OpenRouter's list", () => {
  it('leaves only what is free to an account without credits', () => {
    expect(ids(openRouterModels(LIST, true)).sort()).toEqual(['google/gemma-4-31b-it:free', 'nvidia/nemotron-3-ultra-550b-a55b:free', 'openrouter/free', 'some/no-tools:free', 'some/small-window:free', 'tiny/one-1b:free', 'z-ai/glm-5.3:free']);
  });

  it('leaves out other names, other ways to be billed, what is no chat, and what costs an unknown sum', () => {
    const paid = ids(openRouterModels(LIST, false));
    expect(paid).toContain('anthropic/claude-opus-5.5');
    for (const id of ['openai/gpt-6-luna:batch', '~anthropic/claude-opus-latest', 'openrouter/auto', 'google/lyria-4', 'unclear/nothing-asked', 'gone/last-year']) expect(paid).not.toContain(id);
  });

  it('takes the abilities, limits and prices from it', () => {
    expect(openRouterModels(LIST, false).find((m) => plain(m) === 'anthropic/claude-opus-5.5')).toMatchObject({
      provider: 'openrouter', contextWindow: 262_144, maxOutputTokens: 32_000, isVisionCapable: true, supportsToolUse: true, isLocal: false, pricingUnknown: false,
      inputCostPer1kTokens: 0.004, outputCostPer1kTokens: 0.02, cachedInputCostPer1kTokens: expect.closeTo(0.0004, 9) as number,
    });
  });

  it('lets only free models stand in for a free one, and ones that see for one that sees', () => {
    const free = openRouterModels(LIST, false);
    const of = (id: string) => free.find((m) => plain(m) === id)?.standIns?.map((other) => other.id);
    // What the same model costs where it isn't free says which is better. None without tools or with little room.
    expect(of('z-ai/glm-5.3:free')).toEqual(['nvidia/nemotron-3-ultra-550b-a55b:free', 'google/gemma-4-31b-it:free', 'tiny/one-1b:free']);
    expect(of('google/gemma-4-31b-it:free')).toBeUndefined();
    expect(of('anthropic/claude-opus-5.5')).toBeUndefined();
    expect(free.flatMap((m) => m.standIns ?? []).every(({ id }) => id.endsWith(':free'))).toBe(true);
  });

  it('costs nothing where it is free, and is priced where it is not', () => {
    const [glm, opus] = ['z-ai/glm-5.3:free', 'anthropic/claude-opus-5.5'].map((id) => openRouterModels(LIST, false).find((m) => plain(m) === id)!);
    expect(buildTokenUsage(1000, 1000, glm!)).toMatchObject({ estimatedCostUsd: 0 });
    expect(buildTokenUsage(1000, 1000, glm!).costUnknown).toBeFalsy();
    expect(buildTokenUsage(1000, 1000, opus!).estimatedCostUsd).toBeCloseTo(0.024, 6);
  });

  it("follows the tier's own order with credits, whatever is newest", () => {
    const models = openRouterModels(LIST, false);
    expect(ids(openRouterChoices(models, ['gpt-6-luna', 'claude-haiku-5-5', 'claude-opus-5-5'], () => 0))).toEqual(['openai/gpt-6-luna', 'anthropic/claude-opus-5.5']);
  });

  it('takes the best free ones that can use tools without credits, and none that is clearly weaker', () => {
    const score = (m: ModelInfo): number => ({ 'z-ai/glm-5.3:free': 0.8, 'nvidia/nemotron-3-ultra-550b-a55b:free': 0.76, 'some/no-tools:free': 0.95, 'some/small-window:free': 0.94, 'openrouter/free': 0.9 })[plain(m)] ?? 0.6;
    const chosen = ids(openRouterChoices(openRouterModels(LIST, true), ['claude-opus-5-5'], score));
    expect(chosen).toEqual(['z-ai/glm-5.3:free', 'nvidia/nemotron-3-ultra-550b-a55b:free']);
    expect(ids(openRouterChoices(openRouterModels([entry('openrouter/free')], true), [], () => 0))).toEqual(['openrouter/free']);
  });
});

describe('what OpenRouter refuses', () => {
  const NOW = Date.parse('2026-12-26T12:00:00Z');
  const refused = (status: number, message: string, metadata: Record<string, unknown> = {}, headers: Record<string, string> = {}) =>
    Object.assign(new Error(`${status} ${message}`), { status, headers: new Headers(headers), error: { code: status, message, metadata } });
  it.each([
    [refused(429, 'Rate limit exceeded: free-models-per-day'), 'quota_exhausted', /free requests.*used up.*00:00 UTC/],
    [refused(429, 'Rate limit exceeded', {}, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(NOW + 12 * 3600_000) }), 'quota_exhausted', /free requests.*used up/],
    [refused(429, 'Rate limit exceeded', {}, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(NOW + 40_000) }), 'rate_limit', /no more requests for the moment/],
    [refused(429, 'Provider returned error', { provider_code: 429 }), 'rate_limit', /for the moment/],
    [refused(402, 'Insufficient credits', { limit_source: 'openrouter_credits' }), 'quota_exhausted', /no credit.*settings\/credits/],
    [refused(402, 'This request would exceed your available credits', { limit_source: 'openrouter_in_flight_budget' }, { 'retry-after': '7' }), 'rate_limit', /under way/],
    [refused(402, 'Key limit', { limit_source: 'openrouter_key_limit' }), 'quota_exhausted', /limit set on this OpenRouter key/],
    [refused(403, 'Your chosen model requires moderation and your input was flagged'), 'content_filter', /refused this request/],
    [refused(404, 'No endpoints found matching your data policy'), 'model_unavailable', /privacy settings.*settings\/privacy/],
  ])('is told as what it is (%#)', (thrown, kind, words) => {
    const error = openRouterErrorFrom(thrown, NOW);
    const classified = classifyProviderError(error);
    expect(classified.kind).toBe(kind);
    expect(describeProviderError(classified)).toMatch(words);
    if (error instanceof OpenRouterError && error.kind !== 'free_day_used') expect(describeProviderError(classified)).toContain(thrown.error.message);
    // The stages after the router classify what it threw again.
    expect(classifyProviderError(enrichProviderError(error, classified)).kind).toBe(kind);
  });

  it('leaves the rest as it was', () => {
    for (const other of [refused(401, 'User not found.'), refused(404, 'No such model'), refused(500, 'oops'), new Error('socket hang up'), 'text', null]) expect(openRouterErrorFrom(other)).toBe(other);
    expect(classifyProviderError(openRouterErrorFrom(refused(401, 'User not found.'))).kind).toBe('auth');
  });
});

describe('a run on nothing but an OpenRouter account', () => {
  let dir: string;
  let asked: Array<{ path: string; auth: string | null; body?: Record<string, unknown> }>;
  /** Another for each test: what a key may use is remembered for a while. */
  let key = 'sk-or-v1-0';
  let account: { free: boolean; answers?: (body: Record<string, unknown>) => Response; list?: unknown[] };
  const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const sse = (model: string): Response => {
    const chunk = (delta: object, finish: string | null = null, more: object = {}): string => `data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 1, model, choices: [{ index: 0, delta, finish_reason: finish }], ...more })}\n\n`;
    return new Response(chunk({ role: 'assistant', content: 'Hello ' }) + chunk({ content: 'there.' }) + chunk({}, 'stop', { usage: { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 } }) + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
  };


  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openrouter-run-'));
    vi.stubEnv('CASCADE_GLOBAL_DIR', dir);
    vi.stubGlobal('fetch', async () => { throw new Error('no network in this test'); });
    asked = [];
    key = `sk-or-v1-${Number(key.slice(9)) + 1}`;
    account = { free: true };
    net.fetch = async (input: string | URL, init: RequestInit = {}) => {
      const url = new URL(String(input));
      if (url.origin !== 'https://openrouter.ai') throw new Error(`asked ${url.origin}`);
      const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
      asked.push({ path: url.pathname.replace('/api/v1', ''), auth: new Headers(init.headers).get('authorization'), ...(body ? { body } : {}) });
      if (new Headers(init.headers).get('authorization') !== `Bearer ${key}`) return json({ error: { message: 'User not found.', code: 401 } }, 401);
      if (url.pathname.endsWith('/key')) return json({ data: { is_free_tier: account.free } });
      if (url.pathname.endsWith('/models/user')) return json({ data: account.list ?? LIST });
      return account.answers?.(body!) ?? sse(`${String(body!['model']).replace(':free', '')}-20261101`);
    };
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); fs.rmSync(dir, { recursive: true, force: true }); });

  async function say(prompt: string, how: { apiKey?: string; fastAnswerModel?: string } = {}) {
    const cascade = new Cascade(validateConfig({ providers: [{ type: 'openrouter', apiKey: how.apiKey ?? key, baseUrl: 'https://elsewhere.example/v1' }] }) as CascadeConfig, dir);
    const result = await cascade.run({ prompt, workspacePath: dir, fastAnswer: true, fastAnswerModel: how.fastAnswerModel });
    return { result, why: cascade.getDecisionLog().map((one) => JSON.stringify(one)).join('\n') };
  }
  const chats = () => asked.filter((one) => one.path === '/chat/completions');

  it('is free on a free account: a free model, free stand-ins, no cost', async () => {
    const { result } = await say('Hi');
    expect(result.output).toBe('Hello there.');
    expect(result.usage.estimatedCostUsd).toBe(0);
    expect(chats()).toHaveLength(1);
    expect(chats()[0]!.body).toMatchObject({ model: 'z-ai/glm-5.3:free', models: ['z-ai/glm-5.3:free', 'nvidia/nemotron-3-ultra-550b-a55b:free', 'google/gemma-4-31b-it:free'] });
  });

  it('takes the models it would take with keys of the makers once there are credits', async () => {
    account.free = false;
    await say('Hi');
    expect(chats()[0]!.body!['model']).toMatch(/^(anthropic\/claude-opus-5\.5|openai\/gpt-6-luna)$/);
    expect(chats()[0]!.body).not.toHaveProperty('models');
  });

  it.each(['nvidia/nemotron-3-ultra-550b-a55b:free', 'nvidia/nemotron-3-ultra-550b-a55b-20260311'])('names the stand-in that answered (%s), not the busy model', async (by) => {
    account.answers = () => sse(by);
    const cascade = new Cascade(validateConfig({ providers: [{ type: 'openrouter', apiKey: key }] }) as CascadeConfig, dir);
    const served: unknown[] = [];
    cascade.on('tier:status', (e: { model?: string }) => { if (e.model) served.push(e.model); });
    const { usage } = await cascade.run({ prompt: 'Hi', workspacePath: dir, fastAnswer: true });
    expect(served.at(-1)).toBe('openrouter:openrouter:nvidia/nemotron-3-ultra-550b-a55b:free');
    // And its tokens are its own in the figures that are kept of a run.
    expect(usage.totalTokens).toBe(13);
    expect(cascade.getRouter().getStats().tokensByTierModel).toEqual({ T2: { 'openrouter:openrouter:nvidia/nemotron-3-ultra-550b-a55b:free': 13 } });
  });

  it('names only stand-ins that can hold the request and the answer', async () => {
    const window = (context_length: number, most = 131_072) => ({ context_length, top_provider: { max_completion_tokens: most } });
    account.list = [
      entry('z-ai/glm-5.3:free', '0', '0', window(1_048_576)), entry('z-ai/glm-5.3', '0.00000045', '0.000002'),
      entry('short/answers:free', '0', '0', window(1_000_000, 1_000)), entry('short/answers', '0.000001', '0.000009'),
      entry('small/window:free', '0', '0', window(64_000)), entry('small/window', '0.000001', '0.000008'),
      entry('large/window:free', '0', '0', window(1_000_000)), entry('large/window', '0.000001', '0.000001'),
    ];
    const standIns = async (prompt: string) => { asked = []; await say(prompt, { fastAnswerModel: 'openrouter:z-ai/glm-5.3:free' }); return (chats()[0]!.body!['models'] as string[]).slice(1); };
    expect(await standIns('Hi')).toContain('small/window:free');
    expect(await standIns('word '.repeat(60_000))).toEqual(['large/window:free']);
    expect(await standIns('Hi')).not.toContain('short/answers:free');
    expect(chats()[0]!.body!['max_tokens'] ?? chats()[0]!.body!['max_completion_tokens']).toBeGreaterThan(1_000);
  });

  it("goes on with credits when the day's free requests are gone, and with free models when the credits are", async () => {
    account.free = false;
    const free = (body: Record<string, unknown>): boolean => String(body['model']).endsWith(':free');
    const models = () => chats().map((one) => one.body!['model']);
    account.answers = (body) => (free(body) ? json({ error: { code: 429, message: 'Rate limit exceeded: free-models-per-day' } }, 429) : sse(String(body['model'])));
    expect((await say('Hi', { fastAnswerModel: 'openrouter:z-ai/glm-5.3:free' })).result.output).toBe('Hello there.');
    // One of those it would choose for the tier, not whichever is listed first.
    expect(models()).toEqual(['z-ai/glm-5.3:free', expect.stringMatching(/^(anthropic\/claude-opus-5\.5|openai\/gpt-6-luna)$/)]);
    asked = [];
    account.answers = (body) => (free(body) ? sse(String(body['model'])) : json({ error: { code: 402, message: 'Insufficient credits' } }, 402));
    expect((await say('Hi')).result.output).toBe('Hello there.');
    expect(models()).toEqual([expect.not.stringContaining(':free'), 'z-ai/glm-5.3:free']);
  });

  it('asks once and no more when the free requests of the day are gone', async () => {
    account.answers = () => json({ error: { code: 429, message: 'Rate limit exceeded: free-models-per-day' } }, 429);
    await say('Hi').catch(() => undefined);
    expect(chats()).toHaveLength(1);
  });

  it.each([
    ["the day's free requests are used up", () => json({ error: { code: 429, message: 'Rate limit exceeded: free-models-per-day' } }, 429), /free requests at OpenRouter are used up/],
    ['the account is out of credit', () => json({ error: { code: 402, message: 'Insufficient credits' } }, 402), /no credit for this model/],
  ])('says it when %s', async (_what, answers, words) => {
    account.answers = answers;
    await expect(say('Hi').then(({ result }) => { throw new Error(result.output); })).rejects.toThrow(words);
  });

  it('says it when the key is refused, and when nothing is left to use', async () => {
    await expect(say('Hi', { apiKey: 'sk-or-v1-old' })).rejects.toThrow('OpenRouter refused the API key');
    account.list = [entry('anthropic/claude-opus-5.5', '0.000004', '0.00002')];
    await expect(say('Hi')).rejects.toThrow(/no free model.*settings\/privacy/);
    expect(chats()).toHaveLength(0);
  });

  it("does not ask for a chosen model that is not on the account's list, and says why", async () => {
    const pinned = async () => {
      const cascade = new Cascade(validateConfig({ providers: [{ type: 'openrouter', apiKey: key }], models: { t2: 'openrouter:anthropic/claude-opus-5.5' } }) as CascadeConfig, dir);
      await cascade.run({ prompt: 'Hi', workspacePath: dir, fastAnswer: true });
    };
    await expect(pinned()).rejects.toThrow(/"anthropic\/claude-opus-5\.5", which is chosen for T2, is not among the models your OpenRouter account may use.*need credits.*Auto/);
    expect(chats()).toHaveLength(0);
  });

  it('uses the model a person chose', async () => {
    await say('Hi', { fastAnswerModel: 'openrouter:google/gemma-4-31b-it:free' });
    expect(chats()[0]!.body!['model']).toBe('google/gemma-4-31b-it:free');
  });
});
