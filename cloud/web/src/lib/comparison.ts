/**
 * Cascade against the same model on its own: seven jobs that Cascade was never
 * tuned on, three runs of each on either side. Every number on the page is counted
 * from these. The README tells how it was done, under "How Cascade compares with a
 * model on its own".
 */
export interface ComparedJob {
  job: string;
  /** What is checked in every run of it. */
  checks: number;
  /** How many of these each run missed, in the order they were run. */
  cascade: readonly [number, number, number];
  alone: readonly [number, number, number];
}

export const COMPARED: readonly ComparedJob[] = [
  { job: 'School library loans', checks: 27, cascade: [0, 0, 0], alone: [0, 0, 1] },
  { job: 'Theatre seat sales', checks: 28, cascade: [1, 0, 0], alone: [1, 1, 1] },
  { job: 'Housing co-op votes', checks: 27, cascade: [0, 0, 0], alone: [0, 0, 0] },
  { job: 'Roofers’ hours and wages', checks: 27, cascade: [0, 0, 0], alone: [1, 2, 2] },
  { job: 'Museum short links', checks: 23, cascade: [0, 0, 0], alone: [0, 0, 1] },
  { job: 'Sports club fees', checks: 25, cascade: [0, 0, 1], alone: [0, 1, 1] },
  { job: 'Class trip handouts', checks: 22, cascade: [2, 1, 2], alone: [2, 1, 1] },
];

/** For one run, on average: dollars at the model's list price, and minutes. */
export const COST_OF_A_RUN = { cascade: { usd: 0.58, minutes: 6 }, alone: { usd: 0.1, minutes: 1.5 } } as const;
export const COMPARED_WITH = 'GPT-6.2 Sol';

export type Side = 'cascade' | 'alone';

export function tally(side: Side, jobs: readonly ComparedJob[] = COMPARED): { runs: number; full: number; missed: number; checks: number } {
  const runs = jobs.flatMap((one) => one[side].map((missed) => ({ missed, checks: one.checks })));
  return {
    runs: runs.length,
    full: runs.filter((run) => run.missed === 0).length,
    missed: runs.reduce((sum, run) => sum + run.missed, 0),
    checks: runs.reduce((sum, run) => sum + run.checks, 0),
  };
}
