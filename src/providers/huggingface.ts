import OpenAI from 'openai';
import type { ModelInfo, ProviderConfig } from '../types.js';
import { tokenForHuggingFace } from '../auth/huggingface.js';
import { proxyFetch } from '../utils/proxy.js';
import { OpenAICompatibleProvider } from './openai-compatible.js';

const API = 'https://router.huggingface.co/v1';
const PREFIX = 'huggingface:';
type Route = {
  provider?: string; status?: string; context_length?: number; max_completion_tokens?: number;
  supports_tools?: boolean; pricing?: { input?: number; output?: number };
};
type Model = { id?: string; architecture?: { input_modalities?: string[] }; providers?: Route[] };
const priced = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0;

/** Pick a concrete serving provider, so the price and context apply to the
 * route actually used. The public catalog quotes dollars per million tokens. */
export function huggingFaceModels(body: { data?: Model[] }): ModelInfo[] {
  const result: ModelInfo[] = [];
  for (const model of Array.isArray(body?.data) ? body.data : []) {
    if (!model?.id || !/^[\w.-]+\/[\w.-]+$/.test(model.id) || !Array.isArray(model.providers)) continue;
    for (const p of model.providers) {
      if (p?.status !== 'live' || !p.supports_tools || !p.provider || !/^[\w-]+$/.test(p.provider)) continue;
      const { input, output } = p.pricing ?? {};
      if (!priced(input) || !priced(output) || !Number.isSafeInteger(p.context_length) || !(p.context_length! >= 4096)) continue;
      const contextWindow = p.context_length!;
      const max = p.max_completion_tokens;
      result.push({
        provider: 'huggingface', id: PREFIX + model.id + ':' + p.provider,
        name: model.id + ' · ' + p.provider, contextWindow,
        maxOutputTokens: Math.min(contextWindow, max && max > 0 ? max : 4096),
        inputCostPer1kTokens: input / 1000, outputCostPer1kTokens: output / 1000,
        isVisionCapable: model.architecture?.input_modalities?.includes('image') ?? false,
        supportsStreaming: true, supportsToolUse: true, isLocal: false,
      });
      break;
    }
  }
  return result;
}

export class HuggingFaceProvider extends OpenAICompatibleProvider {
  constructor(row: ProviderConfig, model: ModelInfo, private ask: typeof fetch = proxyFetch) {
    // Never inherit a project's endpoint, key or local-only designation.
    super({ type: 'huggingface', baseUrl: API }, { ...model, id: model.id.replace(/^huggingface:/, '') });
    this.row = row;
    this.client = new OpenAI({
      apiKey: 'per-request', baseURL: API, maxRetries: 0,
      fetch: (async (input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : 'url' in input ? input.url : input.href;
        if (url !== API + '/chat/completions') throw new Error('Unexpected Hugging Face destination.');
        const headers = new Headers(init?.headers);
        headers.set('Authorization', 'Bearer ' + await tokenForHuggingFace(row));
        return ask(url, { ...init, headers, redirect: 'error' });
      }) as NonNullable<ConstructorParameters<typeof OpenAI>[0]>['fetch'],
    });
  }
  private readonly row: ProviderConfig;

  override async isAvailable(): Promise<boolean> {
    await tokenForHuggingFace(this.row);
    return true;
  }
  override async listModels(): Promise<ModelInfo[]> {
    const token = await tokenForHuggingFace(this.row);
    const answer = await this.ask(API + '/models', {
      headers: { Authorization: 'Bearer ' + token }, redirect: 'error', signal: AbortSignal.timeout(12_000),
    });
    if (!answer.ok) throw new Error('Hugging Face model discovery failed (' + answer.status + '). Check your connection and inference access.');
    const list = huggingFaceModels(await answer.json() as { data?: Model[] });
    if (!list.length) throw new Error('Hugging Face listed no live models with tools and known pricing.');
    return list;
  }
}
