import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { closeFile, editFile, keepFile, openFile, openFiles, refreshFiles, saveAndClose, saveFile, takeDisk } from './open-files.js';

const disk = new Map<string, string>();
const shown = () => openFiles().files.map((f) => [f.path, f.content, f.content !== f.saved, f.onDisk]);

beforeEach(() => {
  disk.clear(); disk.set('/a.ts', 'one'); disk.set('/b.ts', 'two');
  const readFile = async (p: string) => { if (!disk.has(p)) throw new Error(`Error invoking remote method 'fs:readFile': Error: ENOENT: no such file or directory, open '${p}'`); return disk.get(p)!; };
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

  it('are closed after saving, but not over what was typed while that went on', async () => {
    await openFile('/a.ts');
    editFile('/a.ts', 'mine');
    const { fs } = (globalThis as unknown as { window: { cascade: { fs: { writeFile: (p: string, c: string) => Promise<unknown> } } } }).window.cascade;
    const write = fs.writeFile;
    fs.writeFile = async (p, c) => { editFile('/a.ts', 'mine, and more'); return write(p, c); };
    await saveAndClose('/a.ts');
    fs.writeFile = write;
    expect([disk.get('/a.ts'), shown()]).toEqual(['mine', [['/a.ts', 'mine, and more', true, undefined]]]);
    await saveAndClose('/a.ts');
    expect([disk.get('/a.ts'), shown()]).toEqual(['mine, and more', []]);
  });

  it('stay as they are, and say why, where they can\'t be saved', async () => {
    await openFile('/a.ts');
    editFile('/a.ts', 'mine');
    const { fs } = (globalThis as unknown as { window: { cascade: { fs: { writeFile: (p: string, c: string) => Promise<unknown> } } } }).window.cascade;
    const write = fs.writeFile;
    fs.writeFile = async () => { throw new Error("Error invoking remote method 'fs:writeFile': Error: EACCES: permission denied, open '/a.ts'"); };
    await saveAndClose('/a.ts');
    expect(shown()).toEqual([['/a.ts', 'mine', true, undefined]]);
    expect(openFiles().files[0]!.problem).toEqual({ doing: 'save', why: "EACCES: permission denied, open '/a.ts'" });
    fs.writeFile = write;
    expect(await saveFile('/a.ts')).toBe(true);
    expect(openFiles().files[0]!.problem).toBeUndefined();
  });

  it('are not taken for deleted where they only can\'t be read just now, with edits or without', async () => {
    await openFile('/a.ts'); await openFile('/b.ts');
    editFile('/a.ts', 'mine');
    const { fs } = (globalThis as unknown as { window: { cascade: { fs: { readFile: (p: string) => Promise<string> } } } }).window.cascade;
    const readFile = fs.readFile;
    fs.readFile = async () => { throw new Error("Error invoking remote method 'fs:readFile': Error: EBUSY: resource busy or locked, read"); };
    await refreshFiles();
    expect(shown()).toEqual([['/a.ts', 'mine', true, undefined], ['/b.ts', 'two', false, undefined]]);
    expect(openFiles().files.map((f) => f.problem)).toEqual([1, 2].map(() => ({ doing: 'read', why: 'EBUSY: resource busy or locked, read' })));
    // Nor are they saved without knowing what is there.
    expect(await saveFile('/a.ts')).toBe(false);
    expect([disk.get('/a.ts'), openFiles().files[0]!.problem?.doing]).toEqual(['one', 'save']);
    fs.readFile = readFile;
    await refreshFiles();
    expect(openFiles().files[1]!.problem).toBeUndefined();
    expect(await saveFile('/a.ts')).toBe(true);
    expect([disk.get('/a.ts'), openFiles().files[0]!.problem]).toEqual(['mine', undefined]);
  });

  it('are written one save after the other, so that the last one stays', async () => {
    await openFile('/a.ts');
    const { fs } = (globalThis as unknown as { window: { cascade: { fs: { writeFile: (p: string, c: string) => Promise<unknown> } } } }).window.cascade;
    const [write, begun, slow] = [fs.writeFile, [] as string[], [] as Array<() => void>];
    fs.writeFile = async (p, c) => { begun.push(c); if (c === 'A') await new Promise<void>((go) => slow.push(go)); return write(p, c); };
    editFile('/a.ts', 'A');
    const first = saveFile('/a.ts');
    await new Promise((r) => { setTimeout(r, 5); });
    editFile('/a.ts', 'B');
    const [second, seen] = [saveAndClose('/a.ts'), refreshFiles()];
    await new Promise((r) => { setTimeout(r, 5); });
    // The second waits, and so does its tab.
    expect([begun, shown()]).toEqual([['A'], [['/a.ts', 'B', true, undefined]]]);
    slow[0]!();
    await Promise.all([first, second, seen]);
    expect([begun, disk.get('/a.ts'), shown()]).toEqual([['A', 'B'], 'B', []]);
  });

  it('leave the next one in sight when one is closed', async () => {
    disk.set('/c.ts', 'three');
    for (const p of ['/a.ts', '/b.ts', '/c.ts']) await openFile(p);
    closeFile('/c.ts'); expect(openFiles().active).toBe('/b.ts');
    closeFile('/a.ts'); expect(openFiles().active).toBe('/b.ts');
    closeFile('/b.ts'); expect(openFiles().active).toBe(null);
  });

  it('are only looked at in one tab, until one is kept or edited', async () => {
    for (const [path, content] of [['/c.ts', 'three'], ['/d.md', 'four']] as const) disk.set(path, content);
    const tabs = () => [...openFiles().files.map((f) => (f.passing ? `(${f.path})` : f.path)), openFiles().active];
    const look = (path: string) => openFile(path, { passing: true });
    await look('/a.ts'); await look('/b.ts');
    expect(tabs()).toEqual(['(/b.ts)', '/b.ts']);
    // The clicks of a double click, all before the first of them has read anything.
    await Promise.all([look('/a.ts'), look('/a.ts'), openFile('/a.ts')]);
    expect(tabs()).toEqual(['(/b.ts)', '/a.ts', '/a.ts']);
    // The place of the one looked at is taken, not one at the end; and one that is open is only shown.
    await look('/c.ts'); await look('/a.ts');
    expect(tabs()).toEqual(['(/c.ts)', '/a.ts', '/a.ts']);
    keepFile('/c.ts'); await look('/b.ts');
    expect(tabs()).toEqual(['/c.ts', '/a.ts', '(/b.ts)', '/b.ts']);
    editFile('/b.ts', 'two'); // as the editor says it when it shows a file: nothing was typed
    expect(tabs()[2]).toBe('(/b.ts)');
    editFile('/b.ts', 'mine'); await look('/d.md');
    expect(tabs()).toEqual(['/c.ts', '/a.ts', '/b.ts', '(/d.md)', '/d.md']);
    // Of two that are passed by quickly, the last one is there in the end, though the first took longer to read.
    const slow = (window as unknown as { cascade: { fs: { fileInfo: (p: string) => Promise<unknown> } } }).cascade.fs;
    const { fileInfo } = slow;
    disk.set('/e.ts', 'five');
    slow.fileInfo = async (p) => { if (p === '/d.md') await new Promise((r) => { setTimeout(r, 30); }); return fileInfo(p); };
    closeFile('/d.md');
    await Promise.all([look('/d.md'), look('/e.ts')]);
    expect(tabs()).toEqual(['/c.ts', '/a.ts', '/b.ts', '(/e.ts)', '/e.ts']);
  });
});
