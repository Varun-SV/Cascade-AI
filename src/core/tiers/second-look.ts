/**
 * The second look: somebody else goes over finished work before it is handed over.
 *
 * Measured on six business requests, a strong model alone and Cascade alike missed the same
 * few things: a claim approved by the person who made it, a payment dated next year, an
 * appointment moved after it was over. Nobody had asked for those rules, and whoever builds
 * something checks it against what they built. Tests written before the work from the plan
 * caught few of them, and a reviewer who only reads caught none.
 *
 * What did catch them is what a careful colleague does: before looking at the work, write
 * down every rule it has to keep, said or not; try each on the real thing; put right what
 * does not hold. The rules come first on purpose: read first, the work sets what is asked of it.
 *
 * It is one worker, after the work, where something was made that can be run or counted
 * (worthSecondLook). It gets the request, the kinds of rules that are often left unsaid
 * (domain-checklists.ts) and, in a Thorough run, those the planner listed. It gets nothing of
 * what the work's maker said about it.
 */
import type { CascadeConfig, T1ToT2Assignment, T3SubtaskSpec } from '../../types.js';
import type { ToolRegistry } from '../../tools/registry.js';
import type { CascadeRouter } from '../router/index.js';
import { plannedCallUsd } from '../router/run-budget.js';

export const SECOND_LOOK_SECTION_ID = 'second-look';
export const SECOND_LOOK_TITLE = 'Second look';

/** What can be tried by running it: programs, and data that a script can count and compare. */
const CAN_BE_TRIED = /\.(py|ipynb|js|mjs|cjs|ts|mts|cts|tsx|jsx|vue|svelte|go|rs|java|kt|kts|scala|cs|fs|rb|php|swift|c|cc|cpp|cxx|h|hpp|m|sh|bash|ps1|sql|r|jl|lua|dart|ex|exs|pl|hs|csv|tsv|json|xlsx)$/i;
/** Settings and lock files say nothing about whether the work is right. */
const NOT_THE_WORK = /(^|\/)(package(-lock)?|tsconfig[^/]*|composer|\.[^/]*)\.json$|(^|\/)(node_modules|\.[^/]+|dist|build)\//i;
/** Less than this is seen at a glance: about sixty lines. */
const WORTH_CHARS = 2_500;
/** Running things is the whole point: reading alone found none of what this is for. */
const RUNNERS = ['shell', 'run_code'];

/** A file this run made, by its path in the workspace. */
export interface MadeFile {
  path: string;
  chars: number;
}

/** Whether what was made is enough, and of a kind, to go over again by running it. */
export function worthSecondLook(made: readonly MadeFile[]): boolean {
  const work = made.filter((f) => CAN_BE_TRIED.test(f.path) && !NOT_THE_WORK.test(f.path));
  return work.reduce((n, f) => n + f.chars, 0) >= WORTH_CHARS;
}

/** It takes about this many calls; with less than their price left under the user's cap, the answer comes first. */
const CALLS = 12;

/** Whether this run can have one at all, before anything is made: it is on, and something can be run. */
export function secondLookIsOn(tools: ToolRegistry, config: CascadeConfig): boolean {
  return config.secondLook !== false && RUNNERS.some((t) => tools.getTool?.(t));
}

/** Whether the run has one now that its work is done. */
export function mayLookAgain(router: CascadeRouter, tools: ToolRegistry, config: CascadeConfig): boolean {
  if (!secondLookIsOn(tools, config) || router.isWrappingUp?.()) return false;
  const left = router.runBudget?.().workRemainingUsd;
  if (left != null && plannedCallUsd(router.getModelForTier?.('T3')) * CALLS > left) return false;
  return worthSecondLook(router.peekRunMemory?.()?.filesCreated?.() ?? []);
}

/** What the worker is asked. `dir`: Cascade's own folder for this run, for what it needs while it works. */
export function secondLookPrompt(request: string, rules: readonly string[], dir: string): string {
  return `Somebody was given the request below, and their finished work is in the workspace. You are the last one to look at it before it goes to the person who asked. You have years of experience in the field it is about, and you answer for it when something goes wrong later.

<request>
${request}
</request>

1. Before you open their work, write down every rule that finished work has to keep, in ${dir}/rules.md: the ones the request states, and the ones it leaves unsaid because anyone with experience in that field takes them for granted. Go through everything that can be done with it, one by one, and ask of each: What if it is done twice, too late, in the wrong order, by somebody who should not do it, or by two people at the same moment? What if the thing it is done to is already finished, cancelled, or not there? What if something it needs is empty, only spaces, zero, negative, enormous, or no real date? What must never be lost, changed afterwards, or decided in silence without telling anybody?${rules.length ? `
   These are often left unsaid in work of this kind. Keep the ones that apply:
${rules.map((r) => `   - ${r}`).join('\n')}` : ''}
2. Try every rule on the real work by running it: a script in ${dir}/ that prints for each rule whether it holds. Reading the work is not enough. Use only what is there: if something cannot be installed, do without it.
3. Put right what does not hold, with as small a change as you can. A rule that the work can keep by itself, with what it is given (a name, a date, what happened before), it keeps by itself: do not leave it to the people who use it, or to a sentence in the README. Keep every name, format and behaviour the request asks for. Leave alone what works, and guard against people's mistakes, not against a broken computer.
4. Run your script and their own tests again until all of it holds, and add tests for what you put right to theirs.

Leave nothing behind outside ${dir}/ that is not part of the work.`;
}

/** The answer it gives: what the person reads about it. */
const EXPECTED = 'For the person who asked, in their language and in plain words. First one short line in bold: that the finished work was gone over a second time. Then at most six short lines: what you put right and what it does now, and anything only they can decide. No list of what was fine already, and nothing about rules.md or your script. If there was nothing to put right, one line that says what you tried.';

/** The one subtask of the second look. */
export function secondLookSubtask(request: string, rules: readonly string[], dir: string): T3SubtaskSpec {
  return {
    subtaskId: `${SECOND_LOOK_SECTION_ID}-1`,
    subtaskTitle: SECOND_LOOK_TITLE,
    description: secondLookPrompt(request, rules, dir),
    expectedOutput: EXPECTED,
    constraints: [],
    // The files its description names are there already, whoever made them.
    producesFiles: false,
    peerT3Ids: [],
    dependsOn: [],
  };
}

/** The second look as the last section of a Thorough run. */
export function secondLookSection(request: string, rules: readonly string[], dir: string): T1ToT2Assignment {
  return {
    sectionId: SECOND_LOOK_SECTION_ID,
    sectionTitle: SECOND_LOOK_TITLE,
    description: 'Go over the finished work as somebody who did not make it, by trying it, and put right what does not hold.',
    expectedOutput: EXPECTED,
    constraints: [],
    t3Subtasks: [secondLookSubtask(request, rules, dir)],
  };
}
