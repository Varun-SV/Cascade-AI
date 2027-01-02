// ─────────────────────────────────────────────
//  Cascade Cloud Server — App access (/v1 API keys)
// ─────────────────────────────────────────────
//
// Lets an outside app (Open WebUI, AnythingLLM, an SDK script) call the
// OpenAI-compatible API with a key the user made, instead of pasting the
// hour-long sign-in token.
//
// A key reaches /v1 and nothing else. That is structural, not a check someone
// has to remember: keys are opaque random strings, and every other route (the
// account API and the socket) verifies a signed session JWT, which a key can
// never pass. Only a key's SHA-256 is stored; it has 256 bits of randomness,
// so a slow hash would add nothing.

import { createHash, randomBytes } from 'node:crypto';
import type { Express, Response } from 'express';
import type { ProviderConfig } from '#cascade-ai';
import type { CloudEnv } from './env.js';
import type { CloudStore } from './db.js';
import { sessionMiddleware, verifySessionToken, type AuthedRequest } from './auth/session.js';
import { ProvidersSchema } from './runs.js';
import { decryptAtRest, encryptAtRest } from './secrets.js';

/** Every key starts with this, so a key pasted in the wrong place is recognisable, and secret scanners can match it. */
export const APP_KEY_PREFIX = 'csk_';
/** A signed-in app's access and refresh tokens (app-oauth.ts). */
export const APP_ACCESS_PREFIX = 'cat_';
export const APP_REFRESH_PREFIX = 'crt_';
export const MAX_APP_KEYS_PER_USER = 25;
export const MAX_APP_KEY_NAME = 60;
/** How often a key's "last used" is written at most. */
const TOUCH_EVERY_MS = 60 * 1000;

export function hashAppKey(key: string): string {
  return createHash('sha256').update(key).digest('hex');
}

export function newAppKey(): { key: string; hash: string; hint: string } {
  const key = `${APP_KEY_PREFIX}${randomBytes(32).toString('base64url')}`;
  return { key, hash: hashAppKey(key), hint: key.slice(-4) };
}

/**
 * Who is calling /v1: a signed-in Cascade client (the CLI or desktop's token),
 * an app with a key the user made, or an app the user signed in to with Cascade.
 */
export type V1Caller =
  | { userId: string; via: 'session' }
  | { userId: string; via: 'key' | 'app'; grantId: string };

/** Whether the caller is an outside app: /v1 only, and runs without the account's memories or connectors. */
export const isOutsideApp = (c: V1Caller): boolean => c.via !== 'session';

/**
 * Resolves a /v1 bearer token. A `csk_` key is looked up by its hash; anything
 * else must be a session token, as before keys existed.
 */
export function authenticateV1(token: string, env: CloudEnv, store: CloudStore, now = Date.now()): V1Caller | null {
  if (token.startsWith(APP_ACCESS_PREFIX)) {
    const found = store.findAppAccess(hashAppKey(token), now);
    if (!found) return null;
    store.touchAppGrant(found.grantId, now, TOUCH_EVERY_MS);
    return { userId: found.userId, via: 'app', grantId: found.grantId };
  }
  if (token.startsWith(APP_KEY_PREFIX)) {
    const found = store.findAppKey(hashAppKey(token));
    if (!found) return null;
    store.touchAppGrant(found.grantId, now, TOUCH_EVERY_MS);
    return { userId: found.userId, via: 'key', grantId: found.grantId };
  }
  const session = verifySessionToken(token, env.SESSION_SECRET);
  return session ? { userId: session.userId, via: 'session' } : null;
}

// ── Provider keys for apps ──
//
// An app's run needs model keys like any other. On a shared server the web app
// keeps them in the user's browser, so a /v1 call from an app has none. A user
// may choose to save them here for apps and scheduled tasks: encrypted with a key derived from
// APP_PROVIDER_KEYS_SECRET (a Railway-only secret, apart from SESSION_SECRET),
// decrypted only for a /v1 run from one of their app keys or a scheduled run, and never returned.

/** What the list shows of a saved provider: never the key, only its last four characters. */
export interface SavedProviderSummary {
  type: ProviderConfig['type'];
  label: string | null;
  hint: string | null;
  host: string | null;
}

export function summarizeProviders(providers: readonly ProviderConfig[]): SavedProviderSummary[] {
  return providers.map((p) => {
    let host: string | null = null;
    if (p.baseUrl) { try { host = new URL(p.baseUrl).host; } catch { host = null; } }
    return { type: p.type, label: p.label ?? null, hint: p.apiKey && p.apiKey.length >= 8 ? p.apiKey.slice(-4) : null, host };
  });
}

const PROVIDER_KEYS_PURPOSE = 'cascade-app-provider-keys-v1' as const;

/** Bound into each saved record, so a record decrypts only as the user it was saved for. */
export const providerKeysContext = (userId: string): string => `app-provider-keys:${userId}`;

export function providerKeysEnabled(env: CloudEnv): boolean {
  return Boolean(env.APP_PROVIDER_KEYS_SECRET);
}

/**
 * The provider keys this /v1 caller's user saved for apps, or null. Only an
 * outside app's call uses them (a key, or a signed-in app): a signed-in Cascade
 * client sends its own, as before.
 */
export function savedProvidersFor(caller: V1Caller, env: CloudEnv, store: CloudStore): ProviderConfig[] | null {
  return isOutsideApp(caller) ? readSavedProviders(caller.userId, env, store) : null;
}

/** The keys a user keeps on the server, for a run nobody's browser sends its own with: an app's, or a scheduled task's. */
export function readSavedProviders(userId: string, env: CloudEnv, store: CloudStore): ProviderConfig[] | null {
  if (!env.APP_PROVIDER_KEYS_SECRET) return null;
  const secret = env.APP_PROVIDER_KEYS_SECRET;
  const row = store.getAppProviderKeys(userId);
  if (!row) return null;
  let plain: string;
  try {
    plain = decryptAtRest(row.blob, secret, PROVIDER_KEYS_PURPOSE, providerKeysContext(userId));
  } catch {
    // A changed secret, or a record that isn't this user's (copied from another
    // account's row): it can't be read, and the user saves their keys again.
    // There is deliberately no fallback for records saved before this binding:
    // reading one unbound would also read another user's record copied here.
    console.warn('[apps] saved provider keys could not be read (APP_PROVIDER_KEYS_SECRET changed, or the record is not this user\'s)');
    return null;
  }
  try {
    const parsed = ProvidersSchema.safeParse(JSON.parse(plain));
    return parsed.success ? (parsed.data as ProviderConfig[]) : null;
  } catch {
    return null;
  }
}

function providerKeysView(env: CloudEnv, store: CloudStore, userId: string) {
  if (!providerKeysEnabled(env)) return { enabled: false as const, saved: null, updatedAt: null };
  const row = store.getAppProviderKeys(userId);
  return {
    enabled: true as const,
    saved: row ? (JSON.parse(row.summary) as SavedProviderSummary[]) : null,
    updatedAt: row?.updatedAt ?? null,
  };
}

/**
 * Settings → Connected apps. Managing keys takes a signed-in session (the web
 * app's cookie, or the CLI's token): a key itself can't list, make or revoke keys.
 */
export function registerAppAccessRoutes(app: Express, env: CloudEnv, store: CloudStore): void {
  const auth = sessionMiddleware(env.SESSION_SECRET);

  app.get('/api/apps', auth, (req: AuthedRequest, res: Response) => {
    const userId = req.session!.userId;
    res.json({ grants: store.listAppGrants(userId), providerKeys: providerKeysView(env, store, userId) });
  });

  // Saves (replaces) the provider keys apps' runs use. The same checks as a chat run's.
  app.put('/api/apps/provider-keys', auth, (req: AuthedRequest, res: Response) => {
    if (!env.APP_PROVIDER_KEYS_SECRET) {
      res.status(409).json({ error: "This server doesn't keep provider keys for apps." });
      return;
    }
    const parsed = ProvidersSchema.safeParse((req.body as { providers?: unknown } | undefined)?.providers);
    if (!parsed.success) {
      res.status(400).json({ error: 'Those provider keys are not complete. Check them under API keys and try again.' });
      return;
    }
    // Copilot has no key to save, and is for runs a person starts and watches themselves.
    const providers = (parsed.data as ProviderConfig[]).filter((p) => p.type !== 'copilot' && p.type !== 'huggingface');
    if (!providers.length && parsed.data.some(p => p.type === 'huggingface')) {
      res.status(400).json({ error: 'Hugging Face is for interactive runs. Add an API key for apps and scheduled tasks.' }); return;
    }
    if (!providers.length) { res.status(400).json({ error: 'GitHub Copilot can\'t be used by apps and scheduled tasks. Add an API key first.' }); return; }
    const userId = req.session!.userId;
    const blob = encryptAtRest(JSON.stringify(providers), env.APP_PROVIDER_KEYS_SECRET, PROVIDER_KEYS_PURPOSE, providerKeysContext(userId));
    store.setAppProviderKeys(userId, blob, JSON.stringify(summarizeProviders(providers)), Date.now());
    res.json({ providerKeys: providerKeysView(env, store, userId) });
  });

  app.delete('/api/apps/provider-keys', auth, (req: AuthedRequest, res: Response) => {
    store.deleteAppProviderKeys(req.session!.userId);
    res.json({ providerKeys: providerKeysView(env, store, req.session!.userId) });
  });

  app.post('/api/apps/keys', auth, (req: AuthedRequest, res: Response) => {
    const raw = (req.body as { name?: unknown } | undefined)?.name;
    const name = typeof raw === 'string' ? raw.trim() : '';
    if (!name || name.length > MAX_APP_KEY_NAME) {
      res.status(400).json({ error: `Give the key a name of 1 to ${MAX_APP_KEY_NAME} characters.` });
      return;
    }
    const made = newAppKey();
    const grant = store.createAppKey(req.session!.userId, { name, keyHash: made.hash, hint: made.hint }, MAX_APP_KEYS_PER_USER, Date.now());
    if (!grant) {
      res.status(409).json({ error: `You have ${MAX_APP_KEYS_PER_USER} keys already. Revoke one you no longer use first.` });
      return;
    }
    // The only time the key itself leaves the server.
    res.status(201).json({ grant, key: made.key });
  });

  app.delete('/api/apps/:id', auth, (req: AuthedRequest, res: Response) => {
    const ok = store.revokeAppGrant(req.session!.userId, String(req.params['id']), Date.now());
    if (!ok) { res.status(404).json({ error: 'No such key.' }); return; }
    res.json({ ok: true });
  });
}
