import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import ConnectedAppsSettings from './ConnectedAppsSettings.js';
import {
  createAppKey, fetchConnectedApps, removeAppProviderKeys, revokeAppGrant, saveAppProviderKeys,
  type AppGrant, type AppProviderKeys,
} from '../lib/api.js';

vi.mock('../lib/api.js', () => ({
  fetchConnectedApps: vi.fn(), createAppKey: vi.fn(), revokeAppGrant: vi.fn(), saveAppProviderKeys: vi.fn(), removeAppProviderKeys: vi.fn(),
}));

afterEach(() => { cleanup(); vi.clearAllMocks(); vi.restoreAllMocks(); });

const NOW = Date.UTC(2026, 11, 15, 12, 0);
const OFF: AppProviderKeys = { enabled: false, saved: null, updatedAt: null };
const apps = (grants: AppGrant[], providerKeys: AppProviderKeys = OFF) => ({ grants, providerKeys });
const grant = (over: Partial<AppGrant> = {}): AppGrant => ({ id: 'app_1', kind: 'key', name: 'Open WebUI', hint: 'aB3d', createdAt: NOW - 86_400_000, lastUsedAt: null, ...over });

describe('Settings → Connected apps', () => {
  it('shows the base URL to paste, and each key by name and last four characters only', async () => {
    vi.mocked(fetchConnectedApps).mockResolvedValue(apps([grant(), grant({ id: 'app_2', name: 'Script', hint: 'zZ90', lastUsedAt: NOW - 3 * 3600_000 })]));
    render(<ConnectedAppsSettings origin="https://cascadeai.in" now={() => NOW} />);
    expect(screen.getByText('https://cascadeai.in/v1')).toBeInTheDocument();
    expect(await screen.findByText('Open WebUI')).toBeInTheDocument();
    expect(screen.getByText('csk_…aB3d · Never used')).toBeInTheDocument();
    expect(screen.getByText('csk_…zZ90 · Last used 3 h ago')).toBeInTheDocument();
  });

  it('shows a new key once, until Done', async () => {
    vi.mocked(fetchConnectedApps).mockResolvedValueOnce(apps([])).mockResolvedValue(apps([grant()]));
    vi.mocked(createAppKey).mockResolvedValue({ grant: grant(), key: 'csk_secretvalue_aB3d' });
    render(<ConnectedAppsSettings origin="https://cascadeai.in" now={() => NOW} />);
    expect(await screen.findByText('No keys yet.')).toBeInTheDocument();

    const create = screen.getByRole('button', { name: 'Create key' });
    expect(create).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Key name'), { target: { value: '  Open WebUI  ' } });
    fireEvent.click(create);

    expect(await screen.findByLabelText('New API key')).toHaveTextContent('csk_secretvalue_aB3d');
    expect(createAppKey).toHaveBeenCalledWith('Open WebUI');
    expect(screen.getByLabelText('Key name')).toHaveValue('');
    expect(await screen.findByText('csk_…aB3d · Never used')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByText('csk_secretvalue_aB3d')).not.toBeInTheDocument();
  });

  it('revokes a key after asking', async () => {
    vi.mocked(fetchConnectedApps).mockResolvedValueOnce(apps([grant()])).mockResolvedValue(apps([]));
    vi.mocked(revokeAppGrant).mockResolvedValue({ ok: true });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    render(<ConnectedAppsSettings origin="https://cascadeai.in" now={() => NOW} />);

    const revoke = await screen.findByRole('button', { name: 'Revoke Open WebUI' });
    fireEvent.click(revoke);
    expect(revokeAppGrant).not.toHaveBeenCalled();

    fireEvent.click(revoke);
    await waitFor(() => expect(revokeAppGrant).toHaveBeenCalledWith('app_1'));
    expect(await screen.findByText('No keys yet.')).toBeInTheDocument();
    expect(confirm).toHaveBeenCalledTimes(2);
  });

  it('says why when a key can\'t be made', async () => {
    vi.mocked(fetchConnectedApps).mockResolvedValue(apps([]));
    vi.mocked(createAppKey).mockRejectedValue(new Error('You have 25 keys already. Revoke one you no longer use first.'));
    render(<ConnectedAppsSettings origin="https://cascadeai.in" now={() => NOW} />);
    await screen.findByText('No keys yet.');
    fireEvent.change(screen.getByLabelText('Key name'), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create key' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('You have 25 keys already');
  });

  describe('provider keys for apps', () => {
    const KEYS = [{ type: 'openai' as const, apiKey: 'sk-browser-1234' }, { type: 'anthropic' as const, apiKey: 'sk-ant-browser-9876' }];

    it('says so when the server does not keep them', async () => {
      vi.mocked(fetchConnectedApps).mockResolvedValue(apps([]));
      render(<ConnectedAppsSettings providers={KEYS} origin="https://cascadeai.in" now={() => NOW} />);
      expect(await screen.findByText(/doesn't keep provider keys for apps/)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Save keys from this browser' })).not.toBeInTheDocument();
    });

    it("saves this browser's keys after asking, then lists them by provider and last four characters", async () => {
      vi.mocked(fetchConnectedApps).mockResolvedValue(apps([], { enabled: true, saved: null, updatedAt: null }));
      vi.mocked(saveAppProviderKeys).mockResolvedValue({
        enabled: true, updatedAt: NOW,
        saved: [{ type: 'openai', label: null, hint: '1234', host: null }, { type: 'anthropic', label: null, hint: '9876', host: null }],
      });
      vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
      render(<ConnectedAppsSettings providers={KEYS} origin="https://cascadeai.in" now={() => NOW} />);

      const save = await screen.findByRole('button', { name: 'Save keys from this browser' });
      fireEvent.click(save);
      expect(saveAppProviderKeys).not.toHaveBeenCalled();
      fireEvent.click(save);
      await waitFor(() => expect(saveAppProviderKeys).toHaveBeenCalledWith(KEYS));
      const list = await screen.findByRole('list', { name: 'Saved for apps' });
      expect(list).toHaveTextContent('OpenAI …1234');
      expect(list).toHaveTextContent('Anthropic …9876');
      expect(list).not.toHaveTextContent('sk-browser-1234');
    });

    it('needs a key in this browser before it can save one, and can remove saved ones', async () => {
      vi.mocked(fetchConnectedApps).mockResolvedValue(apps([], { enabled: true, saved: null, updatedAt: null }));
      render(<ConnectedAppsSettings providers={[]} origin="https://cascadeai.in" now={() => NOW} />);
      expect(await screen.findByRole('button', { name: 'Save keys from this browser' })).toBeDisabled();
      expect(screen.getByText('Add a provider key under API keys first.')).toBeInTheDocument();
      cleanup();

      vi.mocked(fetchConnectedApps).mockResolvedValue(apps([], { enabled: true, saved: [{ type: 'openai-compatible', label: null, hint: '5555', host: 'api.groq.com' }], updatedAt: NOW }));
      vi.mocked(removeAppProviderKeys).mockResolvedValue({ enabled: true, saved: null, updatedAt: null });
      vi.spyOn(window, 'confirm').mockReturnValue(true);
      render(<ConnectedAppsSettings providers={KEYS} origin="https://cascadeai.in" now={() => NOW} />);
      expect(await screen.findByText('OpenAI-compatible (api.groq.com) …5555')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
      expect(await screen.findByRole('button', { name: 'Save keys from this browser' })).toBeInTheDocument();
    });
  });

  it('lists apps the user signed in to by name and the address they return to', async () => {
    vi.mocked(fetchConnectedApps).mockResolvedValue(apps([grant(), grant({ id: 'app_9', kind: 'app', name: 'Open WebUI', hint: '', host: 'webui.example.com', lastUsedAt: NOW - 3 * 3600_000 })]));
    vi.mocked(revokeAppGrant).mockResolvedValue({ ok: true });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<ConnectedAppsSettings origin="https://cascadeai.in" now={() => NOW} />);
    const section = await screen.findByRole('region', { name: 'Apps you signed in to' });
    expect(section).toHaveTextContent('webui.example.com · Last used 3 h ago');
    fireEvent.click(screen.getAllByRole('button', { name: 'Revoke Open WebUI' })[1]!);
    await waitFor(() => expect(revokeAppGrant).toHaveBeenCalledWith('app_9'));
    expect(confirm.mock.calls[0]![0]).toContain('Sign “Open WebUI” out?');
  });
});
