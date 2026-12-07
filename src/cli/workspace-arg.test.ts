// `cascade -w <dir> …`: a folder that isn't there, or a file, is said in those
// words, not as "Could not establish the project identity… Run cascade init".
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WorkspaceArgError, isWritableFolder, resolveWorkspace } from './workspace-arg.js';
import { missingWorkspaceReason, projectStateDir } from '../config/project-state.js';

const made: string[] = [];
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-ws-')); made.push(d); return d; };
afterEach(() => { for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

describe('resolveWorkspace', () => {
  it('resolves an existing folder, relative to the current one', () => {
    const dir = tmp();
    fs.mkdirSync(path.join(dir, 'proj'));
    expect(resolveWorkspace('proj', dir)).toBe(path.join(dir, 'proj'));
    expect(resolveWorkspace(undefined, dir)).toBe(dir);
  });

  it('says a missing folder does not exist', () => {
    const dir = tmp();
    const missing = path.join(dir, 'nope');
    expect(() => resolveWorkspace(missing)).toThrow(WorkspaceArgError);
    expect(() => resolveWorkspace(missing)).toThrow(`Workspace folder ${missing} does not exist.`);
  });

  it('says a file is not a folder', () => {
    const dir = tmp();
    const file = path.join(dir, 'notes.txt');
    fs.writeFileSync(file, 'x');
    expect(() => resolveWorkspace(file)).toThrow(`Workspace folder ${file} does not exist: that path is a file, not a folder.`);
    expect(() => resolveWorkspace(path.join(file, 'sub'))).toThrow(`Workspace folder ${path.join(file, 'sub')} does not exist.`);
  });

  it('the state code says the same, rather than a failure to identify the project', () => {
    const dir = tmp();
    expect(missingWorkspaceReason(dir)).toBeNull();
    expect(missingWorkspaceReason(path.join(dir, 'gone'))).toBe(`Workspace folder ${path.join(dir, 'gone')} does not exist.`);
    // projectStateDir is where `run -w /missing` used to fail with the identity message.
    expect(() => projectStateDir(path.join(dir, 'gone'))).toThrow(/does not exist/);
  });
});

describe('isWritableFolder', () => {
  it('is true for a folder it can write, and leaves nothing behind', () => {
    const dir = tmp();
    expect(isWritableFolder(dir)).toBe(true);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('is false for a folder that is not there', () => {
    expect(isWritableFolder(path.join(tmp(), 'gone'))).toBe(false);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('is false for a read-only folder', () => {
    const dir = tmp();
    fs.chmodSync(dir, 0o555);
    try { expect(isWritableFolder(dir)).toBe(false); } finally { fs.chmodSync(dir, 0o755); }
  });
});
