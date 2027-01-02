import { afterEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import ConnectorsModal from './ConnectorsModal.js';
import { withHuggingFace } from '../lib/huggingface.js';
import type { ModelAccounts } from '../keys/ModelConnections.js';

afterEach(() => { vi.unstubAllGlobals(); });
it('searches accounts, offers reads first, and never asks for a token on a failed read-only sign-in', async () => {
  const api = vi.fn(async (url: string) => Response.json(
    url === '/api/mcp/servers' ? { servers: [] } :
    url === '/api/mcp/connectors' ? { connectors: [
      { id: 'gitlab-read', name: 'GitLab · read only', description: 'Read issues', readOnly: true, url: 'https://gitlab.com/api/v4/mcp', oauth: true },
      { id: 'notion', name: 'Full Notion', description: 'Edit', url: 'https://mcp.notion.com/mcp', oauth: true },
    ] } : { oauth: false },
  ));
  vi.stubGlobal('fetch', api);
  const hf = { offered: true, account: { ready: true, login: 'test', offered: true }, on: true, disconnect: vi.fn().mockResolvedValue(true), setOn: vi.fn(), failed: false };
  const accounts = { hf, openRouter: true, copilot: { view: { offered: false } }, manageKeys: vi.fn() } as unknown as ModelAccounts;
  const modal = render(<ConnectorsModal accounts={accounts} onClose={vi.fn()} />);
  const search = screen.getByRole('searchbox');
  await screen.findByText('GitLab · read only');
  expect(screen.queryByText('Full Notion')).toBeNull();
  fireEvent.change(search, {target:{value:'huggingface'}});
  fireEvent.click(screen.getByRole('checkbox'));
  expect(hf.setOn).toHaveBeenCalledWith(false);
  expect(withHuggingFace([], hf)).toEqual([{ type: 'huggingface' }]);
  expect(withHuggingFace([{type:'huggingface'}], { ...hf, on: false })).toEqual([]);
  fireEvent.click(screen.getByText('Disconnect'));
  await screen.findByText('Hugging Face disconnected.');
  fireEvent.change(search, {target:{value:'gitlab'}});
  fireEvent.click(screen.getByText('GitLab · read only'));
  await screen.findByText(/did not offer sign-in/);
  expect(screen.queryByText(/paste a token/i)).toBeNull();
  expect(api).toHaveBeenCalledWith('/api/mcp/oauth/start', expect.objectContaining({body: '{"connectorId":"gitlab-read"}'}));
  modal.unmount();
});

it('distinguishes unavailable registrations from the independent model pilot', async () => {
  const api = vi.fn(async (url: string) => Response.json(
    url === '/api/mcp/servers' ? { servers: [] } : url === '/api/mcp/connectors' ? {
      connectors: [{ id: 'onedrive-read', name: 'OneDrive · read only', description: 'Select one file',
        url: 'https://graph.microsoft.com/v1.0/me/drive', oauth: true, readOnly: true, requiresRegistration: true }],
      modelChecks: [{ id: 'gemini-oauth', name: 'Gemini', description: 'Dedicated project', enabled: true }],
    } : { error: 'unavailable' }, { status: url === '/api/work/models' ? 503 : 200 },
  ));
  vi.stubGlobal('fetch', api);
  const accounts = { hf: { offered: false }, copilot: { view: { offered: false } }, openRouter: true } as unknown as ModelAccounts;
  const modal = render(<ConnectorsModal accounts={accounts} onClose={vi.fn()} />);
  const drive = await screen.findByRole('button', { name: /OneDrive/ });
  expect(drive.hasAttribute('disabled')).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Check Gemini access' }));
  await screen.findByText(/Could not start sign-in/);
  expect(api).toHaveBeenCalledWith('/api/work/models', expect.objectContaining({ body: '{"service":"gemini-oauth"}' }));
  expect(api).not.toHaveBeenCalledWith('/api/mcp/oauth/start', expect.anything());
  modal.unmount();
});
