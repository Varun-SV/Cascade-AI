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
type Command = { simple: Simple } | { group: Item[]; own: boolean } | { loop: Item[] } | { unless: Item; then: Item[] } | { other: Item[][] };

/** More than this is nobody's test run, and slow to go through. */
const MOST = 500;
/** They change how the rest is read or where it ends, or run something out of sight. `source` is for a virtual environment. */
const NOT_PLAIN = /^(?:\d?[<>]|[^\s/]*[$\"'`\\][^\s/]*(?:\s|$)|eval|exec|alias|unalias|coproc|shopt|enable|builtin|trap|return|break|continue|function|case|select|esac|declare|typeset|readonly|local|\[\[|(?:source|\.)\s(?!\s*\S*\/activate(?:\s|$)))/;
const OPENS = /^(?:if|elif|while|until|for|!)(?=\s)|^(?:fi|done|\{|\}|else|then|do)(?=$|\s)/;
/** What may stand before the command itself. */
const BEFORE = /^(?:(?:time|command)\s+(?:-\w+\s+)*|\w+=(?:"[^"]*"|'[^']*'|\$\([^()]*\)|[^\s"'$]|\$(?!\())*\s+)+/;
const itself = (run: string): string => run.replace(BEFORE, '');
const ENDS_BADLY = /^exit (?:[1-9]\d?|1\d\d|2[0-4]\d|25[0-5])$/;
const SAME_STATUS = /^exit(?: "?\$\?"?)?$/;
/** `for x in a b`: its body runs, as it has something to go through. */
const HAS_WORDS = /^\w+\s+in\s+(?=\S)[^$*?[`~{}]+$/;

/** The words, operators and commands of it. Null where a quote is not closed, or something is not known here. */
function tokensOf(command: string): Token[] | null {
  const out: Token[] = [];
  let waiting: Array<{ of: Simple | null; tag: string }> = [];
  let run = '';
  let quote = '';
  let deep = 0;
  let plain = true;
  const endRun = () => {
    let text = run.trim();
    run = '';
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
    if (out.length > MOST * 4) return null;
    if (c === '\\' && quote !== "'") {
      run += next === '\n' ? ' ' : c + (next ?? '');
      i++;
    } else if (quote) {
      if (c === quote) quote = '';
      run += c;
    } else if (c === '"' || c === "'" || c === '`') {
      quote = c;
      run += c;
    } else if (c === '(' && (deep || command[i - 1] === '$')) { deep++; run += c; }
    else if (c === ')' && deep) { deep--; run += c; }
    else if (deep) run += c;
    else if (c === '(') {
      // Only as a group where a command begins: no functions, lists or `<(…)`.
      if (run.trim() && !/^\s*(?:(?:if|then|elif|else|do|while|until|\{|!)\s+)+$/.test(run)) return null;
      endRun();
      out.push({ word: '(' });
    } else if (c === ')') { endRun(); out.push({ word: ')' }); }
    else if (c === '#' && !/\S/.test(command[i - 1] ?? ' ')) {
      while (i + 1 < command.length && command[i + 1] !== '\n') i++;
    } else if (c === '<' && next === '<') {
      if (command[i + 2] === '<') { run += '<<<'; i += 2; continue; }
      const [all, tag] = /^<<-?[ \t]*["']?([\w.-]+)["']?/.exec(command.slice(i, i + 200)) ?? [];
      if (!all || !tag) return null;
      waiting.push({ of: null, tag });
      run += all;
      i += all.length - 1;
    } else if (c === '\n') {
      op(';');
      if (!waiting.length) continue;
      const lines = command.slice(i + 1).split('\n');
      let line = 0;
      for (const { of, tag } of waiting) {
        const from = line;
        while (line < lines.length && lines[line]!.trim() !== tag) line++;
        if (of) { of.given = [of.given, lines.slice(from, line).join('\n')].filter(Boolean).join('\n'); of.tag = tag; }
        line++;
      }
      waiting = [];
      i += lines.slice(0, line).reduce((n, l) => n + l.length + 1, 0);
    } else if (c === ';') { if (next === ';') return null; op(';'); }
    else if (c === '|') { op(next === '|' ? '||' : '|'); if (next === '|' || next === '&') i++; }
    else if (c === '&' && next === '&') { op('&&'); i++; }
    else if (c === '&' && next !== '>' && !/[<>]/.test(command[i - 1] ?? '')) op('&');
    else run += c;
  }
  endRun();
  return quote || deep || !plain ? null : out;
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
        return HAS_WORDS.test(words) ? { loop } : { other: [loop] };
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
  if (after.some((chain) => [...everyOf(chain)].some(({ run }) => !/^(?:exit|test|\[|echo)(?:\s|$)/.test(run) && new RegExp(`(?:^|\\s)${name}(?:=|\\s|$)`).test(run)))) return false;
  const last = chains.at(-1)!.filter((item, i, all) => !(i === all.length - 1 && all[i - 1]?.op === '||' && endsBadly(item)));
  if (last.some((item, i) => i < last.length - 1 && item.op !== '&&')) return false;
  const v = `"?\\$\\{?${name}\\}?"?`;
  const zero = new RegExp(`^(?:test ${v} (?:-eq|=) "?0"?|\\[ ${v} (?:-eq|==?) "?0"? \\]|exit ${v}|exit "?\\$\\(\\( ?(?:\\$?\\w+ ?\\|\\|? ?)*\\$?${name}(?: ?\\|\\|? ?\\$?\\w+)* ?\\)\\)"?)$`);
  return last.some((item) => zero.test(only(item)?.run ?? ''));
}

/** All commands of it in the order they are written, and which of them surely ran and went well. Null where it is not understood in full. */
export function readCommand(command: string): { all: Simple[]; sure: Set<Simple>; behind: boolean } | null {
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
  const look = (items: readonly Item[]) => items.forEach((item, i) => {
    const run = only(item);
    if (run && items[i - 1]?.op === '||' && SAME_STATUS.test(run.run)) guards.add(run);
    for (const c of item.pipe) for (const part of inside(c)) look(part);
  });
  look(list);
  if (all.some((s) => /^exit\b/.test(itself(s.run)) && !ENDS_BADLY.test(s.run) && s !== atTheEnd && !guards.has(s))) return null;
  // `set` counts by itself, at the outermost.
  const plainSets = new Set(list.map((item, i) => (item.op === ';' && (opOf(list, i - 1) ?? ';') === ';' ? only(item) : undefined)));
  if (all.some((s) => /^set(?:\s|$)/.test(itself(s.run)) && !(plainSets.has(s) && SETS.test(s.run)))) return null;
  setAround(list, []);
  return { all, sure: new Set(sureOf(list, { errexit: false, pipefail: false }, true)), behind: hasBehind(list) };
}
/** The folder it is in by then, and the names that are set: what a group in `(…)` changes of these stays in there. */
function setAround(list: readonly Item[], around: string[]): void {
  for (const item of list) {
    for (const c of item.pipe) {
      if ('simple' in c) {
        c.simple.around = [...around];
        if (item.pipe.length === 1 && item.op !== '&' && /^(?:cd\s|(?:export )?\w+=\S*$)/.test(c.simple.run)) around.push(c.simple.run);
      } else for (const part of inside(c)) setAround(part, 'group' in c && c.own ? [...around] : around);
    }
  }
}
const opOf = (list: readonly Item[], i: number): Op | undefined => list[i]?.op;
const hasBehind = (list: readonly Item[]): boolean => list.some((item) => item.op === '&' || item.pipe.some((c) => inside(c).some(hasBehind)));
