import type { CloudConversation, CloudMessage, CloudUser, Memory, MemoryBuildChat, MemoryDurability, MemoryEvidence, ProviderConfig, Skill } from './types.js';

export interface CloudConfig {
  /**
   * Azure base models, served from the SDK's own list so the picker cannot
   * drift from what routing and pricing actually know about.
   */
  azureBaseModels?: string[];
  githubEnabled: boolean;
  googleEnabled: boolean;
  googleClientId: string | null;
  devLoginEnabled: boolean;
  /** Whether a person can connect their own GitHub Copilot plan here. Absent means no. */
  copilot?: boolean;
  huggingface?: boolean;
  /**
   * Whether this deployment has a hosted browser at all.
   *
   * Optional, and absent means no: a config request that failed should leave
   * the control hidden rather than offering a button that silently does
   * nothing. The capability does not exist until an operator supplies an
   * endpoint, so neither should the switch for it.
   */
  remoteBrowserEnabled?: boolean;
  /** Whether a user may give their runs their own CDP endpoint here. Absent means no. */
  browserEndpoints?: boolean;
  /**
   * Whether a user's own Chrome can serve their runs a browser here, through the
   * Cascade extension (the browser relay). Independent of `remoteBrowserEnabled`:
   * a deployment can have this and no hosted browser at all. Absent means no.
   */
  browserRelay?: boolean;
  /**
   * Whether a run can work in a folder on the user's own computer, through the
   * desktop app (the workspace relay). Absent means no.
   */
  workspaceRelay?: boolean;
  /** Whether a run can work in a sandbox in this browser tab. Absent means no. */
  browserSandbox?: boolean;
  /** Which sandboxes this server offers; each can be off alone. Absent: as browserSandbox says. */
  sandboxRuntimes?: { python: boolean; linux: boolean };
  /** The origin of the page the Python sandbox runs in, a site of its own. Null when Python is off. */
  pythonSandboxOrigin?: string | null;
}

async function json<T>(fetchPromise: Promise<Response>): Promise<T> {
  const res = await fetchPromise;
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error((body as { error?: string }).error ?? `Request failed: ${res.status}`);
  }
  return res.json() as Promise<T>;
}

/** One of the user's own desktops, and whether it is serving workspaces right now. */
export interface WorkspaceDevice {
  id: string;
  name: string;
  online: boolean;
  /** Absent from servers that predate it: those only list desktop apps. */
  kind?: 'extension' | 'cli' | 'desktop';
  createdAt?: number;
  lastSeenAt?: number | null;
}

export function fetchWorkspaceDevices(): Promise<{ devices: WorkspaceDevice[] }> {
  return json(fetch('/api/workspace-relay/devices', { credentials: 'include' }));
}

export function fetchConfig(): Promise<CloudConfig> {
  return json(fetch('/api/config', { credentials: 'include' }));
}

export function fetchMe(): Promise<{ user: CloudUser | null }> {
  return json(fetch('/api/me', { credentials: 'include' }));
}

export function logout(): Promise<{ ok: boolean }> {
  return json(fetch('/auth/logout', { method: 'POST', credentials: 'include' }));
}

// ── Key sync (E2E-encrypted settings relay) ──
// `blob` is opaque ciphertext ({ ciphertext, salt, iv } base64) — the server
// stores and returns it verbatim and cannot decrypt it. See docs/key-sync.md.

export interface KeySyncBlob { ciphertext: string; salt: string; iv: string }

export function pullKeySync(): Promise<{ blob: KeySyncBlob | null; version?: number; updatedAt?: number }> {
  return json(fetch('/api/keysync', { credentials: 'include' }));
}

export function pushKeySync(blob: KeySyncBlob): Promise<{ ok: boolean; version: number; updatedAt: number }> {
  return json(fetch('/api/keysync', {
    method: 'PUT',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ blob }),
  }));
}

/** Begin an OAuth "Connect" for an MCP server. `oauth:false` → no OAuth; paste a token. */
export function startMcpOAuth(payload: { reconnectId?: string; connectorId?: string; name?: string; url?: string }): Promise<{ oauth: boolean; authorizeUrl?: string }> {
  return json(fetch('/api/mcp/oauth/start', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }));
}

/** Begin a brokered one-click connect (our own OAuth app). Returns the provider's
 *  authorize URL to send the browser to; the callback stores the token server-side. */
export function startBrokerConnect(provider: string): Promise<{ authorizeUrl: string }> {
  return json(fetch(`/api/connect/${provider}/start`, { method: 'POST', credentials: 'include' }));
}

// ── Cascade Files (saved generated files) ──

export interface CloudFile { id: string; name: string; mime: string; size: number; createdAt: number; conversationId: string | null }

export function fetchFiles(): Promise<{ files: CloudFile[]; usedBytes: number; limitBytes: number; plan: string }> {
  return json(fetch('/api/files', { credentials: 'include' }));
}

/**
 * What to save. Text/office exports send the content the browser rendered;
 * generated media sends only its pending id, because the server is already
 * holding those bytes (see PendingMedia below) — one route, one quota check,
 * one "Save" in the product.
 */
export type SaveFileInput =
  | { name: string; content: string; conversationId?: string | null; encoding?: 'base64' }
  | { pendingMediaId: string; conversationId?: string | null };

export function saveFile(input: SaveFileInput): Promise<{ file: CloudFile; usedBytes: number; limitBytes: number }> {
  return json(fetch('/api/files', {
    method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
  }));
}

// ── Pending media (generated, not saved) ──
// An image/video a run generated is held server-side WITHOUT touching storage
// quota and deleted after its expiry unless the user saves it. It is served
// from the same /api/files/:id URL as a saved file (and keeps its id when
// saved), so only this listing distinguishes the two states.

export interface PendingMedia extends CloudFile {
  /** Epoch ms after which this is deleted unless saved. */
  expiresAt: number;
}

export function fetchPendingMedia(): Promise<{ media: PendingMedia[]; usedBytes: number; limitBytes: number }> {
  return json(fetch('/api/pending-media', { credentials: 'include' }));
}

export function deleteFile(id: string): Promise<{ ok: boolean; usedBytes: number }> {
  return json(fetch(`/api/files/${encodeURIComponent(id)}`, { method: 'DELETE', credentials: 'include' }));
}

/** Absolute path for a file download (browser navigates/anchors to it). */
export function fileDownloadUrl(id: string): string {
  return `/api/files/${encodeURIComponent(id)}`;
}

/** Fetch a saved file's raw text (owner-scoped) for the in-app viewer. */
export async function fetchFileText(id: string): Promise<string> {
  const res = await fetch(`/api/files/${encodeURIComponent(id)}`, { credentials: 'include' });
  if (!res.ok) throw new Error(`Could not load file (HTTP ${res.status})`);
  return res.text();
}

// ── Message feedback (thumbs up / down) ──

export type Verdict = 'good' | 'bad';

/** Verdicts already cast in this conversation, as { messageId: verdict }. */
export function fetchFeedback(conversationId: string): Promise<{ feedback: Record<string, Verdict> }> {
  return json(fetch(`/api/conversations/${encodeURIComponent(conversationId)}/feedback`, { credentials: 'include' }));
}

/** Cast or change a verdict. Idempotent — re-voting replaces, never stacks. */
export function setFeedback(messageId: string, verdict: Verdict): Promise<{ ok: boolean; verdict: Verdict }> {
  return json(fetch(`/api/messages/${encodeURIComponent(messageId)}/feedback`, {
    method: 'PUT',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ verdict }),
  }));
}

/** Withdraw a verdict (pressing the active thumb again). */
export function clearFeedback(messageId: string): Promise<{ ok: boolean }> {
  return json(fetch(`/api/messages/${encodeURIComponent(messageId)}/feedback`, {
    method: 'DELETE',
    credentials: 'include',
  }));
}

// ── Data management: delete + import ──

export function deleteConversation(id: string): Promise<{ ok: boolean }> {
  return json(fetch(`/api/conversations/${encodeURIComponent(id)}`, { method: 'DELETE', credentials: 'include' }));
}

export function deleteAllConversations(): Promise<{ deleted: number }> {
  return json(fetch('/api/conversations', { method: 'DELETE', credentials: 'include' }));
}

export function importMemories(memories: Array<string | { content: string; category?: string }>): Promise<{ imported: number }> {
  return json(fetch('/api/memories/import', {
    method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ memories }),
  }));
}

export function devLogin(name: string): Promise<{ user: CloudUser }> {
  return json(
    fetch('/auth/dev-login', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    }),
  );
}

export function listConversations(): Promise<{ conversations: CloudConversation[]; projects?: Project[] }> {
  return json(fetch('/api/conversations', { credentials: 'include' }));
}

/** Every chat whose title contains `query` — beyond the recent page `listConversations` returns. */
/** A page of chats whose title matches; pass the last one back for the next page. */
export function searchConversations(
  query: string,
  after?: Pick<CloudConversation, 'id' | 'updatedAt'>,
): Promise<{ conversations: CloudConversation[]; hasMore: boolean }> {
  const before = after ? `&before=${encodeURIComponent(`${after.updatedAt}:${after.id}`)}` : '';
  return json(fetch(`/api/conversations?q=${encodeURIComponent(query)}${before}`, { credentials: 'include' }));
}

export function getMessages(
  conversationId: string,
): Promise<{ conversation?: { id: string; title: string | null; skillId: string | null; projectId?: string | null }; messages: CloudMessage[] }> {
  // Not yet looked at by being read: `markSeen` says that.
  return json(fetch(`/api/conversations/${encodeURIComponent(conversationId)}/messages?seen=0`, { credentials: 'include' }));
}

/** Branching: switch the active path to a chosen sibling; returns the new path. */
export function selectBranch(conversationId: string, messageId: string): Promise<{ messages: CloudMessage[] }> {
  return json(
    fetch(`/api/conversations/${encodeURIComponent(conversationId)}/select-branch`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messageId }),
    }),
  );
}

/** Branching: delete a message and its entire subtree; returns the new path. */
export function deleteMessage(conversationId: string, messageId: string): Promise<{ messages: CloudMessage[] }> {
  return json(
    fetch(`/api/conversations/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(messageId)}`, {
      method: 'DELETE',
      credentials: 'include',
    }),
  );
}

export function renameConversation(id: string, title: string): Promise<{ ok: boolean; title: string }> {
  return json(
    fetch(`/api/conversations/${encodeURIComponent(id)}/title`, {
      method: 'PATCH',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title }),
    }),
  );
}

export function fetchSkills(): Promise<{ skills: Skill[] }> {
  return json(fetch('/api/skills', { credentials: 'include' }));
}

export interface SkillInput {
  name: string;
  description: string;
  systemPrompt: string;
}

export function createSkill(input: SkillInput): Promise<{ skill: Skill }> {
  return json(
    fetch('/api/skills', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    }),
  );
}

export function updateSkill(id: string, input: SkillInput): Promise<{ skill: Skill }> {
  return json(
    fetch(`/api/skills/${encodeURIComponent(id)}`, {
      method: 'PUT',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    }),
  );
}

export function deleteSkill(id: string): Promise<{ ok: boolean }> {
  return json(fetch(`/api/skills/${encodeURIComponent(id)}`, { method: 'DELETE', credentials: 'include' }));
}

export function fetchTierMix(): Promise<{ mix: Array<{ tier: string; count: number }> }> {
  return json(fetch('/api/tier-mix', { credentials: 'include' }));
}

export function fetchMemories(): Promise<{ memories: Memory[] }> {
  return json(fetch('/api/memories', { credentials: 'include' }));
}

export function fetchMemoryBuildChats(): Promise<{ chats: MemoryBuildChat[] }> {
  return json(fetch('/api/memories/build/chats', { credentials: 'include' }));
}

/** Saves the memories the person kept from a build: new ones, or more for one they have (`revises`). */
export function acceptMemories(items: Array<{
  category: string; content: string; durability: MemoryDurability; evidence: MemoryEvidence[]; revises?: string; evidenceOnly?: boolean;
}>): Promise<{ saved: Memory[] }> {
  return json(
    fetch('/api/memories/accept', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items }),
    }),
  );
}

export function addMemory(
  content: string,
  category?: string | null,
  durability: MemoryDurability = 'permanent',
): Promise<{ memory: Memory }> {
  return json(
    fetch('/api/memories', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content, category: category ?? null, durability }),
    }),
  );
}

export function updateMemory(
  id: string,
  content: string,
  category?: string | null,
  durability: MemoryDurability = 'permanent',
): Promise<{ memory: Memory }> {
  return json(
    fetch(`/api/memories/${encodeURIComponent(id)}`, {
      method: 'PUT',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content, category: category ?? null, durability }),
    }),
  );
}

export function deleteMemory(id: string): Promise<{ ok: boolean }> {
  return json(fetch(`/api/memories/${encodeURIComponent(id)}`, { method: 'DELETE', credentials: 'include' }));
}

export interface UploadResult {
  id: string;
  mime: string;
  kind?: 'image' | 'document';
  filename?: string | null;
  charCount?: number | null;
}

/** Uploads one image and returns its server id (referenced later in chat:run). */
export function uploadImage(mime: string, dataBase64: string): Promise<UploadResult> {
  return json(
    fetch('/api/uploads', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mime, dataBase64 }),
    }),
  );
}

/** Uploads one document (PDF/DOCX/text). The server parses it to text at upload
 *  and returns its id + extracted-char count (referenced later in chat:run). */
export function uploadDocument(mime: string, dataBase64: string, filename: string): Promise<UploadResult> {
  return json(
    fetch('/api/uploads', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mime, dataBase64, filename }),
    }),
  );
}

/** Owner-scoped URL for rendering a previously-uploaded image in the transcript. */
export function uploadUrl(id: string): string {
  return `/api/uploads/${encodeURIComponent(id)}`;
}

// ── Remote MCP servers & connectors ──

export interface ModelCheck { id: string; name: string; description: string; enabled: boolean }

export function startModelCheck(service: string): Promise<{ authorizeUrl: string }> {
  return json(fetch('/api/work/models', {
    method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ service }),
  }));
}

export interface ConnectorEntry {
  requiresRegistration?: boolean;
  id: string;
  name: string;
  description: string;
  url?: string;
  authHeader: string;
  authPrefix: string;
  tokenLabel: string;
  docsUrl: string;
  requiresUrl: boolean;
  /** Hosted server speaks OAuth 2.1 — one-click "Connect", no token to paste. */
  oauth?: boolean;
  readOnly?: boolean;
  /** Our own registered OAuth app is configured for this connector (server-side
   *  secret) → one-click "Connect" even without Dynamic Client Registration. */
  broker?: boolean;
  /** Brand colour for the UI badge (hex). */
  color?: string;
}

export interface McpServer {
  id: string;
  name: string;
  url: string;
  hasAuth: boolean;
  connectorId: string | null;
  enabled: boolean;
  createdAt: number;
  /** Registered tool names (`mcp__server__tool`) switched OFF for this server.
   *  A DENY list, so tools the server adds later are on by default. */
  disabledTools: string[];
}

/** One tool a server advertises, named as it is registered at run time. */
export interface McpToolEntry {
  server: string;
  tool: string;
  name: string;
  description: string;
}

export function fetchConnectors(): Promise<{ connectors: ConnectorEntry[]; modelChecks?: ModelCheck[] }> {
  return json(fetch('/api/mcp/connectors', { credentials: 'include' }));
}

export function fetchMcpServers(): Promise<{ servers: McpServer[] }> {
  return json(fetch('/api/mcp/servers', { credentials: 'include' }));
}

export function addMcpServer(input: {
  name?: string; url?: string; token?: string; authHeader?: string; connectorId?: string;
}): Promise<{ server: McpServer }> {
  return json(
    fetch('/api/mcp/servers', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    }),
  );
}

export function setMcpServerEnabled(id: string, enabled: boolean): Promise<{ ok: boolean }> {
  return json(
    fetch(`/api/mcp/servers/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled }),
    }),
  );
}

/** Live discovery — connects to the server, lists its tools, disconnects. */
export function fetchMcpServerTools(id: string): Promise<{
  tools: McpToolEntry[]; disabledTools: string[]; error?: string;
}> {
  return json(fetch(`/api/mcp/servers/${encodeURIComponent(id)}/tools`, { credentials: 'include' }));
}

/**
 * Switch ONE tool on or off. A delta rather than the whole list, so two tabs
 * open on the same connector compose instead of overwriting each other — each
 * holds its own snapshot, and sending a full list would make the later write
 * erase the earlier one's change.
 */
export function setMcpToolEnabled(id: string, tool: string, enabled: boolean): Promise<{ ok: boolean }> {
  return json(
    fetch(`/api/mcp/servers/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tool, toolEnabled: enabled }),
    }),
  );
}

export function deleteMcpServer(id: string): Promise<{ ok: boolean }> {
  return json(fetch(`/api/mcp/servers/${encodeURIComponent(id)}`, { method: 'DELETE', credentials: 'include' }));
}

export interface BillingInfo {
  configured: boolean;
  keyId: string | null;
  priceLabel: string | null;
  plan: string;
  status: string | null;
  currentEnd: number | null;
  hasSubscription: boolean;
  /** Pro given by the operator, not paid for: nothing to renew or cancel. */
  complimentary?: boolean;
  /** How many runs Pro may have going at once on this server. */
  proRunsAtOnce?: number;
}

export function fetchBilling(): Promise<BillingInfo> {
  return json(fetch('/api/billing', { credentials: 'include' }));
}

export function startSubscription(): Promise<{ subscriptionId: string; keyId: string }> {
  return json(fetch('/api/billing/subscribe', { method: 'POST', credentials: 'include' }));
}

export function cancelSubscription(): Promise<{ ok: boolean }> {
  return json(fetch('/api/billing/cancel', { method: 'POST', credentials: 'include' }));
}

export interface UsageInfo {
  plan: string;
  dailyRuns: number;
  dailyRunLimit: number;
  maxConcurrentRuns: number;
  /** Browser sessions opened today. Absent from a server that does not count them. */
  browserSessions?: number;
  /** The plan's daily allowance of browser sessions. */
  browserSessionLimit?: number;
}

export function fetchUsage(): Promise<UsageInfo> {
  return json(fetch('/api/usage', { credentials: 'include' }));
}

// ── Spend & savings report ──

export type SpendPeriod = 'today' | '7d' | '30d' | 'all';

export interface SpendReport {
  period: SpendPeriod;
  /** How `series` is sliced: hours of today, days, or months. */
  bucket: 'hour' | 'day' | 'month';
  totals: {
    spentUsd: number;
    savedUsd: number;
    runs: number;
    tokens: number;
    /** Runs that ended in an error, and what they had cost by then. */
    failedRuns: number;
    failedUsd: number;
  };
  /** One slot per hour, day or month, in order; `key` is local time
   *  ("2026-09-29 13", "2026-09-29" or "2026-09"). */
  series: Array<{ key: string; spentUsd: number; savedUsd: number; runs: number }>;
  tiers: Array<{
    tier: string;
    spentUsd: number;
    tokens: number;
    runs: number;
    /** `provider:id`, or '' when a run did not say which model served the tier. */
    models: Array<{
      model: string; spentUsd: number; tokens: number; runs: number;
      /** Runs where some of its calls had no price: the cost shown is an undercount. */
      unpricedRuns: number;
      /** Runs at $0 with tokens, from before reports said whether that was priced. */
      priceUnknownRuns: number;
    }>;
  }>;
  /** Costliest chats first. A null id is every deleted chat, counted together,
   *  or (with `noChat`) the runs that never had a chat. */
  chats: Array<{ conversationId: string | null; noChat?: boolean; title: string | null; spentUsd: number; savedUsd: number; runs: number }>;
}

/**
 * Days in the report end at this browser's local midnight. The time zone is
 * sent by name, so a day on the other side of a daylight-saving change ends
 * at its own midnight; today's offset is the fallback where it has no name.
 */
export function fetchSpendReport(period: SpendPeriod): Promise<SpendReport> {
  let tz = '';
  try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone ?? ''; } catch { /* no Intl zone: use the offset */ }
  if (!tz) tz = String(-new Date().getTimezoneOffset());
  return json(fetch(`/api/usage/report?period=${period}&tz=${encodeURIComponent(tz)}`, { credentials: 'include' }));
}

// ── Conversation handoff (open-and-continue, web ↔ desktop) ──

/** A file going with a handed-off message: an image's bytes, or a document's text. */
export type HandoffAttachment =
  | { kind: 'image'; mime: string; filename: string | null; data: string }
  | { kind: 'document'; filename: string; text: string };

export interface HandoffMessage {
  role: string;
  content: string;
  attachments?: HandoffAttachment[];
}

/** An image upload's bytes, base64, for a handoff to the desktop app. */
export async function fetchUploadBase64(id: string): Promise<{ mime: string; data: string }> {
  const res = await fetch(`/api/uploads/${encodeURIComponent(id)}`, { credentials: 'include' });
  if (!res.ok) throw new Error(`Request failed: ${res.status}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { mime: (res.headers.get('content-type') ?? '').split(';')[0]!.trim(), data: btoa(bin) };
}

/** A document upload's text, as a run reads it. */
export function fetchUploadText(id: string): Promise<{ filename: string; text: string }> {
  return json(fetch(`/api/uploads/${encodeURIComponent(id)}/text`, { credentials: 'include' }));
}

export interface HandoffInput {
  title: string | null;
  skillId: string | null;
  messages: HandoffMessage[];
}

/** Snapshot the current transcript into a short-lived code to continue elsewhere. */
export function createHandoff(input: HandoffInput): Promise<{ code: string; expiresAt: number }> {
  return json(
    fetch('/api/handoff', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    }),
  );
}

/** Redeem a code minted on another surface → its transcript snapshot. */
export function fetchHandoff(
  code: string,
): Promise<{ title: string | null; skillId: string | null; messages: HandoffMessage[]; expiresAt: number }> {
  return json(fetch(`/api/handoff/${encodeURIComponent(code)}`, { credentials: 'include' }));
}

/** Seed a NEW cloud conversation from a redeemed transcript (owner-scoped). */
export function importConversation(
  input: HandoffInput,
): Promise<{ conversation: { id: string; title: string | null; skillId: string | null } }> {
  return json(
    fetch('/api/conversations/import', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    }),
  );
}

// ── Your own browser: devices paired with the browser relay ──

/** A device the signed-in user paired: the extension in a Chrome, or a computer through the CLI. */
export interface RelayDevice {
  id: string;
  name: string;
  kind: 'extension' | 'cli' | 'desktop';
  createdAt: number;
  lastSeenAt: number | null;
  online: boolean;
}

export async function fetchRelayDevices(): Promise<RelayDevice[]> {
  const body = await json<{ devices?: RelayDevice[] }>(fetch('/api/browser-relay/devices', { credentials: 'include' }));
  return body.devices ?? [];
}

/**
 * Which relay's routes manage a device. The browser relay's work for any kind of device and
 * also end a workspace it is serving; the workspace relay's are for a server that has
 * workspaces on and the browser relay off.
 */
export type RelayFamily = 'browser' | 'workspace';
const DEVICES_PATH: Record<RelayFamily, string> = { browser: '/api/browser-relay/devices', workspace: '/api/workspace-relay/devices' };

export function removeRelayDevice(id: string, family: RelayFamily = 'browser'): Promise<{ ok: boolean }> {
  return json(fetch(`${DEVICES_PATH[family]}/${encodeURIComponent(id)}`, { method: 'DELETE', credentials: 'include' }));
}

export function renameRelayDevice(id: string, name: string, family: RelayFamily = 'browser'): Promise<{ ok: boolean; name: string }> {
  return json(fetch(`${DEVICES_PATH[family]}/${encodeURIComponent(id)}`, {
    method: 'PATCH', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }),
  }));
}

// ── Where the user's runs get a browser (Settings → Browser) ──

export type BrowserSource = 'device' | 'endpoint' | 'desktop';
export interface BrowserPrefs {
  source: BrowserSource;
  /** The paired device browser runs use, or null for whichever was online most recently. */
  deviceId: string | null;
  /** Their own CDP endpoint, as its host only: the address itself is never sent back. */
  endpoint: { host: string } | null;
  /** What this server offers. */
  offers: { device: boolean; endpoint: boolean; desktop: boolean };
  privateEndpoints: boolean;
}

export function fetchBrowserPrefs(): Promise<BrowserPrefs> {
  return json(fetch('/api/browser/prefs', { credentials: 'include' }));
}

/** Which paired device browser runs use; null for whichever was online most recently. */
export function setBrowserDevice(deviceId: string | null): Promise<BrowserPrefs> {
  return json(fetch('/api/browser/prefs', {
    method: 'PUT', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ deviceId }),
  }));
}

export function setBrowserSource(source: BrowserSource): Promise<BrowserPrefs> {
  return json(fetch('/api/browser/prefs', {
    method: 'PUT', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ source }),
  }));
}

export function saveBrowserEndpoint(url: string): Promise<BrowserPrefs> {
  return json(fetch('/api/browser/endpoint', {
    method: 'PUT', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url }),
  }));
}

export function removeBrowserEndpoint(): Promise<BrowserPrefs> {
  return json(fetch('/api/browser/endpoint', { method: 'DELETE', credentials: 'include' }));
}

// ── Connected apps (/v1 API keys) ──

/**
 * An outside app's access to /v1: an API key the user made (never listed itself),
 * or an app they signed in to with Cascade.
 */
export interface AppGrant {
  id: string;
  kind: 'key' | 'app';
  /** The key's name, or the name the app gave itself. */
  name: string;
  /** A key's last four characters, to tell keys apart. Empty for an app. */
  hint: string;
  /** For an app: the host it signs in back to. */
  host?: string | null;
  createdAt: number;
  lastUsedAt: number | null;
}

/** What the list shows of a provider saved for apps: never the key, only its last four characters. */
export interface SavedProviderSummary {
  type: ProviderConfig['type'];
  label: string | null;
  hint: string | null;
  host: string | null;
}

/** Provider keys saved for apps' runs. `enabled` is false when the server doesn't keep them. */
export interface AppProviderKeys {
  enabled: boolean;
  saved: SavedProviderSummary[] | null;
  updatedAt: number | null;
}

export async function fetchConnectedApps(): Promise<{ grants: AppGrant[]; providerKeys: AppProviderKeys }> {
  const body = await json<{ grants?: AppGrant[]; providerKeys?: AppProviderKeys }>(fetch('/api/apps', { credentials: 'include' }));
  return { grants: body.grants ?? [], providerKeys: body.providerKeys ?? { enabled: false, saved: null, updatedAt: null } };
}

/** Saves (replaces) the provider keys apps' runs use. */
export async function saveAppProviderKeys(providers: ProviderConfig[]): Promise<AppProviderKeys> {
  const body = await json<{ providerKeys: AppProviderKeys }>(fetch('/api/apps/provider-keys', {
    method: 'PUT', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ providers }),
  }));
  return body.providerKeys;
}

export async function removeAppProviderKeys(): Promise<AppProviderKeys> {
  const body = await json<{ providerKeys: AppProviderKeys }>(fetch('/api/apps/provider-keys', { method: 'DELETE', credentials: 'include' }));
  return body.providerKeys;
}

/** Makes a key. The response is the only time the key itself is shown. */
export function createAppKey(name: string): Promise<{ grant: AppGrant; key: string }> {
  return json(fetch('/api/apps/keys', {
    method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }),
  }));
}

export function revokeAppGrant(id: string): Promise<{ ok: boolean }> {
  return json(fetch(`/api/apps/${encodeURIComponent(id)}`, { method: 'DELETE', credentials: 'include' }));
}

// ── Sign in with Cascade (consent page) ──

/** What the consent page shows: the app's own name, and the host it returns to. */
export interface OAuthRequestInfo { client: { name: string }; host: string; redirectUri: string }

/** A request the server refused. `redirect` is set when the error goes back to the app. */
export class OAuthRequestError extends Error {
  constructor(message: string, readonly redirect: string | null) { super(message); }
}

async function oauthJson<T>(p: Promise<Response>): Promise<T> {
  const res = await p;
  const body = await res.json().catch(() => ({})) as { error?: string; redirect?: string | null };
  if (!res.ok) throw new OAuthRequestError(body.error ?? `Request failed: ${res.status}`, body.redirect ?? null);
  return body as T;
}

export function fetchOAuthRequest(search: string): Promise<OAuthRequestInfo> {
  return oauthJson(fetch(`/api/oauth/authorize${search}`, { credentials: 'include' }));
}

/** Allow or refuse; the answer is where to send the user (back to the app). */
export function decideOAuthRequest(params: Record<string, string>, decision: 'allow' | 'deny'): Promise<{ redirect: string }> {
  return oauthJson(fetch('/api/oauth/authorize', {
    method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...params, decision }),
  }));
}

// ── Projects ──

export interface Project { id: string; name: string; instructions: string; createdAt: number; chats: number }

const send = (method: string, body?: unknown): RequestInit => ({
  method, credentials: 'include', ...(body !== undefined ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
});
const at = (id: string) => encodeURIComponent(id);

export const createProject = (p: { name: string; instructions: string }): Promise<{ project: Project }> => json(fetch('/api/projects', send('POST', p)));
export const updateProject = (id: string, p: { name: string; instructions: string }): Promise<{ project: Project }> => json(fetch(`/api/projects/${at(id)}`, send('PUT', p)));
export const deleteProject = (id: string): Promise<{ ok: boolean }> => json(fetch(`/api/projects/${at(id)}`, send('DELETE')));
export const fetchProjectChats = (id: string): Promise<{ conversations: CloudConversation[] }> => json(fetch(`/api/projects/${at(id)}/conversations`, { credentials: 'include' }));
export const moveToProject = (conversationId: string, projectId: string | null): Promise<{ ok: boolean }> => json(fetch(`/api/conversations/${at(conversationId)}/project`, send('PUT', { projectId })));

// ── Shared chats ──

export interface Share { token: string; conversationId: string; title: string | null; receipts: boolean; messages: number; createdAt: number; updatedAt: number }

/** Looked at, each as far as the message `leaf`: what came after that stays new. */
export const markSeen = (chats: ReadonlyArray<{ id: string; leaf: string | null }>): Promise<{ ok: boolean }> => json(fetch('/api/conversations/seen', send('POST', { chats })));
export const fetchShare = (conversationId: string): Promise<{ share: Share | null }> => json(fetch(`/api/conversations/${at(conversationId)}/share`, { credentials: 'include' }));
export const fetchShares = (): Promise<{ shares: Share[] }> => json(fetch('/api/shares', { credentials: 'include' }));
/** Shares the chat as it is now, behind the link it has or a new one. */
export const shareChat = (conversationId: string, receipts: boolean): Promise<{ share: Share }> => json(fetch(`/api/conversations/${at(conversationId)}/share`, send('PUT', { receipts })));
/** Shows or hides receipts behind the link, leaving the shared copy as it is. */
export const setShareReceipts = (conversationId: string, receipts: boolean): Promise<{ share: Share }> => json(fetch(`/api/conversations/${at(conversationId)}/share`, send('PATCH', { receipts })));
export const stopSharing = (conversationId: string): Promise<{ ok: boolean }> => json(fetch(`/api/conversations/${at(conversationId)}/share`, send('DELETE')));

export interface SharedChat {
  title: string | null;
  updatedAt: number;
  messages: Array<{ role: 'user' | 'assistant'; content: string; attachments?: number; receipt?: { model: string | null; costUsd: number | null; savedUsd: number } }>;
}
export const fetchSharedChat = (token: string): Promise<SharedChat> => json(fetch(`/api/shared/${at(token)}`));
export const continueSharedChat = (token: string): Promise<{ conversationId: string }> => json(fetch(`/api/shared/${at(token)}/continue`, send('POST')));

// ── Scheduled tasks ──

export type ScheduleRule =
  | { every: 'hour'; minute: number }
  | { every: 'day' | 'weekday'; hour: number; minute: number }
  | { every: 'week' | 'month'; day: number; hour: number; minute: number };
export interface ScheduleInput { name: string; prompt: string; rule: ScheduleRule; timeZone: string; webSearch: boolean; connectors: boolean; enabled: boolean }
export interface Schedule extends ScheduleInput {
  id: string;
  conversationId: string | null;
  nextAt: number;
  lastAt: number | null;
  lastStatus: 'running' | 'done' | 'failed' | null;
  lastError: string | null;
}
/** Whose model keys scheduled tasks run on: this server's, ones the person saved, none yet, or it can't keep any. */
export type ScheduleKeys = 'server' | 'saved' | 'none' | 'unavailable';

export const fetchSchedules = (): Promise<{ schedules: Schedule[]; keys: ScheduleKeys; limit: number }> => json(fetch('/api/schedules', { credentials: 'include' }));
export const createSchedule = (s: ScheduleInput): Promise<{ schedule: Schedule }> => json(fetch('/api/schedules', send('POST', s)));
export const updateSchedule = (id: string, s: ScheduleInput): Promise<{ schedule: Schedule }> => json(fetch(`/api/schedules/${at(id)}`, send('PUT', s)));
export const deleteSchedule = (id: string): Promise<{ ok: boolean }> => json(fetch(`/api/schedules/${at(id)}`, send('DELETE')));
export const runScheduleNow = (id: string): Promise<{ schedule: Schedule }> => json(fetch(`/api/schedules/${at(id)}/run`, send('POST')));

// ── Notifications ──

export const fetchPushKey = (): Promise<{ publicKey: string }> => json(fetch('/api/push/key', { credentials: 'include' }));
export const savePushSubscription = (s: PushSubscriptionJSON): Promise<{ ok: boolean }> => json(fetch('/api/push/subscriptions', send('POST', { endpoint: s.endpoint, keys: s.keys })));
export const removePushSubscription = (endpoint: string): Promise<{ ok: boolean }> => json(fetch('/api/push/subscriptions', send('DELETE', { endpoint })));
export const sendTestNotification = (): Promise<{ ok: boolean }> => json(fetch('/api/push/test', send('POST')));
