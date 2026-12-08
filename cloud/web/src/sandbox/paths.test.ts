import { describe, expect, it } from 'vitest';
import { normalizeSandboxPath, resolveSandboxFile } from './paths';

const files = [{ path: 'chart.png', size: 1 }, { path: 'images/chart.png', size: 2 }, { path: 'missing.png', size: 3 }];

describe('normalizeSandboxPath', () => {
  it('writes a path as the listing does', () => {
    expect(normalizeSandboxPath('./images/chart.png')).toBe('images/chart.png');
    expect(normalizeSandboxPath('/home/sandbox/images/chart.png')).toBe('images/chart.png');
    expect(normalizeSandboxPath('images//./chart.png')).toBe('images/chart.png');
  });

  it('has nothing for a path outside the home folder, or climbing out of it', () => {
    for (const p of ['', '/tmp/chart.png', '/home/pyodide/chart.png', '../chart.png', 'images/../../chart.png', '/home/sandbox', '.']) {
      expect(normalizeSandboxPath(p)).toBeNull();
    }
  });
});

describe('resolveSandboxFile', () => {
  it('picks exactly the file named, with a file of the same name at the top level too', () => {
    expect(resolveSandboxFile(files, 'images/chart.png')?.size).toBe(2);
    expect(resolveSandboxFile(files, '/home/sandbox/images/chart.png')?.size).toBe(2);
    expect(resolveSandboxFile(files, './chart.png')?.size).toBe(1);
    expect(resolveSandboxFile(files, 'chart.png')?.size).toBe(1);
  });

  it('finds nothing for a nested file that is not there, even when one of its name is at the top level', () => {
    expect(resolveSandboxFile(files, 'images/missing.png')).toBeUndefined();
    expect(resolveSandboxFile(files, '/elsewhere/images/chart.png')).toBeUndefined();
  });
});
