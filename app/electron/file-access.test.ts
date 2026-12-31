import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { chatFile, chatTarget, insideWorkspace, isRunnable, readPicture } from './file-access.js';

let base: string;
let ws: string;
beforeAll(async () => {
  base = await mkdtemp(join(tmpdir(), 'file-access-'));
  ws = join(base, 'ws');
  await mkdir(join(ws, 'generated'), { recursive: true });
  await writeFile(join(ws, 'generated', 'a.png'), 'x');
  await writeFile(join(base, 'outside.png'), 'x');
  await symlink(join(base, 'outside.png'), join(ws, 'link.png'));
});
afterAll(async () => { await rm(base, { recursive: true, force: true }); });

describe('preview file access', () => {
  it('resolves chat links from the open folder, including local URLs and line anchors', async () => {
    const file = join(ws, 'generated', 'my report.txt');
    await writeFile(file, 'hello');
    for (const href of ['generated/my%20report.txt#L20', './generated%5Cmy%20report.txt?raw=1', file, pathToFileURL(file).href]) {
      expect(await chatFile(ws, href), href).toBe(await realpath(file));
    }
  });

  it('does not follow chat links outside the workspace, into directories or to non-files', async () => {
    for (const href of ['', 'generated', 'gone', 'link.png', '../outside.png', '%2E%2E%2Foutside.png', join(base, 'outside.png'), pathToFileURL(join(base, 'outside.png')).href, 'file://host/share', '//host/share', 'https://example.org', 'x%00y', '%ff']) {
      expect(await chatFile(ws, href), href).toBeNull();
    }
    expect(await chatFile('', 'generated/a.png')).toBeNull();
  });

  it('recognises Windows paths without following network shares, device names or other drives', () => {
    const root = 'C:\\work';
    for (const href of ['C:/work/a.ts', 'C:%5Cwork%5Ca.ts', '/C:/work/a.ts', 'file:///C:/work/a.ts', 'a.ts#L2']) {
      expect(chatTarget(root, href, true), href).toBe('C:\\work\\a.ts');
    }
    for (const href of ['D:/work/a.ts', 'C:/work2/a.ts', 'C:relative', 'file://host/share/a.ts', '%5C%5Chost%5Cshare', '//?/C:/work/a.ts', 'file:////host/share', 'a.ts:stream', 'NUL.txt', 'folder/con', 'COM1']) {
      expect(chatTarget(root, href, true), href).toBeNull();
    }
  });

  it('allows files inside the workspace', async () => {
    expect(await insideWorkspace(ws, join(ws, 'generated', 'a.png'))).toBe(true);
    expect(await insideWorkspace(ws, ws)).toBe(true);
  });

  it('refuses files outside it, by path or through a link', async () => {
    expect(await insideWorkspace(ws, join(base, 'outside.png'))).toBe(false);
    expect(await insideWorkspace(ws, join(ws, '..', 'outside.png'))).toBe(false);
    expect(await insideWorkspace(ws, join(ws, 'link.png'))).toBe(false);
    expect(await insideWorkspace('', join(ws, 'generated', 'a.png'))).toBe(false);
  });

  it('never hands a program or script to the OS to open', () => {
    for (const f of ['setup.exe', 'run.BAT', 'x.cmd', 'a.ps1', 'b.sh', 'c.vbs', 'd.lnk', 'App.app', 'i.msi', 'k.jar']) {
      expect(isRunnable(f), f).toBe(true);
    }
    for (const f of ['report.docx', 'data.xlsx', 'archive.zip', 'book.epub', 'photo.png']) {
      expect(isRunnable(f), f).toBe(false);
    }
  });

  it('reads a picture a page names only from inside the workspace, and only an ordinary file of a fair size', async () => {
    expect(await readPicture(ws, join(ws, 'generated', 'a.png'))).toBe(`data:image/png;base64,${Buffer.from('x').toString('base64')}`);
    await writeFile(join(ws, 'notes.txt'), 'x');
    await writeFile(join(ws, 'large.png'), 'x'.repeat(200));
    await mkdir(join(ws, 'folder.png'));
    for (const at of [join(base, 'outside.png'), join(ws, '..', 'outside.png'), join(ws, 'link.png'), join(ws, 'notes.txt'), join(ws, 'folder.png'), join(ws, 'gone.png')]) expect([at, await readPicture(ws, at)]).toEqual([at, null]);
    expect([await readPicture(ws, join(ws, 'large.png'), 100), await readPicture('', join(ws, 'generated', 'a.png'))]).toEqual([null, null]);
  });

  it.skipIf(process.platform === 'win32')('does not wait for a pipe that nobody writes to', async () => {
    execFileSync('mkfifo', [join(ws, 'pipe.png')]);
    expect(await chatFile(ws, 'pipe.png')).toBeNull();
    expect(await readPicture(ws, join(ws, 'pipe.png'))).toBeNull();
  }, 3_000);
});
