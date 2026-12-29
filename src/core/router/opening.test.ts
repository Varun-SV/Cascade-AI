// Whoever shows an answer while it is written has to know where a reply begins, and whether it can begin
// inside its thinking: a chat template may have opened that in the prompt, and only the closing tag shows it.
import { describe, expect, it, vi } from 'vitest';
import { CascadeRouter } from './index.js';
import type { CascadeConfig, GenerateResult, ModelInfo, ProviderType, StreamChunk } from '../../types.js';
import { ReasoningStream } from '../../utils/reasoning.js';

/** A router with one model that gives these replies, in pieces of six. */
async function ask(provider: ProviderType, replies: string[]) {
  const router = new CascadeRouter();
  (router as unknown as Record<string, unknown>)['detectAvailableProviders'] = vi.fn().mockResolvedValue(new Set());
  await router.init({ providers: [{ type: provider, baseUrl: 'https://own.example/v1', apiKey: 'x' }], models: {}, tools: { allowedTools: [] } } as unknown as CascadeConfig);
  const model = {
    id: 'own-1', name: 'Own', provider, contextWindow: 128_000, isVisionCapable: false, inputCostPer1kTokens: 0, outputCostPer1kTokens: 0,
    maxOutputTokens: 1_000, supportsStreaming: true, isLocal: false,
  } as ModelInfo;
  const next = (): GenerateResult => ({
    content: replies.shift()!, finishReason: 'stop', usage: { inputTokens: 1, outputTokens: 5, totalTokens: 6, estimatedCostUsd: 0 },
  });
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
    /** A small call beside the answer, as the size check is. */
    small: () => router.generate('T3', options),
    /** The chunks of an answer. */
    stream: async () => {
      const chunks: StreamChunk[] = [];
      await router.generate('T3', options, (c) => chunks.push(c));
      return chunks;
    },
  };
}

describe('the beginning of a reply', () => {
  it('is on the first text of each, and on no other chunk', async () => {
    const { stream } = await ask('anthropic', ['\n\n\n\n\n\nHello there', 'Again']);
    expect((await stream()).map((c) => c.begins)).toEqual([undefined, 'marked', undefined]);
    expect((await stream()).map((c) => c.begins)).toEqual(['marked']);
  });

  it('may be a thought without a tag on a server of somebody\'s own, whatever the replies before it were', async () => {
    for (const provider of ['openai-compatible', 'ollama', 'openrouter'] as const) {
      const { small, stream } = await ask(provider, ['{"size":"small"}', 'Hello', 'SECRET I weigh it.\n</think>\n\nYes']);
      await small();
      expect((await stream())[0]!.begins, provider).toBe('unmarked');
      // Read as the stream of /v1 reads it: nothing of the thought comes out.
      let read = new ReasoningStream();
      let sent = '';
      for (const { text, begins } of await stream()) {
        if (begins) read = new ReasoningStream(begins === 'unmarked');
        sent += read.push(text).answer;
      }
      expect(sent.trim(), provider).toBe('Yes');
    }
  });
});
