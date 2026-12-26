// ─────────────────────────────────────────────
//  Cascade AI — `cascade models` Command
// ─────────────────────────────────────────────

import chalk from 'chalk';
import { ConfigManager } from '../../config/index.js';
import { CascadeRouter } from '../../core/router/index.js';
import { benchmarkScore01 } from '../../core/router/benchmarks.js';
import { describeLifecycle, lifecycleOf } from '../../core/router/lifecycle.js';
import { isPricingUnknown, pricingDatasetMeta } from '../../core/router/pricing.js';
import { withTimeout } from '../../utils/retry.js';
import { MODELS } from '../../constants.js';
import { explainStartupError } from '../net-error.js';
import type { ProviderType } from '../../types.js';

export async function modelsCommand(options: { verbose?: boolean } = {}, workspace = process.cwd()): Promise<void> {
  console.log(chalk.magenta('\n  ◈ Cascade Models\n'));

  const cm = new ConfigManager(workspace);
  await cm.load();
  const config = cm.getConfig();

  const router = new CascadeRouter();
  try {
    await router.init(config);
  } catch (err) {
    const why = await explainStartupError(err instanceof Error ? err.message : String(err), config.providers);
    console.error(chalk.red(`  Failed to initialize router: ${why}`));
    process.exit(1);
  }

  // Best-effort: pull current public benchmark scores + prices so the listing
  // reflects live data. Time-boxed so the command stays snappy offline.
  await withTimeout(router.refreshLiveData(), 6_000, 'live data timeout').catch(() => { /* show bundled */ });
  const liveData = router.getLiveData();

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const tiers: Array<{ tier: 'T1' | 'T2' | 'T3'; label: string; color: any }> = [
    { tier: 'T1', label: 'T1 Administrator', color: chalk.hex('#4C8DFF') },
    { tier: 'T2', label: 'T2 Manager',       color: chalk.hex('#38B0DE') },
    { tier: 'T3', label: 'T3 Worker',         color: chalk.hex('#2DD4BF') },
  ];

  let anyMissing = false;
  let anyUnpriced = false;

  for (const { tier, label, color } of tiers) {
    const model = router.getTierModel(tier);
    if (model) {
      // "free" is only ever printed for a model that genuinely costs nothing.
      // An unpriced cloud model reads "cost not tracked" — the whole point of
      // separating an unknown price from a zero one.
      const unpriced = isPricingUnknown(model);
      if (unpriced) anyUnpriced = true;
      const costIn  = unpriced ? 'cost not tracked' : model.inputCostPer1kTokens === 0 ? 'free' : `$${model.inputCostPer1kTokens.toFixed(4)}/1K in`;
      const costOut = unpriced ? '' : model.outputCostPer1kTokens === 0 ? 'free' : `, $${model.outputCostPer1kTokens.toFixed(4)}/1K out`;
      const ctx     = model.contextWindow >= 1_000_000
        ? `${(model.contextWindow / 1_000_000).toFixed(1)}M ctx`
        : `${(model.contextWindow / 1_000).toFixed(0)}K ctx`;
      const local   = model.isLocal ? chalk.gray(' [local]') : '';
      const vision  = model.isVisionCapable ? chalk.gray(' 👁') : '';
      const bench   = Math.round(benchmarkScore01(model, 'mixed') * 100);

      console.log(
        `  ${color.bold(tier)}  ${chalk.white(col(model.name, 24))}` +
        `${chalk.gray(col(model.provider, 16))}` +
        (options.verbose
          ? `${chalk.gray(col(ctx, 12))}${chalk.gray(col(`bench ${bench}/100`, 14))}${chalk.gray(`${costIn}${costOut}`)}`
          : `${chalk.gray(col(ctx, 10))}${chalk.gray(`bench ${bench}/100`)}`) +
        local + vision,
      );
      // A pinned tier can name a model its provider is phasing out; Auto
      // never picks one, but a pin is honoured, so say so where it is set.
      const lifecycle = lifecycleOf(model);
      if (lifecycle) console.log(chalk.yellow(`        ⚠ ${describeLifecycle(lifecycle)}`));
    } else {
      console.log(`  ${color.bold(tier)}  ${chalk.red('No model available')}  ${chalk.gray(`(check provider config for ${label})`)}`);
      anyMissing = true;
    }
  }

  console.log();

  // Configured providers
  const providers = config.providers.map((p) => p.type).join(', ') || '(none)';
  console.log(chalk.gray(`  Configured providers: ${providers}`));

  // Where the routing scores + prices came from (Cascade Auto data provenance).
  if (liveData) {
    const src = liveData.getDataSource();
    const gen = liveData.getGeneratedAt();
    const srcLabel = src === 'live' ? 'live (just fetched)' : src === 'cache' ? 'cached' : 'bundled';
    const pricingMeta = pricingDatasetMeta();
    console.log(chalk.gray(
      `  Benchmark data: ${srcLabel}` +
      (gen ? ` · updated ${gen.slice(0, 10)}` : '') +
      ` · pricing: ${liveData.hasLivePricing() ? 'live (OpenRouter)' : 'dataset'}` +
      ` (baseline ${pricingMeta.generatedAt})`,
    ));

    // A dataset/live mismatch is the clearest available signal that the
    // committed prices have drifted — show it rather than quietly preferring
    // one number over the other.
    const drift = liveData.getPriceDisagreements();
    if (drift.length) {
      console.log(chalk.yellow(`\n  ${drift.length} model${drift.length === 1 ? '' : 's'} priced differently by the live source than by the bundled dataset:`));
      for (const d of drift.slice(0, 10)) {
        console.log(chalk.gray(
          `    ${d.provider}:${d.modelId}  dataset $${d.dataset.input.toFixed(5)}/$${d.dataset.output.toFixed(5)} per 1K (as of ${d.datasetAsOf})` +
          `  →  live $${d.live.input.toFixed(5)}/$${d.live.output.toFixed(5)}  (${d.ratio}×)`,
        ));
      }
      console.log(chalk.gray('    Live pricing is used. Refresh src/core/router/pricing-data.json to clear this.'));
    }
  }

  if (anyUnpriced) {
    console.log(chalk.yellow(
      '\n  Some tiers use a model with no published price — their spend is reported as "cost not tracked", never $0.00,\n' +
      '  and is not counted toward a cost budget. Add the model to the pricing dataset, or set `local: true` on the\n' +
      '  provider if the endpoint genuinely costs nothing to run.',
    ));
  }

  if (options.verbose) {
    // Show all available models grouped by provider
    console.log();
    console.log(chalk.white('  Available models by provider:\n'));
    const allProviderTypes = [...new Set(config.providers.map((p) => p.type))];
    for (const providerType of allProviderTypes) {
      const available = router.getModelsForProvider(providerType as Parameters<typeof router.getModelsForProvider>[0]);
      if (available.length === 0) continue;
      console.log(chalk.gray(`  ${providerType}:`));
      for (const m of available) {
        const override = config.models.t1 === m.id ? ' ← T1'
          : config.models.t2 === m.id ? ' ← T2'
          : config.models.t3 === m.id ? ' ← T3'
          : '';
        console.log(`    ${chalk.white(col(m.name, 28))}${chalk.gray(m.id)}${chalk.yellow(override)}`);
      }
      console.log();
    }
  }

  if (anyMissing) {
    console.log(chalk.yellow('  Some tiers have no available model. Run `cascade doctor` for details.\n'));
  } else {
    console.log(chalk.green('  All tiers are configured.\n'));
  }
}

/**
 * `cascade models set <tier> <provider:model|auto>` / `cascade models unset <tier>`.
 * Persists a per-tier provider+model binding to the workspace config so the CLI
 * and desktop app share the same routing choices. 'auto' (or `unset`) clears the
 * override and lets routing pick the best model for that tier.
 */
export async function setModelCommand(
  action: 'set' | 'unset',
  tierArg?: string,
  value?: string,
  workspace = process.cwd(),
): Promise<void> {
  const tier = (tierArg ?? '').toLowerCase();
  if (!['t1', 't2', 't3'].includes(tier)) {
    console.error(chalk.red(`  Invalid tier "${tierArg ?? ''}". Use t1, t2, or t3.`));
    console.log(chalk.gray('  e.g. cascade models set t1 anthropic:claude-opus-4-8'));
    process.exit(1);
  }
  const override = action === 'unset' ? 'auto' : (value ?? '').trim();
  if (action === 'set' && !override) {
    console.error(chalk.red('  Missing value. e.g. cascade models set t3 openai:gpt-4o-mini  (or "auto")'));
    process.exit(1);
  }

  let warnings: string[] = [];
  if (override !== 'auto') {
    const checked = checkModelSpec(override);
    if (!checked.ok) {
      console.error(chalk.red(`  ${checked.error}`));
      process.exit(1);
    }
    warnings = checked.warnings;
  }

  const cm = new ConfigManager(workspace);
  await cm.load();
  const config = cm.getConfig();
  const models = { ...config.models } as Record<string, string | undefined>;

  if (override === 'auto') delete models[tier];
  else models[tier] = override;

  await cm.updateConfig({ models });

  const label = override === 'auto' ? chalk.gray('auto (routing decides)') : chalk.white(override);
  console.log(chalk.green(`\n  ✓ ${tier.toUpperCase()} model set to ${label}`));
  const provider = override.includes(':') ? override.slice(0, override.indexOf(':')).toLowerCase() : null;
  if (provider && !config.providers.some((p) => p.type === provider)) {
    warnings.push(`No ${provider} key is configured here yet: add one in /settings → Models & keys.`);
  }
  for (const w of warnings) console.log(chalk.yellow(`  ⚠ ${w}`));
  console.log();
}

/** The providers a tier can be pinned to: `models set` refuses any other. */
export const SUPPORTED_PROVIDERS: readonly ProviderType[] = ['anthropic', 'openai', 'gemini', 'azure', 'openai-compatible', 'openrouter', 'ollama', 'chatgpt', 'copilot'];
/** Providers whose models are whatever the endpoint, or the person's plan, serves: there's no catalogue to check an id against. */
const OPEN_ENDED: ReadonlySet<string> = new Set(['azure', 'openai-compatible', 'openrouter', 'ollama', 'copilot']);

/**
 * Checks a `provider:model` (or bare model id) for `models set`. An unknown
 * provider is refused, with the list; a model id Cascade's catalogue doesn't
 * list is accepted with a warning, as the provider may serve ids newer than it.
 */
export function checkModelSpec(spec: string): { ok: true; warnings: string[] } | { ok: false; error: string } {
  const value = spec.trim();
  const colon = value.indexOf(':');
  const later = 'it will be checked when a run starts.';
  if (colon < 0) {
    if (Object.hasOwn(MODELS, value)) return { ok: true, warnings: [] };
    return { ok: true, warnings: [`"${value}" is not in Cascade's catalogue; ${later} Write it as provider:model to say which provider serves it.`] };
  }
  const provider = value.slice(0, colon).toLowerCase();
  const modelId = value.slice(colon + 1).trim();
  if (!(SUPPORTED_PROVIDERS as readonly string[]).includes(provider)) {
    return { ok: false, error: `Unknown provider "${value.slice(0, colon)}". Supported providers: ${SUPPORTED_PROVIDERS.join(', ')}.` };
  }
  if (!modelId) return { ok: false, error: `Missing the model after "${provider}:". e.g. cascade models set t3 ${provider}:<model id>` };
  if (OPEN_ENDED.has(provider)) return { ok: true, warnings: [] };
  const known = Object.values(MODELS).some((m) => m.id === modelId
    && (m.provider === provider || (provider === 'chatgpt' && m.provider === 'openai')));
  return known
    ? { ok: true, warnings: [] }
    : { ok: true, warnings: [`${modelId} is not in Cascade's catalogue for ${provider}; ${later}`] };
}

/** Pad a column to `width`, but always leave a 2-space gap if the value is too long. */
function col(s: string, width: number): string {
  return s.length < width ? s.padEnd(width) : `${s}  `;
}
