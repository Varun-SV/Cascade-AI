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
import path from 'node:path';
import type { CascadeConfig, T1ToT2Assignment, T3ResultPayload, T3SubtaskSpec } from '../../types.js';
import type { ToolRegistry } from '../../tools/registry.js';
import type { CascadeRouter } from '../router/index.js';
import { readGuardedWorkspaceFile } from '../../tools/utils/guarded-read.js';
import { plannedCallUsd } from '../router/run-budget.js';
import { readCommand } from './shell-evidence.js';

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
/** Running things is the whole point: reading alone found none of what this is for. */
const RUNNERS = ['shell', 'run_code'];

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
  return config.secondLook !== false && RUNNERS.some((t) => tools.getTool?.(t));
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

/** Python with its own options, some of which take a value: `-W error`. */
const PYTHON = '(?:python[\\d.]*|py)(?: -[WX] [^\\s-]\\S*| -\\w+)*';
/** Commands that run a project's tests, whatever they name. */
const RUNS_TESTS = new RegExp(`^(?:${[
  '(?:npm|pnpm|yarn|bun)(?: run)? test\\b', `${PYTHON} -m (?:unittest|pytest)\\b`, '(?:npx )?(?:pytest|vitest|jest|mocha|ava|playwright|phpunit|rspec)\\b',
  '(?:go|cargo|dotnet|deno|swift|mix|flutter|zig) test\\b', `${PYTHON} (?:\\S*/)?(?:run_?)?tests?(?:\\.py)?(?: |$)`, 'node(?: --[\\w-]+)*? --test\\b', '(?:mvn|gradle|\\./gradlew|make)\\b.*\\b(?:test|check|verify)\\b',
].join('|')})`);

/** What the work is, to tell whether a command had to do with it. */
export interface TheWork {
  /** The run's folder for its checks, where the worker's script is. */
  dir: string;
  files: readonly string[];
}

/** What comes before the program a command starts. */
const BEFORE_IT = /^(?:(?:env|sudo|time|exec|do|then|else|if|while|!|\(|\{|timeout(?: -\S+)* \S+|\w+=\S*) )+/;
/** Programs that run what they are given: a script, or code. */
const RUNS_CODE = /^(?:python[\d.]*|py|node|bun|deno|tsx|ts-node|npx|bash|sh|zsh|ruby|php|perl|java|Rscript|julia|lua|go run|cargo run|dotnet run|run_code)(?: |$)/;

/** The code of a script, as a command that runs it. */
export const asCommand = (code: string): string => `run_code <<'END_OF_CODE'\n${code}\nEND_OF_CODE`;

/**
 * What a command that went well as a whole says for certain to have run and gone well
 * (shell-evidence.ts), each as a command of its own, with the folder and the names it goes by.
 * Where it changed files (`changed`) of the work itself: only what it ran after the last part that
 * wrote one of them, and nothing where no part can be made out that did.
 */
export function evidenceOf(command: string, changed?: readonly string[]): string[] {
  const read = readCommand(command);
  if (!read) return [];
  const names = changed?.map((f) => f.split('/').at(-1)!);
  const wrote = names ? read.all.map((p) => (p.given || mayWrite(startOf(p.run))) && names.some((name) => p.run.includes(name) || p.given.includes(name))).lastIndexOf(true) : -1;
  // One in the background may still have been at it.
  if (names && (wrote < 0 || read.behind)) return [];
  return read.all.slice(wrote + 1).filter((p) => read.sure.has(p)).map((p) => `${[...p.around, p.run].join(' && ')}${p.tag ? `\n${p.given}\n${p.tag}` : ''}`);
}

const startOf = (run: string): string => run.replace(/[ \t]+/g, ' ').replace(BEFORE_IT, '');
/** Also behind other options: `bash -lc`, `python3 -Bc`. */
const INLINE = /\s-(?:[BuEsSIOqeulx]*c|[wnlp]*e|p|r|-eval|-print)\s+/;
/**
 * The code of a script that is typed into the command itself: `python3 -c "…"`. '' where it can't
 * be told what it is: put together from pieces, or filled in by the shell around it (`"… $? …"`).
 */
function codeIn(run: string): string | undefined {
  const at = RUNS_CODE.test(run) ? INLINE.exec(run) : null;
  if (!at) return undefined;
  const rest = run.slice(at.index + at[0].length);
  const quote = rest[0];
  if (quote !== '"' && quote !== "'") return /^[^\s"'\\$]*(?=\s|$)/.exec(rest)?.[0] ?? '';
  let i = 1;
  while (i < rest.length && rest[i] !== quote) i += rest[i] === '\\' && quote === '"' ? 2 : 1;
  if (/\S/.test(rest[i + 1] ?? ' ')) return '';
  const code = rest.slice(1, i);
  if (quote === "'") return code;
  return isShell(run) && /(?:^|[^\\])(?:\\\\)*\$/.test(code) ? '' : code.replace(/\\(["\\$`])/g, '$1');
}
const isShell = (run: string): boolean => /^(?:bash|sh|zsh) /.test(run);

const LOADS = /(?:^|[\n;])[ \t]*(?:import|from)[ \t]+([^\n;()]*)|\b(?:require(?:_relative|_once)?|include(?:_once)?|import|import_module|__import__)[ \t]*\(?[ \t]*["'`]([^"'`]*)/g;
/** They start something and go on when it fails. */
const STARTS = /(?<!\basyncio\.)\b(?:run|call|Popen|system|spawn(?:Sync)?|exec(?:File)?|fork)\s*\(/g;
/** They end with it when it fails. */
const FAILS_WITH_IT = /\b(?:check_call|check_output|exec(?:File)?Sync|goto|run_path|run_module|check_returncode)\s*\(/;
const CHECKED = /\bcheck\s*=\s*True\b/g;
const HOW_IT_WENT = '(?:returncode|exitCode|status|system\\s*\\()';
/** What makes the script itself fail. `exit(0)` does not. */
const FAILS = /\bassert|\b(?:raise|throw)\b|\bexit\s*\(\s*[^)\s0]/;
const LOOKS_AT_IT = new RegExp(`(?:\\bassert\\w*\\b|\\bexit\\s*\\(|\\bexpect\\b|\\b(?:equal|strictEqual|ok)\\s*\\()[^\\n]{0,400}\\b${HOW_IT_WENT}|\\bcheck_returncode\\s*\\(`);
const ASKS_FOR_IT = new RegExp(`\\bif\\b[^\\n]{0,400}\\b${HOW_IT_WENT}`);
/** It ends well by itself, and not in its last line. */
const ENDS_WELL = /\bexit\s*\(\s*0?\s*\)(?![\s;)}]*$)/;
const HIDES_ERRORS = /\bexcept\b|\bcatch\b|\bsuppress\s*\(/;

/**
 * Whether the code of a script does something with the work, and would have failed with it: loads it,
 * starts it, or holds what is in it against something. To print it is to read it. What code does is
 * not to be known for certain from its text. This asks for the plain signs, and for more of them
 * where a failure could go by unseen.
 */
function triesTheWork(script: string, files: readonly string[]): boolean {
  const code = script.replace(/\bconsole\s?\.\s?assert\b/g, 'console.log'); // It only says so.
  if (!names(code, files) || ENDS_WELL.test(code)) return false;
  const started = code.match(STARTS)?.length ?? 0;
  if (started > (code.match(CHECKED)?.length ?? 0)) return LOOKS_AT_IT.test(code) || (ASKS_FOR_IT.test(code) && FAILS.test(code));
  if (started || FAILS_WITH_IT.test(code)) return !HIDES_ERRORS.test(code) || FAILS.test(code);
  return FAILS.test(code) || (!HIDES_ERRORS.test(code) && names([...code.matchAll(LOADS)].map((m) => m[1] ?? m[2] ?? '').join(' '), files));
}

/** Whether a text names a file of the work, or as a module is imported: `claims.py` in `import claims`. */
function names(text: string, files: readonly string[]): boolean {
  const words = new Set(text.split(/[^\w.-]+/).flatMap((w) => [w, w.replace(/^\.+/, ''), ...w.split('.')]));
  return files.some((file) => {
    const name = file.split('/').at(-1)!;
    const stem = name.replace(/\.[^.]*$/, '');
    return words.has(name) || (stem.length > 2 && (words.has(stem) || words.has(`test_${stem}`)));
  });
}

/** Ways to start those programs that run nothing: to check how a file is spelt, or say which version they are. */
const RUNS_NOTHING = new RegExp(`^(?:node (?:--check|-c)|${PYTHON} -m (?:py_compile|compileall|ast|tokenize|pydoc|json\\.tool|pyflakes|flake8|pylint|mypy|ruff|black|isort)|npx (?:-\\S+ )*(?:eslint|prettier|tsc|stylelint|biome)|(?:bash|sh|zsh) -n|(?:ruby|perl) -c|php -l)(?: |$)|(?:^| )(?:--version|--help)(?: |$)`);

/** A test runner that is asked for its tests, or to get them ready, and runs none; or is content when there are none. */
const ONLY_LISTS = / (?:--co(?:llect-?only)?|--list(?:-?tests)?|-list|--fixtures(?:-per-test)?|--markers|--setup-(?:plan|only)|--dry-run|--no-run|--passWithNoTests|-DskipTests|-Dmaven\.test\.skip|-run ["']?\^\$)(?:[ ="']|$)|^(?:npx )?vitest list\b|^make (?:\S+ )*(?:-n|--just-print)\b/i;

/**
 * A program's own options that have it say something about itself, and run nothing; or, of Python,
 * leave out every assertion (`-O`), or end well after an error (`-i`).
 */
const ASKS_IT = new RegExp(`^${PYTHON} -(?![WXcm])\\w*[VhOi]\\w*(?: |$)|^(?:node|php|perl) (?:-\\S+ )*-[vh](?: |$)`);
/** The same by its environment. */
const BY_ENVIRONMENT = /\bPYTHON(?:OPTIMIZE|INSPECT)\b/;
/** Options with which a program still reads its script from what it is given. */
const STILL_READS = /^(?:-|-[BuEsSIqex]+|--no-warnings|--input-type=\w+)$/;
/** A heredoc is the script of a program that gets nothing else to run, and that nothing else is given to read. */
function readsItsHeredoc(run: string): boolean {
  const bare = run.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, 'Q');
  const inputs = [...bare.matchAll(/(?:(?:^|\s)(\d+))?(<<<|<<-?|<>|<&|<)/g)];
  if (inputs.length !== 1 || !inputs[0]![2]!.startsWith('<<') || inputs[0]![2] === '<<<' || !/^0*$/.test(inputs[0]![1] ?? '')) return false;
  const rest = bare.replace(/(?:\s\d+)?<<-?\s*[\w.-]+/, ' ').replace(/(?:\s\d+)?>{1,2}(?:&\s*[\d-]+|\s*\S+)/g, ' ');
  const words = rest.trim().split(/\s+/).slice(1);
  return words.every((word, i) => STILL_READS.test(word) || /^-[WX]$/.test(word) || /^-[WX]$/.test(words[i - 1] ?? ''));
}

/**
 * Whether a command that went well has run the work, its tests, or the worker's own script on it,
 * and these went well too. To make the folder for that script, write it or copy a file is none of
 * these, though the same names stand in it.
 */
export function concernsTheWork(command: string, { dir, files }: TheWork, deep = 0): boolean {
  // The run's folder, also when it is written with a star.
  const isOurs = (text: string) => text.includes(dir) || text.includes(`${dir.slice(0, dir.lastIndexOf('/'))}/*`);
  const again = (text: string) => deep < 2 && concernsTheWork(text, { dir, files }, deep + 1);
  if (BY_ENVIRONMENT.test(command)) return false;
  return evidenceOf(command).some((one) => {
    let inDir = false;
    // A folder that is kept in a variable first.
    const kept = new Map<string, string>();
    const spelt = (text: string) => (kept.size ? text.replace(/\$\{?(\w+)\}?/g, (as, name: string) => kept.get(name) ?? as) : text);
    const parts = [...(readCommand(one)?.all ?? [])];
    const its = parts.pop();
    for (const { run } of parts) {
      const own = /^(?:export )?(\w+)=["']?([^\s"']*)["']?$/.exec(run);
      if (own) kept.set(own[1]!, own[2]!.replace(/\\/g, '/'));
      else if (run.startsWith('cd ')) inDir = isOurs(spelt(run.replace(/\\/g, '/')));
    }
    if (!its) return false;
    // What it prints is kept in a variable: `out=$(python3 check.py)`.
    const inside = /^\w+="?\$\((?!\()([^]*)\)"?$/.exec(its.run)?.[1];
    if (inside !== undefined) return again(`${parts.map((p) => `${p.run} && `).join('')}${inside}`);
    const run = startOf(its.run);
    const code = codeIn(run);
    const words = spelt((code === undefined ? run : run.slice(0, INLINE.exec(run)!.index)).replace(/\\/g, '/')).split(' ');
    const [first = '', ...rest] = words;
    const line = words.join(' ');
    if (RUNS_NOTHING.test(line) || ASKS_IT.test(line)) return false;
    if (RUNS_TESTS.test(line)) return !ONLY_LISTS.test(line) && !/ -[hV](?: |$)/.test(line);
    if (first.includes('/') && (isOurs(first) || names(first, files))) return true;
    if (!RUNS_CODE.test(run)) return false;
    // As a script to run, not in the code of one, where it may be what is written.
    if (rest.some((word) => !/[()]/.test(word) && (isOurs(word) || (inDir && /^[\w./-]+\.\w+$/.test(word))))) return true;
    if (code === undefined && names(rest.join(' '), files)) return true;
    // What a shell is given are commands again.
    const tries = (text: string) => (isShell(run) ? again(text) : triesTheWork(/^php /.test(run) ? text.replace(/\bassert\b/g, '') : text, files));
    // A heredoc is a script for a program that has no other, and input for one that has.
    const itsScript = its.given && code === undefined && readsItsHeredoc(run) && (!isShell(run) || /<<-?\s*["']/.test(run) || !/[$\\`]/.test(its.given));
    return Boolean((code && tries(code)) || (itsScript && tries(its.given)));
  });
}

/** Ways to put something into a file without a program of the work. */
const WRITES = /(^|[^<>&\d-])>{1,2}(?!&)|^(?:sed|perl) (?:\S+ )*-\w*i|^(?:tee|cp|mv|rm|truncate) /;

const mayWrite = (run: string): boolean => WRITES.test(run) || (RUNS_CODE.test(run) && INLINE.test(run));

/**
 * Whether a command changed data itself. Data that a program of the work writes when it is run is
 * what that is for; data that a redirection, `sed -i` or a script typed in for once has written has
 * not been tried since.
 */
export function editsData(command: string, changed: readonly string[]): boolean {
  const data = changed.filter((f) => canBeTried(f) && !isProgram(f)).map((f) => f.split('/').at(-1)!);
  const named = (text: string) => data.some((name) => text.includes(name));
  if (!data.length) return false;
  return readCommand(command)?.all.some((p) => named(p.given) || (named(p.run) && mayWrite(startOf(p.run)))) ?? true;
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
  return looks.some((l) => l.tried?.some((command) => concernsTheWork(command, { dir: '\0', files: [file] }) && pathsIn(command, root.replace(/\\/g, '/'), several).has(file)));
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
}

/** More names than this are a list nobody reads. */
const MOST_FILES = 40;

/** What the worker is asked. */
export function secondLookPrompt({ request, rules, dir, files, since }: Look): string {
  const list = (names: readonly string[]) => `${names.slice(0, MOST_FILES).join(', ')}${names.length > MOST_FILES ? `, and ${names.length - MOST_FILES} more` : ''}`;
  const theirs = [
    files.sure.length ? `They made or changed: ${list(files.sure)}. ` : '',
    files.maybe.length ? `These changed while a script of theirs ran, and are most likely theirs too: ${list(files.maybe)}. Somebody else may be working in this folder: change one of these only when it is clearly part of what was asked for. ` : '',
  ].join('');
  return `Somebody was given the request below, and their finished work is in the workspace. You are the last one to look at it before it goes to the person who asked. You have years of experience in the field it is about, and you answer for it when something goes wrong later.

<request>
${request}
</request>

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
