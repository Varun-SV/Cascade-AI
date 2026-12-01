// ─────────────────────────────────────────────
//  Cascade AI — Cost Calculator
// ─────────────────────────────────────────────

import type { ModelInfo, TokenUsage } from '../types.js';
import { MODELS } from '../constants.js';
import { resolvePricing, hasContextBands, isPlanBilled, tokenRatesPer1k, type PricingProvider } from '../core/router/pricing.js';

export interface ResolvedPricing {
  /** USD per 1k input tokens. */
  input: number;
  /** USD per 1k output tokens. */
  output: number;
  /**
   * USD per 1k CACHED input tokens, when a cached rate is known for this model
   * (and, for a banded model, for the band this call lands in). Undefined means
   * "unknown" — cached tokens are then billed at the full `input` rate.
   */
  cachedInput?: number;
  /**
   * True when no price could be found. `input`/`output` are 0 in that case, but
   * they mean "unknown", NOT "free" — never render them as $0.00.
   */
  unknown: boolean;
  /** Set when the rates came from another provider's price sheet (an estimate). */
  estimatedFromProvider?: PricingProvider;
}

/**
 * Resolve per-1k token pricing for a model, in order:
 *
 *   1. Local models cost 0 — genuinely, not for lack of data.
 *   2. The model's own pricing, when it carries any.
 *   3. The pricing dataset (core/router/pricing-data.json), keyed by
 *      model × provider — including the `baseModelId` an Azure deployment or
 *      other aliased id stands for.
 *   4. The bundled catalogue by model id, for anything the dataset misses.
 *   5. Otherwise: UNKNOWN. Not zero.
 *
 * Step 5 is the point of this function. A per-tier override or a freshly
 * discovered preview model used to fall through to 0 here and be reported as
 * free; it now reports as untracked so the number on screen is honest and the
 * budget code knows its total is an undercount.
 *
 * `opts.inputTokens` selects the CONTEXT BAND where a model has one. Several
 * long-context models charge more past a threshold — Gemini 3.1 Pro is $2/M up
 * to 200K input and $4/M above it — and the dataset carries those bands
 * (pricing.ts `tierFor`). Omitting the size resolved the cheapest band
 * unconditionally, so a long call was both estimated and BILLED at half rate in
 * our own accounting.
 */
export function resolveModelPricing(
  model: ModelInfo,
  opts: { inputTokens?: number } = {},
): ResolvedPricing {
  const rates = resolveRates(model, opts);
  if (rates.unknown || (rates.input <= 0 && rates.output <= 0)) return rates;
  const cachedInput = resolveCachedRate(model, rates.input, opts.inputTokens);
  return cachedInput === undefined ? rates : { ...rates, cachedInput };
}

/**
 * The cached-input rate for a model whose input/output rates are already
 * resolved to `inputRate`, or undefined when none is known.
 *
 * Sources, in order: the model's own `cachedInputCostPer1kTokens`, the pricing
 * dataset (band-aware), the bundled catalogue by id. A rate is never derived
 * from a ratio ("cache reads are usually 10%") — only read from a source.
 *
 * The dataset's rate is scaled by `inputRate / datasetInputRate`, so a model
 * whose input price was overridden (live pricing, a user's custom endpoint
 * price) keeps the vendor's discount ratio instead of mixing a custom input
 * price with a stale absolute cached price.
 */
function resolveCachedRate(
  model: ModelInfo,
  inputRate: number,
  inputTokens?: number,
): number | undefined {
  const ds = resolvePricing(model, { inputTokens });
  const dsRates = ds.entry ? tokenRatesPer1k(ds.entry, { inputTokens }) : null;
  // Only a rate read from a vendor's own page counts. A catalogue-derived
  // (litellm) or approximated one is not used: those tokens bill at full rate.
  const dsCached = ds.entry?.provenance === 'vendor-pricing-page' ? dsRates?.cachedInput : undefined;
  const dsScaled =
    dsCached !== undefined && dsRates && dsRates.input > 0
      ? dsCached * (inputRate / dsRates.input)
      : undefined;

  const stamped = model.pricingUnknown === true ? undefined : model.cachedInputCostPer1kTokens;
  if (stamped !== undefined && stamped >= 0) {
    // The stamped value is the cheapest band's; carry the dataset's band ratio.
    if (inputTokens != null && ds.entry && (ds.entry.tiers?.length ?? 0) > 1) {
      const baseRates = tokenRatesPer1k(ds.entry, { inputTokens: 0 });
      if (baseRates?.cachedInput && dsCached !== undefined) return stamped * (dsCached / baseRates.cachedInput);
    }
    return stamped;
  }
  if (dsScaled !== undefined) return dsScaled;

  const known = model.id
    ? Object.values(MODELS).find((m) => m.id === model.id && !m.isLocal && m.provider === model.provider)
    : undefined;
  return known?.cachedInputCostPer1kTokens;
}

function resolveRates(
  model: ModelInfo,
  opts: { inputTokens?: number } = {},
): ResolvedPricing {
  if (model.isLocal || isPlanBilled(model)) return { input: 0, output: 0, unknown: false };

  // Banded models are asked of the DATASET first, ahead of the stamped fields.
  // Those fields are not user intent for such a model — both the bundled
  // catalogue and withResolvedPricing() stamp them by resolving the dataset with
  // no input size, which always lands on the cheapest band. Preferring them
  // here made `opts.inputTokens` inert for every model that carries a price,
  // i.e. almost all of them, so a >200K call was still priced at the small-call
  // rate in both the preflight estimate and the post-call accounting.
  if (opts.inputTokens != null && hasContextBands(model)) {
    const banded = resolvePricing(model, { inputTokens: opts.inputTokens });
    const base = resolvePricing(model, { inputTokens: 0 });
    // Another provider's sheet is not this provider's price (Azure and OpenAI
    // differ on the same model: cached rate, Data Zone uplift, availability), so
    // an estimate-by-fallback is reported as "not tracked", never as a quote.
    if (banded.estimatedFromProvider) return UNKNOWN_RATES;
    if (!banded.unknown && !base.unknown) {
      // The band is applied as a MULTIPLIER on whatever price the model
      // carries, not as a replacement for it. Live pricing (LiveDataProvider's
      // applyLivePricing) writes a fresher reconciled rate into these same
      // fields, and returning the bundled dataset's number outright would throw
      // that away for precisely the banded models — accepting requests at a
      // stale rate and reporting the wrong spend afterwards. Scaling keeps the
      // fresher figure and still charges the larger band.
      const scale = (stamped: number, baseRate: number): number =>
        stamped > 0 && baseRate > 0 ? stamped / baseRate : 1;
      const inScale = scale(model.inputCostPer1kTokens, base.input);
      const outScale = scale(model.outputCostPer1kTokens, base.output);
      return {
        input: banded.input * inScale,
        output: banded.output * outScale,
        unknown: false,
        ...(banded.estimatedFromProvider
          ? { estimatedFromProvider: banded.estimatedFromProvider }
          : {}),
      };
    }
  }

  // `pricingUnknown` means whatever sits in the cost fields is a placeholder or a
  // cross-provider estimate (see azureModelForDeployment) — usable for ranking,
  // never for the number we report as spend.
  const stampedIsTrusted = model.pricingUnknown !== true;
  if (stampedIsTrusted && (model.inputCostPer1kTokens > 0 || model.outputCostPer1kTokens > 0)) {
    return {
      input: model.inputCostPer1kTokens,
      output: model.outputCostPer1kTokens,
      unknown: false,
    };
  }

  const fromDataset = resolvePricing(model, { inputTokens: opts.inputTokens });
  if (fromDataset.estimatedFromProvider) return UNKNOWN_RATES;
  if (!fromDataset.unknown) {
    return { input: fromDataset.input, output: fromDataset.output, unknown: false };
  }

  if (model.id) {
    // Same provider only: an Azure deployment that happens to be named "gpt-5"
    // is not priced by OpenAI's gpt-5 row.
    const known = Object.values(MODELS).find(
      (m) => m.id === model.id && !m.isLocal && m.provider === model.provider,
    );
    if (known && (known.inputCostPer1kTokens > 0 || known.outputCostPer1kTokens > 0)) {
      return {
        input: known.inputCostPer1kTokens,
        output: known.outputCostPer1kTokens,
        unknown: false,
      };
    }
  }

  return UNKNOWN_RATES;
}

const UNKNOWN_RATES: ResolvedPricing = { input: 0, output: 0, unknown: true };

/** Token counts for one call. `cachedInputTokens` is a subset of `inputTokens`. */
function costOf(
  inputTokens: number,
  outputTokens: number,
  cachedInputTokens: number,
  p: Pick<ResolvedPricing, 'input' | 'output' | 'cachedInput'>,
): number {
  const cached = Math.min(Math.max(cachedInputTokens || 0, 0), Math.max(inputTokens, 0));
  // No known cached rate: bill them at the full input rate, as before.
  const cachedRate = p.cachedInput ?? p.input;
  return ((inputTokens - cached) / 1000) * p.input
    + (cached / 1000) * cachedRate
    + (outputTokens / 1000) * p.output;
}

/**
 * `cachedInputTokens` is the part of `inputTokens` served from the provider's
 * prompt cache; it is billed at the model's cached rate when one is known.
 */
export function calculateCost(
  inputTokens: number,
  outputTokens: number,
  model: ModelInfo,
  cachedInputTokens = 0,
): number {
  // Same band selection as buildTokenUsage — these two must not disagree about
  // what a call costs. The band follows TOTAL input, cached tokens included.
  return costOf(inputTokens, outputTokens, cachedInputTokens, resolveModelPricing(model, { inputTokens }));
}

export function buildTokenUsage(
  inputTokens: number,
  outputTokens: number,
  model: ModelInfo,
  cachedInputTokens = 0,
): TokenUsage {
  // Priced at the band this call's input actually lands in, not the cheapest.
  const pricing = resolveModelPricing(model, { inputTokens });
  const cached = Math.min(Math.max(cachedInputTokens || 0, 0), Math.max(inputTokens, 0));
  return {
    inputTokens,
    outputTokens,
    totalTokens: inputTokens + outputTokens,
    ...(cached > 0 ? { cachedInputTokens: cached } : {}),
    estimatedCostUsd: costOf(inputTokens, outputTokens, cached, pricing),
    ...(pricing.unknown ? { costUnknown: true } : {}),
  };
}
