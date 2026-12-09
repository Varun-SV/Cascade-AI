// SQLite through Node's own `node:sqlite`, with the part of better-sqlite3's API Cascade
// uses: prepare / run / get / all, exec, pragma, transaction, close.
//
// better-sqlite3 is a native module: each Electron major needs its own build, and its
// prebuilt binaries stopped at Electron 42, which held the desktop app on Electron 41
// after that line's security support ended. `node:sqlite` ships inside Node (22.5+, so
// every Node this package supports) and inside Electron, with nothing to build.
//
// Kept as better-sqlite3 behaves where code relies on it: rows are plain objects, BLOBs
// come back as Buffers, `undefined` binds as NULL, an array of parameters is spread,
// foreign keys are on (as better-sqlite3 builds them), and nested transactions use
// savepoints.

type SqlValue = null | number | bigint | string | Uint8Array;
type Param = SqlValue | undefined | Record<string, SqlValue | undefined>;

export interface SqliteRunResult { changes: number; lastInsertRowid: number | bigint }

export interface SqliteStatement {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  run(...params: any[]): SqliteRunResult;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  get(...params: any[]): any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  all(...params: any[]): any[];
}

export interface SqliteDatabase {
  prepare(sql: string): SqliteStatement;
  exec(sql: string): void;
  /** `PRAGMA <source>`: its rows, or with `simple` the first column of the first row. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  pragma(source: string, options?: { simple?: boolean }): any;
  /** `fn` wrapped so a call runs in one transaction (a savepoint when nested), rolled back if it throws. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  transaction<F extends (...args: any[]) => any>(fn: F): F;
  close(): void;
  readonly open: boolean;
}

/**
 * What a store that is handed its database uses of it: better-sqlite3's Database fits as
 * well as openSqlite's (the hosted server passes its own better-sqlite3 one).
 */
export interface SqliteHandle {
  prepare(sql: string): SqliteStatement;
  exec(sql: string): unknown;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  transaction(fn: (...args: any[]) => any): (...args: any[]) => any;
}

interface NodeStatement {
  run(...p: unknown[]): { changes: number | bigint; lastInsertRowid: number | bigint };
  get(...p: unknown[]): Record<string, unknown> | undefined;
  all(...p: unknown[]): Array<Record<string, unknown>>;
}
interface NodeDatabase { prepare(sql: string): NodeStatement; exec(sql: string): void; close(): void }
type NodeSqlite = { DatabaseSync: new (path: string, options?: Record<string, unknown>) => NodeDatabase };

let sqliteModule: NodeSqlite | undefined;

/**
 * `node:sqlite`, loaded once. Node 22 and 24 print "SQLite is an experimental feature" when
 * it loads; that one warning is kept off a CLI user's terminal, and every other warning
 * passes through as before.
 */
function nodeSqlite(): NodeSqlite {
  if (sqliteModule) return sqliteModule;
  const original = process.emitWarning;
  process.emitWarning = function (this: unknown, warning: string | Error, ...rest: unknown[]) {
    const text = typeof warning === 'string' ? warning : warning?.message;
    const type = typeof rest[0] === 'string' ? rest[0] : (rest[0] as { type?: string } | undefined)?.type ?? (warning as Error)?.name;
    if (type === 'ExperimentalWarning' && /SQLite/i.test(String(text))) return;
    return (original as (...a: unknown[]) => void).call(process, warning, ...rest);
  } as typeof process.emitWarning;
  try {
    // A built-in, in ESM and CommonJS builds alike (no import.meta, no bundler-visible require).
    sqliteModule = (process as unknown as { getBuiltinModule(id: string): unknown }).getBuiltinModule('node:sqlite') as NodeSqlite;
  } finally {
    process.emitWarning = original;
  }
  return sqliteModule;
}

/** A value as better-sqlite3 would bind it: `undefined` is NULL. */
const bindable = (v: unknown): unknown => (v === undefined ? null : v);

function bindArgs(params: unknown[]): unknown[] {
  // better-sqlite3 takes the anonymous parameters as one array, too.
  const flat = params.length === 1 && Array.isArray(params[0]) ? (params[0] as unknown[]) : params;
  return flat.map((p) => {
    if (p && typeof p === 'object' && !(p instanceof Uint8Array) && !Array.isArray(p)) {
      const named: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(p as Record<string, unknown>)) named[k] = bindable(v);
      return named;
    }
    return bindable(p);
  });
}

/** A row as better-sqlite3 returns it: a plain object, with BLOBs as Buffers. */
function plainRow(row: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!row) return row;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    out[k] = v instanceof Uint8Array && !Buffer.isBuffer(v) ? Buffer.from(v.buffer, v.byteOffset, v.byteLength) : v;
  }
  return out;
}

class Statement implements SqliteStatement {
  constructor(private readonly stmt: NodeStatement) {}
  run(...params: Param[]): SqliteRunResult {
    const r = this.stmt.run(...bindArgs(params));
    return { changes: Number(r.changes), lastInsertRowid: r.lastInsertRowid };
  }
  get(...params: Param[]): Record<string, unknown> | undefined { return plainRow(this.stmt.get(...bindArgs(params))); }
  all(...params: Param[]): Array<Record<string, unknown>> {
    return this.stmt.all(...bindArgs(params)).map((r) => plainRow(r)!);
  }
}

class Database implements SqliteDatabase {
  private depth = 0;
  private savepoints = 0;
  private isOpen = true;

  constructor(private readonly db: NodeDatabase) {}

  get open(): boolean { return this.isOpen; }

  prepare(sql: string): SqliteStatement { return new Statement(this.db.prepare(sql)); }

  exec(sql: string): void { this.db.exec(sql); }

  pragma(source: string, options: { simple?: boolean } = {}): unknown {
    const rows = this.db.prepare(`PRAGMA ${source}`).all().map((r) => plainRow(r)!);
    if (!options.simple) return rows;
    const first = rows[0];
    return first ? Object.values(first)[0] : undefined;
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  transaction<F extends (...args: any[]) => any>(fn: F): F {
    const db = this;
    return function (this: unknown, ...args: Parameters<F>): ReturnType<F> {
      const nested = db.depth > 0;
      const name = `cascade_sp_${++db.savepoints}`;
      db.db.exec(nested ? `SAVEPOINT ${name}` : 'BEGIN');
      db.depth++;
      try {
        const result = fn.apply(this, args) as ReturnType<F>;
        db.db.exec(nested ? `RELEASE ${name}` : 'COMMIT');
        return result;
      } catch (err) {
        try { db.db.exec(nested ? `ROLLBACK TO ${name}; RELEASE ${name}` : 'ROLLBACK'); } catch { /* already rolled back */ }
        throw err;
      } finally {
        db.depth--;
      }
    } as F;
  }

  close(): void {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.db.close();
  }
}

/** better-sqlite3's busy timeout, kept: how long a write waits for another connection's lock. */
export const DEFAULT_BUSY_TIMEOUT_MS = 5_000;

/**
 * Opens (creating when missing) the database at `path`, or an in-memory one for ':memory:'.
 * `timeout` is how long, in ms, a write waits for another connection's lock (busy timeout):
 * 5 seconds unless given, as better-sqlite3 waited. Node's own default is 0, which made a
 * brief overlap (`cascade index` while a run has the same workspace index open) fail at once.
 */
export function openSqlite(path: string, options: { timeout?: number; readonly?: boolean } = {}): SqliteDatabase {
  const { DatabaseSync } = nodeSqlite();
  const db = new DatabaseSync(path, {
    ...(options.readonly ? { readOnly: true } : {}),
    timeout: options.timeout ?? DEFAULT_BUSY_TIMEOUT_MS,
  });
  return new Database(db);
}
