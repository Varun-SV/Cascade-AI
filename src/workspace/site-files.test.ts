import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readSiteFile, siteFiles } from './site-files.js';

let top: string;
let root: string;
beforeEach(() => {
  top = mkdtempSync(join(tmpdir(), 'cascade-site-'));
  root = join(top, 'project');
  for (const [path, text] of Object.entries({
    'project/index.html': '<p>', 'project/css/main.css': 'p{}', 'project/.env': 'SECRET=1', 'project/.git/config': 'x', 'project/node_modules/a/index.html': 'x', 'outside.txt': 'secret',
  })) {
    mkdirSync(join(top, path, '..'), { recursive: true });
    writeFileSync(join(top, path), text);
  }
});
afterEach(() => rmSync(top, { recursive: true, force: true }));
const text = async (path: unknown) => new TextDecoder().decode(await readSiteFile(root, path));

describe('the files of a website in a folder', () => {
  it('lists the site, nothing hidden and nothing of packages', async () => {
    expect((await siteFiles(root)).map((f) => f.path)).toEqual(['index.html', 'css/main.css']);
    expect(await siteFiles('')).toEqual([]);
    expect(await siteFiles(join(root, 'none'))).toEqual([]);
  });

  it('reads one of them, and nothing else however it is asked for', async () => {
    expect(await text('css/main.css')).toBe('p{}');
    for (const path of ['.env', '../outside.txt', 'css/../../outside.txt', join(top, 'outside.txt'), '.git/config', 'node_modules/a/index.html', 'css', 'none.js', '', null, 'css\\main.css', 'a\0b']) {
      await expect(readSiteFile(root, path), String(path)).rejects.toThrow(/no such file/);
    }
    await expect(readSiteFile('', 'index.html')).rejects.toThrow();
  });

  it('keeps to what may be read', async () => {
    const mayRead = (p: string) => !p.endsWith('main.css');
    expect((await siteFiles(root, mayRead)).map((f) => f.path)).toEqual(['index.html']);
    await expect(readSiteFile(root, 'css/main.css', mayRead)).rejects.toThrow(/no such file/);
  });

  it.skipIf(process.platform === 'win32')('does not follow a link out of the folder, nor to what is hidden in it', async () => {
    symlinkSync(join(top, 'outside.txt'), join(root, 'out.txt'));
    symlinkSync(join(root, '.env'), join(root, 'env.txt'));
    symlinkSync(join(root, 'css/main.css'), join(root, 'same.css'));
    await expect(readSiteFile(root, 'out.txt')).rejects.toThrow(/no such file/);
    await expect(readSiteFile(root, 'env.txt')).rejects.toThrow(/no such file/);
    expect(await text('same.css')).toBe('p{}');
    expect((await siteFiles(root)).map((f) => f.path)).not.toContain('out.txt');
  });
});
