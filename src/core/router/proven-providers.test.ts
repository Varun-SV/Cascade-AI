// A provider that has just answered isn't asked again whether it is there. The hosted server
// makes a router for every message, so each message waited for its provider to list its models
// before a word of it was read: twice over for an OpenAI-compatible one, and on Azure with a
// paid call to the model.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { CascadeRouter } from './index.js';
import type { CascadeConfig, ProviderConfig } from '../../types.js';

let server: http.Server;
let origin: string;
let asked: string[] = [];
let refused = new Set<string>();
let atOnce = 0;
let most = 0;
/** How many of the next requests get no answer at all. */
let hang = 0;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    asked.push(`${req.method} ${(req.url ?? '').split('?')[0]}`);
    const key = String(req.headers.authorization ?? req.headers['api-key'] ?? '').replace('Bearer ', '');
    atOnce += 1;
    most = Math.max(most, atOnce);
    req.resume();
    if (hang > 0) { hang -= 1; return; }
    setTimeout(() => {
      atOnce -= 1;
      res.writeHead(refused.has(key) ? 401 : 200, { 'Content-Type': 'application/json' });
      if (refused.has(key)) return res.end('{"error":{"message":"Incorrect API key provided","code":"invalid_api_key"}}');
      if (req.url?.includes('/models')) return res.end('{"object":"list","data":[{"id":"gpt-6-luna"},{"id":"gpt-6.1-terra"}]}');
      return res.end('{"id":"x","object":"chat.completion","choices":[{"index":0,"message":{"role":"assistant","content":"ok"},"finish_reason":"stop"}],"usage":{"prompt_tokens":1,"completion_tokens":1,"total_tokens":2}}');
    }, 25);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }));

let n = 0;
let key = '';
beforeEach(() => { key = `sk-proven-${n += 1}`; asked = []; refused = new Set(); atOnce = 0; most = 0; hang = 0; vi.spyOn(console, 'warn').mockImplementation(() => {}); });
afterEach(() => vi.restoreAllMocks());

/** Hosted: a paid service somewhere, whatever its address here. */
const hosted = (more: Partial<ProviderConfig> = {}): ProviderConfig => ({ type: 'openai-compatible', apiKey: key, baseUrl: `${origin}/v1`, local: false, ...more });
const start = async (provider: ProviderConfig) => {
  const router = new CascadeRouter();
  await router.init({ providers: [provider], models: {}, tools: { allowedTools: [] } } as unknown as CascadeConfig);
  return router;
};
const serves = (router: CascadeRouter, type: string) => router.getSelector().isProviderAvailable(type as never);

describe('a provider that has just answered', () => {
  it.each([
    ['an OpenAI-compatible service', () => hosted()],
    ['OpenAI', () => hosted({ type: 'openai' })],
    ['an Azure deployment', () => hosted({ type: 'azure', baseUrl: origin, deploymentName: 'my-gpt', apiVersion: '2025-01-01-preview' })],
  ])('is not asked again by the next message: %s', async (_name, provider) => {
    expect(serves(await start(provider()), provider().type)).toBe(true);
    expect(asked.length).toBeGreaterThan(0);
    asked = [];
    const next = await start(provider());
    expect(asked).toEqual([]);
    expect(serves(next, provider().type)).toBe(true);
    expect(next.getModelForTier('T3')).toBeTruthy();
  });

  it('still brings its models to the next message', async () => {
    await start(hosted());
    const next = await start(hosted());
    expect(next.getAvailableModels().filter((m) => m.provider === 'openai-compatible').map((m) => m.id)).toEqual(expect.arrayContaining(['gpt-6-luna', 'gpt-6.1-terra']));
  });

  it('is asked both questions at once the first time, not one after the other', async () => {
    await start(hosted());
    expect(most).toBeGreaterThan(1);
  });

  it('is not asked for its models again by the refresh that follows', async () => {
    const router = await start(hosted({ type: 'openai' }));
    asked = [];
    await (router as unknown as { discoverProviderModels(): Promise<void> }).discoverProviderModels();
    expect(asked).toEqual([]);
  });

  it('says nothing for another key, or another deployment', async () => {
    await start(hosted());
    refused.add('sk-other');
    expect(serves(await start(hosted({ apiKey: 'sk-other' })), 'openai-compatible')).toBe(false);
    const azure = (deploymentName: string) => hosted({ type: 'azure', baseUrl: origin, deploymentName, apiVersion: '2025-01-01-preview' });
    await start(azure('one'));
    asked = [];
    await start(azure('two'));
    expect(asked.length).toBeGreaterThan(0);
  });

  it('is asked every time when it is a server on this network, which may have been stopped', async () => {
    await start(hosted({ local: undefined }));
    asked = [];
    await start(hosted({ local: undefined }));
    expect(asked.length).toBeGreaterThan(0);
  });
});

describe('what one message learns', () => {
  it('is not held up for the next by a request that never came back', async () => {
    hang = 2;
    void start(hosted()).catch(() => undefined);
    await vi.waitFor(() => expect(hang).toBe(0));
    expect(serves(await start(hosted()), 'openai-compatible')).toBe(true);
  });

  it('about one Azure deployment is not told of another on the same resource', async () => {
    const azure = (deploymentName: string) => hosted({ type: 'azure', baseUrl: origin, deploymentName, apiVersion: '2025-01-01-preview' });
    const refresh = (r: CascadeRouter) => (r as unknown as { discoverProviderModels(): Promise<void> }).discoverProviderModels();
    await refresh(await start(azure('one')));
    const next = await start(azure('two'));
    await refresh(next);
    expect(next.getAvailableModels().filter((m) => m.provider === 'azure').map((m) => m.id)).toEqual(['two']);
  });
});

describe('a provider that refused', () => {
  it('is asked again by the next message', async () => {
    refused.add(key);
    expect(serves(await start(hosted()), 'openai-compatible')).toBe(false);
    refused.clear();
    expect(serves(await start(hosted()), 'openai-compatible')).toBe(true);
  });

  it('after it had answered, is no longer taken at its word', async () => {
    const router = await start(hosted());
    refused.add(key);
    await expect(router.generate('T3', { messages: [{ role: 'user', content: 'hi' }] })).rejects.toThrow();
    asked = [];
    expect(serves(await start(hosted()), 'openai-compatible')).toBe(false);
    expect(asked.length).toBeGreaterThan(0);
  });
});
