import { describe, it, expect, vi } from 'vitest';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp } from './app.js';
import { CloudStore } from './db.js';
import { loadEnv } from './env.js';
import { createSessionToken, SESSION_COOKIE_NAME } from './auth/session.js';
import { resolveRunMcpServers } from './mcp-oauth.js';

const env = loadEnv({
  SESSION_SECRET: 'test-session-for-work-flows',
  CONNECT_GOOGLE_CLIENT_ID: 'calendar-client', CONNECT_GOOGLE_CLIENT_SECRET: 'server-only',
});
describe('Work app browser callback', () => {
  it('requires the initiating browser and user, encrypts grants and retires stale reads', async () => {
    const store = new CloudStore(':memory:');
    const user = store.upsertUser({ provider: 'dev', providerId: '1', email: null, name: 'Test', avatar: null });
    const cookie = (userId: string) => SESSION_COOKIE_NAME + '=' + createSessionToken({ userId }, env.SESSION_SECRET);
    const server = createServer(createApp(env, store));
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const host = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
    const request = globalThis.fetch;
    const token = vi.fn(async () => Response.json({ access_token: 'access-value', refresh_token: 'refresh-value', expires_in: 3600 }));
    vi.stubGlobal('fetch', token);
    try {
      const start = (connectorId: string, reconnectId?: string) => request(host + '/api/mcp/oauth/start', {
        method: 'POST', headers: { cookie: cookie(user.id), 'content-type': 'application/json' },
        body: JSON.stringify({ connectorId, reconnectId }),
      });
      expect((await start('google-drive-read')).status).toBe(503);
      const response = await start('google-calendar-read');
      expect(response.status).toBe(200);
      const browser = response.headers.get('set-cookie')!.split(';')[0];
      const auth = new URL((await response.json()).authorizeUrl);
      expect(auth.searchParams.get('scope')).toMatch(/calendar\.freebusy$/);
      expect(auth.href).not.toContain('server-only');
      const cb = host + '/auth/work/callback?code=test&state=' + auth.searchParams.get('state');
      const finish = (value: string) => request(cb, { redirect: 'manual', headers: { cookie: value } });
      expect((await finish(cookie(user.id))).headers.get('location')).toContain('mcp=error');
      expect((await finish(cookie('other') + '; ' + browser)).headers.get('location')).toContain('mcp=error');
      expect(token).not.toHaveBeenCalled();
      expect((await finish(cookie(user.id) + '; ' + browser)).headers.get('location')).toContain('mcp=connected');
      expect((await finish(cookie(user.id) + '; ' + browser)).headers.get('location')).toContain('mcp=error');
      expect(token).toHaveBeenCalledOnce();
      const [row] = store.listEnabledMcpServerRows(user.id);
      expect(row.oauth_json).not.toContain('access-value');
      const [live] = await resolveRunMcpServers(store, user.id, env.SESSION_SECRET, env);
      expect(JSON.stringify(live)).not.toContain('access-value');
      expect(live.headers).toBeUndefined();
      expect((await live.workGrant!()).access).toBe('access-value');
      store.reconnectMcpServer(row.id, user.id, row.connectorId!, row.url, row.oauth_json!);
      expect(live.readAccess!()).toBe(false);
      await expect(live.workGrant!()).rejects.toThrow(/disconnected/i);
      const [fresh] = await resolveRunMcpServers(store, user.id, env.SESSION_SECRET, env);
      store.deleteMcpServer(row.id, user.id);
      expect(fresh.readAccess!()).toBe(false);
      await expect(fresh.workGrant!()).rejects.toThrow(/disconnected/i);
    } finally {
      vi.unstubAllGlobals();
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
      store.close();
    }
  });
});
