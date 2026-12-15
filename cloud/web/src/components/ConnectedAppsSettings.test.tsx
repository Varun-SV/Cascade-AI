import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import ConnectedAppsSettings from './ConnectedAppsSettings.js';
import { createAppKey, fetchAppGrants, revokeAppGrant, type AppGrant } from '../lib/api.js';

vi.mock('../lib/api.js', () => ({ fetchAppGrants: vi.fn(), createAppKey: vi.fn(), revokeAppGrant: vi.fn() }));

afterEach(() => { cleanup(); vi.clearAllMocks(); vi.restoreAllMocks(); });

const NOW = Date.UTC(2026, 11, 15, 12, 0);
const grant = (over: Partial<AppGrant> = {}): AppGrant => ({ id: 'app_1', kind: 'key', name: 'Open WebUI', hint: 'aB3d', createdAt: NOW - 86_400_000, lastUsedAt: null, ...over });

describe('Settings → Connected apps', () => {
  it('shows the base URL to paste, and each key by name and last four characters only', async () => {
    vi.mocked(fetchAppGrants).mockResolvedValue([grant(), grant({ id: 'app_2', name: 'Script', hint: 'zZ90', lastUsedAt: NOW - 3 * 3600_000 })]);
    render(<ConnectedAppsSettings origin="https://cascadeai.in" now={() => NOW} />);
    expect(screen.getByText('https://cascadeai.in/v1')).toBeInTheDocument();
    expect(await screen.findByText('Open WebUI')).toBeInTheDocument();
    expect(screen.getByText('csk_…aB3d · Never used')).toBeInTheDocument();
    expect(screen.getByText('csk_…zZ90 · Last used 3 h ago')).toBeInTheDocument();
  });

  it('shows a new key once, until Done', async () => {
    vi.mocked(fetchAppGrants).mockResolvedValueOnce([]).mockResolvedValue([grant()]);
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
    vi.mocked(fetchAppGrants).mockResolvedValueOnce([grant()]).mockResolvedValue([]);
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
    vi.mocked(fetchAppGrants).mockResolvedValue([]);
    vi.mocked(createAppKey).mockRejectedValue(new Error('You have 25 keys already. Revoke one you no longer use first.'));
    render(<ConnectedAppsSettings origin="https://cascadeai.in" now={() => NOW} />);
    await screen.findByText('No keys yet.');
    fireEvent.change(screen.getByLabelText('Key name'), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create key' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('You have 25 keys already');
  });
});
