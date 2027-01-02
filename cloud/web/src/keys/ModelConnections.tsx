import { useState } from 'react';
import { type ModelCheck, startModelCheck } from '../lib/api.js';
import { type HuggingFace, fetchHuggingFaceModels } from '../lib/huggingface.js';
import type { Copilot } from '../lib/copilot.js';
import CopilotSection from './CopilotSection.js';
import { OpenRouterSignIn } from './OpenRouterSignIn.js';
import { canSignInToOpenRouter } from '../lib/openrouter.js';

export interface ModelAccounts {
  hf: HuggingFace;
  copilot: Copilot;
  openRouter: boolean;
  manageKeys: () => void;
}
const card = 'flex flex-col gap-2 rounded-xl border border-elev/10 p-3 text-xs text-ink-300';
const action = 'cz-btn cz-btn-ghost self-start text-xs';

function HuggingFaceCard({ hf }: { hf: HuggingFace }) {
  const [notice, inform] = useState('');
  const [busy, waiting] = useState(false);
  const { account } = hf;
  async function run(action: () => Promise<string>) {
    inform('');
    waiting(true);
    try { inform(await action()); }
    catch { inform('Could not complete that request. Check your account and try again.'); }
    finally { waiting(false); }
  }
  return <section className={card}>
    <h3 className="text-sm font-medium text-ink-100">Hugging Face {account?.login && <span className="text-xs text-ink-300">· @{account.login}</span>}</h3>
    <p>Prompts and tool results go to Hugging Face and its inference providers. Usage can cost money on your account.</p>
    {hf.failed && <p role="alert">Could not check your account. Refresh this page to try again.</p>}
    {account?.ready && <label className="flex items-center gap-2">
      <input type="checkbox" checked={hf.on} onChange={e => hf.setOn(e.target.checked)} /> Use for interactive runs in this browser
    </label>}
    <div className="flex flex-wrap gap-2">
      {!account?.ready && <a href="/auth/huggingface" className={action}>{account?.login ? 'Reconnect' : 'Sign in with Hugging Face'}</a>}
      {account?.ready && <button className={action} disabled={busy} onClick={() => void run(async () => {
        const { models } = await fetchHuggingFaceModels();
        return models.length + ' models with tools available. ' + models.slice(0, 3).map(m => m.name).join(', ');
      })}>Check models</button>}
      {account?.login && <button className={action} disabled={busy} onClick={() => void run(async () =>
        await hf.disconnect() ? 'Hugging Face disconnected.' : 'Disconnected here. Remove Cascade AI from your authorized apps at Hugging Face too.'
      )}>Disconnect</button>}
    </div>
    {(notice || busy) && <p role="status" className="break-words">{busy ? 'Checking…' : notice}</p>}
  </section>;
}

function CheckAccess({ service }: { service: ModelCheck }) {
  const [status, setStatus] = useState('');
  async function start() {
    setStatus('Opening sign-in…');
    try { window.location.assign((await startModelCheck(service.id)).authorizeUrl); }
    catch { setStatus('Could not start sign-in. Check provider registration or try again.'); }
  }
  return <section className={card}>
    <h3 className="text-sm font-medium text-ink-100">{service.name} · sign-in pilot</h3>
    <p>{service.description} This check lists models only. No generation or credentials saved.</p>
    {service.enabled
      ? <button type="button" className={action} disabled={status === 'Opening sign-in…'} onClick={() => void start()}>Check {service.name} access</button>
      : <p>Provider registration needed on this server.</p>}
    {status && <p role="status">{status}</p>}
  </section>;
}

export default function ModelConnections({ accounts, query, checks = [] }: {
  accounts: ModelAccounts; query: string; checks?: ModelCheck[];
}) {
  const match = (words: string) => words.toLowerCase().includes(query.trim().toLowerCase());
  const hf = accounts.hf.offered && match('Hugging Face huggingface inference');
  const copilot = accounts.copilot.view.offered && match('GitHub Copilot');
  const openRouter = match('OpenRouter Open Router');
  const keys = match('API keys OpenAI Anthropic Claude Gemini Google Azure compatible DeepSeek');
  const plan = match('ChatGPT Codex local Ollama');
  const pilots = checks.filter(c => match(c.name + ' ' + c.description));
  if (!(hf || copilot || openRouter || keys || plan || pilots.length)) return null;
  return <section className="flex flex-col gap-2">
    <h2 className="text-[11px] font-semibold uppercase tracking-wide text-ink-400">AI models</h2>
    {pilots.map(s => <CheckAccess service={s} key={s.id} />)}
    {hf && <HuggingFaceCard hf={accounts.hf} />}
    {openRouter && <div className={card}>
      {accounts.openRouter || !canSignInToOpenRouter()
        ? <button className={action} onClick={accounts.manageKeys}>{accounts.openRouter ? 'OpenRouter · manage key' : 'Add an OpenRouter key'}</button>
        : <OpenRouterSignIn />}
    </div>}
    {copilot && <CopilotSection copilot={accounts.copilot} />}
    {keys && <button className={action} onClick={accounts.manageKeys}>Manage API keys and compatible providers</button>}
    {plan && <p className="text-xs text-ink-400">Use the desktop app or CLI on your computer for a ChatGPT plan or a local model.</p>}
  </section>;
}
