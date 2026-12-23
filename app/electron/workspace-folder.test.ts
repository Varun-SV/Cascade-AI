import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { folderProblem, startingFolder } from './workspace-folder';

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'cascade-folder-')); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

describe('the folder to start in', () => {
  it('is the saved one while it is there', () => {
    expect(startingFolder(dir, '/home/me')).toEqual({ folder: dir, notice: null });
  });
  it('is home, with a notice naming the folder, once it was moved', () => {
    const gone = join(dir, 'moved');
    const { folder, notice } = startingFolder(gone, '/home/me');
    expect(folder).toBe('/home/me');
    expect(notice).toContain(gone);
  });
  it('is home without a word when none was ever saved', () => {
    for (const none of [undefined, '', '  ', 3]) expect(startingFolder(none, '/home/me')).toEqual({ folder: '/home/me', notice: null });
  });
});

it('says what is wrong with a folder', () => {
  const file = join(dir, 'a.txt');
  writeFileSync(file, '');
  expect(folderProblem(dir)).toBeNull();
  expect(folderProblem(file)).toContain('is a file, not a folder');
  expect(folderProblem(join(dir, 'none'))).toContain('is not there');
  expect(folderProblem(join(file, 'under'))).toContain('is not there');
});
