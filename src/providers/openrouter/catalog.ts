// OpenRouter's list of models, and which of them Cascade may choose on its own.

import type { ModelInfo } from '../../types.js';

/** What Cascade reads of an entry in OpenRouter's list. */
interface Entry {
  id?: unknown;
  name?: unknown;
  context_length?: unknown;
  expiration_date?: unknown;
  supported_parameters?: unknown;
  architecture?: { input_modalities?: unknown; output_modalities?: unknown };
  pricing?: Record<string, unknown>;
  top_provider?: { max_completion_tokens?: unknown };
}

/** More is asked for by nobody, and OpenRouter holds the price of all of it back while an answer is written. */
const MOST_OUTPUT_TOKENS = 32_000;
/** Picks a free model at random. For an account that has no other. */
export const FREE_ROUTER = 'openrouter/free';

/** Registered as `openrouter:<id>`: another endpoint that is set up may have a model of the same id. */
export const OPENROUTER_MODEL_PREFIX = 'openrouter:';
/** The id OpenRouter knows it by. */
export const openRouterModelId = (id: string): string => id.replace(/^(?:openrouter:)+/, '');

/** A model that costs nothing: OpenRouter marks the free copy of one in its id. */
export function isFreeOffer(model: Pick<ModelInfo, 'id' | 'provider'>): boolean {
  return model.provider === 'openrouter' && (isFreeRouter(model) || model.id.endsWith(':free'));
}

const isFreeRouter = (model: Pick<ModelInfo, 'id'>): boolean => openRouterModelId(model.id) === FREE_ROUTER;
const list = (value: unknown): string[] => (Array.isArray(value) ? value.filter((one): one is string => typeof one === 'string') : []);
const per1k = (value: unknown): number => Number(value) * 1000;

function infoOf(entry: Entry, listed: ReadonlyMap<string, Entry>, now: number): ModelInfo[] {
  const { id, pricing } = entry;
  // `~vendor/model-latest` is another name for a model that is in the list as well.
  if (typeof id !== 'string' || id.startsWith('~') || !pricing) return [];
  const [base, variant] = id.split(':') as [string, string | undefined];
  if (variant !== undefined && variant !== 'free') return [];
  if (list(entry.architecture?.output_modalities).some((out) => out !== 'text')) return [];
  if (typeof entry.expiration_date === 'string' && Date.parse(entry.expiration_date) <= now) return [];
  const input = per1k(pricing['prompt']);
  const output = per1k(pricing['completion']);
  // Below zero: one of OpenRouter's own routers, which costs what it chooses.
  if (!(input >= 0) || !(output >= 0)) return [];
  const free = isFreeOffer({ id, provider: 'openrouter' });
  // Priced by the request, or listed at nothing without being a free copy: not known to cost nothing.
  if (!free && (input + output === 0 || Number(pricing['request']) > 0)) return [];
  const paid = free ? listed.get(base)?.pricing : undefined;
  const cached = per1k(pricing['input_cache_read']);
  const context = typeof entry.context_length === 'number' ? entry.context_length : 32_000;
  const most = entry.top_provider?.max_completion_tokens;
  return [{
    id: `${OPENROUTER_MODEL_PREFIX}${id}`,
    baseModelId: id,
    name: typeof entry.name === 'string' ? entry.name : id,
    provider: 'openrouter',
    contextWindow: context,
    isVisionCapable: list(entry.architecture?.input_modalities).includes('image'),
    inputCostPer1kTokens: input,
    outputCostPer1kTokens: output,
    ...(cached > 0 ? { cachedInputCostPer1kTokens: cached } : {}),
    pricingUnknown: false,
    maxOutputTokens: Math.min(MOST_OUTPUT_TOKENS, typeof most === 'number' && most > 0 ? most : 4_000, Math.floor(context / 2)),
    supportsStreaming: true,
    isLocal: false,
    supportsToolUse: list(entry.supported_parameters).includes('tools'),
    ...(paid && per1k(paid['prompt']) > 0 ? { paidPer1k: { input: per1k(paid['prompt']), output: per1k(paid['completion']) } } : {}),
  }];
}

/** What a worker's instructions, tools and files need. */
const LEAST_CONTEXT = 60_000;
const fitForWork = (model: ModelInfo): boolean => model.supportsToolUse === true && model.contextWindow >= LEAST_CONTEXT;

/** The models of an account. `free`: it has never bought credits, so a paid model would answer 402. */
export function openRouterModels(entries: readonly unknown[], free: boolean, now = Date.now()): ModelInfo[] {
  const known = entries.filter((entry): entry is Entry => !!entry && typeof entry === 'object');
  const listed = new Map(known.map((entry) => [String(entry.id), entry]));
  const models = known.flatMap((entry) => infoOf(entry, listed, now));
  const fit = models.filter((model) => isFreeOffer(model) && !isFreeRouter(model) && fitForWork(model))
    .sort((a, b) => (b.paidPer1k?.output ?? 0) - (a.paidPer1k?.output ?? 0));
  // A free model is often busy where it runs. Only free ones stand in for it: the bill would be for the one that answers.
  const withStandIns = models.map((model) => {
    const standIns = isFreeOffer(model) && !isFreeRouter(model)
      ? fit.filter((other) => other.id !== model.id && (other.isVisionCapable || !model.isVisionCapable))
        .map((other) => ({ id: openRouterModelId(other.id), contextWindow: other.contextWindow, maxOutputTokens: other.maxOutputTokens })) : [];
    return standIns.length ? { ...model, standIns } : model;
  });
  return free ? withStandIns.filter(isFreeOffer) : withStandIns;
}

/** An id as Cascade's own lists have it: `anthropic/claude-opus-5.5` is `claude-opus-5-5` there. */
const asInChain = (id: string): string => id.toLowerCase().replace(/^.*\//, '').replace(/\./g, '-');

/** Auto tries out what it has to choose from. A free account has few requests, and none for that: only those about as good as the best compete. */
const ABOUT_AS_GOOD = 0.1;

/**
 * Those Auto may choose for a tier, the first to be preferred. With credits: the ones the tier's own
 * list names, in its order, so the same models as with keys of the makers themselves. Without: the
 * best of the free ones that can use tools.
 */
export function openRouterChoices(models: readonly ModelInfo[], chain: readonly string[], score: (model: ModelInfo) => number): ModelInfo[] {
  const paid = models.filter((model) => !isFreeOffer(model));
  if (paid.length) {
    const byId = new Map(paid.map((model) => [asInChain(model.id), model]));
    const named = [...new Set(chain.map(asInChain))].map((id) => byId.get(id)).filter((model): model is ModelInfo => !!model);
    if (named.length) return named;
  }
  const candidates = (paid.length ? paid : models).filter((model) => !isFreeRouter(model));
  const able = candidates.filter(fitForWork);
  const rated = (able.length ? able : candidates).map((model) => ({ model, at: score(model) })).sort((a, b) => b.at - a.at);
  return rated.length ? rated.filter(({ at }) => at >= rated[0]!.at - ABOUT_AS_GOOD).map(({ model }) => model) : [...models];
}
