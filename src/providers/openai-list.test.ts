import { describe, expect, it } from 'vitest';
import { MODELS } from '../constants.js';
import { OpenAIProvider } from './openai.js';

describe('the models an OpenAI key has', () => {
  const list = async (...ids: string[]) => {
    const provider = new OpenAIProvider({ type: 'openai', apiKey: 'sk-test' }, MODELS['gpt-4o']!);
    Object.assign(provider, { client: { models: { list: async () => ({ data: ids.map((id) => ({ id })) }) } } });
    return provider.listModels();
  };

  it('a dated copy of one we know is that model under its own name, price and all', async () => {
    const base = MODELS['gpt-5.2']!;
    const [dated] = await list('gpt-5.2-2025-12-11');
    expect(dated).toEqual({ ...base, id: 'gpt-5.2-2025-12-11', name: 'gpt-5.2-2025-12-11' });
    expect(dated!.pricingUnknown).not.toBe(true);
    expect(dated!.inputCostPer1kTokens).toBeGreaterThan(0);
  });

  it('one we don\'t know has no price rather than none to pay', async () => {
    const [other, pro] = await list('gpt-99-2027-01-31', 'gpt-5.2-pro-2025-12-11');
    expect([other!.pricingUnknown, pro!.pricingUnknown]).toEqual([true, true]);
  });
});
