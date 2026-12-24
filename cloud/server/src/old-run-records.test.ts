import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describeOldRunRecords, oldRunRecords } from './old-run-records.js';

let dir: string;
const put = (rel: string, text = 'x') => {
  const at = path.join(dir, rel);
  fs.mkdirSync(path.dirname(at), { recursive: true });
  fs.writeFileSync(at, text);
};
const left = () => (fs.readdirSync(dir, { recursive: true, withFileTypes: true }))
  .filter((f) => !f.isDirectory()).map((f) => path.relative(dir, path.join(f.parentPath, f.name))).sort();

const KEPT = [
  'cloud.db', 'cloud.db-wal', 'downloads-manifest.json',
  'tenant-state/u1/config.json', 'tenant-state/u1/dead-models.json', 'tenant-state/u1/memory.db', 'tenant-state/u1/private/audit_log.db',
  'tenants/u1/files/a1', 'tenants/u1/uploads/pic.png', 'tenants/u1/uploads/inputs', 'tenants/u1/audit_log.db', 'tenants/u1/resume', 'tenants/u1/tmp-media/m1',
  'tenants/u2/.cascade/config.json', 'tenants/u2/.cascade/audit_log.db.txt',
].sort();
const OLD = [
  'tenant-state/u1/audit_log.db', 'tenant-state/u1/audit_log.db-wal', 'tenant-state/u1/audit_log.key',
  'tenant-state/u1/world_state.db', 'tenant-state/u1/world_state.db-shm', 'tenant-state/u1/world_state.key',
  'tenant-state/u1/resume/1.json', 'tenant-state/u1/resume/2.json.claimed',
  'tenants/u1/.cascade/inputs/r1/image-1.png', 'tenants/u2/.cascade/world_state.db', 'tenants/u2/.cascade/audit_log.db',
];

beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-old-records-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

describe('old run records', () => {
  it('are counted without a change, then deleted, and nothing else is', () => {
    for (const f of [...KEPT, ...OLD]) put(f);
    const counted = oldRunRecords(dir, { remove: false });
    expect(counted).toEqual({ files: { 'audit logs': 4, 'world states': 4, 'resume files': 2, 'picture copies': 1 }, bytes: OLD.length, users: 2, failed: 0 });
    expect(left()).toEqual([...KEPT, ...OLD].sort());

    expect(oldRunRecords(dir, { remove: true })).toEqual(counted);
    expect(left()).toEqual(KEPT);
    expect(oldRunRecords(dir, { remove: true }).users).toBe(0);
  });

  it('are never looked for through a link', () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-outside-'));
    try {
      fs.mkdirSync(path.join(outside, 'inputs'));
      for (const f of ['audit_log.db', 'inputs/mine.png']) fs.writeFileSync(path.join(outside, f), 'x');
      fs.mkdirSync(path.join(dir, 'tenants/u1'), { recursive: true });
      fs.mkdirSync(path.join(dir, 'tenants/u2/.cascade'), { recursive: true });
      fs.mkdirSync(path.join(dir, 'tenant-state'));
      fs.symlinkSync(outside, path.join(dir, 'tenants/u1/.cascade'));
      fs.symlinkSync(path.join(outside, 'inputs'), path.join(dir, 'tenants/u2/.cascade/inputs'));
      fs.symlinkSync(outside, path.join(dir, 'tenant-state/u3'));
      oldRunRecords(dir, { remove: true });
      expect(fs.readdirSync(outside).sort()).toEqual(['audit_log.db', 'inputs']);
      expect(fs.readdirSync(path.join(outside, 'inputs'))).toEqual(['mine.png']);
    } finally { fs.rmSync(outside, { recursive: true, force: true }); }
  });

  it('are not said to be gone from a folder that cannot be opened', () => {
    for (const user of ['u1', 'u2']) put(`tenant-state/${user}/audit_log.db`);
    const read = fs.readdirSync;
    const spy = vi.spyOn(fs, 'readdirSync').mockImplementation(((at: string, ...rest: never[]) => {
      if (at.endsWith('u1') || at.endsWith('tenants')) throw Object.assign(new Error('denied'), { code: 'EACCES' });
      return read(at, ...rest);
    }) as never);
    fs.mkdirSync(path.join(dir, 'tenants'));
    try {
      const r = oldRunRecords(dir, { remove: true });
      expect(r).toMatchObject({ files: { 'audit logs': 1 }, failed: 2 });
      expect(describeOldRunRecords(r, true)).toMatch(/; 2 could not be opened or deleted$/);
    } finally { spy.mockRestore(); }
  });

  it('are nothing on a new server, and the log line names no one', () => {
    expect(oldRunRecords(path.join(dir, 'none'), { remove: true }).users).toBe(0);
    put('tenant-state/someone/audit_log.db');
    expect(describeOldRunRecords(oldRunRecords(dir, { remove: false }), false))
      .toBe('[storage] old run records found: 1 audit logs, 0 world states, 0 resume files, 0 picture copies (1 KB, 1 account(s))');
  });
});
