import { createHash } from 'node:crypto';
import http from 'node:http';
import { describe, expect, it, vi } from 'vitest';
import { beginOpenRouterSignIn, openRouterAccount, openRouterAccountLines, openRouterKeyFor, readOpenRouterAccount, signInToOpenRouterHere } from './index.js';

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
/** Visits an address as a browser does, by the name in it. */
const visit = (url: string, host?: string): Promise<{ status: number; text: string }> => new Promise((resolve, reject) => {
  const { port, pathname, search } = new URL(url);
  http.get({ host: '127.0.0.1', port, path: pathname + search, headers: { host: host ?? `localhost:${port}` } }, (res) => {
    let text = ''; res.on('data', (d: Buffer) => { text += d.toString(); }).on('end', () => resolve({ status: res.statusCode ?? 0, text }));
  }).on('error', reject);
});

describe('signing in to OpenRouter', () => {
  it('sends the person to OpenRouter with a challenge, and keeps the verifier back', async () => {
    const { url, verifier, state } = await beginOpenRouterSignIn('https://cascade.example/app');
    const at = new URL(url);
    expect(at.origin + at.pathname).toBe('https://openrouter.ai/auth');
    expect(Object.fromEntries(at.searchParams)).toEqual({
      code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', key_label: 'Cascade',
      callback_url: 'https://cascade.example/app', state,
    });
    expect(url).not.toContain(verifier);
    expect((await beginOpenRouterSignIn()).verifier).not.toBe(verifier);
  });

  it('asks for a code to copy where there is no address to come back to', async () => {
    const { searchParams } = new URL((await beginOpenRouterSignIn()).url);
    expect(searchParams.has('callback_url')).toBe(false);
    expect(searchParams.has('state')).toBe(false);
  });

  it('exchanges the code and its verifier for a key', async () => {
    const ask = vi.fn(async () => json({ key: 'sk-or-v1-mine' }));
    expect(await openRouterKeyFor(' abc\n', 'the-verifier', undefined, ask)).toBe('sk-or-v1-mine');
    const [url, init] = ask.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://openrouter.ai/api/v1/auth/keys');
    expect(JSON.parse(String(init.body))).toEqual({ code: 'abc', code_verifier: 'the-verifier', code_challenge_method: 'S256' });
  });

  it('waits half a minute for the exchange and no longer, also where it can be stopped', async () => {
    const limit = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(limit.signal);
    const silent = ((_url: string, init: RequestInit) => new Promise((_done, fail) => { init.signal!.addEventListener('abort', () => fail(init.signal!.reason as Error)); })) as unknown as typeof fetch;
    const waiting = openRouterKeyFor('abc', 'v', new AbortController().signal, silent);
    expect(timeout).toHaveBeenCalledWith(30_000);
    limit.abort(new Error('timeout'));
    await expect(waiting).rejects.toThrow('could not be reached');
    timeout.mockRestore();
    const stop = new AbortController();
    const stopped = openRouterKeyFor('abc', 'v', stop.signal, silent);
    stop.abort();
    await expect(stopped).rejects.toThrow('aborted');
  });

  it.each([
    [async () => json({ error: { message: 'Invalid code' } }, 403), /did not take the code.*ten minutes/],
    [async () => json({}, 502), /HTTP 502/],
    [async () => json({}), /sent no key/],
    [async () => { throw new TypeError('fetch failed'); }, /could not be reached/],
  ])('says what went wrong with the exchange (%#)', async (ask, words) => {
    await expect(openRouterKeyFor('abc', 'v', undefined, ask as typeof fetch)).rejects.toThrow(words);
  });

  it('comes back to this computer with the key, and to nobody else', async () => {
    const ask = vi.fn(async () => json({ key: 'sk-or-v1-mine' }));
    const { url, key } = await signInToOpenRouterHere(undefined, ask);
    const back = new URL(new URL(url).searchParams.get('callback_url')!);
    const state = new URL(url).searchParams.get('state')!;
    expect(back.hostname).toBe('localhost');
    // A page that guesses the port, another name for this computer, another path: none ends the wait.
    expect((await visit(`${back}?code=evil&state=guessed`)).status).toBe(400);
    expect((await visit(`${back}?code=evil`)).status).toBe(400);
    expect((await visit(`${back}?code=evil&state=${state}`, 'evil.example')).status).toBe(404);
    expect((await visit(`${back.origin}/other?code=evil&state=${state}`)).status).toBe(404);
    expect(ask).not.toHaveBeenCalled();
    expect((await visit(`${back}?code=good&state=${state}`)).text).toContain('OpenRouter is connected');
    expect(await key).toBe('sk-or-v1-mine');
    expect(JSON.parse(String((ask.mock.calls[0] as unknown as [string, RequestInit])[1].body)).code).toBe('good');
    await expect(visit(`${back}?code=again&state=${state}`)).rejects.toThrow();
  });

  it('ends when the person says no, and when it is stopped', async () => {
    const refused = await signInToOpenRouterHere();
    await visit(`${new URL(refused.url).searchParams.get('callback_url')}?error=access_denied`);
    await expect(refused.key).rejects.toThrow('not allowed');
    const stop = new AbortController();
    const stopped = await signInToOpenRouterHere(stop.signal);
    stop.abort();
    await expect(stopped.key).rejects.toThrow('Stopped.');
  });

  it('ends at once when it is stopped before the browser was opened, and leaves nothing listening', async () => {
    const made = vi.spyOn(http, 'createServer');
    const stop = new AbortController();
    const starting = signInToOpenRouterHere(stop.signal);
    stop.abort();
    await expect(starting).rejects.toThrow('aborted');
    const servers = made.mock.results.map((result) => result.value as http.Server);
    made.mockRestore();
    expect(servers.length).toBeGreaterThan(0);
    expect(servers.map((server) => server.listening)).not.toContain(true);
  });
});

describe('the account behind a key', () => {
  const body = { data: { is_free_tier: true, limit_remaining: null, free_model_daily_requests: { used: 53, limit: 50, remaining: -3 } } };

  it('says whether only free models answer, and what is left of the day', () => {
    const account = readOpenRouterAccount(body);
    expect(account).toEqual({ free: true, freeToday: { used: 53, limit: 50, remaining: 0 } });
    expect(openRouterAccountLines(account).join('\n')).toMatch(/free models only[\s\S]*0 of 50 requests left/);
  });

  it('takes an answer without those fields', () => {
    expect(readOpenRouterAccount({ data: { is_free_tier: false, limit_remaining: 4.5 } })).toEqual({ free: false, keyLimitLeft: 4.5 });
    expect(readOpenRouterAccount(null)).toEqual({ free: false });
  });

  it('knows a key that OpenRouter does not take', async () => {
    expect(await openRouterAccount('sk-or-old', async () => json({}, 401))).toBeNull();
    expect(await openRouterAccount('sk-or-new', async () => json(body))).toMatchObject({ free: true });
  });
});

it('goes through the proxy that Cascade was given', async () => {
  const { setProxySettings } = await import('../../utils/proxy.js');
  const asked: string[] = [];
  const proxy = http.createServer().on('connect', (req, socket) => { asked.push(req.url!); socket.end('HTTP/1.1 503 Busy\r\n\r\n'); });
  await new Promise<void>((ready) => { proxy.listen(0, '127.0.0.1', ready); });
  setProxySettings({ url: `http://127.0.0.1:${(proxy.address() as { port: number }).port}` });
  try {
    await expect(openRouterKeyFor('abc', 'v')).rejects.toThrow('could not be reached');
    await openRouterAccount('sk-or').catch(() => undefined);
    expect(asked).toEqual(['openrouter.ai:443', 'openrouter.ai:443']);
  } finally { setProxySettings(undefined); proxy.close(); }
});
