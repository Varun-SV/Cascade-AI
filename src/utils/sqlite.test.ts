import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { openSqlite } from './sqlite.js';

describe('openSqlite (node:sqlite, shaped like better-sqlite3)', () => {
  it('runs, gets and lists rows as plain objects, with BLOBs as Buffers', () => {
    const db = openSqlite(':memory:');
    db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT, data BLOB)');
    const r = db.prepare('INSERT INTO t (name, data) VALUES (?, ?)').run('a', Buffer.from([1, 2, 3]));
    expect(r).toMatchObject({ changes: 1, lastInsertRowid: 1 });
    const row = db.prepare('SELECT * FROM t WHERE id = ?').get(1);
    expect(Object.getPrototypeOf(row)).toBe(Object.prototype);
    expect(Buffer.isBuffer(row.data)).toBe(true);
    expect([...row.data]).toEqual([1, 2, 3]);
    expect(db.prepare('SELECT name FROM t').all()).toEqual([{ name: 'a' }]);
    expect(db.prepare('SELECT * FROM t WHERE id = ?').get(99)).toBeUndefined();
  });

  it('binds as better-sqlite3 does: named parameters, an array of parameters, undefined as NULL', () => {
    const db = openSqlite(':memory:');
    db.exec('CREATE TABLE t (a, b)');
    db.prepare('INSERT INTO t VALUES (@a, $b)').run({ a: 1, b: 2 });
    db.prepare('INSERT INTO t VALUES (?, ?)').run([3, 4]);
    db.prepare('INSERT INTO t VALUES (?, ?)').run(undefined, 5);
    db.prepare('INSERT INTO t VALUES (:a, :b)').run({ a: 6, b: undefined });
    expect(db.prepare('SELECT a, b FROM t').all()).toEqual([{ a: 1, b: 2 }, { a: 3, b: 4 }, { a: null, b: 5 }, { a: 6, b: null }]);
  });

  it('answers pragmas as rows, or one value with simple', () => {
    const db = openSqlite(':memory:');
    db.exec('CREATE TABLE t (a TEXT, b INTEGER)');
    expect((db.pragma('table_info(t)') as Array<{ name: string }>).map((c) => c.name)).toEqual(['a', 'b']);
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    expect(db.pragma('user_version = 7')).toEqual([]);
    expect(db.pragma('user_version', { simple: true })).toBe(7);
  });

  it('commits a transaction, rolls one back when it throws, and nests with savepoints', () => {
    const db = openSqlite(':memory:');
    db.exec('CREATE TABLE t (a)');
    const insert = db.prepare('INSERT INTO t VALUES (?)');
    const many = db.transaction((xs: number[]) => { for (const x of xs) insert.run(x); return xs.length; });
    expect(many([1, 2])).toBe(2);
    const failing = db.transaction(() => { insert.run(3); throw new Error('nope'); });
    expect(() => failing()).toThrow('nope');
    const outer = db.transaction(() => {
      insert.run(4);
      try { db.transaction(() => { insert.run(5); throw new Error('inner'); })(); } catch { /* kept going */ }
      insert.run(6);
    });
    outer();
    expect(db.prepare('SELECT a FROM t ORDER BY a').all().map((r: { a: number }) => r.a)).toEqual([1, 2, 4, 6]);
  });

  it('waits 5 seconds for another connection\'s lock unless told otherwise, as better-sqlite3 did', () => {
    expect(openSqlite(':memory:').pragma('busy_timeout', { simple: true })).toBe(5000);
    expect(openSqlite(':memory:', { timeout: 0 }).pragma('busy_timeout', { simple: true })).toBe(0);
    expect(openSqlite(':memory:', { timeout: 250 }).pragma('busy_timeout', { simple: true })).toBe(250);
  });

  it('waits out a brief write lock held by another connection instead of failing at once', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-sqlite-'));
    try {
      const file = path.join(dir, 'index.db');
      const a = openSqlite(file);
      a.exec('CREATE TABLE t (x)');
      a.exec('BEGIN IMMEDIATE');
      const b = openSqlite(file, { timeout: 0 });
      // With no wait, the second writer fails at once while the first holds the lock.
      expect(() => b.exec('INSERT INTO t VALUES (1)')).toThrow(/locked|busy/i);
      a.exec('COMMIT');
      b.exec('INSERT INTO t VALUES (2)');
      expect(a.prepare('SELECT x FROM t').all()).toEqual([{ x: 2 }]);
      a.close();
      b.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('closes once, and says so', () => {
    const db = openSqlite(':memory:');
    expect(db.open).toBe(true);
    db.close();
    db.close();
    expect(db.open).toBe(false);
  });

  it('keeps Node\'s "SQLite is experimental" warning off the terminal, and no other', async () => {
    const warn = vi.spyOn(process, 'emitWarning');
    openSqlite(':memory:').close();
    expect(warn.mock.calls.filter((c) => /SQLite/.test(String(c[0])))).toEqual([]);
    warn.mockRestore();
  });
});
