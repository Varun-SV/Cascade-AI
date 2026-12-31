import { describe, expect, it } from 'vitest';
import { inCircle, Modules, standIn, telling } from '../../../../src/preview/browser/circle';

const all = (texts: Record<string, string>) => new Map(Object.entries(texts).map(([name, text]) => [`cascade-site/${name}`, text]));

describe('modules in a circle', () => {
  it('are those that lead back to themselves', () => {
    expect(inCircle(all({ a: 'import "cascade-site/b"', b: 'import "cascade-site/c"; import "cascade-site/d"', c: 'export * from "cascade-site/a"', d: '1', e: 'import "cascade-site/a"', f: 'import "cascade-site/f"' })))
      .toEqual(['a', 'b', 'c', 'f'].map((n) => `cascade-site/${n}`));
  });

  it('tell what they export, each as early as it is there', () => {
    const texts = all({
      a: 'import { b } from "cascade-site/b"; export const one = 1, two = "x;"; b();\nexport function three() {}\nconst x = 2; export { x as four, x as default };',
      d: 'export default class { run() { return 1; } }', e: 'export default [1, 2]', f: 'export default async function named() {}',
      index: 'export * from "cascade-site/a"; export { four as five, one } from "cascade-site/a"; export * as six from "cascade-site/d"; export { default as seven } from "cascade-site/d";',
      many: 'export const list = [\n  1,\n];',
      count: 'export let n = 0; onmessage = () => { n++; };', set: 'export let n; n = 4;', pre: 'let n = 1; export { n as m }; --n;', not: 'export let n = 1, x = { n: 2 }; x.n = 3; if (n == 3 || n >= 4) f((n) => n);',
      own: 'export * from "cascade-site/own"; export let n = 0;',
    });
    const of = (name: string) => telling(`cascade-site/${name}`, new Modules(texts))!;
    expect(of('a').names).toEqual(['one', 'two', 'three', 'four', 'default']);
    expect(of('a').code).toContain('export const one = 1, two = "x;"; cascade$tell();');
    expect(of('a').before).toContain('[() => one, () => two, () => three, () => x, () => x]');
    expect(of('d').code).toContain('export default class cascade$default  { run()');
    expect(of('e').code).toMatch(/const cascade\$default = \[1, 2\]\n;cascade\$tell\(\);export \{ cascade\$default as default \};$/);
    expect(of('f').before).toContain('[() => named]');
    const index = of('index');
    expect(index.names).toEqual(['five', 'one', 'six', 'seven', 'two', 'three', 'four']);
    expect(index.before).toContain('["four"], () => cascade$0["one"], () => cascade$1, () => cascade$2["default"], () => cascade$3["two"]');
    expect(of('many').code).toContain('export const list = [\n  1,\n];\n;cascade$tell();');
    expect(of('own').names).toEqual(['n']);
    expect(['a', 'own', 'count', 'set', 'pre', 'not'].map((n) => of(n).changing)).toEqual([[], [], ['n'], ['n'], ['m'], []]);
    const odd = telling('cascade-site/</script>', new Modules(all({ '</script>': 'export let $a = 0; $a++; export { $a as "</script>\u2028" };' })))!;
    expect(odd.changing[0]).toBe('$a');
    expect(odd.before + odd.code.replace('export { $a as "</script>', '') + standIn('cascade-site/</script>', odd.names)).not.toMatch(/<\/script|\u2028(?!")/);
    // One with functions tells them before what it imports runs. That is said in both ways: where the other one is only stood in for, it stays as it was.
    const early = telling('cascade-site/e', new Modules(all({
      e: 'import B, { a as b, c } from "cascade-site/o"; import * as o /* all */ from "cascade-site/o";import "cascade-site/o"; import z from "cascade-site/z"; import { n } from "cascade-site/o"; export { b as p } from "cascade-site/o";\nexport function f() {}',
      o: 'export let n = 0; n++;', z: '',
    })), new Set(['cascade-site/e', 'cascade-site/o']))!;
    expect(early.loads.map((l) => l.load)).toEqual(['const { default: B, a: b, c } = await import("cascade-site/o");', 'const o = await import("cascade-site/o");', 'await import("cascade-site/o");', 'const { default: z } = await import("cascade-site/z");']);
    // Nothing can be copied of what changes later, nor of what is passed on: told, and left as it was.
    expect(early.early).toEqual(['cascade-site/o', 'cascade-site/o']);
    expect(early.loads[1]).toMatchObject({ name: 'cascade-site/o', still: 'import * as o   from "cascade-site/o";' });
    expect(early.before).toMatch(/^import "cascade-site\/e";/);
    expect(early.code).toMatch(/^; ;; ; import \{ n \} from "cascade-site\/o"; export \{ b as p \}/);
    // What comes after the circle starts after it, unless the circle needs it: then it starts before.
    const order = all({ a: 'import "cascade-site/w"; import "cascade-site/b"; import "cascade-site/c"; import "cascade-site/d"; import "https://a.test/x.js"; export function f() {}', b: 'import { f } from "cascade-site/a"; import "cascade-site/e"', c: '1', d: '2', e: 'import "cascade-site/d"', w: '0' });
    const placed = telling('cascade-site/a', new Modules(order), new Set(inCircle(order)))!;
    expect(placed.loads.map((l) => l.name)).toEqual(['cascade-site/b', 'cascade-site/c']);
    expect(placed.code).toMatch(/^import "cascade-site\/w"; ; ; import "cascade-site\/d"; import "https:/);
    expect(placed.early).toEqual([]);
    expect(telling('cascade-site/bad', new Modules(all({ bad: 'import {' })))).toBeNull();
    expect(standIn('cascade-site/a', ['b', 'default'])).toContain('export { x0 as "b", x1 as "default" };');
  });

  it('look at each module once, however many ways lead to it, and stop where that is too much', () => {
    // Forty levels of two that each pass on both of the next: 2 to the power of 40 ways.
    const levels = 40;
    const texts = all(Object.fromEntries(Array.from({ length: levels }, (_, n) => ['a', 'b'].map((side) => [`${side}${n}`,
      `export const ${side}${n} = 1;${n + 1 < levels ? `export * from "cascade-site/a${n + 1}";export * from "cascade-site/b${n + 1}";` : 'import "cascade-site/a0";'}`])).flat()));
    const modules = new Modules(texts);
    expect(inCircle(texts)).toHaveLength(2 * levels - 1); // nobody imports b0
    expect(telling('cascade-site/a0', modules)!.names).toHaveLength(2 * levels - 1);
    expect(modules.work.parsed).toBe(2 * levels - 1);
    expect(modules.work.steps).toBeLessThan(1_500);
    // All of them, for which each is read once as well.
    for (const name of inCircle(texts)) expect(telling(name, modules)).not.toBeNull();
    expect(modules.work.parsed).toBe(2 * levels - 1);
    const many = all({ big: `export { ${Array.from({ length: 700 }, (_, n) => `x${n}`).join(', ')} };${Array.from({ length: 700 }, (_, n) => `import "cascade-site/m${n}";`).join('')}` });
    expect(telling('cascade-site/big', new Modules(many))).toBeNull();
  });
});
