import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import BrowserSettings from './BrowserSettings.js';
import { fetchBrowserPrefs, fetchRelayDevices, removeBrowserEndpoint, saveBrowserEndpoint, setBrowserDevice, setBrowserSource, type BrowserPrefs, type RelayDevice } from '../lib/api.js';

vi.mock('../lib/api.js', () => ({
  fetchBrowserPrefs: vi.fn(), setBrowserSource: vi.fn(), saveBrowserEndpoint: vi.fn(), removeBrowserEndpoint: vi.fn(),
  fetchRelayDevices: vi.fn(async () => []), setBrowserDevice: vi.fn(),
}));
afterEach(() => { cleanup(); vi.clearAllMocks(); });

const prefs = (over: Partial<BrowserPrefs> = {}): BrowserPrefs => ({
  source: 'device', deviceId: null, endpoint: null, offers: { device: true, endpoint: true, desktop: true }, privateEndpoints: false, ...over,
});

describe('Settings → Browser: where runs get a browser (stage 6)', () => {
  it('offers only the sources this server offers', async () => {
    vi.mocked(fetchBrowserPrefs).mockResolvedValue(prefs({ offers: { device: true, endpoint: false, desktop: true } }));
    render(<BrowserSettings />);
    const group = await screen.findByRole('group', { name: 'Where runs get a browser' });
    expect(within(group).getAllByRole('button').map((b) => b.textContent)).toEqual(['My devices', 'Run on my desktop']);
    // What the device source sends is its own; the list of devices is in Settings → Environments.
    expect(await screen.findByText('What leaves your device during a run')).toBeInTheDocument();
  });

  it('with only the desktop on offer, it can still be chosen, and the way back is this server', async () => {
    vi.mocked(fetchBrowserPrefs).mockResolvedValue(prefs({ offers: { device: false, endpoint: false, desktop: true } }));
    vi.mocked(setBrowserSource).mockResolvedValue(prefs({ source: 'desktop', offers: { device: false, endpoint: false, desktop: true } }));
    render(<BrowserSettings />);
    const group = await screen.findByRole('group', { name: 'Where runs get a browser' });
    expect(within(group).getAllByRole('button').map((b) => b.textContent)).toEqual(['This server', 'Run on my desktop']);
    fireEvent.click(within(group).getByRole('button', { name: 'Run on my desktop' }));
    await waitFor(() => expect(setBrowserSource).toHaveBeenCalledWith('desktop'));
    expect(await screen.findByText(/handed to the Cascade desktop app/)).toBeInTheDocument();
  });

  it('saves an endpoint, then shows only its host; a refusal is said', async () => {
    const onChange = vi.fn();
    vi.mocked(fetchBrowserPrefs).mockResolvedValue(prefs({ source: 'endpoint' }));
    vi.mocked(saveBrowserEndpoint)
      .mockRejectedValueOnce(new Error('That address is on a private network, which this server doesn\'t connect to.'))
      .mockResolvedValueOnce(prefs({ source: 'endpoint', endpoint: { host: 'connect.steel.dev' } }));
    render(<BrowserSettings onChange={onChange} />);
    const field = await screen.findByLabelText('Connect address');
    fireEvent.change(field, { target: { value: 'wss://127.0.0.1:9222' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('private network');
    fireEvent.change(field, { target: { value: 'wss://connect.steel.dev?apiKey=SECRET' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('connect.steel.dev')).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('SECRET');
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ endpoint: { host: 'connect.steel.dev' } }));
    vi.mocked(removeBrowserEndpoint).mockResolvedValue(prefs({ source: 'endpoint' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    expect(await screen.findByLabelText('Connect address')).toBeInTheDocument();
  });

  it('choosing the desktop says what will happen to a browser message', async () => {
    vi.mocked(fetchBrowserPrefs).mockResolvedValue(prefs());
    vi.mocked(setBrowserSource).mockResolvedValue(prefs({ source: 'desktop' }));
    render(<BrowserSettings />);
    fireEvent.click(within(await screen.findByRole('group', { name: 'Where runs get a browser' })).getByRole('button', { name: 'Run on my desktop' }));
    await waitFor(() => expect(setBrowserSource).toHaveBeenCalledWith('desktop'));
    expect(await screen.findByText(/handed to the Cascade desktop app with a one-time code/)).toBeInTheDocument();
  });

  describe('which device browser runs use', () => {
    const devices: RelayDevice[] = [
      { id: 'd-ext', name: 'Work Chrome', kind: 'extension', createdAt: 0, lastSeenAt: 1, online: true },
      { id: 'd-cli', name: 'Old laptop', kind: 'cli', createdAt: 0, lastSeenAt: 2, online: false },
    ];

    it('lists the paired devices after "most recent", and saves the pick', async () => {
      const onChange = vi.fn();
      vi.mocked(fetchBrowserPrefs).mockResolvedValue(prefs());
      vi.mocked(fetchRelayDevices).mockResolvedValue(devices);
      vi.mocked(setBrowserDevice).mockResolvedValue(prefs({ deviceId: 'd-ext' }));
      render(<BrowserSettings onChange={onChange} />);
      const group = await screen.findByRole('radiogroup', { name: 'Browser runs use' });
      await waitFor(() => expect(within(group).getAllByRole('radio')).toHaveLength(3));
      const options = within(group).getAllByRole('radio');
      expect(options.map((o) => o.getAttribute('aria-label'))).toEqual([
        'Whichever device was online most recently', 'Work Chrome, Chrome extension, online', 'Old laptop, Cascade CLI, offline',
      ]);
      expect(options[0]).toBeChecked();
      fireEvent.click(options[1]!);
      await waitFor(() => expect(setBrowserDevice).toHaveBeenCalledWith('d-ext'));
      await waitFor(() => expect(within(group).getAllByRole('radio')[1]).toBeChecked());
      expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ deviceId: 'd-ext' }));
    });

    it('goes back to the most recent', async () => {
      vi.mocked(fetchBrowserPrefs).mockResolvedValue(prefs({ deviceId: 'd-cli' }));
      vi.mocked(fetchRelayDevices).mockResolvedValue(devices);
      vi.mocked(setBrowserDevice).mockResolvedValue(prefs({ deviceId: null }));
      render(<BrowserSettings />);
      const group = await screen.findByRole('radiogroup', { name: 'Browser runs use' });
      await waitFor(() => expect(within(group).getAllByRole('radio')).toHaveLength(3));
      expect(within(group).getAllByRole('radio')[2]).toBeChecked();
      fireEvent.click(within(group).getAllByRole('radio')[0]!);
      await waitFor(() => expect(setBrowserDevice).toHaveBeenCalledWith(null));
    });

    it('is not shown when the server has no relay for devices', async () => {
      vi.mocked(fetchBrowserPrefs).mockResolvedValue(prefs({ offers: { device: false, endpoint: false, desktop: true } }));
      render(<BrowserSettings />);
      await screen.findByRole('group', { name: 'Where runs get a browser' });
      expect(screen.queryByRole('radiogroup', { name: 'Browser runs use' })).not.toBeInTheDocument();
      expect(fetchRelayDevices).not.toHaveBeenCalled();
    });
  });
});
