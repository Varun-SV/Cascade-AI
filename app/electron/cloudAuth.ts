// ─────────────────────────────────────────────
//  Cascade Desktop — Cloud account (native sign-in)
// ─────────────────────────────────────────────
//
// Optional sign-in to Cascade Cloud from the desktop, so a user can browse and
// continue the chats they started on the web. Uses the shared `CloudClient`
// (from the Cascade core bundle) to run the RFC 8252 loopback OAuth flow — the
// system browser handles the provider login, a one-time code lands on a local
// 127.0.0.1 listener, and PKCE (not a secret) proves this client. No OAuth
// provider secret or token ever touches the desktop; only the Cascade-issued
// access + refresh tokens are stored, and those are encrypted at rest.
//
// Storage: Electron `safeStorage` (OS keychain / DPAPI) when available; a local
// AES-256-GCM key file (0600) as a fallback on machines without a keyring
// (e.g. Linux without libsecret). See docs/native-auth.md.

import { app, dialog, ipcMain, safeStorage, shell } from 'electron';
import { join } from 'node:path';
import { readFileSync, writeFileSync, rmSync, mkdirSync, chmodSync } from 'node:fs';
import { randomBytes, createCipheriv, createDecipheriv } from 'node:crypto';
import { accountMismatch, ACCOUNT_CHANGED, isAccountChangedError, isSyncOffError, pinnedStore, sendGate } from './cloud-account';
import { fileSyncConsent, SYNC_OFF } from './cloud-sync-consent';

// ── Shapes shared with the renderer (mirror the SDK's cloud types) ──

interface StoredUser { id: string; email: string | null; name: string | null; plan?: string }

interface CloudSession {
  serverUrl: string;
  accessToken: string;
  accessExpiresAt: number;
  refreshToken: string;
  user: StoredUser;
}

interface SessionStore {
  load(): CloudSession | null;
  save(session: CloudSession): void;
  clear(): void;
}

interface EncBlob { ciphertext: string; salt: string; iv: string }

/** A message on the active path of a cloud conversation (with branching data). */
interface CloudMsg {
  id?: string;
  parentId?: string | null;
  role: string;
  content: string;
  tier?: string | null;
  model?: string | null;
  costUsd?: number | null;
  siblingIds?: string[];
}

/** A locally-executed turn to persist into the shared cloud conversation. */
interface CloudTurn {
  userContent: string;
  assistant: { content: string; tier?: string | null; model?: string | null; costUsd?: number | null; why?: string | null };
  editOfMessageId?: string;
  regenerateFromUserMessageId?: string;
}

interface CloudClientLike {
  runLoopbackLogin(
    openUrl: (url: string) => void | Promise<void>,
    opts: { provider?: 'google' | 'github'; signal?: AbortSignal; timeoutMs?: number },
  ): Promise<CloudSession>;
  listConversations(): Promise<Array<{ id: string; title: string; updatedAt?: number }>>;
  getMessages(id: string): Promise<CloudMsg[]>;
  createConversation(title?: string): Promise<{ id: string; title: string | null }>;
  appendTurn(id: string, turn: CloudTurn): Promise<CloudMsg[]>;
  recordRunSpend(run: { conversationId: string | null; outcome: 'answered' | 'failed' | 'stopped'; costUsd: number; why: string; runId?: string; endedAt?: number }): Promise<{ recorded: boolean }>;
  selectBranch(id: string, messageId: string): Promise<CloudMsg[]>;
  deleteMessage(id: string, messageId: string): Promise<CloudMsg[]>;
  renameConversation(id: string, title: string): Promise<void>;
  deleteConversation(id: string): Promise<void>;
  pullSecrets(): Promise<{ blob: EncBlob | null; version?: number; updatedAt?: number }>;
  pushSecrets(blob: EncBlob): Promise<{ version: number; updatedAt: number }>;
  logout(): Promise<void>;
  relayServer(): Promise<{ serverId: string; serverKey: string; controlPath: string; runPath: string }>;
  registerRelayDevice(input: { name: string; kind: 'cli' | 'desktop'; publicKey: string }): Promise<{ device: { id: string; name: string }; serverId: string; serverKey: string }>;
  removeRelayDevice(id: string): Promise<void>;
}

/** What pairing this app as a relay device needs of the signed-in account. */
export type RelayCloudClient = Pick<CloudClientLike, 'relayServer' | 'registerRelayDevice' | 'removeRelayDevice'>;

type CloudClientCtor = new (serverUrl: string, dir?: string, store?: SessionStore, options?: { beforeSend?: () => void }) => CloudClientLike;

// The subset of the Cascade core bundle this module uses.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Cfg = any;
interface McpFileStore { clear(): void }
interface CoreExports {
  CloudClient: CloudClientCtor;
  DEFAULT_CLOUD_URL: string;
  gatherSyncBundle: (config: Cfg) => unknown;
  applySyncBundle: (bundle: unknown, config: Cfg, cleanup?: { removed: string[]; clearedPins: string[]; revokedCredentials?: number; unusableCredentials?: number }) => Cfg;
  encryptSyncBlob: (data: unknown, passphrase: string) => Promise<EncBlob>;
  decryptSyncBlob: (blob: EncBlob, passphrase: string) => Promise<unknown>;
  connectMcpWithLoopbackOAuth: (opts: { serverUrl: string; store: McpFileStore; openUrl: (u: string) => void; clientName?: string }) => Promise<unknown>;
  FileMcpOAuthStore: new (path: string) => McpFileStore;
  mcpServerPrefix: (serverName: string) => string;
  uniqueMcpServerName: (desired: string, existingNames: string[]) => string;
  disambiguateMcpServerNames: <T extends { name: string }>(servers: T[]) => { servers: T[]; renames: Array<{ from: string; to: string }> };
  removeMcpServerDenials: (disabledTools: string[] | undefined, serverName: string) => string[] | undefined;
  describeMcpServer: (server: unknown) => string;
  discoverMcpTools: (servers: unknown[], opts: { trusted: string[] }) => Promise<Array<{
    server: string;
    tools: Array<{ server: string; tool: string; name: string; description: string }>;
    error?: string;
  }>>;
}

/** Live config access, so a pulled bundle takes effect without a backend restart. */
export interface ConfigHooks {
  getConfig: () => Cfg | null;
  persistConfig: () => Promise<void>;
}

type StorageMode = 'keychain' | 'encrypted-file';

/** Envelope written to disk — never contains plaintext tokens. */
interface Envelope { mode: 'safeStorage' | 'aesgcm'; blob: string; iv?: string; tag?: string }

// ── Encrypted-at-rest session store ─────────────

class SafeStorageSessionStore implements SessionStore {
  private file(): string { return join(app.getPath('userData'), 'cloud-session.enc'); }
  private keyFile(): string { return join(app.getPath('userData'), 'cloud-session.key'); }

  /** How the session is protected right now — surfaced to the user honestly. */
  storageMode(): StorageMode {
    return safeStorage.isEncryptionAvailable() ? 'keychain' : 'encrypted-file';
  }

  load(): CloudSession | null {
    try {
      const env = JSON.parse(readFileSync(this.file(), 'utf-8')) as Envelope;
      let json: string;
      if (env.mode === 'safeStorage') {
        json = safeStorage.decryptString(Buffer.from(env.blob, 'base64'));
      } else {
        const key = readFileSync(this.keyFile());
        const dec = createDecipheriv('aes-256-gcm', key, Buffer.from(env.iv ?? '', 'base64'));
        dec.setAuthTag(Buffer.from(env.tag ?? '', 'base64'));
        json = Buffer.concat([dec.update(Buffer.from(env.blob, 'base64')), dec.final()]).toString('utf-8');
      }
      const parsed = JSON.parse(json) as CloudSession;
      if (!parsed?.refreshToken || !parsed?.serverUrl) return null;
      return parsed;
    } catch {
      return null; // no session, unreadable, or tampered
    }
  }

  save(session: CloudSession): void {
    mkdirSync(app.getPath('userData'), { recursive: true });
    const json = JSON.stringify(session);
    let env: Envelope;
    if (safeStorage.isEncryptionAvailable()) {
      env = { mode: 'safeStorage', blob: safeStorage.encryptString(json).toString('base64') };
    } else {
      const key = this.ensureKey();
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const blob = Buffer.concat([cipher.update(json, 'utf-8'), cipher.final()]);
      env = { mode: 'aesgcm', blob: blob.toString('base64'), iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64') };
    }
    this.writeSecure(this.file(), Buffer.from(JSON.stringify(env), 'utf-8'));
  }

  clear(): void {
    try { rmSync(this.file()); } catch { /* already gone */ }
  }

  /** A stable 32-byte key for the fallback path (created once, 0600). */
  private ensureKey(): Buffer {
    try {
      const k = readFileSync(this.keyFile());
      if (k.length === 32) return k;
    } catch { /* create below */ }
    const key = randomBytes(32);
    this.writeSecure(this.keyFile(), key);
    return key;
  }

  private writeSecure(path: string, data: Buffer): void {
    mkdirSync(app.getPath('userData'), { recursive: true });
    writeFileSync(path, data, { mode: 0o600 });
    try { chmodSync(path, 0o600); } catch { /* non-POSIX filesystem */ }
  }
}

// ── IPC wiring ──────────────────────────────────

/**
 * Register the `cloud:*` IPC handlers. `loadCore` returns the Cascade core
 * bundle (same loader `main.ts` uses for the backend), from which we pull the
 * shared `CloudClient` and default cloud URL.
 */
/** What the backend reads as a run ends: who is signed in, to which server, and whether syncing is on. */
export interface CloudAuthHandle {
  account(): { userId: string; serverUrl: string } | null;
  syncAllowed(): boolean;
  /** The signed-in account's client, for pairing this app as a relay device; null when signed out. */
  relayClient(): RelayCloudClient | null;
  /** Called after a sign-in or a sign-out: the account signed in may have changed. */
  onAccountChange(listener: () => void): void;
}

export function registerCloudAuthIpc(loadCore: () => unknown, hooks: ConfigHooks): CloudAuthHandle {
  const store = new SafeStorageSessionStore();
  const core = () => loadCore() as CoreExports;
  const serverUrl = (process.env['CASCADE_CLOUD_URL'] || '').trim().replace(/\/$/, '') || core().DEFAULT_CLOUD_URL;
  const client = (): CloudClientLike => new (core().CloudClient)(serverUrl, undefined, store);
  // Whether the user lets runs be copied to the cloud (see cloud-sync-consent.ts).
  const consent = fileSyncConsent(join(app.getPath('userData'), 'cloud-sync.json'));

  let loginAbort: AbortController | null = null;
  const accountListeners: Array<() => void> = [];
  const accountChanged = (): void => { for (const l of accountListeners) { try { l(); } catch { /* one listener's failure isn't the sign-in's */ } } };

  const status = () => {
    const s = store.load();
    return { signedIn: !!s, user: s?.user ?? null, serverUrl, storage: store.storageMode() };
  };

  ipcMain.handle('cloud:status', () => status());

  ipcMain.handle('cloud:login', async (_e, provider: unknown) => {
    loginAbort?.abort(); // a fresh attempt supersedes any in-flight one
    loginAbort = new AbortController();
    const p: 'google' | 'github' = provider === 'github' ? 'github' : 'google';
    try {
      await client().runLoopbackLogin((url) => { void shell.openExternal(url); }, { provider: p, signal: loginAbort.signal });
      accountChanged();
      return { ok: true, ...status() };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Sign-in failed.' };
    } finally {
      loginAbort = null;
    }
  });

  ipcMain.handle('cloud:cancelLogin', () => { loginAbort?.abort(); return { ok: true }; });

  ipcMain.handle('cloud:logout', async () => {
    try { await client().logout(); } catch { /* revoke is best-effort; local state still clears */ }
    accountChanged();
    return { ok: true, ...status() };
  });

  ipcMain.handle('cloud:sessions', async () => {
    try { return { ok: true, conversations: await client().listConversations() }; }
    catch (err) { return { ok: false, error: err instanceof Error ? err.message : 'Could not load your cloud chats.', conversations: [] }; }
  });

  ipcMain.handle('cloud:messages', async (_e, id: unknown) => {
    try { return { ok: true, messages: await client().getMessages(String(id)) }; }
    catch (err) { return { ok: false, error: err instanceof Error ? err.message : 'Could not load that chat.', messages: [] }; }
  });

  // ── Cloud-backed sessions: write + branch ops (shared with web + CLI) ──
  // A request may name the account it is for (the run mirror does): checked
  // against the session signed in now, just before the request reads it.
  const otherAccount = (expected: unknown) => accountMismatch(expected, store.load()?.user?.id, serverUrl);
  // And the client for such a request sees only that account's session, so a
  // refresh-and-retry on a 401 cannot go out under an account signed in since.
  // Its requests also re-check the sync opt-out just before each one leaves
  // (after a refresh, and before a retry after a 401), not only on entry.
  const clientFor = (expected: unknown): CloudClientLike => {
    const userId = expected && typeof expected === 'object' ? (expected as { userId?: unknown }).userId : undefined;
    return typeof userId === 'string'
      ? new (core().CloudClient)(serverUrl, undefined, pinnedStore(store, userId), { beforeSend: sendGate(() => consent.allowed()) })
      : client();
  };
  // A request that failed because the sign-in changed under it (during a
  // refresh, say) answers as refused, so the mirror applies the account-switch
  // rule to it rather than retrying it.
  const changedUnder = (err: unknown, expected: unknown) => isAccountChangedError(err) || otherAccount(expected);
  // The run mirror's requests (they name an account) are refused while syncing
  // is off now, whatever it was when the run ended.
  const syncOff = (expected: unknown) => expected !== undefined && expected !== null && !consent.allowed();

  ipcMain.handle('cloud:syncOptOut', () => ({ ok: true, optedOut: !consent.allowed() }));
  // The window hands over the opt-out an earlier build kept in its storage.
  // Until this has run once, syncing reads as off (see cloud-sync-consent.ts).
  ipcMain.handle('cloud:adoptSyncSetting', (_e, legacyOptedOut: unknown) => {
    if (typeof legacyOptedOut !== 'boolean') return { ok: false, error: 'Invalid setting.' };
    try { return { ok: true, optedOut: !consent.adoptLegacy(legacyOptedOut) }; }
    catch (err) { return { ok: false, optedOut: !consent.allowed(), error: err instanceof Error ? err.message : 'Could not save that setting.' }; }
  });
  ipcMain.handle('cloud:setSyncOptOut', (_e, optedOut: unknown) => {
    if (typeof optedOut !== 'boolean') return { ok: false, error: 'Invalid setting.' };
    try { consent.setOptedOut(optedOut); return { ok: true, optedOut: !consent.allowed() }; }
    catch (err) { return { ok: false, optedOut: !consent.allowed(), error: err instanceof Error ? err.message : 'Could not save that setting.' }; }
  });

  ipcMain.handle('cloud:createConversation', async (_e, title: unknown, expected?: unknown) => {
    if (otherAccount(expected)) return ACCOUNT_CHANGED;
    if (syncOff(expected)) return SYNC_OFF;
    try { return { ok: true, conversation: await clientFor(expected).createConversation(typeof title === 'string' ? title : undefined) }; }
    catch (err) {
      if (changedUnder(err, expected)) return ACCOUNT_CHANGED;
      if (isSyncOffError(err)) return SYNC_OFF;
      return { ok: false, error: err instanceof Error ? err.message : 'Could not create a cloud chat.' };
    }
  });

  ipcMain.handle('cloud:appendTurn', async (_e, id: unknown, turn: unknown, expected?: unknown) => {
    if (otherAccount(expected)) return { ...ACCOUNT_CHANGED, messages: [] };
    if (syncOff(expected)) return { ...SYNC_OFF, messages: [] };
    try { return { ok: true, messages: await clientFor(expected).appendTurn(String(id), turn as CloudTurn) }; }
    catch (err) {
      if (changedUnder(err, expected)) return { ...ACCOUNT_CHANGED, messages: [] };
      if (isSyncOffError(err)) return { ...SYNC_OFF, messages: [] };
      return { ok: false, error: err instanceof Error ? err.message : 'Could not save that turn.', messages: [] };
    }
  });

  // A local run with no turn to copy: its spend goes to the account's report
  // all the same. The renderer's input is checked, not trusted.
  ipcMain.handle('cloud:recordRunSpend', async (_e, run: unknown, expected?: unknown) => {
    const r = (run && typeof run === 'object' ? run : {}) as Record<string, unknown>;
    const outcome = r['outcome'] === 'answered' || r['outcome'] === 'failed' || r['outcome'] === 'stopped' ? r['outcome'] : null;
    const costUsd = typeof r['costUsd'] === 'number' && Number.isFinite(r['costUsd']) && r['costUsd'] >= 0 ? r['costUsd'] : null;
    const why = typeof r['why'] === 'string' ? r['why'] : null;
    const conversationId = typeof r['conversationId'] === 'string' ? r['conversationId'] : null;
    const runId = typeof r['runId'] === 'string' ? r['runId'] : undefined;
    const endedAt = typeof r['endedAt'] === 'number' && Number.isFinite(r['endedAt']) ? r['endedAt'] : undefined;
    if (!outcome || costUsd === null || why === null) return { ok: false, error: 'Invalid run.' };
    if (otherAccount(expected)) return ACCOUNT_CHANGED;
    if (syncOff(expected)) return SYNC_OFF;
    try { return { ok: true, ...(await clientFor(expected).recordRunSpend({ conversationId, outcome, costUsd, why, ...(runId ? { runId } : {}), ...(endedAt !== undefined ? { endedAt } : {}) })) }; }
    catch (err) {
      if (changedUnder(err, expected)) return ACCOUNT_CHANGED;
      if (isSyncOffError(err)) return SYNC_OFF;
      return { ok: false, error: err instanceof Error ? err.message : 'Could not record that run.' };
    }
  });

  ipcMain.handle('cloud:selectBranch', async (_e, id: unknown, messageId: unknown) => {
    try { return { ok: true, messages: await client().selectBranch(String(id), String(messageId)) }; }
    catch (err) { return { ok: false, error: err instanceof Error ? err.message : 'Could not switch branch.', messages: [] }; }
  });

  ipcMain.handle('cloud:deleteMessage', async (_e, id: unknown, messageId: unknown) => {
    try { return { ok: true, messages: await client().deleteMessage(String(id), String(messageId)) }; }
    catch (err) { return { ok: false, error: err instanceof Error ? err.message : 'Could not delete that message.', messages: [] }; }
  });

  ipcMain.handle('cloud:renameConversation', async (_e, id: unknown, title: unknown) => {
    try { await client().renameConversation(String(id), String(title)); return { ok: true }; }
    catch (err) { return { ok: false, error: err instanceof Error ? err.message : 'Could not rename that chat.' }; }
  });

  ipcMain.handle('cloud:deleteConversation', async (_e, id: unknown) => {
    try { await client().deleteConversation(String(id)); return { ok: true }; }
    catch (err) { return { ok: false, error: err instanceof Error ? err.message : 'Could not delete that chat.' }; }
  });

  // ── Key sync (E2E-encrypted settings) ──

  ipcMain.handle('cloud:syncPush', async (_e, passphrase: unknown) => {
    const pass = String(passphrase ?? '');
    const cfg = hooks.getConfig();
    if (!cfg) return { ok: false, error: 'Your settings are not ready yet.' };
    if (!pass) return { ok: false, error: 'Enter a passphrase.' };
    try {
      const { gatherSyncBundle, encryptSyncBlob } = core();
      const blob = await encryptSyncBlob(gatherSyncBundle(cfg), pass);
      const r = await client().pushSecrets(blob);
      return { ok: true, version: r.version };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Sync failed.' };
    }
  });

  ipcMain.handle('cloud:syncPull', async (_e, passphrase: unknown) => {
    const pass = String(passphrase ?? '');
    const cfg = hooks.getConfig();
    if (!cfg) return { ok: false, error: 'Your settings are not ready yet.' };
    if (!pass) return { ok: false, error: 'Enter a passphrase.' };
    let blob: EncBlob | null;
    try {
      ({ blob } = await client().pullSecrets());
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Could not reach your account.' };
    }
    if (!blob) return { ok: true, empty: true };
    // The decrypt is caught SEPARATELY from everything after it. Wrapping the
    // whole phase in one catch meant a read-only config, a persist failure or an
    // invalid merged shape all reported "check your passphrase" — sending the
    // user to retry a passphrase that was already correct. The CLI split these
    // phases for exactly this reason; the desktop kept the original shape.
    const { decryptSyncBlob, applySyncBundle } = core();
    let bundle: unknown;
    try {
      bundle = await decryptSyncBlob(blob, pass);
    } catch {
      // AES-GCM's auth-tag check is what fails on a wrong passphrase.
      return { ok: false, error: 'Could not decrypt — check your passphrase.' };
    }

    try {
      // A blob pushed by an older build can carry a provider this version no
      // longer supports. applySyncBundle strips it; collect what went so the
      // renderer can say so rather than a key appearing to vanish.
      const cleanup = {
        removed: [] as string[],
        clearedPins: [] as string[],
        revokedCredentials: 0,
        unusableCredentials: 0,
      };
      const merged = applySyncBundle(bundle, cfg, cleanup);
      // Apply onto the live config object in place so the running backend picks
      // it up without a restart (mirrors cascade:updateSettings), then persist.
      cfg.providers = merged.providers;
      if (merged.tools) {
        cfg.tools = cfg.tools ?? {};
        cfg.tools.webSearch = merged.tools.webSearch;
        cfg.tools.mcpServers = merged.tools.mcpServers;
        // The per-tool selections travel WITH the servers. Copying the servers
        // but not this installed the synced connector with every tool switched
        // back on — including a destructive one the user had deliberately
        // turned off — which is the exact asymmetry putting disabledTools in
        // the bundle was meant to close.
        cfg.tools.disabledTools = merged.tools.disabledTools;
      }
      cfg.models = merged.models;
      cfg.budget = merged.budget;
      cfg.autoBias = merged.autoBias;
      cfg.cascadeAuto = merged.cascadeAuto;
      cfg.extendedContext = merged.extendedContext;
      cfg.autonomy = merged.autonomy;
      await hooks.persistConfig();
      return {
        ok: true,
        applied: true,
        // A dropped subscription credential counts as something to report:
        // without it a bundle whose only content was that dead token produced
        // an empty cleanup and the renderer said "Applied" over a key that had
        // just been discarded.
        ...(cleanup.removed.length || cleanup.clearedPins.length
          || cleanup.revokedCredentials || cleanup.unusableCredentials
          ? {
            skipped: {
              removed: cleanup.removed,
              clearedPins: cleanup.clearedPins,
              revokedCredentials: cleanup.revokedCredentials,
              // A live bearer that named no gateway is also discarded, and for
              // a different reason than a revoked one — the desktop knew only
              // about `revokedCredentials`, so it dropped the credential and
              // reported a clean sync.
              unusableCredentials: cleanup.unusableCredentials,
            },
          }
          : {}),
      };
    } catch (err) {
      // Past the decrypt: the bundle was read fine and something else went
      // wrong. Say so, rather than blaming a passphrase that worked.
      return {
        ok: false,
        error: err instanceof Error
          ? `Restored data could not be applied: ${err.message}`
          : 'Restored data could not be applied.',
      };
    }
  });

  // ── MCP servers (OAuth connect) ──

  const safeName = (name: string) => name.replace(/[^a-z0-9._-]/gi, '_').slice(0, 64) || 'server';
  const hostnameOf = (url: string) => { try { return new URL(url).hostname; } catch { return 'mcp-server'; } };

  // `uniqueMcpServerName` / `disambiguateMcpServerNames` live in the SDK
  // (src/tools/tool-name.ts) rather than duplicated here, so this guard and the
  // one `ConfigManager.load()` runs against a hand-edited or CLI-written config
  // can never drift onto different suffix formats — which would itself produce
  // a collision the two disagree about.

  ipcMain.handle('mcp:list', () => {
    const cfg = hooks.getConfig();
    const servers = (cfg?.tools?.mcpServers ?? []) as Array<{ name: string; url?: string; command?: string; headers?: unknown; oauthStore?: string; readOnlyPreset?: string }>;
    return {
      servers: servers.map((s) => ({
        name: s.name,
        target: s.url ?? s.command ?? '',
        readOnlyPreset: s.readOnlyPreset,
        kind: s.oauthStore ? 'oauth' : s.headers ? 'token' : s.command ? 'local' : 'open',
      })),
    };
  });

  ipcMain.handle('mcp:connectOAuth', async (_e, arg: unknown) => {
    const a = (arg ?? {}) as { url?: string; name?: string };
    const url = String(a.url ?? '').trim();
    const name = String(a.name ?? '').trim() || hostnameOf(url);
    if (!/^https:\/\//i.test(url)) return { ok: false, error: 'Enter an https MCP server URL.' };
    const cfg = hooks.getConfig();
    if (!cfg) return { ok: false, error: 'Your settings are not ready yet.' };
    const { connectMcpWithLoopbackOAuth, FileMcpOAuthStore } = core();
    cfg.tools = cfg.tools ?? {};
    const servers = (cfg.tools.mcpServers ?? []) as Array<{ name: string; readOnlyPreset?: string }>;
    // Re-connecting the SAME server updates it in place; only a genuinely new
    // one that would collide gets suffixed.
    const existingIdx = servers.findIndex((s) => s.name === name);
    if (servers[existingIdx]?.readOnlyPreset) return { ok: false, error: 'Choose another name. This one belongs to a read-only app.' };
    const finalName = existingIdx >= 0
      ? name
      : core().uniqueMcpServerName(name, servers.map((s) => s.name));
    const storePath = join(app.getPath('userData'), 'mcp-oauth', `${safeName(finalName)}.json`);
    try {
      await connectMcpWithLoopbackOAuth({
        serverUrl: url,
        store: new FileMcpOAuthStore(storePath),
        clientName: 'Cascade AI',
        openUrl: (u) => { void shell.openExternal(u); },
      });
      const entry = { name: finalName, url, oauthStore: storePath };
      if (existingIdx >= 0) servers[existingIdx] = entry; else servers.push(entry);
      cfg.tools.mcpServers = servers;
      cfg.tools.mcpTrusted = Array.from(new Set([...(cfg.tools.mcpTrusted ?? []), finalName]));
      await hooks.persistConfig();
      return { ok: true, name: finalName };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Could not connect.' };
    }
  });

  // ── Per-tool selection ──
  //
  // A connected server usually brings dozens of tools and most are irrelevant
  // to any given workspace. Reported as: with GitHub connected, "in settings as
  // well i can not fine tune on what tools to be accessible and selection" —
  // you cannot select from a list you have never been shown. Discovery is a
  // live connect-list-disconnect rather than a cache, because a server's tool
  // list changes when a connector is re-authorised or the vendor ships new
  // endpoints, and a stale list would hide tools the user does have.
  ipcMain.handle('mcp:tools', async () => {
    const cfg = hooks.getConfig();
    const servers = (cfg?.tools?.mcpServers ?? []) as Array<{ name: string }>;
    if (!cfg || !servers.length) return { servers: [], disabled: [] };
    try {
      // Listing a server's tools connects to it, which for a local one runs
      // its command: one not approved yet is asked about first, and left out
      // on a no. This is also where the desktop approves one for its runs.
      const trusted = new Set<string>(cfg.tools.mcpTrusted ?? []);
      for (const server of servers.filter((s) => !trusted.has(s.name))) {
        const { response } = await dialog.showMessageBox({
          type: 'warning',
          message: `Allow the MCP server “${server.name.replace(/\s+/g, ' ').slice(0, 80)}” in this project?`,
          detail: `${core().describeMcpServer(server)}\n\nIt was in this project's settings but has not been approved. Allow it only if you know where it came from.`,
          buttons: ['Don\'t allow', 'Allow'], defaultId: 0, cancelId: 0, noLink: true,
        });
        if (response !== 1) continue;
        trusted.add(server.name);
        cfg.tools.mcpTrusted = [...trusted];
        await hooks.persistConfig();
      }
      const results = await core().discoverMcpTools(servers, { trusted: [...trusted] });
      return { servers: results, disabled: (cfg?.tools?.disabledTools ?? []) as string[] };
    } catch (err) {
      return { servers: [], disabled: [], error: err instanceof Error ? err.message : 'Could not list tools.' };
    }
  });

  // Stored as a DENY list, not an allow list: a server that adds a tool later
  // should make it available by default, the same as one connected today.
  // An allow list would silently freeze each connector at the shape it had on
  // the day the user last opened this panel.
  ipcMain.handle('mcp:setToolEnabled', async (_e, arg: unknown) => {
    const a = (arg ?? {}) as { name?: string; enabled?: boolean };
    const name = String(a.name ?? '').trim();
    if (!name) return { ok: false };
    const cfg = hooks.getConfig();
    if (!cfg) return { ok: false };
    cfg.tools = cfg.tools ?? {};
    const disabled = new Set((cfg.tools.disabledTools ?? []) as string[]);
    if (a.enabled) disabled.delete(name); else disabled.add(name);
    cfg.tools.disabledTools = Array.from(disabled);
    await hooks.persistConfig();
    return { ok: true, disabled: cfg.tools.disabledTools };
  });

  ipcMain.handle('mcp:remove', async (_e, name: unknown) => {
    const cfg = hooks.getConfig();
    const n = String(name ?? '');
    if (cfg?.tools?.mcpServers) {
      const match = (cfg.tools.mcpServers as Array<{ name: string; oauthStore?: string }>).find((s) => s.name === n);
      cfg.tools.mcpServers = (cfg.tools.mcpServers as Array<{ name: string }>).filter((s) => s.name !== n);
      cfg.tools.mcpTrusted = (cfg.tools.mcpTrusted ?? []).filter((x: string) => x !== n);
      // Drop this server's per-tool selections too. They live in one global
      // list here (unlike cloud, where they sit on the server row and vanish
      // with it), so leaving them behind meant reconnecting the same connector
      // later silently re-disabled tools the user had turned off in a previous
      // life of that connection — with nothing on screen explaining why.
      cfg.tools.disabledTools = core().removeMcpServerDenials(cfg.tools.disabledTools as string[] | undefined, n);
      if (match?.oauthStore) { try { new (core().FileMcpOAuthStore)(match.oauthStore).clear(); } catch { /* gone */ } }
      await hooks.persistConfig();
    }
    return { ok: true };
  });

  return {
    account: () => {
      const s = store.load();
      return s?.user?.id ? { userId: s.user.id, serverUrl } : null;
    },
    syncAllowed: () => consent.allowed(),
    relayClient: () => (store.load() ? client() : null),
    onAccountChange: (listener) => { accountListeners.push(listener); },
  };
}
