// ─────────────────────────────────────────────
//  Cascade Cloud Server — Scheduled tasks
// ─────────────────────────────────────────────
//
// A message Cascade sends itself on a schedule, with the answers kept in one chat. It runs here
// with nobody watching, which decides what it may use: the model keys the person chose to keep
// on the server (their browser's are out of reach), no browser or computer of theirs, and their
// connectors only when they said so for this task, since nobody is there to see what it does.

import { randomUUID } from 'node:crypto';
import type { Database } from 'better-sqlite3';
import type { Express, Response } from 'express';
import { z } from 'zod';
import type { ProviderConfig } from '#cascade-ai';
import type { CloudEnv } from './env.js';
import type { CloudStore } from './db.js';
import { providerKeysEnabled, readSavedProviders } from './app-access.js';
import { sessionMiddleware, type AuthedRequest } from './auth/session.js';
import { RunSlotsTaken } from './entitlements.js';
import { HttpRunSink, providerPolicy } from './openai-compat.js';
import { parseChatRunPayload, runChatTurn } from './runs.js';
import { ScheduleRuleSchema, isTimeZone, nextRun, type ScheduleRule } from './schedule-time.js';

export const MAX_SCHEDULES_PER_USER = 20;
/** One that keeps failing is paused: nobody may be looking, and each try can cost money. */
export const FAILURES_BEFORE_PAUSE = 3;
/** Across every account, so that a common hour (9:00) does not start them all at once. */
const AT_ONCE = 4;
const LOOK_EVERY_MS = 20_000;
/** With all of the person's run slots taken, it waits for one: this long at a time, up to this often. */
const WAIT_MS = 2 * 60_000;
const MAX_WAITS = 30;

const InputSchema = z.object({
  name: z.string().trim().min(1, 'Give the task a name.').max(80, 'Names can be up to 80 characters.'),
  prompt: z.string().trim().min(1, 'Say what the task should do.').max(20_000, 'That is too long for a scheduled task.'),
  rule: ScheduleRuleSchema,
  timeZone: z.string().max(64).refine(isTimeZone, 'That time zone is not known here.'),
  webSearch: z.boolean().default(true),
  connectors: z.boolean().default(false),
  enabled: z.boolean().default(true),
});
export type ScheduleInput = z.infer<typeof InputSchema>;

export type ScheduleStatus = 'running' | 'done' | 'failed';

export interface Schedule extends ScheduleInput {
  id: string;
  userId: string;
  /** Where the answers are; null until the first, or once that chat was deleted. */
  conversationId: string | null;
  nextAt: number;
  lastAt: number | null;
  lastStatus: ScheduleStatus | null;
  lastError: string | null;
}

interface Row {
  id: string; user_id: string; name: string; prompt: string; rule: string; time_zone: string;
  web_search: number; connectors: number; enabled: number; conversation_id: string | null;
  next_at: number; last_at: number | null; last_status: ScheduleStatus | null; last_error: string | null;
  failures: number; tries: number;
}

const toSchedule = (r: Row): Schedule => ({
  id: r.id, userId: r.user_id, name: r.name, prompt: r.prompt, rule: JSON.parse(r.rule) as ScheduleRule, timeZone: r.time_zone,
  webSearch: r.web_search === 1, connectors: r.connectors === 1, enabled: r.enabled === 1, conversationId: r.conversation_id,
  nextAt: r.next_at, lastAt: r.last_at, lastStatus: r.last_status, lastError: r.last_error,
});

export class ScheduleStore {
  constructor(private readonly db: Database) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS schedules (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        prompt TEXT NOT NULL,
        rule TEXT NOT NULL,
        time_zone TEXT NOT NULL,
        web_search INTEGER NOT NULL,
        connectors INTEGER NOT NULL,
        enabled INTEGER NOT NULL,
        conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
        next_at INTEGER NOT NULL,
        last_at INTEGER,
        last_status TEXT,
        last_error TEXT,
        -- In a row: failed runs, and starts of the run going on now.
        failures INTEGER NOT NULL DEFAULT 0,
        tries INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS idx_schedules_user ON schedules(user_id);
      CREATE INDEX IF NOT EXISTS idx_schedules_due ON schedules(next_at) WHERE enabled = 1;
    `);
  }

  list(userId: string): Schedule[] {
    return (this.db.prepare('SELECT * FROM schedules WHERE user_id = ? ORDER BY fold_case(name), rowid').all(userId) as Row[]).map(toSchedule);
  }

  get(id: string, userId: string): Schedule | null {
    const row = this.db.prepare('SELECT * FROM schedules WHERE id = ? AND user_id = ?').get(id, userId) as Row | undefined;
    return row ? toSchedule(row) : null;
  }

  /** Null when the user has as many as they may. */
  create(userId: string, s: ScheduleInput, now = Date.now()): Schedule | null {
    const id = randomUUID();
    const made = this.db.prepare(
      `INSERT INTO schedules (id, user_id, name, prompt, rule, time_zone, web_search, connectors, enabled, next_at)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM schedules WHERE user_id = ?) < ?`,
    ).run(id, userId, s.name, s.prompt, JSON.stringify(s.rule), s.timeZone, Number(s.webSearch), Number(s.connectors), Number(s.enabled),
      nextRun(s.rule, s.timeZone, now), userId, MAX_SCHEDULES_PER_USER);
    return made.changes ? this.get(id, userId) : null;
  }

  update(id: string, userId: string, s: ScheduleInput, now = Date.now()): Schedule | null {
    this.db.prepare(
      `UPDATE schedules SET name = ?, prompt = ?, rule = ?, time_zone = ?, web_search = ?, connectors = ?, enabled = ?, next_at = ?, failures = 0
       WHERE id = ? AND user_id = ?`,
    ).run(s.name, s.prompt, JSON.stringify(s.rule), s.timeZone, Number(s.webSearch), Number(s.connectors), Number(s.enabled),
      nextRun(s.rule, s.timeZone, now), id, userId);
    return this.get(id, userId);
  }

  delete(id: string, userId: string): boolean {
    return this.db.prepare('DELETE FROM schedules WHERE id = ? AND user_id = ?').run(id, userId).changes > 0;
  }

  due(now: number, limit: number): Schedule[] {
    return (this.db.prepare(
      `SELECT * FROM schedules WHERE enabled = 1 AND next_at <= ? AND last_status IS NOT 'running' ORDER BY next_at LIMIT ?`,
    ).all(now, limit) as Row[]).map(toSchedule);
  }

  /**
   * Takes a task to run it; false when it is running already. Its next time is set now, not
   * when it is done: a server that was off over several of its times runs it once, not once each.
   */
  begin(s: Schedule, now: number): boolean {
    return this.db.prepare(
      `UPDATE schedules SET last_status = 'running', last_at = ?, last_error = NULL, next_at = ?, tries = tries + 1
       WHERE id = ? AND last_status IS NOT 'running'`,
    ).run(now, nextRun(s.rule, s.timeZone, now), s.id).changes > 0;
  }

  /** Lets go of a task that could not start yet; it is due again then. */
  putOff(id: string, before: Schedule, until: number): void {
    this.db.prepare('UPDATE schedules SET last_status = ?, last_at = ?, last_error = ?, next_at = ?, tries = 0 WHERE id = ?')
      .run(before.lastStatus, before.lastAt, before.lastError, until, id);
  }

  setConversation(id: string, conversationId: string): void {
    this.db.prepare('UPDATE schedules SET conversation_id = ? WHERE id = ?').run(conversationId, id);
  }

  /** True when this failure was one too many and the task is paused now. */
  finish(id: string, error: string | null): boolean {
    this.db.prepare(
      `UPDATE schedules SET last_status = ?, last_error = ?, tries = 0, failures = CASE WHEN ? IS NULL THEN 0 ELSE failures + 1 END WHERE id = ?`,
    ).run(error === null ? 'done' : 'failed', error, error, id);
    return this.db.prepare('UPDATE schedules SET enabled = 0 WHERE id = ? AND enabled = 1 AND failures >= ?').run(id, FAILURES_BEFORE_PAUSE).changes > 0;
  }

  /**
   * After a restart: what was running then is not any more. It is due again at once, the first
   * time; one that a restart cut short twice may be what caused it.
   */
  recover(now: number): void {
    this.db.prepare(`UPDATE schedules SET last_status = NULL, next_at = ? WHERE last_status = 'running' AND tries < 2`).run(now);
    this.db.prepare(`UPDATE schedules SET last_status = 'failed', last_error = 'The server restarted while this ran.', tries = 0 WHERE last_status = 'running'`).run();
  }
}

export interface ScheduleOutcome { schedule: Schedule; conversationId: string | null; error: string | null; paused: boolean }

/** Which keys a scheduled run would use, for the page to say and offer. */
export type ScheduleKeys = 'server' | 'saved' | 'none' | 'unavailable';

export function scheduleKeys(env: CloudEnv, store: CloudStore, userId: string): { kind: ScheduleKeys; providers: ProviderConfig[] | null } {
  const saved = readSavedProviders(userId, env, store);
  if (saved) return { kind: 'saved', providers: saved };
  const policy = providerPolicy(env, store);
  if (policy.mode === 'env') return { kind: 'server', providers: policy.providers };
  return { kind: providerKeysEnabled(env) ? 'none' : 'unavailable', providers: null };
}

const NO_KEYS = 'No model keys are kept on the server for your scheduled tasks. Save them under Scheduled tasks, then turn this one on again.';

/** What the run is told beside the task itself. */
function setting(s: Schedule, now: number): string {
  const at = new Intl.DateTimeFormat('en-GB', { timeZone: s.timeZone, dateStyle: 'full', timeStyle: 'short' }).format(now);
  return `This is the user's scheduled task "${s.name}", started by its schedule. It is now ${at} (${s.timeZone}). `
    + 'Nobody is there to answer a question: do the task with what you have, and answer with its result. '
    + 'Earlier messages in this chat are from its earlier runs.';
}

export class ScheduleRunner {
  private timer: ReturnType<typeof setInterval> | undefined;
  private readonly running = new Map<string, Promise<void>>();
  private readonly waits = new Map<string, number>();
  private stopped = false;

  constructor(
    private readonly env: CloudEnv,
    private readonly store: CloudStore,
    private readonly onDone: (outcome: ScheduleOutcome) => void,
  ) {}

  start(): void {
    this.store.schedules.recover(Date.now());
    this.look();
    this.timer = setInterval(() => this.look(), LOOK_EVERY_MS);
    this.timer.unref();
  }

  /** Starts nothing more. What is running is started again by the next server (recover). */
  stop(): void {
    this.stopped = true;
    clearInterval(this.timer);
  }

  look(now = Date.now()): void {
    if (this.stopped) return;
    try {
      for (const s of this.store.schedules.due(now, Math.max(0, AT_ONCE - this.running.size))) this.run(s, now);
    } catch (e) {
      console.error('[schedules] could not look for due tasks:', e instanceof Error ? e.message : e);
    }
  }

  /** Runs one now, on schedule or because its owner asked. False when it is running already. */
  run(s: Schedule, now = Date.now()): boolean {
    if (!this.store.schedules.begin(s, now)) return false;
    const done = this.execute(s, now).catch((e: unknown) => {
      // Only a database that was closed under it gets here.
      if (!this.stopped) console.error('[schedules] a task could not be finished:', e instanceof Error ? e.message : e);
    }).finally(() => { this.running.delete(s.id); this.look(); });
    this.running.set(s.id, done);
    return true;
  }

  /** For the tests: everything going on now is done. */
  async settled(): Promise<void> {
    while (this.running.size) await Promise.all(this.running.values());
  }

  private async execute(s: Schedule, now: number): Promise<void> {
    let conversationId = s.conversationId;
    let error: string | null = null;
    try {
      const { providers } = scheduleKeys(this.env, this.store, s.userId);
      if (!providers) throw new Error(NO_KEYS);
      const fresh = conversationId === null;
      const sink = new ConversationSink((id) => {
        conversationId = id;
        this.store.schedules.setConversation(s.id, id);
        if (fresh) this.store.renameConversation(id, s.userId, s.name);
      });
      const payload = parseChatRunPayload({
        prompt: s.prompt, providers, systemPrompt: setting(s, now), webSearch: s.webSearch, ...(conversationId ? { conversationId } : {}),
      });
      await runChatTurn(payload, { env: this.env, store: this.store, userId: s.userId, socket: sink, interactive: false, connectors: s.connectors });
    } catch (e) {
      if (this.stopped) return;
      const waited = this.waits.get(s.id) ?? 0;
      if (e instanceof RunSlotsTaken && s.enabled && waited < MAX_WAITS) {
        this.waits.set(s.id, waited + 1);
        this.store.schedules.putOff(s.id, s, now + WAIT_MS);
        return;
      }
      error = e instanceof Error ? e.message : String(e);
    }
    this.waits.delete(s.id);
    if (this.stopped) return;
    const paused = this.store.schedules.finish(s.id, error);
    if (conversationId) this.store.setUnseen(conversationId, error === null ? true : 'failed');
    this.onDone({ schedule: s, conversationId, error, paused });
  }
}

/** Learns the run's chat as soon as it has one, so that a failure can still be found there. */
class ConversationSink extends HttpRunSink {
  constructor(private readonly onConversation: (id: string) => void) { super(() => {}); }
  override emit(event: string, payload: unknown): unknown {
    if (event === 'run:conversation') this.onConversation((payload as { conversationId: string }).conversationId);
    return super.emit(event, payload);
  }
}

export function registerScheduleRoutes(app: Express, env: CloudEnv, store: CloudStore, runner: ScheduleRunner | undefined): void {
  const auth = sessionMiddleware(env.SESSION_SECRET);
  const gone = (res: Response) => { res.status(404).json({ error: 'That task is not there any more.' }); };
  const view = ({ userId: _, ...s }: Schedule) => s;
  const parse = (body: unknown, res: Response): ScheduleInput | null => {
    const parsed = InputSchema.safeParse(body);
    if (parsed.success) return parsed.data;
    const issue = parsed.error.issues[0];
    res.status(400).json({ error: issue?.path[0] === 'rule' ? 'Choose when the task runs.' : issue?.message ?? 'That task is not complete.' });
    return null;
  };

  app.get('/api/schedules', auth, (req: AuthedRequest, res: Response) => {
    const userId = req.session!.userId;
    res.json({ schedules: store.schedules.list(userId).map(view), keys: scheduleKeys(env, store, userId).kind, limit: MAX_SCHEDULES_PER_USER });
  });

  app.post('/api/schedules', auth, (req: AuthedRequest, res: Response) => {
    const input = parse(req.body, res);
    if (!input) return;
    const schedule = store.schedules.create(req.session!.userId, input);
    if (!schedule) { res.status(409).json({ error: `You have ${MAX_SCHEDULES_PER_USER} scheduled tasks already. Delete one you no longer need first.` }); return; }
    res.status(201).json({ schedule: view(schedule) });
  });

  app.put('/api/schedules/:id', auth, (req: AuthedRequest, res: Response) => {
    const input = parse(req.body, res);
    if (!input) return;
    const schedule = store.schedules.update(String(req.params['id']), req.session!.userId, input);
    if (!schedule) { gone(res); return; }
    res.json({ schedule: view(schedule) });
  });

  app.delete('/api/schedules/:id', auth, (req: AuthedRequest, res: Response) => {
    if (!store.schedules.delete(String(req.params['id']), req.session!.userId)) { gone(res); return; }
    res.json({ ok: true });
  });

  app.post('/api/schedules/:id/run', auth, (req: AuthedRequest, res: Response) => {
    const userId = req.session!.userId;
    const schedule = store.schedules.get(String(req.params['id']), userId);
    if (!schedule) { gone(res); return; }
    if (!runner) { res.status(503).json({ error: 'Scheduled tasks do not run on this server.' }); return; }
    if (!scheduleKeys(env, store, userId).providers) { res.status(409).json({ error: NO_KEYS }); return; }
    if (!runner.run(schedule)) { res.status(409).json({ error: 'It is running already.' }); return; }
    res.status(202).json({ schedule: view(store.schedules.get(schedule.id, userId)!) });
  });
}
