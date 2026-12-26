import { useState } from 'react';
import { GitBranch } from 'lucide-react';
import { copilotLeft, isConnected, type Copilot } from '../lib/copilot.js';

const SETTINGS = 'https://github.com/settings/copilot';
const link = 'text-ink-100 underline decoration-elev/30 underline-offset-2 hover:decoration-current';

/** API keys → GitHub Copilot: connect the plan one has, instead of or beside keys. */
export default function CopilotSection({ copilot }: { copilot: Copilot }) {
  const { view, on, setOn, disconnect } = copilot;
  const [left, setLeft] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (!view.offered) return null;
  const connected = isConnected(view);
  const said = (e: unknown): string => (e instanceof Error ? e.message : String(e));
  return (
    <section aria-labelledby="copilot-h" className="flex flex-col gap-2.5 rounded-md border border-elev/10 p-3">
      <div className="flex items-center gap-2 text-ink-200">
        <GitBranch size={15} className="text-ink-400" aria-hidden="true" />
        <h3 id="copilot-h" className="m-0 text-sm font-medium">GitHub Copilot</h3>
        {connected && <span className="text-xs text-ink-300">connected as {view.login}</span>}
      </div>
      {connected ? (
        <>
          <label className="flex cursor-pointer items-center gap-2 text-[13px] text-ink-200">
            <input type="checkbox" checked={on} onChange={(e) => setOn(e.target.checked)} /> Use it for my runs in this browser
          </label>
          {view.preparing && <p role="status" className="m-0 text-xs text-ink-300">The server is fetching what it needs for Copilot. This takes a moment, once.</p>}
          {view.failed && <p role="alert" className="m-0 text-xs text-danger-400">The server could not fetch what it needs for Copilot. It tries again with your next run. If that goes on, tell whoever runs this server.</p>}
          {left && <ul role="status" className="m-0 list-disc pl-5 text-xs text-ink-300">{left.map((line) => <li key={line}>{line}</li>)}</ul>}
          <div className="flex flex-wrap gap-2">
            <button type="button" className="cz-btn cz-btn-ghost h-8 text-xs" onClick={() => { setError(null); copilotLeft().then(setLeft, (e) => setError(said(e))); }}>What is left of my plan</button>
            <button type="button" className="cz-btn cz-btn-ghost h-8 text-xs" onClick={() => { setError(null); setLeft(null); disconnect().catch((e) => setError(said(e))); }}>Disconnect</button>
          </div>
          <p className="m-0 text-xs leading-snug text-ink-300">For runs you start yourself. Scheduled tasks and connected apps need a key. A run with several agents asks Copilot many times: on a free plan, choose Quick.</p>
        </>
      ) : (
        <>
          <p className="m-0 text-[13px] leading-snug text-ink-300">Have a Copilot plan? Use its models here, without an API key.</p>
          {view.login && <p className="m-0 text-xs text-ink-300">The sign-in as {view.login} has run out.</p>}
          <a href="/auth/copilot" className="cz-btn cz-btn-ghost h-10 self-start">Continue with GitHub Copilot</a>
          <p className="m-0 text-xs leading-snug text-ink-300">
            What you ask is then sent to GitHub and counts against your plan. On a plan of your own (not one from a company), GitHub may use it to train its models unless you{' '}
            <a href={SETTINGS} target="_blank" rel="noopener noreferrer" className={link}>switch that off</a>. This server keeps the sign-in, encrypted.
          </p>
        </>
      )}
      {error && <p role="alert" className="m-0 text-xs text-danger-400">{error}</p>}
    </section>
  );
}
