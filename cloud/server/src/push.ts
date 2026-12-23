// ─────────────────────────────────────────────
//  Cascade Cloud Server — Notifications (Web Push)
// ─────────────────────────────────────────────
//
// Tells a person's browsers that a run is done, also when Cascade is not open there. A browser
// is registered by the person turning notifications on in it. What is sent is encrypted for that
// one browser: its push service (Google's, Mozilla's, Apple's, Microsoft's) carries it unread.

import fs from 'node:fs';
import path from 'node:path';
import type { Database } from 'better-sqlite3';
import type { Express, Response } from 'express';
import * as webpush from 'web-push';
import { z } from 'zod';
import type { CloudEnv } from './env.js';
import type { CloudStore } from './db.js';
import { sessionMiddleware, type AuthedRequest } from './auth/session.js';

export const MAX_BROWSERS_PER_USER = 20;

export interface PushMessage {
  title: string;
  body: string;
  conversationId?: string | undefined;
  /** Shown even to someone looking at Cascade: the one that says they work. */
  always?: boolean;
}

/**
 * Where browsers' push services are. The address comes from the browser, that is, from whoever
 * calls the API, and this server then sends requests to it: only to these.
 */
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /\.push\.apple\.com$/, /\.notify\.windows\.com$/];

export function isPushService(endpoint: string): boolean {
  let url: URL;
  try { url = new URL(endpoint); } catch { return false; }
  return url.protocol === 'https:' && url.port === '' && !url.username && !url.password && PUSH_HOSTS.some((h) => h.test(url.hostname));
}

const SubscriptionSchema = z.object({
  endpoint: z.string().max(2_000).refine(isPushService),
  keys: z.object({ p256dh: z.string().regex(/^[\w-]{80,100}={0,2}$/), auth: z.string().regex(/^[\w-]{16,32}={0,2}$/) }),
});
export type PushSubscription = z.infer<typeof SubscriptionSchema>;

export class PushStore {
  constructor(private readonly db: Database) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS push_subscriptions (
        endpoint TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        p256dh TEXT NOT NULL,
        auth TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_push_user ON push_subscriptions(user_id);
    `);
  }

  /** A browser signed in to another account now is that account's. The oldest go past the limit. */
  add(userId: string, s: PushSubscription, now = Date.now()): void {
    this.db.prepare(
      `INSERT INTO push_subscriptions (endpoint, user_id, p256dh, auth, created_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, created_at = excluded.created_at`,
    ).run(s.endpoint, userId, s.keys.p256dh, s.keys.auth, now);
    this.db.prepare(
      `DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint NOT IN
       (SELECT endpoint FROM push_subscriptions WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?)`,
    ).run(userId, userId, MAX_BROWSERS_PER_USER);
  }

  list(userId: string): PushSubscription[] {
    const rows = this.db.prepare('SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ?').all(userId) as Array<{ endpoint: string; p256dh: string; auth: string }>;
    return rows.map((r) => ({ endpoint: r.endpoint, keys: { p256dh: r.p256dh, auth: r.auth } }));
  }

  has(userId: string): boolean {
    return this.db.prepare('SELECT 1 FROM push_subscriptions WHERE user_id = ? LIMIT 1').get(userId) !== undefined;
  }

  remove(endpoint: string, userId: string): void {
    this.db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?').run(endpoint, userId);
  }
}

type Send = (s: PushSubscription, payload: string, options: webpush.RequestOptions) => Promise<unknown>;

/** How long a push service keeps trying to reach a browser that is off. */
const KEEP_FOR_SECONDS = 24 * 60 * 60;

export class Notifier {
  readonly publicKey: string;
  private readonly privateKey: string;
  private readonly subject: string;

  constructor(env: CloudEnv, private readonly store: CloudStore, private readonly send: Send = webpush.sendNotification) {
    const keys = serverKeys(path.join(path.resolve(env.DATA_DIR), 'push-keys.json'));
    this.publicKey = keys.publicKey;
    this.privateKey = keys.privateKey;
    // Who a push service writes to about trouble: this server's address says it well enough.
    this.subject = env.OAUTH_REDIRECT_BASE_URL.startsWith('https://') ? env.OAUTH_REDIRECT_BASE_URL : 'mailto:cascade@example.com';
  }

  /** To every browser this person turned notifications on in. Never throws: a run is done either way. */
  async notify(userId: string, message: PushMessage): Promise<void> {
    await Promise.all(this.store.push.list(userId).map(async (s) => {
      try {
        await this.send(s, JSON.stringify(message), {
          TTL: KEEP_FOR_SECONDS, timeout: 10_000,
          vapidDetails: { subject: this.subject, publicKey: this.publicKey, privateKey: this.privateKey },
        });
      } catch (e) {
        const status = (e as { statusCode?: number }).statusCode;
        // The browser is gone, or took its permission back.
        if (status === 404 || status === 410) this.store.push.remove(s.endpoint, userId);
        else console.warn(`[push] a notification was not taken: ${status ?? (e instanceof Error ? e.message : String(e))}`);
      }
    }));
  }
}

/** This server's identity to the push services. Changing it would silence every browser registered. */
function serverKeys(file: string): { publicKey: string; privateKey: string } {
  try {
    const kept = JSON.parse(fs.readFileSync(file, 'utf8')) as { publicKey?: unknown; privateKey?: unknown };
    if (typeof kept.publicKey === 'string' && typeof kept.privateKey === 'string') return { publicKey: kept.publicKey, privateKey: kept.privateKey };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('[push] push-keys.json could not be read: new keys are made, and browsers have to turn notifications on again.');
  }
  const made = webpush.generateVAPIDKeys();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(made), { mode: 0o600 });
  return made;
}

export function registerPushRoutes(app: Express, env: CloudEnv, store: CloudStore, notifier: Notifier): void {
  const auth = sessionMiddleware(env.SESSION_SECRET);

  app.get('/api/push/key', auth, (_req: AuthedRequest, res: Response) => {
    res.json({ publicKey: notifier.publicKey });
  });

  app.post('/api/push/subscriptions', auth, (req: AuthedRequest, res: Response) => {
    const parsed = SubscriptionSchema.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: 'This browser\'s notification service is not one Cascade can use.' }); return; }
    store.push.add(req.session!.userId, parsed.data);
    res.status(201).json({ ok: true });
  });

  app.delete('/api/push/subscriptions', auth, (req: AuthedRequest, res: Response) => {
    const endpoint = (req.body as { endpoint?: unknown } | undefined)?.endpoint;
    if (typeof endpoint !== 'string') { res.status(400).json({ error: 'endpoint is required' }); return; }
    store.push.remove(endpoint, req.session!.userId);
    res.json({ ok: true });
  });

  app.post('/api/push/test', auth, async (req: AuthedRequest, res: Response) => {
    await notifier.notify(req.session!.userId, { title: 'Notifications are on', body: 'Cascade tells you here when a longer run is done.', always: true });
    res.json({ ok: true });
  });
}
