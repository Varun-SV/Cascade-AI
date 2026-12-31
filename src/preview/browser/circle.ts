// Modules that import each other in a circle, for a worker (bundle.ts, harness.ts).
//
// On a page the import map gives each module a name, and a browser sorts a circle out. A worker of the preview has no
// map: each module gets an address made of its text, with the addresses of others in it, so two that name each other
// cannot both have one. Where the circle closes, a stand-in is imported instead of the module. It has the same exports,
// and the module tells them to it: at its beginning what a browser has there already, its functions, then each constant
// once it is there, and all of them at its end.
import { parse } from 'es-module-lexer/js';

/** The names in the code that this adds. */
const OURS = 'cascade$';
/** A declaration on one line, up to its end. What is not clearly one is left alone: it is told of at the end. */
const LINE = /^(?:[^;`/"'(){}[\]\n]|"[^"\\\n]*"|'[^'\\\n]*'|\((?:[^`/"'(){}[\]\n]|"[^"\\\n]*"|'[^'\\\n]*')*\)|\{(?:[^`/"'(){}[\]\n]|"[^"\\\n]*"|'[^'\\\n]*')*\}|\[(?:[^`/"'(){}[\]\n]|"[^"\\\n]*"|'[^'\\\n]*')*\])*;/;
const QUOTED = /"cascade-site\/(?:[^"\\\n]|\\.)*"/g;
const STAR = /^export\s*\*\s*from\b/;

/** What all of this may cost: it runs on the app's own thread, before the page has its frame. */
const MOST_CHARACTERS = 60_000_000;
const MOST_STEPS = 200_000;
export interface Work { characters: number; steps: number; parsed: number }
const spend = (work: Work, characters: number, steps: number): void => {
  work.characters += characters;
  work.steps += steps;
  if (work.characters > MOST_CHARACTERS || work.steps > MOST_STEPS) throw new Error('too much to look through');
};

/** Those in a circle, and any that lie between two of them, which does them no harm. The others go one by one: nobody imports them, or they import nobody. */
export function inCircle(texts: ReadonlyMap<string, string>): string[] {
  const next = new Map([...texts].map(([name, text]) => [name, new Set((text.match(QUOTED) ?? []).map((q) => JSON.parse(q) as string).filter((to) => texts.has(to)))]));
  const by = new Map([...texts.keys()].map((name) => [name, new Set<string>()]));
  for (const [name, all] of next) for (const to of all) by.get(to)!.add(name);
  const left = new Set(texts.keys());
  for (const [out, back] of [[next, by], [by, next]] as const) {
    const free = [...left].filter((name) => !out.get(name)!.size);
    for (let name = free.pop(); name !== undefined; name = free.pop()) {
      left.delete(name);
      for (const from of back.get(name)!) { const all = out.get(from)!; all.delete(name); if (!all.size && left.has(from)) free.push(from); }
      for (const to of out.get(name)!) back.get(to)!.delete(name);
    }
  }
  return [...left];
}

/** A text as it stands in code, also where that is in a page. */
const quoted = (text: string): string => JSON.stringify(text).replace(/[<>/\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
/** Under which a module and its stand-in find each other. Not its name: names in the text become addresses. */
const key = (name: string): string => quoted(name.replace(/^cascade-site\//, ''));

const nameIn = (quoted: string): string => { try { return JSON.parse(quoted) as string; } catch { return ''; } };

/** A name as it stands in an expression. */
const plain = (name: string): string => name.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');

/** An import as one that runs where it stands, and the names it takes; null: it is no plain import. All of a module (`* as x`) takes none. */
function loading(text: string, i: { ss: number; s: number; e: number; se: number }): { code: string; names: string[] | null } | null {
  const said = text.slice(i.ss, i.s - 1).replace(/\/\*[^]*?\*\/|\/\/[^\n]*/g, ' ');
  // What stands behind the address says how to read it: such a file is in no circle.
  const what = /^import(?![\w$.])([^]*?)(?:(?<![\w$])from\s*)?$/.exec(said.trim())?.[1]?.trim();
  if (what === undefined || text.slice(i.e + 1, i.se).trim()) return null;
  const load = `await import(${text.slice(i.s - 1, i.e + 1)});`;
  if (!what) return { code: load, names: [] };
  const alone = /^([^\s,{}*]+)\s*(?:,|$)/.exec(what)?.[1];
  const all = /\*\s*as\s+([^\s,{}*]+)$/.exec(what)?.[1];
  const some = /\{([^{}]*)\}$/.exec(what)?.[1];
  if (alone === undefined && all === undefined && some === undefined) return null;
  const names = (some ?? '').split(',').map((one) => one.trim()).filter(Boolean).map((one) => { const [was, as] = one.split(/\s+as\s+/); return [was!, as ?? was!] as const; });
  if (alone !== undefined) names.unshift(['default', alone]);
  if (all !== undefined) return { code: `const ${all} = ${load}${alone === undefined ? '' : `const ${alone} = ${all}.default;`}`, names: alone === undefined ? null : ['default'] };
  return { code: `const { ${names.map(([was, as]) => (was === as ? was : `${was}: ${as}`)).join(', ')} } = ${load}`, names: names.map(([was]) => nameIn(was) || was) };
}

/** Whether the text gives a variable another value after its first. */
function changes(name: string, text: string): boolean {
  const own = plain(name);
  if (!new RegExp(`\\b(?:let|var)\\s[^;]{0,500}?(?<![\\w$.])${own}(?![\\w$])`).test(text)) return false;
  const first = text.search(new RegExp(`(?<![\\w$.])${own}(?![\\w$])`));
  const declared = (at: number): boolean => { const before = text.slice(Math.max(0, at - 500), at); return /(?:let|var)\s+$/.test(before) || (at === first && /(?:let|var)\s[^;]*$/.test(before)); };
  return new RegExp(`(?:\\+\\+|--)\\s*${own}(?![\\w$])`).test(text)
    || [...text.matchAll(new RegExp(`(?<![\\w$.])${own}\\s*(?:\\+\\+|--|(?:[-+*/%&|^]|\\*\\*|<<|>>>?|&&|\\|\\||\\?\\?)?=(?![=>]))`, 'g'))].some((m) => !declared(m.index));
}

/** Modules, each read once. */
export class Modules {
  readonly work: Work = { characters: 0, steps: 0, parsed: 0 };
  private readonly read = new Map<string, { text: string; imports: ReturnType<typeof parse>[0]; exports: ReturnType<typeof parse>[1]; on: string[] } | null>();
  constructor(private readonly texts: ReadonlyMap<string, string>) {}

  /** Its text, with what it imports and exports, and `on`: those it passes all on from. */
  of(name: string) {
    let it = this.read.get(name);
    if (it === undefined) {
      const text = this.texts.get(name);
      if (text === undefined) it = null; else {
        spend(this.work, text.length, 1);
        this.work.parsed++;
        const [imports, exports] = parse(text);
        it = { text, imports, exports, on: imports.filter((i) => STAR.test(text.slice(i.ss, i.ss + 200))).map((i) => nameIn(text.slice(i.s - 1, i.e + 1))) };
      }
      this.read.set(name, it);
    }
    return it;
  }

  /** All that has to run before a module can, without what is only needed by way of `but`. */
  needs(name: string, but: string): Set<string> {
    const seen = new Set([name]);
    for (const at of seen) {
      const it = at === but ? null : this.of(at);
      if (!it) continue;
      spend(this.work, 0, 1 + it.imports.length);
      for (const i of it.imports) if (i.d === -1) seen.add(nameIn(it.text.slice(i.s - 1, i.e + 1)));
    }
    seen.delete(name);
    seen.delete(but);
    return seen;
  }

  /** Those of its exports that get another value later. */
  changing(name: string): string[] {
    const it = this.of(name);
    return (it?.exports ?? []).filter((e) => { if (e.ln === undefined) return false; spend(this.work, it!.text.length, 1); return changes(e.ln, it!.text); }).map((e) => e.n);
  }

  /** All that a module exports, with what it passes on from others: each of those counts once, however many ways lead to it. */
  exportsOf(name: string): string[] {
    const names = new Set<string>();
    const seen = new Set([name]);
    for (const at of seen) {
      const it = this.of(at);
      if (!it) continue;
      spend(this.work, 0, 1 + it.exports.length + it.on.length);
      for (const e of it.exports) if (at === name || e.n !== 'default') names.add(e.n);
      for (const to of it.on) seen.add(to);
    }
    return [...names];
  }
}

/** An import of one in the same circle, or of one that comes after such: as it stood, and as one that runs where it stands. Which it is depends on where a worker begins: what a stand-in has is not there yet, and must not be copied. */
export interface Load { name: string; still: string; load: string }
/** `early`: what it imports that runs earlier than in a browser. */
export interface Telling { before: string; loads: Load[]; code: string; changing: string[]; early: string[] }

/** The module as one that tells its stand-in what it exports, and the names of that. `changing` are variables that get another value later, which the stand-in may miss. Null: it cannot be read, or that is too much work. `round`: all that are in a circle. */
export function telling(name: string, modules: Modules, round: ReadonlySet<string> = new Set()): (Telling & { names: string[] }) | null {
  try {
    const { text, imports, exports } = modules.of(name)!;
    const gets = new Map<string, string>();
    const edits: Array<{ at: number; to: number; put: string }> = [];
    const changing: string[] = [];
    let before = '';
    let after = '';
    const others = new Map<number, string>();
    /** All of the module that a statement passes something on from. */
    const other = (i: { ss: number; s: number; se: number }): string => {
      if (!others.has(i.ss)) { others.set(i.ss, `${OURS}${others.size}`); before += `import * as ${others.get(i.ss)!} from ${text.slice(i.s - 1, i.se)};`; }
      return others.get(i.ss)!;
    };
    /** What a statement that passes something on calls it, and its name there. */
    const called = new Map<number, Map<string, string>>();
    for (const e of exports) {
      spend(modules.work, 0, 1 + imports.length);
      const passed = imports.find((i) => i.ss <= e.s && e.s < i.se);
      if (passed) {
        const from = other(passed);
        if (!called.has(passed.ss)) called.set(passed.ss, new Map([...text.slice(passed.ss, passed.s).matchAll(/([\w$]+|\*)\s+as\s+([\w$]+)/g)].map((m) => [m[2]!, m[1]!])));
        const was = called.get(passed.ss)!.get(e.n) ?? e.n;
        gets.set(e.n, was === '*' ? from : `${from}[${quoted(was)}]`);
        continue;
      }
      const begin = /export\s+$/.exec(text.slice(Math.max(0, e.s - 200), e.s));
      if (e.ln !== undefined) gets.set(e.n, e.ln);
      else if (e.n === 'default' && begin) {
        const own = `${OURS}default`;
        gets.set('default', own);
        const kind = /^\s*(?:async\s+)?(?:function\s*\*?|class)(?=[\s({])/.exec(text.slice(e.e, e.e + 200));
        if (kind) edits.push({ at: e.e + kind[0].length, to: e.e + kind[0].length, put: ` ${own} ` });
        else { edits.push({ at: e.s - begin[0].length, to: e.e, put: `const ${own} =` }); after += `export { ${own} as default };`; }
      }
      if (e.ln !== undefined) spend(modules.work, text.length, 1);
      if (e.ln !== undefined && changes(e.ln, text)) changing.push(e.n);
      const line = begin || /export\s+(?:const|let|var)\s+$/.test(text.slice(Math.max(0, e.s - 200), e.s)) ? LINE.exec(text.slice(e.s, e.s + 2000)) : null;
      if (line && e.ln !== undefined) edits.push({ at: e.s + line[0].length, to: e.s + line[0].length, put: ` ${OURS}tell();` });
    }
    for (const i of imports) {
      if (!STAR.test(text.slice(i.ss, i.se))) continue;
      for (const n of modules.exportsOf(nameIn(text.slice(i.s - 1, i.e + 1)))) if (n !== 'default' && !gets.has(n)) gets.set(n, `${other(i)}[${quoted(n)}]`);
    }
    // What a module imports runs before it, and may call a function of it already. So one that has such functions tells
    // them first, and loads from there on what is in a circle with it.
    const hoisted = exports.some((e) => e.ln !== undefined && new RegExp(`(?<![\\w$.])function\\s*\\*?\\s*${plain(e.ln)}\\s*\\(`).test(text)) || edits.some((e) => e.put === ` ${OURS}default ` && /function\s*\*?$/.test(text.slice(Math.max(0, e.at - 20), e.at)));
    const loads: Load[] = [];
    const early: string[] = [];
    /** What those need that come first: it runs before them, wherever it stands here. */
    const needed = new Set<string>();
    for (const i of hoisted ? imports : []) {
      const its = i.d === -1 ? nameIn(text.slice(i.s - 1, i.e + 1)) : '';
      const inside = its !== name && round.has(its);
      // What stands before the first of them runs before it in any case, and what they need as well.
      if (!inside && (!loads.length || needed.has(its) || !modules.of(its) || text.slice(i.e + 1, i.se).trim())) continue;
      if (inside) for (const one of modules.needs(its, name)) needed.add(one);
      const load = loading(text, i);
      // One that is passed on stays as it is, and so does one that would only be copied and changes later. Then it runs earlier than in a browser.
      if (!load || (load.names && modules.changing(its).some((n) => load.names!.includes(n)))) { early.push(its); continue; }
      loads.push({ name: its, still: `${text.slice(i.ss, i.se).replace(/\/\*[^]*?\*\/|\/\/[^\n]*/g, ' ')};`, load: load.code });
      edits.push({ at: i.ss, to: i.se, put: text.slice(i.ss, i.se).replace(/[^\n]+/g, '') });
    }
    let code = '';
    let at = 0;
    for (const edit of edits.sort((a, b) => a.at - b.at)) { code += text.slice(at, edit.at) + edit.put; at = edit.to; }
    code += text.slice(at);
    const all = [...gets.values()].map((get) => `() => ${get}`).join(', ');
    before += `const ${OURS}tell = () => { globalThis.cascadeCircles?.[${key(name)}]?.([${all}].map((get) => { try { return get(); } catch { return undefined; } })); }; ${OURS}tell(); `;
    // Its stand-in has to be there before it is told anything.
    if (loads.length) before = `import ${JSON.stringify(name)};${before}`;
    return { before, loads, code: `${code}\n;${OURS}tell();${after}`, names: [...gets.keys()], changing, early };
  } catch { return null; }
}

/** The text of what stands in for it. */
export const standIn = (name: string, names: readonly string[]): string =>
  `let ${names.map((_, i) => `x${i}`).join(', ') || 'x'};\n(globalThis.cascadeCircles ??= {})[${key(name)}] = (all) => { [${names.map((_, i) => `x${i}`).join(', ')}] = all; };\nexport { ${names.map((n, i) => `x${i} as ${quoted(n)}`).join(', ')} };`;
