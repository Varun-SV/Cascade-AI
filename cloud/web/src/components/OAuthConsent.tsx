import { useEffect, useState } from 'react';
import { Check, X } from 'lucide-react';
import CascadeMark from './CascadeMark.js';
import {
  OAuthRequestError, decideOAuthRequest, fetchMe, fetchOAuthRequest, type OAuthRequestInfo,
} from '../lib/api.js';
import type { CloudUser } from '../lib/types.js';
import { saveOAuthReturn } from '../lib/oauthReturn.js';

type Phase =
  | { kind: 'loading' }
  | { kind: 'ask'; user: CloudUser; info: OAuthRequestInfo }
  | { kind: 'sending' }
  | { kind: 'error'; message: string };

/**
 * "Sign in with Cascade": an outside app sent the user here to allow it to use
 * Cascade's model API as them. Signed out, the request is saved and the user
 * signs in first (App brings them back). The app's name is its own claim, so
 * the host it returns to is shown as prominently, and what it can and can't
 * do is said plainly.
 */
/** Leaves the page. Module-level so the default is the same function every render: the load effect depends on it. */
const leave = (url: string): void => window.location.assign(url);

/**
 * An address from the server to send the user back to the app, if it is one a
 * browser should follow: http(s) only. The server only ever answers with an
 * address the app registered (https or loopback http), but the page doesn't
 * rely on that: a `javascript:` or `data:` address would run in this page.
 */
export function appAddress(raw: string): string | null {
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString() : null;
  } catch {
    return null;
  }
}

export default function OAuthConsent({
  search = window.location.search,
  go = leave,
}: {
  search?: string;
  /** Leaves the page (back to the app, or to sign in). */
  go?: (url: string) => void;
}) {
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });

  useEffect(() => {
    let live = true;
    void (async () => {
      const { user } = await fetchMe().catch(() => ({ user: null }));
      if (!live) return;
      if (!user) {
        saveOAuthReturn(`/oauth/authorize${search}`);
        // A desktop client can offer the same two buttons as the landing page.
        // Only fixed, same-origin sign-in routes are allowed. Both still come
        // back here for the user's explicit consent.
        const provider = new URLSearchParams(search).get('provider');
        go(provider === 'github' || provider === 'google' ? `/auth/${provider}` : '/');
        return;
      }
      try {
        const info = await fetchOAuthRequest(search);
        if (live) setPhase({ kind: 'ask', user, info });
      } catch (e) {
        if (!live) return;
        const back = e instanceof OAuthRequestError && e.redirect ? appAddress(e.redirect) : null;
        if (back) { go(back); return; }
        setPhase({ kind: 'error', message: e instanceof Error ? e.message : 'This sign-in request is not valid.' });
      }
    })();
    return () => { live = false; };
  }, [search, go]);

  async function decide(decision: 'allow' | 'deny') {
    setPhase({ kind: 'sending' });
    try {
      const { redirect } = await decideOAuthRequest(Object.fromEntries(new URLSearchParams(search)), decision);
      const back = appAddress(redirect);
      if (!back) { setPhase({ kind: 'error', message: "The app's address can't be opened." }); return; }
      go(back);
    } catch (e) {
      const back = e instanceof OAuthRequestError && e.redirect ? appAddress(e.redirect) : null;
      if (back) { go(back); return; }
      setPhase({ kind: 'error', message: e instanceof Error ? e.message : 'Could not finish signing in.' });
    }
  }

  return (
    <main className="flex min-h-dvh items-center justify-center px-4 py-10">
      <div className="w-full max-w-[440px] rounded-2xl bg-card px-6 py-7 shadow-[var(--glass-shadow-strong)]">
        <div className="mb-5 flex items-center gap-2 text-ink-100">
          <CascadeMark size={22} />
          <span className="text-[15px] font-semibold">Cascade</span>
        </div>

        {phase.kind === 'loading' && <p role="status" className="text-[14px] text-ink-400">Loading…</p>}
        {phase.kind === 'sending' && <p role="status" className="text-[14px] text-ink-400">Returning you to the app…</p>}

        {phase.kind === 'error' && (
          <>
            <h1 className="mb-2 font-serif text-[21px] font-medium text-ink-50">Can&apos;t sign in to this app</h1>
            <p role="alert" className="text-[14px] leading-snug text-ink-300">{phase.message}</p>
            <a href="/" className="cz-btn cz-btn-ghost cz-btn-sm mt-5 inline-flex">Go to Cascade</a>
          </>
        )}

        {phase.kind === 'ask' && (
          <>
            <h1 className="mb-1 font-serif text-[21px] font-medium leading-snug text-ink-50">
              Allow <span className="break-words">{phase.info.client.name}</span> to use Cascade as you?
            </h1>
            <p className="text-[14px] text-ink-300">
              You&apos;ll go back to <strong className="break-all font-semibold text-ink-50">{phase.info.host}</strong>
            </p>
            <p className="mt-1 text-[12.5px] leading-snug text-ink-500">
              Allow only apps you trust. The name is what the app calls itself; the address is where it really is.
            </p>

            <div className="mt-5 space-y-3 text-[13.5px] leading-snug">
              <section aria-labelledby="oauth-can">
                <h2 id="oauth-can" className="mb-1 text-[13px] font-semibold text-ink-100">It can</h2>
                <ul className="space-y-1 text-ink-300">
                  <li className="flex gap-2"><Check size={15} aria-hidden className="mt-0.5 shrink-0 text-emerald-500" />Run Cascade&apos;s models for you. Each call counts as a run on your plan.</li>
                  <li className="flex gap-2"><Check size={15} aria-hidden className="mt-0.5 shrink-0 text-emerald-500" />Use the provider keys you saved for apps, if you saved any.</li>
                </ul>
              </section>
              <section aria-labelledby="oauth-cant">
                <h2 id="oauth-cant" className="mb-1 text-[13px] font-semibold text-ink-100">It can&apos;t</h2>
                <ul className="space-y-1 text-ink-300">
                  <li className="flex gap-2"><X size={15} aria-hidden className="mt-0.5 shrink-0 text-ink-500" />Read your chats, memories or files, or use your connectors.</li>
                  <li className="flex gap-2"><X size={15} aria-hidden className="mt-0.5 shrink-0 text-ink-500" />Change your settings or your plan.</li>
                </ul>
              </section>
            </div>

            <div className="mt-6 flex flex-wrap gap-2">
              <button type="button" onClick={() => void decide('allow')} className="cz-btn h-10 flex-1">Allow</button>
              <button type="button" onClick={() => void decide('deny')} className="cz-btn cz-btn-ghost h-10 flex-1">Cancel</button>
            </div>
            <p className="mt-4 text-[12px] text-ink-500">
              Signed in as {phase.user.name ?? phase.user.email ?? 'you'}. Remove its access any time in Settings → Connected apps.
            </p>
          </>
        )}
      </div>
    </main>
  );
}
