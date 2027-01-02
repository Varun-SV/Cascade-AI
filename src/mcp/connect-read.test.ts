import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import { validateConfig } from '../config/validate.js';
import { connectReadApp, removeReadApp } from './connect-read.js';
import { fileOAuthProvider } from './oauth.js';
import { connectionRows } from '../cli/commands/connections.js';

vi.mock('@modelcontextprotocol/sdk/client/auth.js', async original => ({
  ...await original<object>(),
  auth: async (provider: OAuthClientProvider, opts: { scope: string; authorizationCode?: string }) => {
    expect(opts.scope).toBe('read');
    if (!opts.authorizationCode) {
      const url = new URL('https://example.org/consent');
      url.searchParams.set('redirect_uri', String(provider.redirectUrl));
      url.searchParams.set('state', String(await provider.state?.()));
      await provider.redirectToAuthorization(url);
      return 'REDIRECT';
    }
    expect(opts.authorizationCode).toBe('right');
    await provider.saveTokens({ access_token: 'example-grant', token_type: 'Bearer' });
    return 'AUTHORIZED';
  },
}));

describe('local directory sign-in', () => {
  it('checks state, handles cancellation, keeps denials on reconnect and invalidates old access', async () => {
    const dir = mkdtempSync(join(tmpdir(),'connection-'));
    const custom = { name: 'linear-read', url: 'https://example.org/custom' };
    const config = validateConfig({ tools: { mcpServers: [custom] } });
    const save = vi.fn(async () => {});
    async function signIn(cancel = false) {
      return connectReadApp(config, 'linear-read', dir, async url => {
        const q = new URL(url).searchParams;
        const callback = q.get('redirect_uri')!;
        expect((await fetch(callback + '?code=wrong&state=bad')).status).toBe(400);
        await fetch(callback + (cancel ? '?error=access_denied' : '?code=right') + '&state=' + q.get('state'));
      }, save);
    }
    try {
      const name = await signIn();
      expect(name).not.toBe(custom.name);
      const app = config.tools.mcpServers![1]!;
      expect(config.tools.mcpServers![0]).toEqual(custom);
      expect(connectionRows(config, 'linear')).toMatchObject([{ configured: true, id: 'linear' }]);
      const auth = fileOAuthProvider(app.oauthStore!, app);
      expect(await auth.tokens()).toMatchObject({ access_token: 'example-grant' });
      expect(() => fileOAuthProvider(app.oauthStore!, custom)).toThrow();
      config.tools.disabledTools = ['mcp__linear_read__list_issues'];
      await expect(signIn(true)).rejects.toThrow();
      expect(existsSync(app.oauthStore!)).toBe(true);
      expect(await signIn()).toBe(name);
      expect(config.tools.disabledTools).toEqual(['mcp__linear_read__list_issues']);
      await expect(auth.tokens()).rejects.toThrow();
      const file = config.tools.mcpServers![1]!.oauthStore!;
      expect(JSON.stringify(config)).not.toContain('example-grant');
      expect(await removeReadApp(config, 'linear-read', save)).toBe(true);
      expect(existsSync(file)).toBe(false);
      expect(config.tools.mcpServers).toEqual([custom]);
      expect(save).toHaveBeenCalledTimes(3);
    } finally { rmSync(dir, { force: true, recursive: true }); }
  });
});
