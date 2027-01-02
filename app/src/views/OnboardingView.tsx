import { CascadeMark } from '../components/CascadeMark.js';
import { useEffect, useRef, useState } from 'react';
import { Check, Eye, EyeOff, ChevronRight, FolderOpen } from 'lucide-react';
import { useAppDispatch, setOnboardingDone, setWorkspacePath } from '../store/index.js';
import { ChatGptPrivacyNote } from '../components/ChatGptPlan.js';
import { CopilotConnect, useCopilotPlan } from '../components/CopilotPlan.js';
import { OpenRouterConnect, useOpenRouter } from '../components/OpenRouterAccount.js';
import { KeyHelp } from '../components/KeyHelp.js';
import { TierMark } from '../components/AgentGraph.js';

type Step = 'welcome' | 'provider' | 'apikey' | 'workspace' | 'done';

interface Provider {
  id: string;
  name: string;
  description: string;
  keyPlaceholder: string;
  /**
   * Whether this provider takes an endpoint the user must supply outright
   * (Azure, a bare OpenAI-compatible server). The others accept an OPTIONAL
   * gateway, which is a different prompt but the same field — see
   * `endpointOffered` below.
   */
  needsBaseUrl?: boolean;
  noKey?: boolean;
  /** Signed in to in the browser rather than given a key (a plan of one's own): its step is a button, not a field. */
  viaSignIn?: boolean;
}

/**
 * Those that need no key first: most who start have none. There is no "Auto" among them: which model does
 * what is chosen by itself with any of them, and by itself it is none, so setup could never end with it.
 */
const PROVIDERS: ReadonlyArray<{ title: string; of: Provider[] }> = [
  { title: 'Without a key', of: [
    { id: 'openrouter', name: 'OpenRouter', description: 'Free models to start with. Sign in with your browser: no card, no key.', keyPlaceholder: '', viaSignIn: true },
    { id: 'huggingface', name: 'Hugging Face', description: 'Sign in for inference models. Usage may cost money.', keyPlaceholder: '', viaSignIn: true },
    { id: 'chatgpt', name: 'ChatGPT plan', description: 'Use the paid ChatGPT plan you have.', keyPlaceholder: '', viaSignIn: true },
    { id: 'copilot', name: 'GitHub Copilot', description: 'Use the models of the Copilot plan you have.', keyPlaceholder: '', viaSignIn: true },
    { id: 'ollama', name: 'Ollama', description: 'Models on this computer, for those who run them already.', keyPlaceholder: '(local)', noKey: true },
  ] },
  { title: 'With an API key', of: [
    { id: 'anthropic', name: 'Anthropic', description: 'The Claude models, from fast to most capable.', keyPlaceholder: 'sk-ant-...' },
    { id: 'openai', name: 'OpenAI', description: 'The GPT models, and pictures.', keyPlaceholder: 'sk-...' },
    { id: 'google', name: 'Google', description: 'The Gemini models, for long texts too.', keyPlaceholder: 'AIza...' },
    { id: 'groq', name: 'Groq', description: 'Open models, very fast.', keyPlaceholder: 'gsk_...' },
    { id: 'openai-compatible', name: 'Another one', description: 'Any address that speaks like OpenAI: Azure, Mistral, Together, LM Studio…', keyPlaceholder: 'Bearer ...', needsBaseUrl: true },
  ] },
];

export function OnboardingView({ notice, initialWorkspace, onSetUp }: {
  notice?: string;
  initialWorkspace?: string;
  /** Setup is complete: what `notice` was about is settled. */
  onSetUp?: () => void;
} = {}) {
  const [saveError, setSaveError] = useState<string | null>(null);
  const dispatch = useAppDispatch();
  const [step, setStep] = useState<Step>('welcome');
  const [selectedProvider, setSelectedProvider] = useState<Provider | null>(null);
  const [apiKey, setApiKey] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [verifyError, setVerifyError] = useState('');
  // Seeded from the install's existing workspace, not blank. Onboarding is no
  // longer only a first run: a retirement migration reopens it on a configured
  // machine, and starting the field empty made the user re-answer a question
  // they had already answered — or, if they skipped past it, silently reset
  // their workspace to the home directory.
  const [workspace, setWorkspace] = useState(initialWorkspace ?? '');
  // Set once the user edits the field, so a late-arriving `initialWorkspace`
  // can seed an untouched field without overwriting what they just typed.
  const workspaceTouched = useRef(false);
  useEffect(() => {
    if (initialWorkspace && !workspaceTouched.current) setWorkspace(initialWorkspace);
  }, [initialWorkspace]);
  const editWorkspace = (value: string) => {
    workspaceTouched.current = true;
    setWorkspace(value);
  };
  const [saving, setSaving] = useState(false);
  // ChatGPT plan: signed in (and approved for plan usage), which stands in for a key.
  const [hfBusy, waitForHf] = useState(false);
  const [hfNote, showHfNote] = useState('');
  const signInHf = async () => {
    waitForHf(true);
    showHfNote('');
    try {
      const result = await window.cascade?.connections?.change('huggingface');
      if (result?.ready) setStep('workspace');
      else showHfNote(result?.message || 'Hugging Face is unavailable.');
    } catch { showHfNote('Could not finish sign-in. Try again.'); }
    finally { waitForHf(false); }
  };
  const [chatgptDone, setChatgptDone] = useState<string | null>(null);
  const [chatgptBusy, setChatgptBusy] = useState(false);
  const [chatgptNote, setChatgptNote] = useState('');
  const continueWithChatGpt = async () => {
    setChatgptBusy(true); setChatgptNote('');
    const r = await window.cascade?.chatgpt?.signIn();
    setChatgptBusy(false);
    if (!r) { setChatgptNote('ChatGPT sign-in is not available in this build.'); return; }
    if (!r.ok) { setChatgptNote(r.error); return; }
    if (!r.planUsageEnabled) { setChatgptNote('Signed in, but ChatGPT plan use was not enabled, so Cascade cannot use it. Try again and approve it, or choose another provider.'); return; }
    setChatgptDone(r.view.active?.label ?? 'ChatGPT');
    setStep('workspace');
  };

  /**
   * Whether this screen is showing an endpoint field for the current choice.
   *
   * Sent to the main process rather than re-derived there. A blank field the
   * user was SHOWN means "the provider's own API"; a field that was never
   * rendered means nothing at all, and the write has to tell those apart. Two
   * copies of "which providers get a field" is precisely the sibling-drift this
   * release keeps tripping over, so the screen that renders it is the one that
   * says so.
   */
  const endpointOffered = Boolean(selectedProvider && !selectedProvider.noKey && !selectedProvider.viaSignIn);

  /**
   * Selecting a provider starts a NEW credential draft.
   *
   * `apiKey` and `baseUrl` were component-wide, so Back → pick another provider
   * carried them across: an OpenAI-compatible endpoint typed for Groq stayed in
   * `baseUrl` and was then submitted with an Anthropic key as an explicit
   * `{ kind: 'at' }` pair, which the write layer quite correctly trusts — and
   * sends the key to Groq. The secret has the same problem on its own.
   */
  const chooseProvider = (p: Provider) => {
    if (p.id !== selectedProvider?.id) {
      setApiKey('');
      setBaseUrl('');
      setChatgptNote('');
      setVerifyError('');
      setSaveError(null);
    }
    setSelectedProvider(p);
  };

  const handleProviderContinue = () => {
    if (!selectedProvider) return;
    if (selectedProvider.noKey) {
      setStep('workspace');
    } else {
      setStep('apikey');
    }
  };

  const handleVerify = async () => {
    if (!selectedProvider) return;
    if (!selectedProvider.noKey && !apiKey) return;
    setVerifying(true);
    setVerifyError('');
    try {
      if (window.cascade?.setConfig) {
        const r = await window.cascade.setConfig({ provider: selectedProvider.id, apiKey, workspace: '', baseUrl: baseUrl || undefined, endpointOffered });
        // The folder is its own step, after this one: sent from here, a wrong one could not be put right.
        //
        // A refusal is not a verification failure to shrug off: nothing was
        // stored, and advancing here presented a key that had been declined as
        // though it were saved. The explanation names what to do about it, so
        // it is shown verbatim rather than replaced by a generic message a step
        // later.
        // Only an explicit success counts. `ok === false` alone missed the
        // catch block, which returned no `ok` at all, so a thrown save advanced
        // the wizard exactly as a successful one did.
        if (!r?.ok) {
          setVerifyError(r?.error ?? 'That key could not be saved.');
          return;
        }
      }
      setStep('workspace');
    } catch (err) {
      setVerifyError(String(err));
    } finally {
      setVerifying(false);
    }
  };

  const handleFinish = async () => {
    setSaving(true);
    // Default false: if the bridge is missing or the call throws, nothing was
    // saved, and closing the wizard on that would drop the user into a chat
    // with no provider.
    let done = false;
    try {
      if (window.cascade?.setConfig) {
        const r = await window.cascade.setConfig({ provider: selectedProvider?.id ?? '', apiKey, workspace, baseUrl: baseUrl || undefined, endpointOffered });
        // Same as Verify: a specific refusal beats the generic message below,
        // which would blame the provider choice for a key that was declined for
        // a stated reason.
        if (!r?.ok) {
          setSaveError(r?.error ?? 'That key could not be saved.');
          setSaving(false);
          // Back to the step it is about.
          setStep(r?.field === 'workspace' ? 'workspace' : 'apikey');
          return;
        }
        done = Boolean(r.onboardingDone);
      }
    } catch { /* leave `done` false — see above */ }
    // Guarded for the same reason main's setConfig omits a blank workspace:
    // dispatching '' here would blank the renderer's path while the main
    // process kept the real one, and the two would disagree until restart.
    if (workspace) dispatch(setWorkspacePath(workspace));
    setSaving(false);
    if (!done) {
      // A keyless pick can fail to persist. Say so and stay put rather than closing over an empty list.
      setSaveError('That choice did not leave a usable provider configured. Pick a provider and enter its key, or choose Ollama if you run it locally.');
      return;
    }
    setSaveError(null);
    onSetUp?.();
    setStep('done');
    setTimeout(() => dispatch(setOnboardingDone(true)), 1200);
  };

  const browseWorkspace = async () => {
    if (window.cascade?.selectDirectory) {
      const dir = await window.cascade.selectDirectory();
      if (dir) editWorkspace(dir);
    }
  };

  const canContinueFromProvider = !!selectedProvider;
  const canSaveKey = selectedProvider?.noKey || !!apiKey;
  const signedInWithChatGpt = !!chatgptDone;
  const copilot = useCopilotPlan();
  const openrouter = useOpenRouter();

  return (
    <div style={{
      position: 'fixed', inset: 0,
      background: 'var(--bg-base)',
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      flexDirection: 'column', gap: 0,
      animation: 'fadeIn 0.4s var(--ease)',
      zIndex: 1000,
    }}>
      {saveError && (
        <div role="alert" style={{
          maxWidth: 520, marginBottom: 16, padding: '10px 14px',
          border: '1px solid var(--danger, #b4443a)', borderRadius: 10,
          background: 'var(--bg-elev)', color: 'var(--danger, #b4443a)',
          fontSize: 13, lineHeight: 1.5, textAlign: 'center',
        }}>
          {saveError}
        </div>
      )}

      {/* Why you are seeing this again, when you had already finished setup. */}
      {notice && (
        <div role="status" style={{
          maxWidth: 520, marginBottom: 24, padding: '10px 14px',
          border: '1px solid var(--border)', borderRadius: 10,
          background: 'var(--bg-elev)', color: 'var(--text-dim)',
          fontSize: 13, lineHeight: 1.5, textAlign: 'center',
        }}>
          {notice}
        </div>
      )}

      {/* Logo */}
      <div style={{ marginBottom: 32, textAlign: 'center' }}>
        <div style={{ display: 'flex', justifyContent: 'center', margin: '0 auto 14px' }}><CascadeMark size={44} animate={false} /></div>
        <div style={{ fontSize: 22, fontWeight: 700, color: 'var(--text)', letterSpacing: '-0.4px' }}>
          {step === 'welcome'   && 'Welcome to Cascade'}
          {step === 'provider'  && 'Where should the models come from?'}
          {step === 'apikey'    && `Set up ${selectedProvider?.name ?? 'provider'}`}
          {step === 'workspace' && 'Which folder should it work in?'}
          {step === 'done'      && "That's all"}
        </div>
        <div style={{ fontSize: 13, color: 'var(--text-muted)', marginTop: 6 }}>
          {step === 'welcome'   && 'A team of models for what you want done'}
          {step === 'provider'  && 'One is enough to start. You can add more in Settings.'}
          {step === 'apikey'    && 'Your key stays on this computer, readable only by you, and is sent only to the provider'}
          {step === 'workspace' && 'It reads and changes files there. Another one can be opened at any time.'}
          {step === 'done'      && 'Opening your first chat…'}
        </div>
      </div>

      {/* Card */}
      <div style={{
        width: 500, background: 'var(--bg-surface)',
        border: '1px solid var(--border)', borderRadius: 'var(--radius-lg)',
        padding: 28, boxShadow: 'var(--shadow-2)',
      }}>
        {/* Step: welcome */}
        {step === 'welcome' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            {([
              ['T1', 'The planner', 'takes a large job apart, and checks the whole at the end.'],
              ['T2', 'Managers', 'each look after one part of it.'],
              ['T3', 'Workers', 'do it: write, code, search, try things out.'],
            ] as const).map(([tier, name, does]) => (
              <div key={tier} style={{ display: 'flex', alignItems: 'center', gap: 12, fontSize: 13.5, lineHeight: 1.5 }}>
                <TierMark tier={tier} /><span><b style={{ fontWeight: 600 }}>{name}</b> <span style={{ color: 'var(--text-muted)' }}>{does}</span></span>
              </div>
            ))}
            <p style={{ color: 'var(--text-muted)', fontSize: 13, lineHeight: 1.55 }}>A short question goes to one worker alone, so it is quick and costs little.</p>
            <button
              onClick={() => setStep('provider')}
              style={{
                marginTop: 8, padding: '10px 0', width: '100%',
                background: 'var(--cta)',
                border: 'none', borderRadius: 'var(--radius-md)',
                color: '#fff', fontSize: 13, fontWeight: 600, cursor: 'pointer',
                display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6,
              }}
            >
              Get started <ChevronRight size={14} />
            </button>
          </div>
        )}

        {/* Step: provider select */}
        {step === 'provider' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div role="radiogroup" aria-label="Where the models come from" className="cx-choices">
              {PROVIDERS.map(({ title, of }) => (
                <section key={title}>
                  <h2>{title}</h2>
                  {of.filter((p) => (p.id !== 'copilot' || copilot?.offered) && (p.id !== 'openrouter' || openrouter) && (p.id !== 'huggingface' || window.cascade?.connections)).map((p) => (
                    <button key={p.id} type="button" role="radio" aria-checked={selectedProvider?.id === p.id} onClick={() => chooseProvider(p)}>
                      <span><b>{p.name}</b><small>{p.description}</small></span>
                      {selectedProvider?.id === p.id && <Check size={16} />}
                    </button>
                  ))}
                </section>
              ))}
            </div>
            <button
              onClick={handleProviderContinue}
              disabled={!canContinueFromProvider}
              style={{
                marginTop: 4, padding: '10px 0', width: '100%',
                background: canContinueFromProvider ? 'var(--cta)' : 'var(--bg-raised)',
                border: canContinueFromProvider ? 'none' : '1px solid var(--border)',
                borderRadius: 'var(--radius-md)',
                color: canContinueFromProvider ? '#fff' : 'var(--text-dim)',
                fontSize: 13, fontWeight: 600, cursor: canContinueFromProvider ? 'pointer' : 'default',
                display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6,
              }}
            >
              Continue <ChevronRight size={14} />
            </button>
          </div>
        )}

        {/* Step: API key */}
        {step === 'apikey' && selectedProvider?.id === 'copilot' && copilot && (
          <CopilotConnect view={copilot} onBack={() => setStep('provider')} onDone={() => setStep('workspace')} />
        )}
        {step === 'apikey' && selectedProvider?.id === 'openrouter' && openrouter && (
          <OpenRouterConnect view={openrouter} onBack={() => setStep('provider')} onDone={() => setStep('workspace')} />
        )}
        {step === 'apikey' && selectedProvider?.id === 'huggingface' && (
          <div style={{ display: 'grid', gap: 12 }}>
            <p style={{ fontSize: 13, color: 'var(--text-muted)' }}>
              Approve profile and inference access in your browser. Prompts and tool results go to Hugging Face and its inference providers. Usage may cost money on your account.
            </p>
            {hfNote && <p role="alert">{hfNote}</p>}
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" className="cx-btn" onClick={() => hfBusy ? void window.cascade?.connections?.cancel() : setStep('provider')}>{hfBusy ? 'Cancel sign-in' : 'Back'}</button>
              <button type="button" className="cx-btn is-main" disabled={hfBusy} onClick={() => void signInHf()}>{hfBusy ? 'Finish in your browser…' : 'Sign in with Hugging Face'}</button>
            </div>
          </div>
        )}
        {step === 'apikey' && selectedProvider?.id === 'chatgpt' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <p style={{ fontSize: 12.5, color: 'var(--text-muted)', margin: 0 }}>
              Complete eligible AI requests with usage included in your ChatGPT plan. Your browser opens to approve it; no API key is needed.
            </p>
            {!signedInWithChatGpt && <ChatGptPrivacyNote />}
            {signedInWithChatGpt && <div style={{ fontSize: 12.5, color: 'var(--success)' }}>Signed in as {chatgptDone}.</div>}
            {chatgptNote && <div role="alert" style={{ fontSize: 12, color: 'var(--danger, #e5484d)' }}>{chatgptNote}</div>}
            <div style={{ display: 'flex', gap: 8 }}>
              <button onClick={() => setStep('provider')} style={{ padding: '9px 16px', background: 'transparent', border: '1px solid var(--border)', borderRadius: 'var(--radius-md)', color: 'var(--text-muted)', fontSize: 12.5, cursor: 'pointer' }}>Back</button>
              <button
                onClick={signedInWithChatGpt ? () => setStep('workspace') : continueWithChatGpt}
                disabled={chatgptBusy}
                style={{ flex: 1, padding: '9px 0', background: 'var(--cta)', border: 'none', borderRadius: 'var(--radius-md)', color: '#fff', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}
              >
                {chatgptBusy ? 'Finish in your browser…' : signedInWithChatGpt ? 'Continue' : 'Continue with ChatGPT'}
              </button>
            </div>
          </div>
        )}

        {step === 'apikey' && !selectedProvider?.viaSignIn && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div>
              <label style={{ fontSize: 12, color: 'var(--text-muted)', display: 'block', marginBottom: 8 }}>
                API Key for {selectedProvider?.name}
              </label>
              <div style={{ position: 'relative' }}>
                <input
                  type={showKey ? 'text' : 'password'}
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder={selectedProvider?.keyPlaceholder}
                  autoFocus
                  style={{
                    width: '100%', padding: '9px 36px 9px 12px',
                    background: 'var(--bg-raised)', border: '1px solid var(--border)',
                    borderRadius: 'var(--radius-md)', color: 'var(--text)',
                    fontSize: 13, fontFamily: 'var(--font-mono)', outline: 'none',
                    boxSizing: 'border-box',
                  }}
                  onFocus={(e) => { (e.currentTarget as HTMLInputElement).style.borderColor = 'var(--accent)'; }}
                  onBlur={(e) => { (e.currentTarget as HTMLInputElement).style.borderColor = 'var(--border)'; }}
                />
                <button
                  onClick={() => setShowKey((v) => !v)}
                  style={{
                    position: 'absolute', right: 8, top: '50%', transform: 'translateY(-50%)',
                    background: 'none', border: 'none', cursor: 'pointer',
                    color: 'var(--text-dim)', display: 'flex',
                  }}
                >
                  {showKey ? <EyeOff size={14} /> : <Eye size={14} />}
                </button>
              </div>
              {selectedProvider && <KeyHelp provider={selectedProvider.id === 'google' ? 'gemini' : selectedProvider.id} name={selectedProvider.name} apiKey={apiKey} />}
            </div>

            {endpointOffered && (
              <div>
                <label style={{ fontSize: 12, color: 'var(--text-muted)', display: 'block', marginBottom: 8 }}>
                  {selectedProvider?.needsBaseUrl
                    ? 'Base URL (e.g. https://your-azure-endpoint.openai.azure.com)'
                    : `Gateway URL — leave blank for ${selectedProvider?.name ?? 'the provider'}'s own API`}
                </label>
                <input
                  type="text"
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                  placeholder="https://..."
                  style={{
                    width: '100%', padding: '9px 12px',
                    background: 'var(--bg-raised)', border: '1px solid var(--border)',
                    borderRadius: 'var(--radius-md)', color: 'var(--text)',
                    fontSize: 13, fontFamily: 'var(--font-mono)', outline: 'none',
                    boxSizing: 'border-box',
                  }}
                  onFocus={(e) => { (e.currentTarget as HTMLInputElement).style.borderColor = 'var(--accent)'; }}
                  onBlur={(e) => { (e.currentTarget as HTMLInputElement).style.borderColor = 'var(--border)'; }}
                />
              </div>
            )}

            {verifyError && (
              <div style={{ fontSize: 12, color: 'var(--danger)', background: 'var(--danger-soft)', padding: '8px 12px', borderRadius: 'var(--radius-md)', border: '1px solid var(--danger)' }}>
                {verifyError}
              </div>
            )}
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                onClick={() => setStep('provider')}
                style={{
                  padding: '9px 16px', background: 'transparent',
                  border: '1px solid var(--border)', borderRadius: 'var(--radius-md)',
                  color: 'var(--text-muted)', fontSize: 12.5, cursor: 'pointer',
                }}
              >
                Back
              </button>
              <button
                onClick={handleVerify}
                disabled={verifying || !canSaveKey}
                style={{
                  flex: 1, padding: '9px 0',
                  background: 'var(--cta)',
                  border: 'none', borderRadius: 'var(--radius-md)',
                  color: '#fff', fontSize: 13, fontWeight: 600,
                  cursor: verifying ? 'default' : 'pointer',
                  opacity: verifying ? 0.7 : 1,
                }}
              >
                {verifying ? 'Saving…' : 'Save & continue'}
              </button>
            </div>
          </div>
        )}

        {/* Step: workspace */}
        {step === 'workspace' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div>
              <label style={{ fontSize: 12, color: 'var(--text-muted)', display: 'block', marginBottom: 8 }}>
                Folder
              </label>
              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  type="text"
                  value={workspace}
                  onChange={(e) => editWorkspace(e.target.value)}
                  placeholder="/Users/you/projects"
                  style={{
                    flex: 1, padding: '9px 12px',
                    background: 'var(--bg-raised)', border: '1px solid var(--border)',
                    borderRadius: 'var(--radius-md)', color: 'var(--text)',
                    fontSize: 13, fontFamily: 'var(--font-mono)', outline: 'none',
                  }}
                  onFocus={(e) => { (e.currentTarget as HTMLInputElement).style.borderColor = 'var(--accent)'; }}
                  onBlur={(e) => { (e.currentTarget as HTMLInputElement).style.borderColor = 'var(--border)'; }}
                />
                <button
                  onClick={browseWorkspace}
                  title="Browse…"
                  style={{
                    padding: '9px 12px', background: 'var(--bg-raised)',
                    border: '1px solid var(--border)', borderRadius: 'var(--radius-md)',
                    color: 'var(--text-muted)', cursor: 'pointer', display: 'flex', alignItems: 'center',
                  }}
                >
                  <FolderOpen size={14} />
                </button>
              </div>
              <button
                // The main process knows the home folder. `process` does not
                // exist in this page (no Node here), so reading process.env
                // threw on click and the button did nothing.
                onClick={() => { void window.cascade?.homeDir?.().then((home) => { if (home) editWorkspace(home); }); }}
                style={{
                  marginTop: 6, background: 'none', border: 'none',
                  color: 'var(--accent)', fontSize: 11.5, cursor: 'pointer', padding: 0,
                }}
              >
                Use my home folder
              </button>
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                onClick={() => setStep(selectedProvider?.noKey ? 'provider' : 'apikey')}
                style={{
                  padding: '9px 16px', background: 'transparent',
                  border: '1px solid var(--border)', borderRadius: 'var(--radius-md)',
                  color: 'var(--text-muted)', fontSize: 12.5, cursor: 'pointer',
                }}
              >
                Back
              </button>
              <button
                onClick={handleFinish}
                disabled={saving}
                style={{
                  flex: 1, padding: '9px 0',
                  background: 'var(--cta)',
                  border: 'none', borderRadius: 'var(--radius-md)',
                  color: '#fff', fontSize: 13, fontWeight: 600, cursor: 'pointer',
                  display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6,
                }}
              >
                {saving ? 'Saving…' : <>Open Cascade <ChevronRight size={14} /></>}
              </button>
            </div>
            <div style={{ textAlign: 'center' }}>
              <button
                onClick={handleFinish}
                style={{ background: 'none', border: 'none', color: 'var(--text-dim)', fontSize: 11.5, cursor: 'pointer' }}
              >
                Skip for now
              </button>
            </div>
          </div>
        )}

        {/* Step: done */}
        {step === 'done' && (
          <div style={{ textAlign: 'center', padding: '8px 0' }}>
            <div style={{
              width: 52, height: 52, borderRadius: '50%', margin: '0 auto 14px',
              background: 'var(--success-soft)', border: '2px solid var(--success)',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
            }}>
              <Check size={22} style={{ color: 'var(--success)' }} />
            </div>
            <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>Launching Cascade…</div>
          </div>
        )}
      </div>

      {/* Step indicator */}
      {step !== 'done' && (
        <div style={{ display: 'flex', gap: 8, marginTop: 24 }}>
          {(['welcome', 'provider', 'apikey', 'workspace'] as Step[]).map((s) => (
            <span key={s} style={{
              width: 6, height: 6, borderRadius: '50%',
              background: s === step ? 'var(--accent)' : 'var(--text-dim)',
              transition: 'background var(--dur)',
            }} />
          ))}
        </div>
      )}
    </div>
  );
}
