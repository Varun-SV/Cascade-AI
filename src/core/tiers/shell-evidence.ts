/**
 * What a shell command that went well (exit code 0) says for certain about the commands in it.
 *
 * `python3 -m unittest || true` goes well when the tests fail, and `if test -f x; then python3 -m
 * unittest; fi` when they never ran. A second look counts only by what it ran, and that well
 * (second-look.ts), so a command is read here as a shell reads it, in the plain part of its
 * grammar, and each command in it is judged by where it stands. Whatever is not understood in full
 * says nothing: a second look that is not counted costs one more review, and a failed test that is
 * taken for a passed one costs the person who relies on it.
 */

/** One plain command: what it runs, what it is given (a heredoc), and the folder and names set before it. */
export interface Simple { run: string; given: string; tag: string; around: string[] }

type Op = '&&' | '||' | '|' | '&' | ';';
type Token = { op: Op } | { word: string } | { simple: Simple };

/** A pipeline and what stands after it. */
interface Item { pipe: Command[]; not: boolean; op: Op }
type Command = { simple: Simple } | { group: Item[]; own: boolean } | { loop: Item[]; sets: string } | { unless: Item; then: Item[] } | { other: Item[][]; sets?: string };

/** More than this is nobody's test run, and slow to go through. */
const MOST = 500;
/** They change how the rest is read or where it ends, or run something out of sight. `source` is for a virtual environment. */
const NOT_PLAIN = /^(?:\d?[<>]|[^\s/]*[$\"'`\\][^\s/]*(?:\s|$)|eval|exec|alias|unalias|hash|coproc|shopt|enable|builtin|trap|return|break|continue|function|case|select|esac|declare|typeset|readonly|local|\[\[|(?:source|\.)\s(?!\s*\S*\/activate(?:\s|$)))/;
const OPENS = /^(?:if|elif|while|until|for|!|fi|done|\{|\}|else|then|do)(?=$|\s)/;
/** What may stand before the command itself. */
const BEFORE = /^(?:(?:time|command)\s+(?:-\w+\s+)*|\w+=(?:"[^"]*"|'[^']*'|\$\([^()]*\)|[^\s"'$]|\$(?!\())*\s+)+/;
const itself = (run: string): string => run.replace(BEFORE, '');
const ENDS_BADLY = /^exit (?:[1-9]\d?|1\d\d|2[0-4]\d|25[0-5])$/;
const SAME_STATUS = /^exit(?: "?\$\?"?)?$/;
/** `for x in a b`: its body runs, as it has something to go through. */
const HAS_WORDS = /^\w+\s+in\s+(?=\S)[^$*?[`~{}]+$/;

/** Spaces to a person and to a regular expression, and letters to a shell. */
const ODD_SPACE = /[\0\r\f\v\u0085\u00a0\u1680\u2000-\u200f\u2028-\u202f\u205f\u3000\ufeff]/;
/** `<<'END'`, and what may come after it. */
const HEREDOC = /<<(-?)[ \t]*(?:'([^'\n]+)'|"([^"\\$`\n]+)"|([\w.-]+))(?=[\s;&|<>()]|$)/y;
/** `${name}`, without anything in it that would have to be read as well, or that sets it. */
const NAMED = /\$\{[^{}"'`\\;|&()<>\s=!]*\}/y;
/** `$(( a + 1 ))`: a sum that changes nothing. */
const SUM = /\$\(\((?:[^=+\-<>!()"'`\\]|[=!<>]=|[<>!](?![=<>])|\+(?!\+)|-(?!-))*\)\)/y;
const matchAt = (pattern: RegExp, text: string, at: number): RegExpExecArray | null => { pattern.lastIndex = at; return pattern.exec(text); };

interface Heredoc { of: Simple | null; tag: string; tabs: boolean; raw: boolean }

/** The words, operators and commands of it. Null where a quote is not closed, or something is not known here. */
function tokensOf(command: string): Token[] | null {
  if (ODD_SPACE.test(command) || /\bCDPATH\b/.test(command)) return null;
  const out: Token[] = [];
  let waiting: Heredoc[] = [];
  let run = '';
  let last = ''; // Its last character: to ask the long text for it each time is slow.
  const add = (text: string) => { if (text) { run += text; last = text[text.length - 1]!; } };
  let quote = '';
  let deep = 0;
  let plain = true;
  const endRun = () => {
    let text = run.trim();
    run = '';
    last = '';
    let simple: Simple | null = null;
    for (;;) {
      const word = OPENS.exec(text)?.[0];
      if (!word) break;
      out.push({ word });
      text = text.slice(word.length).trim();
      if (word === 'for') { out.push({ word: text }); text = ''; }
      // `fi > out.txt`: where that can't be written, none of the block runs, and the next command does.
      else if (/^(?:fi|done|\})$/.test(word) && text) plain = false;
    }
    if (text) {
      if (!/^\w+=/.test(itself(text)) && NOT_PLAIN.test(itself(text))) plain = false;
      simple = { run: text, given: '', tag: '', around: [] };
      out.push({ simple });
    }
    for (const w of waiting) if (!w.of) w.of = simple;
  };
  const op = (o: Op) => { endRun(); out.push({ op: o }); };
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!;
    const next = command[i + 1];
    if (out.length > MOST * 4 || !plain) return null;
    if (quote === "'") { if (c === quote) quote = ''; add(c); continue; }
    // In double quotes and in `$(…)` as well.
    // What is escaped is a letter like any other, `\\>` too.
    if (c === '\\') { if (next !== '\n') { add(c + (next ?? '')); last = 'x'; } i++; continue; }
    if (c === '`') return null;
    if (c === '$' && next === '{') {
      const name = matchAt(NAMED, command, i)?.[0];
      if (!name) return null;
      add(name);
      i += name.length - 1;
      continue;
    }
    if (quote) { if (c === quote) quote = ''; else if (c === '$' && next === '(') return null; add(c); continue; }
    if (c === '$' && (next === "'" || next === '"')) return null;
    if (c === '$' && next === '(' && command[i + 2] === '(') {
      const sum = matchAt(SUM, command, i)?.[0];
      if (!sum) return null;
      add(sum);
      i += sum.length - 1;
      continue;
    }
    if (c === '"' || c === "'") { quote = c; add(c); continue; }
    const begins = !last || ' \t\n(;|&'.includes(last); // Whether a word begins here.
    if (c === '(' && (deep || last === '$')) { deep++; add(c); continue; }
    if (deep) {
      if ((c === '#' && begins) || (c === '<' && next === '<') || (begins && command.startsWith('case', i))) return null;
      if (c === ')') deep--;
      add(c);
    } else if (c === '(') {
      // Only as a group where a command begins: no functions, lists, sums or `<(…)`.
      if (next === '(' || (run.trim() && !/^\s*(?:(?:if|then|elif|else|do|while|until|\{|!)\s+)+$/.test(run))) return null;
      endRun();
      out.push({ word: '(' });
    } else if (c === ')') { endRun(); out.push({ word: ')' }); }
    else if (c === '#' && begins) { while (i + 1 < command.length && command[i + 1] !== '\n') i++; }
    else if (c === '<' && next === '<') {
      const [all, tabs, single, double, bare] = matchAt(HEREDOC, command, i) ?? [];
      if (!all) return null;
      waiting.push({ of: null, tag: (single ?? double ?? bare)!, tabs: tabs === '-', raw: bare === undefined });
      add(all);
      i += all.length - 1;
    } else if (c === '\n') {
      op(';');
      if (!waiting.length) continue;
      const lines = command.slice(i + 1).split('\n');
      let line = 0;
      for (const { of, tag, tabs, raw } of waiting) {
        const from = line;
        while (line < lines.length && (tabs ? lines[line]!.replace(/^\t+/, '') : lines[line]) !== tag) line++;
        const body = lines.slice(from, line);
        // Never closed; or a line that goes on in the next one, which may be the closing one.
        if (line === lines.length || (!raw && body.some((l) => l.endsWith('\\')))) return null;
        if (of) { of.given = [of.given, body.join('\n')].filter(Boolean).join('\n'); of.tag = tag; }
        line++;
      }
      waiting = [];
      i += lines.slice(0, line).reduce((n, l) => n + l.length + 1, 0);
    } else if (c === ';') { if (next === ';') return null; op(';'); }
    else if (c === '|') {
      // `>|` writes over a file, and `|&` is known to some shells only.
      if (last === '>' || next === '&') return null;
      op(next === '|' ? '||' : '|');
      if (next === '|') i++;
    } else if (c === '&') {
      if (next === '&') { op('&&'); i++; }
      else if (next === '>') return null; // One shell writes all of it to a file; for another it is `&`, and then `>`.
      else if (last === '>' || last === '<') add(c);
      else op('&');
    } else add(c);
  }
  endRun();
  return quote || deep || waiting.length || !plain ? null : out;
}

class NotPlain extends Error {}

/** Lists, groups, loops and branches, from the tokens. */
class Reader {
  private at = 0;
  constructor(private readonly tokens: readonly Token[]) {}

  whole(): Item[] {
    const all = this.list();
    if (this.at < this.tokens.length) throw new NotPlain();
    return all;
  }

  private word(): string | undefined { const t = this.tokens[this.at]; return t && 'word' in t ? t.word : undefined; }
  private operator(): Op | undefined { const t = this.tokens[this.at]; return t && 'op' in t ? t.op : undefined; }
  private take(word: string): void { if (this.word() !== word) throw new NotPlain(); this.at++; }
  private skipEnds(): void { while (this.operator() === ';') this.at++; }

  private list(): Item[] {
    const items: Item[] = [];
    for (;;) {
      this.skipEnds();
      const word = this.word();
      if (this.at >= this.tokens.length || word === ')' || /^(?:then|elif|else|fi|do|done|\})$/.test(word ?? '')) break;
      items.push(this.item());
    }
    if (items.length > MOST || /^(?:&&|\|\|)$/.test(items.at(-1)?.op ?? '')) throw new NotPlain();
    return items;
  }

  private item(): Item {
    const not = this.word() === '!';
    if (not) this.at++;
    const pipe = [this.command()];
    while (this.operator() === '|') { this.at++; this.skipEnds(); pipe.push(this.command()); }
    const op = this.operator();
    if (op) this.at++;
    return { pipe, not, op: op ?? ';' };
  }

  private command(): Command {
    const token = this.tokens[this.at++];
    if (!token || 'op' in token) throw new NotPlain();
    if ('simple' in token) return token;
    switch (token.word) {
      case '(': { const group = this.full(); this.take(')'); return { group, own: true }; }
      case '{': { const group = this.full(); this.take('}'); return { group, own: false }; }
      case 'if': return this.branch();
      case 'while': case 'until': { const test = this.full(); this.take('do'); const body = this.full(); this.take('done'); return { other: [test, body] }; }
      case 'for': {
        const words = this.word() ?? '';
        this.at++;
        this.skipEnds();
        this.take('do');
        const loop = this.full();
        this.take('done');
        const sets = /^\w+/.exec(words)?.[0] ?? '';
        return HAS_WORDS.test(words) ? { loop, sets } : { other: [loop], sets };
      }
      default: throw new NotPlain();
    }
  }

  private branch(): Command {
    const all: Item[][] = [this.full()];
    let others = false;
    this.take('then');
    all.push(this.full());
    while (this.word() === 'elif') { others = true; this.at++; all.push(this.full()); this.take('then'); all.push(this.full()); }
    if (this.word() === 'else') { others = true; this.at++; all.push(this.full()); }
    this.take('fi');
    const [test, then] = all as [Item[], Item[]];
    return !others && test.length === 1 && test[0]!.not && test[0]!.op === ';' ? { unless: test[0]!, then } : { other: all };
  }

  private full(): Item[] { const all = this.list(); if (!all.length) throw new NotPlain(); return all; }
}

const only = (item: Item | undefined): Simple | undefined => {
  const first = item && !item.not && item.pipe.length === 1 ? item.pipe[0]! : undefined;
  return first && 'simple' in first ? first.simple : undefined;
};
const inside = (c: Command): Item[][] => ('simple' in c ? [] : 'group' in c ? [c.group] : 'loop' in c ? [c.loop] : 'unless' in c ? [[c.unless], c.then] : c.other);
function* everyOf(list: readonly Item[]): Generator<Simple> {
  for (const item of list) for (const c of item.pipe) { if ('simple' in c) yield c.simple; else for (const part of inside(c)) yield* everyOf(part); }
}

/** Whether it surely ends the shell it is in, and badly: `exit 1`, or `{ echo failed; exit 1; }`. */
function endsBadly(item: Item | undefined): boolean {
  if (!item || item.not || item.pipe.length !== 1) return false;
  const c = item.pipe[0]!;
  if ('simple' in c) return ENDS_BADLY.test(c.simple.run);
  return 'group' in c && !c.own && allEndBadly(c.group);
}
const allEndBadly = (list: readonly Item[]): boolean => list.every((item) => item.op === ';') && endsBadly(list.at(-1));

interface Options { errexit: boolean; pipefail: boolean }
/** Only what every shell knows: at an option it does not know, some leave the others off and go on. */
const SETS = /^set(?: [-+][euxfCv]*(?:o (?:errexit|pipefail|nounset|xtrace|noglob|noclobber|verbose))?(?= |$))+$/;
/** What `set` makes of them. */
function setBy(run: string, now: Options): Options {
  const next = { ...now };
  const words = run.split(/\s+/).slice(1);
  for (let w = 0; w < words.length; w++) {
    const [, sign, letters] = /^([-+])([a-zA-Z]+)$/.exec(words[w]!) ?? [];
    if (!sign || !letters) break;
    if (letters.includes('e')) next.errexit = sign === '-';
    if (letters.includes('o')) {
      const name = words[++w];
      if (name === 'errexit' || name === 'pipefail') next[name] = sign === '-';
    }
  }
  return next;
}

/**
 * The commands that surely ran and went well in a list of which that is known (`well`); or, where it
 * is not, that would have ended all of it badly otherwise.
 */
function sureOf(list: readonly Item[], options: Options, well: boolean): Simple[] {
  const sure: Simple[] = [];
  let on = options;
  // `a && b || c` up to the next `;`
  const chains: Item[][] = [[]];
  for (const item of list) { chains.at(-1)!.push(item); if (item.op === ';' || item.op === '&') chains.push([]); }
  chains.pop();
  chains.forEach((chain, n) => {
    const last = n === chains.length - 1;
    if (chain.at(-1)!.op === '&') return;
    const set = chain.length === 1 ? only(chain[0]) : undefined;
    if (set && /^set\s/.test(set.run)) { on = setBy(set.run, on); return; }
    // `… || exit 1`: it went on, so what stands before that went well.
    const guarded = chain.length > 1 && chain.at(-2)!.op === '||' && (endsBadly(chain.at(-1)) || SAME_STATUS.test(only(chain.at(-1))?.run ?? ''));
    const known = guarded ? chain.slice(0, -1) : chain;
    const alone = known.length === 1;
    // `errexit` ends it for the last of a chain only, and has no hold inside of one.
    const inForce = on.errexit && chain.length === 1;
    if (guarded || (well && last) || (inForce && !known[0]!.not) || (well && alone && keptAndTested(chains, n))) {
      // After an `a || b` nobody knows which of them it was.
      const or = known.slice(0, -1).map((item) => item.op).lastIndexOf('||');
      for (const item of known.slice(or < 0 ? 0 : or + 2)) sure.push(...sureOfPipe(item, { errexit: inForce, pipefail: on.pipefail }));
    } else if (alone) {
      // Whether it went well is not known, but it has run, and may end all of it.
      sure.push(...endingAll(known[0]!, { errexit: inForce, pipefail: on.pipefail }));
    }
  });
  return sure;
}

/** Of a pipeline that went well. */
function sureOfPipe(item: Item, on: Options): Simple[] {
  if (item.not) return [];
  if (item.pipe.length === 1 && !('simple' in item.pipe[0]!) && !('group' in item.pipe[0]!)) return endingAll(item, on);
  return (on.pipefail ? item.pipe : item.pipe.slice(-1)).flatMap((c) =>
    ('simple' in c ? [c.simple] : 'group' in c ? sureOf(c.group, on, true) : []));
}

/** What would have ended the whole, had it not gone well: in a loop, and in `if ! a; then exit 1; fi`. */
function endingAll(item: Item, on: Options): Simple[] {
  if (item.not || item.pipe.length !== 1) return [];
  const c = item.pipe[0]!;
  if ('loop' in c) return sureOf(c.loop, on, false);
  if ('unless' in c && allEndBadly(c.then)) return sureOfPipe({ ...c.unless, not: false }, { errexit: false, pipefail: on.pipefail });
  if ('group' in c && !c.own) return sureOf(c.group, on, false);
  return [];
}

/** `result=$?` right after it, and in the very end `exit $result`, or a test that it is 0. */
function keptAndTested(chains: readonly Item[][], n: number): boolean {
  const next = chains[n + 1]!;
  // In the background it is another shell that sets the name, or that ends.
  if (next.at(-1)!.op === '&' || chains.at(-1)!.at(-1)!.op === '&') return false;
  const kept = next.length === 1 ? only(next[0])?.run ?? '' : '';
  if (n + 2 === chains.length) return SAME_STATUS.test(kept);
  const name = /^(\w+)=\$\?$/.exec(kept)?.[1];
  if (!name) return false;
  // Nothing in between may give it another value.
  const after = chains.slice(n + 2);
  if (after.some((chain) => chain.some((item) => item.pipe.some((c) => !('simple' in c))))) return false;
  const leaves = ({ run }: Simple): boolean => {
    if (/^(?:read|readarray|mapfile|let|getopts|unset|export|printf\s+-v)\b/.test(itself(run)) && /[$"']/.test(run)) return false;
    return !new RegExp(`\\b${name}\\b`).test(run.replace(new RegExp(`\\$(?:${name}\\b|\\{${name}\\})`, 'g'), ''));
  };
  if (after.slice(0, -1).some((chain) => ![...everyOf(chain)].every(leaves))) return false;
  const last = chains.at(-1)!.filter((item, i, all) => !(i === all.length - 1 && all[i - 1]?.op === '||' && endsBadly(item)));
  if (last.some((item, i) => i < last.length - 1 && item.op !== '&&')) return false;
  const v = `"?\\$\\{?${name}\\}?"?`;
  const zero = new RegExp(`^(?:test ${v} (?:-eq|=) "?0"?|\\[ ${v} (?:-eq|==?) "?0"? \\]|exit ${v}|exit "?\\$\\(\\( ?(?:\\$?\\w+ ?\\|\\|? ?)*\\$?${name}(?: ?\\|\\|? ?\\$?\\w+)* ?\\)\\)"?)$`);
  const tested = (item: Item) => zero.test(only(item)?.run ?? '');
  return last.some(tested) && last.every((item) => tested(item) || [...everyOf([item])].every(leaves));
}

/**
 * All commands of it in the order they are written, which of them surely ran and went well, and
 * which run side by side: in one pipeline, or all where one is in the background. Null where it
 * is not understood in full.
 */
export function readCommand(command: string): { all: Simple[]; sure: Set<Simple>; together: Simple[][] } | null {
  let list: Item[];
  try {
    const tokens = tokensOf(command);
    if (!tokens?.length) return null;
    list = new Reader(tokens).whole();
  } catch (err) {
    if (err instanceof NotPlain || err instanceof RangeError) return null;
    throw err;
  }
  const all = [...everyOf(list)];
  // One that ends it all well, or as nobody knows, in the middle: what comes after it may not have run.
  const atTheEnd = only(list.at(-1));
  const guards = new Set<Simple>();
  const together: Simple[][] = hasBehind(list) ? [all] : [];
  const look = (items: readonly Item[]) => items.forEach((item, i) => {
    const run = only(item);
    if (run && items[i - 1]?.op === '||' && SAME_STATUS.test(run.run)) guards.add(run);
    if (item.pipe.length > 1) together.push([...everyOf([item])]);
    for (const c of item.pipe) for (const part of inside(c)) look(part);
  });
  look(list);
  if (all.some((s) => /^exit\b/.test(itself(s.run)) && !ENDS_BADLY.test(s.run) && s !== atTheEnd && !guards.has(s))) return null;
  // `set` counts by itself, at the outermost.
  const plainSets = new Set(list.map((item, i) => (item.op === ';' && (opOf(list, i - 1) ?? ';') === ';' ? only(item) : undefined)));
  if (all.some((s) => /^set(?:\s|$)/.test(itself(s.run)) && !(plainSets.has(s) && SETS.test(s.run)))) return null;
  const sure = new Set(sureOf(list, { errexit: false, pipefail: false }, true));
  setAround(list, [], sure, true);
  return { all, sure, together };
}

/** They change the folder. Only a plain `cd new` says to which one. */
const GOES = /^(?:cd|pushd|popd)(?:\s|$)/;
const GOES_TO = /^(?:command )?cd ("[^"-][^"]*"|'[^'-][^']*'|[^\s"'-][^\s"']*)$/;
const SETS_NAME = /^(?:export )?(\w+)=\S*$/;
const unknown = (name: string): string => `${name}="$elsewhere"`;
/** They give a name another value, or take it away. */
const CHANGES_NAMES = /^(?:read|unset|export|let|mapfile|readarray|getopts|printf -v|wait)(?:\s|$)/;
/**
 * The names whose value nobody knows after a command: it says one other than by `$`, as `read D` and
 * `D+=x` do. All, where it sets one that is put together (`unset $X`), or runs a file in this shell.
 */
function forgets(run: string, around: readonly string[]): string[] {
  const plain = run.replace(/["'\\]/g, '');
  const does = itself(plain).replace(/^(?:\w+=\S*\s+)+/, '');
  if (/^export \w+$/.test(does)) return [];
  const all = /^(?:source|\.)\s/.test(does) || (CHANGES_NAMES.test(does) && does.split(/\s+/).some((word) => /^[^=]*[$`]/.test(word)));
  return [...new Set(around.flatMap((a) => SETS_NAME.exec(a)?.[1] ?? []))].filter((name) => all || new RegExp(`(?:^|[^\\w$.{/-])${name}(?!\\w)`).test(plain));
}
/**
 * The folder it is in by then, and the names that are set. Where it may not have come to that (in a
 * branch, or as nobody looked at how the `cd` went), it says that it is not known. `runs`: whether
 * this list surely runs, at least once.
 */
function setAround(list: readonly Item[], around: string[], sure: ReadonlySet<Simple>, runs: boolean): void {
  let first = true; // Of a chain: the next ones may be left out.
  for (const item of list) {
    const own = item.op === '&' || item.pipe.length > 1; // Another shell, and gone with it.
    for (const c of item.pipe) {
      if ('simple' in c) {
        const { simple } = c;
        simple.around = [...around];
        const name = SETS_NAME.exec(simple.run)?.[1];
        if (!name) around.push(...forgets(simple.run, around).map(unknown));
        if (own) continue;
        if (GOES.test(itself(simple.run))) {
          const to = sure.has(simple) ? GOES_TO.exec(simple.run)?.[1] : undefined;
          if (!to || /^["']?\//.test(to)) around.splice(0, around.length, ...around.filter((a) => !GOES.test(a)));
          around.push(to ? `cd ${to}` : 'cd "$elsewhere"');
        } else if (name) around.push(sure.has(simple) || (runs && first && !simple.run.includes('$(')) ? simple.run : unknown(name));
      } else {
        const here = own || ('group' in c && c.own) ? [...around] : around;
        const parts = inside(c);
        if ('sets' in c && c.sets) here.push(unknown(c.sets));
        // A branch or a `while` runs its test for certain, and a loop over words its body.
        parts.forEach((part, n) => setAround(part, here, sure, runs && first && ('group' in c || 'loop' in c || ('unless' in c && n === 0))));
      }
    }
    first = item.op === ';' || item.op === '&';
  }
}
const opOf = (list: readonly Item[], i: number): Op | undefined => list[i]?.op;
const hasBehind = (list: readonly Item[]): boolean => list.some((item) => item.op === '&' || item.pipe.some((c) => inside(c).some(hasBehind)));
