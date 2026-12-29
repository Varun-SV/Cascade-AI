// Whoever shows an answer while it is written has to know where a reply begins, and whether it can begin
// inside its thinking: a chat template may have opened that in the prompt, and only the closing tag shows it.
import { describe, expect, it, vi } from 'vitest';
import { CascadeRouter } from './index.js';
import type { CascadeConfig, GenerateResult, ModelInfo, ProviderType, StreamChunk } from '../../types.js';

interface Reply { text: string; tokens?: number; finishReason?: GenerateResult['finishReason'] }

let server = 0;
/** A router with one model that gives these replies, in pieces of six. The server is a new one, unless named. */
async function ask(provider: ProviderType, replies: Reply[], baseUrl = `https://own-${++server}.example/v1`) {
  const router = new CascadeRouter();
  (router as unknown as Record<string, unknown>)['detectAvailableProviders'] = vi.fn().mockResolvedValue(new Set());
  await router.init({ providers: [{ type: provider, baseUrl, apiKey: 'x' }], models: {}, tools: { allowedTools: [] } } as unknown as CascadeConfig);
  const model = {
    id: 'own-1', name: 'Own', provider, contextWindow: 128_000, isVisionCapable: false, inputCostPer1kTokens: 0, outputCostPer1kTokens: 0,
    maxOutputTokens: 1_000, supportsStreaming: true, isLocal: false,
  } as ModelInfo;
  const next = (): GenerateResult => {
    const { text, tokens = 5, finishReason = 'stop' } = replies.shift()!;
    return { content: text, finishReason, usage: { inputTokens: 1, outputTokens: tokens, totalTokens: 1 + tokens, estimatedCostUsd: 0 } };
  };
  const internals = router as unknown as { tierModels: Map<string, ModelInfo>; providers: Map<string, unknown> };
  internals.tierModels.set('T3', model);
  internals.providers.set(`${provider}:own-1`, {
    generate: async () => next(),
    generateStream: async (_o: unknown, onChunk: (c: StreamChunk) => void) => {
      const result = next();
      onChunk({ text: '' });
      for (const text of result.content.match(/[\s\S]{1,6}/g) ?? []) onChunk({ text });
      return result;
    },
  });
  const options = { messages: [{ role: 'user', content: 'hi' }], maxTokens: 100 } as never;
  return {
    baseUrl,
    /** A small call beside the answer, as the size check is. */
    small: () => router.generate('T3', options),
    /** What each chunk of an answer says of its beginning. */
    stream: async () => {
      const begins: Array<StreamChunk['begins']> = [];
      await router.generate('T3', options, (c) => begins.push(c.begins));
      return begins;
    },
  };
}

describe('the beginning of a reply', () => {
  it('is on the first text of each, and on no other chunk', async () => {
    const { stream } = await ask('anthropic', [{ text: '\n\n\n\n\n\nHello there' }, { text: 'Again' }]);
    expect(await stream()).toEqual([undefined, 'marked', undefined]);
    expect(await stream()).toEqual(['marked']);
  });

  it('may be a thought without a tag on a server of somebody\'s own, until a whole reply has shown it is not', async () => {
    for (const provider of ['openai-compatible', 'ollama', 'openrouter'] as const) {
      const own = await ask(provider, [{ text: 'small' }, { text: 'Hello' }]);
      const fresh = await ask(provider, [{ text: 'Hello' }, { text: 'Hello' }]);
      await own.small();
      expect(await own.stream(), provider).toEqual(['marked']);
      expect([await fresh.stream(), await fresh.stream()], provider).toEqual([['unmarked'], ['marked']]);
      // Another run there, of whoever: it is the server's template.
      expect(await (await ask(provider, [{ text: 'Hello' }], own.baseUrl)).stream(), provider).toEqual(['marked']);
    }
  });

  it('stays unknown where thinking came without its tag, and becomes so again when it does', async () => {
    const thought = { text: 'I weigh it.\n</think>\n\nYes' };
    const { small, stream } = await ask('openai-compatible', [thought, thought, { text: 'Yes' }, thought, { text: 'Yes' }]);
    await small();
    expect((await stream())[0]).toBe('unmarked');
    await small();
    expect((await stream())[0]).toBe('marked');
    expect((await stream())[0]).toBe('unmarked');
  });

  it('learns nothing from a reply that was cut short: it may have been a thought still', async () => {
    const { small, stream } = await ask('ollama', [
      { text: 'I weigh', finishReason: 'length' }, { text: 'I weigh', tokens: 100 }, { text: '  ' }, { text: 'Yes' },
    ]);
    for (let i = 0; i < 3; i++) await small();
    expect(await stream()).toEqual(['unmarked']);
  });
});
