import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeGuardedWorkspaceFile, writeRemoteWorkspaceFile } from './guarded-write.js';

function workspace() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-guarded-'));
  return { root, host: { getWorkspaceRoot: () => root, isProtected: (abs: string) => abs.includes(`${path.sep}secret${path.sep}`) } };
}

describe('writeGuardedWorkspaceFile', () => {
  it('writes inside the workspace, making the folder', async () => {
    const { root, host } = workspace();
    expect(await writeGuardedWorkspaceFile(host, '.cascade/inputs/r/image-1.png', Buffer.from([1, 2, 3]))).toBe(true);
    expect(fs.readFileSync(path.join(root, '.cascade/inputs/r/image-1.png'))).toEqual(Buffer.from([1, 2, 3]));
  });

  it('refuses a protected path before any side effect: no folder is made', async () => {
    const { root, host } = workspace();
    expect(await writeGuardedWorkspaceFile(host, 'secret/new/x.png', 'x')).toBe(false);
    expect(fs.existsSync(path.join(root, 'secret'))).toBe(false);
  });

  it('refuses a path outside the workspace, through .. or a symlink', async () => {
    const { root, host } = workspace();
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-outside-'));
    fs.symlinkSync(outside, path.join(root, 'link'));
    expect(await writeGuardedWorkspaceFile(host, '../escape.png', 'x')).toBe(false);
    expect(await writeGuardedWorkspaceFile(host, 'link/escape.png', 'x')).toBe(false);
    expect(fs.readdirSync(outside)).toEqual([]);
  });

  it('never writes over a file that is there', async () => {
    const { root, host } = workspace();
    fs.writeFileSync(path.join(root, 'keep.txt'), 'original');
    expect(await writeGuardedWorkspaceFile(host, 'keep.txt', 'new')).toBe(false);
    expect(fs.readFileSync(path.join(root, 'keep.txt'), 'utf8')).toBe('original');
  });

  it('writes nothing here when the workspace\'s files are on another machine, or no protection check is given', async () => {
    const { root, host } = workspace();
    expect(await writeGuardedWorkspaceFile({ ...host, getTool: () => ({ remote: true }) }, 'a.png', 'x')).toBe(false);
    expect(await writeGuardedWorkspaceFile({ getWorkspaceRoot: () => root }, 'b.png', 'x')).toBe(false);
    expect(fs.readdirSync(root)).toEqual([]);
  });
});

describe('writeRemoteWorkspaceFile', () => {
  const base64Schema = { type: 'object', properties: { path: {}, content: {}, encoding: { type: 'string', enum: ['utf8', 'base64'] } } };

  it('hands the bytes, as base64, to a remote file_write that takes them', async () => {
    const calls: Array<Record<string, unknown>> = [];
    const host = { getTool: () => ({ remote: true, inputSchema: base64Schema, execute: async (input: Record<string, unknown>) => { calls.push(input); return 'ok'; } }) };
    expect(await writeRemoteWorkspaceFile(host, '.cascade/inputs/r/image-1.png', new Uint8Array([1, 2, 3]))).toBe(true);
    expect(calls).toEqual([{ path: '.cascade/inputs/r/image-1.png', content: 'AQID', encoding: 'base64' }]);
  });

  it('writes nothing to a folder on the user\'s computer, whose file_write takes text only', async () => {
    let called = false;
    const host = { getTool: () => ({ remote: true, inputSchema: { type: 'object', properties: { path: {}, content: {} } }, execute: async () => { called = true; return 'ok'; } }) };
    expect(await writeRemoteWorkspaceFile(host, 'x.png', new Uint8Array([1]))).toBe(false);
    expect(called).toBe(false);
  });

  it('writes nothing through a local file_write, and says false when the remote one fails', async () => {
    let called = false;
    const local = { getTool: () => ({ inputSchema: base64Schema, execute: async () => { called = true; return 'ok'; } }) };
    expect(await writeRemoteWorkspaceFile(local, 'x.png', new Uint8Array([1]))).toBe(false);
    expect(called).toBe(false);
    const failing = { getTool: () => ({ remote: true, inputSchema: base64Schema, execute: async () => { throw new Error('too large'); } }) };
    expect(await writeRemoteWorkspaceFile(failing, 'x.png', new Uint8Array([1]))).toBe(false);
    expect(await writeRemoteWorkspaceFile({}, 'x.png', new Uint8Array([1]))).toBe(false);
  });
});
