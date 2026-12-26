// The person's own GitHub Copilot plan in the desktop app. Signing in, the token and GitHub's kit
// are this process's; the window gets a name, a code to type in, and how far things are. No token.
// Free of Electron on purpose: what it needs comes in, so that it can be tested without a window.

export type CopilotStep = { code: string; url: string } | { signedInAs: string } | { fetched: number };

/** The part of Cascade's core this needs. */
export interface CopilotCore {
  copilotClientId(): string;
  copilotUsable(): boolean;
  readCopilotAccount(): { login: string } | undefined;
  connectCopilotHere(onStep: (step: CopilotStep) => void, signal?: AbortSignal): Promise<string>;
  disconnectCopilotHere(): Promise<boolean>;
  copilotQuotas(): Promise<string[]>;
}

export interface CopilotView {
  /** Whether this build can offer it at all. */
  offered: boolean;
  /** Who is connected, or was until the sign-in ran out. */
  login: string | null;
  /** Requests can use the plan now. */
  ready: boolean;
  /** While it is being connected. */
  connecting: { code?: string; url?: string; fetched?: number } | null;
}
export type CopilotResult = { ok: true } | { ok: false; error: string };

export interface CopilotDeps {
  core: CopilotCore;
  openExternal: (url: string) => void | Promise<void>;
  /** The live settings follow: the provider is there or gone. */
  onChanged: () => void | Promise<void>;
  notify: (view: CopilotView) => void;
}

/** The pages the window may have opened, by name: it can't name an address of its own. */
const PAGES = { usage: 'https://github.com/settings/copilot', consent: 'https://github.com/settings/apps/authorizations', code: 'https://github.com/login/device' } as const;

export function createCopilotPlan({ core, openExternal, onChanged, notify }: CopilotDeps) {
  let attempt: AbortController | null = null;
  let connecting: CopilotView['connecting'] = null;
  const view = (): CopilotView => ({ offered: core.copilotClientId() !== '', login: core.readCopilotAccount()?.login ?? null, ready: core.copilotUsable(), connecting });
  const tell = (): void => notify(view());
  const changed = async (): Promise<void> => { try { await onChanged(); } catch { /* the sign-in itself stands */ } tell(); };

  return {
    status: view,

    async connect(): Promise<CopilotResult> {
      if (attempt) return { ok: false, error: 'GitHub Copilot is being connected already.' };
      const mine = attempt = new AbortController();
      connecting = {};
      tell();
      let told = 0;
      try {
        await core.connectCopilotHere((step) => {
          if (attempt !== mine) return;
          if ('code' in step) connecting = { code: step.code, url: step.url };
          else if ('signedInAs' in step) connecting = {};
          else {
            connecting = { fetched: step.fetched };
            // Thousands of pieces arrive: the window hears of each hundredth part.
            if (step.fetched < 1 && step.fetched - told < 0.01) return;
            told = step.fetched;
          }
          tell();
        }, mine.signal);
        return { ok: true };
      } catch (e) {
        return { ok: false, error: mine.signal.aborted ? 'Stopped.' : e instanceof Error ? e.message : String(e) };
      } finally {
        attempt = null;
        connecting = null;
        await changed();
      }
    },

    cancel(): CopilotResult { attempt?.abort(); return { ok: true }; },

    async disconnect(): Promise<CopilotResult> {
      try { await core.disconnectCopilotHere(); return { ok: true }; } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; } finally { await changed(); }
    },

    /** What is left of the plan, in lines to show. */
    async quotas(): Promise<{ ok: true; lines: string[] } | { ok: false; error: string }> {
      try { return { ok: true, lines: await core.copilotQuotas() }; } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
    },

    async open(page: unknown): Promise<CopilotResult> {
      if (typeof page !== 'string' || !Object.hasOwn(PAGES, page)) return { ok: false, error: 'There is no such page.' };
      await openExternal(PAGES[page as keyof typeof PAGES]);
      return { ok: true };
    },
  };
}
