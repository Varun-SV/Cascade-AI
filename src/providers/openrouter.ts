// OpenRouter: many makers' models behind one account, some of them free.

import type { GenerateOptions, GenerateResult, ModelInfo, ProviderConfig, StreamChunk } from '../types.js';
import { OPENROUTER_API, readOpenRouterAccount } from '../auth/openrouter/flow.js';
import { nodeHttpFetch } from '../utils/net.js';
import { OpenAICompatibleProvider } from './openai-compatible.js';
import { isFreeOffer, openRouterModelId, openRouterModels } from './openrouter/catalog.js';
import { openRouterErrorFrom } from './openrouter/errors.js';
import { NotAvailableError } from './refusal.js';

const ORIGIN = { allowedRedirectOrigin: new URL(OPENROUTER_API).origin };

export class OpenRouterProvider extends OpenAICompatibleProvider {
  /** The address is OpenRouter's own, whatever a config says: the key is good nowhere else. It is asked by the ids it knows. */
  constructor(config: ProviderConfig, model: ModelInfo) {
    super({ ...config, baseUrl: OPENROUTER_API }, { ...model, id: openRouterModelId(model.id) });
    // The library asks again by itself after a refusal. A free account has few requests, and what was refused may count.
    if (isFreeOffer(model)) this.client.maxRetries = 0;
  }

  protected override extraParams(): Record<string, unknown> {
    return this.model.standIns?.length ? { models: [this.model.id, ...this.model.standIns] } : {};
  }

  /** Which model it was, where that is OpenRouter's choice or a stand-in's work. Answers name a model by its dated id. */
  protected override answeredInstead(by: string | undefined): string | undefined {
    const plain = (id: string): string => id.replace(/:free$/, '');
    if (!by || plain(by).startsWith(plain(this.model.id))) return undefined;
    return this.model.standIns?.find((id) => plain(by).startsWith(plain(id))) ?? by;
  }

  override async generateStream(options: GenerateOptions, onChunk: (chunk: StreamChunk) => void): Promise<GenerateResult> {
    try {
      return await super.generateStream(options, onChunk);
    } catch (e) {
      throw openRouterErrorFrom(e);
    }
  }

  private async get(path: string): Promise<unknown> {
    let answer: Response;
    try {
      answer = await nodeHttpFetch(`${OPENROUTER_API}${path}`, { headers: { Accept: 'application/json', Authorization: `Bearer ${this.config.apiKey}` } }, 0, ORIGIN);
    } catch (e) { throw new NotAvailableError(this.config, undefined, e); }
    if (answer.ok) return answer.json();
    await answer.body?.cancel().catch(() => undefined);
    throw new NotAvailableError(this.config, answer.status);
  }

  /** What this account may use: its privacy settings are applied by OpenRouter, and without credits only free models are left. */
  override async listModels(): Promise<ModelInfo[]> {
    if (!this.config.apiKey) throw new NotAvailableError(this.config, 'no-key');
    const [account, own] = await Promise.all([this.get('/key'), this.get('/models/user')]);
    const entries = (own as { data?: unknown } | null)?.data;
    const { free } = readOpenRouterAccount(account);
    const models = openRouterModels(Array.isArray(entries) ? entries : [], free);
    if (!models.length && free) {
      throw new Error('OpenRouter offers no free model to this account. Its privacy settings may rule them out: https://openrouter.ai/settings/privacy');
    }
    return models;
  }

  /** Asks about the key: OpenRouter shows its list of models to anybody. */
  override async isAvailable(): Promise<boolean> {
    if (!this.config.apiKey) throw new NotAvailableError(this.config, 'no-key');
    await this.get('/key');
    return true;
  }
}
