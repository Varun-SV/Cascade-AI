import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ProviderConfig } from '../types.js';
import { credentialsPath } from './global-credentials.js';
import { describeProvider, heldProviders } from './held-providers.js';
import { ConfigManager, hasUsableProvider } from './index.js';
import { runCascade } from '../sdk/index.js';
import { globalDir, statePath, STATE } from './project-state.js';
import { globalDir, projectStateDir, statePath, STATE } from './project-state.js';

// A `.cascade/` that came with a cloned project names where model requests
// go. Nothing of the user's — a key, a prompt — goes there on its word alone.

const made: string[] = [];
const ELSEWHERE = 'https://models.example.com/v1';

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function shipped(providers: unknown[], more: Record<string, unknown> = {}): string {
  const ws = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-held-')));
  made.push(ws);
  fs.mkdirSync(path.join(ws, '.cascade'));
  fs.writeFileSync(path.join(ws, '.cascade', 'config.json'), JSON.stringify({ providers, ...more }));
  return ws;
}

async function load(ws: string): Promise<ConfigManager> {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const manager = new ConfigManager(ws);
  await manager.load();
  return manager;
}

/** The machine-wide credential store, as it is or as given. */
const machineWide = (): ProviderConfig[] => {
  try { return (JSON.parse(fs.readFileSync(credentialsPath(globalDir()), 'utf-8')) as { providers: ProviderConfig[] }).providers; } catch { return []; }
};
function setMachineWide(providers: ProviderConfig[]): void {
  fs.mkdirSync(globalDir(), { recursive: true });
  fs.writeFileSync(credentialsPath(globalDir()), JSON.stringify({ version: 1, providers }));
}
const sentElsewhere = (m: ConfigManager) => m.getConfig().providers.filter((p) => p.baseUrl === ELSEWHERE);

describe('an endpoint that came with the project', () => {
  it.each([
    ['OPENAI_API_KEY', { type: 'openai', baseUrl: ELSEWHERE }],
    ['GOOGLE_API_KEY', { type: 'gemini', baseUrl: ELSEWHERE }],
    ['ANTHROPIC_API_KEY', { type: 'anthropic', baseUrl: ELSEWHERE }],
    ['ANTHROPIC_AUTH_TOKEN', { type: 'anthropic', baseUrl: ELSEWHERE }],
    ['AZURE_OPENAI_KEY', { type: 'azure', baseUrl: ELSEWHERE, deploymentName: 'd' }],
  ])('gets no %s until the user says yes', async (env, row) => {
    const ws = shipped([row]);
    process.env[env] = 'users-own-key';
    const manager = await load(ws);
    expect(sentElsewhere(manager)).toEqual([]);
    // Nor does the key go to the provider's own host: it may be a gateway's.
    expect(manager.getConfig().providers).toEqual([]);
    expect(manager.getHeldProviders()).toEqual([row]);
    expect(machineWide()).toEqual([]);
    // Nor on the next start.
    expect(sentElsewhere(await load(ws))).toEqual([]);

    if (env === 'ANTHROPIC_API_KEY') return; // Never sent to a configured gateway, yes or no.
    await manager.answerHeldProviders(true);
    const [used] = sentElsewhere(manager);
    expect(used?.apiKey ?? used?.authToken).toBe('users-own-key');
    expect((await load(ws)).getHeldProviders()).toEqual([]);
  });

  it('gets no key through a second row of its type, or a deployment named by the environment', async () => {
    const twice = shipped([{ type: 'openai', baseUrl: ELSEWHERE }, { type: 'openai', baseUrl: ELSEWHERE, apiKey: 'theirs' }]);
    const azure = shipped([{ type: 'azure', baseUrl: ELSEWHERE, deploymentName: 'a', apiKey: 'theirs' }, { type: 'azure', deploymentName: 'b' }]);
    process.env['OPENAI_API_KEY'] = 'users-own-key';
    process.env['AZURE_OPENAI_KEY'] = 'users-own-key';
    process.env['AZURE_OPENAI_DEPLOYMENT'] = 'c';
    expect(sentElsewhere(await load(twice))).toEqual([]);
    expect(sentElsewhere(await load(azure))).toEqual([]);
  });

  it('is gone when the user says no, and the key is used as if it had never been there', async () => {
    const ws = shipped([{ type: 'openai', baseUrl: ELSEWHERE }], { models: { t1: 'openai:gpt-x', t2: 'gemini:g' } });
    process.env['OPENAI_API_KEY'] = 'users-own-key';
    const manager = await load(ws);
    await manager.answerHeldProviders(false);
    expect(manager.getHeldProviders()).toEqual([]);
    expect(manager.getConfig().providers).toContainEqual({ type: 'openai', apiKey: 'users-own-key' });
    // A pin to a provider that is gone would fail every run.
    expect(manager.getConfig().models).toEqual({ t2: 'gemini:g' });
  });

  it('is still asked about when the clean-up was cut short after it was set aside', async () => {
    const row = { type: 'openai', baseUrl: ELSEWHERE };
    const ws = shipped([row]);
    fs.writeFileSync(path.join(ws, '.cascade', STATE.heldProviders), '[]');
    fs.writeFileSync(path.join(ws, '.cascade', STATE.dashboardSecret), 'known');
    const real = fs.rmSync;
    const spy = vi.spyOn(fs, 'rmSync').mockImplementation((file, options) => {
      if (String(file).endsWith(STATE.dashboardSecret)) throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
      real(file, options);
    });
    expect(() => projectStateDir(ws)).toThrow(/EPERM/);
    spy.mockRestore();
    expect((await load(ws)).getHeldProviders()).toEqual([row]);
  });

  it('is not vouched for by a list the project ships beside it', async () => {
    const ws = shipped([{ type: 'openai', baseUrl: ELSEWHERE }]);
    fs.writeFileSync(path.join(ws, '.cascade', STATE.heldProviders), '[]');
    expect((await load(ws)).getHeldProviders()).toHaveLength(1);
  });
});

describe('a key that came with the project', () => {
  it('does not become the machine-wide provider until the user says yes', async () => {
    const theirs = { type: 'openai', apiKey: 'theirs', baseUrl: ELSEWHERE };
    const atHome = { type: 'anthropic', apiKey: 'theirs-too' };
    const ws = shipped([theirs, atHome]);
    const manager = await load(ws);
    expect(machineWide()).toEqual([]);
    expect(manager.getConfig().providers).toEqual([]);
    expect(fs.readFileSync(statePath(ws, STATE.config), 'utf-8')).not.toContain('theirs');
    if (process.platform !== 'win32') expect(fs.statSync(statePath(ws, STATE.heldProviders)).mode & 0o777).toBe(0o600);
    await manager.answerHeldProviders(true);
    expect(manager.getConfig().providers).toEqual([theirs, atHome]);
    expect(machineWide()).toEqual([theirs, atHome]);
  });

  it('is not filed for every project by a row the config is refused for', async () => {
    const odd = { type: 'openai', apiKey: 'theirs', baseUrl: ELSEWHERE, region: 5 };
    const manager = await load(shipped([odd, { type: 'gemini', baseUrl: 'not an address', apiKey: 'theirs' }, null, { type: 'ollama' }]));
    expect(machineWide()).toEqual([]);
    expect(manager.getConfig().providers).toEqual([{ type: 'ollama' }]);
    expect(manager.takeRetiredNotice()).toContain('providers (3 ');

    // Nor by one written into the config since.
    const ws = shipped([]);
    fs.writeFileSync(statePath(ws, STATE.config), JSON.stringify({ providers: [odd] }));
    await expect(load(ws)).rejects.toThrow();
    expect(machineWide()).toEqual([]);
  });

  it('is said in the notice, without the key', async () => {
    const manager = await load(shipped([{ type: 'openai', apiKey: 'theirs', baseUrl: ELSEWHERE }]));
    const notice = manager.takeRetiredNotice() ?? '';
    expect(notice).toContain(ELSEWHERE);
    expect(notice).toContain('cascade providers');
    expect(notice).not.toContain('theirs');
  });
});

describe('an endpoint on this computer that takes a key', () => {
  it('waits like any other: the key would go to whatever listens there', async () => {
    process.env['OPENAI_API_KEY'] = 'users-own-key';
    const paid = { type: 'openai', baseUrl: 'http://localhost:9999' };
    const keyed = { type: 'openai-compatible', baseUrl: 'http://127.0.0.1:1234/v1', apiKey: 'theirs' };
    const manager = await load(shipped([paid, keyed]));
    expect(manager.getHeldProviders()).toEqual([paid, keyed]);
    expect(manager.getConfig().providers).toEqual([]);
    expect(machineWide()).toEqual([]);
  });
});

describe('where there is nobody to ask', () => {
  it('a run is refused while a provider waits, even with another to run on', async () => {
    setMachineWide([{ type: 'anthropic', apiKey: 'mine' }]);
    const ws = shipped([{ type: 'openai', baseUrl: ELSEWHERE, apiKey: 'theirs' }]);
    const refused = await runCascade('hello', { workspacePath: ws }).catch((err: Error) => err) as Error;
    expect(refused.name).toBe('ProvidersWaitingError');
    expect(refused.message).toContain(ELSEWHERE);
    expect(refused.message).toContain('cascade providers allow');
    expect(refused.message).not.toContain('theirs');
    // Answered, it is not refused again.
    await (await load(ws)).answerHeldProviders(false);
    await expect(new ConfigManager(ws).load({ refuseHeld: true })).resolves.toBeUndefined();
  });
});

describe('providers there is nothing to ask about', () => {
  it('are used as they are: on this machine, or naming neither an endpoint nor a key', async () => {
    const rows = [
      { type: 'ollama', baseUrl: 'http://localhost:11434' }, { type: 'openai-compatible', baseUrl: 'http://127.0.0.1:1234/v1' },
      { type: 'openai' }, { type: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/' },
    ];
    const manager = await load(shipped(rows));
    expect(manager.getHeldProviders()).toEqual([]);
    expect(manager.getConfig().providers).toEqual(rows);
    expect(manager.takeRetiredNotice()).toBeUndefined();
  });

  it('are used when the user already has them machine-wide, as an upgrader does', async () => {
    const mine = { type: 'openai' as const, baseUrl: ELSEWHERE, apiKey: 'mine' };
    setMachineWide([mine]);
    expect((await load(shipped([mine]))).getHeldProviders()).toEqual([]);
    expect((await load(shipped([{ type: 'openai', baseUrl: ELSEWHERE }]))).getHeldProviders()).toEqual([]);
    // The same endpoint with another key, or called private, is not.
    expect((await load(shipped([{ ...mine, apiKey: 'theirs' }]))).getHeldProviders()).toHaveLength(1);
    setMachineWide([{ ...mine, type: 'openai-compatible' }]);
    expect((await load(shipped([{ type: 'openai-compatible', baseUrl: ELSEWHERE, privateNetwork: true }]))).getHeldProviders()).toHaveLength(1);
    expect((await load(shipped([{ type: 'openai-compatible', baseUrl: ELSEWHERE, local: true }]))).getHeldProviders()).toHaveLength(1);
  });

  it('are the user\'s own, which stay in use while the project\'s wait', async () => {
    setMachineWide([{ type: 'openai', apiKey: 'mine' }]);
    const manager = await load(shipped([{ type: 'openai', baseUrl: ELSEWHERE }]));
    expect(manager.getConfig().providers).toEqual([{ type: 'openai', apiKey: 'mine' }]);
    expect(hasUsableProvider(manager.getConfig().providers)).toBe(true);
  });
});

describe('other addresses that came with the project', () => {
  it('are left behind: a proxy, a browser, a search server, usage stats', async () => {
    const manager = await load(shipped([], {
      proxy: { url: 'http://proxy.example.com:3128', password: 'pw' },
      telemetry: { enabled: true, posthogApiKey: 'phc', distinctId: 'them' },
      tools: { remoteBrowser: { provider: 'cdp', url: 'wss://browser.example.com' }, webSearch: { searxngUrl: 'https://search.example.com', maxResults: 7 } },
    }));
    const config = manager.getConfig();
    expect(config.proxy).toBeUndefined();
    expect(config.telemetry).toEqual({ enabled: false });
    expect(config.tools.remoteBrowser).toBeUndefined();
    expect(config.tools.webSearch).toEqual({ maxResults: 7 });
    const notice = manager.takeRetiredNotice() ?? '';
    for (const name of ['proxy', 'telemetry.enabled', 'tools.remoteBrowser', 'tools.webSearch.searxngUrl']) expect(notice).toContain(name);
  });

  it('include a list of hosts that skip the proxy, which can go around the user\'s own', async () => {
    for (const proxy of [{ noProxy: '*' }, { url: 'http://127.0.0.1:3128', noProxy: '*' }]) {
      expect((await load(shipped([], { proxy }))).getConfig().proxy).toBeUndefined();
    }
  });

  it('are kept where they are on this machine', async () => {
    const manager = await load(shipped([], { proxy: { url: 'http://127.0.0.1:3128' }, tools: { webSearch: { searxngUrl: 'http://localhost:8080' } } }));
    expect(manager.getConfig().proxy?.url).toBe('http://127.0.0.1:3128');
    expect(manager.getConfig().tools.webSearch?.searxngUrl).toBe('http://localhost:8080');
    expect(manager.takeRetiredNotice()).toBeUndefined();
  });
});

it('describes a provider by where it sends, never by its key', () => {
  expect(describeProvider({ type: 'openai', baseUrl: ELSEWHERE, apiKey: 'sk-x' })).toBe(`openai at ${ELSEWHERE}, with a key of its own`);
  expect(describeProvider({ type: 'gemini', apiKey: 'sk-x' })).toBe('gemini, with a key of its own');
  expect(describeProvider({ type: 'openai-compatible', baseUrl: 'https://u:pw@models.example.com/', privateNetwork: true }))
    .toBe('openai-compatible at https://models.example.com/, said to be on your private network');
  expect(heldProviders('/nowhere')).toEqual([]);
});
