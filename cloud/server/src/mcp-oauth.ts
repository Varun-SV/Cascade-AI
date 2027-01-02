// ─────────────────────────────────────────────
//  Cascade Cloud — MCP OAuth connect (server side)
// ─────────────────────────────────────────────
//
// "Connect" an MCP server via OAuth instead of pasting a token. The MCP SDK (via
// #cascade-ai wrappers) drives discovery / DCR / PKCE / refresh; we hold the
// short-lived pending flow (keyed by state), persist the resulting tokens
// encrypted at rest, and hand a fresh Bearer header to each run. See
// docs/mcp-oauth.md.

import { randomBytes } from 'node:crypto';
import {
  clientFor, renewWork, workApp, type WorkGrant,
  readConnection, McpOAuthProvider, beginMcpOAuth, completeMcpOAuth, discoverMcpAuthServer, refreshMcpToken,
} from '#cascade-ai';
import type { McpOAuthState, McpOAuthStore, OAuthTokens, OAuthClientInformationMixed } from '#cascade-ai';
import type { CloudStore } from './db.js';
import { encryptAtRest, decryptAtRest } from './secrets.js';

/** The decrypted per-server OAuth record we persist. */
interface StoredMcpOAuth {
  clientInformation?: OAuthClientInformationMixed;
  tokens: OAuthTokens;
  authorizationServerUrl?: string;
  expiresAt?: number; // epoch ms
}

interface PendingFlow {
  reconnectId?: string;
  userId: string;
  serverUrl: string;
  name: string;
  connectorId: string | null;
  redirectUrl: string;
  state: McpOAuthState; // in-progress client reg + PKCE verifier (+ tokens after finish)
  createdAt: number;
}

const PENDING_TTL_MS = 10 * 60_000;

export interface FinishedOAuthConnect {
  reconnectId?: string;
  userId: string;
  serverUrl: string;
  name: string;
  connectorId: string | null;
  stored: StoredMcpOAuth;
}

/** Holds the in-flight OAuth connects (start → callback), swept by TTL. */
export class McpOAuthFlows {
  private pending = new Map<string, PendingFlow>();

  private sweep(): void {
    const now = Date.now();
    for (const [k, v] of this.pending) if (now - v.createdAt > PENDING_TTL_MS) this.pending.delete(k);
  }

  private storeFor(flow: PendingFlow): McpOAuthStore {
    return { load: () => flow.state, save: (s) => { flow.state = s; } };
  }

  /**
   * Begin an OAuth connect. Returns the authorize URL to send the browser to,
   * or null when the server doesn't advertise OAuth (caller falls back to a
   * pasted token).
   */
  async start(input: {
    serverUrl: string; name: string; connectorId: string | null; userId: string; redirectUrl: string; reconnectId?: string;
  }): Promise<{ authorizeUrl: string } | null> {
    this.sweep();
    const state = randomBytes(16).toString('hex');
    const flow: PendingFlow = { ...input, state: {}, createdAt: Date.now() };
    let captured: URL | undefined;
    const provider = new McpOAuthProvider({
      scope: readConnection(input.connectorId)?.scope,
      redirectUrl: input.redirectUrl,
      store: this.storeFor(flow),
      redirect: (url) => { captured = url; },
      clientName: 'Cascade AI',
      state,
    });
    let result: 'AUTHORIZED' | 'REDIRECT';
    try {
      result = await beginMcpOAuth(provider, input.serverUrl);
    } catch {
      return null; // discovery/registration failed → not an OAuth server for us
    }
    if (result !== 'REDIRECT' || !captured || captured.protocol !== 'https:') return null;
    this.pending.set(state, flow);
    return { authorizeUrl: captured.toString() };
  }

  cancel(state: string): void { this.pending.delete(state); }

  /** Finish the flow (callback): exchange the code, resolve the AS, return the record. */
  async finish(input: { state: string; code: string; userId?: string }): Promise<FinishedOAuthConnect> {
    this.sweep();
    const flow = this.pending.get(input.state);
    if (!flow) throw new Error('This authorization link has expired. Please try connecting again.');
    this.pending.delete(input.state);
    if ((flow.reconnectId || readConnection(flow.connectorId)) && input.userId !== flow.userId) throw new Error('Sign in again to connect this app.');

    const provider = new McpOAuthProvider({
      scope: readConnection(flow.connectorId)?.scope,
      redirectUrl: flow.redirectUrl,
      store: this.storeFor(flow),
      redirect: () => { /* no redirect on the finish leg */ },
      state: input.state,
    });
    await completeMcpOAuth(provider, flow.serverUrl, input.code);

    const tokens = flow.state.tokens;
    if (!tokens) throw new Error('Authorization completed but no tokens were issued.');
    const authorizationServerUrl = await discoverMcpAuthServer(flow.serverUrl);
    const stored: StoredMcpOAuth = {
      clientInformation: flow.state.clientInformation,
      tokens,
      authorizationServerUrl,
      expiresAt: tokens.expires_in ? Date.now() + tokens.expires_in * 1000 : undefined,
    };
    return { reconnectId: flow.reconnectId, userId: flow.userId, serverUrl: flow.serverUrl, name: flow.name, connectorId: flow.connectorId, stored };
  }
}

/** Encrypt a stored OAuth record for the DB. */
export function encodeOAuthBlob(stored: StoredMcpOAuth, secret: string): string {
  return encryptAtRest(JSON.stringify(stored), secret);
}

/**
 * One in-flight token refresh per server row.
 *
 * Tool discovery and the start of a chat run both resolve the same user's
 * servers, and a user who expands a connector's tool list while sending a
 * message triggers both at once. Each would decrypt the same refresh token and
 * present it to the authorization server; under RFC 9700's rotation guidance
 * the second presentation is of a token the AS has already retired, so that
 * caller's refresh throws and the resolver — which swallows refresh failures —
 * quietly drops the connector from its list. The run loses its tools with
 * nothing on screen saying why.
 *
 * Serialising per row makes the second caller wait and then re-read the row, so
 * it uses the token the first one just persisted instead of racing for a new
 * one. Single-process exclusion: the cloud runs as one Node process today, and
 * a multi-instance deployment would need the same guard in the database.
 */
const refreshLocks = new Map<string, Promise<unknown>>();

function withRowLock<T>(rowId: string, fn: () => Promise<T>): Promise<T> {
  const prev = refreshLocks.get(rowId) ?? Promise.resolve();
  // `.then(fn, fn)` so one caller's failure still releases the lock for the next.
  const run = prev.then(fn, fn);
  const tail = run.then(() => undefined, () => undefined);
  refreshLocks.set(rowId, tail);
  // Only the last waiter clears the entry, so a queue forming behind us keeps
  // its chain and the map does not grow for the process's lifetime.
  void tail.then(() => { if (refreshLocks.get(rowId) === tail) refreshLocks.delete(rowId); });
  return run;
}

interface RunServer {
  id: string; name: string; url: string; readOnlyPreset?: string; readAccess?: () => boolean;
  headers?: Record<string, string>; workGrant?: () => Promise<WorkGrant>;
}

/**
 * Resolve a user's enabled MCP servers into `{ name, url, headers }` for a run.
 * OAuth servers get a fresh Bearer token — refreshed and re-persisted when near
 * expiry — so runs never send a stale token.
 */
export async function resolveRunMcpServers(
  store: CloudStore, userId: string, secret: string, env: Record<string, unknown> = process.env,
): Promise<RunServer[]> {
  const rows = store.listEnabledMcpServerRows(userId);
  const out: RunServer[] = [];
  for (const row of rows) {
    const preset = readConnection(row.connectorId);
    if (row.connectorId?.endsWith('-read') && (!preset || row.url !== preset.url || !row.oauth_json || row.headers_json)) continue;
    if (row.headers_json) {
      out.push({ id: row.id, name: row.name, url: row.url, headers: JSON.parse(row.headers_json) as Record<string, string> });
      continue;
    }
    if (row.oauth_json) {
      const app = workApp(preset?.id);
      if (app && preset) {
        const client = clientFor(app, env, false);
        if (!client) continue;
        const context = JSON.stringify([userId, preset.id]);
        const readAccess = () => store.hasEnabledMcpGrant(row.id, userId, row.grantVersion);
        out.push({ id: row.id, name: row.name, url: app.url, readOnlyPreset: preset.id, readAccess,
          workGrant: () => withRowLock(row.id, async () => {
            const blob = store.getMcpServerOAuth(row.id, userId, row.grantVersion);
            if (!blob) throw new Error('App disconnected.');
            const current = JSON.parse(decryptAtRest(blob, secret, 'cascade-work-v1', context)) as WorkGrant;
            if (current.service !== app.id) throw new Error('App changed.');
            const next = await renewWork(current, client);
            if (current !== next) {
              const rotated = encryptAtRest(JSON.stringify(next), secret, 'cascade-work-v1', context);
              if (!readAccess() || !store.updateMcpServerOAuth(row.id, userId, rotated, blob)) throw new Error('App changed.');
            }
            return next;
          }),
        });
        continue;
      }
      try {
        const accessToken = await withRowLock(row.id, async () => {
          // Re-read INSIDE the lock. `row` was captured before waiting, and a
          // refresh that finished while we waited has already persisted a newer
          // blob — refreshing again from the captured copy would present the
          // rotated-away token.
          const current = store.getMcpServerOAuth(row.id, userId, row.grantVersion);
          if (!current) throw new Error('App disconnected.');
          let blob = JSON.parse(decryptAtRest(current, secret)) as StoredMcpOAuth;
          const refreshed = await ensureFreshToken(blob);
          if (refreshed) {
            blob = refreshed;
            const rotated = encryptAtRest(JSON.stringify(blob), secret);
            if (!store.updateMcpServerOAuth(row.id, userId, rotated, current)) {
              throw new Error('App connection changed.');
            }
          }
          return blob.tokens.access_token;
        });
        out.push({ id: row.id, name: row.name, url: row.url, ...(preset ? {
          readOnlyPreset: preset.id, readAccess: () => store.hasEnabledMcpGrant(row.id, userId, row.grantVersion),
        } : {}), headers: { Authorization: `Bearer ${accessToken}` } });
      } catch {
        // Undecodable or refresh failed — skip; the user can reconnect.
      }
      continue;
    }
    out.push({ id: row.id, name: row.name, url: row.url });
  }
  return out;
}

/** Refresh the token when it's within a minute of expiry; else null (unchanged). */
async function ensureFreshToken(blob: StoredMcpOAuth): Promise<StoredMcpOAuth | null> {
  const stillFresh = !blob.expiresAt || blob.expiresAt - Date.now() > 60_000;
  if (stillFresh) return null;
  if (!blob.tokens.refresh_token || !blob.authorizationServerUrl || !blob.clientInformation) return null;
  const tokens = await refreshMcpToken({
    authorizationServerUrl: blob.authorizationServerUrl,
    clientInformation: blob.clientInformation,
    refreshToken: blob.tokens.refresh_token,
  });
  return {
    ...blob,
    tokens: { ...tokens, refresh_token: tokens.refresh_token ?? blob.tokens.refresh_token },
    expiresAt: tokens.expires_in ? Date.now() + tokens.expires_in * 1000 : undefined,
  };
}
