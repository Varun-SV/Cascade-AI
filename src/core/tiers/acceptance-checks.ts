/**
 * Check by running: acceptance tests written before the work, run after it.
 *
 * Measured on a business-style brief, a reviewer that reads managers'
 * summaries approved work that accepted expenses dated 2099, and a rule the
 * planner had listed was still not built. Reading cannot tell; running can.
 * So a Thorough run that builds files now has its planner write runnable
 * acceptance tests from the request, its unstated requirements and the plan,
 * into the workspace, before any worker starts:
 *
 * - every worker is told where the tests are, to make its part pass them,
 *   and never to change them;
 * - a last section runs them and fixes the code (never the tests) until they
 *   pass, or reports what fails and why;
 * - the final review reads that section's result, the test output itself.
 *
 * The tests are the request's and the plan's, never a benchmark's: the
 * planner writes them for each request from what it says.
 */
import type { T1ToT2Assignment, T2Result } from '../../types.js';
import { writeGuardedWorkspaceFile, type GuardedWriteHost } from '../../tools/utils/guarded-write.js';

/** Where the tests go, relative to the workspace: inside Cascade's own folder, readable by workers. */
export const ACCEPTANCE_DIR = '.cascade/acceptance';
const MAX_TEST_CHARS = 60_000;
/** Python by the name it has on this system. Its unittest is always there; pytest often is not, and workers spent most of a run trying to get it. */
const PYTHON = process.platform === 'win32' ? 'python' : 'python3';
const MAX_COMMAND_CHARS = 300;
/** Section id of the step that runs the tests; a fix pass adds its own. */
export const ACCEPTANCE_SECTION_ID = 'acceptance-checks';

export interface AcceptanceChecks {
  /** Workspace-relative path of the test file, under ACCEPTANCE_DIR. */
  path: string;
  /** The one command, run from the workspace root, that runs the tests. */
  command: string;
  /** The test file's contents. */
  content: string;
}

/** This run's own folder for its tests, under ACCEPTANCE_DIR: a run never writes into another's. */
export function acceptanceDirFor(taskId: string): string {
  const id = taskId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40) || 'run';
  return `${ACCEPTANCE_DIR}/${id}`;
}

/**
 * What is kept there is Cascade's: git does not list it among the person's changes, so it is not
 * committed with them. Written once, and never over a file of theirs.
 */
export async function hideFromGit(tools: GuardedWriteHost): Promise<void> {
  await writeGuardedWorkspaceFile(tools, `${ACCEPTANCE_DIR}/.gitignore`, '*\n');
}

/** The prompt that asks for the tests, to be written under `dir` (acceptanceDirFor). */
export function acceptanceChecksPrompt(goal: string, plan: { sections: readonly T1ToT2Assignment[] }, dir: string = ACCEPTANCE_DIR): string {
  const planned = plan.sections.map((s) => {
    const files = s.t3Subtasks.flatMap((t) => t.files ?? []);
    const checks = s.t3Subtasks.flatMap((t) => t.acceptance ?? []);
    return `- ${s.sectionTitle}: ${s.description}${files.length ? `\n  files: ${files.join(', ')}` : ''}${checks.length ? `\n  checks: ${checks.join('; ')}` : ''}`;
  }).join('\n');
  return `Before anyone builds this, write the acceptance tests the finished work must pass.

THE REQUEST:
${goal}

THE PLAN:
${planned}

Write ONE test file that checks the finished work from the outside, the way the person who asked would: the behaviour, names, formats, status codes and rules the request states, the unstated requirements listed with it, and the interfaces the request or the plan names (modules, functions, endpoints, commands, files).

Rules:
- Test only what the request, its unstated requirements or the plan say. Invent no names: where the request leaves a name open, use the plan's.
- Small tests, each named for the one requirement it checks. At most 25.
- Use the language of what is being built, and a test runner that comes with it: for Python, unittest; for JavaScript or TypeScript, node:test. Only the standard library besides the code under test. Nothing may have to be installed: whether it is, and can be, is not known here.
- Put the file under ${dir}/ and give the one command that runs it from the workspace root (for Python, ${PYTHON} -m unittest discover -s ${dir}; the file is then ${dir}/test_acceptance.py, and imports the work as from the workspace root).
- If nothing is being built that a test can run (a question, writing, research, a design, a document), skip.

Reply with only JSON, one of:
{"skip": true}
{"path": "${dir}/<file>", "command": "<one command>", "content": "<the whole test file>"}`;
}

/** The tests from the reply, or null: skipped, unreadable, or outside the rules (path under `dir`, size, one command). */
export function parseAcceptanceChecks(reply: string, dir: string = ACCEPTANCE_DIR): AcceptanceChecks | null {
  const start = reply.indexOf('{');
  const end = reply.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(reply.slice(start, end + 1));
  } catch {
    return null;
  }
  const o = parsed as { skip?: unknown; path?: unknown; command?: unknown; content?: unknown };
  if (!o || typeof o !== 'object' || o.skip === true) return null;
  if (typeof o.path !== 'string' || typeof o.command !== 'string' || typeof o.content !== 'string') return null;
  const file = o.path.trim().replace(/\\/g, '/').replace(/^\.\//, '');
  const command = o.command.trim();
  if (!file.startsWith(`${dir}/`) || file.split('/').includes('..') || file.length > 200) return null;
  if (!command || command.length > MAX_COMMAND_CHARS || /[\r\n]/.test(command)) return null;
  if (!o.content.trim() || o.content.length > MAX_TEST_CHARS) return null;
  return { path: file, command, content: o.content };
}

/** The line every worker's subtask carries while the tests exist. */
export function acceptanceConstraint(checks: AcceptanceChecks): string {
  return `The acceptance tests in ${checks.path} (run with: ${checks.command}) are how the finished work is checked. Read them, make your part pass them, and never edit them.`;
}

/**
 * The plan with the tests in it: every subtask carries acceptanceConstraint,
 * and a last section, after all the others, runs the tests and fixes the code
 * until they pass. `suffix` tells a fix pass's run of it apart.
 */
export function withAcceptanceChecks<T extends { sections: T1ToT2Assignment[] }>(plan: T, checks: AcceptanceChecks, suffix = ''): T {
  const line = acceptanceConstraint(checks);
  const sections = plan.sections
    .filter((s) => !s.sectionId.startsWith(ACCEPTANCE_SECTION_ID))
    .map((s) => ({
      ...s,
      t3Subtasks: s.t3Subtasks.map((t) => ({ ...t, constraints: [...(t.constraints ?? []), line] })),
    }));
  const id = `${ACCEPTANCE_SECTION_ID}${suffix}`;
  const run: T1ToT2Assignment = {
    sectionId: id,
    sectionTitle: 'Run the acceptance checks',
    description: `Run the acceptance tests with: ${checks.command}`,
    expectedOutput: 'The test run\'s output, with every test passing, or the tests that still fail and why',
    constraints: [],
    dependsOn: sections.map((s) => s.sectionId),
    t3Subtasks: [{
      subtaskId: `${id}-run`,
      subtaskTitle: 'Run the acceptance tests and fix what fails',
      description: `From the workspace root, run: ${checks.command}
If a test fails, fix the code it tests (never the test) and run them again, until every test passes. If a test contradicts the user's request, the request wins: leave that test failing and say which test and why. Finish by showing the last run's summary line.`,
      expectedOutput: 'The last test run\'s summary (for example "25 passed"), and for any test still failing, its name and why',
      constraints: ['Never edit, skip or delete the acceptance tests.'],
      acceptance: [`${checks.command} passes`],
      // It runs the tests; the file it names is there already. A worker that
      // read it as a deliverable made a copy of the tests instead.
      producesFiles: false,
      peerT3Ids: [],
      dependsOn: [],
    }],
  };
  return { ...plan, sections: [...sections, run] };
}

/** Whether the acceptance tests ran, by what the tool reported, not what a model said. */
export type AcceptanceStatus = 'passed' | 'failed' | 'not run';

/** Whitespace-insensitive form of a command. */
function squashCommand(command: string): string {
  return command.replace(/\s+/g, ' ').trim();
}

/**
 * Whether a recorded command IS a run of the test command: exactly it, or it
 * after nothing but `cd <dir> &&` steps. A command that only mentions it
 * (`echo "<command>"`), pipes it into something else (whose exit status the
 * shell reports instead), or adds anything around it is not counted: a success
 * there says nothing about the tests.
 */
function isDesignatedRun(recorded: string, wanted: string): boolean {
  const parts = squashCommand(recorded).split(' && ');
  if (parts.at(-1) !== wanted) return false;
  return parts.slice(0, -1).every((p) => /^cd [^;&|<>`$()'"\\]+$/.test(p));
}

/**
 * The acceptance tests' status, from the shell commands the latest run step's
 * workers actually ran (T3Result.commandRuns, recorded from each command's
 * exit status): passed when the last designated run of the test command
 * succeeded, failed when it did not, not run when the step never ran it
 * (skipped for the budget, failed before it, ended without running it, or ran
 * it only in a form whose exit status is not the tests', see isDesignatedRun).
 */
export function acceptanceStatus(results: readonly T2Result[], checks: AcceptanceChecks): AcceptanceStatus {
  const step = [...results].reverse().find((r) => r.sectionId.startsWith(ACCEPTANCE_SECTION_ID));
  if (!step) return 'not run';
  const wanted = squashCommand(checks.command);
  const runs = step.t3Results.flatMap((r) => r.commandRuns ?? []).filter((run) => isDesignatedRun(run.command, wanted));
  const last = runs.at(-1);
  return !last ? 'not run' : last.ok ? 'passed' : 'failed';
}
