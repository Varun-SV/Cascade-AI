/**
 * Depth: how much of the organization a run uses. Stored as the run's root
 * tier (forceTier), named here for what each one does. The same names as the
 * CLI's /depth and the web app (src/core/depth.ts).
 */
export type ForceTier = 'auto' | 'T1' | 'T2' | 'T3';

export const DEPTHS: ReadonlyArray<{ value: ForceTier; label: string; help: string }> = [
  { value: 'auto', label: 'Auto', help: 'Cascade decides for each request' },
  { value: 'T3', label: 'Quick', help: 'One agent works alone: fastest and cheapest' },
  { value: 'T2', label: 'Standard', help: 'A manager splits the work across workers' },
  { value: 'T1', label: 'Thorough', help: 'A planner, managers and workers, with review and a fix pass: slower, more checked' },
];

/** What each stored tier is called, for a select's labels. */
export const DEPTH_LABELS: Record<string, string> = Object.fromEntries(DEPTHS.map((d) => [d.value, d.label]));

/** One line for a tooltip: every depth and what it does. */
export const DEPTH_HINT = DEPTHS.map((d) => `${d.label}: ${d.help}`).join('. ') + '.';
