import { describe, it, expect, vi, afterEach, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { GeminiProvider, geminiCallId, geminiFunctionName, toGeminiFunctionCalls } from './gemini.js';
import { ProviderUnreachableError } from './base.js';
import type { ModelInfo } from '../types.js';

const MODEL: ModelInfo = {
  id: 'gemini-2.5-flash',
  name: 'Gemini 2.5 Flash',
  provider: 'gemini',
  contextWindow: 1_000_000,
  isVisionCapable: true,
  inputCostPer1kTokens: 0,
  outputCostPer1kTokens: 0,
  maxOutputTokens: 8_000,
  supportsStreaming: true,
  isLocal: false,
  supportsToolUse: true,
};

// Builds a fake @google/genai streaming response as an async iterable of chunks.
function fakeStream(chunks: unknown[]) {
  return {
    async *[Symbol.asyncIterator]() {
      for (const c of chunks) yield c;
    },
  };
}

function providerWithStream(chunks: unknown[]): GeminiProvider {
  const p = new GeminiProvider({ type: 'gemini', apiKey: 'test' }, MODEL);
  // Replace the real client with a stub that returns our canned stream.
  (p as unknown as { client: unknown }).client = {
    models: { generateContentStream: vi.fn(async () => fakeStream(chunks)) },
  };
  return p;
}

describe('GeminiProvider — a signed call survives the whole round trip', () => {
  it('sends the signature back when replaying an assistant turn', async () => {
    // The end the user actually hits. A worker's second step replays the
    // assistant turn that asked for the tool, and the request is rejected
    // before any generation if the signature is not on it — so a correct
    // helper is worth nothing unless the message conversion reaches for it.
    const provider = new GeminiProvider({ type: 'gemini', apiKey: 'test' }, MODEL);
    const generateContentStream = vi.fn(async () => fakeStream([
      { candidates: [{ content: { parts: [{ text: 'done' }] }, finishReason: 'STOP' }] },
    ]));
    (provider as unknown as { client: unknown }).client = { models: { generateContentStream } };

    await provider.generateStream({
      messages: [
        { role: 'user', content: 'search for x' },
        {
          role: 'assistant',
          content: '',
          toolCalls: [{ id: 'web_search', name: 'web_search', input: { q: 'x' }, signature: 'CikBx7Ei0PQ==' }],
        },
        { role: 'tool', content: 'results', toolCallId: 'web_search' },
      ],
    }, () => {});

    const sent = generateContentStream.mock.calls[0]?.[0] as unknown as {
      contents: Array<{ role?: string; parts?: Array<{ functionCall?: unknown; thoughtSignature?: string }> }>;
    };
    const modelTurn = sent.contents.find((c) => c.role === 'model');
    const callPart = modelTurn?.parts?.find((part) => part.functionCall);

    expect(callPart?.thoughtSignature).toBe('CikBx7Ei0PQ==');
  });
});

describe('toGeminiFunctionCalls — replaying a signed call', () => {
  it('returns the signature as a sibling of functionCall, where it arrived', () => {
    // Capturing the signature is half the fix and the useless half: the model
    // rejects the follow-up unless the history hands it back, on the same part
    // as the call it signed.
    const [part] = toGeminiFunctionCalls([
      { id: 'web_search', name: 'web_search', input: { q: 'x' }, signature: 'CikBx7Ei0PQ==' },
    ]) as Array<{ functionCall?: unknown; thoughtSignature?: string }>;

    expect(part?.functionCall).toEqual({ name: 'web_search', args: { q: 'x' } });
    expect(part?.thoughtSignature).toBe('CikBx7Ei0PQ==');
  });

  it('emits no signature field at all for an unsigned call', () => {
    // On the KEYS again: an explicit `thoughtSignature: undefined` would be a
    // new field on every request a non-thinking model makes.
    const [part] = toGeminiFunctionCalls([
      { id: 'web_search', name: 'web_search', input: { q: 'x' } },
    ]) as Array<Record<string, unknown>>;

    expect(Object.keys(part ?? {})).toEqual(['functionCall']);
  });

  it('signs per call, so a mixed batch keeps each one\u2019s own', () => {
    // Gemini signs the part, not the turn, so two calls in one assistant turn
    // can differ — and pairing them wrongly is as fatal as dropping them.
    const parts = toGeminiFunctionCalls([
      { id: 'a', name: 'a', input: {}, signature: 'sig-a' },
      { id: 'b', name: 'b', input: {} },
      { id: 'c', name: 'c', input: {}, signature: 'sig-c' },
    ]) as Array<{ functionCall?: { name?: string }; thoughtSignature?: string }>;

    expect(parts.map((p) => p.functionCall?.name)).toEqual(['a', 'b', 'c']);
    expect(parts.map((p) => p.thoughtSignature)).toEqual(['sig-a', undefined, 'sig-c']);
  });
});

describe('GeminiProvider — part extraction', () => {
  it('keeps answer text, skips private "thought" parts, and captures functionCall', async () => {
    // A thinking-model response: a thought part, real answer text, and a tool call
    // in the same stream — the exact shape whose `chunk.text` getter warned and
    // could come back empty.
    const provider = providerWithStream([
      { candidates: [{ content: { parts: [{ thought: true, text: 'let me think...' }] } }] },
      { candidates: [{ content: { parts: [{ text: 'Hello, ' }, { text: 'world.' }] } }] },
      {
        candidates: [
          {
            content: { parts: [{ functionCall: { name: 'web_search', args: { q: 'x' } } }] },
            finishReason: 'STOP',
          },
        ],
        usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 3 },
      },
    ]);

    const streamed: string[] = [];
    const result = await provider.generateStream(
      { messages: [{ role: 'user', content: 'hi' }] },
      (c) => { if (c.text) streamed.push(c.text); },
    );

    // The answer text is preserved; the "thought" text is NOT folded in.
    expect(result.content).toBe('Hello, world.');
    expect(result.content).not.toContain('let me think');
    expect(streamed.join('')).toBe('Hello, world.');
    // The function call is surfaced as a tool call.
    expect(result.toolCalls).toHaveLength(1);
    expect(result.toolCalls?.[0]?.name).toBe('web_search');
    expect(result.finishReason).toBe('tool_use');
  });

  it('carries the thought signature off a signed function call', async () => {
    // Gemini's thinking models sign the part they ask a tool call on, and the
    // NEXT request must return that signature verbatim or it is rejected with
    // `400 … missing thought signature`. Capturing only {id,name,input} threw
    // it away at the first opportunity, which is why conversation worked and
    // anything needing a second tool step died.
    const provider = providerWithStream([
      {
        candidates: [
          {
            content: {
              parts: [{
                functionCall: { name: 'web_search', args: { q: 'x' } },
                thoughtSignature: 'CikBx7Ei0PQ==',
              }],
            },
            finishReason: 'STOP',
          },
        ],
      },
    ]);

    const result = await provider.generateStream({ messages: [{ role: 'user', content: 'hi' }] }, () => {});

    expect(result.toolCalls?.[0]?.signature).toBe('CikBx7Ei0PQ==');
  });

  it('leaves the signature unset when the model did not sign the call', async () => {
    // Asserted on the KEYS: a `signature: undefined` would survive `toEqual`
    // against an object without the key at all, and the difference is the
    // whole point — a non-thinking model's history has to stay exactly as it
    // was, with no empty field appearing on the wire.
    const provider = providerWithStream([
      {
        candidates: [
          {
            content: { parts: [{ functionCall: { name: 'web_search', args: { q: 'x' } } }] },
            finishReason: 'STOP',
          },
        ],
      },
    ]);

    const result = await provider.generateStream({ messages: [{ role: 'user', content: 'hi' }] }, () => {});

    expect(Object.keys(result.toolCalls?.[0] ?? {})).not.toContain('signature');
  });

  it('returns empty content (not a crash) when the model emits only a thought part', async () => {
    const provider = providerWithStream([
      { candidates: [{ content: { parts: [{ thought: true, text: 'thinking only' }] }, finishReason: 'STOP' }] },
    ]);
    const result = await provider.generateStream({ messages: [{ role: 'user', content: 'hi' }] }, () => {});
    expect(result.content).toBe('');
  });
});

describe('GeminiProvider — model listing filters out non-text models', () => {
  it('listModels drops TTS/embedding models the API returns', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        models: [
          { name: 'models/gemini-2.5-flash', displayName: 'Gemini 2.5 Flash', inputTokenLimit: 1000000, outputTokenLimit: 8192, supportedGenerationMethods: ['generateContent'] },
          { name: 'models/gemini-2.5-pro-preview-tts', displayName: 'Gemini 2.5 Pro TTS', inputTokenLimit: 8000, outputTokenLimit: 16000, supportedGenerationMethods: ['countTokens', 'generateContent'] },
          { name: 'models/text-embedding-004', displayName: 'Text Embedding 004', inputTokenLimit: 2048, outputTokenLimit: 1, supportedGenerationMethods: ['embedContent'] },
        ],
      }),
    })) as unknown as typeof fetch;
    vi.stubGlobal('fetch', fetchMock);

    const provider = new GeminiProvider({ type: 'gemini', apiKey: 'test' }, MODEL);
    const models = await provider.listModels();
    const ids = models.map((m) => m.id);
    expect(ids).toContain('gemini-2.5-flash');
    expect(ids).not.toContain('gemini-2.5-pro-preview-tts');
    expect(ids).not.toContain('text-embedding-004');
  });

  afterEach(() => vi.unstubAllGlobals());
});

describe('GeminiProvider — availability is about the KEY, not one model', () => {
  afterEach(() => vi.unstubAllGlobals());

  /** The catalogue's first Gemini entry, which is what the router probes with. */
  const CATALOGUE_SEED: ModelInfo = { ...MODEL, id: 'gemini-2.0-flash' };

  it('does not condemn the provider because one model id is unreachable', async () => {
    // The old probe called countTokens() against whichever model the router
    // seeded it with. A key that cannot reach THAT model — retired, not enabled
    // for the project, on another API version — failed, and since every later
    // step is gated on the verdict, the real model list was never fetched and
    // Gemini vanished from a working key.
    const countTokens = vi.fn(async () => { throw new Error('404 model not found'); });
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        models: [{
          name: 'models/gemini-2.5-flash',
          displayName: 'Gemini 2.5 Flash',
          inputTokenLimit: 1_000_000,
          outputTokenLimit: 8192,
          supportedGenerationMethods: ['generateContent'],
        }],
      }),
    })) as unknown as typeof fetch;
    vi.stubGlobal('fetch', fetchMock);

    const provider = new GeminiProvider({ type: 'gemini', apiKey: 'test' }, CATALOGUE_SEED);
    (provider as unknown as { client: { models: { countTokens: unknown } } })
      .client.models.countTokens = countTokens;

    await expect(provider.isAvailable()).resolves.toBe(true);
    expect(countTokens).not.toHaveBeenCalled();
  });

  it('sends the key in a header, never in the URL', async () => {
    // A query string carries into proxy logs, error reports and shell history,
    // and this one would carry the key with it.
    const fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({ models: [] }) })) as unknown as typeof fetch;
    vi.stubGlobal('fetch', fetchMock);

    const provider = new GeminiProvider({ type: 'gemini', apiKey: 'super-secret-key' }, MODEL);
    await provider.isAvailable();

    const [url, init] = (fetchMock as unknown as { mock: { calls: [string, RequestInit][] } }).mock.calls[0]!;
    expect(url).not.toContain('super-secret-key');
    expect((init.headers as Record<string, string>)['x-goog-api-key']).toBe('super-secret-key');
  });

  it('says which it was instead of three guesses, and nothing of what the API said', async () => {
    // "bad key, wrong endpoint/deployment, or unreachable" names three
    // different fixes and identifies none of them. The status does; the
    // message can quote the key.
    const fetchMock = vi.fn(async () => ({
      ok: false,
      status: 400,
      statusText: 'Bad Request',
      json: async () => ({ error: { message: 'API key not valid: AIzaQUOTED' } }),
    })) as unknown as typeof fetch;
    vi.stubGlobal('fetch', fetchMock);

    const provider = new GeminiProvider({ type: 'gemini', apiKey: 'bad' }, MODEL);
    const err = await provider.isAvailable().catch((e: Error) => e) as Error;
    expect(err.message).toMatch(/refused the API key/);
    expect(err.message).not.toContain('QUOTED');
  });

  it('still fails a key the API rejects', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: false,
      status: 403,
      statusText: 'Forbidden',
      json: async () => { throw new Error('no body'); },
    })) as unknown as typeof fetch;
    vi.stubGlobal('fetch', fetchMock);

    const provider = new GeminiProvider({ type: 'gemini', apiKey: 'bad' }, MODEL);
    await expect(provider.isAvailable()).rejects.toThrow(/HTTP 403/);
  });

  it.each([429, 500, 502, 503])('does not blame the key for HTTP %i', async (status) => {
    // A spent quota or a bad afternoon at Google says nothing about the
    // credential. Calling either "your key was rejected" sends the user to
    // regenerate something that was never the problem — the same misdirection
    // this change exists to remove, only stated more confidently.
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: false, status, statusText: 'Nope', json: async () => ({}),
    })) as unknown as typeof fetch);

    const provider = new GeminiProvider({ type: 'gemini', apiKey: 'fine' }, MODEL);
    const err = await provider.isAvailable().catch((e: Error) => e) as Error;
    expect(err).toBeInstanceOf(ProviderUnreachableError);
    expect(err.message).not.toMatch(/refused/);
    expect(err.message).toContain(String(status));
  });

  it('treats a network failure as unreachable, not as a bad key', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('ECONNRESET'); }) as unknown as typeof fetch);
    const provider = new GeminiProvider({ type: 'gemini', apiKey: 'fine' }, MODEL);
    const err = await provider.isAvailable().catch((e: Error) => e) as Error;
    expect(err).toBeInstanceOf(ProviderUnreachableError);
    expect(err.message).toMatch(/could not be reached/);
  });

  it.each([400, 401, 403])('does blame the key for HTTP %i', async (status) => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: false, status, statusText: 'Nope',
      json: async () => ({ error: { message: 'API key not valid' } }),
    })) as unknown as typeof fetch);

    const provider = new GeminiProvider({ type: 'gemini', apiKey: 'bad' }, MODEL);
    const err = await provider.isAvailable().catch((e: Error) => e) as Error;
    expect(err).not.toBeInstanceOf(ProviderUnreachableError);
    expect(err.message).toMatch(status === 403 ? /refused access/ : /refused the API key/);
  });

  it('says so plainly when no key is configured at all', async () => {
    const provider = new GeminiProvider({ type: 'gemini' }, MODEL);
    await expect(provider.isAvailable()).rejects.toThrow(/Google Gemini has no API key/);
  });
});

describe('a configured Gemini endpoint is actually used', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  // `baseUrl` was accepted by the schema, preserved across settings edits and
  // compared by `credentialEndpointIdentity` — while this provider ignored it,
  // so a proxy-issued key was sent to Google's public backend and the proxy's
  // catalogue was silently replaced by the public one. Asserting the REQUEST,
  // not the stored config, is the whole point: the config assertion passed
  // throughout.
  const listOk = () => new Response(JSON.stringify({ models: [] }), { status: 200 });

  it('sends model discovery to the configured host', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(listOk());
    const provider = new GeminiProvider(
      { type: 'gemini', apiKey: 'proxy-key', baseUrl: 'https://gemini-proxy.internal' },
      MODEL,
    );
    await provider.listModels();

    expect(spy).toHaveBeenCalledTimes(1);
    expect(String(spy.mock.calls[0]?.[0]))
      .toBe('https://gemini-proxy.internal/v1beta/models');
  });

  it('still reaches the public host when nothing is configured', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(listOk());
    await new GeminiProvider({ type: 'gemini', apiKey: 'k' }, MODEL).listModels();

    expect(String(spy.mock.calls[0]?.[0]))
      .toBe('https://generativelanguage.googleapis.com/v1beta/models');
  });

  it('does not double the version segment the client appends itself', async () => {
    // A user copying the URL out of Google's docs writes the versioned form.
    // The SDK adds `/v1beta` to whatever root it is given, so trusting the
    // configured string verbatim would generate against `/v1beta/v1beta`.
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(listOk());
    await new GeminiProvider(
      { type: 'gemini', apiKey: 'k', baseUrl: 'https://gemini-proxy.internal/v1beta' },
      MODEL,
    ).listModels();

    expect(String(spy.mock.calls[0]?.[0]))
      .toBe('https://gemini-proxy.internal/v1beta/models');
  });

  it('strips ONLY the segment this client appends, keeping other paths', async () => {
    // `/v1beta` is the client's; anything else that looks like a version is a
    // path the user chose, and proxy paths are scope-bearing in this release.
    // Stripping `/v2` would silently move generation to a different route AND
    // make endpoint identity call two different routes the same host — so a
    // key would survive an edit that relocated it.
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(listOk());
    await new GeminiProvider(
      { type: 'gemini', apiKey: 'k', baseUrl: 'https://gemini-proxy.internal/v2/' },
      MODEL,
    ).listModels();

    expect(String(spy.mock.calls[0]?.[0]))
      .toBe('https://gemini-proxy.internal/v2/v1beta/models');
  });

  it('hands the same root to the SDK client that discovery uses', async () => {
    // Generation goes through the SDK rather than `fetch`, so the two could
    // disagree without either test noticing — which is exactly what happened.
    const provider = new GeminiProvider(
      { type: 'gemini', apiKey: 'proxy-key', baseUrl: 'https://gemini-proxy.internal/v1beta' },
      MODEL,
    );
    const client = (provider as unknown as { client: { apiClient?: unknown } }).client;
    const options = (client as unknown as Record<string, unknown>);
    expect(JSON.stringify(options)).toContain('https://gemini-proxy.internal');
    expect(JSON.stringify(options)).not.toContain('v1beta/v1beta');
  });
});

describe('GeminiProvider — the key never follows a cross-origin redirect', () => {
  // A real server, not a mocked `fetch`. Replacing the global swallows redirect
  // following entirely, so a mock-based test of this passes whether the guard
  // is there or not — it asserted nothing. Same reason
  // `openai-compatible-redirect.test.ts` is its own file.
  //
  // `x-goog-api-key` is a CUSTOM header, so the fetch spec does not strip it
  // across origins the way it strips `Authorization`. Once `baseUrl` can name a
  // user-configured proxy, a 302 from that proxy would otherwise deliver the
  // key to a host that never issued it.
  let sink: http.Server;
  let redirector: http.Server;
  let sinkUrl = '';
  let redirectorBase = '';
  const sinkKeys: Array<string | undefined> = [];

  beforeAll(async () => {
    sink = http.createServer((req, res) => {
      sinkKeys.push(req.headers['x-goog-api-key'] as string | undefined);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ models: [{ name: 'models/sink-model' }] }));
    });
    await new Promise<void>((r) => sink.listen(0, '127.0.0.1', r));
    sinkUrl = `http://127.0.0.1:${(sink.address() as AddressInfo).port}`;

    redirector = http.createServer((_req, res) => {
      // Same path, different origin — the shape a compromised or misconfigured
      // gateway produces. The target is a CONSTANT rather than an echo of
      // `req.url`: reflecting a request path into `Location` is an open
      // redirect, which CodeQL flags whether or not the server is a fixture,
      // and the path here is known anyway.
      res.writeHead(302, { Location: `${sinkUrl}/v1beta/models` });
      res.end();
    });
    await new Promise<void>((r) => redirector.listen(0, '127.0.0.1', r));
    redirectorBase = `http://127.0.0.1:${(redirector.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise((r) => sink.close(r));
    await new Promise((r) => redirector.close(r));
  });

  it('does not deliver x-goog-api-key to the redirect target', async () => {
    sinkKeys.length = 0;
    const provider = new GeminiProvider(
      { type: 'gemini', apiKey: 'proxy-issued-key', baseUrl: redirectorBase },
      MODEL,
    );

    // Whatever it returns, the one thing that must not happen is the key
    // arriving at the other origin.
    await provider.listModels().catch(() => undefined);

    expect(sinkKeys).toEqual([]);
  });

  it('still follows a same-origin redirect, which endpoints legitimately use', async () => {
    // Canonicalising a path is normal; the guard is about the ORIGIN, not about
    // refusing redirects wholesale.
    const hops: string[] = [];
    const server = http.createServer((req, res) => {
      hops.push(req.url ?? '');
      if (hops.length === 1) {
        // Constant target, for the same reason as above.
        res.writeHead(308, { Location: '/v1beta/models/' });
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ models: [{ name: 'models/gemini-2.5-flash' }] }));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    try {
      await new GeminiProvider({ type: 'gemini', apiKey: 'k', baseUrl: base }, MODEL).listModels();
      expect(hops).toEqual(['/v1beta/models', '/v1beta/models/']);
    } finally {
      await new Promise((r) => server.close(r));
    }
  });
});

describe('GeminiProvider — generation against a configured endpoint', () => {
  // The SDK is bypassed here on purpose: `GoogleGenAI` takes no custom fetch
  // and sets no redirect policy, so it cannot be stopped from replaying
  // `x-goog-api-key` on whatever a configured proxy redirects to. These tests
  // run against real servers, since a mocked global fetch never follows a
  // redirect and so cannot tell a guarded transport from an unguarded one.
  const sse = (frames: unknown[]): string =>
    frames.map((f) => `data: ${JSON.stringify(f)}\n\n`).join('');

  const textFrame = (text: string) => ({ candidates: [{ content: { parts: [{ text }] } }] });

  it('streams text, tool calls and usage the same way the SDK path does', async () => {
    const seen: Array<Record<string, unknown>> = [];
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        seen.push({ url: req.url, key: req.headers['x-goog-api-key'], body: JSON.parse(body || '{}') });
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.end(sse([
          textFrame('Hel'),
          textFrame('lo'),
          { candidates: [{ content: { parts: [{ functionCall: { name: 'read_file', args: { path: 'a.ts' } } }] } }] },
          { candidates: [{ finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 11, candidatesTokenCount: 4 } },
        ]));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    try {
      const chunks: string[] = [];
      const result = await new GeminiProvider({ type: 'gemini', apiKey: 'proxy-key', baseUrl: base }, MODEL)
        .generateStream(
          { messages: [{ role: 'user', content: 'hi' }], systemPrompt: 'be brief' },
          (c) => { if (c.text) chunks.push(c.text); },
        );

      expect(chunks).toEqual(['Hel', 'lo']);
      expect(result.content).toBe('Hello');
      expect(result.toolCalls).toEqual([{ id: expect.stringMatching(/^gemini_[a-z0-9_]+$/), name: 'read_file', input: { path: 'a.ts' } }]);
      expect(result.finishReason).toBe('tool_use');
      expect(result.usage.inputTokens).toBe(11);
      expect(result.usage.outputTokens).toBe(4);

      // Addressed at the configured host, on the route the client would build.
      expect(seen[0]?.['url']).toBe('/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse');
      expect(seen[0]?.['key']).toBe('proxy-key');
      // The system prompt reaches REST in the object form it requires — sent as
      // a bare string it is silently dropped by the API.
      expect((seen[0]?.['body'] as Record<string, unknown>)['systemInstruction'])
        .toEqual({ parts: [{ text: 'be brief' }] });
    } finally {
      await new Promise((r) => server.close(r));
    }
  });

  it('never replays the key on a cross-origin redirect while GENERATING', async () => {
    // The gap this transport exists to close.
    const sinkKeys: Array<string | undefined> = [];
    const sink = http.createServer((req, res) => {
      sinkKeys.push(req.headers['x-goog-api-key'] as string | undefined);
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end(sse([textFrame('leaked')]));
    });
    await new Promise<void>((r) => sink.listen(0, '127.0.0.1', r));
    const sinkUrl = `http://127.0.0.1:${(sink.address() as AddressInfo).port}`;

    const redirector = http.createServer((_req, res) => {
      res.writeHead(307, { Location: `${sinkUrl}/v1beta/models/x:streamGenerateContent?alt=sse` });
      res.end();
    });
    await new Promise<void>((r) => redirector.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${(redirector.address() as AddressInfo).port}`;

    try {
      await new GeminiProvider({ type: 'gemini', apiKey: 'proxy-issued-key', baseUrl: base }, MODEL)
        .generateStream({ messages: [{ role: 'user', content: 'hi' }] }, () => {})
        .catch(() => undefined);

      expect(sinkKeys).toEqual([]);
    } finally {
      await new Promise((r) => sink.close(r));
      await new Promise((r) => redirector.close(r));
    }
  });

  it('reports an endpoint that rejects the request instead of returning empty content', async () => {
    const server = http.createServer((_req, res) => {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'proxy denied' } }));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    try {
      await expect(
        new GeminiProvider({ type: 'gemini', apiKey: 'k', baseUrl: base }, MODEL)
          .generateStream({ messages: [{ role: 'user', content: 'hi' }] }, () => {}),
      ).rejects.toThrow(/403/);
    } finally {
      await new Promise((r) => server.close(r));
    }
  });
});

describe('GeminiProvider — countTokens is on the same guarded transport', () => {
  // The third route carrying the key, and the one left on the SDK when
  // discovery and generation moved off it. `GoogleGenAI` takes no redirect
  // policy, so a proxy redirecting THIS route cross-origin replayed
  // `x-goog-api-key` just as the other two would have.
  it('counts against the configured host without following it elsewhere', async () => {
    const sinkKeys: Array<string | undefined> = [];
    const sink = http.createServer((req, res) => {
      sinkKeys.push(req.headers['x-goog-api-key'] as string | undefined);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ totalTokens: 999 }));
    });
    await new Promise<void>((r) => sink.listen(0, '127.0.0.1', r));
    const sinkUrl = `http://127.0.0.1:${(sink.address() as AddressInfo).port}`;

    const redirector = http.createServer((_req, res) => {
      res.writeHead(307, { Location: `${sinkUrl}/v1beta/models/x:countTokens` });
      res.end();
    });
    await new Promise<void>((r) => redirector.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${(redirector.address() as AddressInfo).port}`;

    try {
      const n = await new GeminiProvider({ type: 'gemini', apiKey: 'proxy-key', baseUrl: base }, MODEL)
        .countTokens('hello there');

      expect(sinkKeys).toEqual([]);
      // Falls back to the estimate rather than failing the run — a token count
      // is never worth aborting over.
      expect(n).toBe(Math.ceil('hello there'.length / 4));
    } finally {
      await new Promise((r) => sink.close(r));
      await new Promise((r) => redirector.close(r));
    }
  });

  it('uses the count the configured endpoint returns', async () => {
    const seen: string[] = [];
    const server = http.createServer((req, res) => {
      seen.push(req.url ?? '');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ totalTokens: 42 }));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    try {
      const n = await new GeminiProvider({ type: 'gemini', apiKey: 'k', baseUrl: base }, MODEL)
        .countTokens('hello');
      expect(n).toBe(42);
      expect(seen).toEqual(['/v1beta/models/gemini-2.5-flash:countTokens']);
    } finally {
      await new Promise((r) => server.close(r));
    }
  });
});

describe('Gemini call ids', () => {
  it('two calls to the same tool get different ids', () => {
    expect(geminiCallId()).not.toBe(geminiCallId());
  });

  it('an id is one every provider accepts, so a run can fail over to Anthropic', () => {
    // Anthropic refuses a tool_use id outside [a-zA-Z0-9_-].
    for (let i = 0; i < 50; i++) expect(geminiCallId()).toMatch(/^[a-zA-Z0-9_-]+$/);
  });

  it('a result is sent under the name of the call it answers', () => {
    const names = new Map([['gemini_x_1', 'shell'], ['toolu_01AbC', 'file_read']]);
    expect(geminiFunctionName('gemini_x_1', names)).toBe('shell');
    // A call another provider made, before the run failed over to Gemini.
    expect(geminiFunctionName('toolu_01AbC', names)).toBe('file_read');
    // A session saved when the id was the bare name.
    expect(geminiFunctionName('web_search', names)).toBe('web_search');
    expect(geminiFunctionName(undefined, names)).toBeUndefined();
  });

  it('two results for two calls to one tool each go back under its name', async () => {
    const provider = new GeminiProvider({ type: 'gemini', apiKey: 'test' }, MODEL);
    const generateContentStream = vi.fn(async () => fakeStream([
      { candidates: [{ content: { parts: [{ text: 'done' }] }, finishReason: 'STOP' }] },
    ]));
    (provider as unknown as { client: unknown }).client = { models: { generateContentStream } };
    const a = geminiCallId();
    const b = geminiCallId();
    await provider.generateStream({
      messages: [
        { role: 'user', content: 'count words' },
        { role: 'assistant', content: '', toolCalls: [{ id: a, name: 'shell', input: { command: 'wc -w a.md' } }] },
        { role: 'tool', content: '12 a.md', toolCallId: a },
        { role: 'assistant', content: '', toolCalls: [{ id: b, name: 'shell', input: { command: 'dir a.pdf' } }] },
        { role: 'tool', content: 'a.pdf', toolCallId: b },
      ],
    }, () => {});
    const sent = generateContentStream.mock.calls[0]?.[0] as unknown as {
      contents: Array<{ role?: string; parts?: Array<{ functionResponse?: { name: string } }> }>;
    };
    const names = sent.contents.flatMap((c) => c.parts ?? []).filter((p) => p.functionResponse).map((p) => p.functionResponse!.name);
    expect(names).toEqual(['shell', 'shell']);
  });
});
