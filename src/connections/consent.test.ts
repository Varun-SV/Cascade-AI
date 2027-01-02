import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileMcpOAuthStore } from '../mcp/oauth.js';
import { workService } from './catalog.js';
import { WorkConsent } from './consent.js';
import { startWorkHere } from './native.js';
import { McpClient } from '../mcp/client.js';
import { McpServerConfigSchema } from '../config/schema.js';
import { readConnection } from '../mcp/directory.js';

const redirect = 'https://example.org/auth/work/callback';
const c = { id: 'test-client', secret: 'server-only', project: '12345', pickerKey: 'test-restricted' };
const token = () => Response.json({ access_token: 'test-access', refresh_token: 'test-refresh', expires_in: 3600 });

describe('Work consent', () => {
  it('requires a single-use picker response and keeps server credentials out of the page', async () => {
    const ask = vi.fn<typeof fetch>().mockResolvedValueOnce(token()).mockResolvedValueOnce(
      Response.json({ id: 'A', name: 'file', mimeType: 'text/plain' }));
    const consent = new WorkConsent(workService('google-drive')!, c, redirect, ask);
    const result = await consent.callback('code', consent.flow.state);
    if (!('page' in result)) throw new Error('Expected picker');
    expect(result.page.headers['Cache-Control']).toBe('no-store');
    expect(result.page.headers['Content-Security-Policy']).toContain("frame-ancestors 'none'");
    expect(result.page.body).toContain('google.picker.PickerBuilder');
    expect(result.page.body).not.toContain('test-refresh');
    expect(result.page.body).not.toContain('server-only');
    const key = result.page.body.match(/name="choice" value="([^"]+)"/)![1];
    await expect(consent.choose(consent.flow.state, 'A')).rejects.toThrow();
    const saved = await consent.choose(key, 'A');
    if (!('grant' in saved)) throw new Error('Expected a selection');
    expect(saved.grant.file?.id).toBe('A');
    await expect(consent.choose(key, 'A')).rejects.toThrow();
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it('escapes OneDrive file names and does not send a Graph token to the browser', async () => {
    const ask = vi.fn<typeof fetch>().mockResolvedValueOnce(token()).mockResolvedValueOnce(Response.json({
      value: [{ name: '<img src=x>', file: { mimeType: 'text/plain' }, id: 'A', parentReference: { driveId: 'd' } }],
    }));
    const consent = new WorkConsent(workService('onedrive')!, { ...c, tenant: 'common' }, redirect, ask);
    const result = await consent.callback('code', consent.flow.state);
    if (!('page' in result)) throw new Error('Expected picker');
    expect(result.page.headers['Referrer-Policy']).toBe('origin');
    expect(result.page.body).toContain('&lt;img src=x&gt;');
    expect(result.page.body).not.toContain('test-access');
  });

  it('navigates OneDrive with one-use choices and a fixed Graph endpoint', async () => {
    const ask = vi.fn<typeof fetch>().mockResolvedValueOnce(token())
      .mockResolvedValueOnce(Response.json({ value: [{ id: 'folder1', name: 'Projects', folder: {} }] }))
      .mockResolvedValueOnce(Response.json({ value: [], '@odata.nextLink': 'https://example.org/path?$skiptoken=next' }))
      .mockResolvedValueOnce(Response.json({ value: [{ id: 'file1', name: 'Notes', file: { mimeType: 'text/plain' }, parentReference: { driveId: 'd' } }] }))
      .mockResolvedValueOnce(Response.json({ id: 'file1', name: 'Notes', file: { mimeType: 'text/plain' }, parentReference: { driveId: 'd' } }));
    const consent = new WorkConsent(workService('onedrive')!, { ...c, tenant: 'common' }, redirect, ask);
    const key = (result: object) => {
      if (!('page' in result)) throw new Error('Expected folder');
      return (result.page as { body: string }).body.match(/name="choice" value="([^"]+)"/)![1];
    };
    const root = key(await consent.callback('code', consent.flow.state));
    const folder = key(await consent.choose(root, '0'));
    await expect(consent.choose(root, '0')).rejects.toThrow();
    const more = key(await consent.choose(folder, '1'));
    const next = new URL(String(ask.mock.calls[3]?.[0]));
    expect(next.hostname).toBe('graph.microsoft.com');
    expect(next.pathname).toContain('/items/folder1/children');
    expect(next.searchParams.get('$skiptoken')).toBe('next');
    expect(await consent.choose(more, '1')).toMatchObject({ grant: { file: { id: 'file1' } } });
  });

  it.each(['gemini-oauth', 'azure-openai'])('checks %s without generation or saving the token', async id => {
    const ask = vi.fn<typeof fetch>().mockResolvedValueOnce(token()).mockResolvedValueOnce(Response.json({ models: [{ name: 'models/example' }, { name: '<script>' }], data: [{ id: 'models/example' }, { id: '<script>' }] }));
    const consent = new WorkConsent(workService(id)!, { ...c, tenant: 'common', resource: 'example', deployment: 'test' }, redirect, ask);
    const result = await consent.callback('code', consent.flow.state);
    expect(result).toMatchObject({ check: { count: 2, examples: ['models/example'] } });
    expect(result).not.toHaveProperty('grant');
    expect(ask.mock.calls[1]?.[0]).toContain(id === 'gemini-oauth' ? 'generativelanguage.googleapis.com/v1beta/models' : 'example.openai.azure.com/openai/models');
    expect(ask.mock.calls[1]?.[1]?.body).toBeUndefined();
    expect(ask.mock.calls[1]?.[1]?.redirect).toBe('error');
    expect(consent.flow.url).not.toContain('offline');
  });

  it('listens on an ephemeral loopback port and rejects an incorrect state without cancelling sign-in', async () => {
    const ask = vi.fn<typeof fetch>().mockResolvedValueOnce(token());
    const app = workService('google-calendar')!;
    let wrong: number | undefined;
    const grant = await startWorkHere(app, async url => {
      const query = new URL(url).searchParams;
      const cb = new URL(query.get('redirect_uri')!);
      expect(cb.hostname).toBe('127.0.0.1');
      cb.searchParams.set('code', 'sample');
      wrong = (await fetch(cb)).status;
      cb.searchParams.set('state', query.get('state')!);
      await fetch(cb);
    }, undefined, { CASCADE_CONNECT_GOOGLE_CLIENT_ID: 'sample' }, ask);
    expect(wrong).toBe(400);
    expect(grant).toMatchObject({ grant: { service: app.id } });
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it('does not revive a disconnected native account when token refresh finishes', async () => {
    const preset = readConnection('google-calendar-read')!;
    const folder = mkdtempSync(join(tmpdir(), 'cascade-work-'));
    const file = join(folder, 'grant.json');
    const store = new FileMcpOAuthStore(file);
    const client = new McpClient({ trustedServers: ['work'] });
    vi.stubEnv('CASCADE_CONNECT_GOOGLE_CLIENT_ID', 'example-client');
    store.save({ grantId: 'fresh', readOnlyPreset: preset.id, work: { id: 'fresh', access: 'old', expires: 0,
      clientId: 'example-client', service: 'google-calendar', refresh: 'example-refresh' } });
    const ask = vi.fn(async () => { store.clear(); return token(); });
    vi.stubGlobal('fetch', ask);
    try {
      await client.connect({ name: 'work', url: preset.url, readOnlyPreset: preset.id, oauthStore: file });
      expect(ask).not.toHaveBeenCalled();
      await expect(client.callTool('work', 'busy_times', {
        start: '2026-01-01T12:00:00Z', end: '2026-01-01T13:00:00Z',
      })).rejects.toThrow(/changed/);
      expect(ask).toHaveBeenCalledOnce();
      expect(store.load()).toBeUndefined();
    } finally {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
      await client.disconnectAll();
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it('only exposes one read and drops a response if the connection changed in flight', async () => {
    const preset = readConnection('google-calendar-read')!;
    const client = new McpClient({ trustedServers: ['work'] });
    let active = true;
    const server = McpServerConfigSchema.parse({
      name: 'work', url: preset.url, readOnlyPreset: preset.id, readAccess: () => active,
      workGrant: async () => ({ service: 'google-calendar', access: 'sample' }),
    });
    await client.connect(server);
    expect(client.getToolDefinitions().map(t => t.name)).toEqual(['mcp::work::busy_times']);
    await expect(client.callTool('work', 'get_event', {})).rejects.toThrow(/allow/);
    vi.stubGlobal('fetch', async () => {
      active = false;
      return Response.json({ calendars: { primary: { busy: [] } } });
    });
    try {
      await expect(client.callTool('work', 'busy_times', {
        start: '2026-01-01T12:00:00Z', end: '2026-01-01T13:00:00Z',
      })).rejects.toThrow(/changed/);
    } finally {
      vi.unstubAllGlobals();
      await client.disconnectAll();
    }
  });
});
