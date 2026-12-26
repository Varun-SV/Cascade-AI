// The GitHub Copilot plan of each person, on a server.
//
// A person connects it with GitHub's redirect. What GitHub gives is kept encrypted, readable only as
// that person's, and used for the runs that person starts and watches: not for an outside app's
// (/v1) or a scheduled one. The browser never sees a token. It only says that a run may use Copilot;
// whose, the session decides. GitHub's kit is fetched when the first person connects, to a disk of its
// own (kitFolder): never beside the database, which it would leave without room.

import { createHash, randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Express, Response } from 'express';
import {
  CopilotError, CopilotProvider, copilotHost, copilotKitIsIn, copilotSecondsLeft, copilotTokenForCode, copilotTokenLasts, copilotWhoIs, fetchCopilotKit, keepCopilotKitIn, lendCopilot, quotaText, renewCopilotToken,
  type CopilotGitHubToken, type CopilotSignIn, type ModelInfo, type ProviderConfig,
} from '#cascade-ai';
import { sessionMiddleware, type AuthedRequest } from './auth/session.js';
import type { CloudStore } from './db.js';
import type { CloudEnv } from './env.js';
import { decryptAtRest, encryptAtRest } from './secrets.js';

const PURPOSE = 'cascade-copilot-v1' as const;
const contextOf = (userId: string): string => `copilot:${userId}`;
const CHANGED = 'GitHub Copilot was disconnected, or connected with another account, while this was running. Start it again.';
const STATE_COOKIE = 'cascade_copilot_state';
const STATE_TTL_MS = 10 * 60_000;

/**
 * Where the kit is kept: COPILOT_KIT_DIR, or the system's temporary folder, from which it is fetched
 * again when that was emptied. Others on the machine can write there too, and the kit is a program:
 * so only in a folder that is this user's alone.
 */
export function kitFolder(env: Pick<CloudEnv, 'COPILOT_KIT_DIR'>, tmp = os.tmpdir()): string {
  if (env.COPILOT_KIT_DIR) return path.resolve(env.COPILOT_KIT_DIR);
  const me = process.getuid?.();
  const own = path.join(tmp, `cascade-kit${me === undefined ? '' : `-${me}`}`);
  try { fs.mkdirSync(own, { mode: 0o700 }); return own; } catch { /* there already */ }
  const is = fs.lstatSync(own, { throwIfNoEntry: false });
  return is?.isDirectory() && (me === undefined || (is.uid === me && (is.mode & 0o022) === 0)) ? own : fs.mkdtempSync(path.join(tmp, 'cascade-kit-'));
}

/** The first version kept the kit beside the database. To be called before that is opened: the disk may be full of it. */
export function clearKitFromData(env: Pick<CloudEnv, 'DATA_DIR' | 'COPILOT_KIT_DIR'>): boolean {
  const data = path.resolve(env.DATA_DIR);
  if (env.COPILOT_KIT_DIR && path.resolve(env.COPILOT_KIT_DIR) === data) return false;
  const old = path.join(data, 'copilot');
  try {
    const its = fs.readdirSync(old).filter((name) => name === 'download' || name === 'kit.lock' || /^kit-\d/.test(name));
    for (const name of its) fs.rmSync(path.join(old, name), { recursive: true, force: true });
    if (!fs.readdirSync(old).length) fs.rmdirSync(old);
    return its.length > 0;
  } catch { return false; } // it was never there
}

/** What GitHub is asked through, so that tests can stand in for it. */
export interface CopilotGitHub {
  tokenForCode: typeof copilotTokenForCode;
  renew: typeof renewCopilotToken;
  whoIs: typeof copilotWhoIs;
  fetchKit: () => Promise<void>;
  kitIsIn: () => boolean;
  fetch: typeof fetch;
}
const REAL: CopilotGitHub = { tokenForCode: copilotTokenForCode, renew: renewCopilotToken, whoIs: copilotWhoIs, fetchKit: () => fetchCopilotKit(), kitIsIn: () => copilotKitIsIn(), fetch: (...a) => fetch(...a) };

/** What is kept, encrypted. `connection` is made up when a person connects, and stays when the token is renewed. */
type Kept = CopilotGitHubToken & { connection: string };

export class CopilotAccounts {
  private readonly renewing = new Map<string, Promise<Kept>>();
  private kit: Promise<void> | undefined;
  /** The last attempt to fetch the kit failed, and there has been none since. */
  private failed = false;

  constructor(private readonly env: CloudEnv, private readonly store: CloudStore, private readonly github: CopilotGitHub = REAL) {}

  /** Whether this server is registered with GitHub, and can keep what GitHub gives. */
  get offered(): boolean { return Boolean(this.env.GITHUB_COPILOT_CLIENT_ID && this.env.GITHUB_COPILOT_CLIENT_SECRET && this.env.APP_PROVIDER_KEYS_SECRET); }

  private read(userId: string): Kept | null {
    const row = this.offered ? this.store.getCopilotAccount(userId) : null;
    if (!row?.blob) return null;
    try { return JSON.parse(decryptAtRest(row.blob, this.env.APP_PROVIDER_KEYS_SECRET!, PURPOSE, contextOf(userId))) as Kept; } catch {
      console.warn('[copilot] a sign-in could not be read (APP_PROVIDER_KEYS_SECRET changed, or the record is not this user\'s)');
      return null;
    }
  }
  private write(userId: string, login: string, token: Kept): void {
    this.store.setCopilotAccount(userId, login, encryptAtRest(JSON.stringify(token), this.env.APP_PROVIDER_KEYS_SECRET!, PURPOSE, contextOf(userId)), Date.now());
  }

  async connect(userId: string, code: string, verifier: string): Promise<void> {
    const token = await this.github.tokenForCode({ clientId: this.env.GITHUB_COPILOT_CLIENT_ID!, clientSecret: this.env.GITHUB_COPILOT_CLIENT_SECRET!, redirectUri: this.redirectUri() }, code, verifier);
    this.write(userId, await this.github.whoIs(token.accessToken), { ...token, connection: randomUUID() });
    void this.prepare();
  }
  redirectUri(): string { return `${this.env.OAUTH_REDIRECT_BASE_URL.replace(/\/$/, '')}/auth/copilot/callback`; }

  /** Fetches GitHub's kit, once for all. What fails is tried again the next time somebody needs it. */
  prepare(): Promise<void> {
    if (this.github.kitIsIn()) return Promise.resolve();
    return (this.kit ??= this.github.fetchKit()
      .then(() => { this.failed = false; }, (e: unknown) => { this.failed = true; console.warn('[copilot] GitHub\'s kit could not be fetched:', e instanceof Error ? e.message : String(e)); })
      .finally(() => { this.kit = undefined; }));
  }

  /** Removes it here, and tells GitHub that Cascade no longer needs its access. */
  async disconnect(userId: string): Promise<void> {
    const token = this.read(userId);
    this.store.deleteCopilotAccount(userId);
    if (!token) return;
    const { GITHUB_COPILOT_CLIENT_ID: id, GITHUB_COPILOT_CLIENT_SECRET: secret } = this.env;
    await this.github.fetch(`https://api.github.com/applications/${id}/grant`, {
      method: 'DELETE', signal: AbortSignal.timeout(10_000),
      headers: { Authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}`, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json', 'User-Agent': 'cascade-cloud' },
      body: JSON.stringify({ access_token: token.accessToken }),
    }).catch(() => undefined); // it is gone here in any case
  }

  /** At the start of the server: fetches the kit where somebody is connected already. */
  async prepareIfUsed(): Promise<void> { if (this.offered && this.store.hasCopilotAccounts()) await this.prepare(); }

  view(userId: string): { offered: boolean; login: string | null; ready: boolean; preparing: boolean; failed: boolean } {
    const row = this.offered ? this.store.getCopilotAccount(userId) : null;
    const signedIn = Boolean(row?.blob);
    return { offered: this.offered, login: row?.login ?? null, ready: signedIn && this.github.kitIsIn(), preparing: signedIn && !this.github.kitIsIn() && !this.stuck, failed: signedIn && !this.github.kitIsIn() && this.stuck };
  }

  private get stuck(): boolean { return this.failed && !this.kit; }

  /**
   * This person's sign-in as it is now, for one run: another account that is connected later is for
   * the next one. It is renewed when little is left, once for all who ask together.
   */
  signIn(userId: string): CopilotSignIn {
    const connection = this.read(userId)?.connection;
    const give = (token: CopilotGitHubToken) => ({ kind: 'token' as const, accessToken: token.accessToken, expiresIn: copilotSecondsLeft(token) });
    return {
      ready: () => connection !== undefined && this.read(userId)?.connection === connection,
      token: async () => {
        const token = this.read(userId);
        if (!token) throw new CopilotError('GitHub Copilot is not connected. Connect it under Settings > API keys.', 'sign_in_required');
        if (token.connection !== connection) throw new CopilotError(CHANGED, 'sign_in_required');
        if (copilotTokenLasts(token)) return give(token);
        let going = this.renewing.get(connection);
        if (!going) {
          going = this.renew(userId, token).finally(() => { this.renewing.delete(connection); });
          this.renewing.set(connection, going);
        }
        return give(await going);
      },
    };
  }
  private async renew(userId: string, token: Kept): Promise<Kept> {
    const was = this.store.getCopilotAccount(userId);
    // Not where it was disconnected, or another account connected, while GitHub was answering.
    const same = (): boolean => this.store.getCopilotAccount(userId)?.blob === was?.blob;
    try {
      if (!token.refreshToken) throw new CopilotError('The GitHub sign-in has run out. Connect GitHub Copilot again.', 'sign_in_required');
      const next = { ...await this.github.renew(this.env.GITHUB_COPILOT_CLIENT_ID!, token.refreshToken, this.env.GITHUB_COPILOT_CLIENT_SECRET!), connection: token.connection };
      if (was && same()) { this.write(userId, was.login, next); return next; }
    } catch (e) {
      // GitHub renews it no more: whose it was is kept, to say so, and no token.
      if (e instanceof CopilotError && e.kind === 'sign_in_required' && was && same()) this.store.setCopilotAccount(userId, was.login, null, Date.now());
      throw e;
    }
    throw new CopilotError(CHANGED, 'sign_in_required');
  }

  /**
   * The providers of a run: where the browser says Copilot, this person's own, for this run only.
   * Whatever else such a row says is not looked at. `release` ends it.
   */
  async lend(userId: string, providers: ProviderConfig[], allowed: boolean): Promise<{ providers: ProviderConfig[]; release: () => void }> {
    const others = providers.filter((one) => one.type !== 'copilot');
    if (others.length === providers.length) return { providers, release: () => {} };
    const signIn = this.signIn(userId);
    if (allowed && signIn.ready()) {
      await this.prepare();
      if (this.github.kitIsIn()) { const { row, takeBack } = lendCopilot(signIn); return { providers: [...others, row], release: takeBack }; }
      if (!others.length) throw new Error('GitHub\'s Copilot kit could not be fetched just now. Try again in a moment.');
    } else if (!others.length) {
      throw new Error(allowed ? 'GitHub Copilot is not connected any more. Connect it under Settings > API keys.' : 'GitHub Copilot can only be used in a run you start yourself. Add an API key for this one.');
    }
    return { providers: others, release: () => {} };
  }

  async models(userId: string): Promise<ModelInfo[]> {
    await this.prepare();
    const seed = { id: 'copilot', name: 'copilot', provider: 'copilot', contextWindow: 0, isVisionCapable: false, inputCostPer1kTokens: 0, outputCostPer1kTokens: 0, maxOutputTokens: 0, supportsStreaming: true, isLocal: false } as const;
    return new CopilotProvider({ type: 'copilot' }, seed, { signIn: this.signIn(userId) }).listModels({ staticFallback: false });
  }

  async left(userId: string): Promise<string[]> {
    const { accessToken } = await this.signIn(userId).token();
    await this.prepare();
    const { quotaSnapshots } = await copilotHost().use((client) => client.rpc.account.getQuota({ gitHubToken: accessToken }));
    return Object.entries(quotaSnapshots).map(([name, quota]) => quotaText(name, quota));
  }
}

const accounts = new WeakMap<CloudStore, CopilotAccounts>();
/** One for each store: renewing must not happen twice at once. */
export function copilotAccounts(env: CloudEnv, store: CloudStore): CopilotAccounts {
  let one = accounts.get(store);
  if (!one) {
    keepCopilotKitIn(kitFolder(env));
    accounts.set(store, one = new CopilotAccounts(env, store));
  }
  return one;
}

export function registerCopilotRoutes(app: Express, env: CloudEnv, store: CloudStore, copilot = copilotAccounts(env, store)): void {
  const auth = sessionMiddleware(env.SESSION_SECRET);
  const secure = env.WEB_ORIGIN.startsWith('https://');
  const back = (res: Response, how: 'connected' | 'cancelled' | 'failed'): void => { res.redirect(`${env.WEB_ORIGIN.replace(/\/$/, '')}/?copilot=${how}`); };
  const user = (req: AuthedRequest): string => req.session!.userId;

  app.get('/api/copilot', auth, (req: AuthedRequest, res) => { res.json(copilot.view(user(req))); });

  app.get('/auth/copilot', auth, (req: AuthedRequest, res) => {
    if (!copilot.offered) { res.status(503).json({ error: 'GitHub Copilot is not set up on this server.' }); return; }
    const [state, verifier] = [randomBytes(16).toString('hex'), randomBytes(32).toString('base64url')];
    // Bound to who is signed in: another account in the same browser can't finish it.
    res.cookie(STATE_COOKIE, `${state}.${verifier}.${createHash('sha256').update(`${user(req)}.${state}`).digest('hex')}`, { httpOnly: true, secure, sameSite: 'lax', maxAge: STATE_TTL_MS, path: '/auth/copilot' });
    const to = new URL('https://github.com/login/oauth/authorize');
    to.search = new URLSearchParams({ client_id: env.GITHUB_COPILOT_CLIENT_ID!, redirect_uri: copilot.redirectUri(), state, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' }).toString();
    res.redirect(to.toString());
  });

  app.get('/auth/copilot/callback', auth, async (req: AuthedRequest, res) => {
    const [state, verifier, whose] = (/(?:^|;\s*)cascade_copilot_state=([^;]*)/.exec(req.headers.cookie ?? '')?.[1] ?? '').split('.');
    res.clearCookie(STATE_COOKIE, { path: '/auth/copilot' });
    const { code, state: given } = req.query;
    if (!copilot.offered || !state || !verifier || given !== state || whose !== createHash('sha256').update(`${user(req)}.${state}`).digest('hex')) { back(res, 'failed'); return; }
    if (typeof code !== 'string' || !code) { back(res, 'cancelled'); return; }
    try { await copilot.connect(user(req), code, verifier); back(res, 'connected'); } catch (e) {
      console.warn('[copilot] connecting failed:', e instanceof Error ? e.message : String(e));
      back(res, 'failed');
    }
  });

  app.delete('/api/copilot', auth, async (req: AuthedRequest, res) => { await copilot.disconnect(user(req)); res.json(copilot.view(user(req))); });

  const read = (path: string, name: string, what: (userId: string) => Promise<unknown>): void => {
    app.get(path, auth, async (req: AuthedRequest, res) => {
      try { res.json({ [name]: await what(user(req)) }); } catch (e) { res.status(e instanceof CopilotError && e.kind === 'sign_in_required' ? 409 : 502).json({ error: e instanceof Error ? e.message : String(e) }); }
    });
  };
  read('/api/copilot/models', 'models', async (id) => (await copilot.models(id)).map((m) => ({ id: m.id, name: m.name, contextWindow: m.contextWindow, isVisionCapable: m.isVisionCapable, supportsToolUse: m.supportsToolUse })));
  read('/api/copilot/left', 'left', (id) => copilot.left(id));
}
