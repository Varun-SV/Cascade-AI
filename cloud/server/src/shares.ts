// ─────────────────────────────────────────────
//  Cascade Cloud Server — Shared chats
// ─────────────────────────────────────────────
//
// A link anyone can open to read one chat, as it was when it was shared. What is shared is a
// copy: messages sent later are not in it until its owner updates it, and nothing about the
// account is (no name, no memories, no attached files). Ending the share ends the link at once.

import { randomBytes } from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import type { Database } from 'better-sqlite3';
import type { Express, Response } from 'express';
import rateLimit from 'express-rate-limit';
import { asAsked } from './steer.js';
import type { CloudEnv } from './env.js';
import type { CloudMessage, CloudStore } from './db.js';
import { sessionMiddleware, type AuthedRequest } from './auth/session.js';
import { pendingMediaPath } from './pending-media.js';
import { tenantScratchDir } from './paths.js';

export interface SharedMessage {
  role: 'user' | 'assistant';
  content: string;
  /** How many files the message had: they are not shared, and the page says so. */
  attachments?: number;
  /** Always kept in the copy; readers get it only while the owner shows it (`open`). */
  receipt?: { model: string | null; costUsd: number | null; savedUsd: number };
}

interface Snapshot { title: string | null; messages: SharedMessage[] }

/** A share as its owner sees it. */
export interface Share {
  token: string;
  conversationId: string;
  title: string | null;
  receipts: boolean;
  messages: number;
  createdAt: number;
  updatedAt: number;
}

interface ShareRow {
  token: string; user_id: string; conversation_id: string; receipts: number; snapshot: string; created_at: number; updated_at: number;
}

export class ShareStore {
  constructor(private readonly db: Database) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS shares (
        token TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        -- One link per chat. Deleting the chat ends it.
        conversation_id TEXT NOT NULL UNIQUE REFERENCES conversations(id) ON DELETE CASCADE,
        receipts INTEGER NOT NULL DEFAULT 0,
        snapshot TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_shares_user ON shares(user_id);
    `);
  }

  list(userId: string): Share[] {
    return (this.db.prepare('SELECT * FROM shares WHERE user_id = ? ORDER BY updated_at DESC').all(userId) as ShareRow[]).map(toShare);
  }

  forConversation(conversationId: string, userId: string): Share | null {
    const row = this.db.prepare('SELECT * FROM shares WHERE conversation_id = ? AND user_id = ?').get(conversationId, userId) as ShareRow | undefined;
    return row ? toShare(row) : null;
  }

  /** Shares a chat, or replaces the copy behind the link it already has. */
  put(userId: string, conversationId: string, snapshot: Snapshot, receipts: boolean, now = Date.now()): Share {
    this.db.prepare(
      `INSERT INTO shares (token, user_id, conversation_id, receipts, snapshot, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(conversation_id) DO UPDATE SET receipts = excluded.receipts, snapshot = excluded.snapshot, updated_at = excluded.updated_at`,
    ).run(randomBytes(18).toString('base64url'), userId, conversationId, receipts ? 1 : 0, JSON.stringify(snapshot), now, now);
    return this.forConversation(conversationId, userId)!;
  }

  /** Shows or hides receipts in the copy as it stands: nothing written since gets into it. */
  setReceipts(conversationId: string, userId: string, receipts: boolean): Share | null {
    this.db.prepare('UPDATE shares SET receipts = ? WHERE conversation_id = ? AND user_id = ?').run(receipts ? 1 : 0, conversationId, userId);
    return this.forConversation(conversationId, userId);
  }

  end(conversationId: string, userId: string): boolean {
    return this.db.prepare('DELETE FROM shares WHERE conversation_id = ? AND user_id = ?').run(conversationId, userId).changes > 0;
  }

  /** What the link shows, and whose it is (which the page is not told). */
  open(token: string): { ownerId: string; updatedAt: number; snapshot: Snapshot } | null {
    const row = this.db.prepare('SELECT * FROM shares WHERE token = ?').get(token) as ShareRow | undefined;
    if (!row) return null;
    const { title, messages } = JSON.parse(row.snapshot) as Snapshot;
    return {
      ownerId: row.user_id, updatedAt: row.updated_at,
      snapshot: { title, messages: row.receipts === 1 ? messages : messages.map(({ receipt: _hidden, ...m }) => m) },
    };
  }
}

function toShare(row: ShareRow): Share {
  const { title, messages } = JSON.parse(row.snapshot) as Snapshot;
  return {
    token: row.token, conversationId: row.conversation_id, title, receipts: row.receipts === 1,
    messages: messages.length, createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

function savedOf(why: string | null): number {
  try { return Math.max(0, Number((JSON.parse(why ?? '{}') as { savedUsd?: unknown }).savedUsd) || 0); } catch { return 0; }
}

/** A model's reasoning, which some write into the answer: the chat folds it away, and it is not shared. */
const withoutThinking = (content: string): string => content.replace(/<think>[\s\S]*?(<\/think>\s*|$)/g, '').trim();

export function snapshotOf(title: string | null, messages: readonly CloudMessage[], attachmentsOf: (id: string) => number): Snapshot {
  return {
    title,
    messages: asAsked(messages).flatMap((m): SharedMessage[] => {
      if (m.role !== 'user' && m.role !== 'assistant') return [];
      const attachments = m.role === 'user' ? attachmentsOf(m.id) : 0;
      return [{
        role: m.role,
        content: m.role === 'assistant' ? withoutThinking(m.content) : m.content,
        ...(attachments ? { attachments } : {}),
        ...(m.role === 'assistant' ? { receipt: { model: m.model, costUsd: m.costUsd, savedUsd: savedOf(m.why) } } : {}),
      }];
    }),
  };
}

const FILE_LINK = /\/api\/files\/([0-9a-f]{8}-[0-9a-f-]{27})/g;

/** For a copy in another account, which cannot read the owner's files. */
const withoutFiles = (content: string): string => content
  .replace(/!\[([^\]\n]{0,300})\]\([^)\s]{0,200}\/api\/files\/[^)\n]{0,300}\)/g, (_, alt: string) => `*[Picture${alt ? `: ${alt}` : ''}]*`)
  .replace(FILE_LINK, '#');

/** The files a reply shows: only these can be read through the link, not whatever a person typed. */
function filesIn(snapshot: Snapshot): Set<string> {
  return new Set(snapshot.messages.filter((m) => m.role === 'assistant').flatMap((m) => [...m.content.matchAll(FILE_LINK)].map((x) => x[1]!)));
}

export function registerShareRoutes(app: Express, env: CloudEnv, store: CloudStore): void {
  const auth = sessionMiddleware(env.SESSION_SECRET);

  app.get('/api/shares', auth, (req: AuthedRequest, res: Response) => {
    res.json({ shares: store.shares.list(req.session!.userId) });
  });

  app.get('/api/conversations/:id/share', auth, (req: AuthedRequest, res: Response) => {
    res.json({ share: store.shares.forConversation(String(req.params['id']), req.session!.userId) });
  });

  app.put('/api/conversations/:id/share', auth, (req: AuthedRequest, res: Response) => {
    const userId = req.session!.userId;
    const conversation = store.getConversation(String(req.params['id']), userId);
    if (!conversation) { res.status(404).json({ error: 'Not found' }); return; }
    const receipts = (req.body as { receipts?: unknown } | undefined)?.receipts === true;
    const snapshot = snapshotOf(conversation.title, store.getActivePath(conversation.id), (id) => store.getAttachmentsForMessage(id).length);
    if (!snapshot.messages.some((m) => m.role === 'assistant')) { res.status(409).json({ error: 'There is no answer in this chat to share yet.' }); return; }
    res.json({ share: store.shares.put(userId, conversation.id, snapshot, receipts) });
  });

  app.patch('/api/conversations/:id/share', auth, (req: AuthedRequest, res: Response) => {
    const receipts = (req.body as { receipts?: unknown } | undefined)?.receipts === true;
    const share = store.shares.setReceipts(String(req.params['id']), req.session!.userId, receipts);
    if (!share) { res.status(404).json({ error: 'This chat is not shared.' }); return; }
    res.json({ share });
  });

  app.delete('/api/conversations/:id/share', auth, (req: AuthedRequest, res: Response) => {
    store.shares.end(String(req.params['id']), req.session!.userId);
    res.json({ ok: true });
  });

  // ── What anyone with the link can reach ──
  const readLimiter = rateLimit({
    windowMs: 60 * 1000, limit: 120, standardHeaders: 'draft-7', legacyHeaders: false,
    message: { error: 'Too many requests. Slow down.' },
  });
  const publicHeaders = (res: Response) => {
    // Never kept, so that a link that was ended is ended everywhere; never indexed.
    res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow', 'Referrer-Policy': 'no-referrer' });
  };
  const ended = (res: Response) => { res.status(404).json({ error: 'This link does not work. Its owner may have stopped sharing the chat.' }); };

  app.get('/api/shared/:token', readLimiter, (req, res) => {
    publicHeaders(res);
    const token = String(req.params['token']);
    const share = store.shares.open(token);
    if (!share) { ended(res); return; }
    res.json({
      title: share.snapshot.title,
      updatedAt: share.updatedAt,
      messages: share.snapshot.messages.map((m) => (m.role === 'assistant'
        ? { ...m, content: m.content.replace(FILE_LINK, `/api/shared/${token}/files/$1`) }
        : m)),
    });
  });

  app.get('/api/shared/:token/files/:id', readLimiter, (req, res) => {
    publicHeaders(res);
    const share = store.shares.open(String(req.params['token']));
    const id = String(req.params['id']);
    if (!share || !filesIn(share.snapshot).has(id)) { ended(res); return; }
    const saved = store.getFile(id, share.ownerId);
    const asset = saved ?? store.getPendingMedia(id, share.ownerId);
    // Pictures, video and sound the reply shows. A document stays with its owner.
    if (!asset || !/^(image|video|audio)\//.test(asset.mime)) { ended(res); return; }
    const onDisk = saved
      ? path.join(tenantScratchDir(env, share.ownerId), 'files', asset.id)
      : pendingMediaPath(env, share.ownerId, asset.id);
    res.type(asset.mime);
    // An SVG can carry a script: it is shown as a picture, and never opened as a page here.
    res.set({ 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox", 'Content-Disposition': 'attachment' });
    fs.createReadStream(onDisk).on('error', () => res.status(404).end()).pipe(res);
  });

  // A copy in the reader's own account, to go on from. Text only: its pictures stay the owner's.
  app.post('/api/shared/:token/continue', readLimiter, auth, (req: AuthedRequest, res: Response) => {
    const share = store.shares.open(String(req.params['token']));
    if (!share) { ended(res); return; }
    const copy = store.importConversation(req.session!.userId, share.snapshot.title, null,
      share.snapshot.messages.map((m) => ({ role: m.role, content: withoutFiles(m.content) })));
    res.status(201).json({ conversationId: copy.id });
  });
}
