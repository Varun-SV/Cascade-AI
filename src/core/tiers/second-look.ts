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
import { existsSync, readdirSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { followsNote } from '../skills/choice.js';
import type { CascadeConfig, SkillOffer, T1ToT2Assignment, T3ResultPayload, T3SubtaskSpec } from '../../types.js';
import type { ToolRegistry } from '../../tools/registry.js';
import type { CascadeRouter } from '../router/index.js';
import { readGuardedWorkspaceFile } from '../../tools/utils/guarded-read.js';
import { plannedCallUsd } from '../router/run-budget.js';
import { acceptanceDirFor } from './acceptance-checks.js';
import { isSetting } from '../knowledge/project-settings.js';
import { readCommand, type Simple } from './shell-evidence.js';

export const SECOND_LOOK_SECTION_ID = 'second-look';
export const SECOND_LOOK_TITLE = 'Second look';

/** What can be tried by running it: programs, a page with its scripts in it among them, and data that a script can count and compare. */
const CAN_BE_TRIED = /\.(html?|py|ipynb|js|mjs|cjs|ts|mts|cts|tsx|jsx|vue|svelte|go|rs|java|kt|kts|scala|cs|fs|rb|php|swift|c|cc|cpp|cxx|h|hpp|m|sh|bash|ps1|sql|r|jl|lua|dart|ex|exs|pl|hs|csv|tsv|json|xlsx)$/i;
/** Settings and lock files say nothing about whether the work is right. */
const NOT_THE_WORK = /(^|\/)(package(-lock)?|tsconfig[^/]*|composer|\.[^/]*)\.json$|(^|\/)(node_modules|\.[^/]+|dist|build)\//i;
export const canBeTried = (file: string): boolean => CAN_BE_TRIED.test(file) && !NOT_THE_WORK.test(file);
/** Not data: a program writes that when it is run, which is no change of the work. */
export const isProgram = (file: string): boolean => canBeTried(file) && !/\.(csv|tsv|json|xlsx)$/i.test(file);
/** Less than this is seen at a glance: about sixty lines. */
const WORTH_CHARS = 2_500;
/** Tables that documents go by are worth it sooner: a script can hold the one against the other. */
const WITH_PROSE = { tried: 800, all: 5_000 };
const PROSE = /\.(md|markdown|txt|rst|adoc|docx|pdf)$/i;
/** A script this long, on another machine, did more than look something up: it may have written the work. */
const SCRIPT_CHARS = 400;
/** Running things is the whole point: reading alone found none of what this is for. Of what run_code runs, nobody can say whether it tried the work (concernsTheWork). */
const RUNNER = 'shell';

/** A file this run made, by its path in the workspace. */
export interface MadeFile {
  path: string;
  chars: number;
}

/** Whether what was made is enough, and of a kind, to go over again by running it. */
export function worthSecondLook(made: readonly MadeFile[]): boolean {
  const size = (kind: RegExp) => made.filter((f) => kind.test(f.path) && !NOT_THE_WORK.test(f.path)).reduce((n, f) => n + f.chars, 0);
  const tried = size(CAN_BE_TRIED);
  return tried >= WORTH_CHARS || (tried >= WITH_PROSE.tried && tried + size(PROSE) >= WITH_PROSE.all);
}

/** It takes about this many calls; with less than their price left under the user's cap, the answer comes first. */
const CALLS = 12;

/** Whether this run can have one at all, before anything is made: it is on, and something can be run. */
export function secondLookIsOn(tools: ToolRegistry, config: CascadeConfig): boolean {
  return config.secondLook !== false && Boolean(tools.getTool?.(RUNNER));
}

/**
 * Whether the run has one now that its work is done. A Thorough run has it for anything that can be
 * tried, also for a few changed lines (`thorough`): it has no other check by running.
 */
export function mayLookAgain(router: CascadeRouter, tools: ToolRegistry, config: CascadeConfig, thorough = false): boolean {
  if (!secondLookIsOn(tools, config) || router.isWrappingUp?.()) return false;
  const left = router.runBudget?.().workRemainingUsd;
  if (left != null && plannedCallUsd(router.getModelForTier?.('T3')) * CALLS > left) return false;
  const memory = router.peekRunMemory?.();
  const script = memory?.scriptElsewhere?.() ?? 0;
  if (thorough) return script >= SCRIPT_CHARS || Object.values(workTouched(router, tools)).flat().some(canBeTried);
  return script >= WORTH_CHARS || worthSecondLook(memory?.filesCreated?.() ?? []);
}

/** What the run made or changed (RunMemory.filesTouched), but for settings and what is Cascade's own. */
export function workTouched(router: CascadeRouter, tools: ToolRegistry): { sure: string[]; maybe: string[] } {
  const { sure = [], maybe = [] } = router.peekRunMemory?.()?.filesTouched?.() ?? {};
  // The names go into prompts: none of a file that no tool may touch.
  const root = tools.getTool?.('file_write')?.remote ? undefined : tools.getWorkspaceRoot?.();
  const theirs = (files: string[]) => files.filter((f) => !NOT_THE_WORK.test(f) && !(root && tools.isProtected?.(path.resolve(root, f))));
  return { sure: theirs(sure), maybe: theirs(maybe) };
}

/** What a command of a second look has to do with. */
export function theWork(taskId: string, router: CascadeRouter, tools: ToolRegistry): TheWork {
  return { dir: acceptanceDirFor(taskId), files: Object.values(workTouched(router, tools)).flat(), root: tools.getTool?.('shell')?.remote ? undefined : tools.getWorkspaceRoot?.().replace(/\\/g, '/') };
}

/** Python and Node with options of their own that leave a run as it is. */
const PYTHON = '(?:python[\\d.]*|py)(?: -[BuEsSIqbdv]+(?= )| -[WX] ?[^\\s-]\\S*)*';
const NODE_OPTION = '--(?:no-(?:warnings|deprecation|experimental-[\\w-]+)|enable-source-maps|experimental-(?:strip-types|transform-types|vm-modules|sqlite|test-coverage)|max-old-space-size=\\d+|stack-trace-limit=\\d+|trace-(?:warnings|uncaught|deprecation))';
/** A path, a module, or a test by its name. */
const A_NAME = /^[\w.@:/][\w./:@+[\]-]*$/;
const FROM_NPX = '^(?:npx (?:(?:-y|--yes) )?|(?:\\./)?(?:node_modules/\\.bin|vendor/bin)/)?';
/**
 * How a project's tests are run, whatever they name: how that starts, and the options that leave out
 * no test, `alone` and with a value after them. Any other may (`-run=…`, `--filter`), and most
 * runners are content when nothing is left. `named` is what may stand there beside options, by its
 * path, or `as` a module, or a task that has none. `within` says which folder it is run in.
 * `shows` is how it says that some have run; one that `fails` when there were none need not.
 */
const RUNS_TESTS: ReadonlyArray<{ starts: RegExp; alone?: RegExp; before?: RegExp; named?: RegExp; needs?: RegExp; as?: 'module' | 'task'; within?: RegExp; shows?: RegExp; fails?: true }> = [
  { starts: /^(?:npm|pnpm|yarn|bun)(?: run)? test(?::[\w:-]+)?(?= |$)/, alone: /^(?:--|-s|--silent|--run|--ci|--verbose|--coverage|--runInBand|--(?:no-)?colors?|--workspaces)$/, before: /^--prefix [^-]/, within: /^--prefix (.+)$/ },
  { starts: new RegExp(`^${PYTHON} -m unittest(?= |$)`), alone: /^(?:-[vqfbc]+|--(?:verbose|quiet|failfast|buffer|catch|locals))$/, before: /^(?:-[st] [^-]|-p (?:\*?_?tests?_?\*|\*_tests?|\w+)\.py$)/, named: A_NAME, as: 'module', within: /^-s (.+)$/, shows: /\bRan [1-9]\d* tests?\b/ },
  // It ends with an error of its own when nothing is left: `-k`, `-m`.
  { starts: new RegExp(`^(?:${PYTHON} -m )?pytest(?= |$)`), alone: /^(?:-[vqsxl]+|-r\w+|-n\d+|--(?:verbose|quiet|exitfirst|no-header|showlocals|disable-warnings|strict-markers|strict-config|(?:tb|color|maxfail|durations|capture|import-mode|cov|cov-report)=\S+|cov))$/, before: /^(?:-n (?:\d+|auto)|-W \S|-[km] [^-]|--(?:tb|maxfail|rootdir) [^-])/, named: A_NAME, fails: true },
  { starts: new RegExp(`${FROM_NPX}(?:vitest(?: run)?|jest)(?= |$)`), alone: /^(?:-i|--(?:run|silent|ci|runInBand|verbose|coverage|(?:no-)?color|no-cache|no-watch|watch=false|bail(?:=\d+)?|reporter=\w+))$/, before: /^--(?:config|reporter) [^-]/, named: /^(?!(?:list|init|bench|related|watch|dev)$)[\w.@][\w./-]*$/, fails: true },
  { starts: new RegExp(`${FROM_NPX}mocha(?= |$)`), alone: /^(?:-b|--(?:bail|exit|recursive|(?:no-)?colors?|reporter=\w+))$/, before: /^(?:-r|--require|--reporter) @?\w/, named: /^(?!init$)[\w.][\w./-]*$/, shows: /\b[1-9]\d* passing\b/ },
  { starts: new RegExp(`${FROM_NPX}playwright test(?= |$)`), alone: /^--(?:workers|reporter|retries)=\w+$/, named: A_NAME, fails: true },
  { starts: new RegExp(`${FROM_NPX}ava(?= |$)`), alone: /^(?:-v|--verbose|--serial)$/, fails: true },
  { starts: new RegExp(`${FROM_NPX}phpunit(?= |$)`), alone: /^(?:-v|--verbose|--testdox|--colors(?:=\w+)?|--stop-on-failure)$/, before: /^(?:-c|--configuration) [^-]/, named: A_NAME, shows: /\bOK \([1-9]\d* tests?\b|\bTests: [1-9]/ },
  { starts: /^(?:bundle exec )?rspec(?= |$)/, alone: /^(?:-b|--backtrace|--(?:no-)?color|--fail-fast)$/, before: /^(?:-f|--format) \w/, named: A_NAME, shows: /\b[1-9]\d* examples?\b/ },
  { starts: /^go test(?= |$)/, alone: /^-(?:v|race|failfast|cover|json|count=[1-9]\d*|(?:timeout|parallel|vet|shuffle|p)=\w+)$/, before: /^-(?:count [1-9]|(?:timeout|p) \w)/, named: /^(?:\.{1,2}(?:\/[\w./@+-]*)?|\/[\w./@+-]+|[\w./@+-]+\.go)$/, shows: /^ok\s+\S+\s+(?:[\d.]+m?s|\(cached\))(?!.*\[no tests to run\])|^\s*--- PASS|"Action":"pass",.*"Test":/m },
  { starts: /^cargo test(?= |$)/, alone: /^(?:-[qv]+|--(?:release|quiet|verbose|all|workspace|all-targets|all-features|locked|offline))$/, shows: /\btest result: ok\. [1-9]\d* passed\b/ },
  { starts: /^dotnet test(?= |$)/, alone: /^--(?:nologo|no-restore)$/, before: /^(?:-[cv]|--configuration|--verbosity) \w/, named: A_NAME, shows: /\bPassed:\s*[1-9]|\bTotal tests:\s*[1-9]/ },
  { starts: /^deno test(?= |$)/, alone: /^(?:-A|-q|--quiet|--allow-(?:all|read|write|net|env|run|sys))$/, named: A_NAME, shows: /\b[1-9]\d* passed\b/ },
  { starts: /^(?:swift|mix|flutter|zig) test(?= |$)/, alone: /^(?:-v|--verbose|--parallel|--trace|--color)$/, shows: /\bExecuted [1-9]\d* tests?\b|\b[1-9]\d* tests?, 0 failures\b|\bAll (?:[1-9]\d* )?tests passed\b/ },
  { starts: new RegExp(`^${PYTHON} (?:\\S*/)?(?:run_?)?tests?(?:\\.py)?(?= |$)`), alone: /^(?:-[vq]+|--(?:verbose|quiet|failfast|no-colors?|verbosity=\d|parallel(?:=\d+)?|settings=[\w.]+))$/, before: /^(?:-v \d|--(?:verbosity|parallel|settings) \w)/, named: A_NAME, as: 'task' },
  { starts: new RegExp(`^node(?: ${NODE_OPTION})* --test(?= |$)`), alone: new RegExp(`^(?:${NODE_OPTION}|--test-(?:reporter|concurrency|timeout)=\\w+)$`), named: A_NAME, shows: /^\s*(?:ℹ|#) pass [1-9]/m },
  { starts: /^mvn(?= |$)/, alone: /^(?:-[qBoeU]+|-ntp|--batch-mode|--no-transfer-progress)$/, before: /^-(?:pl|f) [^-]/, named: A_NAME, needs: /^(?:test|verify)$/, as: 'task', within: /^-(?:pl|f) (.+)$/, shows: /\bTests run: [1-9]/ },
  { starts: /^(?:\.\/gradlew|gradle)(?= |$)/, alone: /^(?:-q|--(?:quiet|no-daemon|info|stacktrace|console=plain|rerun-tasks|continue))$/, named: A_NAME, needs: /^(?:[\w:-]*:)?(?:test|check)$/, as: 'task' },
  { starts: /^make(?= |$)/, alone: /^(?:-[sBkw]+|-j\d*|--silent|--no-print-directory)$/, before: /^-[Cfj] [^-]/, named: /^[\w.:][\w.:-]*$/, needs: /(?:^|[-_:.])(?:tests?|check|verify)(?:$|[-_:.])/, as: 'task', within: /^-[Cf] (.+)$/ },
];
/** Where a shell sends something from or to, or a word. Digits are of the first only where they stand by themselves: `2>x`, not `a2>x`. */
const PIECES = /(\d*(?:<<<|<<-?|<>|<&|>>|>\||>&|[<>]))|((?:[^\s"'<>\\]|\\[^]|"(?:[^"\\]|\\[^])*"|'[^']*')+)/g;
/** The words of a command as its program gets them, without where its input and output go: that may stand between them. `to` is where its output goes. */
function wordsAndGoals(line: string): { words: string[]; to: string[] } {
  const words: string[] = [];
  const to: string[] = [];
  let sign: string | undefined;
  for (const [, goes, word] of line.matchAll(PIECES)) {
    if (goes !== undefined) { sign = goes; continue; }
    const plain = /^(["'])([^"']*)\1$/.exec(word!)?.[2] ?? word!;
    if (sign === undefined) words.push(plain);
    else if (sign.includes('>') && !(sign.endsWith('>&') && /^(?:\d+|-)$/.test(plain))) to.push(plain); // `2>&1` goes to no file.
    sign = undefined;
  }
  return { words, to };
}
const wordsOf = (line: string): string[] => wordsAndGoals(line).words;
/**
 * Where the tests are that a command runs: all that it names, and not what an option may leave of
 * them. undefined where that is not plain, and for any other command.
 */
function runsTests(line: string): string[] | undefined {
  for (const { starts, alone, before, named, needs, as, within } of RUNS_TESTS) {
    const start = starts.exec(line);
    if (!start) continue;
    const words = wordsOf(line.slice(start[0].length));
    const at: string[] = [];
    let folder = '.';
    let found = !needs;
    for (let i = 0; i < words.length; i++) {
      const word = words[i]!;
      if (alone?.test(word)) continue;
      const two = `${word} ${words[i + 1] ?? ''}`;
      if (before?.test(two)) {
        const to = within?.exec(two)?.[1];
        // `-f api/Makefile`, `-f api/pom.xml`: the folder that is in.
        if (to) folder = /(?:pom\.xml|akefile)$/.test(to) ? path.posix.dirname(to) : to;
        i++;
        continue;
      }
      if (!named?.test(word)) return undefined;
      found ||= needs!.test(word);
      if (as === 'task') { if (needs?.test(word) && word.includes(':')) at.push(word.split(':').slice(0, -1).filter(Boolean).join('/') || '.'); } // `:api:test`
      else if (word !== 'discover') at.push(as === 'module' && !/\/|\.py$/.test(word) ? word.replace(/\./g, '/') : word.replace(/::.*$|\/?\.{3}$/, '') || '.');
    }
    if (!found) return undefined;
    // A script that runs them says by its own place whose they are: `bin/test`, `tests/runtests.py`.
    const script = new RegExp(`^${PYTHON} (?!-)(\\S+)`).exec(start[0])?.[1];
    if (script) return [script.replace(/(^|\/)(?:bin|scripts?|tools|ci)\/[^/]*$/, '$1tests')];
    return (at.length ? at : ['.']).map((one) => (isAbsolute(one) ? one : path.posix.join(folder, one)));
  }
  return undefined;
}
/** What a run of tests says that ended well as there were none. */
export const ranNoTests = (said: string): boolean =>
  /\b(?:Ran|Executed|running) 0 tests\b|\bno tests? (?:to run|ran|found|executed|files? found)\b|\[no test files\]|\b0 (?:passing|passed|examples)\b|:test\w* NO-SOURCE\b|^(?:ℹ|#) tests 0$/im.test(said)
  && !/\b(?:Ran|Executed) [1-9]\d* tests?\b|\b[1-9]\d* (?:(?:tests? )?pass(?:ed|ing)?|examples?)\b|^ok\s+\S+\s+(?:[\d.]+m?s|\(cached\))\s*$|^(?:ℹ|#) tests [1-9]/im.test(said);

/** What the work is, to tell whether a command had to do with it. */
export interface TheWork {
  /** The run's folder for its checks, where the worker's script is. */
  dir: string;
  /** By their path in the project. */
  files: readonly string[];
  /** The project's folder. Not known of another machine. */
  root?: string | undefined;
  /** The folder that a command starts in, where that is not the project's. */
  from?: string | undefined;
}

/** What comes before the program a command starts. */
const BEFORE_IT = /^(?:(?:env|sudo|time|exec|do|then|else|if|while|!|\(|\{|timeout(?: -\S+)* \S+|\w+=\S*) )+/;
/** Programs that run what they are given: a script, or code. */
const RUNS_CODE = /^(?:python[\d.]*|py|node|bun|deno|tsx|ts-node|npx|bash|sh|zsh|ruby|php|perl|java|Rscript|julia|lua|go run|cargo run|dotnet run|run_code)(?: |$)/;

/** The code of a script, as a command that runs it. */
export const asCommand = (code: string): string => `run_code <<'END_OF_CODE'\n${code}\nEND_OF_CODE`;

/** Names in the environment that a shell, a language or a test runner goes by itself: options for it, or what it loads first. */
const GOES_BY = /(?:^|[^\w${.-])((?:PYTHON|PYTEST|NODE_|NPM_|npm_|JEST|VITEST|MOCHA|TS_NODE|TSX_|PLAYWRIGHT|PW_|DENO_|BUN_|GOFLAGS|GOTEST|CARGO|RUST|JAVA_|_JAVA_|JDK_|MAVEN|GRADLE|DOTNET|VSTEST|MAKE|GNUMAKE|MFLAGS|SPEC_|RUBY|PERL|PHP|BASH|SHELLOPTS|LD_|DYLD_)\w*|PATH|ENV)(?!\w)/g;
/** Of these, the ones that leave a run as it is. */
const LEAVES_IT = /^(?:PYTHON(?:PATH|HASHSEED|DONTWRITEBYTECODE|UNBUFFERED|IOENCODING|UTF8|WARNINGS|DEVMODE|FAULTHANDLER|PYCACHEPREFIX)|NODE_(?:ENV|PATH|NO_WARNINGS|DISABLE_COLORS|EXTRA_CA_CERTS)|RUST_(?:BACKTRACE|LOG)|CARGO_TERM_COLOR|JAVA_HOME)$/;
/** Whether a part of a command may give such options: it names one other than by `$`, in whatever way that is set then, or sets a name nobody can tell. */
const setsOptions = (run: string): boolean =>
  [...run.replace(/["'\\]/g, '').matchAll(GOES_BY)].some(([, name]) => !LEAVES_IT.test(name!)) || (/^export /.test(run) && wordsOf(run).slice(1).some((word) => /^["']?[^=]*[$`{]/.test(word)));

/**
 * What a command that went well as a whole says for certain to have run and gone well
 * (shell-evidence.ts), each as a command of its own, with the folder and the names it goes by.
 */
export function evidenceOf(command: string): string[] {
  const read = readCommand(command);
  if (read?.all.some((p) => setsOptions(p.run))) return [];
  return (read?.all ?? []).filter((p) => read!.sure.has(p)).map((p) => `${[...p.around, p.run].join(' && ')}${p.tag ? `\n${p.given}\n${p.tag}` : ''}`);
}

const startOf = (run: string): string => run.replace(/[ \t]+/g, ' ').replace(BEFORE_IT, '');

/** A path or the name of a file, where a word alone (`bun build`, `deno fmt`) is something to do, or a script of the project. */
const A_PATH = /^(?:\.{1,2}(?:\/|$)|\/|[a-z]:\/)|\.\w+$/i;
/**
 * The options of each program that leave a run as it is: `alone`, and with a value after them. Any
 * other may have it run nothing (`--check`), something else (`-c "…"`) or end well after an error.
 */
const LEAVES_A_RUN: ReadonlyArray<{ program: RegExp; alone?: RegExp; before?: RegExp; run?: true; spelt?: RegExp }> = [
  { program: /^(?:python[\d.]*|py)$/, alone: /^-(?:[BuEsSIqbdv]+|[WX].+)$/, before: /^-[WX] [^-]/ },
  { program: /^(?:node|tsx|ts-node|vite-node)$/, alone: new RegExp(`^${NODE_OPTION}$`), before: /^(?:-r|--require|--import|--loader) @?\w[\w/-]*$/, spelt: /^(?!(?:inspect|watch)$)/ },
  { program: /^(?:bash|sh|zsh)$/, alone: /^-[euxl]+$/, before: /^-[eux]*o (?:pipefail|errexit|nounset)$/ },
  { program: /^ruby$/, alone: /^-w$/ },
  { program: /^perl$/, alone: /^-w$/ },
  { program: /^java$/, alone: /^-(?:ea|jar)$/, before: /^-(?:cp|classpath) [^-]/ },
  { program: /^deno$/, alone: /^(?:run|-A|-q|--quiet|--allow-(?:all|read|write|net|env|run|sys))$/, spelt: A_PATH },
  { program: /^bun$/, alone: /^run$/, spelt: A_PATH },
  { program: /^go$/, alone: /^-race$/, run: true, spelt: /^(?:\.{1,2}(?:\/|$)|\/|[a-z]:\/)|\.go$/i },
  { program: /^(?:cargo|dotnet)$/, alone: /^(?:--release|-q|--quiet|--)$/, run: true },
  { program: /^(?:php|Rscript|julia|lua)$/ },
];
/** Of what npx starts, only what runs a script. */
const BY_NPX = /^npx (?:(?:-y|--yes) )?(tsx|ts-node|vite-node)(?:@[\w.-]+)?(?= )/;
/** The name of a file as it is, not put together by the shell: `x/*` only in a folder. */
const A_FILE = /^(?:\/|[a-z]:\/)?(?:[\w.@][\w./@+~:-]*\/\*\/)?[\w.@][\w./@+~:-]*$/i;

/** What a program is given to run, a file or a module of Python's, and what that is given in turn. undefined where it is not plain that it runs it. */
function givenToRun(run: string): { by: string; file?: string; module?: string; given: string[] } | undefined {
  const words = wordsOf(run.replace(BY_NPX, '$1'));
  const own = LEAVES_A_RUN.find(({ program }) => program.test(words[0] ?? ''));
  if (!own) return undefined;
  // Others of what these can do build, check or add what they are given.
  if (own.run && words[1] !== 'run') return undefined;
  let at = own.run ? 2 : 1;
  for (; at < words.length; at++) {
    if (own.before?.test(`${words[at]} ${words[at + 1] ?? ''}`)) at++;
    else if (!own.alone?.test(words[at]!)) break;
  }
  const given = words.slice(at + 1);
  // With `-P`, `-I` or `-E` Python looks for a module elsewhere.
  if (/^py/.test(words[0]!) && words[at] === '-m') return /^\w[\w.]*$/.test(given[0] ?? '') && !words.slice(1, at).some((word) => /^-\w*[PIE]/.test(word) && !/^-[WX]/.test(word)) ? { by: words[0]!, module: given[0]!, given: given.slice(1) } : undefined;
  return A_FILE.test((words[at] ?? '').replace(/ /g, '_')) && (own.spelt?.test(words[at]!) ?? true) ? { by: words[0]!, file: words[at]!, given } : undefined;
}
/** `bash -c "…"`, also behind other options: `bash -euo pipefail -c`, `sh -lc`. */
const GIVES_COMMANDS = /^(?:bash|sh|zsh)(?: -[euxl]+(?= )| -[eux]*o (?:pipefail|errexit|nounset))* -[euxl]*c /;

/**
 * The commands a shell is given with `-c "…"`. '' where it can't be told what they are: put
 * together from pieces, or filled in by the shell around it (`"… $? …"`).
 */
function commandsIn(rest: string): string {
  const quote = rest[0];
  if (quote !== '"' && quote !== "'") return /^[^\s"'\\$]*(?=\s|$)/.exec(rest)?.[0] ?? '';
  let i = 1;
  while (i < rest.length && rest[i] !== quote) i += rest[i] === '\\' && quote === '"' ? 2 : 1;
  if (/\S/.test(rest[i + 1] ?? ' ')) return '';
  const code = rest.slice(1, i);
  if (quote === "'") return code;
  return /(?:^|[^\\])(?:\\\\)*\$/.test(code) ? '' : code.replace(/\\(["\\$`])/g, '$1');
}
const isShell = (run: string): boolean => /^(?:bash|sh|zsh) /.test(run);

/** A program that is only asked about itself. */
const ASKS_IT = /(?:^| )(?:--version|--help)(?: |$)/;
/** What a program is given then, by most: `-h` may be a host to a few, which are to be tried in another way. */
const asksHow = (given: readonly string[]): boolean => given.some((word) => /^-[h?V]$/.test(word)) || /^(?:help|usage|version)$/.test(given[0] ?? '');

/** Options with which a shell still reads its commands from what it is given. */
const STILL_READS = /^-(?:[eux]*s?)$/;
/** A heredoc holds the commands of a shell that gets nothing else to run, and that nothing else is given to read. */
function readsItsHeredoc(run: string): boolean {
  const bare = run.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, 'Q');
  const inputs = [...bare.matchAll(/(?:(?:^|\s)(\d+))?(<<<|<<-?|<>|<&|<)/g)];
  if (inputs.length !== 1 || !inputs[0]![2]!.startsWith('<<') || inputs[0]![2] === '<<<' || !/^0*$/.test(inputs[0]![1] ?? '')) return false;
  const rest = bare.replace(/(?:\s\d+)?<<-?\s*[\w.-]+/, ' ').replace(/(?:\s\d+)?>{1,2}(?:&\s*[\d-]+|\s*\S+)/g, ' ');
  const words = rest.trim().split(/\s+/).slice(1);
  return words.every((word) => STILL_READS.test(word));
}

/** What a part of a command runs: tests, by where they are, a file or a module with what that is given, or commands for another shell. */
interface Runs { tests?: string[]; files?: string[]; given: string[]; commands?: string }

const isAbsolute = (file: string): boolean => /^(?:\/|[a-z]:\/)/i.test(file);
/** Where a path leads from a folder. undefined where the folder is not known. */
const leadsTo = (folder: string | undefined, to: string): string | undefined =>
  isAbsolute(to) ? path.posix.normalize(to) : folder === undefined ? undefined : path.posix.join(folder, to);

/**
 * Where a file is that a program is given from a folder. A shell goes back over a link the way it
 * came (`cd link && cd ..`), but a program that is given `../a.py` there gets the one beside what
 * the link leads to.
 */
function isAt(folder: string | undefined, to: string, root: string | undefined): string | undefined {
  const named = leadsTo(folder, to);
  if (!root || named === undefined) return named;
  const from = isAbsolute(to) ? to : `${isAbsolute(folder!) ? folder : `${root}/${folder}`}/${to}`;
  const [, inside = '', name = ''] = /^(.*)\/([^/]*)$/.exec(from.replace(/\/+$/, '')) ?? [];
  // It may be gone by now, and what it was in still there.
  const there = real(from) ?? (/^\.{1,2}$|^$/.test(name) ? undefined : real(inside)?.replace(/$/, `/${name}`));
  // By its name alone nobody can say where one leads that goes back.
  return there ?? (/(?:^|\/)\.\.(?:\/|$)/.test(to) && real(root) ? undefined : named);
}
/** Where the links in a path lead, as the system follows them. undefined when there is nothing. */
function real(file: string): string | undefined {
  try { return realpathSync.native(file).replace(/\\/g, '/'); } catch { return undefined; }
}

/** The folder a part of a command is in, undefined where that is not known, and the names that are kept in variables before it. */
function whereItIs(around: readonly string[], from = ''): { folder: string | undefined; kept: Map<string, string>; spelt: (as: string) => string } {
  let folder: string | undefined = from;
  const kept = new Map<string, string>();
  const spelt = (as: string) => (kept.size ? as.replace(/\$\{?(\w+)\}?/g, (was, name: string) => kept.get(name) ?? was) : as);
  for (const run of around) {
    const own = /^(?:export )?(\w+)=["']?([^\s"']*)["']?$/.exec(run);
    if (own) kept.set(own[1]!, own[2]!.replace(/\\/g, '/'));
    else if (/^cd(?: |$)/.test(run)) {
      const to = spelt(run.slice(3).trim().replace(/\\/g, '/')).replace(/^(["'])(.*)\1$/, '$2');
      folder = !to || /[$`*?~"']|^-/.test(to) ? undefined : leadsTo(folder, to);
    }
  }
  return { folder, kept, spelt };
}

/**
 * What a part of a command runs, as far as it is plain, with the files by where they are.
 * undefined for all else, and for what runs nothing.
 */
function whatRuns(around: readonly string[], { run: text, given }: Pick<Simple, 'run' | 'given'>, work: TheWork): Runs | undefined {
  const { folder, kept, spelt } = whereItIs(around, work.from);
  // What it prints is kept in a variable: `out=$(python3 check.py)`.
  const inside = /^\w+="?\$\((?!\()([^]*)\)"?$/.exec(text)?.[1];
  if (inside !== undefined) return { given: [], commands: [...around, inside].join(' && ') };
  const run = startOf(text);
  const line = spelt(run.replace(/\\(?=\w)/g, '/'));
  if (ASKS_IT.test(line)) return undefined;
  const tests = runsTests(line);
  if (tests) return { given: [], tests: [...new Set(tests)].map((to) => isAt(folder, to, work.root) ?? '\0') };
  const [first = '', ...others] = wordsOf(line);
  const at = (to: string): string => isAt(folder, to, work.root) ?? '\0';
  if (first.includes('/') && !/^\w+=/.test(first)) return asksHow(others) ? undefined : { files: [at(first)], given: [] };
  const commands = GIVES_COMMANDS.exec(run);
  if (commands) return { given: [], commands: `${around.map((one) => `${one} && `).join('')}${commandsIn(run.slice(commands[0].length))}` };
  if (isShell(run) && given && readsItsHeredoc(run) && (/<<-?\s*["']/.test(run) || !/[$\\`]/.test(given))) return { given: [], commands: `${around.map((one) => `${one}\n`).join('')}${given}` };
  const plain = givenToRun(line);
  if (!plain || asksHow(plain.given)) return undefined;
  if (plain.file !== undefined) return { files: startedBy(plain.by, [at(plain.file), leadsTo(folder, plain.file) ?? '\0'], work.root), given: [...new Set(plain.given)].map(at) };
  // Python looks for a module from the folder it is in, and in those it is told of.
  const also = /(?:^|\s)PYTHONPATH=["']?([^\s"']*)/.exec(spelt(text))?.[1] ?? kept.get('PYTHONPATH') ?? '';
  const file = moduleIn(['.', ...also.split(':').filter(Boolean)].map((at) => (/[$`*?~"']/.test(at) ? undefined : isAt(folder, at, work.root))), plain.module!, work.root);
  return file === undefined ? undefined : { given: [], files: [file] };
}

/**
 * The files that run when a program is given this one, or a folder: which that starts there is up
 * to the program, and for Node also to a `package.json`, which may name any. None where it is not certain.
 */
function startedBy(program: string, [at, named]: readonly [string, string], root: string | undefined): string[] {
  if (!root) return [at];
  const [folder, asNamed] = [at, named].map((one) => path.posix.normalize(isAbsolute(one) ? one : `${root}/${one}`).replace(/\/$/, '')) as [string, string];
  const isIn = (where: string): string[] => { try { return readdirSync(where); } catch { return []; } };
  let there: string[];
  try { there = readdirSync(folder); } catch { return [at]; } // A file, as most are.
  const one = (names: readonly string[]): string[] => (names.length === 1 ? [`${folder}/${names[0]}`] : []);
  if (/^py/.test(program)) return one(there.filter((name) => name === '__main__.py'));
  // Go leaves out files for another system or a tag that was not given, and fails when nothing is left: only a single one has surely run.
  if (program === 'go') return one(there.filter((name) => /^[^._].*\.go$/.test(name) && !name.endsWith('_test.go')));
  // Before what is in a folder comes a file of its name that lies beside it: `web.js` for `node web`.
  const beside = [folder, asNamed].some((one) => isIn(path.posix.dirname(one)).some((name) => name.startsWith(`${nameOf(one)}.`) && /\.(?:[cm]?[jt]sx?|json|node)$/.test(name)));
  if (beside || there.includes('package.json')) return [];
  if (program === 'node') return one(there.filter((name) => name === 'index.js'));
  return /^(?:tsx|ts-node|vite-node|bun)$/.test(program) ? one(there.filter((name) => /^index\.[cm]?[jt]sx?$/.test(name))) : [];
}

/**
 * The file that Python runs for a module: of the first of these folders that has one of that name,
 * where a package comes before a file. undefined where that can't be looked up.
 */
function moduleIn(folders: ReadonlyArray<string | undefined>, module: string, root: string | undefined): string | undefined {
  if (!root) return undefined;
  const [top = ''] = module.split('.');
  for (const folder of folders) {
    if (folder === undefined) return undefined;
    const has = (file: string) => existsSync(path.resolve(root, folder, file));
    if (!has(`${top}.py`) && !has(top)) continue;
    const at = module.replace(/\./g, '/');
    const file = has(`${at}/__init__.py`) || !has(`${at}.py`) ? `${at}/__main__.py` : `${at}.py`;
    return has(file) ? isAt(folder, file, root) : undefined;
  }
  return undefined;
}

const nameOf = (file: string): string => file.split('/').at(-1)!;
/** On Windows a path is one however its letters are written, and Git's shell has its own way to begin it. */
const alike = (file: string): string => (process.platform === 'win32' ? file.replace(/\\/g, '/').replace(/^\/([a-z])\//i, '$1:/').toLowerCase() : file);
/**
 * Tells what a path is that a command names: a file of the work, in the run's own folder, or tests.
 * Where the work itself is gets looked up once for them all, as a command may name thousands.
 */
function knowsPaths({ dir, files, root }: TheWork): { isTheWork: (at: string) => boolean; isOurs: (at: string) => boolean; areForTheWork: (at: string) => boolean } {
  const places = (root ? [root, real(root) ?? root] : []).map((one) => `${alike(one).replace(/\/$/, '')}/`);
  /** Where a file is in the project. As it is, where it is not in there or nobody knows. */
  const inProject = (file: string): string => {
    const at = isAbsolute(file) ? places.find((one) => `${alike(file)}/`.startsWith(one)) : undefined;
    return at ? file.slice(at.length) || '.' : file;
  };
  // Each may be a link itself, or in a folder that is one.
  const linked = (file: string): string[] => (root ? [inProject(real(`${root}/${file}`) ?? file)] : []);
  const theirs = [...new Set(files.flatMap((file) => [path.posix.normalize(file), ...linked(file)]).map(alike))];
  const ours = [dir, `${dir.slice(0, dir.lastIndexOf('/'))}/*`, ...linked(dir)];
  const isTheWork = (at: string): boolean => {
    const is = alike(inProject(at)).replace(/(?<=.)\/$/, '');
    return theirs.some((its) => is === its || (!root && isAbsolute(is) && is.endsWith(`/${its}`)));
  };
  /** Also when it is written with a star. */
  const isOurs = (at: string): boolean => {
    const is = inProject(at);
    return ours.some((its) => is.startsWith(`${its}/`) || (!root && isAbsolute(is) && is.includes(`/${its}/`)));
  };
  /** Whether tests are those of the project the work is in, or the worker's own, by where they are. Those of the whole project are. */
  const areForTheWork = (at: string): boolean => {
    const is = inProject(`${at.replace(/\/$/, '')}/`).replace(/\/$/, '') || '.';
    if (is === '\0' || isAbsolute(is) || /^\.\.(?:\/|$)/.test(is)) return false;
    const parts = is.split('/');
    const first = parts.findIndex((part) => FOR_TESTS.test(part) || /[a-z]Tests?(?:\.|$)/.test(part));
    const project = (first < 0 ? parts : parts.slice(0, first)).join('/') || '.';
    return project === '.' || isOurs(`${project}/test`) || theirs.some((its) => `${its}/`.startsWith(`${alike(project)}/`));
  };
  return { isTheWork, isOurs, areForTheWork };
}

/** A folder or a file for tests, by its name: what stands before it is the project they are for. */
const FOR_TESTS = /^(?:tests?|specs?|__tests__|e2e)$|^(?:run_?)?tests?[_.-]|[_.-](?:tests?|spec)(?:[_.-]|$)/i;

/**
 * Whether a command that went well has run the work, its tests, or the worker's own script on it,
 * and these went well too. To make the folder for that script, write it or copy a file is none of
 * these, though the same names stand in it. Nor is code that is typed into the command itself
 * (`python3 -c "…"`, a heredoc, run_code): whether that tries the work, and would fail with it,
 * can't be told from its text. Only what a shell is given are commands again.
 */
export function concernsTheWork(command: string, work: TheWork, deep = 0): boolean {
  return evidenceOf(command).some((one) => {
    const parts = [...(readCommand(one)?.all ?? [])];
    const its = parts.pop();
    const runs = its && whatRuns(parts.map((p) => p.run), its, work);
    if (!runs) return false;
    if (runs.commands !== undefined) return deep < 2 && concernsTheWork(runs.commands, work, deep + 1);
    const { isTheWork, isOurs, areForTheWork } = knowsPaths(work);
    // Or another script, that is given a file of the work.
    return Boolean(runs.tests?.some(areForTheWork)) || Boolean(runs.files?.some(isOurs)) || [...(runs.files ?? []), ...runs.given].some(isTheWork);
  });
}

/** Ways to put something into a file without a program of the work. */
const WRITES = /^(?:sed|perl) (?:\S+ )*-\w*i|^(?:tee|cp|mv|rm|truncate) /;

const mayWrite = (run: string): boolean => WRITES.test(run) || wordsAndGoals(run).to.some((to) => to !== '/dev/null') || (RUNS_CODE.test(run) && !givenToRun(run));

/** It is read by people, or looked at: no program goes by it. */
const FOR_PEOPLE = /\.(?:md|mdx|rst|adoc|css|scss|less|svg|png|jpe?g|gif|webp|ico|pdf|docx?|pptx?|odt|rtf|mp[34]|wav|woff2?)$|(?:^|\/)\.cascade\//i;
/** Whether what was tried before a change of this file may come out another way now: a program, data, a setting, or anything else that is of the `known` work. */
export const matters = (file: string, known: readonly string[]): boolean =>
  canBeTried(file) || isSetting(file) || (known.includes(file) && !FOR_PEOPLE.test(file) && !isLeftBehind(file));

/** It writes into no file that it does not name. */
const LEAVES_DATA = /^(?:cd|set|export|exit|echo|printf|test|\[|true|false|:|sleep|wait|kill|pkill|mkdir|rm|rmdir|chmod|touch|ls|cat|head|tail|grep|wc|cmp|diff|pwd)(?: |$)|^\w+=|^curl(?= )(?!.*\s-\w*[oO]|.*--(?:output|remote))/;

/**
 * How data came to be changed by a command. Data that a program of the work writes when it is run
 * is what that is for ('the work'). Where a check of the worker's own had its hand in it, that
 * check has seen it as it is now, and none before it ('a check'). Data that anything else has
 * written, `sed -i`, code typed in for once or a helper script, has not been tried since.
 */
export function whoWroteData(command: string, changed: readonly string[], work: TheWork, deep = 0): 'the work' | 'a check' | 'something else' {
  const data = changed.filter((f) => !isProgram(f) && matters(f, work.files)).map(nameOf);
  const named = (text: string) => data.some((name) => text.includes(name));
  if (!data.length) return 'the work';
  const read = readCommand(command);
  if (!read) return 'something else';
  const by = new Map(read.all.map((p) => [p, hand(p)] as const));
  const hands = [...by.values()];
  // Of what runs side by side, the check may have been over before the other wrote.
  if (!hands.length || hands.includes('something else') || read.together.some((parts) => parts.some((p) => by.get(p) === 'a check') && parts.filter((p) => by.get(p) !== 'nothing').length > 1)) return 'something else';
  return hands.includes('a check') ? 'a check' : 'the work';

  function hand(p: Simple): 'the work' | 'a check' | 'something else' | 'nothing' {
    const run = startOf(p.run);
    if (named(p.given) || (named(p.run) && mayWrite(run))) return 'something else';
    const runs = whatRuns(p.around, p, work);
    if (runs?.commands !== undefined) return deep < 2 ? whoWroteData(runs.commands, changed, work, deep + 1) : 'something else';
    if (RUNS_WITHIN.test(p.run)) return 'something else';
    const { isTheWork, isOurs, areForTheWork } = knowsPaths(work);
    if (runs?.tests) return runs.tests.some(areForTheWork) ? 'the work' : 'something else';
    if (runs?.files?.some(isOurs)) return 'a check';
    return runs?.files?.some(isTheWork) ? 'the work' : LEAVES_DATA.test(run) ? 'nothing' : 'something else';
  }
}

/** What stands in it is run as well: `$(…)`, `<(…)`. */
const RUNS_WITHIN = /`|\$\((?!\()|[<>]\(/;
/**
 * Whether what a command printed bears out that tests have run, as far as it ran any: many runners
 * end well when they find none. One whose words are not known, as those of `npm test` are the
 * project's own, must at least not have been kept from saying so.
 */
export function showsThatTestsRan(command: string, said: string, deep = 0): boolean {
  return (readCommand(command)?.all ?? []).every((p) => {
    const runs = whatRuns(p.around, p, { dir: '\0', files: [] });
    if (runs?.commands !== undefined) return deep >= 2 || showsThatTestsRan(runs.commands, said, deep + 1);
    const line = startOf(p.run);
    // What it says is how it is used.
    if (!runsTests(line)) return !runs?.files || !/^\s*usage\b/i.test(said);
    const { shows, fails } = RUNS_TESTS.find(({ starts }) => starts.test(line))!;
    return fails || (shows ? shows.test(said) : !wordsAndGoals(line).to.length && !ranNoTests(said));
  });
}

/** What it names is gone after it. */
const REMOVES = /^rm(?: |$)/;

/**
 * Whether a command may have changed the work on another machine, where nobody can look what has.
 * It did not where every part of it plainly is the work itself, its tests, a check of the worker's
 * own, or something that only looks; and what it writes goes to Cascade's folder or `/tmp`.
 */
export function mayHaveChangedIt(command: string, work: TheWork, deep = 0): boolean {
  return readCommand(command)?.all.some((p) => {
    const runs = whatRuns(p.around, p, work);
    if (runs?.commands !== undefined) return deep >= 2 || mayHaveChangedIt(runs.commands, work, deep + 1);
    if (RUNS_WITHIN.test(p.run)) return true;
    const { folder, spelt } = whereItIs(p.around, work.from);
    const run = startOf(p.run);
    const { words, to } = wordsAndGoals(spelt(run));
    const goals = REMOVES.test(run) ? [...to, ...words.slice(1).filter((word) => !/^-[rfv]+$/.test(word))] : to;
    if (!goals.every((goal) => A_FILE.test(goal) && /^\/(?:dev\/null$|tmp\/)|(?:^|\/)\.cascade\//.test(leadsTo(folder, goal) ?? ''))) return true;
    const { isTheWork, isOurs, areForTheWork } = knowsPaths(work);
    if (runs?.tests) return !runs.tests.some(areForTheWork);
    if (runs?.files) return !runs.files.some((at) => isOurs(at) || isTheWork(at));
    return !LEAVES_DATA.test(run);
  }) ?? true;
}

/** The files and folders that a command that went well has surely removed, by where they are. */
export function removedBy(command: string, from = ''): string[] {
  const read = readCommand(command);
  return (read?.all ?? []).filter((p) => read!.sure.has(p)).flatMap((p) => {
    const { folder, spelt } = whereItIs(p.around, from);
    const run = startOf(p.run);
    return REMOVES.test(run) ? wordsOf(spelt(run)).slice(1).filter((word) => A_FILE.test(word) && !word.includes('*')).flatMap((word) => leadsTo(folder, word) ?? []) : [];
  });
}

/** Files that are only there for a moment, by where they are: beside the work, or in a folder for that. */
const FOR_A_MOMENT = /^[^/]+$|(?:^|\/)(?:tmp|temp|scratch)\//;
/** They name no other file that the work would need. */
const NAMES_NOTHING = /^\.cascade\/|\.(?:png|jpe?g|gif|webp|ico|pdf|mp[34]|wav|woff2?|zip|gz)$/i;
/** More than this is not gone through. */
const MOST_TO_SEARCH = 1_000_000;
/**
 * Whether the work can do without a file that was added to it and is gone again: a scratch file
 * that none of the `others` names, by its name or as a module. One in a folder of the work may be
 * found by that folder alone, as a migration is, and a setting by its name; one that is named in
 * what was `asked` for is wanted. Where one of the others can't be read, or is not to be, nobody knows.
 */
export async function wasOnlyScratch(file: string, others: readonly string[], tools: ToolRegistry, asked = ''): Promise<boolean> {
  const name = nameOf(file);
  if (!FOR_A_MOMENT.test(file) || isSetting(file) || asked.includes(name)) return false;
  const called = new Set([name, name.replace(/\.[^.]*$/, '')]);
  for (const other of others) {
    if (NAMES_NOTHING.test(other) || isLeftBehind(other)) continue;
    const text = (await readGuardedWorkspaceFile(tools, other, MOST_TO_SEARCH).catch(() => null))?.text;
    if (text === undefined || text.split(/[^\w.-]+/).some((word) => called.has(word) || word.split('.').some((part) => called.has(part)))) return false;
  }
  return true;
}

/**
 * Whether a second look came to its end: its report holds (it passed its check, which was not left
 * out for the budget, or was replaced by plainReport), and its worker ran the work or a check of it, successfully, after the
 * last change it made. Only then is it said that the work was gone over.
 */
export const lookedThrough = ({ status, tried, checked }: Pick<T3ResultPayload, 'status' | 'tried' | 'checked'>, work: TheWork): boolean =>
  status === 'COMPLETED' && checked === true && (tried ?? []).some((command) => concernsTheWork(command, work));

/** What a run of the work leaves behind, or git goes by. */
const LEFT_BEHIND = /\.(db|sqlite\d?|db-\w+|sqlite\d?-\w+|log|lock|pyc|tmp|bak|swp)$|(^|\/)\.git(ignore|keep|attributes)$/i;
/** What can't be tried, a text, a stylesheet or a drawing: whether it is right shows only to who has read it. */
export const isToRead = (file: string): boolean => !canBeTried(file) && !NOT_THE_WORK.test(file);
/** By its name alone: it can be what somebody asked for all the same. */
export const isLeftBehind = (file: string): boolean => LEFT_BEHIND.test(file);

/** The code that is run goes to another folder itself, or has something run there. */
const GOES_ELSEWHERE = /\b(?:chdir|pushd|popd)\b|\bcwd\s*[:=]|(?:^|[\s;&|"'({])cd\s|\s(?:-C|--chdir|--directory)\b/;
/** The files that a command names, by their path in the project, as far as that is certain. */
function pathsIn(command: string, root: string, several: boolean): Set<string> {
  const lines = readCommand(command)?.all ?? [];
  const its = lines.at(-1);
  const found = new Set<string>();
  if (!its) return found;
  let folder = root;
  for (const run of its.around.filter((r) => r.startsWith('cd '))) {
    const to = run.slice(3).trim().replace(/^(["'])(.*)\1$/, '$2');
    if (/[$~*?`"'\\]|^-/.test(to)) return found;
    folder = path.posix.resolve(folder, to);
  }
  const text = `${its.run}\n${its.given}`;
  if (GOES_ELSEWHERE.test(text)) return found;
  // Put together, or from another folder: a name alone does not say which of several files it is.
  const byName = !several || !/\b(?:join|Path|chdir|resolve|dirname)\b/.test(text);
  for (const [word] of text.matchAll(/[^\s"'`()[\]{},;:=<>|&]+/g)) {
    if (/[$~*?\\]/.test(word) || (!byName && !word.includes('/'))) continue;
    const inside = path.posix.relative(root, path.posix.resolve(folder, word));
    if (inside && !inside.startsWith('..')) found.add(inside);
  }
  return found;
}

/** Whether a second look has tried this very file: a database can't be read, but its entries can be counted. */
export function triedIt(looks: ReadonlyArray<Pick<T3ResultPayload, 'tried'>>, file: string, { root, files }: { root: string; files: readonly string[] }): boolean {
  const name = file.split('/').at(-1)!;
  const several = files.filter((f) => f.split('/').at(-1) === name).length > 1;
  return looks.some((l) => l.tried?.some((command) => concernsTheWork(command, { dir: '\0', files: [file], root }) && pathsIn(command, root.replace(/\\/g, '/'), several).has(file)));
}

const plain = (line: string): string => line.replace(/\s+/g, ' ').trim();
/** The number that `file_read`, `cat -n` and `grep -n` put before a line. */
const NUMBER = /^\s*\d+[\t:]/;

/** The lines a worker has had before it, by what its tools returned and what it wrote itself. */
export class LinesSeen {
  private readonly lines = new Set<string>();

  add(shown: string): void {
    for (const line of shown.split('\n')) { this.lines.add(plain(line)); this.lines.add(plain(line.replace(NUMBER, ''))); }
  }

  /** It replaced `before` by `after` in a file that is `now` like this: the lines it did that in are known where it knew them before. */
  edited(before: string, after: string, now: string): void {
    if (!after) return;
    // A letter that is everywhere in a long file says nothing: such a file is for the review.
    for (let at = now.indexOf(after), n = 0; at >= 0 && n < 200; at = now.indexOf(after, at + after.length), n++) {
      const from = now.lastIndexOf('\n', at - 1) + 1;
      const end = now.indexOf('\n', at + after.length);
      const to = end < 0 ? now.length : end;
      if (this.has(now.slice(from, at) + before + now.slice(at + after.length, to))) this.add(now.slice(from, to));
    }
  }

  /** Whether it was all of this text. One line that is missing may be the price that is wrong. */
  has(text: string): boolean {
    return text.split('\n').map(plain).every((line) => !line || this.lines.has(line));
  }
}

const TEXT_CHARS = 400_000;

/** Keep what a call of a second look has put before it: what came back, what it wrote, and the lines it changed. */
export async function noteSeen(seen: LinesSeen, tools: ToolRegistry, { name, input }: { name: string; input: Record<string, unknown> }, result: string, file: string): Promise<void> {
  seen.add(result);
  for (const own of [input['content'], input['command'], input['code']]) if (typeof own === 'string') seen.add(own);
  const { old_string: before, new_string: after } = input;
  if (name !== 'file_edit' || !isToRead(file) || typeof before !== 'string' || typeof after !== 'string') return;
  const now = (await readGuardedWorkspaceFile(tools, file, TEXT_CHARS).catch(() => null))?.text;
  if (now) seen.edited(before, after, now);
}

/**
 * The texts of the run that a second look has read: what is in them was in what its tools returned.
 * That a command named one proves nothing, and a file of the same name in another folder is another.
 */
export async function textsRead(router: CascadeRouter, tools: ToolRegistry, seen: LinesSeen): Promise<string[]> {
  const { sure, maybe } = workTouched(router, tools);
  const read: string[] = [];
  for (const file of [...sure, ...maybe].filter(isToRead)) {
    const text = (await readGuardedWorkspaceFile(tools, file, TEXT_CHARS).catch(() => null))?.text;
    if (text !== undefined && seen.has(text)) read.push(file);
  }
  return read;
}

/** For a review of the rest: what a second look has settled. */
export const settledLine = (files: readonly string[], sections: readonly string[], gone: readonly string[] = []): string => `${gone.length ? `
Written, and not there any more: ${gone.slice(0, MOST_FILES).join(', ')}. Where the person asked for one of these, it is missing.` : ''}
The rest of the work has been tried by running it, by somebody who made none of it: ${[...files.slice(0, MOST_FILES), ...sections.map((s) => `the section "${s}"`)].join(', ')}. It is settled and not shown here. Judge only what is shown here, and take nothing of the rest for missing.`;

const list = (files: readonly string[]): string => `${files.slice(0, MOST_FILES).map((f) => `\`${f}\``).join(', ')}${files.length > MOST_FILES ? ` and ${files.length - MOST_FILES} more` : ''}`;
/** Of what it wrote, the files that are of any concern to the person: not its own notes and scripts. */
const ofTheWork = (files: readonly string[]): string[] => files.filter((f) => (canBeTried(f) || (isToRead(f) && !isLeftBehind(f))) && !/(^|\/)\./.test(f));

/** Said under the answer when a second look did not come to its end, with the files it may have left half changed. */
export function unfinishedNote(looks: ReadonlyArray<Pick<T3ResultPayload, 'wrote'>>): string {
  const files = ofTheWork([...new Set(looks.flatMap((l) => l.wrote ?? []))]);
  return `_A second look at the finished work was begun and could not be finished. ${files.length ? `It had changed ${list(files)}. ` : ''}Take the work as not checked a second time._`;
}

/** The report on a second look whose own words did not hold: what its tools show. */
export function plainReport(wrote: readonly string[]): string {
  const files = ofTheWork(wrote);
  return `**The finished work was gone over a second time and tried by running it.**${files.length ? ` Changed in that: ${list(files)}.` : ''}`;
}

export interface Look {
  request: string;
  /** Rules that are often left unsaid in work of this kind. */
  rules: readonly string[];
  /** Cascade's own folder for this run, for what the worker needs while it works. */
  dir: string;
  /** What the run made or changed, for sure and maybe (workTouched). */
  files: { sure: readonly string[]; maybe: readonly string[] };
  /** The work was looked at before, and changed since for this reason. */
  since?: string;
  /** The skills some of it was done by. */
  skills?: readonly SkillOffer[];
}

/** More names than this are a list nobody reads. */
const MOST_FILES = 40;

/** What the worker is asked. */
export function secondLookPrompt({ request, rules, dir, files, since, skills = [] }: Look): string {
  const list = (names: readonly string[]) => `${names.slice(0, MOST_FILES).join(', ')}${names.length > MOST_FILES ? `, and ${names.length - MOST_FILES} more` : ''}`;
  const theirs = [
    files.sure.length ? `They made or changed: ${list(files.sure)}. ` : '',
    files.maybe.length ? `These changed while a script of theirs ran, and are most likely theirs too: ${list(files.maybe)}. Somebody else may be working in this folder: change one of these only when it is clearly part of what was asked for. ` : '',
  ].join('');
  return `Somebody was given the request below, and their finished work is in the workspace. You are the last one to look at it before it goes to the person who asked. You have years of experience in the field it is about, and you answer for it when something goes wrong later.

<request>
${request}
</request>
${followsNote(skills)}
${theirs}What was there before is not their work: leave it as it is, unless the request needs it changed.
${since ? `
The work was looked at once already, and changed after that for this reason:
${since}
The rules and the script of that first look are in ${dir}/, as far as it got. Start from them: go through steps 1 to 4 for what was changed and what it touches, and run the whole script again. What was changed for that reason stays changed.
` : ''}
1. Before you open their work, write down every rule that finished work has to keep, in ${dir}/rules.md: the ones the request states, every file and part it asks for among them, and the ones it leaves unsaid because anyone with experience in that field takes them for granted. Go through everything that can be done with it, one by one, and ask of each: What if it is done twice, too late, in the wrong order, by somebody who should not do it, or by two people at the same moment? What if the thing it is done to is already finished, cancelled, or not there? What if something it needs is empty, only spaces, zero, negative, enormous, or no real date? What must never be lost, changed afterwards, or decided in silence without telling anybody?${rules.length ? `
   These are often left unsaid in work of this kind. Keep the ones that apply:
${rules.map((r) => `   - ${r}`).join('\n')}` : ''}
2. Try every rule on the real work by running it: a script in ${dir}/ that prints for each rule whether it holds. Reading the work is not enough. Let it end with an exit code other than 0 when a rule does not hold, and run it so that this shows: no "|| true", and not piped into another command. Use only what is there: if something cannot be installed, do without it.
3. Put right what does not hold, with as small a change as you can. A rule that the work can keep by itself, with what it is given (a name, a date, what happened before), it keeps by itself: do not leave it to the people who use it, or to a sentence in the README. Keep every name, format and behaviour the request asks for: where a rule of yours and the request disagree, the request wins. Leave alone what works. Guard against people's mistakes, not against a broken computer. What is absurd, such as a number with a hundred digits, is refused like any other wrong input: build nothing to make it work.
4. Run your script and their own tests again until all of it holds, and add tests for what you put right to theirs.

Leave nothing behind outside ${dir}/ that is not part of the work.`;
}

/** Asked once, when it hands in its report and nothing it ran shows by its result that the work holds, as it is now. */
export const tryItOnceMore = (dir: string): string => `Your report is not handed over yet. Since the last change to the work, no run of your script or of the tests has shown by its own result that it went well: it stood beside other commands, or was run before that change. Run your script in ${dir}/ once more, from its file and as the only command of the call. If there is none, run their tests that way. Put right what it finds, and run it again until it ends without an error. Then write your whole report again, as it was asked for, without a word about this message. Where neither can be run here, do nothing more and write the report again.`;

/** The answer it gives: what the person reads about it. */
const EXPECTED = 'For the person who asked, in their language and in plain words. First one short line in bold: that the finished work was gone over a second time. Then at most six short lines: what you put right and what it does now, and anything only they can decide. No list of what was fine already, and nothing about rules.md or your script. If there was nothing to put right, one line that says what you tried.';

/** What the report is checked against: held against how to do the work, six lines on what came of it fell short. */
const CHECK_AS = `Somebody has gone over finished work a second time, and this is the report on it for the person who had asked for that work. Check the report alone:
- completeness: it says that the work was gone over again, and then what was put right, or what was tried when there was nothing to put right.
- correctness: what it says was changed, tried or found is borne out by the tool calls.
- compliance: it is a short text in the language of that person. Only a report of more than a page, or in another language, fails this. How it is worded, a count of tests in it or a hint on how to use something is no fault.
How good the work itself is, or what else could have been looked at, is not judged here.`;

/** The one subtask of the second look. */
export function secondLookSubtask(look: Look): T3SubtaskSpec {
  return {
    subtaskId: `${SECOND_LOOK_SECTION_ID}-1`,
    subtaskTitle: SECOND_LOOK_TITLE,
    description: secondLookPrompt(look),
    expectedOutput: EXPECTED,
    constraints: [],
    checkAs: CHECK_AS,
    // The files its description names are there already, whoever made them.
    producesFiles: false,
    peerT3Ids: [],
    dependsOn: [],
  };
}

/** The second look as a section of a Thorough run, after the others. `suffix` tells that of a fix pass apart. */
export function secondLookSection(look: Look, suffix = ''): T1ToT2Assignment {
  return {
    sectionId: `${SECOND_LOOK_SECTION_ID}${suffix}`,
    sectionTitle: SECOND_LOOK_TITLE,
    description: 'Go over the finished work as somebody who did not make it, by trying it, and put right what does not hold.',
    expectedOutput: EXPECTED,
    constraints: [],
    t3Subtasks: [secondLookSubtask(look)],
  };
}
