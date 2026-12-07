// Cascade must not do worse than the bare model. A side-by-side run on 13 benchmark tasks
// (Polyglot exercises and a SWE-bench issue) had the bare model pass 26/26 and Cascade
// 23/26: these are the causes it found, each pinned by a test.
import { describe, expect, it, vi } from 'vitest';
import { CascadeRouter, cloudStreamLimits } from './router/index.js';
import { isNoReasoningRefusal, noteNoReasoningRefused, openaiReasoningEffort } from '../providers/thinking.js';
import type { CascadeConfig, ModelInfo } from '../types.js';

function routerWith(provider: Record<string, unknown>, idleMs: number, callMs = 120_000): Promise<CascadeRouter> {
  const router = new CascadeRouter();
  (router as unknown as Record<string, unknown>)['detectAvailableProviders'] = vi.fn().mockResolvedValue(new Set());
  return router.init({ providers: [], models: {}, tools: { allowedTools: [] }, cloudStallTimeoutMs: idleMs, cloudInferenceTimeoutMs: callMs } as unknown as CascadeConfig).then(() => {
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
        for (let i = 0; i < 8; i++) { await new Promise((r) => setTimeout(r, 50)); onChunk({ text: '' }); }
        return done;
      },
      generate: async () => { throw new Error('should not fall back'); },
    }, 200); // 400 ms of streaming: past one 200 ms idle window, well under the 600 ms total cap
    await expect(router.generate('T3', { messages: [{ role: 'user', content: 'hi' }] } as never, () => {})).resolves.toMatchObject({ content: 'ok' });
  });

  it('a stream that stalls gets one plain request', async () => {
    const plain = vi.fn(async () => done);
    const router = await routerWith({
      generateStream: (_o: unknown, onChunk: (c: { text: string }) => void) => { onChunk({ text: 'par' }); return new Promise(() => {}); },
      generate: plain,
    }, 60);
    await expect(router.generate('T3', { messages: [{ role: 'user', content: 'hi' }] } as never, () => {})).resolves.toMatchObject({ content: 'ok' });
    expect(plain).toHaveBeenCalledTimes(1);
  });

  it('a stream still answering at the whole-call cap is not asked again without streaming', async () => {
    const plain = vi.fn(async () => done);
    const router = await routerWith({
      generateStream: async (_o: unknown, onChunk: (c: { text: string }) => void) => {
        for (;;) { onChunk({ text: 'more' }); await new Promise((r) => setTimeout(r, 20)); }
      },
      generate: plain,
    }, 60); // cap 180 ms; a chunk every 20 ms never stalls
    await expect(router.generate('T3', { messages: [{ role: 'user', content: 'hi' }] } as never, () => {})).rejects.toThrow(/stream timed out after 180ms/);
    expect(plain).not.toHaveBeenCalled();
  });

  it('a short legacy total: a stall after some text still gets its plain request', async () => {
    const plain = vi.fn(async () => done);
    const router = new CascadeRouter();
    (router as unknown as Record<string, unknown>)['detectAvailableProviders'] = vi.fn().mockResolvedValue(new Set());
    await router.init({ providers: [], models: {}, tools: { allowedTools: [] }, cloudInferenceTimeoutMs: 80 } as unknown as CascadeConfig);
    const internals = router as unknown as { tierModels: Map<string, ModelInfo>; providers: Map<string, unknown> };
    internals.tierModels.set('T3', { id: 'fake-1', name: 'Fake', provider: 'anthropic', contextWindow: 128_000, isVisionCapable: false, inputCostPer1kTokens: 0, outputCostPer1kTokens: 0, maxOutputTokens: 1000, supportsStreaming: true, isLocal: false } as ModelInfo);
    internals.providers.set('anthropic:fake-1', {
      generateStream: async (_o: unknown, onChunk: (c: { text: string }) => void) => { await new Promise((r) => setTimeout(r, 5)); onChunk({ text: 'par' }); return new Promise(() => {}); },
      generate: plain,
    });
    await expect(router.generate('T3', { messages: [{ role: 'user', content: 'hi' }] } as never, () => {})).resolves.toMatchObject({ content: 'ok' });
    expect(plain).toHaveBeenCalledTimes(1);
  });

  it('a short legacy total: a stream still sending near the cap is not asked again', async () => {
    const plain = vi.fn(async () => done);
    const router = new CascadeRouter();
    (router as unknown as Record<string, unknown>)['detectAvailableProviders'] = vi.fn().mockResolvedValue(new Set());
    await router.init({ providers: [], models: {}, tools: { allowedTools: [] }, cloudInferenceTimeoutMs: 120 } as unknown as CascadeConfig);
    const internals = router as unknown as { tierModels: Map<string, ModelInfo>; providers: Map<string, unknown> };
    internals.tierModels.set('T3', { id: 'fake-1', name: 'Fake', provider: 'anthropic', contextWindow: 128_000, isVisionCapable: false, inputCostPer1kTokens: 0, outputCostPer1kTokens: 0, maxOutputTokens: 1000, supportsStreaming: true, isLocal: false } as ModelInfo);
    internals.providers.set('anthropic:fake-1', {
      // A chunk every 15 ms, the last just before the 120 ms cap: never 60 ms of silence.
      generateStream: async (_o: unknown, onChunk: (c: { text: string }) => void) => { for (;;) { onChunk({ text: 'more' }); await new Promise((r) => setTimeout(r, 15)); } },
      generate: plain,
    });
    await expect(router.generate('T3', { messages: [{ role: 'user', content: 'hi' }] } as never, () => {})).rejects.toThrow(/stream timed out after 120ms/);
    expect(plain).not.toHaveBeenCalled();
  });

  it('the plain fallback after a stream error has the plain-call timeout', async () => {
    const router = await routerWith({
      generateStream: async () => { throw new Error('malformed event'); },
      generate: () => new Promise(() => {}),
    }, 1_000, 80); // stream cap 3 s; the plain timeout is 80 ms
    const t0 = Date.now();
    await expect(router.generate('T3', { messages: [{ role: 'user', content: 'hi' }] } as never, () => {})).rejects.toThrow(/timed out after/);
    expect(Date.now() - t0).toBeLessThan(1_000);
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

describe('every provider shows life while it streams (tool-call deltas carry no text)', () => {
  it('Anthropic sends a life chunk for each stream event', async () => {
    const { AnthropicProvider } = await import('../providers/anthropic.js');
    const p = new AnthropicProvider({ type: 'anthropic', apiKey: 'k' }, { id: 'claude-test', maxOutputTokens: 1000 } as ModelInfo);
    const events = [
      { type: 'message_start', message: { usage: { input_tokens: 1 } } },
      { type: 'content_block_delta', delta: { type: 'input_json_delta', partial_json: '{"a":' } },
      { type: 'content_block_delta', delta: { type: 'input_json_delta', partial_json: '1}' } },
    ];
    (p as unknown as { client: unknown }).client = { messages: { stream: () => ({
      async *[Symbol.asyncIterator]() { for (const e of events) yield e; },
      finalMessage: async () => ({ content: [], stop_reason: 'end_turn' }),
    }) } };
    const seen: unknown[] = [];
    await p.generateStream({ messages: [{ role: 'user', content: 'hi' }] }, (c) => seen.push(c));
    expect(seen.length).toBeGreaterThanOrEqual(events.length);
  });

  it('Gemini sends a life chunk for each stream chunk', async () => {
    const { GeminiProvider } = await import('../providers/gemini.js');
    const p = new GeminiProvider({ type: 'gemini', apiKey: 'k' }, { id: 'gemini-test', name: 'g', provider: 'gemini', contextWindow: 1000, isVisionCapable: false, inputCostPer1kTokens: 0, outputCostPer1kTokens: 0, maxOutputTokens: 100, supportsStreaming: true, isLocal: false } as ModelInfo);
    const chunks = [
      { candidates: [{ content: { parts: [{ functionCall: { name: 'f', args: {} } }] } }] },
      { candidates: [{ content: { parts: [] }, finishReason: 'STOP' }] },
    ];
    (p as unknown as { client: unknown }).client = { models: { generateContentStream: async () => ({
      async *[Symbol.asyncIterator]() { for (const c of chunks) yield c; },
    }) } };
    const seen: unknown[] = [];
    await p.generateStream({ messages: [{ role: 'user', content: 'hi' }] }, (c) => seen.push(c));
    expect(seen.length).toBeGreaterThanOrEqual(chunks.length);
  });
});

describe('a call with no stream to watch gets the stall window, not three of them', () => {
  it('a hung non-streaming call ends at the plain-call timeout', async () => {
    const router = await routerWith({ generate: () => new Promise(() => {}) }, 1_000, 80);
    const t0 = Date.now();
    await expect(router.generate('T3', { messages: [{ role: 'user', content: 'hi' }] } as never)).rejects.toThrow(/timed out/);
    expect(Date.now() - t0).toBeLessThan(1_000); // the stall window is 1 s, the stream cap 3 s
  });
});

describe('two settings: a plain call\'s timeout, and a stream\'s stall window', () => {
  it('defaults to 2 minutes and 5 minutes, and keeps any value set, 120000 included', async () => {
    const { CascadeConfigSchema } = await import('../config/schema.js');
    expect(CascadeConfigSchema.shape.cloudInferenceTimeoutMs.parse(undefined)).toBe(120_000);
    expect(CascadeConfigSchema.shape.cloudStallTimeoutMs.parse(120_000)).toBe(120_000);
    expect(cloudStreamLimits({ cloudInferenceTimeoutMs: 120_000 })).toEqual({ idleMs: 300_000, maxMs: 900_000 });
    expect(cloudStreamLimits({ cloudStallTimeoutMs: 120_000, cloudInferenceTimeoutMs: 120_000 })).toEqual({ idleMs: 120_000, maxMs: 360_000 });
  });

  it('a cloudInferenceTimeoutMs changed before the split still caps a streamed call in total', () => {
    expect(cloudStreamLimits({ cloudInferenceTimeoutMs: 1_800_000 })).toEqual({ idleMs: 300_000, maxMs: 1_800_000 });
    expect(cloudStreamLimits({ cloudInferenceTimeoutMs: 30_000 })).toEqual({ idleMs: 15_000, maxMs: 30_000 });
    expect(cloudStreamLimits({ cloudInferenceTimeoutMs: 400_000 })).toEqual({ idleMs: 200_000, maxMs: 400_000 });
    expect(cloudStreamLimits({ cloudInferenceTimeoutMs: 30_000, cloudStallTimeoutMs: 300_000 })).toEqual({ idleMs: 300_000, maxMs: 900_000 });
  });
  it('the desktop settings payload carries the stall window both ways', async () => {
    const { applySettingsPayload } = await import('../config/settings-payload.js');
    const config = {} as CascadeConfig;
    applySettingsPayload(config, { advanced: { cloudStallTimeoutMs: 240_000 } } as never);
    expect(config.cloudStallTimeoutMs).toBe(240_000);
    applySettingsPayload(config, { advanced: { cloudStallTimeoutMs: null } } as never);
    expect('cloudStallTimeoutMs' in config).toBe(false);
  });
});

describe('the ChatGPT plan path retries a refused "none" at low', () => {
  it('retries once at low and remembers the model', async () => {
    const { ChatGptProvider } = await import('../providers/chatgpt.js');
    const model = { id: 'chatgpt:gpt-6.1-plan', baseModelId: 'gpt-6.1-plan', name: 'p', provider: 'chatgpt', contextWindow: 100_000, isVisionCapable: false, inputCostPer1kTokens: 0, outputCostPer1kTokens: 0, maxOutputTokens: 1000, supportsStreaming: true, isLocal: false } as ModelInfo;
    const efforts: unknown[] = [];
    const responses = [
      () => new Response(JSON.stringify({ error: { message: "Unsupported value: 'reasoning_effort' does not support 'none' with this model. Supported values are: 'low', 'medium', 'high'." } }), { status: 400, headers: { 'content-type': 'application/json' } }),
      () => new Response(`event: response.output_text.delta\ndata: ${JSON.stringify({ type: 'response.output_text.delta', delta: 'ok', item_id: 'm', output_index: 0, content_index: 0 })}\n\nevent: response.completed\ndata: ${JSON.stringify({ type: 'response.completed', response: { usage: { input_tokens: 1, output_tokens: 1 } } })}\n\n`, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
    ];
    const p = new ChatGptProvider({ type: 'chatgpt' }, model, {
      auth: { getAccessToken: async () => ({ accessToken: 't', account: {} }), planReady: () => true } as never,
      sleep: async () => {},
      fetch: async (_u, init) => {
        efforts.push((JSON.parse(String(init?.body)) as { reasoning?: { effort?: string } }).reasoning?.effort);
        const next = responses.shift();
        if (!next) throw new Error('unexpected request');
        return next();
      },
    });
    const r = await p.generateStream({ messages: [{ role: 'user', content: 'hi' }], thinking: 'off' }, () => {});
    expect(r.content).toBe('ok');
    expect(efforts).toEqual(['none', 'low']);
    expect(openaiReasoningEffort('gpt-6.1-plan', 'off')).toBe('low');
  });

  it('a call made without streaming (the task classifier) gets the same retry', async () => {
    const { ChatGptProvider } = await import('../providers/chatgpt.js');
    const model = { id: 'chatgpt:gpt-6.1-plain', baseModelId: 'gpt-6.1-plain', name: 'p', provider: 'chatgpt', contextWindow: 100_000, isVisionCapable: false, inputCostPer1kTokens: 0, outputCostPer1kTokens: 0, maxOutputTokens: 1000, supportsStreaming: true, isLocal: false } as ModelInfo;
    const efforts: unknown[] = [];
    let calls = 0;
    const p = new ChatGptProvider({ type: 'chatgpt' }, model, {
      auth: { getAccessToken: async () => ({ accessToken: 't', account: {} }), planReady: () => true } as never,
      sleep: async () => {},
      fetch: async (_u, init) => {
        efforts.push((JSON.parse(String(init?.body)) as { reasoning?: { effort?: string } }).reasoning?.effort);
        if (calls++ === 0) return new Response(JSON.stringify({ error: { message: "Unsupported value: 'reasoning_effort' does not support 'none' with this model." } }), { status: 400, headers: { 'content-type': 'application/json' } });
        return new Response(`event: response.completed\ndata: ${JSON.stringify({ type: 'response.completed', response: { usage: { input_tokens: 1, output_tokens: 1 } } })}\n\n`, { status: 200, headers: { 'content-type': 'text/event-stream' } });
      },
    });
    await expect(p.generate({ messages: [{ role: 'user', content: 'hi' }], thinking: 'off' })).resolves.toBeDefined();
    expect(efforts).toEqual(['none', 'low']);
  });

  it('a call already in flight when another records the refusal still retries', async () => {
    const { ChatGptProvider } = await import('../providers/chatgpt.js');
    const model = { id: 'chatgpt:gpt-6.1-wave', baseModelId: 'gpt-6.1-wave', name: 'p', provider: 'chatgpt', contextWindow: 100_000, isVisionCapable: false, inputCostPer1kTokens: 0, outputCostPer1kTokens: 0, maxOutputTokens: 1000, supportsStreaming: true, isLocal: false } as ModelInfo;
    const efforts: unknown[] = [];
    let calls = 0;
    const p = new ChatGptProvider({ type: 'chatgpt' }, model, {
      auth: { getAccessToken: async () => ({ accessToken: 't', account: {} }), planReady: () => true } as never,
      sleep: async () => {},
      fetch: async (_u, init) => {
        efforts.push((JSON.parse(String(init?.body)) as { reasoning?: { effort?: string } }).reasoning?.effort);
        if (calls++ === 0) {
          noteNoReasoningRefused('gpt-6.1-wave'); // a concurrent worker's refusal lands first
          return new Response(JSON.stringify({ error: { message: "Unsupported value: 'reasoning_effort' does not support 'none' with this model." } }), { status: 400, headers: { 'content-type': 'application/json' } });
        }
        return new Response(`event: response.completed\ndata: ${JSON.stringify({ type: 'response.completed', response: { usage: { input_tokens: 1, output_tokens: 1 } } })}\n\n`, { status: 200, headers: { 'content-type': 'text/event-stream' } });
      },
    });
    await expect(p.generateStream({ messages: [{ role: 'user', content: 'hi' }], thinking: 'off' }, () => {})).resolves.toBeDefined();
    expect(efforts).toEqual(['none', 'low']);
  });
});
