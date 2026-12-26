// The GitHub account that Copilot is used with on this computer:
// ~/.cascade-ai/copilot-account.json, readable by its owner only, shared by the terminal and the
// desktop app. A token goes to GitHub and to GitHub's kit, and nowhere else.

import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { CopilotSignIn } from '../../providers/copilot.js';
import { CopilotError } from '../../providers/copilot/errors.js';
import { copilotKitIsIn } from '../../providers/copilot/kit.js';
import { proxyFetch } from '../../utils/proxy.js';
import { ChatGptAuthError } from '../chatgpt/errors.js';
import { withAsyncLock } from '../chatgpt/lock.js';
import { chatGptDir as cascadeDir, writeAtomic } from '../chatgpt/store.js';
import { lastsLongEnough, renew, secondsLeft, whoIs, type FetchLike, type GitHubToken } from './github.js';

/**
 * Cascade's own registration with GitHub (a GitHub App without any permission on repositories).
 * It is no secret. Someone who runs their own copy under their own name can set another.
 */
const CASCADE_CLIENT_ID = 'Iv23lilx42V4twr8sXOz';
export const copilotClientId = (): string => process.env['CASCADE_COPILOT_CLIENT_ID'] ?? CASCADE_CLIENT_ID;

interface Account extends Partial<GitHubToken> { login: string; clientId: string; savedAt: string; /** Made up when somebody signs in, and kept when the token is renewed. */ id?: string; signedOut?: 'renewal_refused' }

const fileIn = (dir: string): string => path.join(dir, 'copilot-account.json');

export function readCopilotAccount(dir = cascadeDir()): Account | undefined {
  try {
    const one = JSON.parse(fs.readFileSync(fileIn(dir), 'utf8')) as Account;
    return typeof one?.login === 'string' && typeof one.clientId === 'string' ? one : undefined;
  } catch { return undefined; }
}

/** Local, and quick: whether a sign-in is there that is still good, or can be renewed. */
export function copilotReady(dir = cascadeDir(), now = Date.now()): boolean {
  const one = readCopilotAccount(dir);
  return Boolean(one && !one.signedOut && (one.refreshToken || (one.accessToken && one.expiresAt !== undefined && lastsLongEnough({ expiresAt: one.expiresAt }, now))));
}

/** Whether a request could go to Copilot now: somebody is signed in, and GitHub's kit is here. */
export const copilotUsable = (dir = cascadeDir(), now = Date.now()): boolean => copilotReady(dir, now) && copilotKitIsIn(dir);

export class CopilotAccount implements CopilotSignIn {
  constructor(private readonly dir = cascadeDir(), private readonly deps: { fetch?: FetchLike; now?: () => number } = {}) {}

  private now(): number { return (this.deps.now ?? Date.now)(); }
  private write(account: Account): void { writeAtomic(fileIn(this.dir), JSON.stringify(account, null, 2)); }
  /**
   * Whatever changes the file does so in here, one after another, for every Cascade on this computer.
   * It is never held while GitHub is asked, so signing out doesn't wait for a renewal.
   */
  private async change<T>(work: () => T): Promise<T> {
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    try { return await withAsyncLock(`${fileIn(this.dir)}.write.lock`, async () => work()); } catch (e) {
      if (e instanceof ChatGptAuthError) throw new CopilotError('Another Cascade is changing the GitHub sign-in. Try again in a moment.', 'unavailable');
      throw e;
    }
  }
  /** Keeps what a renewal of `was` came to, unless somebody signed out, or in with another account, meanwhile. */
  private replace(was: Account, next: Account): Promise<boolean> {
    return this.change(() => {
      const same = readCopilotAccount(this.dir)?.refreshToken === was.refreshToken;
      if (same) this.write(next);
      return same;
    });
  }

  ready(): boolean { return copilotUsable(this.dir, this.now()); }

  private held: { id: string | undefined; signIn: CopilotSignIn } | undefined;
  hold(): CopilotSignIn {
    const id = readCopilotAccount(this.dir)?.id;
    if (!this.held || this.held.id !== id) this.held = { id, signIn: { ready: () => this.ready() && readCopilotAccount(this.dir)?.id === id, token: () => this.tokenOf(id) } };
    return this.held.signIn;
  }

  /** Keeps who has just signed in. */
  async signIn(clientId: string, token: GitHubToken): Promise<string> {
    const login = await whoIs(token.accessToken, this.deps.fetch ?? proxyFetch);
    await this.change(() => this.write({ id: randomUUID(), login, clientId, ...token, savedAt: new Date(this.now()).toISOString() }));
    return login;
  }

  /** The tokens are removed from this computer. At GitHub, the person can take back their consent as well. */
  signOut(): Promise<boolean> {
    return this.change(() => {
      const was = readCopilotAccount(this.dir) !== undefined;
      fs.rmSync(fileIn(this.dir), { force: true });
      return was;
    });
  }

  token(): Promise<{ kind: 'token'; accessToken: string; expiresIn: number }> { return this.tokenOf(readCopilotAccount(this.dir)?.id); }

  private async tokenOf(id: string | undefined): Promise<{ kind: 'token'; accessToken: string; expiresIn: number }> {
    /** The account, if it still is the one that was asked for. */
    const mine = (): Account => {
      const one = readCopilotAccount(this.dir);
      if (one && one.id === id && !one.signedOut) return one;
      throw new CopilotError(id === undefined || one?.id === id ? 'GitHub Copilot is not connected. Connect it first (in the terminal: cascade copilot signin).'
        : one ? 'Cascade was connected with another GitHub account meanwhile. Start this again to use it.' : 'GitHub Copilot was disconnected meanwhile.', 'sign_in_required');
    };
    const give = (one: Account) => ({ kind: 'token' as const, accessToken: one.accessToken!, expiresIn: secondsLeft({ expiresAt: one.expiresAt === undefined ? 0 : one.expiresAt }, this.now()) });
    const given = (one: Account | undefined) => (one?.accessToken && !one.signedOut && one.expiresAt !== undefined && lastsLongEnough({ expiresAt: one.expiresAt }, this.now()) ? give(one) : undefined);
    const current = given(mine());
    if (current) return current;
    if (!copilotReady(this.dir, this.now())) throw new CopilotError('GitHub Copilot is not connected. Connect it first (in the terminal: cascade copilot signin).', 'sign_in_required');
    // A token for renewing is good once. Two that renew together would lose the sign-in.
    try {
      return await withAsyncLock(`${fileIn(this.dir)}.lock`, async () => {
        const one = mine();
        const renewed = given(one);
        if (renewed) return renewed;
        if (!one.refreshToken) throw new CopilotError('The GitHub sign-in has run out. Connect GitHub Copilot again.', 'sign_in_required');
        let next: Account;
        let refused: CopilotError | undefined;
        try { next = { ...one, ...await renew(one.clientId, one.refreshToken, undefined, this.deps.fetch ?? proxyFetch, this.now()) }; } catch (e) {
          if (!(e instanceof CopilotError && e.kind === 'sign_in_required')) throw e;
          refused = e;
          next = { ...(one.id ? { id: one.id } : {}), login: one.login, clientId: one.clientId, savedAt: one.savedAt, signedOut: 'renewal_refused' };
        }
        if (await this.replace(one, next)) { if (refused) throw refused; return give(next); }
        // Signed out, or in again, meanwhile: `mine` says so. Whoever asked had begun with the sign-in that was.
        return give(mine());
      });
    } catch (e) {
      if (e instanceof ChatGptAuthError) throw new CopilotError('Another Cascade is renewing the GitHub sign-in. Try again in a moment.', 'unavailable'); // the lock's own way of saying it waited long enough
      throw e;
    }
  }
}

let shared: { dir: string; account: CopilotAccount } | undefined;
/** The account of this computer. */
export function copilotSignIn(): CopilotAccount {
  const dir = cascadeDir();
  if (shared?.dir !== dir) shared = { dir, account: new CopilotAccount(dir) };
  return shared.account;
}
