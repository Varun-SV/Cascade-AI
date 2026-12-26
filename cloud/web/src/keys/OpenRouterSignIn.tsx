import { useState } from 'react';
import { OPENROUTER_PRIVACY_URL, openRouterAccount, openRouterAccountLines } from '@cascade/openrouter';
import { goToOpenRouter } from '../lib/openrouter.js';

const link = 'text-ink-100 underline decoration-elev/30 underline-offset-2 hover:decoration-current';

/** The button, and what to know before pressing it. */
export function OpenRouterSignIn({ primary = false }: { primary?: boolean }) {
  const [error, setError] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  const start = (): void => {
    setError(null);
    setLeaving(true);
    goToOpenRouter().catch(() => { setLeaving(false); setError('The sign-in could not be started in this browser. Paste a key from OpenRouter instead.'); });
  };
  return (
    <div className="flex flex-col gap-2">
      <button type="button" onClick={start} disabled={leaving} className={primary ? 'cz-btn' : 'cz-btn cz-btn-ghost self-start'}>
        {leaving ? 'Opening OpenRouter…' : 'Sign in with OpenRouter'}
      </button>
      <p className="m-0 text-xs leading-snug text-ink-300">
        What you ask is sent to OpenRouter and on to whoever runs the model. Those who run free models may keep it and train on it;{' '}
        <a href={OPENROUTER_PRIVACY_URL} target="_blank" rel="noopener noreferrer" className={link}>your privacy settings there</a> decide.
      </p>
      {error && <p role="alert" className="m-0 text-xs text-danger-400">{error}</p>}
    </div>
  );
}

/** Before the first key: the way to start without one, and without paying. */
export function StartForFree() {
  return (
    <section aria-labelledby="free-h" className="flex flex-col gap-2 rounded-[10px] bg-accent-500/[0.07] p-3.5 ring-1 ring-inset ring-accent-500/30">
      <h3 id="free-h" className="m-0 text-[14px] font-medium text-ink-50">Start for free</h3>
      <p className="m-0 text-[13px] leading-snug text-ink-300">
        OpenRouter has free models: 50 requests a day, no card, no key to copy. A task done by several agents takes many of them, so begin with Quick.
      </p>
      <OpenRouterSignIn primary />
    </section>
  );
}

/** Beside a saved key: what the account can do, and what is left of today. */
export function OpenRouterLeft({ apiKey }: { apiKey: string }) {
  const [lines, setLines] = useState<string[] | null>(null);
  const show = (): void => {
    setLines(['One moment…']);
    openRouterAccount(apiKey).then(
      (account) => setLines(account ? openRouterAccountLines(account) : ['OpenRouter does not take this key any more. Sign in again.']),
      () => setLines(['OpenRouter could not be asked just now.']),
    );
  };
  return lines
    ? <ul role="status" className="m-0 mt-1 list-none p-0 text-xs text-ink-300">{lines.map((line) => <li key={line}>{line}</li>)}</ul>
    : <button type="button" onClick={show} className="mt-0.5 text-xs text-ink-300 underline decoration-elev/30 underline-offset-2 hover:decoration-current">What is left today</button>;
}
