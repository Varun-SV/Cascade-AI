// ─────────────────────────────────────────────
//  Cascade AI — Section escalation policy
// ─────────────────────────────────────────────
//
//  The rules for "a worker stopped and asked a question" live here as pure
//  functions rather than inline in T2Manager.execute, because every bug this
//  feature has had was in these two decisions and neither was reachable by a
//  test while it sat inside a method that needs a live router to call.

import type { T3Result, T2Result } from '../../types.js';
import { hasAnswer } from './recovery.js';
import { classifyProviderError } from '../router/provider-errors.js';

/**
 * Should the user be asked?
 *
 * Deliberately NOT `determineStatus(results) === 'ESCALATED'`. That helper
 * checks `some(COMPLETED)` first, so a section with one finished worker and one
 * that stopped on a question reports PARTIAL — and gating on the aggregate
 * status meant the question was never asked at all, while the escalated
 * worker's output was dropped by the COMPLETED-only aggregation on its way out.
 */
export function sectionNeedsDecision(results: T3Result[]): boolean {
  return results.some((r) => r.status === 'ESCALATED');
}

/**
 * The terminal status for a section whose escalation is over — skipped by the
 * user, unanswered, or escalated again after its one retry.
 *
 * Never ESCALATED. T1 compiles every section whose status is not FAILED, so
 * leaving one ESCALATED lets it through as though it had finished — the exact
 * dead end this feature exists to remove. PARTIAL whenever any work survives,
 * because PARTIAL is what carries that work past T1's filter and is also the
 * honest description: something exists, it just is not finished.
 */
export function settledEscalationStatus(results: T3Result[]): T2Result['status'] {
  const hasWork = results.some(hasAnswer);
  return hasWork ? 'PARTIAL' : 'FAILED';
}

/**
 * Is a root section's T2 summary part of the run's answer?
 *
 * On a Moderate run `cascade.ts` leads the output with `sectionSummary` (see
 * composeRootSectionOutput) only when some worker COMPLETED. Otherwise it
 * returns the longest partial worker output plus the reasons, and the summary
 * appears nowhere in it.
 *
 * The presenter T2 streams its summary AS that answer, so it must stream
 * exactly when this holds. Clients append streamed tokens and fill a bubble
 * from the returned output only when nothing streamed, so a summary streamed
 * when this is false is the one text the transcript keeps and the run never
 * returned — on an unanswered escalation, the "no T3 workers completed"
 * placeholder in place of the worker's work and the timeout reason.
 */
export function summaryLeadsRootAnswer(results: T3Result[]): boolean {
  return results.some((r) => r.status === 'COMPLETED');
}

/**
 * The titles `cascade.ts` gives the one assignment of a run that has no
 * planner above it: the root T3 of a Simple run and the root T2 of a Moderate
 * one. They name a slot in the hierarchy, not anything the user asked for, so
 * no prompt a model answers from should show them: a model shown
 * "**Direct Request**" with an empty request wrote "There is no specific
 * question beyond "Direct Request."", and a manager shown section
 * "Direct Task" wrote "The worker returned "1989" for the Direct Task".
 */
const INTERNAL_TASK_LABELS = new Set(['direct request', 'direct task']);

export function isInternalTaskLabel(title: string | undefined): boolean {
  return INTERNAL_TASK_LABELS.has((title ?? '').trim().toLowerCase());
}

/**
 * Several workers' outputs as one text, each said once: an output that is
 * empty, or already contained in another kept output (a worker that repeated
 * its sibling's answer), is dropped. No labels, no commentary — the workers'
 * own words, in order. The fallback when no model writes the combined answer.
 */
export function joinWorkerOutputs(outputs: string[]): string {
  const norm = (t: string) => t.replace(/\s+/g, ' ').trim().toLowerCase();
  // Contained as whole words: "1989" is in "…fell in 1989.", but "42" is not in "1420 rows".
  const within = (inner: string, outer: string): boolean => {
    if (!outer.includes(inner)) return false;
    const re = new RegExp(`(?:^|[^\\p{L}\\p{N}])${inner.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:$|[^\\p{L}\\p{N}])`, 'u');
    return re.test(outer);
  };
  const kept: string[] = [];
  for (const raw of outputs) {
    const text = raw.trim();
    if (!text) continue;
    const n = norm(text);
    if (kept.some((k) => within(n, norm(k)))) continue;
    // A later output that contains an earlier one supersedes it.
    for (let i = kept.length - 1; i >= 0; i--) {
      if (within(norm(kept[i]!), n)) kept.splice(i, 1);
    }
    kept.push(text);
  }
  return kept.join('\n\n');
}

/**
 * The user-facing text for a root-T2 (Moderate complexity — no T1, one
 * section) run.
 *
 * The deliverable, once. The presenter T2's `sectionSummary` IS the answer
 * written for the user — the worker's own output when one worker did the
 * work, or one combined answer when several did (see T2Manager's
 * aggregateResults) — and it is the text that streamed. This used to return
 * the summary followed by every completed worker's output, so every Moderate
 * answer appeared twice, the first time as a manager's commentary about its
 * worker ("The worker returned "1989" for the Direct Task."). The completed
 * outputs are only the fallback for an empty summary.
 *
 * A MIXED section is possible here too: one worker completes while a
 * sibling's escalation times out, and T2 reports the section FAILED (see
 * T2Manager.execute's 'timeout' branch) even though there is completed
 * output to show. The recorded timeout reason lives in `t2Result.issues`,
 * and is appended so the answer does not read as the whole task.
 */
export function composeRootSectionOutput(
  t2Result: Pick<T2Result, 'sectionSummary' | 'status' | 'issues'>,
  completedOutputs: string[],
): string {
  let output = (t2Result.sectionSummary ?? '').trim() || joinWorkerOutputs(completedOutputs);
  if (t2Result.status === 'FAILED' && t2Result.issues?.length) {
    output += `\n\n_(incomplete: ${t2Result.issues.join('; ')})_`;
  }
  return output;
}

/**
 * The first of a section's issues that no answer from the person can fix: the
 * provider has no credit left, or the key was refused. Asking "retry, skip or
 * stop?" then only parks the run: in a hosted run that was five minutes of
 * "working" before the same error, while the person saw nothing to answer.
 * Only these two: a rate limit eases with time and a missing model can fail
 * over, so a retry can still succeed for those.
 */
export function unrecoverableIssue(issues: readonly string[]): string | undefined {
  return issues.find((issue) => {
    const kind = classifyProviderError(new Error(issue)).kind;
    return kind === 'quota_exhausted' || (kind === 'auth' && /authentication failed|invalid[_ ]api[_ ]key|incorrect api key/i.test(issue));
  });
}

/**
 * Why no question needs asking, when that is so: every worker waiting on a
 * decision (ESCALATED) stopped on an issue no answer can fix. Scoped to those
 * workers only. A section's issues also hold FAILED workers', and one worker
 * out of credit must not settle a different worker's question that a retry or
 * new guidance could answer. Undefined when any escalated worker still needs one.
 */
export function escalationCannotRecover(results: readonly T3Result[]): string | undefined {
  const escalated = results.filter((r) => r.status === 'ESCALATED');
  if (!escalated.length) return undefined;
  let first: string | undefined;
  for (const r of escalated) {
    const issue = unrecoverableIssue(r.issues);
    if (!issue) return undefined;
    first ??= issue;
  }
  return first;
}
