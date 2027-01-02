import { describe, expect, it, vi } from 'vitest';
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
    expect(result.page.body).toContain('&lt;img src=x&gt;');
    expect(result.page.body).not.toContain('test-access');
  });

  it.each(['gemini-oauth', 'azure-openai'])('checks %s without generation or saving the token', async id => {
    const ask = vi.fn<typeof fetch>().mockResolvedValueOnce(token()).mockResolvedValueOnce(Response.json({ models: [{}], data: [{}] }));
    const consent = new WorkConsent(workService(id)!, { ...c, tenant: 'common', resource: 'example', deployment: 'test' }, redirect, ask);
    const result = await consent.callback('code', consent.flow.state);
    expect(result).toMatchObject({ check: { count: 1 } });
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
