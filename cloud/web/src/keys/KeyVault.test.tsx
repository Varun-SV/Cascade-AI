import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import KeyVault from './KeyVault.js';

const KEY = { type: 'anthropic' as const, apiKey: 'sk-ant-existing' };
const vault = (props: Partial<Parameters<typeof KeyVault>[0]> = {}) => {
  const all = { keys: [], onChange: vi.fn(), webSearch: null, onWebSearchChange: vi.fn(), onFirstKey: vi.fn(), ...props };
  return { ...render(<KeyVault {...all} />), ...all };
};
const choose = (name: string | RegExp) => fireEvent.click(screen.getByRole('radio', { name }));
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe('the first key', () => {
  it('is all the window is about: no web search, and syncing only as a way in', () => {
    vault({ syncEnabled: true });
    expect(screen.getAllByRole('radio')).toHaveLength(6);
    expect(screen.queryByText('Web search')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Paste your key')).not.toBeInTheDocument();
    expect(screen.getByText(/another device/)).toBeInTheDocument();
  });

  it.each([
    ['OpenAI', 'platform.openai.com'], ['Anthropic (Claude)', 'platform.claude.com'], ['Google Gemini', 'aistudio.google.com'], ['Azure OpenAI', 'portal.azure.com'],
  ])('comes with a link to where %s gives it out', (name, host) => {
    vault();
    choose(name);
    const link = screen.getByRole('link', { name: /key page/ });
    expect(new URL(link.getAttribute('href')!).host).toBe(host);
    expect(link).toHaveAttribute('rel', expect.stringContaining('noopener'));
  });

  it('is saved, and chatting can start', () => {
    const { onChange, onFirstKey } = vault();
    choose('OpenAI');
    expect(screen.getByRole('button', { name: 'Save and start' })).toBeDisabled();
    type('Paste your key', '  sk-abc ');
    fireEvent.click(screen.getByRole('button', { name: 'Save and start' }));
    expect(onChange).toHaveBeenCalledWith([{ type: 'openai', apiKey: 'sk-abc' }]);
    expect(onFirstKey).toHaveBeenCalledTimes(1);
  });

  it('pasted under the wrong provider is noticed, and moved with one click', () => {
    const { onChange } = vault();
    choose('OpenAI');
    type('Paste your key', 'sk-ant-api03-x');
    expect(screen.getByRole('alert')).toHaveTextContent('This looks like a key from Anthropic, not OpenAI.');
    fireEvent.click(screen.getByRole('button', { name: 'Use it for Anthropic' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save and start' }));
    expect(onChange).toHaveBeenCalledWith([{ type: 'anthropic', apiKey: 'sk-ant-api03-x' }]);
  });

  it('from a service with no entry of its own is sent to the one that fits', () => {
    vault();
    choose('OpenAI');
    type('Paste your key', 'gsk_x');
    expect(screen.getByRole('alert')).toHaveTextContent('Groq, not OpenAI. To use it, choose OpenAI-compatible above.');
  });
});

describe('KeyVault', () => {
  it('says what the server keeps, and does not claim it never keeps a key', () => {
    const { unmount } = vault();
    expect(screen.queryByText(/never stores/i)).not.toBeInTheDocument();
    expect(screen.getByText(/only if you choose to save it for scheduled tasks or connected apps/)).toBeInTheDocument();
    unmount();
    vault({ keys: [KEY] });
    expect(screen.getByText(/only if you choose to save it for scheduled tasks or connected apps/)).toBeInTheDocument();
  });

  it('omits blank optional fields instead of saving them as empty strings', () => {
    const { onChange, onFirstKey } = vault({ keys: [KEY] });
    fireEvent.click(screen.getByText('Add provider'));
    choose(/OpenAI-compatible/);
    type('Address (base URL)', 'http://127.0.0.1:9999/v1');
    // apiKey and model fields are left blank on purpose.
    fireEvent.click(screen.getByText('Save'));
    expect(onChange).toHaveBeenCalledWith([KEY, { type: 'openai-compatible', baseUrl: 'http://127.0.0.1:9999/v1' }]);
    expect(onFirstKey).not.toHaveBeenCalled();
  });

  it('does not take a key of nothing but spaces', () => {
    vault();
    choose('OpenAI');
    type('Paste your key', '   ');
    expect(screen.getByRole('button', { name: 'Save and start' })).toBeDisabled();
  });

  it('fills in the base model an Azure deployment\'s name gives away, and leaves one typed by hand', () => {
    const { onChange } = vault();
    choose('Azure OpenAI');
    type('Endpoint', 'https://r.openai.azure.com'); type('Paste your key', 'k'); type('Deployment name', 'my-gpt-4o-mini');
    fireEvent.click(screen.getByRole('button', { name: 'Save and start' }));
    expect(onChange).toHaveBeenCalledWith([{ type: 'azure', baseUrl: 'https://r.openai.azure.com', apiKey: 'k', deploymentName: 'my-gpt-4o-mini', model: 'gpt-4o-mini' }]);
  });

  it('lists an existing key and removes it on click', () => {
    const { onChange } = vault({ keys: [KEY] });
    expect(screen.getByText('Anthropic (Claude)')).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText(/remove anthropic/i));
    expect(onChange).toHaveBeenCalledWith([]);
  });

  it('hides account sync when signed out (no sync enabled)', () => {
    vault({ keys: [KEY] });
    expect(screen.queryByText(/sync your keys across/i)).not.toBeInTheDocument();
  });

  it('shows account sync for a signed-in user', () => {
    vault({ keys: [KEY], syncEnabled: true });
    expect(screen.getByText(/sync your keys across/i)).toBeInTheDocument();
  });

  it('says the free Open Web is in use, keyless, until a backend has a key', () => {
    const { rerender } = render(<KeyVault keys={[KEY]} onChange={vi.fn()} webSearch={null} onWebSearchChange={vi.fn()} />);
    expect(screen.getByText('Free: Open Web (DuckDuckGo, Wikipedia and more), no key needed')).toBeInTheDocument();
    rerender(<KeyVault keys={[KEY]} onChange={vi.fn()} webSearch={{ backend: 'tavily', tavilyApiKey: 'tvly-x' }} onWebSearchChange={vi.fn()} />);
    expect(screen.queryByText('Free: Open Web (DuckDuckGo, Wikipedia and more), no key needed')).not.toBeInTheDocument();
    expect(screen.getByText(/Now using/)).toHaveTextContent('Now using: Tavily');
  });
});

describe('OpenRouter', () => {
  const secure = (on: boolean) => Object.defineProperty(window, 'isSecureContext', { value: on, configurable: true });
  beforeEach(() => secure(true));
  afterEach(() => { secure(false); vi.unstubAllGlobals(); sessionStorage.clear(); });

  it('is the way to start without a key, and says before that who sees what is asked', () => {
    vault();
    expect(screen.getByRole('heading', { name: 'Start for free' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign in with OpenRouter' })).toBeEnabled();
    expect(screen.getByText(/may keep it and train on it/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /privacy settings/ })).toHaveAttribute('href', 'https://openrouter.ai/settings/privacy');
  });

  it('is offered with a key to paste where its sign-in cannot come back: a server without https', () => {
    secure(false);
    const { onChange } = vault();
    expect(screen.queryByRole('button', { name: 'Sign in with OpenRouter' })).not.toBeInTheDocument();
    choose(/^OpenRouter/);
    expect(new URL(screen.getByRole('link', { name: /key page/ }).getAttribute('href')!).host).toBe('openrouter.ai');
    type('Paste your key', 'sk-or-v1-x');
    fireEvent.click(screen.getByRole('button', { name: 'Save and start' }));
    expect(onChange).toHaveBeenCalledWith([{ type: 'openrouter', apiKey: 'sk-or-v1-x' }]);
  });

  it('takes a key pasted under another provider', () => {
    vault();
    choose('OpenAI');
    type('Paste your key', 'sk-or-v1-x');
    fireEvent.click(screen.getByRole('button', { name: 'Use it for OpenRouter' }));
    expect(screen.getByLabelText('Or paste a key you have')).toHaveValue('sk-or-v1-x');
  });

  it('says what is left of the day, asking OpenRouter itself', async () => {
    const ask = vi.fn(async () => new Response(JSON.stringify({ data: { is_free_tier: true, free_model_daily_requests: { used: 13, limit: 50, remaining: 37 } } })));
    vi.stubGlobal('fetch', ask);
    vault({ keys: [{ type: 'openrouter', apiKey: 'sk-or-v1-x' }] });
    ask.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'What is left today' }));
    expect(await screen.findByText(/37 of 50 requests left/)).toBeInTheDocument();
    expect(ask.mock.calls.map((call) => (call as unknown as [string])[0])).toEqual(['https://openrouter.ai/api/v1/key']);
  });
});
