import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import OAuthConsent from './OAuthConsent.js';
import { OAuthRequestError, decideOAuthRequest, fetchMe, fetchOAuthRequest } from '../lib/api.js';
import { takeOAuthReturn } from '../lib/oauthReturn.js';

vi.mock('../lib/api.js', async (orig) => {
  const actual = await orig<typeof import('../lib/api.js')>();
  return { OAuthRequestError: actual.OAuthRequestError, fetchMe: vi.fn(), fetchOAuthRequest: vi.fn(), decideOAuthRequest: vi.fn() };
});

afterEach(() => { cleanup(); vi.clearAllMocks(); sessionStorage.clear(); });

const SEARCH = '?client_id=client_1&redirect_uri=https%3A%2F%2Fwebui.example.com%2Fcb&response_type=code&state=st&code_challenge=c&code_challenge_method=S256';
const ME = { user: { id: 'u1', name: 'Varun', email: null, avatar: null, provider: 'github' as const, plan: 'pro' } };

describe('Sign in with Cascade consent page', () => {
  it.each(['google', 'github', 'https://example.com'])('handles the %s sign-in hint without losing consent', async provider => {
    vi.mocked(fetchMe).mockResolvedValue({ user: null });
    const go = vi.fn();
    const search = SEARCH + '&provider=' + encodeURIComponent(provider);
    render(<OAuthConsent search={search} go={go} />);
    await waitFor(() => expect(go).toHaveBeenCalledWith(provider.startsWith('https') ? '/' : '/auth/' + provider));
    expect(takeOAuthReturn()).toBe('/oauth/authorize' + search);
    expect(decideOAuthRequest).not.toHaveBeenCalled();
  });

  it('keeps a signed-in user on the consent screen even with a provider hint', async () => {
    vi.mocked(fetchMe).mockResolvedValue(ME as never);
    vi.mocked(fetchOAuthRequest).mockResolvedValue({ client: { name: 'VS Code' }, host: '127.0.0.1:5000', redirectUri: 'http://127.0.0.1:5000/callback' });
    const go = vi.fn();
    render(<OAuthConsent search={SEARCH + '&provider=google'} go={go} />);
    expect(await screen.findByRole('button', { name: 'Allow' })).toBeVisible();
    expect(go).not.toHaveBeenCalled();
  });

  it('saves the request and sends a signed-out user to sign in first', async () => {
    vi.mocked(fetchMe).mockResolvedValue({ user: null });
    const go = vi.fn();
    render(<OAuthConsent search={SEARCH} go={go} />);
    await waitFor(() => expect(go).toHaveBeenCalledWith('/'));
    expect(takeOAuthReturn()).toBe(`/oauth/authorize${SEARCH}`);
    expect(fetchOAuthRequest).not.toHaveBeenCalled();
  });

  it("shows the app's name, where it returns, and what it can and can't do", async () => {
    vi.mocked(fetchMe).mockResolvedValue(ME as never);
    vi.mocked(fetchOAuthRequest).mockResolvedValue({ client: { name: 'Open WebUI' }, host: 'webui.example.com', redirectUri: 'https://webui.example.com/cb' });
    render(<OAuthConsent search={SEARCH} go={vi.fn()} />);
    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent('Allow Open WebUI to use Cascade as you?');
    expect(screen.getByText('webui.example.com')).toBeInTheDocument();
    expect(screen.getByText(/Read your chats, memories or files, or use your connectors/)).toBeInTheDocument();
    expect(fetchOAuthRequest).toHaveBeenCalledWith(SEARCH);
  });

  it('sends the decision with the request and goes where the server says', async () => {
    vi.mocked(fetchMe).mockResolvedValue(ME as never);
    vi.mocked(fetchOAuthRequest).mockResolvedValue({ client: { name: 'Open WebUI' }, host: 'webui.example.com', redirectUri: 'https://webui.example.com/cb' });
    vi.mocked(decideOAuthRequest).mockResolvedValue({ redirect: 'https://webui.example.com/cb?code=abc&state=st' });
    const go = vi.fn();
    render(<OAuthConsent search={SEARCH} go={go} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Allow' }));
    await waitFor(() => expect(go).toHaveBeenCalledWith('https://webui.example.com/cb?code=abc&state=st'));
    expect(decideOAuthRequest).toHaveBeenCalledWith(expect.objectContaining({ client_id: 'client_1', state: 'st', code_challenge: 'c' }), 'allow');
  });

  it('cancels with a deny', async () => {
    vi.mocked(fetchMe).mockResolvedValue(ME as never);
    vi.mocked(fetchOAuthRequest).mockResolvedValue({ client: { name: 'X' }, host: 'x.example', redirectUri: 'https://x.example/cb' });
    vi.mocked(decideOAuthRequest).mockResolvedValue({ redirect: 'https://x.example/cb?error=access_denied' });
    render(<OAuthConsent search={SEARCH} go={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(decideOAuthRequest).toHaveBeenCalledWith(expect.anything(), 'deny'));
  });

  it("returns errors to the app when it may, and shows them when it can't", async () => {
    vi.mocked(fetchMe).mockResolvedValue(ME as never);
    vi.mocked(fetchOAuthRequest).mockRejectedValueOnce(new OAuthRequestError('PKCE is required.', 'https://x.example/cb?error=invalid_request'));
    const go = vi.fn();
    render(<OAuthConsent search={SEARCH} go={go} />);
    await waitFor(() => expect(go).toHaveBeenCalledWith('https://x.example/cb?error=invalid_request'));
    cleanup();

    vi.mocked(fetchOAuthRequest).mockRejectedValueOnce(new OAuthRequestError('This app asked to return to an address it did not register.', null));
    const go2 = vi.fn();
    render(<OAuthConsent search={SEARCH} go={go2} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('did not register');
    expect(go2).not.toHaveBeenCalled();
  });

  it('asks the server once when rendered as Root does, with no callbacks passed', async () => {
    vi.mocked(fetchMe).mockResolvedValue(ME as never);
    vi.mocked(fetchOAuthRequest).mockResolvedValue({ client: { name: 'Open WebUI' }, host: 'webui.example.com', redirectUri: 'https://webui.example.com/cb' });
    window.history.replaceState(null, '', `/oauth/authorize${SEARCH}`);
    render(<OAuthConsent />);
    await screen.findByRole('button', { name: 'Allow' });
    await new Promise((r) => setTimeout(r, 50));
    expect(fetchMe).toHaveBeenCalledTimes(1);
    expect(fetchOAuthRequest).toHaveBeenCalledTimes(1);
    window.history.replaceState(null, '', '/');
  });

  it('follows only http(s) addresses from the server, whatever it sends', async () => {
    vi.mocked(fetchMe).mockResolvedValue(ME as never);
    vi.mocked(fetchOAuthRequest).mockRejectedValueOnce(new OAuthRequestError('bad', 'javascript:alert(1)'));
    const go = vi.fn();
    render(<OAuthConsent search={SEARCH} go={go} />);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(go).not.toHaveBeenCalled();
    cleanup();

    vi.mocked(fetchOAuthRequest).mockResolvedValue({ client: { name: 'X' }, host: 'x.example', redirectUri: 'https://x.example/cb' });
    vi.mocked(decideOAuthRequest).mockResolvedValue({ redirect: 'data:text/html,<script>alert(1)</script>' });
    const go2 = vi.fn();
    render(<OAuthConsent search={SEARCH} go={go2} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Allow' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(go2).not.toHaveBeenCalled();
  });
});
