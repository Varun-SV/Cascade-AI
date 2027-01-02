import { afterEach, describe, expect, it, vi } from 'vitest';
import { HuggingFaceAccount, lendHuggingFace } from '../auth/huggingface.js';
import { HuggingFaceProvider, huggingFaceModels } from './huggingface.js';
import { validateConfig } from '../config/validate.js';
import { CascadeRouter } from '../core/router/index.js';
import { ModelSelector } from '../core/router/selector.js';

const model = huggingFaceModels({ data: [{ id: 'Org/Chat', providers: [{ provider: 'fast', status: 'live',
  context_length: 65536, supports_tools: true, pricing: { input: 1, output: 3 } }] }] })[0]!;
const lend = () => lendHuggingFace(new HuggingFaceAccount(() => ({ id: 'sample', clientId: 'test', login: 'ann',
  access: 'fixture', expires: Date.now() + 360000 }), () => {}), 'sample');
afterEach(() => vi.restoreAllMocks());

describe('Hugging Face inference', () => {
  it('uses a live registered route with exact case for an explicit override', () => {
    const selector = new ModelSelector(new Set(['huggingface']));
    selector.addDynamicModel(model);
    const resolve = (selector as unknown as { resolveDynamicModel(key:string): unknown }).resolveDynamicModel.bind(selector);
    expect(resolve(model.id)).toMatchObject({ id: model.id });
    expect(resolve('huggingface:Org/Unknown:fast')).toBeUndefined();
  });
  it('routes all tiers with only a connected inference account and no API keys', async () => {
    const { row, release } = lend();
    const listed = vi.spyOn(HuggingFaceProvider.prototype, 'listModels').mockResolvedValue([model]);
    const router = new CascadeRouter();
    try {
      await router.init(validateConfig({ providers: [row], models: { t1: model.id } }));
      expect(listed).toHaveBeenCalled();
      for (const tier of ['T1','T2','T3'] as const) expect(router.getModelForTier(tier)).toMatchObject({ id: model.id, provider: 'huggingface' });
    } finally { release(); }
  });
  it('passes a token only to the router, removes the prefix on the wire and respects disconnect', async () => {
    const { row, release } = lend();
    const ask = vi.fn<typeof fetch>(async () => Response.json({
      id: 'test', model: 'Org/Chat:fast', choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    }));
    const hf = new HuggingFaceProvider({ ...row, baseUrl: 'https://example.org', apiKey: 'unused' }, model, ask);
    try {
      await hf.generate({ messages: [{ role: 'user', content: 'hi' }] });
      const [url, init] = ask.mock.calls[0]!;
      expect(url).toBe('https://router.huggingface.co/v1/chat/completions');
      expect(new Headers(init!.headers).get('authorization')).toBe('Bearer fixture');
      expect(init!.redirect).toBe('error');
      expect(JSON.parse(String(init!.body)).model).toBe('Org/Chat:fast');
    } finally { release(); }
    await expect(hf.generate({ messages: [{ role: 'user', content: 'hi' }] })).rejects.toThrow();
    expect(ask).toHaveBeenCalledTimes(1);
  });
});
