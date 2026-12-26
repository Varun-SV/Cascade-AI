// The person's OpenRouter account in the desktop app: a key from "Sign in with OpenRouter", kept with the
// others. The sign-in and the key are this process's; the window hears whether there is one.
// Free of Electron on purpose, so that it can be tested without a window.

/** The part of Cascade's core this needs. */
export interface OpenRouterCore {
  signInToOpenRouterHere(signal?: AbortSignal): Promise<{ url: string; key: Promise<string> }>;
  openRouterAccount(key: string): Promise<object | null>;
  openRouterAccountLines(account: object): string[];
}

export interface OpenRouterView {
  connected: boolean;
  /** The browser is open, and the person has not come back yet. */
  connecting: boolean;
}
export type OpenRouterResult = { ok: true } | { ok: false; error: string };

export interface OpenRouterDeps {
  core: OpenRouterCore;
  openExternal: (url: string) => void | Promise<void>;
  /** The key in the settings that are in use, if there is one. */
  key: () => string | undefined;
  /** Puts it there, or takes it away, and saves. */
  keep: (key: string | undefined) => Promise<void>;
  notify: (view: OpenRouterView) => void;
}

interface Row extends Record<string, unknown> { type: string; apiKey?: string }
/**
 * Puts the key into the settings in use, or takes it out: saved first, and in use after that. What could not
 * be saved is not used either, so the window doesn't say one thing and the next start another.
 */
export async function keepOpenRouterKey(live: { providers?: Row[] }, key: string | undefined, how: { apply: (rows: Row[], key: string) => unknown; save: (next: object) => Promise<void> }): Promise<void> {
  const change = (rows: Row[]): Row[] => {
    const next = structuredClone(rows);
    if (!key) return next.filter((row) => row.type !== 'openrouter');
    how.apply(next, key);
    return next;
  };
  await how.save({ ...live, providers: change(live.providers ?? []) });
  // Whatever else was changed while it was being saved stays.
  live.providers = change(live.providers ?? []);
}

/** The pages the window may have opened, by name: it can't name an address of its own. */
const PAGES = { keys: 'https://openrouter.ai/settings/keys', privacy: 'https://openrouter.ai/settings/privacy', credits: 'https://openrouter.ai/settings/credits' } as const;
const said = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export function createOpenRouterAccount({ core, openExternal, key, keep, notify }: OpenRouterDeps) {
  let attempt: AbortController | null = null;
  const view = (): OpenRouterView => ({ connected: !!key(), connecting: attempt !== null });

  return {
    status: view,

    async connect(): Promise<OpenRouterResult> {
      if (attempt) return { ok: false, error: 'OpenRouter is being connected already.' };
      const mine = attempt = new AbortController();
      notify(view());
      try {
        const signIn = await core.signInToOpenRouterHere(mine.signal);
        await openExternal(signIn.url);
        const got = await signIn.key;
        // Stopped while the code was on its way: a key nobody waits for is not kept.
        mine.signal.throwIfAborted();
        await keep(got);
        return { ok: true };
      } catch (e) {
        return { ok: false, error: mine.signal.aborted ? 'Stopped.' : said(e) };
      } finally {
        attempt = null;
        notify(view());
      }
    },

    cancel(): OpenRouterResult { attempt?.abort(); return { ok: true }; },

    async disconnect(): Promise<OpenRouterResult> {
      try { await keep(undefined); return { ok: true }; } catch (e) { return { ok: false, error: said(e) }; } finally { notify(view()); }
    },

    /** What the account can do and what is left for today, in lines to show. */
    async left(): Promise<{ ok: true; lines: string[] } | { ok: false; error: string }> {
      const mine = key();
      if (!mine) return { ok: false, error: 'OpenRouter is not connected.' };
      try {
        const account = await core.openRouterAccount(mine);
        return account ? { ok: true, lines: core.openRouterAccountLines(account) } : { ok: false, error: 'OpenRouter does not take the key any more. Connect again.' };
      } catch (e) { return { ok: false, error: said(e) }; }
    },

    async open(page: unknown): Promise<OpenRouterResult> {
      if (typeof page !== 'string' || !Object.hasOwn(PAGES, page)) return { ok: false, error: 'There is no such page.' };
      await openExternal(PAGES[page as keyof typeof PAGES]);
      return { ok: true };
    },
  };
}
