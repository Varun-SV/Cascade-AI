import { afterEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { McpClient } from './client.js';
import { McpServerConfigSchema } from '../config/schema.js';
import { READ_CONNECTIONS, readConnection } from './directory.js';

afterEach(() => { vi.restoreAllMocks(); });

describe('Read-only Connections', () => {
  it.each(READ_CONNECTIONS)('pins $name during configuration, discovery and execution', async (preset) => {
    const connected = vi.spyOn(Client.prototype, 'connect').mockResolvedValue();
    const allowed = preset.tools[0]!;
    const tools = (names: string[]) => names.map(name => ({ name, inputSchema: { type: 'object' as const }, annotations: { readOnlyHint: true } }));
    vi.spyOn(Client.prototype, 'listTools')
      .mockResolvedValueOnce({ tools: tools(['execute', 'create_issue','get_unreviewed']), nextCursor: 'second' })
      .mockResolvedValueOnce({ tools: tools([allowed]) });
    const call = vi.spyOn(Client.prototype, 'callTool').mockResolvedValue({ content: [{ type: 'text', text: 'sample issue' }] });
    const server = McpServerConfigSchema.parse({ name: 'one', url: preset.url, readOnlyPreset: preset.id });
    const client = new McpClient({ trustedServers: [server.name] });
    await expect(client.connect({ ...server, url: 'https://example.org/' })).rejects.toThrow(/preset/i);
    await expect(client.connect({ ...server, command: 'node' })).rejects.toThrow(/preset/i);
    await expect(client.connect({ ...server, readOnlyPreset: 'unknown' })).rejects.toThrow(/preset/i);
    expect(connected).not.toHaveBeenCalled();
    let enabled = true;
    await client.connect({ ...server, readAccess: () => enabled });
    expect(client.getToolDefinitions().map(x => x.name)).toEqual(['mcp::one::' + allowed]);
    for (const name of ['execute', 'create_issue', 'get_unreviewed', allowed.toUpperCase()]) {
      await expect(client.callTool('one', name, {})).rejects.toThrow(/read.only/i);
    }
    expect(await client.callTool('one', allowed, {})).toBe('sample issue');
    if (preset.id === 'sentry-read') {
      call.mockResolvedValueOnce({ content: [{ type: 'text', text: 'Issue reported by test@example.org on 192.0.2.1' }] });
      expect(await client.callTool('one', allowed, {})).toBe('Issue reported by [REDACTED_EMAIL] on [REDACTED_IP]');
    }
    enabled = false;
    await expect(client.callTool('one', allowed, {})).rejects.toThrow(/disconnected/);
    expect(call).toHaveBeenCalledTimes(preset.id === 'sentry-read' ? 2 : 1);
    await client.disconnectAll();
    await expect(client.callTool('one', allowed, {})).rejects.toThrow(/not connected/);
  });
  it('keeps GitLab commands restricted to issue reads, and uses flat Jira v2 tools', () => {
    expect(readConnection('gitlab-read')?.tools).toContain('get_issue');
    expect(readConnection('atlassian-read')?.scope).toContain('read:jira:agent-interface');
    expect(readConnection('atlassian-read')?.scope).not.toMatch(/write:|manage:|delete:/);
    expect(readConnection('atlassian-read')?.url).toBe('https://mcp.atlassian.com/v2/mcp?tools=all');
  });
});

it('drives SDK registration and PKCE with the GitLab MCP scope, including an issuer advertising other permissions', async () => {
  const { beginMcpOAuth, completeMcpOAuth, McpOAuthProvider } = await import('./oauth.js');
  const gitlab = readConnection('gitlab-read')!;
  const base = 'https://gitlab.com';
  const issuer = {
    issuer: base, authorization_endpoint: base + '/oauth/authorize', token_endpoint: base + '/oauth/token',
    registration_endpoint: base + '/oauth/register', code_challenge_methods_supported: ['S256'],
    response_types_supported: ['code'], token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post'],
  };
  const reply = (value: object) => Response.json(value, { status: 200 });
  const seen: string[] = [];
  vi.stubGlobal('fetch', async (input: Request | URL | string, opts?: RequestInit) => {
    const path = new URL(input instanceof Request ? input.url : String(input)).pathname;
    seen.push(path);
    if (path.startsWith('/.well-known/oauth-protected-resource')) return reply({
      resource: gitlab.url, authorization_servers: [base], scopes_supported: ['mcp','api'],
    });
    if (path.startsWith('/.well-known/oauth-authorization-server')) return reply(issuer);
    if (path === '/oauth/register') {
      const body = JSON.parse(String(opts?.body));
      expect(body.scope).toBe('mcp');
      return reply({ ...body, client_id: 'test-id' });
    }
    if (path === '/oauth/token') {
      const form = new URLSearchParams(String(opts?.body));
      expect(form.get('code_verifier')).toBeTruthy();
      expect(form.get('code')).toBe('authorized');
      return reply({ access_token: 'test-token', token_type: 'Bearer', scope: 'mcp' });
    }
    throw new Error('Unexpected request');
  });
  try {
    const redirects: URL[] = [];
    const provider = new McpOAuthProvider({
      redirectUrl: 'http://127.0.0.1:8080/callback', store: { load: () => ({}), save: () => {} },
      scope: gitlab.scope, redirect: url => { redirects.push(url); },
    });
    expect(await beginMcpOAuth(provider, gitlab.url)).toBe('REDIRECT');
    expect(redirects[0]?.searchParams.get('state')).toBe(provider.oauthState);
    expect(redirects[0]?.searchParams.get('scope')).toBe('mcp');
    expect(redirects[0]?.searchParams.get('code_challenge_method')).toBe('S256');
    await completeMcpOAuth(provider, gitlab.url, 'authorized');
    expect(seen).toContain('/oauth/token');
    expect(await provider.tokens()).toMatchObject({ access_token: 'test-token' });
  } finally { vi.unstubAllGlobals(); }
});
