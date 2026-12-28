import { describe, expect, it } from 'vitest';
import { asOnDisk, filesAtHand } from './files-at-hand.js';

describe('the files in the editor, while something else has its place', () => {
  it('are kept with their edits, and read again where there are none', async () => {
    const files = [{ path: 'a', content: 'mine', saved: 'one' }, { path: 'b', content: 'two', saved: 'two' }, { path: 'c', content: 'gone', saved: 'gone' }];
    filesAtHand.keep(files, 1);
    expect(filesAtHand.take()).toEqual({ files, shown: 1 });
    const read: string[] = [];
    const now = await asOnDisk(files, async (p) => { read.push(p); if (p === 'c') throw new Error('gone'); return `${p} by a run`; });
    expect([[...now], read]).toEqual([[['b', 'b by a run']], ['b', 'c']]);
  });
});
