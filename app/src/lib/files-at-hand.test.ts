import { describe, expect, it } from 'vitest';
import { asOnDisk, filesAtHand, withRead } from './files-at-hand.js';

describe('the files in the editor, while something else has its place', () => {
  it('are kept with their edits, and read again where there are none', async () => {
    const files = [{ path: 'a', content: 'mine', saved: 'one' }, { path: 'b', content: 'two', saved: 'two' }, { path: 'c', content: 'gone', saved: 'gone' }];
    filesAtHand.keep(files, 1);
    expect(filesAtHand.take()).toEqual({ files, shown: 1 });
    const read: string[] = [];
    const now = await asOnDisk(files, async (p) => { read.push(p); if (p === 'c') throw new Error('gone'); return `${p} by a run`; });
    expect([[...now], read]).toEqual([[['b', 'b by a run']], ['b', 'c']]);
  });

  it('do not lose what was written, or saved, while they were being read again', () => {
    const before = ['a', 'b', 'c', 'd'].map((path) => ({ path, content: 'one', saved: 'one' }));
    const now = new Map([['a', 'by a run'], ['b', 'by a run'], ['c', 'by a run']]);
    const [a, b, c, d] = before;
    // One is as it was, one is being edited, one was edited and saved, and one could not be read.
    expect(withRead([a!, { ...b!, content: 'mine' }, { ...c!, content: 'mine', saved: 'mine' }, d!], before, now)).toEqual([
      { path: 'a', content: 'by a run', saved: 'by a run' }, { path: 'b', content: 'mine', saved: 'one' }, { path: 'c', content: 'mine', saved: 'mine' }, d,
    ]);
  });
});
