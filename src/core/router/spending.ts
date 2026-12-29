// What was spent on this computer, by day, run and chat. A run knows only its own cost; the limit of a
// day, and that of a chat, count what came before it as well: in another window, folder or terminal.

import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { globalDir } from '../../config/project-state.js';
import { openSqlite, type SqliteDatabase } from '../../utils/sqlite.js';

/** Besides a run. `held`: set aside for calls under way, which are not in what was spent yet. */
export interface Besides {
  todayUsd: number;
  heldTodayUsd: number;
  /** By its chat, where it is one's. */
  chatUsd?: number;
  heldChatUsd?: number;
  /** What this run itself spent before today. */
  ownEarlierUsd: number;
}

/**
 * What a router needs of it. Its runs are told apart by a number of their own (`runGeneration`).
 * `besides` and `admit` throw SpendingUnknownError where the log can't be read, or is not complete.
 */
export interface Spending {
  /** A call of a run was answered, and cost this. */
  add(run: number, usd: number, tokens: number): void;
  besides(run: number): Besides;
  /**
   * Before a call that costs something. `check` looks at what is left, throws where that is not enough, and
   * says what the call will take. Nobody on this computer spends or sets aside anything in between. What it
   * said is set aside until the call is over, and the answer returned here is called.
   */
  admit(run: number, check: () => number): () => void;
}

export interface SpentDay { date: string; costUsd: number; tokens: number; runs: number }

export class SpendingUnknownError extends Error {
  constructor(file: string, cause: unknown) {
    super(`What was spent on this computer can’t be told just now (${file}: ${cause instanceof Error ? cause.message : String(cause)}).`);
    this.name = 'SpendingUnknownError';
  }
}

/** The day it is here, as the person's clock has it: a limit of a day begins anew at their midnight. */
export function dayOf(at: Date): string {
  return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`;
}

/** What is set aside for a call is free again after this, should its process be gone. While the call goes on, however long, it is renewed. */
const HELD_MS = 5 * 60_000;
const RENEWED_EVERY_MS = 60_000;

interface Row { day: string; run: string; chat?: string; usd: number; tokens: number }

export class SpendLog {
  private static readonly logs = new Map<string, SpendLog>();
  private db: SqliteDatabase | undefined;
  private closed = false;
  /** What could not be written yet, by whichever run of this process. */
  private readonly owed = new Map<string, Row>();
  /** What was set aside for calls that are over, and whose cost is not all written: until it is, the others go by this. */
  private readonly late = new Set<string>();

  /** The computer's own. One for the process, so that what one run could not write is known to the next. */
  static ofThisComputer(): SpendLog {
    const file = path.join(globalDir(), 'spending.db');
    let log = this.logs.get(file);
    if (!log) this.logs.set(file, log = new SpendLog(file));
    return log;
  }

  constructor(private readonly file: string) {}

  /** Opened when it is first needed, and tried again each time where that failed. */
  private open(): SqliteDatabase {
    if (this.closed) throw new Error('closed');
    if (this.db) return this.db;
    if (this.file !== ':memory:') fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const db = openSqlite(this.file);
    try {
      // Several processes write to it: each waits for the other's few milliseconds.
      db.pragma('busy_timeout = 3000');
      if (this.file !== ':memory:') db.pragma('journal_mode = WAL');
      db.exec(`
        CREATE TABLE IF NOT EXISTS spent (
          day TEXT NOT NULL,
          run TEXT NOT NULL,
          chat TEXT,
          usd REAL NOT NULL,
          tokens INTEGER NOT NULL,
          PRIMARY KEY (day, run)
        );
        CREATE INDEX IF NOT EXISTS spent_by_chat ON spent(chat);
        -- What a chat had spent when this log first heard of it.
        CREATE TABLE IF NOT EXISTS chats (chat TEXT PRIMARY KEY, before_usd REAL NOT NULL);
        -- Set aside for calls under way.
        CREATE TABLE IF NOT EXISTS held (id TEXT PRIMARY KEY, run TEXT NOT NULL, chat TEXT, usd REAL NOT NULL, until INTEGER NOT NULL);
      `);
    } catch (err) { db.close(); throw err; }
    return this.db = db;
  }

  /** The log with all in it that this process knows of. Throws where there is something it can't write. */
  private complete(): SqliteDatabase {
    const db = this.open();
    if (!this.owed.size && !this.late.size) return db;
    // In one step for whoever else reads it: what was set aside goes as the cost comes.
    db.transaction(() => {
      for (const row of this.owed.values()) {
        db.prepare(`
          INSERT INTO spent (day, run, chat, usd, tokens) VALUES (?, ?, ?, ?, ?)
          ON CONFLICT(day, run) DO UPDATE SET usd = usd + excluded.usd, tokens = tokens + excluded.tokens
        `).run(row.day, row.run, row.chat, row.usd, row.tokens);
      }
      for (const id of this.late) db.prepare('DELETE FROM held WHERE id = ?').run(id);
    })();
    this.owed.clear();
    this.late.clear();
    return db;
  }

  /**
   * For one engine, which may do several runs. `chat`: whose they are. `chatBefore`: what that is known to
   * have cost by now, which counts the first time only, when none of it is in this log. Later it is a sum
   * that has some of the runs in here in it, and not those that failed.
   */
  for(chat?: string, chatBefore = 0): Spending {
    const own = randomUUID();
    const id = (run: number): string => `${own} ${run}`;
    let told = chat === undefined;
    const ready = (): SqliteDatabase => {
      const db = this.complete();
      if (!told) db.prepare('INSERT OR IGNORE INTO chats (chat, before_usd) VALUES (?, ?)').run(chat, chatBefore);
      told = true;
      return db;
    };
    const known = <T>(read: () => T): T => { try { return read(); } catch (err) { throw new SpendingUnknownError(this.file, err); } };
    // From the start, before any of its own is in the log. Where that can't be, it is tried again before each use.
    try { ready(); } catch { /* said when it matters */ }
    return {
      add: (run, usd, tokens) => {
        const row: Row = { day: dayOf(new Date()), run: id(run), chat, usd, tokens };
        const before = this.owed.get(`${row.day} ${row.run}`);
        this.owed.set(`${row.day} ${row.run}`, before ? { ...row, usd: row.usd + before.usd, tokens: row.tokens + before.tokens } : row);
        try { ready(); } catch { /* it stays owed, and is told of by `besides` and `admit` */ }
      },
      besides: (run) => known(() => {
        const db = ready();
        const sum = (table: 'spent' | 'held', where: string, ...of: Array<string | number>): number => (db.prepare(`SELECT COALESCE(SUM(usd), 0) AS usd FROM ${table} WHERE ${where}`).get(...of) as { usd: number }).usd;
        const [today, me, now] = [dayOf(new Date()), id(run), Date.now()];
        const all: Besides = { todayUsd: sum('spent', 'day = ? AND run <> ?', today, me), heldTodayUsd: sum('held', 'run <> ? AND until > ?', me, now), ownEarlierUsd: sum('spent', 'run = ? AND day <> ?', me, today) };
        if (chat === undefined) return all;
        const { before } = db.prepare('SELECT before_usd AS before FROM chats WHERE chat = ?').get(chat) as { before: number };
        return { ...all, chatUsd: before + sum('spent', 'chat = ? AND run <> ?', chat, me), heldChatUsd: sum('held', 'chat = ? AND run <> ? AND until > ?', chat, me, now) };
      }),
      admit: (run, check) => {
        const db = known(ready);
        // The others wait here, in every process, until this is decided.
        known(() => db.exec('BEGIN IMMEDIATE'));
        const key = randomUUID();
        let usd = 0;
        const hold = (): void => { db.prepare('INSERT OR REPLACE INTO held (id, run, chat, usd, until) VALUES (?, ?, ?, ?, ?)').run(key, id(run), chat, usd, Date.now() + HELD_MS); };
        try {
          usd = check();
          known(() => {
            db.prepare('DELETE FROM held WHERE until <= ?').run(Date.now());
            hold();
            db.exec('COMMIT');
          });
        } catch (err) {
          try { db.exec('ROLLBACK'); } catch { /* nothing was begun */ }
          throw err;
        }
        let over = false;
        const renewing = setInterval(() => {
          try {
            if (over) this.complete();
            if (over && !this.late.has(key)) clearInterval(renewing); else hold();
          } catch { /* with the next one */ }
        }, RENEWED_EVERY_MS);
        renewing.unref();
        return () => {
          if (over) return;
          over = true;
          this.late.add(key);
          try { this.complete(); clearInterval(renewing); } catch { /* tried again with each renewal, and by whoever needs the log next */ }
        };
      },
    };
  }

  /** The days from one on, those on which nothing was done left out. For a chart: empty where it can't be read. */
  since(day: string): SpentDay[] {
    try {
      return this.complete().prepare('SELECT day AS date, SUM(usd) AS costUsd, SUM(tokens) AS tokens, COUNT(*) AS runs FROM spent WHERE day >= ? GROUP BY day ORDER BY day').all(day) as SpentDay[];
    } catch { return []; }
  }

  /** The first day it knows of. What was before is not in it. */
  begun(): string | undefined {
    try {
      return (this.complete().prepare('SELECT MIN(day) AS day FROM spent').get() as { day: string | null }).day ?? undefined;
    } catch { return undefined; }
  }

  close(): void { this.closed = true; this.db?.close(); this.db = undefined; }
}
