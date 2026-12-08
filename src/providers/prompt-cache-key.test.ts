// prompt_cache_key: sent to OpenAI's own API, so one worker's turns land where
// their shared prefix is cached; never to servers that may refuse the field.

import { describe, expect, it, vi } from 'vitest';
import { OpenAIProvider } from './openai.js';
import { MODELS } from '../constants.js';
import type { ModelInfo } from '../types.js';

const iter = (list: unknown[]) => ({ async *[Symbol.asyncIterator]() { for (const e of list) yield e; } });
const user = [{ role: 'user' as const, content: 'hi' }];
const done = { choices: [], usage: { prompt_tokens: 10, completion_tokens: 1 } };
const completed = { type: 'response.completed', response: { usage: { input_tokens: 10, output_tokens: 1 } } };
const tool = { name: 'read_file', description: 'r', inputSchema: { type: 'object', properties: {} } };

function chatParams(baseUrl: string | undefined, model: ModelInfo, cacheKey?: string) {
  const create = vi.fn(async () => iter([done]));
  const p = new OpenAIProvider({ type: 'openai', apiKey: 'sk', ...(baseUrl ? { baseUrl } : {}) }, model);
  (p as unknown as { client: unknown }).client = { chat: { completions: { create } } };
  return p.generateStream({ messages: user, ...(cacheKey ? { cacheKey } : {}) }, () => {})
    .then(() => (create.mock.calls[0] as unknown[])[0] as Record<string, unknown>);
}

describe('prompt_cache_key', () => {
  const sol = MODELS['gpt-6.2-sol']!;

  it('goes to OpenAI\'s own API on Chat Completions', async () => {
    expect((await chatParams(undefined, sol, 'cascade-t1-w1'))['prompt_cache_key']).toBe('cascade-t1-w1');
    expect((await chatParams('https://api.openai.com/v1', sol, 'k'))['prompt_cache_key']).toBe('k');
  });

  it('goes on the Responses route too', async () => {
    const create = vi.fn(async () => iter([completed]));
    const p = new OpenAIProvider({ type: 'openai', apiKey: 'sk' }, { ...MODELS['gpt-6.1-sol']! });
    (p as unknown as { client: unknown }).client = { responses: { create } };
    await p.generateStream({ messages: user, tools: [tool], cacheKey: 'k' }, () => {});
    expect(((create.mock.calls[0] as unknown[])[0] as Record<string, unknown>)['prompt_cache_key']).toBe('k');
  });

  it('is not sent to another server, nor when there is no key', async () => {
    expect((await chatParams('https://gateway.example.com/v1', sol, 'k'))['prompt_cache_key']).toBeUndefined();
    expect((await chatParams(undefined, { ...sol, provider: 'openai-compatible' } as ModelInfo, 'k'))['prompt_cache_key']).toBeUndefined();
    expect((await chatParams(undefined, sol))['prompt_cache_key']).toBeUndefined();
  });

  it('is cut to 64 characters', async () => {
    expect(String((await chatParams(undefined, sol, 'x'.repeat(100)))['prompt_cache_key'])).toHaveLength(64);
  });
});
