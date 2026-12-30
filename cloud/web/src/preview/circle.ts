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

/** Those that lead back to themselves. */
export function inCircle(texts: ReadonlyMap<string, string>): string[] {
  const next = new Map([...texts].map(([name, text]) => [name, [...new Set((text.match(QUOTED) ?? []).map((q) => JSON.parse(q) as string))]]));
  return [...texts.keys()].filter((name) => {
    const seen = new Set<string>();
    const open = [...next.get(name)!];
    for (let at = open.pop(); at !== undefined; at = open.pop()) {
      if (at === name) return true;
      if (seen.has(at)) continue;
      seen.add(at);
      open.push(...next.get(at) ?? []);
    }
    return false;
  });
}

/** A text as it stands in code, also where that is in a page. */
const quoted = (text: string): string => JSON.stringify(text).replace(/[<>/\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
/** Under which a module and its stand-in find each other. Not its name: names in the text become addresses. */
const key = (name: string): string => quoted(name.replace(/^cascade-site\//, ''));

const nameIn = (quoted: string): string => { try { return JSON.parse(quoted) as string; } catch { return ''; } };

/** Whether the text gives a variable another value after its first. */
function changes(name: string, text: string): boolean {
  const own = name.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
  if (!new RegExp(`\\b(?:let|var)\\s[^;]{0,500}?(?<![\\w$.])${own}(?![\\w$])`).test(text)) return false;
  const first = text.search(new RegExp(`(?<![\\w$.])${own}(?![\\w$])`));
  const declared = (at: number): boolean => { const before = text.slice(Math.max(0, at - 500), at); return /(?:let|var)\s+$/.test(before) || (at === first && /(?:let|var)\s[^;]*$/.test(before)); };
  return new RegExp(`(?:\\+\\+|--)\\s*${own}(?![\\w$])`).test(text)
    || [...text.matchAll(new RegExp(`(?<![\\w$.])${own}\\s*(?:\\+\\+|--|(?:[-+*/%&|^]|\\*\\*|<<|>>>?|&&|\\|\\||\\?\\?)?=(?![=>]))`, 'g'))].some((m) => !declared(m.index));
}

/** All that a module exports, with what it passes on. */
function exportsOf(name: string, texts: ReadonlyMap<string, string>, seen: readonly string[] = []): string[] {
  const text = texts.get(name);
  if (text === undefined || seen.includes(name)) return [];
  const [imports, exports] = parse(text);
  const on = imports.filter((i) => STAR.test(text.slice(i.ss, i.se))).flatMap((i) => exportsOf(nameIn(text.slice(i.s - 1, i.e + 1)), texts, [...seen, name]));
  return [...new Set([...exports.map((e) => e.n), ...on.filter((n) => n !== 'default')])];
}

/** The module as one that tells its stand-in what it exports, and the names of that. `changing` are variables that get another value later, which the stand-in may miss. Null: it cannot be read. */
export function telling(name: string, texts: ReadonlyMap<string, string>): { code: string; names: string[]; changing: string[] } | null {
  try {
    const text = texts.get(name)!;
    const [imports, exports] = parse(text);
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
    for (const e of exports) {
      const passed = imports.find((i) => i.ss <= e.s && e.s < i.se);
      if (passed) {
        const from = other(passed);
        const said = text.slice(passed.ss, passed.s);
        const was = [...said.matchAll(/([\w$]+|\*)\s+as\s+([\w$]+)/g)].find((m) => m[2] === e.n)?.[1] ?? e.n;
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
      if (e.ln !== undefined && changes(e.ln, text)) changing.push(e.n);
      const line = begin || /export\s+(?:const|let|var)\s+$/.test(text.slice(Math.max(0, e.s - 200), e.s)) ? LINE.exec(text.slice(e.s, e.s + 2000)) : null;
      if (line && e.ln !== undefined) edits.push({ at: e.s + line[0].length, to: e.s + line[0].length, put: ` ${OURS}tell();` });
    }
    for (const i of imports) {
      if (!STAR.test(text.slice(i.ss, i.se))) continue;
      for (const n of exportsOf(nameIn(text.slice(i.s - 1, i.e + 1)), texts, [name])) if (n !== 'default' && !gets.has(n)) gets.set(n, `${other(i)}[${quoted(n)}]`);
    }
    let code = '';
    let at = 0;
    for (const edit of edits.sort((a, b) => a.at - b.at)) { code += text.slice(at, edit.at) + edit.put; at = edit.to; }
    code += text.slice(at);
    const all = [...gets.values()].map((get) => `() => ${get}`).join(', ');
    before += `const ${OURS}tell = () => { globalThis.cascadeCircles?.[${key(name)}]?.([${all}].map((get) => { try { return get(); } catch { return undefined; } })); }; ${OURS}tell(); `;
    return { code: `${before}${code}\n;${OURS}tell();${after}`, names: [...gets.keys()], changing };
  } catch { return null; }
}

/** The text of what stands in for it. */
export const standIn = (name: string, names: readonly string[]): string =>
  `let ${names.map((_, i) => `x${i}`).join(', ') || 'x'};\n(globalThis.cascadeCircles ??= {})[${key(name)}] = (all) => { [${names.map((_, i) => `x${i}`).join(', ')}] = all; };\nexport { ${names.map((n, i) => `x${i} as ${quoted(n)}`).join(', ')} };`;
