// A person who mistypes their key was told "No model available for tier T2".
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Cascade } from '../cascade.js';
import type { CascadeConfig, ProviderConfig } from '../../types.js';

let server: http.Server;
/** Whether the account has any credit left, for a provider that takes the key. */
let credit = true;
function serve(req: http.IncomingMessage, res: http.ServerResponse): void {
  if (req.url?.includes('/models')) { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"data":[{"id":"gpt-6-luna"}]}'); return; }
  if (!credit) { res.writeHead(429, { 'Content-Type': 'application/json', 'x-should-retry': 'false' }); res.end('{"error":{"message":"You exceeded your current quota, please check your plan and billing details.","code":"insufficient_quota","type":"insufficient_quota"}}'); return; }
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  res.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { role: 'assistant', content: 'Paris.' }, finish_reason: 'stop' }] })}\n\n`);
  res.end('data: [DONE]\n\n');
}
let origin: string;
let status = 401;
let message = '';
let code = 'invalid_api_key';
beforeAll(async () => {
  server = http.createServer((req, res) => {
    req.resume();
    if (status === 200) return serve(req, res);
    res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: { message, code, status: code } }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }));
let logged: string[] = [];
beforeEach(() => { status = 401; code = 'invalid_api_key'; message = 'Incorrect API key provided: sk-ab****wxyz.'; logged = []; vi.spyOn(console, 'warn').mockImplementation((...a: unknown[]) => { logged.push(a.map(String).join(' ')); }); });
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

  // A gateway may echo what it was sent, with any status, and an address may carry a password.
  it.each([
    ['refuses access', 403, 'OpenAI refused access (HTTP 403). The key may not be allowed to use this, or your region may not be supported. Check it in Settings > Providers.'],
    ['is not at that address', 404, 'OpenAI answered with an error (HTTP 404). Check it in Settings > Providers.'],
    ['is down', 500, 'OpenAI is having problems of its own (HTTP 500). Try again in a minute.'],
  ])('says what it means when the provider %s, and nothing of what the provider said', async (_what, code, want) => {
    status = code; message = 'Bad header: Bearer sk-live-SENSITIVE';
    const err = await run([{ type: 'openai', apiKey: 'sk-x', baseUrl: `${origin}/v1` }]).catch((e: Error) => e) as Error;
    expect(err.message).toBe(want);
    const gateway = await run([{ type: 'openai-compatible', label: 'Gateway', apiKey: 'sk-x', baseUrl: `${origin}/v1`, local: false }]).catch((e: Error) => e) as Error;
    expect(gateway.message).toBe(want.replace('OpenAI', 'Gateway'));
    expect(logged.length).toBeGreaterThan(0);
    expect(logged.join('\n')).not.toContain('SENSITIVE');
  });

  it('holds for Gemini too, which answers a wrong key with a 400', async () => {
    status = 400; message = 'API key not valid: AIzaSENSITIVE';
    const gemini = (more: Partial<ProviderConfig> = {}) => run([{ type: 'gemini', apiKey: 'AIzaSENSITIVE', baseUrl: origin, ...more }]).catch((e: Error) => e) as Promise<Error>;
    expect((await gemini()).message).toBe('Google Gemini refused the API key. Check in Settings > Providers that it was copied in full and is still active.');
    status = 403;
    expect((await gemini()).message).toMatch(/^Google Gemini refused access \(HTTP 403\)/);
    // A country it does not serve is a 400 too, and no reason to doubt the key.
    status = 400; code = 'FAILED_PRECONDITION';
    expect((await gemini()).message).toBe('Google Gemini refused access. The key may not be allowed to use this, or your region may not be supported. Check it in Settings > Providers.');
    expect((await gemini({ apiKey: undefined })).message).toBe('Google Gemini has no API key. Add it in Settings > Providers.');
    expect(logged.join('\n')).not.toContain('SENSITIVE');
  });

  it('says one that is not there could not be reached, and where it looked, without what else the address holds', async () => {
    const err = await run([{ type: 'openai-compatible', label: 'My server', baseUrl: 'http://me:SENSITIVE@127.0.0.1:9/v1?key=SENSITIVE' }]).catch((e: Error) => e) as Error;
    expect(err.message).toBe('My server could not be reached at 127.0.0.1:9. Check it in Settings > Providers.');
    expect(logged.join('\n')).not.toContain('SENSITIVE');
  });

  it('calls the place keys are set what the app it runs in calls it', async () => {
    const host = (providers: ProviderConfig[]) => new Cascade({
      version: '1.0', defaultIdentityId: 'default', providers, keysPlace: 'Settings > API keys', models: {}, tools: { shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false },
      telemetry: { enabled: false }, memory: {}, workspace: {},
    } as unknown as CascadeConfig, process.cwd()).run({ prompt: 'What is the capital of France?' });
    await expect(host([{ type: 'openai', apiKey: 'sk-x', baseUrl: `${origin}/v1` }])).rejects.toThrow('Check in Settings > API keys that');
    await expect(host([{ type: 'ollama' }])).rejects.toThrow('Add an API key in Settings > API keys');
  });

  it('is not said of one whose credit ran out in an earlier run of the session', async () => {
    status = 200;
    const cascade = new Cascade({
      version: '1.0', defaultIdentityId: 'default', providers: [{ type: 'openai', apiKey: 'sk-topped-up', baseUrl: `${origin}/v1` }, { type: 'ollama' }], models: {}, tools: { shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false },
      telemetry: { enabled: false }, memory: {}, workspace: {},
    } as unknown as CascadeConfig, process.cwd());
    const ask = () => cascade.run({ prompt: 'What is the capital of France?' }).then((r) => r.output, (e: Error) => e.message);
    credit = false;
    expect(await ask()).toMatch(/quota/i);
    credit = true;
    expect(await ask()).toBe('Paris.');
  });

  it('is asked again at the next message, as one that was down may be back', async () => {
    status = 503;
    const cascade = new Cascade({
      version: '1.0', defaultIdentityId: 'default', providers: [{ type: 'openai', apiKey: 'sk-back-again', baseUrl: `${origin}/v1` }], models: {}, tools: { shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false },
      telemetry: { enabled: false }, memory: {}, workspace: {},
    } as unknown as CascadeConfig, process.cwd());
    const ask = () => cascade.run({ prompt: 'What is the capital of France?' }).then((r) => r.output, (e: Error) => e.message);
    expect(await ask()).toMatch(/^OpenAI is having problems/);
    status = 200; credit = true;
    expect(await ask()).toBe('Paris.');
  });

  it('names each when there are several', async () => {
    const err = await run([{ type: 'openai', apiKey: 'sk-x', baseUrl: `${origin}/v1` }, { type: 'openai-compatible', label: 'My server', baseUrl: 'http://127.0.0.1:9/v1' }]).catch((e: Error) => e);
    expect((err as Error).message).toMatch(/OpenAI refused the API key.*My server could not be reached/s);
  });
});
