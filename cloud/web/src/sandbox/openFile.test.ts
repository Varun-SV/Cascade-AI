import { describe, it, expect, vi } from 'vitest';
import { openSandboxFile } from './openFile.js';
import type { SandboxFile } from './sandbox.js';

const box = (files: SandboxFile[]) => ({
  files: vi.fn(async () => files),
  read: vi.fn(async (path: string) => new TextEncoder().encode(`bytes of ${path}`)),
});

describe('openSandboxFile', () => {
  it('saves the file from the sandbox that has it', async () => {
    const python = box([{ path: 'notes.txt', size: 3 }]);
    const linux = box([{ path: 'stories.pdf', size: 10 }]);
    const save = vi.fn();
    expect(await openSandboxFile([python, linux], 'stories.pdf', save)).toBe(true);
    expect(linux.read).toHaveBeenCalledWith('stories.pdf');
    expect(python.read).not.toHaveBeenCalled();
    expect(save.mock.calls[0]?.[0]).toBe('stories.pdf');
    expect(new TextDecoder().decode(save.mock.calls[0]?.[1] as Uint8Array)).toBe('bytes of stories.pdf');
  });

  it('finds a file named by its path in the sandbox\'s home folder', async () => {
    const python = box([{ path: 'out/report.csv', size: 3 }]);
    const save = vi.fn();
    expect(await openSandboxFile([python], '/home/sandbox/out/report.csv', save)).toBe(true);
    expect(python.read).toHaveBeenCalledWith('out/report.csv');
  });

  it('downloads exactly the file named, never another whose path it ends with', async () => {
    const python = box([{ path: 'chart.png', size: 1 }, { path: 'images/chart.png', size: 2 }]);
    const save = vi.fn();
    expect(await openSandboxFile([python], 'images/chart.png', save)).toBe(true);
    expect(python.read).toHaveBeenCalledWith('images/chart.png');
    expect(await openSandboxFile([box([{ path: 'chart.png', size: 1 }])], 'images/chart.png', vi.fn())).toBe(false);
    expect(await openSandboxFile([box([{ path: 'out/report.csv', size: 1 }])], '/home/pyodide/out/report.csv', vi.fn())).toBe(false);
  });

  it('is false, saving nothing, when no sandbox has it (or there is none)', async () => {
    const save = vi.fn();
    const failing = { files: vi.fn(async () => { throw new Error('gone'); }), read: vi.fn() };
    expect(await openSandboxFile([null, box([]), failing], 'stories.pdf', save)).toBe(false);
    expect(save).not.toHaveBeenCalled();
  });
});
