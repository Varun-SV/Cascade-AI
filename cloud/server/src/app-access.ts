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
import type { CloudEnv } from './env.js';
import type { CloudStore } from './db.js';
import { sessionMiddleware, verifySessionToken, type AuthedRequest } from './auth/session.js';

/** Every key starts with this, so a key pasted in the wrong place is recognisable, and secret scanners can match it. */
export const APP_KEY_PREFIX = 'csk_';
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

/** Who is calling /v1: a signed-in Cascade client (the CLI or desktop's token), or an app with a key. */
export type V1Caller =
  | { userId: string; via: 'session' }
  | { userId: string; via: 'key'; grantId: string };

/**
 * Resolves a /v1 bearer token. A `csk_` key is looked up by its hash; anything
 * else must be a session token, as before keys existed.
 */
export function authenticateV1(token: string, env: CloudEnv, store: CloudStore, now = Date.now()): V1Caller | null {
  if (token.startsWith(APP_KEY_PREFIX)) {
    const found = store.findAppKey(hashAppKey(token));
    if (!found) return null;
    store.touchAppGrant(found.grantId, now, TOUCH_EVERY_MS);
    return { userId: found.userId, via: 'key', grantId: found.grantId };
  }
  const session = verifySessionToken(token, env.SESSION_SECRET);
  return session ? { userId: session.userId, via: 'session' } : null;
}

/**
 * Settings → Connected apps. Managing keys takes a signed-in session (the web
 * app's cookie, or the CLI's token): a key itself can't list, make or revoke keys.
 */
export function registerAppAccessRoutes(app: Express, env: CloudEnv, store: CloudStore): void {
  const auth = sessionMiddleware(env.SESSION_SECRET);

  app.get('/api/apps', auth, (req: AuthedRequest, res: Response) => {
    res.json({ grants: store.listAppGrants(req.session!.userId) });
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
