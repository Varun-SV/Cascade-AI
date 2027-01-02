// ─────────────────────────────────────────────
//  Cascade Cloud Server — SQLite Store
// ─────────────────────────────────────────────
//
// Per-tenant data lives here (users, conversations, messages, usage). This
// is intentionally separate from ~/.cascade-ai/* — that store is
// machine-global and single-tenant by design (see src/config/global-credentials.ts);
// a hosted multi-tenant server must never read or write it.

import { ProjectStore } from './projects.js';
import { PushStore } from './push.js';
import { ScheduleStore } from './schedules.js';
import { ShareStore } from './shares.js';
import Database from 'better-sqlite3';
import path from 'node:path';
import fs from 'node:fs';
import { SqliteVectorStore, mcpServerPrefix, type SteerUpdate } from '#cascade-ai';
import { randomUUID } from 'node:crypto';
import {
  deviceRunSpendId,
  legacyCliRunCost,
  spendEntryFromRun,
  type SpendChatRow, type SpendEntry, type SpendSource, type SpendTotals,
} from './spend.js';

/**
 * Where a user's runs get a browser: one of their own devices through the relay (the
 * default), their own CDP endpoint, or their desktop app, which the web hands the chat to.
 */
export const BROWSER_SOURCES = ['device', 'endpoint', 'desktop'] as const;
export type BrowserSource = (typeof BROWSER_SOURCES)[number];
/** `deviceId`: the paired device browser runs use, or null for whichever was online most recently. */
export interface BrowserPrefs { source: BrowserSource; endpointEnc: string | null; endpointHost: string | null; deviceId: string | null }

export type OAuthProvider = 'github' | 'google' | 'dev';

export type RelayDeviceKind = 'cli' | 'extension' | 'desktop';
/** A device registered to serve its user's runs a browser. The key is public. */
export interface RelayDevice {
  id: string;
  userId: string;
  name: string;
  kind: RelayDeviceKind;
  /** Ed25519, SPKI, base64url. */
  publicKey: string;
  createdAt: number;
  lastSeenAt: number | null;
}
interface RelayDeviceRow { id: string; user_id: string; name: string; kind: string; public_key: string; created_at: number; last_seen_at: number | null }
function relayDeviceFromRow(r: RelayDeviceRow): RelayDevice {
  return { id: r.id, userId: r.user_id, name: r.name, kind: r.kind as RelayDeviceKind, publicKey: r.public_key, createdAt: r.created_at, lastSeenAt: r.last_seen_at };
}

/** An outside app's access to /v1: an API key the user made, or an app they signed in to with Cascade. */
export interface AppGrant {
  id: string;
  kind: 'key' | 'app';
  /** The key's name, or the name the app registered (self-declared). */
  name: string;
  /** A key's last four characters, to tell keys apart. Empty for an app. */
  hint: string;
  /** For an app: the host it signs in back to, which is what identifies it. */
  host: string | null;
  createdAt: number;
  lastUsedAt: number | null;
}
interface AppGrantRow { id: string; kind: string; name: string; key_hint: string | null; created_at: number; last_used_at: number | null; redirect_uris?: string | null }
function appGrantFromRow(r: AppGrantRow): AppGrant {
  let host: string | null = null;
  if (r.redirect_uris) {
    try { host = new URL((JSON.parse(r.redirect_uris) as string[])[0]!).host; } catch { host = null; }
  }
  return { id: r.id, kind: r.kind === 'app' ? 'app' : 'key', name: r.name, hint: r.key_hint ?? '', host, createdAt: r.created_at, lastUsedAt: r.last_used_at };
}

/** An app registered for "Sign in with Cascade". */
export interface AppClient { id: string; name: string; redirectUris: string[]; createdAt: number }

export interface CloudUser {
  id: string;
  provider: OAuthProvider;
  providerId: string;
  email: string | null;
  name: string | null;
  avatar: string | null;
  plan: string;
  /** Razorpay subscription id backing a paid plan, or null. */
  subscriptionId: string | null;
  /** Razorpay subscription status (active/cancelled/…), or null. */
  subscriptionStatus: string | null;
  /** Unix seconds — end of the current billing period, or null. */
  subscriptionCurrentEnd: number | null;
  createdAt: number;
  /**
   * Set when the operator gives this account Pro (COMPLIMENTARY_PRO): `plan` then reads
   * 'pro', and this is the plan billing has stored, which is what billing writes back.
   */
  billedPlan?: string;
}

/**
 * The accounts COMPLIMENTARY_PRO names: `github:<id>`, `google:<id>` or a Cascade user id,
 * separated by commas or spaces. Anything else is ignored, so a typo gives nobody Pro.
 */
export function complimentaryProAccounts(value: string | undefined): Set<string> {
  const out = new Set<string>();
  for (const raw of (value ?? '').split(/[\s,]+/)) {
    const entry = raw.trim();
    const m = /^(github|google):([A-Za-z0-9_.-]{1,128})$/i.exec(entry);
    if (m) out.add(`${m[1]!.toLowerCase()}:${m[2]}`);
    else if (/^[A-Za-z0-9_-]{8,64}$/.test(entry)) out.add(entry);
  }
  return out;
}

/** As much of a new answer as the list of chats has: a line or two, once its markup is gone. */
const SAID_CHARS = 400;

export interface CloudConversation {
  id: string;
  userId: string;
  title: string | null;
  skillId: string | null;
  /** Branching: leaf of the currently-selected path (null for an empty chat). */
  activeLeafId: string | null;
  projectId: string | null;
  /** A run ended in it, and its owner has not looked since. */
  unseen: boolean;
  /** That run stopped with a problem. */
  failed?: boolean;
  /** How its new answer begins, in the list of chats. */
  said?: string;
  createdAt: number;
  updatedAt: number;
}

export interface CloudMessage {
  id: string;
  conversationId: string;
  /** Branching: the message this replies to (null = a root turn). */
  parentId: string | null;
  role: string;
  content: string;
  model: string | null;
  /** Tier that produced this assistant message: 'T1' | 'T2' | 'T3'. */
  tier: string | null;
  /** JSON-encoded run-explorer report (decisions, savings, per-tier cost). */
  why: string | null;
  costUsd: number | null;
  createdAt: number;
  /** A reply from a run the user stopped: what it had written by then. */
  cancelled?: true;
  /** What the user said to the run while it was writing this reply, and what came of it. */
  steered?: SteerUpdate[];
}

export interface CloudMemory {
  id: string;
  userId: string;
  content: string;
  /** Optional user-assigned bucket (e.g. STACK / STYLE / PROJECT). */
  category: string | null;
  /**
   * How long this fact is expected to hold.
   *
   *   permanent — stable across every chat: who they are, what they prefer,
   *               how they want to be addressed. Worth carrying forever.
   *   volatile  — true right now and probably not next month: the project in
   *               flight, the current sprint, what they're mid-way through.
   *
   * The split exists because these two want opposite handling. A permanent
   * fact going stale is rare and cheap; a volatile one going stale is the
   * normal case and actively misleads. Keeping them in one undifferentiated
   * list meant the model could not tell "I am a Python developer" from
   * "I am debugging the auth timeout today", and neither could the user.
   */
  durability: MemoryDurability;
  createdAt: number;
  updatedAt: number;
  /**
   * The person's own words it rests on, and the chat each is from: what a memory
   * built from chats was drawn from, and more as later chats say it again. Empty
   * for one typed by hand.
   */
  evidence: MemoryEvidenceRow[];
  /** How it came to be: typed ('manual'), from a remembered session ('session'), built from chats ('chats'), imported ('import'). */
  source: string;
  /** Its earlier wordings, oldest first, when a later chat revised it. */
  revisions: Array<{ content: string; at: number }>;
}

export interface MemoryEvidenceRow { conversationId: string; quote: string; at: number }

export type MemoryDurability = 'permanent' | 'volatile';

/** Evidence and revisions kept per memory, at most: enough to show, never a second copy of the chats. */
const MAX_MEMORY_EVIDENCE = 12;
const MAX_MEMORY_REVISIONS = 10;

export interface CloudSkill {
  id: string;
  userId: string;
  name: string;
  description: string;
  systemPrompt: string;
  /** How many runs have used this skill (drives the "used N×" badge). */
  usageCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface CloudAttachment {
  id: string;
  userId: string;
  messageId: string | null;
  kind: string; // 'image' | 'document'
  mime: string;
  path: string;
  /** Original upload filename (documents) — shown as a chip in the transcript. */
  filename: string | null;
  /** Extracted-text length for documents (0/null for images). Lets the client
   *  show "12k chars" without shipping the whole extracted body. */
  charCount: number | null;
  createdAt: number;
}

interface DbUserRow {
  id: string;
  provider: string;
  provider_id: string;
  email: string | null;
  name: string | null;
  avatar: string | null;
  plan: string;
  subscription_id: string | null;
  subscription_status: string | null;
  subscription_current_end: number | null;
  created_at: number;
}

interface DbConversationRow {
  id: string;
  user_id: string;
  title: string | null;
  skill_id: string | null;
  active_leaf_id: string | null;
  project_id?: string | null;
  unseen?: number;
  created_at: number;
  updated_at: number;
}

interface DbMemoryRow {
  id: string;
  user_id: string;
  content: string;
  category: string | null;
  durability: string | null;
  created_at: number;
  updated_at: number;
  evidence?: string | null;
  source?: string | null;
  revisions?: string | null;
}

interface DbSkillRow {
  id: string;
  user_id: string;
  name: string;
  description: string;
  system_prompt: string;
  usage_count: number;
  created_at: number;
  updated_at: number;
}

interface DbAttachmentRow {
  id: string;
  user_id: string;
  message_id: string | null;
  kind: string;
  mime: string;
  path: string;
  filename: string | null;
  extracted_text: string | null;
  char_count: number | null;
  created_at: number;
}

/** A remote MCP server / app connector, as exposed to the client (auth redacted). */
/** A stored JSON array of strings, tolerant of null/garbage from older rows. */
function parseStringArray(json: string | null | undefined): string[] {
  if (!json) return [];
  try {
    const v: unknown = JSON.parse(json);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export interface CloudMcpServer {
  id: string;
  userId: string;
  name: string;
  url: string;
  /** True when an auth header is stored — the header value itself is never sent. */
  hasAuth: boolean;
  /** Connector-catalog id when this came from a preset (e.g. 'github'); else null. */
  connectorId: string | null;
  enabled: boolean;
  createdAt: number;
  /** Registered tool names (`mcp__server__tool`) the user switched OFF for this
   *  server. A DENY list, so tools the server adds later are available by
   *  default rather than frozen at the shape it had when last inspected. */
  disabledTools: string[];
}

interface DbMcpServerRow {
  id: string;
  user_id: string;
  name: string;
  url: string;
  headers_json: string | null;
  connector_id: string | null;
  enabled: number;
  created_at: number;
  oauth_json?: string | null;
  grant_version: number;
  disabled_tools_json?: string | null;
}

export interface CloudFile {
  id: string;
  userId: string;
  conversationId: string | null;
  name: string;
  mime: string;
  size: number;
  createdAt: number;
}

interface DbFileRow {
  id: string;
  user_id: string;
  conversation_id: string | null;
  name: string;
  mime: string;
  size: number;
  created_at: number;
}

/**
 * A generated image/video the user has not saved. Identical to CloudFile plus
 * `expiresAt` — the client renders it with the same card, just badged as
 * temporary.
 */
export interface CloudPendingMedia extends CloudFile {
  /** Epoch ms after which the row + its bytes are swept. */
  expiresAt: number;
}

interface DbPendingMediaRow extends DbFileRow {
  expires_at: number;
}

interface DbMessageRow {
  id: string;
  conversation_id: string;
  parent_id: string | null;
  role: string;
  content: string;
  model: string | null;
  tier: string | null;
  why_json: string | null;
  cost_usd: number | null;
  created_at: number;
  /** 1 for a reply from a run the user stopped. */
  cancelled?: number | null;
  steered_json?: string | null;
}

/** Something that waited for its turn has had it, or was taken back (see `waited` in addMessage). */
export class NotWaitingError extends Error {
  constructor() { super('This message was already sent or removed in another tab.'); }
}

/** How many of a chat's messages that were taken back are remembered, by name. */
const MAX_TAKEN_BACK = 200;

export class CloudStore {
  private db: Database.Database;
  readonly projects: ProjectStore;
  readonly shares: ShareStore;
  readonly schedules: ScheduleStore;
  readonly push: PushStore;
  private _vectorStore: SqliteVectorStore | undefined;

  /** Accounts on complimentary Pro (COMPLIMENTARY_PRO): see complimentaryProAccounts. */
  private complimentaryPro = new Set<string>();

  /** Gives these accounts Pro without touching their stored plan; an empty set ends it. */
  setComplimentaryPro(accounts: ReadonlySet<string>): void {
    this.complimentaryPro = new Set(accounts);
  }

  constructor(dbPath: string) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new Database(dbPath, { timeout: 5000 });
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('foreign_keys = ON');
    this.db.pragma('synchronous = NORMAL');
    // SQLite's own lower() and LIKE fold ASCII only; chat search folds every
    // script ("Überblick", "Обзор") the way the browser's toLowerCase() does.
    this.db.function('fold_case', { deterministic: true }, (v: unknown) => (typeof v === 'string' ? v.toLowerCase() : null));
    this.migrate();
    this.projects = new ProjectStore(this.db);
    this.shares = new ShareStore(this.db);
    this.schedules = new ScheduleStore(this.db);
    this.push = new PushStore(this.db);
  }

  /** Hybrid vector store over this tenant DB (document RAG). Chunks are
   *  namespaced by userId, so one store serves every tenant safely. Lazily
   *  built so the kb_* tables are only created when retrieval is first used. */
  getVectorStore(): SqliteVectorStore {
    if (!this._vectorStore) this._vectorStore = new SqliteVectorStore(this.db);
    return this._vectorStore;
  }

  close(): void {
    this.db.close();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        provider TEXT NOT NULL,
        provider_id TEXT NOT NULL,
        email TEXT,
        name TEXT,
        avatar TEXT,
        plan TEXT NOT NULL DEFAULT 'free',
        created_at INTEGER NOT NULL,
        UNIQUE(provider, provider_id)
      );

      CREATE TABLE IF NOT EXISTS conversations (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        title TEXT,
        -- Message branching: the leaf of the currently-selected path through the
        -- conversation tree. Rendering + history follow parent_id up from here.
        active_leaf_id TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_conversations_user ON conversations(user_id);

      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        -- Branching: the message this one replies to (NULL = a root turn).
        -- Editing a prompt or regenerating a reply creates a *sibling* (same
        -- parent) instead of overwriting, so old and new answers both survive.
        parent_id TEXT,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        model TEXT,
        cost_usd REAL,
        created_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_messages_conversation ON messages(conversation_id);

      CREATE TABLE IF NOT EXISTS usage (
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        date TEXT NOT NULL,
        runs INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (user_id, date)
      );

      CREATE TABLE IF NOT EXISTS memories (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        content TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_memories_user ON memories(user_id);

      -- Per-message thumbs up/down. One row per (user, message): re-voting
      -- REPLACEs rather than accumulating, so a mind changed twice is still one
      -- opinion. Deliberately stores no message text — the verdict and the model
      -- that earned it are the whole signal, and keeping content here would put
      -- conversation data in a second place with different retention.
      CREATE TABLE IF NOT EXISTS message_feedback (
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
        conversation_id TEXT NOT NULL,
        verdict TEXT NOT NULL CHECK (verdict IN ('good','bad')),
        model TEXT,
        tier TEXT,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, message_id)
      );

      CREATE INDEX IF NOT EXISTS idx_feedback_model ON message_feedback(model, verdict);

      CREATE TABLE IF NOT EXISTS attachments (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        message_id TEXT REFERENCES messages(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        mime TEXT NOT NULL,
        path TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_attachments_message ON attachments(message_id);
      CREATE INDEX IF NOT EXISTS idx_attachments_user ON attachments(user_id);

      CREATE TABLE IF NOT EXISTS skills (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        system_prompt TEXT NOT NULL,
        usage_count INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_skills_user ON skills(user_id);

      -- Remote MCP servers + app connectors a user has added. headers_json
      -- carries auth (bearer token / API key) and is NEVER returned to the
      -- client; only a redacted "has auth" flag is exposed.
      CREATE TABLE IF NOT EXISTS mcp_servers (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        url TEXT NOT NULL,
        headers_json TEXT,
        connector_id TEXT,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_mcp_servers_user ON mcp_servers(user_id);

      -- Native (desktop/CLI) refresh tokens. Only the hash is stored; tokens
      -- rotate on use (single-use) and are revoked on logout.
      CREATE TABLE IF NOT EXISTS native_refresh_tokens (
        token_hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        revoked INTEGER NOT NULL DEFAULT 0,
        last_used_at INTEGER
      );

      CREATE INDEX IF NOT EXISTS idx_refresh_user ON native_refresh_tokens(user_id);

      -- In-flight native sign-in artifacts (the loopback state and the one-time
      -- code). Short-lived and create-once/consume-once, but they must outlive a
      -- process restart: a redeploy between the browser finishing OAuth and the
      -- desktop app redeeming its code used to drop them, failing sign-in with
      -- an invalid_grant. Rows are deleted on consumption and swept when expired.
      CREATE TABLE IF NOT EXISTS native_auth_flows (
        kind TEXT NOT NULL,
        key TEXT NOT NULL,
        data TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        PRIMARY KEY (kind, key)
      );

      CREATE INDEX IF NOT EXISTS idx_native_flows_expiry ON native_auth_flows(expires_at);

      -- Key sync: one end-to-end-encrypted settings envelope per user. The blob
      -- is opaque ciphertext ({ciphertext,salt,iv} base64) encrypted on the
      -- user's device with a passphrase we never see; the server is a relay and
      -- CANNOT decrypt it. Replaces the old Google Drive appData sync.
      CREATE TABLE IF NOT EXISTS user_secrets (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        blob TEXT NOT NULL,
        version INTEGER NOT NULL DEFAULT 1,
        updated_at INTEGER NOT NULL
      );

      -- Cascade Files: content the user chose to save from a run, on the
      -- per-tenant volume. The bytes live at <tenant>/files/<id>; this row is the
      -- source of truth for quota accounting.
      CREATE TABLE IF NOT EXISTS files (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        conversation_id TEXT,
        name TEXT NOT NULL,
        mime TEXT NOT NULL,
        size INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_files_user ON files(user_id);

      -- Pending media: an image/video a run just generated that the user has
      -- NOT chosen to keep. Same shape as the files table (deliberately —
      -- saving one promotes the row into files keeping its id, so the
      -- ![alt](/api/files/:id) the model already wrote survives the save),
      -- with an expiry: the bytes
      -- live at <tenant>/tmp-media/<id> and are swept once expires_at passes.
      -- These rows are NOT counted by sumUserFileBytes, so generated media
      -- never touches the plan's storage quota until it is explicitly saved.
      CREATE TABLE IF NOT EXISTS pending_media (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        conversation_id TEXT,
        name TEXT NOT NULL,
        mime TEXT NOT NULL,
        size INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_pending_media_user ON pending_media(user_id);
      CREATE INDEX IF NOT EXISTS idx_pending_media_expiry ON pending_media(expires_at);

      -- Browser relay: a user's own devices that may serve a run a browser.
      -- Only the PUBLIC key is here. The private key never leaves the device,
      -- so nothing in this table lets the server (or a copy of this database)
      -- act as a device. A revoked row is kept, so its id is never reissued.
      CREATE TABLE IF NOT EXISTS relay_devices (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        kind TEXT NOT NULL,
        public_key TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        last_seen_at INTEGER,
        revoked_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_relay_devices_user ON relay_devices(user_id);

      -- Browser relay: grant nonces already claimed. The PRIMARY KEY is the
      -- whole mechanism: of any number of concurrent claims for one grant,
      -- across every process sharing this database, exactly one insert lands.
      CREATE TABLE IF NOT EXISTS relay_nonces (
        key TEXT PRIMARY KEY,
        expires_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_relay_nonces_expiry ON relay_nonces(expires_at);

      -- Outside apps' access to the OpenAI-compatible API (/v1) and nothing
      -- else: never the account API, chats, memories or the socket. A grant is
      -- an API key the user made. Only the key's SHA-256 is stored, with its
      -- last four characters to tell keys apart in the list.
      CREATE TABLE IF NOT EXISTS app_grants (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        name TEXT NOT NULL,
        key_hash TEXT UNIQUE,
        key_hint TEXT,
        created_at INTEGER NOT NULL,
        last_used_at INTEGER,
        revoked_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_app_grants_user ON app_grants(user_id);

      -- "Sign in with Cascade": apps that registered themselves (OAuth dynamic
      -- client registration, public clients with PKCE). A name and the exact
      -- addresses a sign-in may return to; nothing secret.
      CREATE TABLE IF NOT EXISTS app_clients (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        redirect_uris TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      -- Tokens of a signed-in app's grant. Only hashes. A refresh token is
      -- single-use: used_at is set when it is exchanged, and a second exchange
      -- revokes the whole grant (it was copied).
      CREATE TABLE IF NOT EXISTS app_tokens (
        token_hash TEXT PRIMARY KEY,
        grant_id TEXT NOT NULL REFERENCES app_grants(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        used_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_app_tokens_grant ON app_tokens(grant_id);

      -- Provider keys a user chose to save for outside apps' /v1 runs. The
      -- blob is AES-256-GCM under APP_PROVIDER_KEYS_SECRET (secrets.ts); the
      -- summary is what the list shows (type, label, last four characters).
      CREATE TABLE IF NOT EXISTS app_provider_keys (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        blob TEXT NOT NULL,
        summary TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS huggingface_accounts (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        blob TEXT NOT NULL
      );

      -- A person's own GitHub Copilot plan (copilot.ts). The blob is their GitHub token,
      -- AES-256-GCM; null once GitHub no longer renews it, with the login kept to say whose it was.
      CREATE TABLE IF NOT EXISTS copilot_accounts (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        login TEXT NOT NULL,
        blob TEXT,
        updated_at INTEGER NOT NULL
      );
    `);

    // Additive columns — ALTER ... ADD COLUMN throws if the column already
    // exists, so guard on the current schema (this migrate() runs every boot).
    const hasCol = (table: string, col: string) =>
      (this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).some((c) => c.name === col);
    if (!hasCol('conversations', 'skill_id')) this.db.exec('ALTER TABLE conversations ADD COLUMN skill_id TEXT');
    if (!hasCol('conversations', 'unseen')) this.db.exec('ALTER TABLE conversations ADD COLUMN unseen INTEGER NOT NULL DEFAULT 0');
    // The registered app a signed-in grant belongs to (null for an API key).
    if (!hasCol('app_grants', 'client_id')) this.db.exec('ALTER TABLE app_grants ADD COLUMN client_id TEXT');
    // Browser sessions opened per day, beside the runs counted on the same row.
    if (!hasCol('usage', 'browser_sessions')) {
      this.db.exec('ALTER TABLE usage ADD COLUMN browser_sessions INTEGER NOT NULL DEFAULT 0');
    }
    // Run-explorer: which tier answered + the JSON /why report.
    if (!hasCol('messages', 'tier')) this.db.exec('ALTER TABLE messages ADD COLUMN tier TEXT');
    if (!hasCol('messages', 'why_json')) this.db.exec('ALTER TABLE messages ADD COLUMN why_json TEXT');
    // Per-user memory categories (STACK/STYLE/PROJECT/…).
    if (!hasCol('memories', 'category')) this.db.exec('ALTER TABLE memories ADD COLUMN category TEXT');
    // Existing memories were typed by hand by the user, who would not have
    // saved something they expected to expire — so they back-fill as permanent.
    // NULL is read as permanent too, which keeps a pre-migration row honest.
    if (!hasCol('memories', 'durability')) this.db.exec('ALTER TABLE memories ADD COLUMN durability TEXT');
    // Memories as evidence-backed claims: the person's words each rests on, how it
    // came to be, and its earlier wordings. JSON; NULL for rows from before.
    if (!hasCol('memories', 'evidence')) this.db.exec('ALTER TABLE memories ADD COLUMN evidence TEXT');
    if (!hasCol('memories', 'source')) this.db.exec('ALTER TABLE memories ADD COLUMN source TEXT');
    if (!hasCol('memories', 'revisions')) this.db.exec('ALTER TABLE memories ADD COLUMN revisions TEXT');
    // Document attachments: original filename + extracted text (parsed at upload)
    // so a run injects the text without re-parsing, plus a char count for display.
    if (!hasCol('attachments', 'filename')) this.db.exec('ALTER TABLE attachments ADD COLUMN filename TEXT');
    if (!hasCol('attachments', 'extracted_text')) this.db.exec('ALTER TABLE attachments ADD COLUMN extracted_text TEXT');
    if (!hasCol('attachments', 'char_count')) this.db.exec('ALTER TABLE attachments ADD COLUMN char_count INTEGER');
    // Razorpay subscription state.
    if (!hasCol('users', 'subscription_id')) this.db.exec('ALTER TABLE users ADD COLUMN subscription_id TEXT');
    if (!hasCol('users', 'subscription_status')) this.db.exec('ALTER TABLE users ADD COLUMN subscription_status TEXT');
    if (!hasCol('users', 'subscription_current_end')) this.db.exec('ALTER TABLE users ADD COLUMN subscription_current_end INTEGER');
    // MCP OAuth: the server's encrypted OAuth state (tokens + client reg + AS url).
    if (!hasCol('mcp_servers', 'oauth_json')) this.db.exec('ALTER TABLE mcp_servers ADD COLUMN oauth_json TEXT');
    // The row ID plus this version identifies one grant across token rotations.
    if (!hasCol('mcp_servers', 'grant_version')) this.db.exec('ALTER TABLE mcp_servers ADD COLUMN grant_version INTEGER NOT NULL DEFAULT 0');
    // Per-tool selection: which of this server's tools the user switched off.
    if (!hasCol('mcp_servers', 'disabled_tools_json')) {
      this.db.exec('ALTER TABLE mcp_servers ADD COLUMN disabled_tools_json TEXT');
      // Adding the column is not enough. Rows predating it may already hold two
      // servers whose names SANITIZE to the same prefix (`foo bar` / `foo@bar`),
      // and uniqueMcpServerName only guards future inserts. Left alone, their
      // tools would keep registering under identical `mcp__foo_bar__…` names
      // and listDisabledMcpTools would union their selections — a checkbox on
      // either legacy connection silently switching the tool off for both.
      // Runs once, on the same one-shot guard as the column itself.
      this.disambiguateMcpServerNames();
    }

    // Message branching (conversation tree). Introduced together — back-fill runs
    // exactly once, when parent_id first appears, over the pre-existing flat data:
    // every message's parent becomes its predecessor in the same conversation (a
    // linear chain), and each conversation's active leaf becomes its last message.
    // Guarding on the column's absence makes this a one-shot, idempotent step.
    if (!hasCol('messages', 'parent_id')) {
      this.db.exec('ALTER TABLE messages ADD COLUMN parent_id TEXT');
      this.db.exec(`
        WITH ordered AS (
          SELECT id, LAG(id) OVER (
            PARTITION BY conversation_id ORDER BY created_at ASC, rowid ASC
          ) AS prev
          FROM messages
        )
        UPDATE messages SET parent_id = ordered.prev
        FROM ordered
        WHERE ordered.id = messages.id AND messages.parent_id IS NULL;
      `);
    }
    if (!hasCol('conversations', 'active_leaf_id')) {
      this.db.exec('ALTER TABLE conversations ADD COLUMN active_leaf_id TEXT');
      this.db.exec(`
        WITH last AS (
          SELECT conversation_id, id, ROW_NUMBER() OVER (
            PARTITION BY conversation_id ORDER BY created_at DESC, rowid DESC
          ) AS rn
          FROM messages
        )
        UPDATE conversations SET active_leaf_id = last.id
        FROM last
        WHERE last.conversation_id = conversations.id AND last.rn = 1
          AND conversations.active_leaf_id IS NULL;
      `);
    }
    // Index the branching pointer once the column is guaranteed to exist (fresh
    // installs get it from CREATE TABLE, upgrades from the ALTER above).
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_messages_parent ON messages(parent_id)');

    this.migrateSpendLedger();
    // Where each user's runs get a browser, and their own endpoint, encrypted (user-endpoint.ts).
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS user_browser (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        source TEXT NOT NULL DEFAULT 'device',
        endpoint_enc TEXT,
        endpoint_host TEXT,
        updated_at INTEGER NOT NULL
      );
    `);
    // The device browser runs use, when the user picked one (null: the most recent online).
    if (!(this.db.prepare('PRAGMA table_info(user_browser)').all() as Array<{ name: string }>).some((c) => c.name === 'device_id')) {
      this.db.exec('ALTER TABLE user_browser ADD COLUMN device_id TEXT');
    }
  }

  // ── Where a user's runs get a browser ─────────

  getBrowserPrefs(userId: string): BrowserPrefs {
    const row = this.db.prepare('SELECT source, endpoint_enc, endpoint_host, device_id FROM user_browser WHERE user_id = ?').get(userId) as
      { source: string; endpoint_enc: string | null; endpoint_host: string | null; device_id: string | null } | undefined;
    const source = row && (BROWSER_SOURCES as readonly string[]).includes(row.source) ? (row.source as BrowserSource) : 'device';
    return { source, endpointEnc: row?.endpoint_enc ?? null, endpointHost: row?.endpoint_host ?? null, deviceId: row?.device_id ?? null };
  }

  /** The paired device browser runs use, or null for whichever was online most recently. */
  setBrowserDevice(userId: string, deviceId: string | null, now = Date.now()): void {
    this.db.prepare(
      `INSERT INTO user_browser (user_id, device_id, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET device_id = excluded.device_id, updated_at = excluded.updated_at`,
    ).run(userId, deviceId, now);
  }

  setBrowserSource(userId: string, source: BrowserSource, now = Date.now()): void {
    this.db.prepare(
      `INSERT INTO user_browser (user_id, source, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET source = excluded.source, updated_at = excluded.updated_at`,
    ).run(userId, source, now);
  }

  /** Stores the endpoint (already encrypted) and its host, or clears both with nulls. */
  setBrowserEndpoint(userId: string, enc: string | null, host: string | null, now = Date.now()): void {
    this.db.prepare(
      `INSERT INTO user_browser (user_id, endpoint_enc, endpoint_host, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET endpoint_enc = excluded.endpoint_enc, endpoint_host = excluded.endpoint_host,
         updated_at = excluded.updated_at`,
    ).run(userId, enc, host, now);
  }

  /**
   * The spend & savings ledger: one row per run, and one per tier and model it
   * spent on. It deliberately has no link to messages or conversations that
   * would delete it with them: a deleted chat's money was still spent. Only the
   * user's own deletion removes it.
   *
   * Created together with a one-time back-fill from the replies already stored,
   * inside one transaction, so a crash part-way leaves neither behind and the
   * next boot simply tries again. Runs whose chat was deleted before the ledger
   * existed cannot be recovered: nothing of them is left to read.
   */
  private hasColumn(table: string, col: string): boolean {
    return (this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).some((c) => c.name === col);
  }

  private migrateSpendLedger(): void {
    // The device's id for the run a synced reply came from, so the same turn
    // sent twice (a retry after a lost response) is added once.
    if (!this.hasColumn('messages', 'client_run_id')) {
      this.db.exec('ALTER TABLE messages ADD COLUMN client_run_id TEXT');
    }
    this.db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_client_run
      ON messages(conversation_id, client_run_id) WHERE client_run_id IS NOT NULL`);
    // A reply from a run the user stopped keeps saying so after a reload.
    if (!this.hasColumn('messages', 'cancelled')) this.db.exec('ALTER TABLE messages ADD COLUMN cancelled INTEGER');
    // What the user said to the run while it was writing the reply.
    if (!this.hasColumn('messages', 'steered_json')) this.db.exec('ALTER TABLE messages ADD COLUMN steered_json TEXT');
    // Something said to a run that then became a turn of its own, by its name: one turn, whichever tab sends it.
    if (!this.hasColumn('messages', 'waited_id')) this.db.exec('ALTER TABLE messages ADD COLUMN waited_id TEXT');
    this.db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_waited
      ON messages(conversation_id, waited_id) WHERE waited_id IS NOT NULL`);
    // Those taken back before their turn, by name: a tab that was away may still have them on its list.
    if (!this.hasColumn('conversations', 'taken_back_json')) this.db.exec('ALTER TABLE conversations ADD COLUMN taken_back_json TEXT');
    // The last running total an old CLI sent for this chat (see appendTurn),
    // kept apart from its messages so deleting a reply cannot lower it.
    if (!this.hasColumn('conversations', 'legacy_cli_total')) {
      this.db.exec('ALTER TABLE conversations ADD COLUMN legacy_cli_total REAL');
      // Seeded from each chat's newest such reply as it stands now, so a reply
      // deleted after the upgrade cannot lower the total the next sync is
      // measured against.
      if (this.hasColumn('messages', 'cost_usd')) {
        this.db.exec(`UPDATE conversations SET legacy_cli_total = (
          SELECT m.cost_usd FROM messages m
           WHERE m.conversation_id = conversations.id AND m.role = 'assistant'
             AND m.why_json IS NULL AND m.cost_usd IS NOT NULL
           ORDER BY m.created_at DESC, m.rowid DESC LIMIT 1)`);
      }
    }
    const exists = this.db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'spend_ledger'")
      .get();
    if (exists) {
      // Whether a line's calls had a price: 1 unpriced, 0 priced, NULL unknown.
      const cols = this.db.prepare('PRAGMA table_info(spend_ledger_models)').all() as Array<{ name: string }>;
      if (!cols.some((c) => c.name === 'unpriced')) this.db.exec('ALTER TABLE spend_ledger_models ADD COLUMN unpriced INTEGER');
      return;
    }
    const create = this.db.transaction(() => {
      this.db.exec(`
        CREATE TABLE spend_ledger (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          conversation_id TEXT,
          at INTEGER NOT NULL,
          cost_usd REAL NOT NULL DEFAULT 0,
          saved_usd REAL NOT NULL DEFAULT 0,
          tokens INTEGER NOT NULL DEFAULT 0,
          outcome TEXT NOT NULL DEFAULT 'answered'
        );
        CREATE INDEX idx_spend_user_at ON spend_ledger(user_id, at);
        CREATE TABLE spend_ledger_models (
          run_id TEXT NOT NULL REFERENCES spend_ledger(id) ON DELETE CASCADE,
          tier TEXT NOT NULL,
          model TEXT NOT NULL DEFAULT '',
          cost_usd REAL NOT NULL DEFAULT 0,
          tokens INTEGER NOT NULL DEFAULT 0,
          unpriced INTEGER,
          PRIMARY KEY (run_id, tier, model)
        );
      `);
      // A reply with neither a report nor a cost was not a run here: an
      // imported or handed-off transcript carries neither. The oldest
      // databases predate the cost column; their replies have a report or nothing.
      const hasCost = (this.db.prepare('PRAGMA table_info(messages)').all() as Array<{ name: string }>).some((c) => c.name === 'cost_usd');
      const cost = hasCost ? 'm.cost_usd' : 'NULL';
      // In order within each chat: an old CLI's replies carry a running total,
      // and each run is what it grew by (`legacyCliRunCost`).
      const replies = this.db.prepare(
        `SELECT m.id, c.user_id, m.conversation_id, m.created_at, ${cost} AS cost_usd, m.why_json
           FROM messages m JOIN conversations c ON c.id = m.conversation_id
          WHERE m.role = 'assistant' AND (m.why_json IS NOT NULL OR ${cost} IS NOT NULL)
          ORDER BY m.conversation_id, m.created_at, m.rowid`,
      ).all() as Array<{ id: string; user_id: string; conversation_id: string; created_at: number; cost_usd: number | null; why_json: string | null }>;
      const runningTotal = new Map<string, number>();
      for (const r of replies) {
        let costUsd = r.cost_usd;
        if (r.why_json === null && r.cost_usd !== null) {
          costUsd = legacyCliRunCost(r.cost_usd, runningTotal.get(r.conversation_id) ?? null);
          runningTotal.set(r.conversation_id, r.cost_usd);
        }
        this.recordSpend(spendEntryFromRun({
          id: r.id, userId: r.user_id, conversationId: r.conversation_id, at: r.created_at, costUsd, why: r.why_json,
        }));
      }
    });
    create();
  }

  // ── Users ─────────────────────────────────────

  upsertUser(input: {
    provider: OAuthProvider;
    providerId: string;
    email: string | null;
    name: string | null;
    avatar: string | null;
  }): CloudUser {
    const existing = this.db
      .prepare('SELECT * FROM users WHERE provider = ? AND provider_id = ?')
      .get(input.provider, input.providerId) as DbUserRow | undefined;

    if (existing) {
      this.db
        .prepare('UPDATE users SET email = ?, name = ?, avatar = ? WHERE id = ?')
        .run(input.email, input.name, input.avatar, existing.id);
      return this.deserializeUser({ ...existing, email: input.email, name: input.name, avatar: input.avatar });
    }

    const row: DbUserRow = {
      id: randomUUID(),
      provider: input.provider,
      provider_id: input.providerId,
      email: input.email,
      name: input.name,
      avatar: input.avatar,
      plan: 'free',
      subscription_id: null,
      subscription_status: null,
      subscription_current_end: null,
      created_at: Date.now(),
    };
    this.db
      .prepare(
        `INSERT INTO users (id, provider, provider_id, email, name, avatar, plan, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(row.id, row.provider, row.provider_id, row.email, row.name, row.avatar, row.plan, row.created_at);
    return this.deserializeUser(row);
  }

  /**
   * How many accounts exist on this instance. Used by the OpenAI-compatible
   * API to decide whether the operator's env provider keys may serve a run:
   * on a single-account (self-hosted) instance the operator IS the caller, so
   * their own keys are the obvious source; on an instance with several
   * accounts those keys would silently bill the operator for everyone else's
   * runs. See openai-compat.ts.
   */
  countUsers(): number {
    const row = this.db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number };
    return row.n;
  }

  getUserById(id: string): CloudUser | null {
    const row = this.db.prepare('SELECT * FROM users WHERE id = ?').get(id) as DbUserRow | undefined;
    return row ? this.deserializeUser(row) : null;
  }

  getUserBySubscriptionId(subscriptionId: string): CloudUser | null {
    const row = this.db
      .prepare('SELECT * FROM users WHERE subscription_id = ?')
      .get(subscriptionId) as DbUserRow | undefined;
    return row ? this.deserializeUser(row) : null;
  }

  /** Persist subscription state + the derived plan (webhook / subscribe / cancel). */
  setUserSubscription(
    userId: string,
    input: { subscriptionId: string | null; status: string | null; currentEnd: number | null; plan: string },
  ): void {
    this.db
      .prepare(
        'UPDATE users SET subscription_id = ?, subscription_status = ?, subscription_current_end = ?, plan = ? WHERE id = ?',
      )
      .run(input.subscriptionId, input.status, input.currentEnd, input.plan, userId);
  }

  // ── Conversations ─────────────────────────────

  createConversation(userId: string, title: string | null = null): CloudConversation {
    const now = Date.now();
    const row: DbConversationRow = { id: randomUUID(), user_id: userId, title, skill_id: null, active_leaf_id: null, created_at: now, updated_at: now };
    this.db
      .prepare('INSERT INTO conversations (id, user_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run(row.id, row.user_id, row.title, row.created_at, row.updated_at);
    return this.deserializeConversation(row);
  }

  setConversationSkill(id: string, userId: string, skillId: string | null): void {
    this.db.prepare('UPDATE conversations SET skill_id = ? WHERE id = ? AND user_id = ?').run(skillId, id, userId);
  }

  /**
   * Create a conversation seeded with an imported transcript — the receiving
   * end of an "open-and-continue" handoff. Only user/assistant turns are kept
   * (system/other roles dropped); no per-message economics (model/tier/why/cost)
   * come across since they belonged to the other surface's run. Runs in one
   * transaction so a partial import can't leave a half-populated conversation.
   */
  importConversation(
    userId: string,
    title: string | null,
    skillId: string | null,
    messages: Array<{ role: string; content: string }>,
  ): CloudConversation {
    const insert = this.db.transaction(() => {
      const convo = this.createConversation(userId, title);
      if (skillId) this.setConversationSkill(convo.id, userId, skillId);
      // Chain the imported turns into a linear branch (each replies to the last)
      // so the transcript is a valid single path in the conversation tree.
      let parentId: string | null = null;
      for (const m of messages) {
        if (m.role !== 'user' && m.role !== 'assistant') continue;
        if (typeof m.content !== 'string' || !m.content) continue;
        parentId = this.addMessage({ conversationId: convo.id, role: m.role, content: m.content, parentId }).id;
      }
      return convo;
    });
    return insert();
  }

  /**
   * Rename a conversation (owner-scoped). Returns false if it isn't the user's.
   * Deliberately does NOT touch updated_at — a background auto-title shouldn't
   * bump the conversation to the top of the recency-sorted list.
   */
  renameConversation(id: string, userId: string, title: string): boolean {
    const info = this.db
      .prepare('UPDATE conversations SET title = ? WHERE id = ? AND user_id = ?')
      .run(title, id, userId);
    return info.changes > 0;
  }

  /** Marks a chat as having something its owner has not seen, or as seen. */
  setUnseen(id: string, unseen: boolean | 'failed'): void {
    this.db.prepare('UPDATE conversations SET unseen = ? WHERE id = ?').run(unseen === 'failed' ? 2 : unseen ? 1 : 0, id);
  }

  /**
   * The person has looked at chats of theirs, each as far as its message `leaf`: one that has gone on
   * since has something they have not seen. Says whether that made a difference.
   */
  setSeen(userId: string, chats: ReadonlyArray<{ id: string; leaf: string | null }>): boolean {
    const see = this.db.prepare('UPDATE conversations SET unseen = 0 WHERE user_id = ? AND id = ? AND active_leaf_id IS ? AND unseen != 0');
    return this.db.transaction(() => chats.reduce((n, { id, leaf }) => n + see.run(userId, id, leaf).changes, 0))() > 0;
  }

  /** The most recent chats: all of them, or a project's. */
  /** The newest chats: of every kind, of one project, or (`null`) of none. */
  listConversations(userId: string, limit = 50, projectId?: string | null): CloudConversation[] {
    // Tie-break on rowid: two conversations created in the same millisecond
    // otherwise sort in an unspecified (SQLite-internal) order instead of
    // most-recently-created-first.
    const rows = this.db
      .prepare(`SELECT * FROM conversations WHERE user_id = ? ${projectId ? 'AND project_id = ?' : projectId === null ? 'AND project_id IS NULL' : ''} ORDER BY updated_at DESC, rowid DESC LIMIT ?`)
      .all(userId, ...(projectId ? [projectId] : []), limit) as DbConversationRow[];
    return this.withNews(rows);
  }

  /** Those with something new for their owner, the newest first. */
  listUnseen(userId: string, limit = 100): CloudConversation[] {
    return this.withNews(this.db.prepare('SELECT * FROM conversations WHERE user_id = ? AND unseen != 0 ORDER BY updated_at DESC, rowid DESC LIMIT ?').all(userId, limit) as DbConversationRow[]);
  }

  /** Chats for a list of them: one with a new answer comes with how that begins. */
  private withNews(rows: DbConversationRow[]): CloudConversation[] {
    const answer = this.db.prepare(`SELECT substr(content, 1, ${SAID_CHARS}) AS said FROM messages WHERE id = ? AND role = 'assistant'`);
    return rows.map((r) => {
      const said = r.unseen === 1 && r.active_leaf_id ? (answer.get(r.active_leaf_id) as { said: string } | undefined)?.said : undefined;
      return { ...this.deserializeConversation(r), ...(said ? { said } : {}) };
    });
  }

  /**
   * Conversations whose title contains `query`, newest first — the sidebar's
   * search, which the recent-page `listConversations` cannot serve past its
   * first 50. `%`, `_` and `\` in the query are matched literally.
   */
  /**
   * Chats whose title contains `query`, in any case and any script, newest
   * first, a page at a time. The
   * next page starts `before` the last chat of this one — by position, not by
   * count, so a chat touched between pages is neither repeated nor skipped over.
   */
  searchConversations(
    userId: string,
    query: string,
    limit = 50,
    before?: { updatedAt: number; id: string },
  ): CloudConversation[] {
    // instr() matches literally, so `%`, `_` and `\` need no escaping.
    const after = before ? 'AND (updated_at < ? OR (updated_at = ? AND id < ?))' : '';
    const rows = this.db
      .prepare(`SELECT * FROM conversations WHERE user_id = ? AND instr(fold_case(title), ?) > 0 ${after} ORDER BY updated_at DESC, id DESC LIMIT ?`)
      .all(userId, query.toLowerCase(), ...(before ? [before.updatedAt, before.updatedAt, before.id] : []), limit) as DbConversationRow[];
    return rows.map((r) => this.deserializeConversation(r));
  }

  getConversation(id: string, userId: string): CloudConversation | null {
    const row = this.db
      .prepare('SELECT * FROM conversations WHERE id = ? AND user_id = ?')
      .get(id, userId) as DbConversationRow | undefined;
    return row ? this.deserializeConversation(row) : null;
  }

  touchConversation(id: string): void {
    this.db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(Date.now(), id);
  }

  // ── Messages ──────────────────────────────────

  addMessage(input: {
    conversationId: string;
    role: string;
    content: string;
    /** Branching: the message this replies to. Omit for a root turn. */
    parentId?: string | null;
    model?: string | null;
    tier?: string | null;
    why?: string | null;
    costUsd?: number | null;
    /** A reply from a run the user stopped. */
    cancelled?: boolean;
    steered?: readonly SteerUpdate[];
    /** This turn is something that waited for it, by its name: it is no longer kept as still to go. Throws when it was sent already, or taken back. */
    waited?: string;
  }): CloudMessage {
    // Sent from another tab, or taken back, while this answer was being finished: not kept as still to go.
    const steered = input.steered?.filter((s) => s.status !== 'next' || !this.notToGo(input.conversationId, s.id));
    const row: DbMessageRow = {
      id: randomUUID(),
      conversation_id: input.conversationId,
      parent_id: input.parentId ?? null,
      role: input.role,
      content: input.content,
      model: input.model ?? null,
      tier: input.tier ?? null,
      why_json: input.why ?? null,
      cost_usd: input.costUsd ?? null,
      created_at: Date.now(),
      cancelled: input.cancelled ? 1 : null,
      steered_json: steered?.length ? JSON.stringify(steered) : null,
    };
    this.db.transaction(() => {
      if (input.waited && this.notToGo(input.conversationId, input.waited)) throw new NotWaitingError();
      this.db
        .prepare(
          `INSERT INTO messages (id, conversation_id, parent_id, role, content, model, tier, why_json, cost_usd, created_at, cancelled, steered_json, waited_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(row.id, row.conversation_id, row.parent_id, row.role, row.content, row.model, row.tier, row.why_json, row.cost_usd, row.created_at, row.cancelled, row.steered_json, input.waited ?? null);
      if (input.waited) this.forgetWaiting(input.conversationId, input.waited);
      // The newly appended message becomes the tip of the active path.
      this.db.prepare('UPDATE conversations SET active_leaf_id = ? WHERE id = ?').run(row.id, input.conversationId);
      this.touchConversation(input.conversationId);
    })();
    return this.deserializeMessage(row);
  }

  /** Whether something that waited in this chat, by its name, is not to go any more: it is a turn of it already, or was taken back. */
  notToGo(conversationId: string, id: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM messages WHERE conversation_id = ? AND waited_id = ?').get(conversationId, id)
      || this.takenBack(conversationId).includes(id);
  }

  private takenBack(conversationId: string): string[] {
    const row = this.db.prepare('SELECT taken_back_json AS ids FROM conversations WHERE id = ?').get(conversationId) as { ids: string | null } | undefined;
    return row?.ids ? JSON.parse(row.ids) as string[] : [];
  }

  /** The user no longer wants something that was still to go in this chat, whichever tab has it on its list. */
  takeBack(conversationId: string, userId: string, id: string): boolean {
    if (!this.getConversation(conversationId, userId)) return false;
    this.db.transaction(() => {
      const ids = [...this.takenBack(conversationId).filter((x) => x !== id), id].slice(-MAX_TAKEN_BACK);
      this.db.prepare('UPDATE conversations SET taken_back_json = ? WHERE id = ?').run(JSON.stringify(ids), conversationId);
      this.forgetWaiting(conversationId, id);
    })();
    return true;
  }

  private forgetWaiting(conversationId: string, id: string): void {
    const rows = this.db.prepare('SELECT * FROM messages WHERE conversation_id = ? AND steered_json IS NOT NULL').all(conversationId) as DbMessageRow[];
    for (const row of rows) this.keepWaiting(this.deserializeMessage(row), id);
  }

  /** What an answer has still to go after it, without `id`. What went into the answer stays with it. */
  private keepWaiting(message: CloudMessage, id: string): void {
    const left = (message.steered ?? []).filter((s) => s.id !== id || s.status !== 'next');
    if (left.length === (message.steered ?? []).length) return;
    this.db.prepare('UPDATE messages SET steered_json = ? WHERE id = ?').run(left.length ? JSON.stringify(left) : null, message.id);
  }

  /**
   * Tier mix for a user's runs since `sinceMs` — a count of assistant messages
   * grouped by the tier that produced them. Powers "Tier mix — today".
   */
  tierMixSince(userId: string, sinceMs: number): Array<{ tier: string; count: number }> {
    return this.db
      .prepare(
        `SELECT m.tier AS tier, COUNT(*) AS count
         FROM messages m JOIN conversations c ON c.id = m.conversation_id
         WHERE c.user_id = ? AND m.role = 'assistant' AND m.tier IS NOT NULL AND m.created_at >= ?
         GROUP BY m.tier ORDER BY count DESC`,
      )
      .all(userId, sinceMs) as Array<{ tier: string; count: number }>;
  }

  getMessages(conversationId: string): CloudMessage[] {
    // Tie-break on rowid for the same reason as listConversations — messages
    // can be persisted faster than the millisecond clock advances.
    const rows = this.db
      .prepare('SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at ASC, rowid ASC')
      .all(conversationId) as DbMessageRow[];
    return rows.map((r) => this.deserializeMessage(r));
  }

  // ── Message branching (conversation tree) ─────
  //
  // A conversation is a tree: each message has a parent (NULL = root), and the
  // conversation tracks an active leaf. Rendering and run history follow
  // parent_id up from that leaf, so only one path is "live" at a time while
  // every sibling branch stays on disk for < n/m > navigation.

  getMessageById(id: string): CloudMessage | null {
    const row = this.db.prepare('SELECT * FROM messages WHERE id = ?').get(id) as DbMessageRow | undefined;
    return row ? this.deserializeMessage(row) : null;
  }

  /** The messages along the currently-selected path, root → active leaf. */
  getActivePath(conversationId: string): CloudMessage[] {
    const convo = this.db
      .prepare('SELECT active_leaf_id FROM conversations WHERE id = ?')
      .get(conversationId) as { active_leaf_id: string | null } | undefined;
    if (!convo?.active_leaf_id) return [];
    return this.getPathToMessage(convo.active_leaf_id);
  }

  /** The messages from the root down to `messageId` (inclusive), oldest first. */
  getPathToMessage(messageId: string): CloudMessage[] {
    const rows = this.db
      .prepare(
        `WITH RECURSIVE path(id) AS (
           SELECT id FROM messages WHERE id = ?
           UNION ALL
           SELECT m.parent_id FROM messages m JOIN path p ON m.id = p.id WHERE m.parent_id IS NOT NULL
         )
         SELECT msg.* FROM messages msg JOIN path ON msg.id = path.id
         ORDER BY msg.created_at ASC, msg.rowid ASC`,
      )
      .all(messageId) as DbMessageRow[];
    return rows.map((r) => this.deserializeMessage(r));
  }

  /** Ids of `messageId` and its siblings (same parent), oldest first. */
  getSiblingIds(messageId: string): string[] {
    const m = this.db
      .prepare('SELECT conversation_id, parent_id FROM messages WHERE id = ?')
      .get(messageId) as { conversation_id: string; parent_id: string | null } | undefined;
    if (!m) return [];
    const rows = m.parent_id === null
      ? this.db
          .prepare('SELECT id FROM messages WHERE conversation_id = ? AND parent_id IS NULL ORDER BY created_at ASC, rowid ASC')
          .all(m.conversation_id)
      : this.db
          .prepare('SELECT id FROM messages WHERE parent_id = ? ORDER BY created_at ASC, rowid ASC')
          .all(m.parent_id);
    return (rows as Array<{ id: string }>).map((r) => r.id);
  }

  /**
   * Persist a locally-executed turn (from a native desktop/CLI run) into the
   * conversation tree, applying the same branch resolution as the hosted run
   * pipeline: a normal turn appends at the active leaf; an edit forks a sibling
   * of the edited user turn (server-derived parent — null → a new root branch);
   * a regenerate re-answers an existing user turn, saving the reply as a sibling
   * of the previous answer with no new user message. Returns the new active
   * path, or null when the conversation isn't the user's. Owner-scoped.
   */
  appendTurn(
    conversationId: string,
    userId: string,
    input: {
      userContent: string;
      assistant: { content: string; model?: string | null; tier?: string | null; why?: string | null; costUsd?: number | null };
      editOfMessageId?: string | null;
      regenerateFromUserMessageId?: string | null;
      /**
       * The device's id for the run. The same turn sent again to this chat
       * (its first response was lost) is not added twice, and the run is
       * counted once in the ledger, under the same id `/api/usage/runs` uses.
       */
      runId?: string | null;
      /** A run the user stopped, whose partial reply is kept: counted as stopped. */
      outcome?: 'answered' | 'stopped';
      /** When the run finished, which the ledger counts it at (the reply's time otherwise). */
      endedAt?: number;
    },
  ): CloudMessage[] | null {
    const convo = this.getConversation(conversationId, userId);
    if (!convo) return null;
    const runId = input.runId ?? null;
    if (runId && this.db.prepare('SELECT 1 FROM messages WHERE conversation_id = ? AND client_run_id = ?').get(conversationId, runId)) {
      return this.getActivePath(conversationId);
    }

    const ownedUserTurn = (id?: string | null) => {
      if (!id) return null;
      const m = this.getMessageById(id);
      return m && m.conversationId === conversationId && m.role === 'user' ? m : null;
    };
    const regen = ownedUserTurn(input.regenerateFromUserMessageId);
    const edited = regen ? null : ownedUserTurn(input.editOfMessageId);
    const branchParentId = regen ? regen.parentId : edited ? edited.parentId : convo.activeLeafId;

    const tx = this.db.transaction(() => {
      // An old CLI sends its session's running total, not the run's cost. Read
      // the chat's previous total before this reply joins it.
      // Kept on the chat, not read back from its replies: a deleted reply's
      // total would otherwise be counted again by the next one.
      let spent = input.assistant.costUsd ?? null;
      if (input.assistant.why == null && spent != null) {
        const kept = this.db.prepare('SELECT legacy_cli_total FROM conversations WHERE id = ?')
          .get(conversationId) as { legacy_cli_total: number | null } | undefined;
        // A chat from before the total was kept: its newest such reply.
        const previous = kept?.legacy_cli_total ?? (this.db.prepare(
          `SELECT cost_usd FROM messages
            WHERE conversation_id = ? AND role = 'assistant' AND why_json IS NULL AND cost_usd IS NOT NULL
            ORDER BY created_at DESC, rowid DESC LIMIT 1`,
        ).get(conversationId) as { cost_usd: number } | undefined)?.cost_usd ?? null;
        this.db.prepare('UPDATE conversations SET legacy_cli_total = ? WHERE id = ?').run(spent, conversationId);
        spent = legacyCliRunCost(spent, previous);
      }
      const userMsg = regen ?? this.addMessage({
        conversationId, role: 'user', content: input.userContent, parentId: branchParentId,
      });
      const reply = this.addMessage({
        conversationId, role: 'assistant', content: input.assistant.content, parentId: userMsg.id,
        model: input.assistant.model ?? null, tier: input.assistant.tier ?? null,
        why: input.assistant.why ?? null, costUsd: input.assistant.costUsd ?? null,
        cancelled: input.outcome === 'stopped',
      });
      if (runId) this.db.prepare('UPDATE messages SET client_run_id = ? WHERE id = ?').run(runId, reply.id);
      // A run on the user's own device, synced here: it spent their money all
      // the same, so it counts in their report as the chat's saved chip does.
      // With the device's run id, a run already counted (its turn went to
      // another chat, or its spend alone was sent) is not counted again.
      if (input.assistant.why != null || input.assistant.costUsd != null) {
        this.recordSpend(spendEntryFromRun({
          id: runId ? deviceRunSpendId(userId, runId) : reply.id,
          userId, conversationId, at: input.endedAt ?? reply.createdAt, costUsd: spent, why: input.assistant.why,
          outcome: input.outcome ?? 'answered',
        }));
      }
    });
    tx();
    return this.getActivePath(conversationId);
  }

  /** Follow the newest child at each step from `messageId` down to a leaf. */
  private descendToNewestLeaf(messageId: string): string {
    let cur = messageId;
    for (;;) {
      const child = this.db
        .prepare('SELECT id FROM messages WHERE parent_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1')
        .get(cur) as { id: string } | undefined;
      if (!child) return cur;
      cur = child.id;
    }
  }

  /**
   * Point the active path at `messageId` (owner-scoped), descending to the
   * newest leaf beneath it so switching to a sibling shows its latest
   * continuation. Returns the new active path, or null when the conversation
   * isn't the user's or the message isn't in it.
   */
  selectBranch(conversationId: string, userId: string, messageId: string): CloudMessage[] | null {
    if (!this.getConversation(conversationId, userId)) return null;
    const inConvo = this.db
      .prepare('SELECT id FROM messages WHERE id = ? AND conversation_id = ?')
      .get(messageId, conversationId) as { id: string } | undefined;
    if (!inConvo) return null;
    const leaf = this.descendToNewestLeaf(messageId);
    this.db.prepare('UPDATE conversations SET active_leaf_id = ? WHERE id = ?').run(leaf, conversationId);
    return this.getPathToMessage(leaf);
  }

  /**
   * Delete a message and its entire subtree (owner-scoped). When the active
   * leaf was inside the deleted subtree, the active path relocates to the newest
   * leaf beneath the deleted message's parent (or another remaining leaf, or
   * empty for a fully-cleared conversation). Returns the new active path, or
   * null when the conversation/message isn't the user's.
   */
  deleteMessageSubtree(conversationId: string, userId: string, messageId: string): CloudMessage[] | null {
    if (!this.getConversation(conversationId, userId)) return null;
    const target = this.db
      .prepare('SELECT id, parent_id FROM messages WHERE id = ? AND conversation_id = ?')
      .get(messageId, conversationId) as { id: string; parent_id: string | null } | undefined;
    if (!target) return null;

    const tx = this.db.transaction(() => {
      // The subtree = target + all descendants.
      const ids = (this.db
        .prepare(
          `WITH RECURSIVE sub(id) AS (
             SELECT id FROM messages WHERE id = ?
             UNION ALL
             SELECT m.id FROM messages m JOIN sub ON m.parent_id = sub.id
           )
           SELECT id FROM sub`,
        )
        .all(messageId) as Array<{ id: string }>).map((r) => r.id);

      const convo = this.db
        .prepare('SELECT active_leaf_id FROM conversations WHERE id = ?')
        .get(conversationId) as { active_leaf_id: string | null };
      const activeInSubtree = convo.active_leaf_id !== null && ids.includes(convo.active_leaf_id);

      // Attachment rows cascade via FK (foreign_keys = ON).
      this.db.prepare(`DELETE FROM messages WHERE id IN (${ids.map(() => '?').join(',')})`).run(...ids);

      if (activeInSubtree) {
        let newLeaf: string | null = null;
        if (target.parent_id) {
          newLeaf = this.descendToNewestLeaf(target.parent_id);
        } else {
          // Removed a root subtree — fall back to the newest remaining leaf.
          const remaining = this.db
            .prepare(
              `SELECT id FROM messages WHERE conversation_id = ?
                 AND id NOT IN (SELECT parent_id FROM messages WHERE parent_id IS NOT NULL AND conversation_id = ?)
               ORDER BY created_at DESC, rowid DESC LIMIT 1`,
            )
            .get(conversationId, conversationId) as { id: string } | undefined;
          newLeaf = remaining?.id ?? null;
        }
        this.db.prepare('UPDATE conversations SET active_leaf_id = ? WHERE id = ?').run(newLeaf, conversationId);
      }
    });
    tx();
    return this.getActivePath(conversationId);
  }

  // ── Spend & savings ledger ────────────────────

  /** Record one run's spend. Recording the same run twice keeps the first. */
  recordSpend(e: SpendEntry): void {
    const tx = this.db.transaction(() => {
      const added = this.db
        .prepare(
          `INSERT OR IGNORE INTO spend_ledger (id, user_id, conversation_id, at, cost_usd, saved_usd, tokens, outcome)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(e.id, e.userId, e.conversationId, e.at, e.costUsd, e.savedUsd, e.tokens, e.outcome);
      if (added.changes === 0) {
        // Counted already, with no chat (its spend went alone while its turn
        // could not be copied): the turn now copied gives it its chat. Only
        // the same user's run, and never one already in another chat.
        if (e.conversationId !== null) {
          this.db.prepare('UPDATE spend_ledger SET conversation_id = ? WHERE id = ? AND user_id = ? AND conversation_id IS NULL')
            .run(e.conversationId, e.id, e.userId);
        }
        return;
      }
      this.insertSpendLines(e);
    });
    tx();
  }

  /**
   * Writes a run's ledger row whether or not it is there yet, replacing its
   * figures and lines: a hosted run is written down when it answers and
   * completed once its late calls settle, so a restart in between keeps it.
   */
  replaceSpend(e: SpendEntry): void {
    const tx = this.db.transaction(() => {
      this.db.prepare(
        `INSERT INTO spend_ledger (id, user_id, conversation_id, at, cost_usd, saved_usd, tokens, outcome)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET user_id = excluded.user_id, conversation_id = excluded.conversation_id, at = excluded.at,
           cost_usd = excluded.cost_usd, saved_usd = excluded.saved_usd, tokens = excluded.tokens, outcome = excluded.outcome`,
      ).run(e.id, e.userId, e.conversationId, e.at, e.costUsd, e.savedUsd, e.tokens, e.outcome);
      this.db.prepare('DELETE FROM spend_ledger_models WHERE run_id = ?').run(e.id);
      this.insertSpendLines(e);
    });
    tx();
  }

  private insertSpendLines(e: SpendEntry): void {
    const line = this.db.prepare(
      `INSERT INTO spend_ledger_models (run_id, tier, model, cost_usd, tokens, unpriced) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(run_id, tier, model) DO UPDATE SET cost_usd = cost_usd + excluded.cost_usd, tokens = tokens + excluded.tokens,
         unpriced = CASE WHEN unpriced IS NULL THEN excluded.unpriced
                         WHEN excluded.unpriced IS NULL THEN unpriced
                         ELSE MAX(unpriced, excluded.unpriced) END`,
    );
    for (const l of e.lines) line.run(e.id, l.tier, l.model, l.costUsd, l.tokens, l.unpriced === null ? null : l.unpriced ? 1 : 0);
  }

  /** The queries behind a spend report, all owner-scoped. `fromMs` null is all time. */
  get spend(): SpendSource {
    const since = 'l.user_id = ? AND (? IS NULL OR l.at >= ?)';
    return {
      firstSpendAt: (userId) => {
        const row = this.db.prepare('SELECT MIN(at) AS first FROM spend_ledger WHERE user_id = ?').get(userId) as { first: number | null };
        return row.first ?? null;
      },
      spendTotals: (userId, fromMs): SpendTotals => {
        const row = this.db.prepare(
          `SELECT COALESCE(SUM(l.cost_usd), 0) AS spentUsd, COALESCE(SUM(l.saved_usd), 0) AS savedUsd,
                  COUNT(*) AS runs, COALESCE(SUM(l.tokens), 0) AS tokens,
                  COALESCE(SUM(l.outcome = 'failed'), 0) AS failedRuns,
                  COALESCE(SUM(CASE WHEN l.outcome = 'failed' THEN l.cost_usd ELSE 0 END), 0) AS failedUsd
             FROM spend_ledger l WHERE ${since}`,
        ).get(userId, fromMs, fromMs) as SpendTotals;
        return row;
      },
      spendRuns: (userId, fromMs) =>
        this.db.prepare(
          `SELECT l.at, l.cost_usd AS spentUsd, l.saved_usd AS savedUsd FROM spend_ledger l WHERE ${since}`,
        ).all(userId, fromMs, fromMs) as Array<{ at: number; spentUsd: number; savedUsd: number }>,
      spendByTierModel: (userId, fromMs) => {
        const rows = this.db.prepare(
          `SELECT m.tier, m.model, SUM(m.cost_usd) AS spentUsd, SUM(m.tokens) AS tokens, COUNT(DISTINCT m.run_id) AS runs,
                  COALESCE(SUM(m.unpriced = 1), 0) AS unpricedRuns,
                  COALESCE(SUM(m.unpriced IS NULL AND m.cost_usd = 0 AND m.tokens > 0), 0) AS priceUnknownRuns
             FROM spend_ledger_models m JOIN spend_ledger l ON l.id = m.run_id
            WHERE ${since}
            GROUP BY m.tier, m.model`,
        ).all(userId, fromMs, fromMs) as Array<{
          tier: string; model: string; spentUsd: number; tokens: number; runs: number; unpricedRuns: number; priceUnknownRuns: number;
        }>;
        // A run that used two models on one tier is still one run of that tier.
        const tierRuns = new Map((this.db.prepare(
          `SELECT m.tier, COUNT(DISTINCT m.run_id) AS runs
             FROM spend_ledger_models m JOIN spend_ledger l ON l.id = m.run_id
            WHERE ${since}
            GROUP BY m.tier`,
        ).all(userId, fromMs, fromMs) as Array<{ tier: string; runs: number }>).map((r) => [r.tier, r.runs]));
        return rows.map((r) => ({ ...r, tierRuns: tierRuns.get(r.tier) ?? r.runs }));
      },
      spendTopChats: (userId, fromMs, limit): SpendChatRow[] =>
        // Deleted chats are counted together under one row with no id or title.
        this.db.prepare(
          `SELECT CASE WHEN c.id IS NULL THEN NULL ELSE l.conversation_id END AS conversationId,
                  (l.conversation_id IS NULL) AS noChat,
                  MAX(c.title) AS title,
                  SUM(l.cost_usd) AS spentUsd, SUM(l.saved_usd) AS savedUsd, COUNT(*) AS runs
             FROM spend_ledger l
             LEFT JOIN conversations c ON c.id = l.conversation_id AND c.user_id = l.user_id
            WHERE ${since}
            GROUP BY conversationId, noChat
            ORDER BY spentUsd DESC, runs DESC
            LIMIT ?`,
        ).all(userId, fromMs, fromMs, limit).map((r) => {
          const row = r as Omit<SpendChatRow, 'noChat'> & { noChat: number };
          return { ...row, noChat: row.noChat === 1 };
        }),
    };
  }

  // ── Usage / entitlements ──────────────────────

  incrementUsage(userId: string, date: string): number {
    this.db
      .prepare(
        `INSERT INTO usage (user_id, date, runs) VALUES (?, ?, 1)
         ON CONFLICT(user_id, date) DO UPDATE SET runs = runs + 1`,
      )
      .run(userId, date);
    const row = this.db.prepare('SELECT runs FROM usage WHERE user_id = ? AND date = ?').get(userId, date) as
      | { runs: number }
      | undefined;
    return row?.runs ?? 0;
  }

  getUsage(userId: string, date: string): number {
    const row = this.db.prepare('SELECT runs FROM usage WHERE user_id = ? AND date = ?').get(userId, date) as
      | { runs: number }
      | undefined;
    return row?.runs ?? 0;
  }

  /** Count one provider browser session opened for this user today. */
  incrementBrowserSessions(userId: string, date: string): number {
    this.db
      .prepare(
        `INSERT INTO usage (user_id, date, runs, browser_sessions) VALUES (?, ?, 0, 1)
         ON CONFLICT(user_id, date) DO UPDATE SET browser_sessions = browser_sessions + 1`,
      )
      .run(userId, date);
    return this.getBrowserSessions(userId, date);
  }

  /**
   * Claim one browser session against `limit`, or report that none is left.
   *
   * One conditional UPDATE, so the check and the count cannot be separated: two
   * runs claiming the last unit at once get one yes and one no, in this process
   * or another sharing the database.
   */
  takeBrowserSession(userId: string, date: string, limit: number): boolean {
    this.db.prepare('INSERT OR IGNORE INTO usage (user_id, date, runs, browser_sessions) VALUES (?, ?, 0, 0)').run(userId, date);
    const res = this.db
      .prepare('UPDATE usage SET browser_sessions = browser_sessions + 1 WHERE user_id = ? AND date = ? AND browser_sessions < ?')
      .run(userId, date, limit);
    return res.changes === 1;
  }

  /** Return a claimed session that was never opened. Never below zero. */
  giveBackBrowserSession(userId: string, date: string): void {
    this.db
      .prepare('UPDATE usage SET browser_sessions = MAX(browser_sessions - 1, 0) WHERE user_id = ? AND date = ?')
      .run(userId, date);
  }

  getBrowserSessions(userId: string, date: string): number {
    const row = this.db.prepare('SELECT browser_sessions FROM usage WHERE user_id = ? AND date = ?').get(userId, date) as
      | { browser_sessions: number }
      | undefined;
    return row?.browser_sessions ?? 0;
  }

  // ── Memories (per-user persistent facts) ──────

  listMemories(userId: string): CloudMemory[] {
    const rows = this.db
      .prepare('SELECT * FROM memories WHERE user_id = ? ORDER BY created_at ASC, rowid ASC')
      .all(userId) as DbMemoryRow[];
    return rows.map((r) => this.deserializeMemory(r));
  }

  addMemory(
    userId: string,
    content: string,
    category: string | null = null,
    durability: MemoryDurability = 'permanent',
    extra: { source?: string; evidence?: MemoryEvidenceRow[] } = {},
  ): CloudMemory {
    const now = Date.now();
    const row: DbMemoryRow = {
      id: randomUUID(), user_id: userId, content, category, durability,
      created_at: now, updated_at: now,
      evidence: extra.evidence?.length ? JSON.stringify([...extra.evidence].sort((a, b) => a.at - b.at).slice(-MAX_MEMORY_EVIDENCE)) : null,
      source: extra.source ?? (category === 'session' ? 'session' : 'manual'),
      revisions: null,
    };
    this.db
      .prepare('INSERT INTO memories (id, user_id, content, category, durability, created_at, updated_at, evidence, source, revisions) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(row.id, row.user_id, row.content, row.category, row.durability, row.created_at, row.updated_at, row.evidence, row.source, row.revisions);
    return this.deserializeMemory(row);
  }

  /**
   * More evidence for a kept memory, and with `content`, a new wording for it: the
   * old one is kept in its revisions. The person's yes on a candidate from their
   * chats is the only caller. Null when it isn't theirs.
   */
  reviseMemory(
    id: string,
    userId: string,
    change: { evidence: MemoryEvidenceRow[]; content?: string; category?: string | null; durability?: MemoryDurability },
  ): CloudMemory | null {
    const row = this.db.prepare('SELECT * FROM memories WHERE id = ? AND user_id = ?').get(id, userId) as DbMemoryRow | undefined;
    if (!row) return null;
    const current = this.deserializeMemory(row);
    const evidence = [...current.evidence];
    for (const e of change.evidence) {
      if (!evidence.some((x) => x.conversationId === e.conversationId && x.quote === e.quote)) evidence.push(e);
    }
    const reworded = change.content !== undefined && change.content !== current.content;
    const revisions = reworded ? [...current.revisions, { content: current.content, at: current.updatedAt }].slice(-MAX_MEMORY_REVISIONS) : current.revisions;
    this.db
      .prepare('UPDATE memories SET content = ?, category = ?, durability = ?, evidence = ?, revisions = ?, updated_at = ? WHERE id = ? AND user_id = ?')
      .run(
        reworded ? change.content : current.content,
        change.category !== undefined ? change.category : current.category,
        change.durability ?? current.durability,
        // Oldest first, the most recent kept: by when it was said, not when it was added.
        evidence.length ? JSON.stringify([...evidence].sort((a, b) => a.at - b.at).slice(-MAX_MEMORY_EVIDENCE)) : null,
        revisions.length ? JSON.stringify(revisions) : null,
        Date.now(), id, userId,
      );
    return this.deserializeMemory(this.db.prepare('SELECT * FROM memories WHERE id = ?').get(id) as DbMemoryRow);
  }

  updateMemory(
    id: string,
    userId: string,
    content: string,
    category: string | null = null,
    durability: MemoryDurability = 'permanent',
  ): CloudMemory | null {
    const info = this.db
      .prepare('UPDATE memories SET content = ?, category = ?, durability = ?, updated_at = ? WHERE id = ? AND user_id = ?')
      .run(content, category, durability, Date.now(), id, userId);
    if (info.changes === 0) return null;
    const row = this.db.prepare('SELECT * FROM memories WHERE id = ?').get(id) as DbMemoryRow;
    return this.deserializeMemory(row);
  }

  deleteMemory(id: string, userId: string): boolean {
    const info = this.db.prepare('DELETE FROM memories WHERE id = ? AND user_id = ?').run(id, userId);
    return info.changes > 0;
  }

  // ── Message feedback (thumbs up / down) ──────

  /**
   * Record or change a verdict. Upsert, not insert: pressing thumbs-down after
   * thumbs-up is a correction, not a second data point.
   *
   * The model and tier are captured FROM THE MESSAGE at vote time rather than
   * looked up later — routing changes between runs, so "which model earned this
   * rating" is only knowable now.
   */
  setMessageFeedback(userId: string, messageId: string, verdict: 'good' | 'bad'): boolean {
    const msg = this.db
      .prepare('SELECT m.id, m.conversation_id, m.model, m.tier FROM messages m JOIN conversations c ON c.id = m.conversation_id WHERE m.id = ? AND c.user_id = ?')
      .get(messageId, userId) as { id: string; conversation_id: string; model: string | null; tier: string | null } | undefined;
    // Scoped through conversations.user_id so one tenant cannot rate another's
    // message — and an unknown id is indistinguishable from someone else's.
    if (!msg) return false;
    this.db
      .prepare(
        'INSERT INTO message_feedback (user_id, message_id, conversation_id, verdict, model, tier, created_at) VALUES (?, ?, ?, ?, ?, ?, ?) ' +
        'ON CONFLICT(user_id, message_id) DO UPDATE SET verdict = excluded.verdict, created_at = excluded.created_at',
      )
      .run(userId, messageId, msg.conversation_id, verdict, msg.model, msg.tier, Date.now());
    return true;
  }

  clearMessageFeedback(userId: string, messageId: string): boolean {
    const info = this.db
      .prepare('DELETE FROM message_feedback WHERE user_id = ? AND message_id = ?')
      .run(userId, messageId);
    return info.changes > 0;
  }

  /** Verdicts for one conversation, as { messageId: verdict } for the client. */
  listConversationFeedback(userId: string, conversationId: string): Record<string, 'good' | 'bad'> {
    const rows = this.db
      .prepare('SELECT message_id, verdict FROM message_feedback WHERE user_id = ? AND conversation_id = ?')
      .all(userId, conversationId) as Array<{ message_id: string; verdict: 'good' | 'bad' }>;
    const out: Record<string, 'good' | 'bad'> = {};
    for (const r of rows) out[r.message_id] = r.verdict;
    return out;
  }

  /**
   * Aggregate verdicts per model — the shape a routing prior wants.
   *
   * This is an ADJUSTMENT to public benchmark scores, never a replacement:
   * counts are tiny, self-selected (people rate failures far more readily than
   * successes), and trivially gamed by a single annoyed user. Callers must
   * weight by sample size and treat a handful of votes as near-zero evidence.
   */
  modelFeedbackTotals(userId: string): Array<{ model: string; good: number; bad: number }> {
    return this.db
      .prepare(
        "SELECT model, SUM(verdict = 'good') AS good, SUM(verdict = 'bad') AS bad " +
        'FROM message_feedback WHERE user_id = ? AND model IS NOT NULL GROUP BY model',
      )
      .all(userId) as Array<{ model: string; good: number; bad: number }>;
  }

  // ── Attachments (uploaded images, on-disk, referenced by row) ──

  addAttachment(input: {
    userId: string; messageId: string | null; kind: string; mime: string; path: string;
    filename?: string | null; extractedText?: string | null;
  }): CloudAttachment {
    const text = input.extractedText ?? null;
    const row: DbAttachmentRow = {
      id: randomUUID(),
      user_id: input.userId,
      message_id: input.messageId,
      kind: input.kind,
      mime: input.mime,
      path: input.path,
      filename: input.filename ?? null,
      extracted_text: text,
      char_count: text != null ? text.length : null,
      created_at: Date.now(),
    };
    this.db
      .prepare('INSERT INTO attachments (id, user_id, message_id, kind, mime, path, filename, extracted_text, char_count, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(row.id, row.user_id, row.message_id, row.kind, row.mime, row.path, row.filename, row.extracted_text, row.char_count, row.created_at);
    return this.deserializeAttachment(row);
  }

  /** The extracted text for a document attachment, owner-scoped. Kept separate
   *  from getOwnedAttachment so list/transcript queries never load the full body. */
  getOwnedAttachmentText(id: string, userId: string): string | null {
    const row = this.db
      .prepare('SELECT extracted_text FROM attachments WHERE id = ? AND user_id = ?')
      .get(id, userId) as { extracted_text: string | null } | undefined;
    return row?.extracted_text ?? null;
  }

  linkAttachmentToMessage(id: string, userId: string, messageId: string): void {
    this.db.prepare('UPDATE attachments SET message_id = ? WHERE id = ? AND user_id = ?').run(messageId, id, userId);
  }

  getAttachmentsForMessage(messageId: string): CloudAttachment[] {
    const rows = this.db
      .prepare('SELECT * FROM attachments WHERE message_id = ? ORDER BY created_at ASC, rowid ASC')
      .all(messageId) as DbAttachmentRow[];
    return rows.map((r) => this.deserializeAttachment(r));
  }

  /** Fetch an attachment only if it belongs to the given user. */
  getOwnedAttachment(id: string, userId: string): CloudAttachment | null {
    const row = this.db
      .prepare('SELECT * FROM attachments WHERE id = ? AND user_id = ?')
      .get(id, userId) as DbAttachmentRow | undefined;
    return row ? this.deserializeAttachment(row) : null;
  }

  // ── MCP servers / connectors (remote tool sources) ──

  listMcpServers(userId: string): CloudMcpServer[] {
    const rows = this.db
      .prepare('SELECT * FROM mcp_servers WHERE user_id = ? ORDER BY created_at ASC, rowid ASC')
      .all(userId) as DbMcpServerRow[];
    return rows.map((r) => this.deserializeMcpServer(r));
  }

  /** Enabled servers with their raw auth headers — for run wiring only, never
   *  exposed over the API. (Token-paste servers only; OAuth ones go through
   *  listEnabledMcpServerRows so their tokens can be refreshed first.) */
  listEnabledMcpServersWithAuth(userId: string): Array<{ name: string; url: string; headers?: Record<string, string> }> {
    return this.listEnabledMcpServerRows(userId).map((r) => ({
      name: r.name,
      url: r.url,
      ...(r.headers_json ? { headers: JSON.parse(r.headers_json) as Record<string, string> } : {}),
    }));
  }

  /** Raw enabled rows (id + headers_json + oauth_json) for run wiring, so OAuth
   *  tokens can be decrypted/refreshed and their fresh header injected. */
  listEnabledMcpServerRows(userId: string): Array<{ grantVersion: number; connectorId: string | null; id: string; name: string; url: string; headers_json: string | null; oauth_json: string | null }> {
    const rows = this.db
      .prepare('SELECT * FROM mcp_servers WHERE user_id = ? AND enabled = 1 ORDER BY created_at ASC, rowid ASC')
      .all(userId) as DbMcpServerRow[];
    return rows.map((r) => ({ id: r.id, grantVersion: r.grant_version, connectorId: r.connector_id, name: r.name, url: r.url, headers_json: r.headers_json ?? null, oauth_json: r.oauth_json ?? null }));
  }

  /**
   * A display name no other server of this user already holds.
   *
   * Not cosmetic. Tools register as `mcp__<name>__<tool>`, so two connections
   * sharing a name produce identical tool names: the registry keeps only one of
   * each pair (silently making one connection unreachable), and a per-server
   * selection would apply to both. Suffixing at insert keeps every registered
   * name unambiguous, which is what the rest of the system already assumes.
   */
  /**
   * Rename pre-existing rows whose sanitized prefixes collide, per user.
   *
   * The FIRST row of each colliding group keeps its name — renaming everything
   * would break connections that are working today — and later ones are
   * suffixed until their prefix is free, matching what uniqueMcpServerName
   * would have produced had they been inserted after this change.
   */
  private disambiguateMcpServerNames(): void {
    const rows = this.db
      .prepare('SELECT id, user_id, name FROM mcp_servers ORDER BY user_id, created_at ASC, rowid ASC')
      .all() as Array<{ id: string; user_id: string; name: string }>;

    const takenByUser = new Map<string, Set<string>>();
    const rename = this.db.prepare('UPDATE mcp_servers SET name = ? WHERE id = ?');

    for (const row of rows) {
      let taken = takenByUser.get(row.user_id);
      if (!taken) { taken = new Set(); takenByUser.set(row.user_id, taken); }

      const prefix = mcpServerPrefix(row.name);
      if (!taken.has(prefix)) { taken.add(prefix); continue; }

      for (let n = 2; n < 1000; n++) {
        const candidate = `${row.name} (${n})`;
        const candidatePrefix = mcpServerPrefix(candidate);
        if (!taken.has(candidatePrefix)) {
          rename.run(candidate, row.id);
          taken.add(candidatePrefix);
          break;
        }
      }
    }
  }

  private uniqueMcpServerName(userId: string, desired: string): string {
    // Compared by the SANITIZED prefix, not the display name. `foo bar` and
    // `foo@bar` are different names but both register as `mcp__foo_bar__…`, so
    // comparing display names accepted a pair that still collided downstream.
    const taken = new Set(
      (this.db.prepare('SELECT name FROM mcp_servers WHERE user_id = ?').all(userId) as Array<{ name: string }>)
        .map((r) => mcpServerPrefix(r.name)),
    );
    if (!taken.has(mcpServerPrefix(desired))) return desired;
    for (let n = 2; n < 1000; n++) {
      const candidate = `${desired} (${n})`;
      if (!taken.has(mcpServerPrefix(candidate))) return candidate;
    }
    return `${desired} (${randomUUID().slice(0, 8)})`;
  }

  addMcpServer(input: {
    userId: string; name: string; url: string;
    headers?: Record<string, string> | null; connectorId?: string | null; oauthJson?: string | null;
  }): CloudMcpServer {
    const row: DbMcpServerRow = {
      id: randomUUID(),
      user_id: input.userId,
      name: this.uniqueMcpServerName(input.userId, input.name),
      url: input.url,
      headers_json: input.headers && Object.keys(input.headers).length ? JSON.stringify(input.headers) : null,
      connector_id: input.connectorId ?? null,
      enabled: 1,
      created_at: Date.now(),
      oauth_json: input.oauthJson ?? null,
      grant_version: 0,
    };
    this.db
      .prepare('INSERT INTO mcp_servers (id, user_id, name, url, headers_json, connector_id, enabled, created_at, oauth_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(row.id, row.user_id, row.name, row.url, row.headers_json, row.connector_id, row.enabled, row.created_at, row.oauth_json);
    return this.deserializeMcpServer(row);
  }

  workGrantVersion(id: string, userId: string, connector: string): number | undefined {
    const row = this.db.prepare('SELECT grant_version FROM mcp_servers WHERE id = ? AND user_id = ? AND connector_id = ?')
      .get(id, userId, connector) as { grant_version: number } | undefined;
    return row?.grant_version;
  }

  // Update in place so neither disabled tools nor the off switch are lost.
  reconnectMcpServer(id: string, userId: string, connector: string, url: string, oauthJson: string): boolean {
    return this.db.prepare('UPDATE mcp_servers SET url = ?, headers_json = NULL, oauth_json = ?, grant_version = grant_version + 1 WHERE id = ? AND user_id = ? AND connector_id = ?')
      .run(url, oauthJson, id, userId, connector).changes > 0;
  }

  hasEnabledMcpGrant(id: string, userId: string, version: number): boolean {
    return !!this.db.prepare('SELECT 1 FROM mcp_servers WHERE id = ? AND user_id = ? AND enabled = 1 AND grant_version = ? AND oauth_json IS NOT NULL')
      .get(id, userId, version);
  }

  updateMcpServerOAuth(id: string, userId: string, oauthJson: string, expected?: string): boolean {
    if (expected !== undefined) return this.db.prepare('UPDATE mcp_servers SET oauth_json = ? WHERE id = ? AND user_id = ? AND oauth_json = ?')
      .run(oauthJson, id, userId, expected).changes > 0;
    return this.db.prepare('UPDATE mcp_servers SET oauth_json = ? WHERE id = ? AND user_id = ?').run(oauthJson, id, userId).changes > 0;
  }

  /**
   * Read back ONE server's OAuth blob.
   *
   * The refresh path needs this because the row it started from may be stale:
   * another caller can have refreshed and re-persisted the token while it waited
   * for the per-row lock, and re-refreshing a rotated token fails.
   */
  getMcpServerOAuth(id: string, userId: string, version: number): string | null {
    const row = this.db
      .prepare('SELECT oauth_json FROM mcp_servers WHERE id = ? AND user_id = ? AND enabled = 1 AND grant_version = ?')
      .get(id, userId, version) as { oauth_json: string | null } | undefined;
    return row?.oauth_json ?? null;
  }

  /**
   * Switch ONE tool on or off for a server.
   *
   * A delta, not a whole-list replacement: two tabs open on the same connector
   * each hold their own snapshot, and replacing the list would let the later
   * write silently erase the other's change. Read-modify-write inside a
   * transaction so the row cannot move underneath the read.
   */
  setMcpToolEnabled(id: string, userId: string, tool: string, enabled: boolean): boolean {
    const apply = this.db.transaction((): boolean => {
      const row = this.db
        .prepare('SELECT disabled_tools_json FROM mcp_servers WHERE id = ? AND user_id = ?')
        .get(id, userId) as { disabled_tools_json: string | null } | undefined;
      if (!row) return false;

      const current = new Set(parseStringArray(row.disabled_tools_json));
      if (enabled) current.delete(tool); else current.add(tool);

      this.db
        .prepare('UPDATE mcp_servers SET disabled_tools_json = ? WHERE id = ? AND user_id = ?')
        .run(JSON.stringify(Array.from(current)), id, userId);
      return true;
    });
    return apply();
  }

  /**
   * Every tool this user has switched off, across all their servers — the shape
   * `tools.disabledTools` wants when wiring a run.
   *
   * Flattening is safe because a user's server names are unique (see
   * uniqueMcpServerName), so the `mcp__<name>__<tool>` keys from two different
   * connections can never collide. Were names allowed to repeat, disabling a
   * tool on one connection would disable it on its namesake too.
   */
  listDisabledMcpTools(userId: string): string[] {
    const rows = this.db
      .prepare('SELECT disabled_tools_json FROM mcp_servers WHERE user_id = ?')
      .all(userId) as Array<{ disabled_tools_json: string | null }>;
    return Array.from(new Set(rows.flatMap((r) => parseStringArray(r.disabled_tools_json))));
  }

  setMcpServerEnabled(id: string, userId: string, enabled: boolean): boolean {
    const info = this.db
      .prepare('UPDATE mcp_servers SET enabled = ?, grant_version = grant_version + (enabled <> ?) WHERE id = ? AND user_id = ?')
      .run(enabled ? 1 : 0, enabled ? 1 : 0, id, userId);
    return info.changes > 0;
  }

  deleteMcpServer(id: string, userId: string): boolean {
    const info = this.db.prepare('DELETE FROM mcp_servers WHERE id = ? AND user_id = ?').run(id, userId);
    return info.changes > 0;
  }

  // ── Cascade Files (saved generated files) ──

  addFile(input: { userId: string; conversationId?: string | null; name: string; mime: string; size: number }): CloudFile {
    const row: DbFileRow = {
      id: randomUUID(),
      user_id: input.userId,
      conversation_id: input.conversationId ?? null,
      name: input.name,
      mime: input.mime,
      size: input.size,
      created_at: Date.now(),
    };
    this.db
      .prepare('INSERT INTO files (id, user_id, conversation_id, name, mime, size, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(row.id, row.user_id, row.conversation_id, row.name, row.mime, row.size, row.created_at);
    return this.deserializeFile(row);
  }

  listFiles(userId: string): CloudFile[] {
    return (this.db.prepare('SELECT * FROM files WHERE user_id = ? ORDER BY created_at DESC, rowid DESC').all(userId) as DbFileRow[])
      .map((r) => this.deserializeFile(r));
  }

  getFile(id: string, userId: string): CloudFile | null {
    const row = this.db.prepare('SELECT * FROM files WHERE id = ? AND user_id = ?').get(id, userId) as DbFileRow | undefined;
    return row ? this.deserializeFile(row) : null;
  }

  deleteFile(id: string, userId: string): boolean {
    return this.db.prepare('DELETE FROM files WHERE id = ? AND user_id = ?').run(id, userId).changes > 0;
  }

  /** Total bytes the user has saved — the authority for quota checks. */
  sumUserFileBytes(userId: string): number {
    const row = this.db.prepare('SELECT COALESCE(SUM(size), 0) AS total FROM files WHERE user_id = ?').get(userId) as { total: number };
    return row.total;
  }

  // ── Pending media (generated but not saved) ──
  //
  // Everything here is deliberately invisible to sumUserFileBytes: a picture
  // the user never asked to keep must not spend their storage. Saving one is
  // promotePendingMedia, which is the moment it becomes a real `files` row and
  // the moment the quota is charged.

  addPendingMedia(input: {
    userId: string; conversationId?: string | null; name: string; mime: string; size: number; expiresAt: number;
  }): CloudPendingMedia {
    const row: DbPendingMediaRow = {
      id: randomUUID(),
      user_id: input.userId,
      conversation_id: input.conversationId ?? null,
      name: input.name,
      mime: input.mime,
      size: input.size,
      created_at: Date.now(),
      expires_at: input.expiresAt,
    };
    this.db
      .prepare('INSERT INTO pending_media (id, user_id, conversation_id, name, mime, size, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(row.id, row.user_id, row.conversation_id, row.name, row.mime, row.size, row.created_at, row.expires_at);
    return this.deserializePendingMedia(row);
  }

  /** The user's still-live pending media (expired rows are never returned). */
  listPendingMedia(userId: string, now = Date.now()): CloudPendingMedia[] {
    const rows = this.db
      .prepare('SELECT * FROM pending_media WHERE user_id = ? AND expires_at > ? ORDER BY created_at DESC, rowid DESC')
      .all(userId, now) as DbPendingMediaRow[];
    return rows.map((r) => this.deserializePendingMedia(r));
  }

  /** One pending asset, owner-scoped. Null when unknown or already expired. */
  getPendingMedia(id: string, userId: string, now = Date.now()): CloudPendingMedia | null {
    const row = this.db
      .prepare('SELECT * FROM pending_media WHERE id = ? AND user_id = ? AND expires_at > ?')
      .get(id, userId, now) as DbPendingMediaRow | undefined;
    return row ? this.deserializePendingMedia(row) : null;
  }

  /** Live pending bytes for this user — the authority for the pending cap. */
  sumUserPendingMediaBytes(userId: string, now = Date.now()): number {
    const row = this.db
      .prepare('SELECT COALESCE(SUM(size), 0) AS total FROM pending_media WHERE user_id = ? AND expires_at > ?')
      .get(userId, now) as { total: number };
    return row.total;
  }

  deletePendingMedia(id: string, userId: string): boolean {
    return this.db.prepare('DELETE FROM pending_media WHERE id = ? AND user_id = ?').run(id, userId).changes > 0;
  }

  /** Everything past its TTL, across all tenants — what the sweeper deletes. */
  listExpiredPendingMedia(now = Date.now()): CloudPendingMedia[] {
    const rows = this.db
      .prepare('SELECT * FROM pending_media WHERE expires_at <= ?')
      .all(now) as DbPendingMediaRow[];
    return rows.map((r) => this.deserializePendingMedia(r));
  }

  /**
   * Total characters of extracted document text this user is storing.
   *
   * Summed from `char_count`, which every document row already carries, so the
   * ceiling is charged against exactly the number the client is shown.
   */
  totalAttachmentChars(userId: string): number {
    const row = this.db
      .prepare('SELECT COALESCE(SUM(char_count), 0) AS total FROM attachments WHERE user_id = ?')
      .get(userId) as { total: number };
    return row.total;
  }

  /**
   * Uploads never attached to a message and older than `before` — what the
   * sweep removes. Global rather than per-user, like the pending-media sweep:
   * whoever happens to upload next pays for everyone's abandoned rows, which is
   * the only way a user who never came back gets cleaned up at all.
   */
  listExpiredOrphanUploads(before: number): CloudAttachment[] {
    const rows = this.db
      .prepare('SELECT * FROM attachments WHERE message_id IS NULL AND created_at <= ?')
      .all(before) as DbAttachmentRow[];
    return rows.map((r) => this.deserializeAttachment(r));
  }

  /** Drop a swept attachment row by id (the sweeper already holds the row). */
  deleteAttachmentById(id: string): void {
    this.db.prepare('DELETE FROM attachments WHERE id = ?').run(id);
  }

  /** Drop a swept row by id (the sweeper already holds the row). */
  deletePendingMediaById(id: string): void {
    this.db.prepare('DELETE FROM pending_media WHERE id = ?').run(id);
  }

  /**
   * Save a pending asset: it becomes a real `files` row and stops being
   * pending, in one transaction.
   *
   * The id is carried over deliberately. The model already embedded
   * `![alt](/api/files/<id>)` into a persisted message, so minting a new id
   * would leave that transcript pointing at a locator that the sweeper deletes
   * a few hours later — the picture would vanish from a chat the user had
   * explicitly saved. Both tables key on randomUUID(), so reusing the id
   * cannot collide.
   *
   * Quota is the CALLER's job (POST /api/files checks it first) — this is the
   * bookkeeping half of the save, and moving the bytes on disk is the other.
   */
  promotePendingMedia(id: string, userId: string, now = Date.now()): CloudFile | null {
    const promote = this.db.transaction((mediaId: string, uid: string): CloudFile | null => {
      const row = this.db
        .prepare('SELECT * FROM pending_media WHERE id = ? AND user_id = ? AND expires_at > ?')
        .get(mediaId, uid, now) as DbPendingMediaRow | undefined;
      if (!row) return null;
      this.db
        .prepare('INSERT INTO files (id, user_id, conversation_id, name, mime, size, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(row.id, row.user_id, row.conversation_id, row.name, row.mime, row.size, Date.now());
      this.db.prepare('DELETE FROM pending_media WHERE id = ?').run(mediaId);
      return this.getFile(row.id, uid);
    });
    return promote(id, userId);
  }

  private deserializePendingMedia(row: DbPendingMediaRow): CloudPendingMedia {
    return { ...this.deserializeFile(row), expiresAt: row.expires_at };
  }

  /** Delete a conversation (owner-scoped) with its messages + attachment rows. */
  deleteConversation(id: string, userId: string): boolean {
    const owned = this.db.prepare('SELECT id FROM conversations WHERE id = ? AND user_id = ?').get(id, userId);
    if (!owned) return false;
    const tx = this.db.transaction(() => {
      this.db.prepare('DELETE FROM attachments WHERE message_id IN (SELECT id FROM messages WHERE conversation_id = ?)').run(id);
      this.db.prepare('DELETE FROM messages WHERE conversation_id = ?').run(id);
      this.db.prepare('DELETE FROM conversations WHERE id = ? AND user_id = ?').run(id, userId);
    });
    tx();
    return true;
  }

  /** Delete every conversation for a user (owner-scoped). Returns the count removed. */
  deleteAllConversations(userId: string): number {
    const before = this.db.prepare('SELECT COUNT(*) AS n FROM conversations WHERE user_id = ?').get(userId) as { n: number };
    const tx = this.db.transaction(() => {
      this.db.prepare(
        'DELETE FROM attachments WHERE message_id IN (SELECT m.id FROM messages m JOIN conversations c ON m.conversation_id = c.id WHERE c.user_id = ?)',
      ).run(userId);
      this.db.prepare(
        'DELETE FROM messages WHERE conversation_id IN (SELECT id FROM conversations WHERE user_id = ?)',
      ).run(userId);
      this.db.prepare('DELETE FROM conversations WHERE user_id = ?').run(userId);
    });
    tx();
    return before.n;
  }

  private deserializeFile(row: DbFileRow): CloudFile {
    return {
      id: row.id,
      userId: row.user_id,
      conversationId: row.conversation_id ?? null,
      name: row.name,
      mime: row.mime,
      size: row.size,
      createdAt: row.created_at,
    };
  }

  // ── In-flight native sign-in artifacts ──
  // ── Browser relay ──

  /**
   * Claims a grant nonce. True for exactly one caller per key, however many
   * ask at once and from however many processes: the insert either lands or
   * hits the primary key. Rows are kept until `keepUntil`, which the caller
   * sets past the grant's expiry so a late replay still finds its nonce used.
   */
  claimRelayNonce(key: string, keepUntil: number, now: number): boolean {
    this.db.prepare('DELETE FROM relay_nonces WHERE expires_at <= ?').run(now);
    return this.db.prepare('INSERT OR IGNORE INTO relay_nonces (key, expires_at) VALUES (?, ?)').run(key, keepUntil).changes === 1;
  }

  // ── App access (/v1 API keys) ──

  /** Records a new API key for a user. Null when the user already has `max` live keys. */
  createAppKey(userId: string, input: { name: string; keyHash: string; hint: string }, max: number, now: number): AppGrant | null {
    const create = this.db.transaction((): AppGrant | null => {
      const live = (this.db.prepare('SELECT COUNT(*) AS n FROM app_grants WHERE user_id = ? AND kind = ? AND revoked_at IS NULL').get(userId, 'key') as { n: number }).n;
      if (live >= max) return null;
      const id = `app_${randomUUID()}`;
      this.db.prepare('INSERT INTO app_grants (id, user_id, kind, name, key_hash, key_hint, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(id, userId, 'key', input.name, input.keyHash, input.hint, now);
      return { id, kind: 'key', name: input.name, hint: input.hint, host: null, createdAt: now, lastUsedAt: null };
    });
    return create();
  }

  /** The user's live grants, oldest first. */
  listAppGrants(userId: string): AppGrant[] {
    return (this.db.prepare(`SELECT g.*, c.redirect_uris FROM app_grants g LEFT JOIN app_clients c ON c.id = g.client_id
      WHERE g.user_id = ? AND g.revoked_at IS NULL ORDER BY g.created_at`).all(userId) as AppGrantRow[])
      .map(appGrantFromRow);
  }

  /** Revokes one of this user's grants. False when it isn't theirs or is already revoked. */
  revokeAppGrant(userId: string, id: string, now: number): boolean {
    const ok = this.db.prepare('UPDATE app_grants SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL').run(now, id, userId).changes === 1;
    if (ok) this.db.prepare('DELETE FROM app_tokens WHERE grant_id = ?').run(id);
    return ok;
  }

  /** The live key with this hash, or null: unknown and revoked look the same. */
  findAppKey(keyHash: string): { grantId: string; userId: string } | null {
    const r = this.db.prepare('SELECT id, user_id FROM app_grants WHERE key_hash = ? AND kind = ? AND revoked_at IS NULL').get(keyHash, 'key') as
      { id: string; user_id: string } | undefined;
    return r ? { grantId: r.id, userId: r.user_id } : null;
  }

  // ── Sign in with Cascade (OAuth for outside apps) ──

  /** Registers an app. Also drops apps registered over `staleMs` ago that nobody ever signed in to. */
  registerAppClient(input: { name: string; redirectUris: string[] }, now: number, staleMs: number): AppClient {
    this.db.prepare(`DELETE FROM app_clients WHERE created_at <= ? AND id NOT IN (SELECT client_id FROM app_grants WHERE client_id IS NOT NULL)`)
      .run(now - staleMs);
    const id = `client_${randomUUID()}`;
    this.db.prepare('INSERT INTO app_clients (id, name, redirect_uris, created_at) VALUES (?, ?, ?, ?)')
      .run(id, input.name, JSON.stringify(input.redirectUris), now);
    return { id, name: input.name, redirectUris: input.redirectUris, createdAt: now };
  }

  getAppClient(id: string): AppClient | null {
    const r = this.db.prepare('SELECT * FROM app_clients WHERE id = ?').get(id) as
      { id: string; name: string; redirect_uris: string; created_at: number } | undefined;
    return r ? { id: r.id, name: r.name, redirectUris: JSON.parse(r.redirect_uris) as string[], createdAt: r.created_at } : null;
  }

  /** The user's live grant for an app, made when they first allow it. One per user and app. */
  grantForAppClient(userId: string, client: AppClient, now: number): string {
    const make = this.db.transaction((): string => {
      const live = this.db.prepare('SELECT id FROM app_grants WHERE user_id = ? AND client_id = ? AND revoked_at IS NULL').get(userId, client.id) as { id: string } | undefined;
      if (live) return live.id;
      const id = `app_${randomUUID()}`;
      this.db.prepare('INSERT INTO app_grants (id, user_id, kind, name, client_id, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(id, userId, 'app', client.name, client.id, now);
      return id;
    });
    return make();
  }

  /** A live grant's owner and app, or null when it is revoked or unknown. */
  getLiveAppGrant(grantId: string): { userId: string; clientId: string | null } | null {
    const r = this.db.prepare('SELECT user_id, client_id FROM app_grants WHERE id = ? AND revoked_at IS NULL').get(grantId) as
      { user_id: string; client_id: string | null } | undefined;
    return r ? { userId: r.user_id, clientId: r.client_id } : null;
  }

  addAppToken(input: { grantId: string; kind: 'access' | 'refresh'; tokenHash: string; expiresAt: number }, now: number): void {
    this.db.prepare('DELETE FROM app_tokens WHERE expires_at <= ?').run(now);
    this.db.prepare('INSERT INTO app_tokens (token_hash, grant_id, kind, expires_at) VALUES (?, ?, ?, ?)')
      .run(input.tokenHash, input.grantId, input.kind, input.expiresAt);
  }

  /** The live grant an unexpired access token belongs to, or null. */
  findAppAccess(tokenHash: string, now: number): { grantId: string; userId: string } | null {
    const r = this.db.prepare(`SELECT g.id, g.user_id FROM app_tokens t JOIN app_grants g ON g.id = t.grant_id
      WHERE t.token_hash = ? AND t.kind = 'access' AND t.expires_at > ? AND g.revoked_at IS NULL`).get(tokenHash, now) as
      { id: string; user_id: string } | undefined;
    return r ? { grantId: r.id, userId: r.user_id } : null;
  }

  /**
   * Exchanges a refresh token, once. `reused` means it was exchanged before: the
   * caller revokes the grant, since someone else holds a copy.
   */
  useAppRefresh(tokenHash: string, now: number): { status: 'ok' | 'reused'; grantId: string; userId: string; clientId: string | null } | null {
    const use = this.db.transaction(() => {
      const r = this.db.prepare(`SELECT t.grant_id, t.used_at, t.expires_at, g.user_id, g.client_id, g.revoked_at FROM app_tokens t
        JOIN app_grants g ON g.id = t.grant_id WHERE t.token_hash = ? AND t.kind = 'refresh'`).get(tokenHash) as
        { grant_id: string; used_at: number | null; expires_at: number; user_id: string; client_id: string | null; revoked_at: number | null } | undefined;
      if (!r || r.revoked_at !== null || r.expires_at <= now) return null;
      if (r.used_at !== null) return { status: 'reused' as const, grantId: r.grant_id, userId: r.user_id, clientId: r.client_id };
      this.db.prepare('UPDATE app_tokens SET used_at = ? WHERE token_hash = ?').run(now, tokenHash);
      return { status: 'ok' as const, grantId: r.grant_id, userId: r.user_id, clientId: r.client_id };
    });
    return use();
  }

  /** The grant a token belongs to, whatever its state (for revocation). */
  appTokenGrant(tokenHash: string): { grantId: string; clientId: string | null } | null {
    const r = this.db.prepare('SELECT t.grant_id, g.client_id FROM app_tokens t JOIN app_grants g ON g.id = t.grant_id WHERE t.token_hash = ?').get(tokenHash) as
      { grant_id: string; client_id: string | null } | undefined;
    return r ? { grantId: r.grant_id, clientId: r.client_id } : null;
  }

  /** Revokes a grant by id, and drops its tokens. */
  revokeAppGrantById(grantId: string, now: number): void {
    this.db.prepare('UPDATE app_grants SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(now, grantId);
    this.db.prepare('DELETE FROM app_tokens WHERE grant_id = ?').run(grantId);
  }

  /** Saves (replaces) the user's provider keys for apps: an encrypted blob and its display summary. */
  setAppProviderKeys(userId: string, blob: string, summary: string, now: number): void {
    this.db.prepare(`INSERT INTO app_provider_keys (user_id, blob, summary, updated_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET blob = excluded.blob, summary = excluded.summary, updated_at = excluded.updated_at`)
      .run(userId, blob, summary, now);
  }

  getAppProviderKeys(userId: string): { blob: string; summary: string; updatedAt: number } | null {
    const r = this.db.prepare('SELECT blob, summary, updated_at FROM app_provider_keys WHERE user_id = ?').get(userId) as
      { blob: string; summary: string; updated_at: number } | undefined;
    return r ? { blob: r.blob, summary: r.summary, updatedAt: r.updated_at } : null;
  }

  deleteAppProviderKeys(userId: string): boolean {
    return this.db.prepare('DELETE FROM app_provider_keys WHERE user_id = ?').run(userId).changes > 0;
  }

  huggingFaceBlob(userId: string): string | undefined {
    return (this.db.prepare('SELECT blob FROM huggingface_accounts WHERE user_id = ?').get(userId) as { blob: string } | undefined)?.blob;
  }
  setHuggingFaceBlob(userId: string, blob?: string): void {
    if (!blob) this.db.prepare('DELETE FROM huggingface_accounts WHERE user_id = ?').run(userId);
    else this.db.prepare('INSERT INTO huggingface_accounts (user_id, blob) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET blob = excluded.blob').run(userId, blob);
  }

  setCopilotAccount(userId: string, login: string, blob: string | null, now: number): void {
    this.db.prepare(`INSERT INTO copilot_accounts (user_id, login, blob, updated_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET login = excluded.login, blob = excluded.blob, updated_at = excluded.updated_at`).run(userId, login, blob, now);
  }

  getCopilotAccount(userId: string): { login: string; blob: string | null } | null {
    return (this.db.prepare('SELECT login, blob FROM copilot_accounts WHERE user_id = ?').get(userId) as { login: string; blob: string | null } | undefined) ?? null;
  }

  hasCopilotAccounts(): boolean {
    return this.db.prepare('SELECT 1 FROM copilot_accounts WHERE blob IS NOT NULL LIMIT 1').get() !== undefined;
  }

  deleteCopilotAccount(userId: string): boolean {
    return this.db.prepare('DELETE FROM copilot_accounts WHERE user_id = ?').run(userId).changes > 0;
  }

  /** Notes a grant's use, at most once per `everyMs`, so a busy key is not a write per call. */
  touchAppGrant(id: string, now: number, everyMs: number): void {
    this.db.prepare('UPDATE app_grants SET last_used_at = ? WHERE id = ? AND (last_used_at IS NULL OR last_used_at <= ?)').run(now, id, now - everyMs);
  }

  /** Registers a device's public key to a user. Null when the user already has `max` live devices. */
  createRelayDevice(userId: string, input: { name: string; kind: RelayDeviceKind; publicKey: string }, max: number, now: number): RelayDevice | null {
    const create = this.db.transaction((): RelayDevice | null => {
      const live = (this.db.prepare('SELECT COUNT(*) AS n FROM relay_devices WHERE user_id = ? AND revoked_at IS NULL').get(userId) as { n: number }).n;
      if (live >= max) return null;
      const id = `dev_${randomUUID()}`;
      this.db.prepare('INSERT INTO relay_devices (id, user_id, name, kind, public_key, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(id, userId, input.name, input.kind, input.publicKey, now);
      return { id, userId, name: input.name, kind: input.kind, publicKey: input.publicKey, createdAt: now, lastSeenAt: null };
    });
    return create();
  }

  /** A device that may still connect, or null: unknown and revoked look the same. */
  getRelayDevice(id: string): RelayDevice | null {
    const r = this.db.prepare('SELECT * FROM relay_devices WHERE id = ? AND revoked_at IS NULL').get(id) as RelayDeviceRow | undefined;
    return r ? relayDeviceFromRow(r) : null;
  }

  listRelayDevices(userId: string): RelayDevice[] {
    return (this.db.prepare('SELECT * FROM relay_devices WHERE user_id = ? AND revoked_at IS NULL ORDER BY created_at').all(userId) as RelayDeviceRow[])
      .map(relayDeviceFromRow);
  }

  /** Revokes one of this user's devices. False when it isn't theirs or is already revoked. */
  revokeRelayDevice(userId: string, id: string, now: number): boolean {
    const ok = this.db.prepare('UPDATE relay_devices SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL').run(now, id, userId).changes === 1;
    // No longer a choice for browser runs either.
    if (ok) this.db.prepare('UPDATE user_browser SET device_id = NULL WHERE user_id = ? AND device_id = ?').run(userId, id);
    return ok;
  }

  /** Renames one of this user's live devices. False when it isn't theirs or is revoked. */
  renameRelayDevice(userId: string, id: string, name: string): boolean {
    return this.db.prepare('UPDATE relay_devices SET name = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL').run(name, id, userId).changes === 1;
  }

  touchRelayDevice(id: string, now: number): void {
    this.db.prepare('UPDATE relay_devices SET last_seen_at = ? WHERE id = ?').run(now, id);
  }

  // Backs NativeAuthPersistence so a redeploy mid-sign-in doesn't strand the
  // user. Both artifact kinds are create-once/consume-once, so `take` is a
  // read-and-delete in one transaction (a code can never be redeemed twice,
  // even with two requests racing).

  saveAuthFlow(kind: string, key: string, data: string, expiresAt: number): void {
    this.db
      .prepare('INSERT OR REPLACE INTO native_auth_flows (kind, key, data, expires_at) VALUES (?, ?, ?, ?)')
      .run(kind, key, data, expiresAt);
  }

  /** Atomically read + delete an artifact. Null when unknown or expired. */
  takeAuthFlow(kind: string, key: string): string | null {
    const take = this.db.transaction((k: string, key2: string): string | null => {
      const row = this.db
        .prepare('SELECT data, expires_at FROM native_auth_flows WHERE kind = ? AND key = ?')
        .get(k, key2) as { data: string; expires_at: number } | undefined;
      this.db.prepare('DELETE FROM native_auth_flows WHERE kind = ? AND key = ?').run(k, key2);
      if (!row || row.expires_at <= Date.now()) return null;
      return row.data;
    });
    return take(kind, key);
  }

  /** Drop everything past its TTL (called opportunistically, not on a timer). */
  sweepAuthFlows(now: number): void {
    this.db.prepare('DELETE FROM native_auth_flows WHERE expires_at <= ?').run(now);
  }

  // ── Native refresh tokens (desktop/CLI) ──

  addRefreshToken(input: { userId: string; tokenHash: string; expiresAt: number }): void {
    this.db
      .prepare('INSERT INTO native_refresh_tokens (token_hash, user_id, created_at, expires_at, revoked, last_used_at) VALUES (?, ?, ?, ?, 0, NULL)')
      .run(input.tokenHash, input.userId, Date.now(), input.expiresAt);
  }

  /** Redeem a refresh token: returns its user and revokes it (single-use), so
   *  the caller must issue a fresh one (rotation). Null when unknown, revoked,
   *  or expired. */
  consumeRefreshToken(tokenHash: string): { userId: string } | null {
    const row = this.db
      .prepare('SELECT user_id, expires_at, revoked FROM native_refresh_tokens WHERE token_hash = ?')
      .get(tokenHash) as { user_id: string; expires_at: number; revoked: number } | undefined;
    if (!row || row.revoked || row.expires_at <= Date.now()) return null;
    this.db.prepare('UPDATE native_refresh_tokens SET revoked = 1, last_used_at = ? WHERE token_hash = ?').run(Date.now(), tokenHash);
    return { userId: row.user_id };
  }

  revokeRefreshToken(tokenHash: string): boolean {
    const info = this.db.prepare('UPDATE native_refresh_tokens SET revoked = 1 WHERE token_hash = ?').run(tokenHash);
    return info.changes > 0;
  }

  /** Sign a user out of all native devices (e.g. account switch elsewhere). */
  revokeAllRefreshTokens(userId: string): number {
    return this.db.prepare('UPDATE native_refresh_tokens SET revoked = 1 WHERE user_id = ? AND revoked = 0').run(userId).changes;
  }

  // ── Key sync (E2E-encrypted settings relay) ──

  /** The user's stored ciphertext envelope, or null. `blob` is opaque to us. */
  getUserSecrets(userId: string): { blob: string; version: number; updatedAt: number } | null {
    const row = this.db
      .prepare('SELECT blob, version, updated_at FROM user_secrets WHERE user_id = ?')
      .get(userId) as { blob: string; version: number; updated_at: number } | undefined;
    return row ? { blob: row.blob, version: row.version, updatedAt: row.updated_at } : null;
  }

  /** Store/replace the user's envelope; bumps version. Returns the new state. */
  putUserSecrets(userId: string, blob: string): { version: number; updatedAt: number } {
    const now = Date.now();
    const prev = this.getUserSecrets(userId);
    const version = (prev?.version ?? 0) + 1;
    this.db
      .prepare(`INSERT INTO user_secrets (user_id, blob, version, updated_at) VALUES (?, ?, ?, ?)
                ON CONFLICT(user_id) DO UPDATE SET blob = excluded.blob, version = excluded.version, updated_at = excluded.updated_at`)
      .run(userId, blob, version, now);
    return { version, updatedAt: now };
  }

  deleteUserSecrets(userId: string): boolean {
    return this.db.prepare('DELETE FROM user_secrets WHERE user_id = ?').run(userId).changes > 0;
  }

  // ── Deserializers ─────────────────────────────

  private deserializeMcpServer(row: DbMcpServerRow): CloudMcpServer {
    return {
      id: row.id,
      userId: row.user_id,
      name: row.name,
      url: row.url,
      hasAuth: !!row.headers_json || !!row.oauth_json,
      connectorId: row.connector_id ?? null,
      enabled: !!row.enabled,
      createdAt: row.created_at,
      disabledTools: parseStringArray(row.disabled_tools_json),
    };
  }

  private deserializeUser(row: DbUserRow): CloudUser {
    const complimentary = row.plan !== 'pro'
      && (this.complimentaryPro.has(row.id) || this.complimentaryPro.has(`${row.provider}:${row.provider_id}`));
    return {
      ...(complimentary ? { billedPlan: row.plan } : {}),
      id: row.id,
      provider: row.provider as OAuthProvider,
      providerId: row.provider_id,
      email: row.email,
      name: row.name,
      avatar: row.avatar,
      plan: complimentary ? 'pro' : row.plan,
      subscriptionId: row.subscription_id ?? null,
      subscriptionStatus: row.subscription_status ?? null,
      subscriptionCurrentEnd: row.subscription_current_end ?? null,
      createdAt: row.created_at,
    };
  }

  private deserializeConversation(row: DbConversationRow): CloudConversation {
    return {
      id: row.id,
      userId: row.user_id,
      title: row.title,
      skillId: row.skill_id ?? null,
      activeLeafId: row.active_leaf_id ?? null,
      projectId: row.project_id ?? null,
      unseen: !!row.unseen,
      ...(row.unseen === 2 ? { failed: true } : {}),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private deserializeMessage(row: DbMessageRow): CloudMessage {
    const steered = parseJsonList<SteerUpdate>(row.steered_json ?? null, (s) => typeof s?.id === 'string' && typeof s?.text === 'string' && typeof s?.status === 'string');
    return {
      id: row.id,
      conversationId: row.conversation_id,
      parentId: row.parent_id ?? null,
      role: row.role,
      content: row.content,
      model: row.model,
      tier: row.tier ?? null,
      why: row.why_json ?? null,
      costUsd: row.cost_usd,
      createdAt: row.created_at,
      ...(row.cancelled ? { cancelled: true as const } : {}),
      ...(steered?.length ? { steered } : {}),
    };
  }

  private deserializeMemory(row: DbMemoryRow): CloudMemory {
    return {
      id: row.id,
      userId: row.user_id,
      content: row.content,
      category: row.category ?? null,
      // NULL means "written before durability existed" — see the migration.
      durability: row.durability === 'volatile' ? 'volatile' : 'permanent',
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      evidence: parseJsonList<MemoryEvidenceRow>(row.evidence, (e) => typeof e?.conversationId === 'string' && typeof e?.quote === 'string'),
      source: row.source ?? (row.category === 'session' ? 'session' : 'manual'),
      revisions: parseJsonList<{ content: string; at: number }>(row.revisions, (r) => typeof r?.content === 'string'),
    };
  }

  // ── Skills (per-user custom prompt presets) ──

  listUserSkills(userId: string): CloudSkill[] {
    const rows = this.db
      .prepare('SELECT * FROM skills WHERE user_id = ? ORDER BY created_at ASC, rowid ASC')
      .all(userId) as DbSkillRow[];
    return rows.map((r) => this.deserializeSkill(r));
  }

  getUserSkill(id: string, userId: string): CloudSkill | null {
    const row = this.db
      .prepare('SELECT * FROM skills WHERE id = ? AND user_id = ?')
      .get(id, userId) as DbSkillRow | undefined;
    return row ? this.deserializeSkill(row) : null;
  }

  createUserSkill(userId: string, input: { name: string; description: string; systemPrompt: string }): CloudSkill {
    const now = Date.now();
    const row: DbSkillRow = {
      id: randomUUID(),
      user_id: userId,
      name: input.name,
      description: input.description,
      system_prompt: input.systemPrompt,
      usage_count: 0,
      created_at: now,
      updated_at: now,
    };
    this.db
      .prepare(
        `INSERT INTO skills (id, user_id, name, description, system_prompt, usage_count, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(row.id, row.user_id, row.name, row.description, row.system_prompt, row.usage_count, row.created_at, row.updated_at);
    return this.deserializeSkill(row);
  }

  updateUserSkill(
    id: string,
    userId: string,
    input: { name: string; description: string; systemPrompt: string },
  ): CloudSkill | null {
    const info = this.db
      .prepare('UPDATE skills SET name = ?, description = ?, system_prompt = ?, updated_at = ? WHERE id = ? AND user_id = ?')
      .run(input.name, input.description, input.systemPrompt, Date.now(), id, userId);
    if (info.changes === 0) return null;
    const row = this.db.prepare('SELECT * FROM skills WHERE id = ?').get(id) as DbSkillRow;
    return this.deserializeSkill(row);
  }

  deleteUserSkill(id: string, userId: string): boolean {
    const info = this.db.prepare('DELETE FROM skills WHERE id = ? AND user_id = ?').run(id, userId);
    return info.changes > 0;
  }

  /** Bump a skill's usage counter after a run that used it (owner-scoped). */
  incrementSkillUsage(id: string, userId: string): void {
    this.db.prepare('UPDATE skills SET usage_count = usage_count + 1 WHERE id = ? AND user_id = ?').run(id, userId);
  }

  private deserializeSkill(row: DbSkillRow): CloudSkill {
    return {
      id: row.id,
      userId: row.user_id,
      name: row.name,
      description: row.description,
      systemPrompt: row.system_prompt,
      usageCount: row.usage_count,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private deserializeAttachment(row: DbAttachmentRow): CloudAttachment {
    return {
      id: row.id,
      userId: row.user_id,
      messageId: row.message_id,
      kind: row.kind,
      mime: row.mime,
      path: row.path,
      filename: row.filename ?? null,
      charCount: row.char_count ?? null,
      createdAt: row.created_at,
    };
  }
}

/** A JSON list column read back, keeping only entries of the right shape; [] for NULL or anything else. */
function parseJsonList<T>(raw: string | null | undefined, ok: (v: T) => boolean): T[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw) as unknown;
    return Array.isArray(v) ? (v as T[]).filter((x) => x && typeof x === 'object' && ok(x)) : [];
  } catch { return []; }
}
