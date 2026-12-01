// Cascade must not do worse than the bare model. A side-by-side run on 13 benchmark tasks
// (Polyglot exercises and a SWE-bench issue) had the bare model pass 26/26 and Cascade
// 23/26: these are the causes it found, each pinned by a test.
import { describe, expect, it, vi } from 'vitest';
import { CascadeRouter } from './router/index.js';
import { isNoReasoningRefusal, noteNoReasoningRefused, openaiReasoningEffort } from '../providers/thinking.js';
import type { CascadeConfig, ModelInfo } from '../types.js';

function routerWith(provider: Record<string, unknown>, idleMs: number): Promise<CascadeRouter> {
  const router = new CascadeRouter();
  (router as unknown as Record<string, unknown>)['detectAvailableProviders'] = vi.fn().mockResolvedValue(new Set());
  return router.init({ providers: [], models: {}, tools: { allowedTools: [] }, cloudInferenceTimeoutMs: idleMs } as unknown as CascadeConfig).then(() => {
    const model = { id: 'fake-1', name: 'Fake', provider: 'anthropic', contextWindow: 128_000, isVisionCapable: false, inputCostPer1kTokens: 0, outputCostPer1kTokens: 0, maxOutputTokens: 1000, supportsStreaming: true, isLocal: false } as ModelInfo;
    const internals = router as unknown as { tierModels: Map<string, ModelInfo>; providers: Map<string, unknown> };
    internals.tierModels.set('T3', model);
    internals.providers.set('anthropic:fake-1', provider);
    return router;
  });
}
const done = { content: 'ok', finishReason: 'stop', usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2, estimatedCostUsd: 0 } };

describe('a long answer is not cut off; a stalled one still is (Sol timed out writing a file)', () => {
  it('a stream that keeps sending runs past the idle window', async () => {
    const router = await routerWith({
      generateStream: async (_o: unknown, onChunk: (c: { text: string }) => void) => {
        for (let i = 0; i < 8; i++) { await new Promise((r) => setTimeout(r, 30)); onChunk({ text: '' }); }
        return done;
      },
      generate: async () => { throw new Error('should not fall back'); },
    }, 100); // 240 ms of streaming: past one 100 ms idle window, under the 300 ms total cap
    await expect(router.generate('T3', { messages: [{ role: 'user', content: 'hi' }] } as never, () => {})).resolves.toMatchObject({ content: 'ok' });
  });

  it('a stream that goes quiet times out, and is not asked again without streaming', async () => {
    const plain = vi.fn(async () => done);
    const router = await routerWith({ generateStream: () => new Promise(() => {}), generate: plain }, 60);
    await expect(router.generate('T3', { messages: [{ role: 'user', content: 'hi' }] } as never, () => {})).rejects.toThrow(/timed out: nothing for/);
    expect(plain).not.toHaveBeenCalled();
  });
});

describe('"thinking off" uses an effort the model accepts (every small call failed on GPT-6.2 Sol)', () => {
  it('GPT-6.2 gets low, GPT-6 keeps none', () => {
    expect(openaiReasoningEffort('gpt-6.2-sol', 'off')).toBe('low');
    expect(openaiReasoningEffort('gpt-6-luna', 'off')).toBe('none');
  });
  it('a model seen to refuse none is remembered', () => {
    const refusal = { status: 400, message: "400 Unsupported value: 'reasoning_effort' does not support 'none' with this model. Supported values are: 'low', 'medium', 'high', and 'xhigh'." };
    expect(isNoReasoningRefusal(refusal)).toBe(true);
    expect(isNoReasoningRefusal({ status: 400, message: 'Unsupported value: temperature' })).toBe(false);
    expect(openaiReasoningEffort('gpt-6.1-terra', 'off')).toBe('none');
    noteNoReasoningRefused('gpt-6.1-terra');
    expect(openaiReasoningEffort('gpt-6.1-terra', 'off')).toBe('low');
  });
});
