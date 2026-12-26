import results from '../../../../benchmarks/2026-12/results.json';
import swe from '../../../../benchmarks/2026-12/swe-bench/results.json';

/**
 * Cascade against the same model on its own: seven jobs that Cascade was never
 * tuned on, three runs of each on either side. Every number on the page is counted
 * from the record of these runs. How it was done is told beside that record.
 */
export type Side = 'cascade' | 'alone';
interface Run { job: string; side: string; checks: number; missed: string[]; usd: number; seconds: number }
const RUNS: readonly Run[] = results.runs;

export interface ComparedJob {
  job: string;
  /** What is checked in every run of it. */
  checks: number;
  /** How many of these each run missed, in the order they were run. */
  cascade: readonly number[];
  alone: readonly number[];
}

const NAMES: Record<string, string> = {
  library: 'School library loans', tickets: 'Theatre seat sales', votes: 'Housing co-op votes', hours: 'Roofers’ hours and wages',
  links: 'Museum short links', dues: 'Sports club fees', trip: 'Class trip handouts',
};
const missedIn = (job: string, side: Side): number[] => RUNS.filter((run) => run.job === job && run.side === side).map((run) => run.missed.length);

export const COMPARED: readonly ComparedJob[] = Object.entries(NAMES).map(([job, name]) => ({
  job: name, checks: RUNS.find((run) => run.job === job)!.checks, cascade: missedIn(job, 'cascade'), alone: missedIn(job, 'alone'),
}));
const full = (runs: readonly number[]): number => runs.filter((missed) => !missed).length;
/** The jobs in which the model alone had more runs with nothing missed. The page names them. */
export const BETTER_ALONE: readonly string[] = COMPARED.filter((one) => full(one.alone) > full(one.cascade)).map((one) => one.job);
export const COMPARED_WITH = 'GPT-6.2 Sol';

export interface Tally { runs: number; full: number; missed: number; checks: number; /** Of one run, on average. */ usd: number; /** Of one run, on average, to the half minute. */ minutes: number }
export function tally(side: Side): Tally {
  const runs = RUNS.filter((run) => run.side === side);
  const sum = (of: (run: Run) => number): number => runs.reduce((all, run) => all + of(run), 0);
  return {
    runs: runs.length, full: runs.filter((run) => !run.missed.length).length, missed: sum((run) => run.missed.length), checks: sum((run) => run.checks),
    usd: sum((run) => run.usd) / runs.length, minutes: Math.round(sum((run) => run.seconds) / runs.length / 30) / 2,
  };
}

/** Single bugs from SWE-bench Verified, described exactly: here Cascade was no better, and the page says so. */
export const BUGS = {
  tasks: swe.runs.filter((run) => run.side === 'cascade').length,
  cascade: swe.runs.filter((run) => run.side === 'cascade' && run.solved).length,
  alone: swe.runs.filter((run) => run.side === 'alone' && run.solved).length,
};
