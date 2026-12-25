// A person who mistypes their key was told "No model available for tier T2".
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Cascade } from '../cascade.js';
import type { CascadeConfig, ProviderConfig } from '../../types.js';

let server: http.Server;
let origin: string;
let status = 401;
let message = '';
beforeAll(async () => {
  server = http.createServer((req, res) => { req.resume(); res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: { message, code: 'invalid_api_key' } })); });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }));
let logged: string[] = [];
beforeEach(() => { status = 401; message = 'Incorrect API key provided: sk-ab****wxyz.'; logged = []; vi.spyOn(console, 'warn').mockImplementation((...a: unknown[]) => { logged.push(a.map(String).join(' ')); }); });
afterEach(() => vi.restoreAllMocks());

const run = (providers: ProviderConfig[], prompt = 'Write a short email to my landlord about a broken heater.') => new Cascade({
  version: '1.0', defaultIdentityId: 'default', providers, models: {}, tools: { shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false },
  telemetry: { enabled: false }, memory: {}, workspace: {},
} as unknown as CascadeConfig, process.cwd()).run({ prompt });

describe('a run whose only provider refuses the key', () => {
  it.each([
    ['OpenAI', () => ({ type: 'openai', apiKey: 'sk-abcdwxyz', baseUrl: `${origin}/v1` })],
    ['Groq', () => ({ type: 'openai-compatible', label: 'Groq', apiKey: 'gsk_x', baseUrl: `${origin}/v1`, local: false })],
  ])('does not start, and says so in words the person can act on: %s', async (name, cfg) => {
    const err = await run([cfg() as ProviderConfig]).then(() => undefined, (e: Error & { code?: string }) => e);
    expect(err?.message).toBe(`${name} refused the API key. Check in Settings > Providers that it was copied in full and is still active.`);
    expect(err?.code).toBe('NO_USABLE_PROVIDER');
    // Nor does the log keep the part of the key the provider quotes back.
    expect(logged.join('\n')).not.toContain('wxyz');
  });

  it('says it for a short question too, which goes straight to one model', async () => {
    await expect(run([{ type: 'openai', apiKey: 'sk-abcdwxyz', baseUrl: `${origin}/v1` }], 'What is the capital of France?')).rejects.toThrow('OpenAI refused the API key.');
  });

  it('gives the provider\'s own reason when it is not the key', async () => {
    status = 403; message = 'Country, region, or territory not supported';
    await expect(run([{ type: 'openai', apiKey: 'sk-x', baseUrl: `${origin}/v1` }])).rejects.toThrow('OpenAI refused access: Country, region, or territory not supported');
  });

  it('says one that is not there could not be reached', async () => {
    await expect(run([{ type: 'openai-compatible', label: 'My server', baseUrl: 'http://127.0.0.1:9/v1' }])).rejects.toThrow(/^My server could not be reached/);
  });

  it('names each when there are several', async () => {
    const err = await run([{ type: 'openai', apiKey: 'sk-x', baseUrl: `${origin}/v1` }, { type: 'openai-compatible', label: 'My server', baseUrl: 'http://127.0.0.1:9/v1' }]).catch((e: Error) => e);
    expect((err as Error).message).toMatch(/OpenAI refused the API key.*My server could not be reached/s);
  });
});
