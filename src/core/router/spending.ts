// What was spent on this computer, by day, run and chat. A run knows only its own cost; the limit of a
// day, and that of a chat, count what came before it as well: in another window, folder or terminal.

import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { globalDir } from '../../config/project-state.js';
import { openSqlite, type SqliteDatabase } from '../../utils/sqlite.js';

export interface Besides { todayUsd: number; chatUsd?: number; ownEarlierUsd: number }

/** What a router needs of it. Its runs are told apart by a number of their own (`runGeneration`). */
export interface Spending {
  /** A call of a run was answered, and cost this. */
  add(run: number, usd: number, tokens: number): void;
  /** What was spent besides this run: today, and by its chat, where it is one's. And what of its own was before today. */
  besides(run: number): Besides;
}

export interface SpentDay { date: string; costUsd: number; tokens: number; runs: number }

/** The day it is here, as the person's clock has it: a limit of a day begins anew at their midnight. */
export function dayOf(at: Date): string {
  return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`;
}

export class SpendLog {
  private static readonly opened = new Map<string, SpendLog>();
  private readonly db: SqliteDatabase;

  /** The computer's own. Where it can't be kept on the disk, it lasts as long as the process. */
  static ofThisComputer(): SpendLog {
    const file = path.join(globalDir(), 'spending.db');
    const open = this.opened.get(file);
    if (open) return open;
    let log: SpendLog;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      log = new SpendLog(file);
    } catch (err) {
      console.warn(`What is spent can't be kept in ${file}, so a daily limit counts only what this process spends:`, err instanceof Error ? err.message : err);
      log = new SpendLog(':memory:');
    }
    this.opened.set(file, log);
    return log;
  }

  constructor(file: string) {
    this.db = openSqlite(file);
    // Several processes write to it: each waits for the other's few milliseconds.
    this.db.pragma('busy_timeout = 3000');
    if (file !== ':memory:') this.db.pragma('journal_mode = WAL');
    this.db.exec(`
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
    `);
  }

  /**
   * For one engine, which may do several runs. `chat`: whose they are. `chatBefore`: what that is known to
   * have cost by now, which counts the first time only, when none of it is in this log. Later it is a sum
   * that has some of the runs in here in it, and not those that failed.
   */
  for(chat?: string, chatBefore = 0): Spending {
    const own = randomUUID();
    const id = (run: number): string => `${own} ${run}`;
    /** What could not be written yet. */
    let owed: Array<[string, string, number, number]> = [];
    let known: Besides = { todayUsd: 0, ownEarlierUsd: 0, ...(chat === undefined ? {} : { chatUsd: chatBefore }) };
    if (chat !== undefined) {
      try { this.db.prepare('INSERT OR IGNORE INTO chats (chat, before_usd) VALUES (?, ?)').run(chat, chatBefore); } catch { /* as with what is owed */ }
    }
    return {
      add: (run, usd, tokens) => {
        owed.push([dayOf(new Date()), id(run), usd, tokens]);
        try {
          while (owed[0]) { this.write(...owed[0], chat); owed = owed.slice(1); }
        } catch { /* the disk is full, or another holds it: with the next one */ }
      },
      besides: (run) => {
        try {
          const sum = (where: string, ...of: string[]): number => (this.db.prepare(`SELECT COALESCE(SUM(usd), 0) AS usd FROM spent WHERE ${where}`).get(...of) as { usd: number }).usd;
          const [today, own] = [dayOf(new Date()), id(run)];
          const now: Besides = { todayUsd: sum('day = ? AND run <> ?', today, own), ownEarlierUsd: sum('run = ? AND day <> ?', own, today) };
          if (chat === undefined) return known = now;
          const before = this.db.prepare('SELECT before_usd AS usd FROM chats WHERE chat = ?').get(chat) as { usd: number } | undefined;
          return known = { ...now, chatUsd: (before?.usd ?? chatBefore) + sum('chat = ? AND run <> ?', chat, own) };
        } catch { return known; /* can't be read just now: as it was a call ago */ }
      },
    };
  }

  private write(day: string, run: string, usd: number, tokens: number, chat?: string): void {
    this.db.prepare(`
      INSERT INTO spent (day, run, chat, usd, tokens) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(day, run) DO UPDATE SET usd = usd + excluded.usd, tokens = tokens + excluded.tokens
    `).run(day, run, chat, usd, tokens);
  }

  /** The days from one on, those on which nothing was spent left out. */
  since(day: string): SpentDay[] {
    return this.db.prepare('SELECT day AS date, SUM(usd) AS costUsd, SUM(tokens) AS tokens, COUNT(*) AS runs FROM spent WHERE day >= ? GROUP BY day ORDER BY day').all(day) as SpentDay[];
  }

  /** The first day it knows of. What was before is not in it. */
  begun(): string | undefined {
    return (this.db.prepare('SELECT MIN(day) AS day FROM spent').get() as { day: string | null }).day ?? undefined;
  }

  close(): void { this.db.close(); }
}
