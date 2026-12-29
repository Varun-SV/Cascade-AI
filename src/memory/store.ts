// ─────────────────────────────────────────────
//  Cascade AI — SQLite Memory Store
// ─────────────────────────────────────────────

import { openSqlite, type SqliteDatabase } from '../utils/sqlite.js';
import { stateOf } from '../tools/utils/before.js';
import path from 'node:path';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import type {
  FileBefore,
  AuditEntry,
  MessageAttachmentRef,
  NewMessageAttachment,
  Identity,
  ModelInfo,
  ProviderType,
  RuntimeNode,
  RuntimeNodeLog,
  RuntimeSession,
  ScheduledTask,
  Session,
  StoredMessage,
} from '../types.js';

/** A file that a run changed, or took away, without keeping what was in it. */
export interface Besides { file: string; gone?: true }

export class MemoryStore {
  private db: SqliteDatabase;

  constructor(dbPath: string) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    // Node's own SQLite (utils/sqlite.ts): no native bindings to build or go missing.
    this.db = openSqlite(dbPath, { timeout: 5000 });
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('foreign_keys = ON');
    this.db.pragma('synchronous = NORMAL'); // Better concurrency with WAL
    this.migrate();
  }

  // ── Async Write Queue ─────────────────────────

  private writeQueue: Array<() => void> = [];
  private isProcessingQueue = false;

  private async processQueue() {
    if (this.isProcessingQueue) return;
    this.isProcessingQueue = true;
    while (this.writeQueue.length > 0) {
      const op = this.writeQueue.shift();
      if (op) {
        let attempts = 0;
        while (attempts < 5) {
          try {
            op();
            break;
          } catch (err: unknown) {
            if (err instanceof Error && (err as any).code === 'SQLITE_BUSY') {
              attempts++;
              await new Promise(r => setTimeout(r, 100 * Math.pow(2, attempts)));
            } else {
              console.error('Cascade AI: DB Write Error:', err);
              break;
            }
          }
        }
      }
    }
    this.isProcessingQueue = false;
  }

  private enqueueWrite(op: () => void) {
    this.writeQueue.push(op);
    this.processQueue().catch(console.error);
  }

  // ── Sessions ──────────────────────────────────

  createSession(session: Session): void {
    this.db.prepare(`
      INSERT INTO sessions (id, title, created_at, updated_at, identity_id, workspace_path, metadata)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(session.id, session.title, session.createdAt, session.updatedAt, session.identityId, session.workspacePath, JSON.stringify(session.metadata));
  }

  updateSession(id: string, updates: Partial<Session>): void {
    const parts: string[] = [];
    const values: unknown[] = [];
    if (updates.title) { parts.push('title = ?'); values.push(updates.title); }
    if (updates.updatedAt) { parts.push('updated_at = ?'); values.push(updates.updatedAt); }
    if (updates.identityId) { parts.push('identity_id = ?'); values.push(updates.identityId); }
    if (updates.metadata) { parts.push('metadata = ?'); values.push(JSON.stringify(updates.metadata)); }
    if (!parts.length) return;
    values.push(id);
    this.db.prepare(`UPDATE sessions SET ${parts.join(', ')} WHERE id = ?`).run(...values);
  }

  getSession(id: string): Session | null {
    const row = this.db.prepare('SELECT * FROM sessions WHERE id = ?').get(id) as DbSession | undefined;
    if (!row) return null;
    const messages = this.getSessionMessages(id);
    return this.deserializeSession(row, messages);
  }

  listSessions(identityId?: string, limit = 50): Session[] {
    const rows = identityId
      ? this.db.prepare('SELECT * FROM sessions WHERE identity_id = ? ORDER BY updated_at DESC LIMIT ?').all(identityId, limit) as DbSession[]
      : this.db.prepare('SELECT * FROM sessions ORDER BY updated_at DESC LIMIT ?').all(limit) as DbSession[];
    return rows.map((r) => this.deserializeSession(r, []));
  }

  deleteSession(id: string): void {
    this.db.prepare('DELETE FROM message_attachments WHERE session_id = ?').run(id);
    this.db.prepare('DELETE FROM messages WHERE session_id = ?').run(id);
    this.db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
  }

  /**
   * Every chat that works in a folder `matches` says yes to, however old. A chat is where it was
   * last worked on, as it is listed: one begun in one project and gone on with in another belongs
   * to that one. Where it was begun counts only for a chat that is not listed at all.
   */
  chatsIn(matches: (folder: string) => boolean): string[] {
    const rows = this.db.prepare(`
      SELECT session_id AS id, workspace_path AS folder FROM runtime_sessions
      UNION ALL SELECT id, workspace_path AS folder FROM sessions WHERE id NOT IN (SELECT session_id FROM runtime_sessions)
    `).all() as Array<{ id: string; folder: string | null }>;
    return rows.filter((r) => matches(r.folder ?? '')).map((r) => r.id);
  }

  deleteAllSessions(): void {
    this.db.prepare('DELETE FROM file_snapshots').run();
    this.db.prepare('DELETE FROM chat_runs').run();
    this.db.prepare('DELETE FROM files_left').run();
    this.db.prepare('DELETE FROM message_attachments').run();
    this.db.prepare('DELETE FROM messages').run();
    this.db.prepare('DELETE FROM sessions').run();
  }

  deleteRuntimeSession(sessionId: string): void {
    this.db.prepare('DELETE FROM runtime_node_logs WHERE session_id = ?').run(sessionId);
    this.db.prepare('DELETE FROM runtime_nodes WHERE session_id = ?').run(sessionId);
    this.db.prepare('DELETE FROM runtime_sessions WHERE session_id = ?').run(sessionId);
  }

  deleteAllRuntimeNodes(): void {
    this.db.prepare('DELETE FROM runtime_node_logs').run();
    this.db.prepare('DELETE FROM runtime_nodes').run();
    this.db.prepare('DELETE FROM runtime_sessions').run();
  }

  branchSession(originalId: string, newId: string): void {
    const session = this.db.prepare('SELECT * FROM sessions WHERE id = ?').get(originalId) as DbSession | undefined;
    if (!session) throw new Error(`Original session ${originalId} not found`);

    const now = new Date().toISOString();
    this.db.prepare(`
      INSERT INTO sessions (id, title, created_at, updated_at, identity_id, workspace_path, metadata)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(newId, `${session.title} (Branch)`, now, now, session.identity_id, session.workspace_path, session.metadata);

    const messages = this.db.prepare('SELECT * FROM messages WHERE session_id = ? ORDER BY timestamp ASC, rowid ASC').all(originalId) as DbMessage[];
    const stmt = this.db.prepare(`
      INSERT INTO messages (id, session_id, role, content, timestamp, tokens, agent_messages, added)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const fileStmt = this.db.prepare(`
      INSERT INTO message_attachments (id, message_id, session_id, kind, mime, filename, data, size, created_at)
      SELECT ?, ?, ?, kind, mime, filename, data, size, created_at FROM message_attachments WHERE id = ?
    `);
    const filesOf = this.db.prepare('SELECT id FROM message_attachments WHERE message_id = ?');
    for (const msg of messages) {
      const copyId = randomUUID();
      stmt.run(copyId, newId, msg.role, msg.content, msg.timestamp, msg.tokens, msg.agent_messages, msg.added);
      // The branch's messages keep their files.
      for (const f of filesOf.all(msg.id) as Array<{ id: string }>) fileStmt.run(randomUUID(), copyId, newId, f.id);
    }

    const snapshots = this.db.prepare('SELECT * FROM file_snapshots WHERE session_id = ?').all(originalId) as DbFileSnapshot[];
    const snapStmt = this.db.prepare(`
      INSERT INTO file_snapshots (id, session_id, file_path, content, timestamp, kind, real_path, mode, linked)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const snap of snapshots) {
      snapStmt.run(randomUUID(), newId, snap.file_path, snap.content, snap.timestamp, snap.kind, snap.real_path, snap.mode, snap.linked);
    }
  }

  // ── Runtime Sessions / Nodes ─────────────────

  upsertRuntimeSession(session: RuntimeSession): void {
    this.enqueueWrite(() => {
      this.db.prepare(`
        INSERT INTO runtime_sessions (session_id, title, workspace_path, status, started_at, updated_at, latest_prompt, is_global)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(session_id) DO UPDATE SET
          title = excluded.title,
          workspace_path = excluded.workspace_path,
          status = excluded.status,
          updated_at = excluded.updated_at,
          latest_prompt = excluded.latest_prompt,
          is_global = excluded.is_global
      `).run(
        session.sessionId,
        session.title,
        session.workspacePath,
        session.status,
        session.startedAt,
        session.updatedAt,
        session.latestPrompt ?? null,
        session.isGlobal ? 1 : 0,
      );
    });
  }

  listRuntimeSessions(limit = 100): RuntimeSession[] {
    const rows = this.db.prepare(`
      SELECT * FROM runtime_sessions ORDER BY updated_at DESC LIMIT ?
    `).all(limit) as DbRuntimeSession[];
    return rows.map((row) => ({
      sessionId: row.session_id,
      title: row.title,
      workspacePath: row.workspace_path,
      status: row.status as RuntimeSession['status'],
      startedAt: row.started_at,
      updatedAt: row.updated_at,
      latestPrompt: row.latest_prompt ?? undefined,
      isGlobal: row.is_global === 1,
    }));
  }

  upsertRuntimeNode(node: RuntimeNode): void {
    this.enqueueWrite(() => {
      this.db.prepare(`
        INSERT INTO runtime_nodes (tier_id, session_id, parent_id, role, label, status, current_action, progress_pct, updated_at, workspace_path, is_global, output)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(tier_id) DO UPDATE SET
          session_id = excluded.session_id,
          parent_id = excluded.parent_id,
          role = excluded.role,
          label = excluded.label,
          status = excluded.status,
          current_action = excluded.current_action,
          progress_pct = excluded.progress_pct,
          updated_at = excluded.updated_at,
          workspace_path = excluded.workspace_path,
          is_global = excluded.is_global,
          output = excluded.output
      `).run(
        node.tierId,
        node.sessionId,
        node.parentId ?? null,
        node.role,
        node.label,
        node.status,
        node.currentAction ?? null,
        node.progressPct ?? null,
        node.updatedAt,
        node.workspacePath ?? null,
        node.isGlobal ? 1 : 0,
        node.output ?? null,
      );
    });
  }

  listRuntimeNodes(sessionId?: string, limit = 500): RuntimeNode[] {
    const rows = sessionId
      ? this.db.prepare(`
          SELECT * FROM runtime_nodes WHERE session_id = ? ORDER BY updated_at DESC LIMIT ?
        `).all(sessionId, limit) as DbRuntimeNode[]
      : this.db.prepare(`
          SELECT * FROM runtime_nodes ORDER BY updated_at DESC LIMIT ?
        `).all(limit) as DbRuntimeNode[];

    return rows.map((row) => ({
      tierId: row.tier_id,
      sessionId: row.session_id,
      parentId: row.parent_id ?? undefined,
      role: row.role as RuntimeNode['role'],
      label: row.label,
      status: row.status as RuntimeNode['status'],
      currentAction: row.current_action ?? undefined,
      progressPct: row.progress_pct ?? undefined,
      updatedAt: row.updated_at,
      workspacePath: row.workspace_path ?? undefined,
      isGlobal: row.is_global === 1,
      output: row.output ?? undefined,
    }));
  }

  addRuntimeNodeLog(log: RuntimeNodeLog): void {
    this.enqueueWrite(() => {
      this.db.prepare(`
        INSERT INTO runtime_node_logs (id, session_id, tier_id, role, label, status, current_action, progress_pct, timestamp, workspace_path, is_global, output)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        log.id,
        log.sessionId,
        log.tierId,
        log.role,
        log.label,
        log.status,
        log.currentAction ?? null,
        log.progressPct ?? null,
        log.timestamp,
        log.workspacePath ?? null,
        log.isGlobal ? 1 : 0,
        log.output ?? null,
      );

      this.db.prepare(`
        DELETE FROM runtime_node_logs
        WHERE id NOT IN (
          SELECT id FROM runtime_node_logs
          ORDER BY timestamp DESC
          LIMIT 2000
        )
      `).run();
    });
  }

  listRuntimeNodeLogs(sessionId?: string, tierId?: string, limit = 200): RuntimeNodeLog[] {
    let rows: DbRuntimeNodeLog[];

    if (sessionId && tierId) {
      rows = this.db.prepare(`
        SELECT * FROM runtime_node_logs
        WHERE session_id = ? AND tier_id = ?
        ORDER BY timestamp DESC LIMIT ?
      `).all(sessionId, tierId, limit) as DbRuntimeNodeLog[];
    } else if (sessionId) {
      rows = this.db.prepare(`
        SELECT * FROM runtime_node_logs
        WHERE session_id = ?
        ORDER BY timestamp DESC LIMIT ?
      `).all(sessionId, limit) as DbRuntimeNodeLog[];
    } else {
      rows = this.db.prepare(`
        SELECT * FROM runtime_node_logs
        ORDER BY timestamp DESC LIMIT ?
      `).all(limit) as DbRuntimeNodeLog[];
    }

    return rows.map((row) => ({
      id: row.id,
      sessionId: row.session_id,
      tierId: row.tier_id,
      role: row.role as RuntimeNodeLog['role'],
      label: row.label,
      status: row.status as RuntimeNodeLog['status'],
      currentAction: row.current_action ?? undefined,
      progressPct: row.progress_pct ?? undefined,
      timestamp: row.timestamp,
      workspacePath: row.workspace_path ?? undefined,
      isGlobal: row.is_global === 1,
      output: row.output ?? undefined,
    }));
  }

  // ── Messages ──────────────────────────────────

  addMessage(message: StoredMessage): void {
    this.enqueueWrite(() => {
      this.db.prepare(`
        INSERT INTO messages (id, session_id, role, content, timestamp, tokens, agent_messages, added)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        message.id,
        message.sessionId,
        message.role,
        typeof message.content === 'string' ? message.content : JSON.stringify(message.content),
        message.timestamp,
        message.tokens ? JSON.stringify(message.tokens) : null,
        message.agentMessages ? JSON.stringify(message.agentMessages) : null,
        message.added ? 1 : null,
      );
      this.db.prepare('UPDATE sessions SET updated_at = ? WHERE id = ?').run(message.timestamp, message.sessionId);
    });
  }

  getSessionMessages(sessionId: string): StoredMessage[] {
    const rows = this.db.prepare('SELECT * FROM messages WHERE session_id = ? ORDER BY timestamp ASC, rowid ASC').all(sessionId) as DbMessage[];
    const files = new Map<string, MessageAttachmentRef[]>();
    const fileRows = this.db.prepare(
      'SELECT id, message_id, kind, mime, filename, size FROM message_attachments WHERE session_id = ? AND message_id IS NOT NULL ORDER BY created_at ASC',
    ).all(sessionId) as Array<{ id: string; message_id: string; kind: string; mime: string; filename: string | null; size: number }>;
    for (const f of fileRows) {
      const list = files.get(f.message_id) ?? [];
      list.push({ id: f.id, kind: f.kind as MessageAttachmentRef['kind'], mime: f.mime, filename: f.filename, size: f.size });
      files.set(f.message_id, list);
    }
    return rows.map((r) => {
      const m = this.deserializeMessage(r);
      const own = files.get(m.id);
      return own ? { ...m, attachments: own } : m;
    });
  }

  // ── Message attachments ──────────────────────
  //
  //  Uploaded first, then claimed by the message they're sent with. One a message
  //  never claimed is dropped after a day.

  static readonly UNCLAIMED_ATTACHMENT_MS = 24 * 60 * 60 * 1000;

  private insertAttachment(file: NewMessageAttachment, messageId: string | null, sessionId: string | null, at: string): MessageAttachmentRef {
    const id = randomUUID();
    const data = file.kind === 'image' ? file.data : file.text;
    const mime = file.kind === 'image' ? file.mime : 'text/plain';
    const size = file.kind === 'image' ? Math.floor((data.length * 3) / 4) : data.length;
    this.db.prepare(
      'INSERT INTO message_attachments (id, message_id, session_id, kind, mime, filename, data, size, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(id, messageId, sessionId, file.kind, mime, file.filename, data, size, at);
    return { id, kind: file.kind, mime, filename: file.filename, size };
  }

  /** Keep a file for a message to come. Synchronous: the id is used at once. */
  addAttachment(file: NewMessageAttachment, now = new Date()): MessageAttachmentRef {
    const cutoff = new Date(now.getTime() - MemoryStore.UNCLAIMED_ATTACHMENT_MS).toISOString();
    // Held for a session (a draft waiting to be sent) isn't abandoned: it goes with the session.
    this.db.prepare('DELETE FROM message_attachments WHERE message_id IS NULL AND session_id IS NULL AND created_at < ?').run(cutoff);
    return this.insertAttachment(file, null, null, now.toISOString());
  }

  /** Files not yet claimed by a message, in the order asked; unknown or claimed ids are left out. */
  getUnclaimedAttachments(ids: string[]): Array<MessageAttachmentRef & { data: string }> {
    const out: Array<MessageAttachmentRef & { data: string }> = [];
    const get = this.db.prepare('SELECT id, kind, mime, filename, size, data FROM message_attachments WHERE id = ? AND message_id IS NULL');
    for (const id of new Set(ids)) {
      const r = get.get(id) as { id: string; kind: string; mime: string; filename: string | null; size: number; data: string } | undefined;
      if (r) out.push({ id: r.id, kind: r.kind as MessageAttachmentRef['kind'], mime: r.mime, filename: r.filename, size: r.size, data: r.data });
    }
    return out;
  }

  /** A file's contents: an image's base64, or a document's text. */
  getAttachment(id: string): (MessageAttachmentRef & { data: string }) | null {
    const r = this.db.prepare('SELECT id, kind, mime, filename, size, data FROM message_attachments WHERE id = ?').get(id) as
      { id: string; kind: string; mime: string; filename: string | null; size: number; data: string } | undefined;
    return r ? { id: r.id, kind: r.kind as MessageAttachmentRef['kind'], mime: r.mime, filename: r.filename, size: r.size, data: r.data } : null;
  }

  /** Keep unclaimed files for a session's draft: not swept, and deleted with the session. */
  holdAttachments(sessionId: string, ids: string[]): number {
    const hold = this.db.prepare('UPDATE message_attachments SET session_id = ? WHERE id = ? AND message_id IS NULL');
    let held = 0;
    for (const id of ids) held += hold.run(sessionId, id).changes;
    return held;
  }

  /** Give unclaimed files to a message. Queued after the message's own write. */
  claimAttachments(messageId: string, sessionId: string, ids: string[]): void {
    if (!ids.length) return;
    this.enqueueWrite(() => {
      const claim = this.db.prepare('UPDATE message_attachments SET message_id = ?, session_id = ? WHERE id = ? AND message_id IS NULL');
      for (const id of ids) claim.run(messageId, sessionId, id);
    });
  }

  searchMessages(query: string, limit = 20): StoredMessage[] {
    const rows = this.db.prepare(`
      SELECT * FROM messages WHERE content LIKE ? ORDER BY timestamp DESC LIMIT ?
    `).all(`%${query}%`, limit) as DbMessage[];
    return rows.map(this.deserializeMessage);
  }

  // ── Export / Import ──────────────────────────
  //
  //  Chats travel as full Session objects (messages included) inside a
  //  plaintext-JSON bundle. Import NEVER overwrites: every imported session
  //  gets a fresh id (title suffixed "(imported)") and fresh message ids, so
  //  re-importing the same bundle can duplicate but can never clobber.

  /** Full sessions (with messages) for the given ids, or ALL sessions. */
  exportSessions(ids?: string[]): Session[] {
    const targets = ids && ids.length > 0
      ? ids
      : (this.db.prepare('SELECT id FROM sessions ORDER BY updated_at DESC').all() as Array<{ id: string }>).map((r) => r.id);
    const out: Session[] = [];
    for (const id of targets) {
      const s = this.getSession(id);
      if (!s) continue;
      // A message's files go with it, contents and all, so an import can keep them.
      out.push({
        ...s,
        messages: s.messages.map((m) => (m.attachments?.length
          ? { ...m, attachments: m.attachments.map((a) => ({ ...a, data: this.getAttachment(a.id)?.data ?? '' })).filter((a) => a.data) }
          : m)),
      });
    }
    return out;
  }

  /**
   * Import sessions from a bundle. Returns the created `{id, title}` rows so
   * the caller can mirror them into the runtime session list (the sidebar
   * reads runtime_sessions, not sessions). Malformed entries are skipped.
   */
  importSessions(sessions: Session[]): Array<{ id: string; title: string }> {
    const out: Array<{ id: string; title: string }> = [];
    const msgStmt = this.db.prepare(`
      INSERT INTO messages (id, session_id, role, content, timestamp, tokens, agent_messages, added)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const s of sessions) {
      if (!s || typeof s !== 'object') continue;
      const newId = randomUUID();
      const now = new Date().toISOString();
      const title = `${String(s.title || 'Untitled').slice(0, 200)} (imported)`;
      const metadata = s.metadata && typeof s.metadata === 'object'
        ? s.metadata
        : { totalTokens: 0, totalCostUsd: 0, modelsUsed: [], toolsUsed: [], taskCount: 0 };
      this.db.prepare(`
        INSERT INTO sessions (id, title, created_at, updated_at, identity_id, workspace_path, metadata)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(newId, title, s.createdAt ?? now, s.updatedAt ?? now, s.identityId ?? 'default', s.workspacePath ?? '', JSON.stringify(metadata));
      for (const m of (Array.isArray(s.messages) ? s.messages : [])) {
        if (!m || (m.role !== 'user' && m.role !== 'assistant' && m.role !== 'system')) continue;
        const messageId = randomUUID();
        // A bundle may name files uploaded just before it (a handoff from the web).
        const fileIds = (m as { attachmentIds?: unknown }).attachmentIds;
        if (Array.isArray(fileIds)) {
          const claim = this.db.prepare('UPDATE message_attachments SET message_id = ?, session_id = ? WHERE id = ? AND message_id IS NULL');
          for (const id of fileIds.slice(0, 20)) if (typeof id === 'string') claim.run(messageId, newId, id);
        }
        // Or carry them whole (an export): kept again, as new files of the new message.
        const carried = (m as { attachments?: unknown }).attachments;
        if (Array.isArray(carried)) {
          for (const a of carried.slice(0, 20)) {
            const file = importedAttachment(a);
            if (file) this.insertAttachment(file, messageId, newId, now);
          }
        }
        msgStmt.run(
          messageId, newId, m.role,
          typeof m.content === 'string' ? m.content : JSON.stringify(m.content),
          m.timestamp ?? now,
          m.tokens ? JSON.stringify(m.tokens) : null,
          m.agentMessages ? JSON.stringify(m.agentMessages) : null,
          m.added === true ? 1 : null,
        );
      }
      out.push({ id: newId, title });
    }
    return out;
  }

  /** Import identities/personas, deduped by (case-insensitive) name — an
   *  existing name is skipped, never replaced. Imports are never the default. */
  importIdentities(identities: Identity[]): number {
    const existing = new Set(this.listIdentities().map((i) => i.name.toLowerCase()));
    let imported = 0;
    for (const ident of identities ?? []) {
      if (!ident?.name || typeof ident.name !== 'string') continue;
      if (existing.has(ident.name.toLowerCase())) continue;
      this.createIdentity({
        ...ident,
        id: randomUUID(),
        isDefault: false,
        createdAt: ident.createdAt ?? new Date().toISOString(),
      });
      existing.add(ident.name.toLowerCase());
      imported++;
    }
    return imported;
  }

  // ── Identities ────────────────────────────────

  createIdentity(identity: Identity): void {
    this.db.prepare(`
      INSERT INTO identities (id, name, description, avatar, created_at, default_model, system_prompt, is_default)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(identity.id, identity.name, identity.description ?? null, identity.avatar ?? null,
      identity.createdAt, identity.defaultModel ?? null, identity.systemPrompt ?? null,
      identity.isDefault ? 1 : 0);
  }

  updateIdentity(id: string, updates: Partial<Identity>): void {
    const parts: string[] = [];
    const values: unknown[] = [];
    if (updates.name !== undefined) { parts.push('name = ?'); values.push(updates.name); }
    if (updates.description !== undefined) { parts.push('description = ?'); values.push(updates.description); }
    if (updates.systemPrompt !== undefined) { parts.push('system_prompt = ?'); values.push(updates.systemPrompt); }
    if (updates.isDefault !== undefined) { parts.push('is_default = ?'); values.push(updates.isDefault ? 1 : 0); }
    if (!parts.length) return;
    values.push(id);
    this.db.prepare(`UPDATE identities SET ${parts.join(', ')} WHERE id = ?`).run(...values);
  }

  getIdentity(id: string): Identity | null {
    const row = this.db.prepare('SELECT * FROM identities WHERE id = ?').get(id) as DbIdentity | undefined;
    return row ? this.deserializeIdentity(row) : null;
  }

  getDefaultIdentity(): Identity | null {
    const row = this.db.prepare('SELECT * FROM identities WHERE is_default = 1 LIMIT 1').get() as DbIdentity | undefined;
    if (!row) {
      const first = this.db.prepare('SELECT * FROM identities LIMIT 1').get() as DbIdentity | undefined;
      return first ? this.deserializeIdentity(first) : null;
    }
    return this.deserializeIdentity(row);
  }

  listIdentities(): Identity[] {
    const rows = this.db.prepare('SELECT * FROM identities ORDER BY is_default DESC, name ASC').all() as DbIdentity[];
    return rows.map(this.deserializeIdentity);
  }

  deleteIdentity(id: string): void {
    this.db.prepare('DELETE FROM identities WHERE id = ?').run(id);
  }

  // ── Scheduled Tasks ───────────────────────────

  saveScheduledTask(task: ScheduledTask): void {
    this.db.prepare(`
      INSERT OR REPLACE INTO scheduled_tasks (id, name, cron_expression, prompt, identity_id, workspace_path, created_at, last_run, next_run, enabled)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(task.id, task.name, task.cronExpression, task.prompt, task.identityId ?? null,
      task.workspacePath ?? null, task.createdAt, task.lastRun ?? null, task.nextRun ?? null, task.enabled ? 1 : 0);
  }

  listScheduledTasks(): ScheduledTask[] {
    const rows = this.db.prepare('SELECT * FROM scheduled_tasks ORDER BY name').all() as DbScheduledTask[];
    return rows.map(this.deserializeScheduledTask);
  }

  deleteScheduledTask(id: string): void {
    this.db.prepare('DELETE FROM scheduled_tasks WHERE id = ?').run(id);
  }

  // ── Audit Log ─────────────────────────────────

  addAuditEntry(entry: AuditEntry): void {
    this.enqueueWrite(() => {
      this.db.prepare(`
        INSERT INTO audit_log (id, session_id, timestamp, tier_id, action, details)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(entry.id, entry.sessionId, entry.timestamp, entry.tierId, entry.action, JSON.stringify(entry.details));
    });
  }

  getAuditLog(sessionId: string, limit = 100): AuditEntry[] {
    const rows = this.db.prepare('SELECT * FROM audit_log WHERE session_id = ? ORDER BY timestamp DESC LIMIT ?').all(sessionId, limit) as DbAudit[];
    return rows.map((r) => ({
      id: r.id,
      sessionId: r.session_id,
      timestamp: r.timestamp,
      tierId: r.tier_id,
      action: r.action as AuditEntry['action'],
      details: JSON.parse(r.details) as Record<string, unknown>,
    }));
  }

  // ── File Snapshots ────────────────────────────

  /** Whether files are kept as they were before a run changes them: asked for by who shows them (the desktop's server), or they would be for nobody. */
  keepsFiles = false;

  /** From here on they are, for a week. */
  keepFiles(): void {
    this.keepsFiles = true;
    this.dropOldFiles();
  }

  /** When a run was begun that is a week old now. */
  private weekAgo(): string { return new Date(Date.now() - 7 * 86_400_000).toISOString(); }

  /** A run's files go all at once, a week after it was begun; what has no run to it, a week after it was kept. */
  dropOldFiles(): void {
    const old = this.weekAgo();
    this.db.prepare(`
      DELETE FROM file_snapshots WHERE session_id IN (SELECT run_id FROM chat_runs WHERE at < ?)
        OR (timestamp < ? AND session_id NOT IN (SELECT run_id FROM chat_runs))
    `).run(old, old);
    this.db.prepare('DELETE FROM chat_runs WHERE at < ?').run(old);
    this.db.prepare('DELETE FROM files_left WHERE run_id NOT IN (SELECT session_id FROM file_snapshots) AND run_id NOT IN (SELECT run_id FROM chat_runs)').run();
  }

  /** What a file was before a run changed it. Bytes that are no text are kept as base64, a file that was not there as such (`kind`). */
  addFileSnapshot(sessionId: string, filePath: string, before: FileBefore): void {
    const mark = stateOf(before);
    const { content: was, real, mode = null, lost, linked } = before;
    const [kind, content] = lost ? ['lost', lost] : was === null ? ['none', ''] : typeof was === 'string' ? [null, was] : ['bytes', Buffer.from(was).toString('base64')];
    this.enqueueWrite(() => {
      this.noteMixed(sessionId, filePath, mark);
      this.db.prepare(`
        INSERT INTO file_snapshots (id, session_id, file_path, content, timestamp, kind, real_path, mode, linked)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(randomUUID(), sessionId, filePath, content, new Date().toISOString(), kind, real, mode, linked ? 1 : 0);
    });
  }

  /**
   * A file as the run comes back to it. Where that is not how it left it, somebody else wrote it in between,
   * and what the run makes of it now has their work in it. It stays that way, however often the run writes it.
   */
  fileFound(runId: string, filePath: string, mark: string): void {
    this.enqueueWrite(() => this.noteMixed(runId, filePath, mark));
  }

  private noteMixed(runId: string, filePath: string, mark: string): void {
    this.db.prepare('UPDATE files_left SET mixed = 1 WHERE run_id = ? AND file_path = ? AND mark <> ?').run(runId, filePath, mark);
  }

  /** Those of a run, or of one of its files, are not needed any more. */
  forgetFileSnapshots(sessionId: string, filePath?: string): void {
    if (filePath === undefined) {
      this.db.prepare('DELETE FROM file_snapshots WHERE session_id = ?').run(sessionId);
      this.db.prepare('DELETE FROM files_left WHERE run_id = ?').run(sessionId);
    } else {
      this.db.prepare('DELETE FROM file_snapshots WHERE session_id = ? AND file_path = ?').run(sessionId, filePath);
      this.db.prepare('DELETE FROM files_left WHERE run_id = ? AND file_path = ?').run(sessionId, filePath);
    }
  }

  /** A run of a chat, in a folder: those of its files that were kept are the run's (file_snapshots). */
  addChatRun(chatId: string, runId: string, folder: string): void {
    this.db.prepare('INSERT OR IGNORE INTO chat_runs (run_id, chat_id, folder, at) VALUES (?, ?, ?, ?)').run(runId, chatId, folder, new Date().toISOString());
  }

  /** As a run has just written a file, by a mark of it (tools/utils/before.ts). Of files it kept only. That ends a doubt about just that (fileUnsure). */
  fileLeft(runId: string, filePath: string, mark: string): void {
    this.enqueueWrite(() => {
      this.db.prepare(`
        INSERT INTO files_left (run_id, file_path, mark)
        SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM file_snapshots WHERE session_id = ? AND file_path = ?)
        ON CONFLICT(run_id, file_path) DO UPDATE SET mark = excluded.mark, mixed = CASE WHEN mixed = 2 AND mark = excluded.mark THEN 0 ELSE mixed END
      `).run(runId, filePath, mark, runId, filePath);
    });
  }

  /**
   * The files that were kept as they were by a run (`own`), or by an earlier one of its chat, and where
   * each really was when it first was.
   */
  filesKept(runId: string): Map<string, { real: string; own: boolean }> {
    const rows = this.db.prepare(`
      SELECT file_path, real_path, session_id = ? AS own FROM file_snapshots
      WHERE session_id = ? OR session_id IN (SELECT run_id FROM chat_runs WHERE at >= ? AND chat_id = (SELECT chat_id FROM chat_runs WHERE run_id = ?))
      ORDER BY timestamp DESC, rowid DESC
    `).all(runId, runId, this.weekAgo(), runId) as Array<{ file_path: string; real_path: string | null; own: number }>;
    const kept = new Map<string, { real: string; own: boolean }>(); // the first one of each comes last, and stays
    for (const r of rows) kept.set(r.file_path, { real: r.real_path ?? r.file_path, own: !!r.own || (kept.get(r.file_path)?.own ?? false) });
    return kept;
  }

  /** A run changed a file that an earlier one of its chat had kept, without keeping it itself: how it found it first, and has left it. */
  fileChanged(runId: string, filePath: string, found: string, mark: string): void {
    this.enqueueWrite(() => {
      this.db.prepare('INSERT INTO files_left (run_id, file_path, mark, found) VALUES (?, ?, ?, ?) ON CONFLICT(run_id, file_path) DO UPDATE SET mark = excluded.mark').run(runId, filePath, mark, found);
    });
  }

  /**
   * One changed while a command of the run was at work that says nothing of it: by the command, or by
   * somebody else meanwhile. `found`: as with fileChanged, where the run has not kept it itself.
   */
  fileUnsure(runId: string, filePath: string, found: string | null, mark: string): void {
    this.enqueueWrite(() => {
      this.db.prepare('INSERT INTO files_left (run_id, file_path, mark, found, mixed) VALUES (?, ?, ?, ?, 2) ON CONFLICT(run_id, file_path) DO UPDATE SET mark = excluded.mark, mixed = CASE mixed WHEN 1 THEN 1 ELSE 2 END').run(runId, filePath, mark, found);
    });
  }

  /**
   * How a run left its files. No `mark` where somebody else's work is in one: it is not the run's alone.
   * `unsure`: the same mark, where there may be. `found`: see fileChanged.
   */
  filesLeft(runId: string): Map<string, { mark?: string; unsure?: string; found?: string }> {
    const rows = this.db.prepare('SELECT file_path, mark, mixed, found FROM files_left WHERE run_id = ?').all(runId) as Array<{ file_path: string; mark: string; mixed: number; found: string | null }>;
    return new Map(rows.map((r) => [r.file_path, { ...(r.mixed === 0 ? { mark: r.mark } : r.mixed === 2 ? { unsure: r.mark } : {}), ...(r.found === null ? {} : { found: r.found }) }]));
  }

  /** Files a run changed, or took away, that nothing was kept of. */
  noteBesides(runId: string, files: Besides[]): void {
    this.db.prepare('UPDATE chat_runs SET besides = ? WHERE run_id = ?').run(JSON.stringify(files), runId);
  }

  /** The runs of a chat in the last week, in the order they were begun. */
  chatRuns(chatId: string): Array<{ runId: string; folder: string; besides: Besides[] }> {
    const rows = this.db.prepare('SELECT run_id, folder, besides FROM chat_runs WHERE chat_id = ? AND at >= ? ORDER BY rowid').all(chatId, this.weekAgo()) as Array<{ run_id: string; folder: string; besides: string | null }>;
    return rows.map((r) => ({ runId: r.run_id, folder: r.folder, besides: r.besides === null ? [] : JSON.parse(r.besides) as Besides[] }));
  }

  forgetChatRuns(chatId: string): void { this.db.prepare('DELETE FROM chat_runs WHERE chat_id = ?').run(chatId); }

  getLatestFileSnapshots(sessionId: string): Array<{ filePath: string } & FileBefore> {
    // Return the earliest snapshot per file — the "before" state used by
    // /rollback. ISO timestamps have millisecond resolution, so two rapid
    // calls can share a timestamp. The inner query picks a single winning
    // row per (session, path) by (timestamp ASC, rowid ASC), then the outer
    // query dedups to that row — avoiding the duplicate-row bug that
    // returned every snapshot for files written in the same millisecond.
    const rows = this.db.prepare(`
      SELECT fs.file_path, fs.content, fs.kind, fs.real_path, fs.mode, fs.linked
      FROM file_snapshots fs
      WHERE fs.session_id = ?
        AND fs.rowid = (
          SELECT fs2.rowid
          FROM file_snapshots fs2
          WHERE fs2.session_id = fs.session_id
            AND fs2.file_path = fs.file_path
          ORDER BY fs2.timestamp ASC, fs2.rowid ASC
          LIMIT 1
        )
    `).all(sessionId) as DbFileSnapshot[];

    return rows.map((r) => ({
      filePath: r.file_path,
      content: r.kind === 'none' ? null : r.kind === 'lost' ? '' : r.kind === 'bytes' ? new Uint8Array(Buffer.from(r.content, 'base64')) : r.content,
      real: r.real_path ?? r.file_path,
      ...(r.mode === null ? {} : { mode: r.mode }),
      ...(r.kind === 'lost' ? { lost: r.content } : {}),
      ...(r.linked ? { linked: true as const } : {}),
    }));
  }

  // ── Model Cache ───────────────────────────────

  upsertCachedModel(model: ModelInfo): void {
    this.db.prepare(`
      INSERT INTO model_cache (id, provider, model_id, name, metadata, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        metadata = excluded.metadata,
        updated_at = excluded.updated_at
    `).run(
      `${model.provider}:${model.id}`,
      model.provider,
      model.id,
      model.name,
      JSON.stringify(model),
      new Date().toISOString(),
    );
  }

  getCachedModels(provider?: ProviderType): ModelInfo[] {
    const rows = provider
      ? this.db.prepare('SELECT metadata FROM model_cache WHERE provider = ?').all(provider) as { metadata: string }[]
      : this.db.prepare('SELECT metadata FROM model_cache').all() as { metadata: string }[];
    return rows.map(r => JSON.parse(r.metadata));
  }

  /**
   * Deletes cached rows for a provider type that no longer exists in
   * `ProviderType`, so it takes a raw string rather than the union.
   *
   * Needed because the cache outlives the code: the REPL's loadCache() only
   * re-discovers when the cache is EMPTY or older than 24h, so rows left
   * behind by a removed provider read as "cache populated" and suppress
   * discovery for the providers that replaced it — `/model` then shows a
   * configured provider with zero models until the rows age out.
   */
  purgeCachedModelsForRetiredProvider(providerType: string): number {
    return this.db.prepare('DELETE FROM model_cache WHERE provider = ?').run(providerType).changes;
  }

  clearModelCache(provider?: ProviderType): void {
    if (provider) {
      this.db.prepare('DELETE FROM model_cache WHERE provider = ?').run(provider);
    } else {
      this.db.prepare('DELETE FROM model_cache').run();
    }
  }

  getCacheAge(): number {
    const row = this.db.prepare('SELECT MIN(updated_at) as oldest FROM model_cache').get() as { oldest: string | null };
    if (!row.oldest) return Infinity;
    return Date.now() - new Date(row.oldest).getTime();
  }

  saveModelProfile(modelId: string, provider: ProviderType, specializations: string[]): void {
    const cacheKey = `${provider}:${modelId}`;
    const existing = this.db.prepare('SELECT metadata FROM model_cache WHERE id = ?').get(cacheKey) as { metadata: string } | undefined;
    const meta: ModelInfo = existing
      ? JSON.parse(existing.metadata) as ModelInfo
      : { id: modelId, provider, name: modelId, contextWindow: 0, isVisionCapable: false, inputCostPer1kTokens: 0, outputCostPer1kTokens: 0, maxOutputTokens: 0, supportsStreaming: false, isLocal: false };
    meta.specializations = specializations;
    this.db.prepare(`
      INSERT INTO model_cache (id, provider, model_id, name, metadata, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET metadata = excluded.metadata, updated_at = excluded.updated_at
    `).run(cacheKey, provider, modelId, meta.name ?? modelId, JSON.stringify(meta), new Date().toISOString());
  }

  getModelProfile(modelId: string, provider: ProviderType): ModelInfo | undefined {
    const row = this.db.prepare('SELECT metadata FROM model_cache WHERE id = ?').get(`${provider}:${modelId}`) as { metadata: string } | undefined;
    return row ? JSON.parse(row.metadata) as ModelInfo : undefined;
  }

  /**
   * Persist a probed capability verdict (currently: native tool support) into
   * the model's cached profile, merging with whatever is already recorded.
   * Read back via getModelProfile — so a model is probed once ever, not once
   * per run.
   */
  saveModelCapability(modelId: string, provider: ProviderType, caps: { supportsToolUse?: boolean }): void {
    const cacheKey = `${provider}:${modelId}`;
    const existing = this.db.prepare('SELECT metadata FROM model_cache WHERE id = ?').get(cacheKey) as { metadata: string } | undefined;
    const meta: ModelInfo = existing
      ? JSON.parse(existing.metadata) as ModelInfo
      : { id: modelId, provider, name: modelId, contextWindow: 0, isVisionCapable: false, inputCostPer1kTokens: 0, outputCostPer1kTokens: 0, maxOutputTokens: 0, supportsStreaming: false, isLocal: false };
    if (caps.supportsToolUse !== undefined) meta.supportsToolUse = caps.supportsToolUse;
    this.db.prepare(`
      INSERT INTO model_cache (id, provider, model_id, name, metadata, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET metadata = excluded.metadata, updated_at = excluded.updated_at
    `).run(cacheKey, provider, modelId, meta.name ?? modelId, JSON.stringify(meta), new Date().toISOString());
  }

  getProfiledModelIds(): string[] {
    const rows = this.db.prepare(
      "SELECT model_id FROM model_cache WHERE json_extract(metadata, '$.specializations') IS NOT NULL"
    ).all() as { model_id: string }[];
    return rows.map(r => r.model_id);
  }

  // ── Tool Result Cache (in-memory, TTL-based) ──────────────────────────
  // Avoids redundant calls for read-only tools within a short window.
  // Not persisted to DB — cleared on process restart.

  private toolResultCache: Map<string, { result: string; expiresAt: number }> = new Map();

  private static CACHEABLE_TOOLS = new Set([
    'file_read', 'file_list',
  ]);

  private static TOOL_TTL_MS: Record<string, number> = {
    file_read:  60_000,
    file_list:  30_000,
  };

  /**
   * Returns a cached tool result, or null if not cached / expired.
   */
  getToolResult(toolName: string, input: Record<string, unknown>): string | null {
    if (!MemoryStore.CACHEABLE_TOOLS.has(toolName)) return null;
    const key = `${toolName}:${JSON.stringify(input)}`;
    const entry = this.toolResultCache.get(key);
    if (!entry || Date.now() > entry.expiresAt) {
      this.toolResultCache.delete(key);
      return null;
    }
    return entry.result;
  }

  /**
   * Stores a tool result in the in-memory cache.
   * Only caches read-only/safe tools (see CACHEABLE_TOOLS).
   */
  setToolResult(toolName: string, input: Record<string, unknown>, result: string): void {
    if (!MemoryStore.CACHEABLE_TOOLS.has(toolName)) return;
    const ttl = MemoryStore.TOOL_TTL_MS[toolName] ?? 30_000;
    this.toolResultCache.set(`${toolName}:${JSON.stringify(input)}`, {
      result,
      expiresAt: Date.now() + ttl,
    });
  }

  /** Invalidate tool cache for a specific tool name, or all tools if omitted. */
  invalidateToolCache(toolName?: string): void {
    if (!toolName) { this.toolResultCache.clear(); return; }
    for (const key of this.toolResultCache.keys()) {
      if (key.startsWith(`${toolName}:`)) this.toolResultCache.delete(key);
    }
  }

  close(): void {
    this.db.close();
  }

  // ── Migration ─────────────────────────────────

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        identity_id TEXT NOT NULL,
        workspace_path TEXT NOT NULL,
        metadata TEXT NOT NULL DEFAULT '{}'
      );

      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        timestamp TEXT NOT NULL,
        tokens TEXT,
        agent_messages TEXT,
        FOREIGN KEY (session_id) REFERENCES sessions(id)
      );

      CREATE INDEX IF NOT EXISTS idx_messages_session ON messages(session_id);

      -- Files sent with a message. Kept before the message exists (uploaded, then
      -- sent), so message_id is null until a run or an import claims it.
      CREATE TABLE IF NOT EXISTS message_attachments (
        id TEXT PRIMARY KEY,
        message_id TEXT,
        session_id TEXT,
        kind TEXT NOT NULL,
        mime TEXT NOT NULL,
        filename TEXT,
        data TEXT NOT NULL,
        size INTEGER NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_message_attachments_message ON message_attachments(message_id);
      CREATE INDEX IF NOT EXISTS idx_message_attachments_session ON message_attachments(session_id);
      CREATE INDEX IF NOT EXISTS idx_messages_content ON messages(content);

      CREATE TABLE IF NOT EXISTS identities (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT,
        avatar TEXT,
        created_at TEXT NOT NULL,
        default_model TEXT,
        system_prompt TEXT,
        is_default INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS scheduled_tasks (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        cron_expression TEXT NOT NULL,
        prompt TEXT NOT NULL,
        identity_id TEXT,
        workspace_path TEXT,
        created_at TEXT NOT NULL,
        last_run TEXT,
        next_run TEXT,
        enabled INTEGER NOT NULL DEFAULT 1
      );

      CREATE TABLE IF NOT EXISTS audit_log (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        timestamp TEXT NOT NULL,
        tier_id TEXT NOT NULL,
        action TEXT NOT NULL,
        details TEXT NOT NULL DEFAULT '{}'
      );

      CREATE INDEX IF NOT EXISTS idx_audit_session ON audit_log(session_id);

      CREATE TABLE IF NOT EXISTS runtime_sessions (
        session_id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        workspace_path TEXT NOT NULL,
        status TEXT NOT NULL,
        started_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        latest_prompt TEXT,
        is_global INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS runtime_nodes (
        tier_id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        parent_id TEXT,
        role TEXT NOT NULL,
        label TEXT NOT NULL,
        status TEXT NOT NULL,
        current_action TEXT,
        progress_pct INTEGER,
        updated_at TEXT NOT NULL,
        workspace_path TEXT,
        is_global INTEGER NOT NULL DEFAULT 0,
        output TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_runtime_nodes_session ON runtime_nodes(session_id);
      CREATE INDEX IF NOT EXISTS idx_runtime_nodes_updated ON runtime_nodes(updated_at);

      CREATE TABLE IF NOT EXISTS runtime_node_logs (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        tier_id TEXT NOT NULL,
        role TEXT NOT NULL,
        label TEXT NOT NULL,
        status TEXT NOT NULL,
        current_action TEXT,
        progress_pct INTEGER,
        timestamp TEXT NOT NULL,
        workspace_path TEXT,
        is_global INTEGER NOT NULL DEFAULT 0,
        output TEXT
      );

      CREATE TABLE IF NOT EXISTS model_cache (
        id TEXT PRIMARY KEY,
        provider TEXT NOT NULL,
        model_id TEXT NOT NULL,
        name TEXT NOT NULL,
        metadata TEXT NOT NULL DEFAULT '{}',
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_runtime_logs_session ON runtime_node_logs(session_id);
      CREATE INDEX IF NOT EXISTS idx_runtime_logs_tier ON runtime_node_logs(tier_id);
      CREATE INDEX IF NOT EXISTS idx_runtime_logs_timestamp ON runtime_node_logs(timestamp);
      CREATE INDEX IF NOT EXISTS idx_runtime_nodes_session_updated ON runtime_nodes(session_id, updated_at);
      CREATE INDEX IF NOT EXISTS idx_runtime_logs_session_timestamp ON runtime_node_logs(session_id, timestamp);

      CREATE TABLE IF NOT EXISTS file_snapshots (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        file_path TEXT NOT NULL,
        content TEXT NOT NULL,
        timestamp TEXT NOT NULL,
        kind TEXT,
        real_path TEXT,
        mode INTEGER,
        linked INTEGER
      );

      CREATE TABLE IF NOT EXISTS chat_runs (
        run_id TEXT PRIMARY KEY,
        chat_id TEXT NOT NULL,
        folder TEXT NOT NULL,
        at TEXT NOT NULL,
        besides TEXT
      );

      CREATE TABLE IF NOT EXISTS files_left (
        run_id TEXT NOT NULL,
        file_path TEXT NOT NULL,
        mark TEXT NOT NULL,
        mixed INTEGER NOT NULL DEFAULT 0,
        found TEXT,
        PRIMARY KEY (run_id, file_path)
      );
    `);
    // They are a run's, not a chat's, and a table that asked for a chat of that id took none of them.
    const files = this.db.prepare("SELECT sql FROM sqlite_master WHERE name = 'file_snapshots'").get() as { sql: string };
    if (files.sql.includes('FOREIGN KEY')) {
      this.db.exec(`
        BEGIN IMMEDIATE;
        ALTER TABLE file_snapshots RENAME TO file_snapshots_former;
        CREATE TABLE file_snapshots (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, file_path TEXT NOT NULL, content TEXT NOT NULL, timestamp TEXT NOT NULL, kind TEXT, real_path TEXT, mode INTEGER, linked INTEGER);
        INSERT INTO file_snapshots (id, session_id, file_path, content, timestamp) SELECT id, session_id, file_path, content, timestamp FROM file_snapshots_former;
        DROP TABLE file_snapshots_former;
        COMMIT;
      `);
    }
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_file_snapshots_session ON file_snapshots(session_id)');

    // Auto-migrate: Add 'output' column if missing
    try { this.db.exec('ALTER TABLE runtime_nodes ADD COLUMN output TEXT'); } catch { /* ignore */ }
    try { this.db.exec('ALTER TABLE runtime_node_logs ADD COLUMN output TEXT'); } catch { /* ignore */ }
    try { this.db.exec('ALTER TABLE messages ADD COLUMN added INTEGER'); } catch { /* it is there */ }
  }

  // ── Deserializers ─────────────────────────────

  private deserializeSession(row: DbSession, messages: StoredMessage[]): Session {
    return {
      id: row.id,
      title: row.title,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      identityId: row.identity_id,
      workspacePath: row.workspace_path,
      messages,
      metadata: JSON.parse(row.metadata) as Session['metadata'],
    };
  }

  private deserializeMessage(row: DbMessage): StoredMessage {
    return {
      id: row.id,
      sessionId: row.session_id,
      role: row.role as StoredMessage['role'],
      content: row.content,
      timestamp: row.timestamp,
      tokens: row.tokens ? JSON.parse(row.tokens) : undefined,
      agentMessages: row.agent_messages ? JSON.parse(row.agent_messages) : undefined,
      ...(row.added ? { added: true } : {}),
    };
  }

  private deserializeIdentity(row: DbIdentity): Identity {
    return {
      id: row.id,
      name: row.name,
      description: row.description ?? undefined,
      avatar: row.avatar ?? undefined,
      createdAt: row.created_at,
      defaultModel: row.default_model ?? undefined,
      systemPrompt: row.system_prompt ?? undefined,
      isDefault: row.is_default === 1,
    };
  }

  private deserializeScheduledTask(row: DbScheduledTask): ScheduledTask {
    return {
      id: row.id,
      name: row.name,
      cronExpression: row.cron_expression,
      prompt: row.prompt,
      identityId: row.identity_id ?? undefined,
      workspacePath: row.workspace_path ?? undefined,
      createdAt: row.created_at,
      lastRun: row.last_run ?? undefined,
      nextRun: row.next_run ?? undefined,
      enabled: row.enabled === 1,
    };
  }
}

// ── DB Row Types ──────────────────────────────

interface DbSession {
  id: string; title: string; created_at: string; updated_at: string;
  identity_id: string; workspace_path: string; metadata: string;
}
interface DbMessage {
  id: string; session_id: string; role: string; content: string;
  timestamp: string; tokens: string | null; agent_messages: string | null; added: number | null;
}
interface DbIdentity {
  id: string; name: string; description: string | null; avatar: string | null;
  created_at: string; default_model: string | null; system_prompt: string | null; is_default: number;
}
interface DbScheduledTask {
  id: string; name: string; cron_expression: string; prompt: string;
  identity_id: string | null; workspace_path: string | null;
  created_at: string; last_run: string | null; next_run: string | null; enabled: number;
}
interface DbAudit { id: string; session_id: string; timestamp: string; tier_id: string; action: string; details: string; }
interface DbFileSnapshot { id: string; session_id: string; file_path: string; content: string; timestamp: string; kind: string | null; real_path: string | null; mode: number | null; linked: number | null }
interface DbRuntimeSession {
  session_id: string; title: string; workspace_path: string; status: string;
  started_at: string; updated_at: string; latest_prompt: string | null; is_global: number;
}
interface DbRuntimeNode {
  tier_id: string; session_id: string; parent_id: string | null; role: string;
  label: string; status: string; current_action: string | null; progress_pct: number | null;
  updated_at: string; workspace_path: string | null; is_global: number; output: string | null;
}
interface DbRuntimeNodeLog {
  id: string; session_id: string; tier_id: string; role: string; label: string;
  status: string; current_action: string | null; progress_pct: number | null; timestamp: string;
  workspace_path: string | null; is_global: number; output: string | null;
}

const IMPORTED_IMAGE_MIMES: ReadonlySet<string> = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

/** A file carried in an export bundle, checked before it's kept; null when it isn't one. */
function importedAttachment(raw: unknown): NewMessageAttachment | null {
  const a = (raw ?? {}) as Record<string, unknown>;
  const filename = typeof a['filename'] === 'string' ? a['filename'].slice(0, 200) : null;
  const data = a['data'];
  if (typeof data !== 'string' || !data) return null;
  if (a['kind'] === 'image') {
    const mime = a['mime'];
    if (typeof mime !== 'string' || !IMPORTED_IMAGE_MIMES.has(mime) || data.length > 7_000_000 || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) return null;
    return { kind: 'image', mime, filename, data };
  }
  if (a['kind'] === 'document' && data.length <= 8_000_000) return { kind: 'document', filename: filename ?? 'document', text: data };
  return null;
}
