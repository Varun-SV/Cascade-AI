/**
 * Depth: how much of the organization a run uses, in words a person picks by.
 *
 * Underneath it is `routing.forceTier`, the run's root tier, which the config,
 * the desktop app and the web app have always carried. Depth only names its
 * values for what they do, so nothing that stored a tier needs to change:
 *
 *   auto      Cascade decides per request (the classifier)
 *   quick     one agent works alone: the fastest and cheapest (T3)
 *   standard  a manager splits the work across workers (T2)
 *   thorough  a planner, managers and workers, with review and a fix pass (T1)
 */

export type RunDepth = 'auto' | 'quick' | 'standard' | 'thorough';
export type ForceTier = 'auto' | 'T1' | 'T2' | 'T3';

export const RUN_DEPTHS: ReadonlyArray<{ depth: RunDepth; tier: ForceTier; label: string; help: string }> = [
  { depth: 'auto', tier: 'auto', label: 'Auto', help: 'Cascade decides for each request' },
  { depth: 'quick', tier: 'T3', label: 'Quick', help: 'One agent works alone: fastest and cheapest' },
  { depth: 'standard', tier: 'T2', label: 'Standard', help: 'A manager splits the work across workers' },
  { depth: 'thorough', tier: 'T1', label: 'Thorough', help: 'A planner, managers and workers, with review and a fix pass: slower, more checked' },
];

/** The depth a stored tier means; anything unknown is Auto. */
export function depthForTier(tier: string | undefined): RunDepth {
  return RUN_DEPTHS.find((d) => d.tier === tier)?.depth ?? 'auto';
}

/** The tier a depth is stored as. */
export function tierForDepth(depth: RunDepth): ForceTier {
  return RUN_DEPTHS.find((d) => d.depth === depth)?.tier ?? 'auto';
}

/**
 * A depth from what a person typed: its name in any case, or the tier it is
 * stored as (t1, T2…), which older docs and habits use. Undefined otherwise.
 */
export function parseDepth(raw: string | undefined): RunDepth | undefined {
  const s = raw?.trim().toLowerCase();
  if (!s) return undefined;
  return RUN_DEPTHS.find((d) => d.depth === s || d.tier.toLowerCase() === s)?.depth;
}

/** "Thorough" and the like, for a decision trail or a status line. */
export function depthLabel(depth: RunDepth): string {
  return RUN_DEPTHS.find((d) => d.depth === depth)?.label ?? 'Auto';
}
