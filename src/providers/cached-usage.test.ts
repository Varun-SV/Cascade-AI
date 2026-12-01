// Each provider must read its vendor's own field for "tokens served from the
// prompt cache", and report input as the TOTAL (cached included).

import { describe, expect, it, vi } from 'vitest';
import { OpenAIProvider } from './openai.js';
import { AzureOpenAIProvider } from './azure.js';
import { AnthropicProvider } from './anthropic.js';
import { GeminiProvider } from './gemini.js';
import { MODELS } from '../constants.js';
import type { ModelInfo } from '../types.js';

const iter = (list: unknown[]) => ({ async *[Symbol.asyncIterator]() { for (const e of list) yield e; } });
const user = [{ role: 'user' as const, content: 'hi' }];
const sol = MODELS['gpt-6.2-sol']!;
// $ for 100k input / 90k cached / 2k output at gpt-6.2-sol standard rates.
const SOL_COST = 10 * 0.002 + 90 * 0.0001 + 2 * 0.01;

describe('OpenAI Chat Completions', () => {
  it('asks for usage and reads prompt_tokens_details.cached_tokens', async () => {
    const create = vi.fn(async () => iter([
      { choices: [{ delta: { content: 'hi' } }] },
      { choices: [], usage: { prompt_tokens: 100_000, completion_tokens: 2_000, prompt_tokens_details: { cached_tokens: 90_000 } } },
    ]));
    const p = new OpenAIProvider({ type: 'openai', apiKey: 'sk' }, sol);
    (p as unknown as { client: unknown }).client = { chat: { completions: { create } } };
    const r = await p.generateStream({ messages: user }, () => {});
    const params = (create.mock.calls[0] as unknown[])[0] as Record<string, unknown>;
    expect(params['stream_options']).toEqual({ include_usage: true });
    expect(r.usage.inputTokens).toBe(100_000);
    expect(r.usage.cachedInputTokens).toBe(90_000);
    expect(r.usage.estimatedCostUsd).toBeCloseTo(SOL_COST, 8);
  });
});

describe('OpenAI Responses (also Azure and the ChatGPT-plan provider, which share the path)', () => {
  const completed = { type: 'response.completed', response: { usage: { input_tokens: 100_000, output_tokens: 2_000, input_tokens_details: { cached_tokens: 90_000 } } } };
  const tool = { name: 'read_file', description: 'r', inputSchema: { type: 'object', properties: {} } };

  it('reads input_tokens_details.cached_tokens', async () => {
    const model: ModelInfo = { ...MODELS['gpt-6.1-sol']! };
    const p = new OpenAIProvider({ type: 'openai', apiKey: 'sk' }, model);
    (p as unknown as { client: unknown }).client = { responses: { create: vi.fn(async () => iter([completed])) } };
    const r = await p.generateStream({ messages: user, tools: [tool] }, () => {});
    expect(r.usage.cachedInputTokens).toBe(90_000);
    expect(r.usage.inputTokens).toBe(100_000);
    expect(r.usage.estimatedCostUsd).toBeCloseTo(SOL_COST, 8);
  });

  it('the Azure provider (Chat Completions transport) reports it too', async () => {
    const model: ModelInfo = { ...MODELS['gpt-6.1-sol']!, provider: 'azure', id: 'sol-prod', baseModelId: 'gpt-6.1-sol', pricingUnknown: false, cachedInputCostPer1kTokens: 0.0001 };
    const p = new AzureOpenAIProvider({ type: 'azure', apiKey: 'k', baseUrl: 'https://r.openai.azure.com', deploymentName: 'sol-prod' }, model);
    const create = vi.fn(async () => iter([
      { choices: [], usage: { prompt_tokens: 100_000, completion_tokens: 2_000, prompt_tokens_details: { cached_tokens: 90_000 } } },
    ]));
    (p as unknown as { client: unknown }).client = { chat: { completions: { create } } };
    const r = await p.generateStream({ messages: user }, () => {});
    expect(r.usage.cachedInputTokens).toBe(90_000);
    expect(r.usage.estimatedCostUsd).toBeCloseTo(SOL_COST, 8);
  });
});

describe('Anthropic', () => {
  it('counts cache reads and writes in the input total and discounts only the reads', async () => {
    const model: ModelInfo = { ...MODELS['claude-sonnet-5-5']! };
    const p = new AnthropicProvider({ type: 'anthropic', apiKey: 'k' }, model);
    const stream = Object.assign(iter([
      { type: 'message_start', message: { usage: { input_tokens: 1_000, cache_read_input_tokens: 80_000, cache_creation_input_tokens: 5_000, output_tokens: 1 } } },
      { type: 'message_delta', usage: { output_tokens: 2_000 } },
    ]), { finalMessage: async () => ({ content: [], stop_reason: 'end_turn' }) });
    (p as unknown as { client: unknown }).client = { messages: { stream: () => stream } };
    const r = await p.generateStream({ messages: user }, () => {});
    expect(r.usage.inputTokens).toBe(86_000);
    expect(r.usage.cachedInputTokens).toBe(80_000);
    // Sonnet 5.5: $2 in / $0.10 cached / $10 out per 1M.
    expect(r.usage.estimatedCostUsd).toBeCloseTo(6 * 0.002 + 80 * 0.0001 + 2 * 0.01, 6);
  });
});

describe('Gemini', () => {
  it('reads usageMetadata.cachedContentTokenCount (promptTokenCount already includes it)', async () => {
    const model: ModelInfo = { ...MODELS['gemini-3.1-pro-preview']!, provider: 'gemini' };
    const p = new GeminiProvider({ type: 'gemini', apiKey: 'k' }, model);
    (p as unknown as { client: unknown }).client = {
      models: { generateContentStream: vi.fn(async () => iter([
        { candidates: [{ content: { parts: [{ text: 'x' }] }, finishReason: 'STOP' }],
          usageMetadata: { promptTokenCount: 50_000, candidatesTokenCount: 1_000, cachedContentTokenCount: 40_000 } },
      ])) },
    };
    const r = await p.generateStream({ messages: user }, () => {});
    expect(r.usage.inputTokens).toBe(50_000);
    expect(r.usage.cachedInputTokens).toBe(40_000);
  });
});
