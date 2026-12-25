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
});
