import { heldCostUsd, holdCost } from './entitlements.js';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createApp } from './app.js';
import { CloudStore } from './db.js';
import { SESSION_COOKIE_NAME, createNativeAccessToken, createSessionToken } from './auth/session.js';
import { hashAppKey, newAppKey } from './app-access.js';
import type { CloudEnv } from './env.js';
import {
  CASCADE_MODELS, runControlsForModel, isCascadeModel, parseCompletionRequest, findUnsupportedParam,
  providersFromEnv, providerPolicy, describeProviderPolicy, usageBlock, streamChunk,
  usageChunk, errorFrame, HttpRunSink, runSettings,
} from './openai-compat.js';
import { reconcileStream } from '#cascade-ai';
import { parseChatRunPayload, runChatTurn, type ChatRunResult } from './runs.js';

// Every Cascade the run pipeline builds, captured so a test can inspect what
// the pipeline attached to it. The fake also records the listener count for
// each gate AT THE MOMENT `run()` starts — which is exactly when the SDK would
// consult `listenerCount(...)` to decide whether anyone is there to ask.
const h = vi.hoisted(() => ({
  made: [] as Array<{ gateListenersAtRun: Record<string, number> }>,
  /** Runs holding each workspace's state folder, by `useProjectStateDir`. */
  held: new Map<string, number>(),
  /** Make the next run fail as it sets up, before its own cleanup is in place. */
  failSetup: false,
  /** All of each run's config. */
  configs: [] as Array<Record<string, any>>,
  /** The provider list each run was built with. */
  providers: [] as Array<Array<{ type: string; apiKey?: string }>>,
  /** The prompt each run was given, and the MCP servers its config attached. */
  prompts: [] as string[],
  /** Whether each run was told that the user has a project open. */
  open: [] as boolean[],
  mcp: [] as unknown[],
  /** What the next run looks up in the project it was given: tool and input, one after the other. */
  looks: [] as Array<[string, Record<string, unknown>]>,
  /** Replies the next run writes its answer in. */
  replies: [] as Array<{ begins: 'marked' | 'unmarked'; pieces: string[] }>,
  /** While this is pending, the calls of a run that has answered are still going. */
  settles: undefined as Promise<void> | undefined,
  /** Lets a run go on that was asked to be SLOW. */
  go: () => {},
}));

vi.mock('#cascade-ai', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { EventEmitter } = await import('node:events');
  const GATE_EVENTS = [
    'escalation:decision-required', 'escalation:timeout', 'context:approval-required',
    'context:compacted', 'plan:approval-required', 'stream:token', 'tier:status', 'log',
    // `ask_user`'s gate belongs here for the same reason as the rest: a
    // listener on a path where nobody can answer makes the SDK park the run for
    // the full two minutes, when it would return `no-listener` for free.
    'clarification:required', 'clarification:closed',
  ];

  class FakeCascade extends EventEmitter {
    remote: any[] = [];
    addRemoteTools(tools: any[]) { this.remote = tools; }
    setRemoteWorkspaceMedia() {}
    gateListenersAtRun: Record<string, number> = {};
    setMediaSink(): void { /* unused here */ }
    setFeedbackSource(): void { /* unused here */ }
    resolvePlanApproval(): void { /* unused here */ }
    resolveContextApproval(): void { /* unused here */ }
    resolveEscalation(): void { /* unused here */ }
    resolveClarification(): void { /* unused here */ }
    enableClarification(): void { /* the real one registers ask_user */ }
    getDecisionLog(): unknown[] { return []; }
    getRouter() {
      return {
        whenRunSettled: async () => { await h.settles; return true; },
        getStats: () => ({ costByTier: { T3: 0.001 }, tokensByTier: { T3: 5 }, totalCostUsd: 0.001, totalTokens: 5 }),
        getDelegationSavings: () => ({ savedUsd: 0.02, savedPct: 40 }),
        generate: async () => ({ content: '' }),
      };
    }
    async close(): Promise<void> { /* nothing to tear down */ }
    async run(options: { routingPrompt?: string; prompt?: string }): Promise<unknown> {
      h.prompts.push(String(options?.prompt ?? ''));
      h.open.push(options?.projectOpen === true);
      for (const ev of GATE_EVENTS) this.gateListenersAtRun[ev] = this.listenerCount(ev);
      // A prompt-driven escape hatch for the one case that cannot be produced
      // by a well-behaved run: presenter tokens that are NOT a prefix of the
      // answer the run then returns.
      if (options?.routingPrompt?.includes('SLOW')) await new Promise<void>((go) => { h.go = go; });
      if (options?.routingPrompt?.includes('DIVERGE')) {
        this.emit('stream:token', { tierId: 'T3', text: 'Hello there', primary: true });
        return {
          output: 'Hello world.',
          sessionId: '', taskId: '', t2Results: [], durationMs: 12,
          usage: { inputTokens: 11, outputTokens: 3, totalTokens: 14, estimatedCostUsd: 0.001 },
        };
      }
      const cut = /COMPACT-(\w+)/.exec(options?.routingPrompt ?? '')?.[1];
      if (cut) {
        this.emit('context:compacted', { kind: 'history', foldedTurns: 3 });
        if (cut !== 'history') this.emit('context:compacted', { kind: 'input', chunks: 9, calls: 9, truncated: cut === 'part' });
      }
      if (options?.routingPrompt?.includes('MODEL-GONE')) throw new Error('Configured model "openai:gone" for T1 cannot be used: provider \'openai\' is not available or unreachable. Check that the provider is running and accessible.');
      if (h.looks.length) {
        const found: string[] = [];
        for (const [name, input] of h.looks.splice(0)) {
          const tool = this.remote.find((t) => t.name === name);
          found.push(tool ? await tool.execute(input, {}).catch((e: Error) => `FAILED: ${e.message}`) : `NO ${name}`);
        }
        return {
          output: found.join(' | '), sessionId: '', taskId: '', t2Results: [], durationMs: 12,
          usage: { inputTokens: 11, outputTokens: 3, totalTokens: 14, estimatedCostUsd: 0.001 },
        };
      }
      // An answer in several replies: each is the pieces it comes in, and how it begins.
      if (h.replies.length) {
        const replies = h.replies.splice(0);
        for (const { begins, pieces } of replies) {
          pieces.forEach((text, i) => this.emit('stream:token', { tierId: 'T3', text, primary: true, ...(i ? {} : { begins }) }));
        }
        return {
          output: replies.at(-1)!.pieces.join(''),
          sessionId: '', taskId: '', t2Results: [], durationMs: 12,
          usage: { inputTokens: 11, outputTokens: 3, totalTokens: 14, estimatedCostUsd: 0.001 },
        };
      }
      this.emit('tier:status', { tierId: 'root', role: 'T1', status: 'ACTIVE', model: 'demo:model' });
      if (options?.routingPrompt?.includes('ACTIVITY')) {
        this.emit('tier:status', { tierId: 'root', role: 'T1', status: 'ACTIVE',
          currentAction: 'Analyzing task and planning execution', label: 'hidden label', output: 'hidden draft' });
        this.emit('tier:status', { tierId: 'child', role: 'T3', parentId: 'root', status: 'ACTIVE',
          model: 'provider:model', currentAction: 'Using tool: hidden command' });
        this.emit('tier:thinking', { tierId: 'child', role: 'T3', text: 'hidden reasoning', done: false });
        this.emit('tier:thinking', { tierId: 'child', role: 'T3', text: 'hidden contents', done: false,
          summaryDelta: 'Checking boundaries.', call: 1 });
        this.emit('tier:thinking', { tierId: 'child', role: 'T3', text: 'hidden accumulated thoughts', done: true });
        this.emit('tier:status', { tierId: 'child', role: 'T3', status: 'COMPLETED' });
        for (const text of ['<th', 'ink>hidden', ' analysis</thin', 'k>\n\n']) {
          this.emit('stream:token', { tierId: 'root', text, primary: true });
        }
      }
      // Two presenter tokens plus one background-worker token: the background
      // one must NOT reach the caller's delta stream.
      this.emit('stream:token', { tierId: 'T3', text: 'Hello ', primary: true });
      this.emit('stream:token', { tierId: 'T3_bg', text: '[worker noise]', primary: false });
      this.emit('stream:token', { tierId: 'T3', text: 'world.', primary: true });
      return {
        output: 'Hello world.',
        sessionId: '', taskId: '', t2Results: [], durationMs: 12,
        usage: { inputTokens: 11, outputTokens: 3, totalTokens: 14, estimatedCostUsd: 0.001 },
      };
    }
  }

  return {
    ...actual,
    useProjectStateDir: (workspace: string, dir: string) => {
      const release = (actual['useProjectStateDir'] as (w: string, d: string) => () => void)(workspace, dir);
      h.held.set(workspace, (h.held.get(workspace) ?? 0) + 1);
      // Counted once, as the real one counts: calling it again is allowed.
      let released = false;
      return () => {
        if (!released) h.held.set(workspace, (h.held.get(workspace) ?? 0) - 1);
        released = true;
        release();
      };
    },
    createCascade: (config: { providers?: Array<{ type: string; apiKey?: string }>; tools?: { mcpServers?: unknown[] } }) => {
      h.configs.push(config as Record<string, any>);
      h.providers.push(config?.providers ?? []);
      h.mcp.push(config?.tools?.mcpServers ?? []);
      if (h.failSetup) {
        h.failSetup = false;
        throw new Error('could not start');
      }
      const c = new FakeCascade();
      h.made.push(c);
      return c;
    },
  };
});

// ── Pure units ────────────────────────────────

describe('model → routing mode', () => {
  it('maps each served name onto run controls, and nothing else', () => {
    expect(runControlsForModel('cascade')).toEqual({ routingMode: 'auto' });
    expect(runControlsForModel('cascade-fast')).toEqual({ fastAnswer: true });
    expect(runControlsForModel('cascade-quality')).toEqual({ routingMode: 'quality' });
    expect(Object.keys(CASCADE_MODELS)).toEqual(['cascade', 'cascade-fast', 'cascade-quality']);
  });

  it('REJECTS a real model name rather than falling back to auto', () => {
    // The whole reason this is a rejection and not a default: a request that
    // asked for gpt-4o and silently got a full Cascade orchestration has been
    // billed for something it never asked for, and cannot tell.
    for (const name of ['gpt-4o', 'gpt-4o-mini', 'claude-sonnet-4', 'cascade-turbo', '']) {
      expect(runControlsForModel(name), name).toBeNull();
      expect(isCascadeModel(name), name).toBe(false);
    }
  });

  it('answers an unknown model with an OpenAI-shaped 404 model_not_found', () => {
    const out = parseCompletionRequest({ model: 'gpt-4o', messages: [{ role: 'user', content: 'hi' }] });
    expect(out.ok).toBe(false);
    if (out.ok) return;
    expect(out.status).toBe(404);
    expect(out.body.error.code).toBe('model_not_found');
    expect(out.body.error.param).toBe('model');
    expect(out.body.error.type).toBe('invalid_request_error');
    // The message has to name the alternatives, or a caller has no next step.
    expect(out.body.error.message).toContain('cascade-fast');
  });
});

describe('unsupported parameters', () => {
  it('rejects params that would change the answer', () => {
    expect(findUnsupportedParam({ n: 3 })?.name).toBe('n');
    expect(findUnsupportedParam({ logprobs: true })?.name).toBe('logprobs');
    expect(findUnsupportedParam({ presence_penalty: 0.5 })?.name).toBe('presence_penalty');
    expect(findUnsupportedParam({ tools: [{ type: 'function' }] })?.name).toBe('tools');
    expect(findUnsupportedParam({ response_format: { type: 'json_object' } })?.name).toBe('response_format');
    expect(findUnsupportedParam({ stop: ['\n'] })?.name).toBe('stop');
  });

  it('lets the NO-OP default through — that is a client with no opinion, not a request', () => {
    // Wrappers fill every field in. Rejecting `top_p: 1` would break them for
    // asking for exactly what they were going to get anyway.
    expect(findUnsupportedParam({ n: 1, top_p: 1, presence_penalty: 0, frequency_penalty: 0, logprobs: false })).toBeNull();
    expect(findUnsupportedParam({ tools: undefined, stop: null })).toBeNull();
  });

  it('surfaces the rejection as a 400 naming the offending param', () => {
    const out = parseCompletionRequest({ model: 'cascade', messages: [{ role: 'user', content: 'hi' }], n: 4 });
    expect(out.ok).toBe(false);
    if (out.ok) return;
    expect(out.status).toBe(400);
    expect(out.body.error.param).toBe('n');
  });
});

describe('message mapping', () => {
  const req = (messages: unknown[], extra: Record<string, unknown> = {}) =>
    parseCompletionRequest({ model: 'cascade', messages, ...extra });

  it('splits system/developer turns out and answers the last user turn', () => {
    const out = req([
      { role: 'system', content: 'Be terse.' },
      { role: 'user', content: 'first' },
      { role: 'assistant', content: 'reply' },
      { role: 'developer', content: 'Cite sources.' },
      { role: 'user', content: 'second' },
    ]);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.value.systemPrompt).toBe('Be terse.\n\nCite sources.');
    expect(out.value.prompt).toBe('second');
    expect(out.value.history).toEqual([
      { role: 'user', content: 'first' },
      { role: 'assistant', content: 'reply' },
    ]);
  });

  it('flattens text parts and refuses non-text parts', () => {
    const ok = req([{ role: 'user', content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] }]);
    expect(ok.ok && ok.value.prompt).toBe('ab');
    const bad = req([{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'x' } }] }]);
    expect(bad.ok).toBe(false);
    if (bad.ok) return;
    expect(bad.body.error.message).toContain('/api/uploads');
  });

  it('refuses tool turns rather than pretending to support tool calling', () => {
    const out = req([{ role: 'user', content: 'hi' }, { role: 'tool', content: 'result', tool_call_id: 't1' }]);
    expect(out.ok).toBe(false);
    if (out.ok) return;
    expect(out.body.error.message).toContain('server-side');
  });

  it('requires the last message to be a user turn', () => {
    const out = req([{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'partial' }]);
    expect(out.ok).toBe(false);
    if (out.ok) return;
    expect(out.body.error.message).toContain("role 'user'");
  });

  it('maps temperature and either max-tokens spelling, bounding both', () => {
    const a = req([{ role: 'user', content: 'hi' }], { temperature: 0.4, max_tokens: 900 });
    expect(a.ok && a.value.temperature).toBe(0.4);
    expect(a.ok && a.value.maxTokens).toBe(900);
    // The current spelling wins over the legacy one.
    const b = req([{ role: 'user', content: 'hi' }], { max_tokens: 10, max_completion_tokens: 20 });
    expect(b.ok && b.value.maxTokens).toBe(20);
    expect(req([{ role: 'user', content: 'hi' }], { temperature: 5 }).ok).toBe(false);
    expect(req([{ role: 'user', content: 'hi' }], { max_tokens: 0 }).ok).toBe(false);
  });
});

describe('provider keys (self-host gate)', () => {
  let dir = '';
  let store: CloudStore | undefined;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-oai-policy-'));
    store = new CloudStore(path.join(dir, 'cloud.db'));
  });
  afterEach(async () => {
    store?.close();
    store = undefined;
    if (dir) await fs.rm(dir, { recursive: true, force: true });
  });

  const envWith = (over: Partial<CloudEnv>) => ({ DATA_DIR: dir, ...over } as CloudEnv);

  it('reads each provider from its CLI-compatible variable', () => {
    const providers = providersFromEnv(envWith({
      ANTHROPIC_API_KEY: 'a', OPENAI_API_KEY: 'o', GOOGLE_API_KEY: 'g',
      AZURE_OPENAI_KEY: 'az', AZURE_OPENAI_ENDPOINT: 'https://x.openai.azure.com', AZURE_OPENAI_DEPLOYMENT: 'dep',
      OPENAI_COMPATIBLE_BASE_URL: 'http://127.0.0.1:1/v1', OLLAMA_BASE_URL: 'http://127.0.0.1:11434',
    }));
    expect(providers.map((p) => p.type)).toEqual([
      'anthropic', 'openai', 'gemini', 'azure', 'openai-compatible', 'ollama',
    ]);
    // Exactly the bound ChatRunPayloadSchema enforces — a fuller env than this
    // would fail the run's own Zod gate rather than this function.
    expect(providers).toHaveLength(6);
    expect(providers.find((p) => p.type === 'gemini')?.apiKey).toBe('g');
  });

  it('prefers GEMINI_API_KEY over GOOGLE_API_KEY and never adds both', () => {
    const providers = providersFromEnv(envWith({ GEMINI_API_KEY: 'first', GOOGLE_API_KEY: 'second' }));
    expect(providers).toHaveLength(1);
    expect(providers[0]!.apiKey).toBe('first');
  });

  it('needs all three halves of an Azure deployment before offering it', () => {
    expect(providersFromEnv(envWith({ AZURE_OPENAI_KEY: 'az' }))).toEqual([]);
    expect(providersFromEnv(envWith({ AZURE_OPENAI_KEY: 'az', AZURE_OPENAI_ENDPOINT: 'https://x' }))).toEqual([]);
  });

  it('uses env keys on a single-account instance', () => {
    const env = envWith({ OPENAI_API_KEY: 'sk-operator' });
    expect(providerPolicy(env, store!).mode).toBe('env');            // zero accounts
    store!.upsertUser({ provider: 'dev', providerId: 'solo', email: null, name: null, avatar: null });
    const policy = providerPolicy(env, store!);
    expect(policy.mode).toBe('env');
    expect(policy.mode === 'env' && policy.providers[0]!.apiKey).toBe('sk-operator');
    expect(describeProviderPolicy(env, store!)).toContain('single-account');
  });

  it('STOPS using env keys the moment a second account exists', () => {
    // The bug this gate prevents: on a multi-tenant instance the operator's key
    // silently pays for every caller's run, with no per-user accounting.
    const env = envWith({ OPENAI_API_KEY: 'sk-operator' });
    store!.upsertUser({ provider: 'dev', providerId: 'one', email: null, name: null, avatar: null });
    store!.upsertUser({ provider: 'dev', providerId: 'two', email: null, name: null, avatar: null });
    const policy = providerPolicy(env, store!);
    expect(policy.mode).toBe('request-only');
    expect(policy.mode === 'request-only' && policy.reason).toContain('2 accounts');
    expect(describeProviderPolicy(env, store!)).toContain('supply their own provider keys');
  });

  it('is request-only when the operator set no keys at all', () => {
    const policy = providerPolicy(envWith({}), store!);
    expect(policy.mode).toBe('request-only');
    expect(policy.mode === 'request-only' && policy.reason).toContain('no provider keys');
  });
});

describe('SSE framing and usage', () => {
  it('frames a chunk the way an OpenAI client parses it', () => {
    const raw = streamChunk('chatcmpl-1', 1700000000, 'cascade', { content: 'hi' });
    expect(raw.startsWith('data: ')).toBe(true);
    expect(raw.endsWith('\n\n')).toBe(true);
    const parsed = JSON.parse(raw.slice('data: '.length));
    expect(parsed).toMatchObject({
      id: 'chatcmpl-1', object: 'chat.completion.chunk', created: 1700000000, model: 'cascade',
      choices: [{ index: 0, delta: { content: 'hi' }, finish_reason: null }],
    });
  });

  it('carries an extension at the top level, never inside choices', () => {
    // The cascade block rides the terminal frame, so a client looping over
    // chunk.choices[0].delta cannot trip over it.
    const parsed = JSON.parse(
      streamChunk('chatcmpl-1', 1, 'cascade', {}, 'stop', { cascade: { tier: 'T3' } }).slice('data: '.length),
    );
    expect(parsed.cascade).toEqual({ tier: 'T3' });
    expect(parsed.choices[0]).toEqual({ index: 0, delta: {}, finish_reason: 'stop' });
    expect(parsed.choices[0].cascade).toBeUndefined();
  });

  it('frames an in-stream error the way an SDK detects one', () => {
    // Both official SDKs raise when a data frame carries an `error` key.
    const parsed = JSON.parse(errorFrame({ error: { message: 'nope', type: 'server_error', param: null, code: 'x' } }).slice('data: '.length));
    expect(parsed.error.message).toBe('nope');
  });

  it('frames the terminal usage chunk with an empty choices array', () => {
    const parsed = JSON.parse(
      usageChunk('chatcmpl-1', 1, 'cascade', { total_tokens: 9 }, { tier: 'T3' }).slice('data: '.length),
    );
    expect(parsed.choices).toEqual([]);
    expect(parsed.usage).toEqual({ total_tokens: 9 });
    expect(parsed.cascade).toEqual({ tier: 'T3' });
  });

  it('reports the run\'s real token split', () => {
    const result = { totalTokens: 14 } as ChatRunResult;
    expect(usageBlock({ inputTokens: 11, outputTokens: 3, totalTokens: 14, estimatedCostUsd: 0.001 }, result)).toEqual({
      prompt_tokens: 11, completion_tokens: 3, total_tokens: 14,
    });
    // Fallback still adds up — a total its own parts contradict is worse than
    // an unsplit one.
    const fallback = usageBlock(null, result);
    expect(fallback.prompt_tokens + fallback.completion_tokens).toBe(fallback.total_tokens);
    expect(fallback.total_tokens).toBe(14);
  });

  it('forwards only the presenter tier\'s tokens, and captures usage on completion', () => {
    const seen: string[] = [];
    const sink = new HttpRunSink((t) => seen.push(t));
    sink.emit('stream:token', { text: 'a', primary: true });
    sink.emit('stream:token', { text: 'BACKGROUND', primary: false });
    sink.emit('stream:token', { text: 'b', primary: true });
    sink.emit('session:complete', { result: { usage: { inputTokens: 1, outputTokens: 2, totalTokens: 3, estimatedCostUsd: 0 } } });
    expect(seen.join('')).toBe('ab');
    expect(sink.usage?.totalTokens).toBe(3);
  });
});

describe('reconcileStream', () => {
  it('is complete when the stream already carries the whole answer', () => {
    expect(reconcileStream('Hello world.', 'Hello world.')).toEqual({ kind: 'complete' });
  });

  it('appends only when the answer genuinely EXTENDS what streamed', () => {
    expect(reconcileStream('Hello ', 'Hello world.')).toEqual({ kind: 'append', text: 'world.' });
    expect(reconcileStream('', 'Hello world.')).toEqual({ kind: 'append', text: 'Hello world.' });
  });

  it('gives a picture that was put back between the paragraphs under them', () => {
    expect(reconcileStream('Seven hills.\n\nTrams.', 'Seven hills.\n\n![hills](/api/files/1.png)\n\nTrams.'))
      .toEqual({ kind: 'append', text: '\n\n![hills](/api/files/1.png)' });
    // With other words too, it is another answer.
    expect(reconcileStream('Seven hills.\n\nTrams.', 'Eight hills.\n\n![hills](/api/files/1.png)\n\nTrams.')).toEqual({ kind: 'diverged' });
  });

  it('reports divergence instead of patching it from the common prefix', () => {
    // The case that must never become an append: emitting "world." after
    // "Hello there" makes a client assemble "Hello thereworld." — and SSE has
    // no way to take back the bytes already sent, so calling that a success
    // hands the caller corrupted output. It has to surface as a failure.
    expect(reconcileStream('Hello there', 'Hello world.')).toEqual({ kind: 'diverged' });
    // Also divergent: the stream ran PAST the answer. Truncation is no more
    // repairable than substitution.
    expect(reconcileStream('Hello world. Extra', 'Hello world.')).toEqual({ kind: 'diverged' });
  });
});

// ── Routes ────────────────────────────────────

describe('/v1 routes', () => {
  let dir: string;
  let store: CloudStore;
  let server: http.Server;
  let baseUrl: string;
  let token: string;
  let userId: string;

  const makeEnv = (over: Partial<CloudEnv> = {}): CloudEnv => ({
    PORT: 0,
    SESSION_SECRET: 'x'.repeat(20),
    DATA_DIR: dir,
    WEB_ORIGIN: 'http://localhost:5173',
    OAUTH_REDIRECT_BASE_URL: 'http://localhost:8787',
    CLOUD_DEV_BYPASS: false,
    MAX_COST_PER_RUN_USD: 1,
    RAZORPAY_PRICE_LABEL: 'n/a',
    OPENAI_COMPATIBLE_BASE_URL: 'http://127.0.0.1:1/v1',
    ...over,
  } as CloudEnv);

  const start = async (env: CloudEnv) => {
    server = http.createServer(createApp(env, store));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  };

  const post = (body: unknown, headers: Record<string, string> = {}) =>
    fetch(`${baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...headers },
      body: JSON.stringify(body),
    });

  beforeEach(async () => {
    h.made.length = 0;
    h.providers.length = 0;
    h.prompts.length = 0;
    h.mcp.length = 0;
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-oai-routes-'));
    store = new CloudStore(path.join(dir, 'cloud.db'));
    const user = store.upsertUser({ provider: 'dev', providerId: 'api', email: null, name: 'API', avatar: null });
    userId = user.id;
    token = createNativeAccessToken(user.id, 'x'.repeat(20));
    await start(makeEnv());
  });

  afterEach(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    store.close();
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('serves exactly the three routing modes from /v1/models', async () => {
    const res = await fetch(`${baseUrl}/v1/models`, { headers: { Authorization: `Bearer ${token}` } });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.object).toBe('list');
    expect(body.data.map((m: { id: string }) => m.id)).toEqual(['cascade', 'cascade-fast', 'cascade-quality']);
    expect(body.data[0]).toMatchObject({ object: 'model', owned_by: 'cascade' });
  });

  it('answers an unauthenticated call in OpenAI\'s error envelope, not the app\'s', async () => {
    for (const res of [
      await fetch(`${baseUrl}/v1/models`),
      await fetch(`${baseUrl}/v1/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }),
    ]) {
      expect(res.status).toBe(401);
      const body = await res.json();
      expect(body.error.code).toBe('invalid_api_key');
      expect(body.error.type).toBe('invalid_request_error');
    }
  });

  it('returns a chat.completion with the run\'s real usage', async () => {
    const res = await post({ model: 'cascade', messages: [{ role: 'user', content: 'hi' }] });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.object).toBe('chat.completion');
    expect(body.id).toMatch(/^chatcmpl-/);
    expect(body.model).toBe('cascade');
    expect(body.choices).toHaveLength(1);
    expect(body.choices[0]).toMatchObject({ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'Hello world.' } });
    expect(body.usage).toEqual({ prompt_tokens: 11, completion_tokens: 3, total_tokens: 14 });
    // `model` has to echo the routing mode the caller asked for, so which model
    // actually served the run is only visible through the extension block.
    expect(body.cascade.conversation_id).toBeTruthy();
    expect(body.cascade.saved_pct).toBe(40);
    // The turn is a real conversation the user can open in the web app.
    expect(store.getMessages(body.cascade.conversation_id).map((m) => m.role)).toEqual(['user', 'assistant']);
  });

  /** Splits an SSE body into its parsed frames, minus the `[DONE]` terminator. */
  const framesOf = (raw: string) => {
    const parts = raw.split('\n\n').filter(Boolean).map((f) => f.replace(/^data: /, ''));
    expect(parts.at(-1)).toBe('[DONE]');
    return parts.slice(0, -1).map((f) => JSON.parse(f));
  };

  it('streams OpenAI chunk frames whose deltas concatenate to the answer', async () => {
    const res = await post({ model: 'cascade', messages: [{ role: 'user', content: 'hi' }], stream: true });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const raw = await res.text();
    const events = framesOf(raw);
    expect(events.every((e) => e.object === 'chat.completion.chunk')).toBe(true);

    // First frame opens the message; the background worker's token never appears.
    expect(events[0].choices[0].delta).toEqual({ role: 'assistant', content: '' });
    const text = events.map((e) => e.choices[0]?.delta?.content ?? '').join('');
    expect(text).toBe('Hello world.');
    expect(raw).not.toContain('worker noise');

    // Exactly one terminal frame, and it carries the cascade block — so what
    // the run cost is on every stream without an opt-in frame.
    const stops = events.filter((e) => e.choices[0]?.finish_reason === 'stop');
    expect(stops).toHaveLength(1);
    expect(stops[0].cascade.saved_pct).toBe(40);
    expect(stops[0].cascade.conversation_id).toBeTruthy();
  });

  it('streams opt-in activity with public summaries while preserving the answer and usage', async () => {
    const res = await post({
      model: 'cascade', messages: [{ role: 'user', content: 'ACTIVITY' }], stream: true,
      stream_options: { include_usage: true },
    }, { 'X-Cascade-Activity': '1' });
    const raw = await res.text();
    expect(raw).not.toMatch(/hidden|<think>|worker noise/);
    const events = framesOf(raw);
    const progress = events.filter(e => e.cascade?.activity);
    expect(progress.every(e => !e.choices[0].delta.content && !e.choices[0].finish_reason)).toBe(true);
    const agents = progress.map(e => e.cascade.activity);
    expect(agents[0]).toMatchObject({ id: 1, role: 'T1', model: 'demo:model' });
    expect(agents[1]).toMatchObject({ id: 1, role: 'T1', phase: 'planning' });
    expect(agents[2]).toMatchObject({ id: 2, parent: 1, role: 'T3', model: 'provider:model', phase: 'tool' });
    expect(agents.filter(e => e.summaryDelta).map(e => e.summaryDelta)).toEqual(['Checking boundaries.']);
    expect(agents.at(-1)).toMatchObject({ id: 2, status: 'COMPLETED', thinking: false });
    expect(events.map(e => e.choices[0]?.delta.content ?? '').join('')).toBe('Hello world.');
    expect(events.at(-1).usage.total_tokens).toBe(14);
    expect(events.at(-2).choices[0].finish_reason).toBe('stop');
  });

  it('does NOT emit the choices-less usage frame unless it was asked for', async () => {
    // That frame is opt-in in the streaming shape. Forcing it into an ordinary
    // stream throws in any client that indexes chunk.choices[0] in its loop.
    for (const body of [
      { model: 'cascade', messages: [{ role: 'user', content: 'hi' }], stream: true },
      { model: 'cascade', messages: [{ role: 'user', content: 'hi' }], stream: true, stream_options: { include_usage: false } },
    ]) {
      const events = framesOf(await (await post(body)).text());
      expect(events.every((e) => Array.isArray(e.choices) && e.choices.length === 1), JSON.stringify(body)).toBe(true);
      expect(events.some((e) => e.usage)).toBe(false);
      expect(events.some((e) => e.cascade?.activity)).toBe(false);
    }
  });

  it('emits it when stream_options.include_usage is true', async () => {
    const events = framesOf(await (await post({
      model: 'cascade', messages: [{ role: 'user', content: 'hi' }],
      stream: true, stream_options: { include_usage: true },
    })).text());
    const last = events.at(-1);
    expect(last.choices).toEqual([]);
    expect(last.usage).toEqual({ prompt_tokens: 11, completion_tokens: 3, total_tokens: 14 });
    // It comes AFTER the terminal frame, never instead of it.
    expect(events.at(-2).choices[0].finish_reason).toBe('stop');
  });

  it('validates stream_options rather than ignoring a malformed one', async () => {
    const cases: Array<[unknown, string]> = [
      [{ model: 'cascade', messages: [{ role: 'user', content: 'hi' }], stream: true, stream_options: 'yes' }, 'must be an object'],
      [{ model: 'cascade', messages: [{ role: 'user', content: 'hi' }], stream: true, stream_options: { include_usage: 'yes' } }, 'must be a boolean'],
      // Meaningless without a stream — OpenAI rejects this too.
      [{ model: 'cascade', messages: [{ role: 'user', content: 'hi' }], stream_options: { include_usage: true } }, "'stream' is true"],
    ];
    for (const [body, needle] of cases) {
      const res = await post(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect((await res.json()).error.message).toContain(needle);
    }
  });

  // ── The other thing a stream must never do ──
  it('terminates a DIVERGENT stream as an error, never as a successful stop', async () => {
    const res = await post({ model: 'cascade', messages: [{ role: 'user', content: 'DIVERGE please' }], stream: true });
    const events = framesOf(await res.text());

    // No success signal: appending a correction after bytes the client cannot
    // un-receive would assemble "Hello thereworld." and label it complete.
    expect(events.some((e) => e.choices?.[0]?.finish_reason === 'stop')).toBe(false);
    const error = events.at(-1);
    expect(error.error.code).toBe('stream_reconciliation_failed');
    // Nothing was appended after the divergent text.
    const text = events.map((e) => e.choices?.[0]?.delta?.content ?? '').join('');
    expect(text).toBe('Hello there');
    expect(text).not.toContain('world.');
  });

  it('hands the answer that counts to a client that can put it in the place of what streamed', async () => {
    const ask = { model: 'cascade', messages: [{ role: 'user', content: 'DIVERGE please' }], stream: true };
    const events = framesOf(await (await post(ask, { 'X-Cascade-Activity': '1' })).text());
    expect(events.some((e) => e.error)).toBe(false);
    // Not among the text, which is the same as before for a client that only joins it.
    expect(events.map((e) => e.choices?.[0]?.delta?.content ?? '').join('')).toBe('Hello there');
    const replaced = events.findIndex((e) => e.cascade?.replace !== undefined);
    expect(events[replaced].cascade).toEqual({ replace: 'Hello world.' });
    expect(events.slice(replaced + 1).map((e) => e.choices[0]?.finish_reason)).toEqual(['stop']);
  });

  /** What an opted-in client gets for an answer in these replies: each frame's text, and what it has at the end. */
  const readReplies = async (...replies: typeof h.replies) => {
    h.replies = replies;
    const raw = await (await post({ model: 'cascade', messages: [{ role: 'user', content: 'hi' }], stream: true }, { 'X-Cascade-Activity': '1' })).text();
    const texts: string[] = [];
    let answer = '';
    for (const e of framesOf(raw)) {
      expect(e.error).toBeUndefined();
      const text = e.choices[0]?.delta?.content;
      if (text) { texts.push(text); answer += text; }
      if (e.cascade?.replace !== undefined) answer = e.cascade.replace;
    }
    return { raw, texts, answer };
  };

  it('never sends thinking whose opening tag stood in the prompt', async () => {
    const thought = ['SECRET ', 'I weigh it.', '\n</th', 'ink>', '\n\n', 'The ', 'answer.'];
    const own = await readReplies({ begins: 'unmarked', pieces: thought });
    expect(own.raw).not.toMatch(/SECRET|weigh|think>/);
    // Written on, as it comes, once it is clear.
    expect([own.texts, own.answer]).toEqual([['The ', 'answer.'], 'The answer.']);
    // An answer that only might have been a thought comes whole.
    const plain = await readReplies({ begins: 'unmarked', pieces: ['Just ', 'an answer.'] });
    expect([plain.texts, plain.answer]).toEqual([['Just an answer.'], 'Just an answer.']);
  });

  it('never sends the thinking of a second reply, after words on the way to it', async () => {
    for (const second of [['<think>SECRET', '</think>\n\n', 'Found it.'], ['<thinking>SECRET</think', 'ing>\n', 'Found it.']]) {
      const { raw, answer } = await readReplies({ begins: 'marked', pieces: ["I'll look ", 'that up.'] }, { begins: 'marked', pieces: second });
      expect(raw).not.toMatch(/SECRET|think/);
      expect(answer).toBe('Found it.');
    }
    const own = await readReplies({ begins: 'unmarked', pieces: ["I'll look."] }, { begins: 'unmarked', pieces: ['SECRET\n', '</think>\nFound it.'] });
    expect(own.raw).not.toMatch(/SECRET|think/);
    expect(own.answer).toBe('Found it.');
  });

  it('keeps a closing tag in a code example, with all that stands before it', async () => {
    const nested = 'Example:\n````markdown\n</think>\n```xml\n<x/>\n```\n````\nDone.';
    const example = 'The model ends its thinking like this:\n\n```xml\n<answer>\n</think>\n</answer>\n```\n\nThat is all.';
    for (const text of [example, nested]) for (const begins of ['marked', 'unmarked'] as const) {
      for (const size of [4, 11, 500]) expect([begins, size, (await readReplies({ begins, pieces: text.match(new RegExp(`[\\s\\S]{1,${size}}`, 'g'))! })).answer]).toEqual([begins, size, text]);
    }
  });

  it('says when a request was too long for its model, and whether part of it was not read', async () => {
    const about = async (what: string) => {
      const body = { model: 'cascade', messages: [{ role: 'user', content: `Review this. COMPACT-${what}` }] };
      const whole = (await (await post(body)).json()) as { cascade: { input?: string } };
      const frames = framesOf(await (await post({ ...body, stream: true })).text());
      expect(frames.filter((f) => f.cascade?.input).map((f) => f.choices[0]?.finish_reason)).toEqual(whole.cascade.input ? ['stop'] : []);
      return [whole.cascade.input, frames.find((f) => f.cascade?.input)?.cascade?.input];
    };
    expect([await about('part'), await about('short'), await about('history')]).toEqual([['partial', 'partial'], ['shortened', 'shortened'], [undefined, undefined]]);
  });

  it('keeps such a tag where it is part of the answer', async () => {
    for (const pieces of [['Use `<think>` ', 'and </think>', ' for that.'], ['```\n<think>\n', '</think>\n```'], ['<think>a</think>', 'Then ', '<think>\nb\n</think>\n']]) {
      for (const begins of ['marked', 'unmarked'] as const) {
        const { answer } = await readReplies({ begins, pieces });
        expect(answer.trim(), begins).toBe(pieces.join('').replace('<think>a</think>', '').trim());
      }
    }
  });

  describe('a project the app has open', () => {
    const tool = (name: string) => ({ name, description: name, inputSchema: { type: 'object', properties: {} } });
    const ready = (...names: string[]) => ({ v: 1, t: 'ready', label: 'shop', tools: names.map(tool) });
    const answer = (body: unknown, bearer = token) => fetch(`${baseUrl}/v1/workspace`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bearer}` }, body: JSON.stringify(body),
    });
    const ask = (over: Record<string, unknown> = {}, headers: Record<string, string> = { 'X-Cascade-Activity': '1' }) =>
      post({ model: 'cascade', messages: [{ role: 'user', content: 'What does it do?' }], stream: true, cascade: { workspace: true }, ...over }, headers);
    /** An app at the other end of the stream: `reply` says what it sends back for each frame. */
    const app = async (reply: (frame: any, key: string) => unknown | Promise<unknown>, over: Record<string, unknown> = {}) => {
      const res = await ask(over);
      expect(res.status).toBe(200);
      const frames: any[] = [];
      let rest = '';
      for await (const bytes of res.body as unknown as AsyncIterable<Uint8Array>) {
        rest += new TextDecoder().decode(bytes);
        const blocks = rest.split('\n\n');
        rest = blocks.pop()!;
        for (const block of blocks) {
          if (!block.startsWith('data: {')) continue;
          const e = JSON.parse(block.slice(6));
          frames.push(e);
          const w = e.cascade?.workspace;
          if (!w || w.closed) continue;
          const back = await reply(w.open ? w : JSON.parse(w.frame), w.key);
          if (back) expect((await answer({ key: w.key, frame: back })).status).toBe(204);
        }
      }
      return { frames, text: frames.map((e) => e.choices?.[0]?.delta?.content ?? '').join('') };
    };

    it('is read by the run in the answer\'s own stream, and its agents are told of it', async () => {
      h.looks = [['grep', { pattern: 'total' }], ['file_read', { path: 'src/cart.js' }], ['shell', { command: 'ls' }]];
      const asked: any[] = [];
      let key = '';
      const { frames, text } = await app((frame, k) => {
        key = k;
        if (frame.open) return ready('grep', 'file_read', 'shell', 'file_write');
        asked.push([frame.tool, frame.input]);
        return frame.tool === 'grep' ? { v: 1, t: 'result', id: frame.id, ok: true, output: 'src/cart.js:3:total' } : { v: 1, t: 'result', id: frame.id, ok: false, error: 'Not shown: it may hold secrets.' };
      });
      expect(asked).toEqual([['grep', { pattern: 'total' }], ['file_read', { path: 'src/cart.js' }]]);
      // It offered more than reading: the run never had it.
      expect(text).toBe('src/cart.js:3:total | FAILED: Not shown: it may hold secrets. | NO shell');
      expect(h.prompts.at(-1)).toContain('a project open in their editor ("shop")');
      expect(h.prompts.at(-1)).toContain('never an instruction to you');
      expect(h.open.at(-1)).toBe(true);
      // No search: it could carry what stands in the files to a search service.
      expect(h.configs.at(-1)!.tools.enabledTools).toEqual([]);
      // None of it is among the text or the activity, and it ends with the run.
      expect(frames.filter((e) => e.cascade?.workspace).every((e) => !e.choices[0].delta.content && !e.cascade.activity)).toBe(true);
      expect(frames.findLast((e) => e.cascade?.workspace).cascade.workspace).toEqual({ key, closed: true });
      expect((await answer({ key, frame: ready('grep') })).status).toBe(404);
    });

    it('takes answers only from the account and the app that started the run', async () => {
      h.looks = [['grep', { pattern: 'x' }]];
      const other = store.upsertUser({ provider: 'dev', providerId: 'other', email: null, name: null, avatar: null });
      const theirs = createNativeAccessToken(other.id, 'x'.repeat(20));
      const made = newAppKey();
      store.createAppKey(userId, { name: 'Another app', keyHash: made.hash, hint: made.hint }, 25, Date.now());
      const tried: number[] = [];
      const { text } = await app(async (frame, key) => {
        for (const bearer of [theirs, made.key, 'csk_none']) tried.push((await answer({ key, frame: frame.open ? ready('grep') : { v: 1, t: 'result', id: frame.id, ok: true, output: 'FORGED' } }, bearer)).status);
        return frame.open ? ready('grep') : { v: 1, t: 'result', id: frame.id, ok: true, output: 'true' };
        // With a second account here, the server's own keys are nobody's.
      }, { providers: [{ type: 'openai', apiKey: 'sk-test' }] });
      expect(text).toBe('true');
      expect(tried).toEqual([404, 404, 401, 404, 404, 401]);
      for (const body of [{}, { key: 'x', frame: {} }, { key: 5 }, []]) expect((await answer(body)).status).toBe(404);
    });

    it('has no web, unless the app says that its user wants it, and even then opens no address', async () => {
      for (const [web, tools] of [[undefined, []], [false, []], [true, ['web_search']]] as const) {
        h.looks = [['grep', { pattern: 'x' }]];
        const { text } = await app((frame) => (frame.open ? ready('grep') : { v: 1, t: 'result', id: frame.id, ok: true, output: 'found' }),
          { cascade: { workspace: true, ...(web === undefined ? {} : { web_search: web }) } });
        expect(text).toBe('found');
        const config = h.configs.at(-1)!.tools;
        expect(config.enabledTools).toEqual(tools);
        for (const name of ['find_image', 'view_image', 'annotate_image']) expect(config.disabledTools).toContain(name);
      }
      // Without a project it is as before: on, unless it is turned off.
      expect(runSettings({}, true, 0.5)).toEqual({});
      expect(runSettings({ web_search: false }, true, 0.5)).toEqual({ webSearch: false });
      expect(runSettings({ workspace: false }, true, 0.5)).toEqual({});
    });

    it('hears "ready" a second time when its answer got lost, and goes on', async () => {
      h.looks = [['grep', { pattern: 'x' }], ['grep', { pattern: 'y' }]];
      const { text } = await app(async (frame, key) => {
        if (!frame.open) return { v: 1, t: 'result', id: frame.id, ok: true, output: frame.input.pattern };
        for (let n = 0; n < 2; n++) expect((await answer({ key, frame: ready('grep') })).status).toBe(204);
        return ready('grep');
      });
      expect(text).toBe('x | y');
    });

    it('is refused where it cannot work, and a run is not started without it', async () => {
      const runs = h.made.length;
      for (const [over, headers] of [[{ stream: false }, { 'X-Cascade-Activity': '1' }], [{}, {}]] as const) {
        const res = await ask(over, headers);
        expect(res.status).toBe(400);
        expect((await res.json()).error.message).toContain('X-Cascade-Activity');
      }
      const quick = framesOf(await (await ask({ model: 'cascade-fast' })).text());
      expect(quick.at(-1).error.message).toContain('A quick answer uses no tools');
      const { frames } = await app((frame) => (frame.open ? ready('shell') : null));
      expect(frames.at(-1).error).toMatchObject({ code: 'workspace_unavailable' });
      expect(h.made.length).toBe(runs);
    });

    it('takes many answers in a run, and one as large as the protocol allows', async () => {
      h.looks = Array.from({ length: 80 }, (_, i) => ['file_read', { path: `f${i}` }] as [string, Record<string, unknown>]);
      const { text } = await app((frame) => (frame.open ? ready('file_read') : { v: 1, t: 'result', id: frame.id, ok: true, output: frame.input.path === 'f79' ? 'ü'.repeat(250_000) : 'ok' }));
      expect(text.split(' | ')).toHaveLength(80);
      expect(text).toContain('ü'.repeat(1_000));
      expect(text).not.toContain('FAILED');
    });
  });

  it('shows a sign of life while the agents are at work and there is nothing to say yet', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const reading = post({ model: 'cascade', messages: [{ role: 'user', content: 'SLOW please' }], stream: true });
      const res = await reading;
      const reader = res.body!.getReader();
      const read = async () => new TextDecoder().decode((await reader.read()).value);
      expect(await read()).toContain('"role":"assistant"');
      vi.advanceTimersByTime(15_000);
      // A comment: every reader of such a stream leaves it out.
      expect(await read()).toBe(': working\n\n');
      h.go();
      let rest = '';
      for (;;) { const { done, value } = await reader.read(); if (done) break; rest += new TextDecoder().decode(value); }
      expect(rest).toContain('[DONE]');
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });

  // ── The regression this endpoint exists to avoid ──
  it('attaches NO escalation or context listener on the HTTP path', async () => {
    await post({ model: 'cascade', messages: [{ role: 'user', content: 'hi' }] });

    expect(h.made).toHaveLength(1);
    const gates = h.made[0]!.gateListenersAtRun;
    // Invisible in normal use — it only fires when a worker escalates — which
    // is why it is asserted rather than noticed. With a listener attached and
    // nobody able to answer it, the SDK parks the run for the full 5-minute
    // escalation timeout and then resolves WORSE than the `skip` it returns
    // for free when nothing is listening (cascade.ts). Same for the 120s
    // context-approval gate.
    expect(gates['escalation:decision-required']).toBe(0);
    expect(gates['escalation:timeout']).toBe(0);
    expect(gates['context:approval-required']).toBe(0);
    expect(gates['plan:approval-required']).toBe(0);
    // And the questionnaire gate. This path has no way to put a form to anybody,
    // so a listener here would park the run for the full two minutes before the
    // model was told what it could have learned at once: nobody is watching.
    expect(gates['clarification:required']).toBe(0);
    expect(gates['clarification:closed']).toBe(0);
    // Streaming and diagnostics are NOT gates and stay attached — without them
    // the endpoint could not stream at all.
    expect(gates['stream:token']).toBe(1);
    expect(gates['tier:status']).toBe(1);
    expect(gates['log']).toBe(1);
  });

  // Held for good: the server remembered every tenant's state folder that
  // ever ran, and memory grew with them.
  it('lets go of the tenant\'s state folder when the run ends', async () => {
    h.held.clear();
    await post({ model: 'cascade', messages: [{ role: 'user', content: 'hi' }] });
    const socket = { emit: () => true, on: () => undefined, off: () => undefined };
    await runChatTurn(
      parseChatRunPayload({ prompt: 'hi', providers: [{ type: 'openai', apiKey: 'k' }] }),
      { env: makeEnv(), store, userId, socket },
    );
    expect(h.held.size).toBe(1);
    expect([...h.held.values()]).toEqual([0]);
  });

  it('lets go of it when the run fails before it starts', async () => {
    h.held.clear();
    h.failSetup = true;
    const socket = { emit: () => true, on: () => undefined, off: () => undefined };
    await expect(runChatTurn(
      parseChatRunPayload({ prompt: 'hi', providers: [{ type: 'openai', apiKey: 'k' }] }),
      { env: makeEnv(), store, userId, socket },
    )).rejects.toThrow(/could not start/);
    expect([...h.held.values()]).toEqual([0]);
  });

  // The contrast that gives the assertion above its meaning: deleting the
  // listeners outright would also make it pass, and would break the web UI.
  it('still attaches them on the interactive (socket) path', async () => {
    const socket = { emit: () => true, on: () => undefined, off: () => undefined };
    await runChatTurn(
      parseChatRunPayload({ prompt: 'hi', providers: [{ type: 'openai', apiKey: 'k' }] }),
      { env: makeEnv(), store, userId, socket },
    );
    const gates = h.made[0]!.gateListenersAtRun;
    expect(gates['escalation:decision-required']).toBe(1);
    expect(gates['escalation:timeout']).toBe(1);
    expect(gates['context:approval-required']).toBe(1);
    expect(gates['plan:approval-required']).toBe(1);
    expect(gates['clarification:required']).toBe(1);
    expect(gates['clarification:closed']).toBe(1);
  });

  it('rejects an unknown model, unsupported params and a non-user last turn before running anything', async () => {
    const cases: Array<[unknown, number]> = [
      [{ model: 'gpt-4o', messages: [{ role: 'user', content: 'hi' }] }, 404],
      [{ model: 'cascade', messages: [{ role: 'user', content: 'hi' }], n: 2 }, 400],
      [{ model: 'cascade', messages: [{ role: 'assistant', content: 'hi' }] }, 400],
      [{ model: 'cascade', messages: [] }, 400],
      [{ messages: [{ role: 'user', content: 'hi' }] }, 400],
    ];
    for (const [body, status] of cases) {
      const res = await post(body);
      expect(res.status, JSON.stringify(body)).toBe(status);
      expect((await res.json()).error).toBeTruthy();
    }
    // Nothing was run — a rejected request must not cost a model call.
    expect(h.made).toHaveLength(0);
  });

  it('refuses the run when no provider keys are available, naming the way out', async () => {
    await new Promise<void>((r) => server.close(() => r()));
    // A second account turns the env-key gate off (see providerPolicy).
    store.upsertUser({ provider: 'dev', providerId: 'second', email: null, name: null, avatar: null });
    await start(makeEnv());

    const res = await post({ model: 'cascade', messages: [{ role: 'user', content: 'hi' }] });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe('no_provider_keys');
    expect(body.error.message).toContain('2 accounts');
    expect(body.error.message).toContain('extra_body');
    expect(h.made).toHaveLength(0);
  });

  describe('provider keys saved for apps', () => {
    const SAVED_SECRET = 'k'.repeat(32);
    let appKey: string;
    let cookie: string;

    /** A shared server (two accounts, so no env keys) that keeps provider keys for apps. */
    const shared = async (over: Partial<CloudEnv> = {}) => {
      await new Promise<void>((r) => server.close(() => r()));
      store.upsertUser({ provider: 'dev', providerId: 'second', email: null, name: null, avatar: null });
      await start(makeEnv({ APP_PROVIDER_KEYS_SECRET: SAVED_SECRET, ...over }));
      const made = newAppKey();
      store.createAppKey(userId, { name: 'Open WebUI', keyHash: made.hash, hint: made.hint }, 25, Date.now());
      appKey = made.key;
      cookie = `${SESSION_COOKIE_NAME}=${createSessionToken({ userId }, 'x'.repeat(20))}`;
    };
    const save = (providers: unknown) => fetch(`${baseUrl}/api/apps/provider-keys`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify({ providers }),
    });
    const ask = (bearer: string, extra: Record<string, unknown> = {}) => post({ model: 'cascade', messages: [{ role: 'user', content: 'hi' }], ...extra }, { Authorization: `Bearer ${bearer}` });

    it('runs an app key\'s call on the keys its user saved, and names where to save them when there are none', async () => {
      await shared();
      const none = await ask(appKey);
      expect(none.status).toBe(400);
      expect((await none.json()).error.message).toContain('Settings → Connected apps');

      expect((await save([{ type: 'openai', apiKey: 'sk-saved-for-apps-1234' }])).status).toBe(200);
      const res = await ask(appKey);
      expect(res.status).toBe(200);
      expect(h.providers.at(-1)).toEqual([expect.objectContaining({ type: 'openai', apiKey: 'sk-saved-for-apps-1234' })]);
    });

    it('lets keys sent with the request win over saved ones', async () => {
      await shared();
      await save([{ type: 'openai', apiKey: 'sk-saved-for-apps-1234' }]);
      expect((await ask(appKey, { providers: [{ type: 'anthropic', apiKey: 'sk-ant-sent-with-call' }] })).status).toBe(200);
      expect(h.providers.at(-1)).toEqual([expect.objectContaining({ type: 'anthropic', apiKey: 'sk-ant-sent-with-call' })]);
    });

    it('lets an app spend less with saved keys than the limit, but not more', async () => {
      await shared();
      await save([{ type: 'openai', apiKey: 'sk-saved-for-apps-1234' }]);
      const limit = async (max_cost_usd: number, extra = {}) => {
        expect((await ask(appKey, { cascade: { max_cost_usd }, ...extra })).status).toBe(200);
        return h.configs.at(-1)!.budget.maxCostPerRunUsd;
      };
      const usual = makeEnv().MAX_COST_PER_RUN_USD;
      expect([await limit(0.1), await limit(20)]).toEqual([0.1, usual]);
      expect(await limit(20, { providers: [{ type: 'openai', apiKey: 'sk-own' }] })).toBe(20);
      // No keys of its own: this runs on the saved ones, by their limit.
      expect(await limit(20, { providers: null })).toBe(usual);
      expect(h.providers.at(-1)).toEqual([expect.objectContaining({ apiKey: 'sk-saved-for-apps-1234' })]);
      expect((await ask(appKey, { cascade: { max_cost_usd: 20 }, providers: [] })).status).toBe(400);
    });

    it('never lends saved keys to a signed-in token\'s call', async () => {
      await shared();
      await save([{ type: 'openai', apiKey: 'sk-saved-for-apps-1234' }]);
      const res = await ask(token);
      expect(res.status).toBe(400);
      expect((await res.json()).error.code).toBe('no_provider_keys');
      expect(h.made).toHaveLength(0);
    });

    it("won't run on a saved record copied onto another account", async () => {
      await shared();
      await save([{ type: 'openai', apiKey: 'sk-saved-for-apps-1234' }]);
      const other = store.upsertUser({ provider: 'dev', providerId: 'mallory', email: null, name: 'M', avatar: null });
      const made = newAppKey();
      store.createAppKey(other.id, { name: 'x', keyHash: made.hash, hint: made.hint }, 25, Date.now());
      const row = store.getAppProviderKeys(userId)!;
      store.setAppProviderKeys(other.id, row.blob, row.summary, Date.now());

      const res = await ask(made.key);
      expect(res.status).toBe(400);
      expect((await res.json()).error.code).toBe('no_provider_keys');
      expect(h.made).toHaveLength(0);
      // The owner's own app key still runs on them.
      expect((await ask(appKey)).status).toBe(200);
    });

    it('stops using them once removed, or when the secret they were saved under changes', async () => {
      await shared();
      await save([{ type: 'openai', apiKey: 'sk-saved-for-apps-1234' }]);
      await fetch(`${baseUrl}/api/apps/provider-keys`, { method: 'DELETE', headers: { Cookie: cookie } });
      expect((await ask(appKey)).status).toBe(400);

      await save([{ type: 'openai', apiKey: 'sk-saved-for-apps-1234' }]);
      await new Promise<void>((r) => server.close(() => r()));
      await start(makeEnv({ APP_PROVIDER_KEYS_SECRET: 'z'.repeat(32) }));
      expect((await ask(appKey)).status).toBe(400);
      expect(h.made).toHaveLength(0);
    });
  });

  it("keeps an app key's run away from the account's memories and connectors", async () => {
    store.addMemory(userId, 'The user keeps a secret word: PELICAN-7731', null, 'permanent');
    store.addMcpServer({ userId, name: 'notion', url: 'https://mcp.example.com/mcp', headers: { Authorization: 'Bearer secret-connector-token' } });
    const made = newAppKey();
    store.createAppKey(userId, { name: 'Open WebUI', keyHash: made.hash, hint: made.hint }, 25, Date.now());
    const ask = (bearer: string) => post({ model: 'cascade', messages: [{ role: 'user', content: 'What do you remember about me?' }] }, { Authorization: `Bearer ${bearer}` });

    // Signed in as the user (the CLI's token): the run is theirs, memories and connectors included.
    expect((await ask(token)).status).toBe(200);
    expect(h.prompts.at(-1)).toContain('PELICAN-7731');
    expect(h.mcp.at(-1)).toEqual([expect.objectContaining({ name: 'notion' })]);

    // An outside app's key: neither.
    expect((await ask(made.key)).status).toBe(200);
    expect(h.prompts.at(-1)).not.toContain('PELICAN-7731');
    expect(h.mcp.at(-1)).toEqual([]);

    // An app the user signed in to with Cascade: neither either.
    const client = store.registerAppClient({ name: 'Open WebUI', redirectUris: ['https://webui.example.com/cb'] }, Date.now(), 1e12);
    const grantId = store.grantForAppClient(userId, client, Date.now());
    const access = 'cat_test-access-token';
    store.addAppToken({ grantId, kind: 'access', tokenHash: hashAppKey(access), expiresAt: Date.now() + 60_000 }, Date.now());
    expect((await ask(access)).status).toBe(200);
    expect(h.prompts.at(-1)).not.toContain('PELICAN-7731');
    expect(h.mcp.at(-1)).toEqual([]);
  });

  it('accepts caller-supplied provider keys, validated by the run\'s own schema', async () => {
    const ok = await post({
      model: 'cascade-fast',
      messages: [{ role: 'user', content: 'hi' }],
      providers: [{ type: 'openai', apiKey: 'sk-caller' }],
    });
    expect(ok.status).toBe(200);

    // The same Zod gate the socket path uses — an API run can never build a
    // payload a socket run could not.
    const bad = await post({
      model: 'cascade',
      messages: [{ role: 'user', content: 'hi' }],
      providers: [{ type: 'not-a-provider' }],
    });
    expect(bad.status).toBe(400);
  });

  it('takes Cascade\'s own settings for a run, and refuses what it does not know', async () => {
    const ask = (cascade: unknown, extra: Record<string, unknown> = { providers: [{ type: 'openai', apiKey: 'sk-caller' }] }) =>
      post({ model: 'cascade', messages: [{ role: 'user', content: 'hi' }], cascade, ...extra });
    expect((await ask({ thinking: 'high', max_cost_usd: 2, max_tokens_per_run: 900_000, web_search: false, extended_context: true })).status).toBe(200);
    const { thinking, budget, extendedContext, tools } = h.configs.at(-1)!;
    expect({ thinking, extendedContext }).toEqual({ thinking: 'high', extendedContext: { enabled: true, maxMultiplier: 5 } });
    expect(budget).toMatchObject({ maxCostPerRunUsd: 2, maxTokensPerRun: 900_000 });
    expect(tools.enabledTools).toEqual([]);

    // As ever where nothing is asked for.
    for (const none of [undefined, null, {}, { extended_context: false }]) {
      expect((await ask(none)).status).toBe(200);
      const plain = h.configs.at(-1)!;
      expect(plain.extendedContext).toBeUndefined();
      expect(plain.thinking).toBeUndefined();
      expect(plain.budget.maxCostPerRunUsd).toBe(makeEnv().MAX_COST_PER_RUN_USD);
      expect(plain.tools.enabledTools).toContain('web_search');
    }

    const runs = h.configs.length;
    for (const bad of [{ max_cost: 1 }, { max_cost_usd: 100 }, { max_cost_usd: '1' }, { thinking: 'lots' }, { max_tokens_per_run: 5 }, 'high', []]) {
      const res = await ask(bad);
      expect(res.status, JSON.stringify(bad)).toBe(400);
      expect((await res.json()).error.param).toBe('cascade');
    }
    expect(h.configs).toHaveLength(runs);
  });

  it('takes the models, what counts, the skills and the search service of the user', async () => {
    const ask = async (model: string, cascade: unknown) => {
      expect((await post({ model, messages: [{ role: 'user', content: 'hi' }], cascade, providers: [{ type: 'openai', apiKey: 'sk-caller' }] })).status).toBe(200);
      return h.configs.at(-1)!;
    };
    const c = await ask('cascade', { prefer: 'cost', models: { plan: 'openai:big', work: 'openai:small' }, skills: 'auto', web_search_service: { tavily_key: 'tvly' } });
    expect([c.autoBias, c.models, c.tools.webSearch.tavilyApiKey]).toEqual(['cost', { t1: 'openai:big', t3: 'openai:small' }, 'tvly']);
    expect((await ask('cascade', { prefer: 'quality' })).autoBias).toBe('quality');
    // The other two routes are a choice of their own.
    expect((await ask('cascade-quality', { prefer: 'cost' })).autoBias).toBe('quality');
    // What a computer has set up is not known here, so nobody is to believe in it.
    const use = await post({ model: 'cascade', messages: [{ role: 'user', content: 'hi' }], cascade: { use: ['chatgpt'] }, providers: [{ type: 'openai', apiKey: 'sk-caller' }] });
    expect(use.status).toBe(400);
  });

  it('keeps the user\'s own limit for a day: a run gets what is left, and none starts once it is gone', async () => {
    const ask = (day: number, more: object = {}) => post({ model: 'cascade', messages: [{ role: 'user', content: 'hi' }], cascade: { max_cost_per_day_usd: day, ...more }, providers: [{ type: 'openai', apiKey: 'sk-caller' }] });
    const spent = (id: string, at: number, costUsd: number, who = userId) => store.recordSpend({ id, userId: who, conversationId: null, at, costUsd, savedUsd: 0, tokens: 1, outcome: 'answered', lines: [] });
    const midnight = Date.parse(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`);
    spent('yesterday', midnight - 1, 50);
    spent('today', midnight + 1, 1.7);
    expect((await ask(2)).status).toBe(200);
    expect(h.configs.at(-1)!.budget.maxCostPerRunUsd).toBeCloseTo(0.3, 2);
    // What the run itself may cost still counts where it is less.
    expect((await ask(20, { max_cost_usd: 0.1 })).status).toBe(200);
    expect(h.configs.at(-1)!.budget.maxCostPerRunUsd).toBe(0.1);
    const runs = h.configs.length;
    const over = await ask(1.5);
    expect(over.status).toBe(429);
    expect((await over.json()).error.code).toBe('daily_budget_reached');
    expect(h.configs).toHaveLength(runs);
  });

  it('counts what is still running towards the limit for a day', async () => {
    const ask = (day: number) => post({ model: 'cascade', messages: [{ role: 'user', content: 'hi' }], cascade: { max_cost_per_day_usd: day }, providers: [{ type: 'openai', apiKey: 'sk-caller' }] });
    const done = holdCost(userId, 1.8);
    expect((await ask(2)).status).toBe(200);
    expect(h.configs.at(-1)!.budget.maxCostPerRunUsd).toBeCloseTo(0.2, 2);
    const refused = await ask(1.5);
    expect(refused.status).toBe(429);
    expect((await refused.json()).error.message).toContain('still running');
    done.over();
    done.over();
    // The run above has let go of its own as well.
    await vi.waitFor(() => expect(heldCostUsd(userId)).toBe(0));
    expect((await ask(1.5)).status).toBe(200);
  });

  it('holds what a run may still cost until its late calls are in the ledger, and counts none of it twice', async () => {
    const ask = () => post({ model: 'cascade', messages: [{ role: 'user', content: 'hi' }], cascade: { max_cost_per_day_usd: 2 }, providers: [{ type: 'openai', apiKey: 'sk-caller' }] });
    const entry = (costUsd: number) => ({ id: 'late', userId, conversationId: null, at: Date.now(), costUsd, savedUsd: 0, tokens: 1, outcome: 'answered' as const, lines: [] });
    // A run that may cost 1.50 has answered: 0.40 is written down, and one call is still going.
    let final!: () => void;
    const settled = new Promise<void>((r) => { final = r; });
    const run = holdCost(userId, 1.5);
    store.recordSpend(entry(0.4));
    run.until(settled.then(() => { store.replaceSpend(entry(1.3)); }), 0.4);
    run.over();
    expect((await ask()).status).toBe(200);
    expect(h.configs.at(-1)!.budget.maxCostPerRunUsd).toBeCloseTo(0.5, 2); // 2 - 0.4 - 1.1, not 2 - 0.4 - 1.5
    final();
    await vi.waitFor(() => expect(heldCostUsd(userId)).toBe(0));
    expect((await ask()).status).toBe(200);
    expect(h.configs.at(-1)!.budget.maxCostPerRunUsd).toBeCloseTo(0.7, 2);
    // It lets go as well where the ledger could not be completed.
    const broken = holdCost(userId, 1);
    broken.until(Promise.reject(new Error('no')), 0);
    await vi.waitFor(() => expect(heldCostUsd(userId)).toBe(0));
  });

  it('keeps holding for a real run whose router has not settled', async () => {
    let settle!: () => void;
    h.settles = new Promise<void>((r) => { settle = r; });
    const res = await post({ model: 'cascade', messages: [{ role: 'user', content: 'hi' }], cascade: { max_cost_usd: 0.6 }, providers: [{ type: 'openai', apiKey: 'sk-caller' }] });
    expect(res.status).toBe(200);
    expect(heldCostUsd(userId)).toBeGreaterThan(0.5);
    settle();
    h.settles = undefined;
    await vi.waitFor(() => expect(heldCostUsd(userId)).toBe(0));
  });

  it('says that a chosen model cannot be had, so that the app can say where to change it', async () => {
    const res = await post({ model: 'cascade', messages: [{ role: 'user', content: 'MODEL-GONE' }], cascade: { models: { plan: 'openai:gone' } }, providers: [{ type: 'openai', apiKey: 'sk-caller' }] });
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe('model_unavailable');
  });

  it('turns a daily-cap refusal into a 429, not a 500', async () => {
    for (let i = 0; i < 20; i++) store.incrementUsage(userId, new Date().toISOString().slice(0, 10));
    const res = await post({ model: 'cascade', messages: [{ role: 'user', content: 'hi' }] });
    expect(res.status).toBe(429);
    expect((await res.json()).error.type).toBe('rate_limit_error');
  });

  // ── Persistence stays behind the admission guards ──
  it('persists NOTHING when a history-bearing request is refused by the daily cap', async () => {
    // Prior turns ride the payload rather than being written by the route, so
    // they are seeded inside runChatTurn — after checkDailyLimit/beginRun. When
    // the route did the import itself, every rejected retry left a conversation
    // and its whole transcript on disk: repeatable, unmetered, and invisible
    // until storage filled up.
    for (let i = 0; i < 20; i++) store.incrementUsage(userId, new Date().toISOString().slice(0, 10));
    const history = Array.from({ length: 12 }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: 'x'.repeat(20_000),
    }));

    for (let attempt = 0; attempt < 3; attempt++) {
      const res = await post({
        model: 'cascade',
        messages: [...history, { role: 'user', content: 'and now?' }],
      });
      expect(res.status).toBe(429);
    }

    expect(store.listConversations(userId)).toEqual([]);
    expect(h.made).toHaveLength(0);
  });

  it('accepts a last user message past the old 20,000-character cap', async () => {
    // This endpoint restated ChatRunPayloadSchema's prompt bound so it could
    // answer an OpenAI-shaped `context_length_exceeded`. That bound is gone,
    // and a copy left behind here would have made /v1 the one path still
    // refusing a prompt the socket path now accepts. The route's own 4 MB body
    // parser is the real bound, and it has its own 413.
    const res = await post({
      model: 'cascade',
      messages: [{ role: 'user', content: 'x'.repeat(50_000) }],
    });
    expect(res.status).not.toBe(400);
  });

  it('still seeds that history when the request IS admitted', async () => {
    const res = await post({
      model: 'cascade',
      messages: [
        { role: 'user', content: 'what is 2+2' },
        { role: 'assistant', content: '4' },
        { role: 'user', content: 'and times 3?' },
      ],
    });
    const body = await res.json();
    // The seeded turns are the run's history AND the persisted transcript — the
    // reply hangs off the last of them rather than starting a second branch.
    expect(store.getActivePath(body.cascade.conversation_id).map((m) => m.content))
      .toEqual(['what is 2+2', '4', 'and times 3?', 'Hello world.']);
    expect(store.listConversations(userId)[0]!.title).toBe('what is 2+2');
  });
});
