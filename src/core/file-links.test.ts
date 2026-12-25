import { describe, expect, it } from 'vitest';
import { plainFileLinks } from './file-links.js';

describe('plainFileLinks', () => {
  it('turns links into a sandbox that is not here into links to the file in the project', () => {
    expect(plainFileLinks('- [**expenses.py**](sandbox:/mnt/data/expenses.py) and [a b](sandbox:/mnt/data/out/a%20b.csv), [c](sandbox:/workspace/c.md)')).toBe('- [**expenses.py**](expenses.py) and [a b](out/a%20b.csv), [c](c.md)');
  });
  it('leaves everything else, also where such a link is only spoken of', () => {
    const text = 'See [docs](https://example.com/sandbox:/mnt/data/x), `sandbox:/mnt/data/x` and [up](sandbox:/mnt/data/../../etc/passwd).';
    expect(plainFileLinks(text)).toBe(text);
  });
  it('leaves code as it is, in a line or a block', () => {
    const block = '```js\nconst expected = "[report](sandbox:/mnt/data/report.pdf)";\n```';
    expect(plainFileLinks(`${block}\n[a](sandbox:/mnt/data/a.md)`)).toBe(`${block}\n[a](a.md)`);
    const open = 'See\n  ~~~\n[a](sandbox:/mnt/data/a.md)\n```\n[a](sandbox:/mnt/data/a.md)';
    expect(plainFileLinks(open)).toBe(open);
    expect(plainFileLinks('`[a](sandbox:/mnt/data/a.md)` and ``x ` [a](sandbox:/mnt/data/a.md)`` and [a](sandbox:/mnt/data/a.md)')).toBe('`[a](sandbox:/mnt/data/a.md)` and ``x ` [a](sandbox:/mnt/data/a.md)`` and [a](a.md)');
    expect(plainFileLinks('a lone ` and [`a.md`](sandbox:/mnt/data/a.md)')).toBe('a lone ` and [`a.md`](a.md)');
    const ticks = '`'.repeat(200_000) + ' ' + '` '.repeat(200_000);
    expect(plainFileLinks(ticks)).toBe(ticks);
  });
  it('finds a link after a broken one, and is not slowed down by thousands of those', () => {
    expect(plainFileLinks('](sandbox:/mnt/data/ [a](sandbox:/mnt/data/a.md)')).toBe('](sandbox:/mnt/data/ [a](a.md)');
    expect(plainFileLinks('[a](sandbox:/home/user/a.md) [b](sandbox:/mnt/data/) [c](sandbox:/etc/passwd)')).toBe('[a](a.md) [b](sandbox:/mnt/data/) [c](sandbox:/etc/passwd)');
    // Quadratic, this takes minutes and not milliseconds: the test would run out of time.
    const long = '](sandbox:/home/-/'.repeat(60_000);
    expect(plainFileLinks(long)).toBe(long);
    const word = `](sandbox:/home/${'a'.repeat(1_000_000)}`;
    expect(plainFileLinks(word)).toBe(word);
  });
});
