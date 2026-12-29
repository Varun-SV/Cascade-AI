import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { closeFile, editFile, openFile, openFiles, refreshFiles, saveFile, takeDisk } from './open-files.js';

const disk = new Map<string, string>();
const shown = () => openFiles().files.map((f) => [f.path, f.content, f.content !== f.saved, f.onDisk]);

beforeEach(() => {
  disk.clear(); disk.set('/a.ts', 'one'); disk.set('/b.ts', 'two');
  const readFile = async (p: string) => { if (!disk.has(p)) throw new Error('gone'); return disk.get(p)!; };
  Object.assign(globalThis, { window: { cascade: { fs: { readFile, fileInfo: async (p: string) => ({ size: (await readFile(p)).length, head: new TextEncoder().encode(await readFile(p)) }), writeFile: async (p: string, c: string) => { disk.set(p, c); return { ok: true }; } } } } });
});
afterEach(() => { for (const f of openFiles().files) closeFile(f.path); delete (globalThis as { window?: unknown }).window; });

describe('the files open in the editor', () => {
  it('follow the disk while they have no edits, and go when they are gone there', async () => {
    await openFile('/a.ts'); await openFile('/b.ts'); await openFile('/a.ts');
    expect([shown(), openFiles().active]).toEqual([[['/a.ts', 'one', false, undefined], ['/b.ts', 'two', false, undefined]], '/a.ts']);
    disk.set('/a.ts', 'by a run'); disk.delete('/b.ts');
    await refreshFiles();
    expect(shown()).toEqual([['/a.ts', 'by a run', false, undefined]]);
  });

  it('are not saved over what somebody else wrote, unless that is wanted', async () => {
    await openFile('/a.ts');
    editFile('/a.ts', 'mine');
    disk.set('/a.ts', 'by a run');
    expect(await saveFile('/a.ts')).toBe(false);
    expect([disk.get('/a.ts'), shown()]).toEqual(['by a run', [['/a.ts', 'mine', true, 'by a run']]]);
    expect(await saveFile('/a.ts', true)).toBe(true);
    expect([disk.get('/a.ts'), shown()]).toEqual(['mine', [['/a.ts', 'mine', false, undefined]]]);
  });

  it('keep their edits when the disk changes, and give them up for it when that is chosen', async () => {
    await openFile('/a.ts');
    editFile('/a.ts', 'mine');
    disk.set('/a.ts', 'by a run');
    await refreshFiles();
    expect(shown()).toEqual([['/a.ts', 'mine', true, 'by a run']]);
    // The run put it back: nothing to choose any more.
    disk.set('/a.ts', 'one');
    await refreshFiles();
    expect(shown()).toEqual([['/a.ts', 'mine', true, undefined]]);
    disk.set('/a.ts', 'by a run'); await refreshFiles(); takeDisk('/a.ts');
    expect(shown()).toEqual([['/a.ts', 'by a run', false, undefined]]);
    // Written there as it stands here: saved.
    editFile('/a.ts', 'same'); disk.set('/a.ts', 'same'); await refreshFiles();
    expect(shown()).toEqual([['/a.ts', 'same', false, undefined]]);
    editFile('/a.ts', 'mine'); disk.delete('/a.ts'); await refreshFiles();
    expect(shown()).toEqual([['/a.ts', 'mine', true, null]]);
  });

  it('leave the next one in sight when one is closed', async () => {
    disk.set('/c.ts', 'three');
    for (const p of ['/a.ts', '/b.ts', '/c.ts']) await openFile(p);
    closeFile('/c.ts'); expect(openFiles().active).toBe('/b.ts');
    closeFile('/a.ts'); expect(openFiles().active).toBe('/b.ts');
    closeFile('/b.ts'); expect(openFiles().active).toBe(null);
  });
});
