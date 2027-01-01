import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfigManager } from '../../config/index.js';
import { loadGlobalCredentials, saveGlobalCredentials } from '../../config/global-credentials.js';
import { STATE, statePath } from '../../config/project-state.js';
import { validateConfig } from '../../config/validate.js';
import { writeProjectConfig } from '../../config/write-config.js';
import type { ProviderConfig } from '../../types.js';
import { setEndpointProvider } from './endpoint-provider.js';

const azure = { baseUrl: 'https://one.example', deploymentName: 'gpt-4.1', apiKey: 'dummy-one' };
const compat = { baseUrl: 'https://gateway.example/Team/v1', apiKey: 'dummy-two' };
const config = (...providers: ProviderConfig[]) => validateConfig({ providers });
let dir: string;
let global: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-endpoint-'));
  global = path.join(dir, 'credentials');
  vi.stubEnv('CASCADE_GLOBAL_DIR', global);
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('adding an endpoint in CLI settings', () => {
  it('updates only the matching Azure deployment, preserving its metadata and the prior snapshot', () => {
    const c = config(
      { type: 'openai', apiKey: 'dummy-public' },
      { type: 'azure', ...azure, deploymentName: 'sibling' },
      { type: 'azure', ...azure, apiVersion: '2024-08-01-preview', model: 'gpt-4.1', region: 'us', label: 'Mine', credentialSource: 'earlier' },
    );
    const original = c.providers;
    const before = structuredClone(original);
    setEndpointProvider(c, 'azure', { baseUrl: ' https://ONE.example:443/ ', deploymentName: ' gpt-4.1 ', apiKey: ' dummy-new ', apiVersion: '' });
    expect(original).toEqual(before);
    expect(c.providers.slice(0, 2)).toEqual(before.slice(0, 2));
    expect(c.providers).toHaveLength(3);
    expect(c.providers[2]).toMatchObject({ deploymentName: 'gpt-4.1', apiVersion: '2024-08-01-preview', model: 'gpt-4.1', region: 'us', label: 'Mine', apiKey: 'dummy-new' });
    expect(c.providers[2].credentialSource).toBeUndefined();
  });

  it('adds a keyless local server, optionally sets a key and preserves it for the same address', () => {
    const c = config();
    const baseUrl = 'http://[::1]:1234/v1';
    setEndpointProvider(c, 'openai-compatible', { baseUrl, apiKey: '' });
    expect(c.providers).toEqual([{ type: 'openai-compatible', baseUrl }]);
    Object.assign(c.providers[0], { authToken: 'old', privateNetwork: true, label: 'My server' });
    setEndpointProvider(c, 'openai-compatible', { baseUrl: baseUrl + '/', apiKey: 'new-key' });
    setEndpointProvider(c, 'openai-compatible', { baseUrl, apiKey: '' });
    expect(c.providers).toHaveLength(1);
    expect(c.providers[0]).toMatchObject({ baseUrl, apiKey: 'new-key', label: 'My server', privateNetwork: true });
    expect(c.providers[0].authToken).toBeUndefined();
  });

  it.each(['', 'ftp://host', 'http:///host', 'http://host:bad', 'https://@host', 'https://me:dummy@host',
    'https://host/?key=dummy', 'https://host?', 'https://host#dummy', 'https://host/a b', 'https://host\\other', 'https://host/a\nb',
  ])('rejects an invalid or credential-bearing address without echoing it (%#)', (baseUrl) => {
    const c = config();
    const save = () => setEndpointProvider(c, 'openai-compatible', { baseUrl, apiKey: 'dummy-secret' });
    expect(save).toThrow(/endpoint|URL/i);
    expect(save).not.toThrow(/dummy/);
    expect(c.providers).toEqual([]);
  });

  it.each([
    { deploymentName: '' }, { deploymentName: '../dummy' }, { deploymentName: 'bad name' },
    { apiVersion: 'bad?token=dummy' }, { apiKey: ' ' }, { apiKey: 'dummy bad' }, { apiKey: 'dummy\u001b' },
  ])('refuses invalid Azure fields atomically (%#)', (patch) => {
    const c = config({ type: 'azure', ...azure });
    const before = structuredClone(c);
    const save = () => setEndpointProvider(c, 'azure', { ...azure, ...patch });
    expect(save).toThrow(/deployment|version|key/i);
    expect(save).not.toThrow(/dummy/);
    expect(c).toEqual(before);
  });

  it('refuses ambiguous Azure rows, an unscoped key, and names already on another resource', () => {
    const row: ProviderConfig = { type: 'azure', ...azure };
    for (const rows of [
      [row, row], [row, { ...row, baseUrl: 'https://two.example' }], [{ ...row, baseUrl: 'https://two.example' }],
      [{ ...row, baseUrl: undefined }], [{ ...row, deploymentName: undefined }],
    ]) {
      const c = config(...rows);
      const before = structuredClone(c);
      expect(() => setEndpointProvider(c, 'azure', { ...azure, apiKey: 'dummy-new' })).toThrow(/deployment/i);
      expect(c).toEqual(before);
    }
  });

  it('does not replace another compatible service, even a different tenant on the same host', () => {
    const row: ProviderConfig = { type: 'openai-compatible', ...compat };
    const c = config(row);
    for (const baseUrl of ['https://elsewhere.example/v1', 'https://gateway.example/team/v1']) {
      expect(() => setEndpointProvider(c, 'openai-compatible', { baseUrl, apiKey: 'dummy-new' })).toThrow(/endpoint/i);
    }
    expect(c.providers).toEqual([row]);
    expect(() => setEndpointProvider(config(row, row), 'openai-compatible', compat)).toThrow(/endpoint/i);
    expect(() => setEndpointProvider(config(), 'openai-compatible', { ...compat, baseUrl: 'https://openrouter.ai/api/v1' })).toThrow(/OpenRouter/);
  });

  it('protects a different machine-wide endpoint hidden behind a project override', () => {
    const held: ProviderConfig = { type: 'openai-compatible', baseUrl: 'https://another.example/v1', apiKey: 'dummy-other' };
    saveGlobalCredentials(global, [held]);
    const c = config({ type: 'openai-compatible', ...compat });
    expect(() => setEndpointProvider(c, 'openai-compatible', { ...compat, apiKey: 'dummy-new' })).toThrow(/endpoint/i);
    expect(c.providers[0].apiKey).toBe(compat.apiKey);
    expect(loadGlobalCredentials(global)).toEqual([held]);
  });

  it('refuses collisions introduced in another workspace after the settings panel opened', () => {
    const here = config();
    const there = fs.mkdtempSync(path.join(dir, 'there-'));
    const other = config(
      { type: 'azure', ...azure, baseUrl: 'https://another.example' },
      { type: 'openai-compatible', ...compat, baseUrl: 'https://another.example/v1' },
    );
    expect(writeProjectConfig(there, { ...other }, global, [])).toEqual({ ok: true });
    expect(() => setEndpointProvider(here, 'azure', azure)).toThrow(/deployment/i);
    expect(() => setEndpointProvider(here, 'openai-compatible', compat)).toThrow(/endpoint/i);
    expect(here.providers).toEqual([]);
    expect(loadGlobalCredentials(global)).toEqual(other.providers);
  });

  it('saves and reloads distinct credentials in this and another workspace without writing keys to project settings', async () => {
    const here = fs.mkdtempSync(path.join(dir, 'here-'));
    const there = fs.mkdtempSync(path.join(dir, 'there-'));
    const c = config();
    setEndpointProvider(c, 'azure', azure);
    setEndpointProvider(c, 'azure', { ...azure, deploymentName: 'other', apiVersion: '2024-12-01-preview', apiKey: 'dummy-other' });
    setEndpointProvider(c, 'openai-compatible', compat);
    expect(writeProjectConfig(here, { ...c }, global, [])).toEqual({ ok: true });
    const before = c.providers;
    setEndpointProvider(c, 'azure', { ...azure, apiKey: 'dummy-rotated' });
    expect(writeProjectConfig(here, { ...c }, global, before)).toEqual({ ok: true });
    expect(fs.readFileSync(statePath(here, STATE.config), 'utf8')).not.toContain('dummy-');
    for (const workspace of [here, there]) {
      const cm = new ConfigManager(workspace, global);
      await cm.load({ activateProxy: false });
      try {
        expect(cm.getConfig().providers.filter((p) => p.type === 'azure' || p.type === 'openai-compatible')).toHaveLength(3);
        expect(cm.getConfig().providers).toEqual(expect.arrayContaining([
          { type: 'azure', ...azure, apiKey: 'dummy-rotated' },
          { type: 'azure', ...azure, deploymentName: 'other', apiVersion: '2024-12-01-preview', apiKey: 'dummy-other' },
          { type: 'openai-compatible', ...compat },
        ]));
      } finally { cm.getStore().close(); }
    }
  });
});
