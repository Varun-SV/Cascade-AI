import { describe, it, expect, afterEach, vi } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { ToolRegistry, CascadeConfigSchema, Retriever, embedderFromProviders } from '#cascade-ai';
import type { Chunk, ProviderConfig, ScoredChunk } from '#cascade-ai';
import { allowances, answersThisRun, browserAllowanceFor, buildCloudConfig, buildMediaSink, parseChatRunPayload, primaryTierOf, MAX_TRACE_NODES, resolveDocuments, runChatTurn, sanitiseClarificationAnswers, sanitiseEscalationNote, tenantScratchDir, traceStatus, traceThinking, traceForReport, MAX_TRACE_THINKING, MAX_TRACE_THINKING_TOTAL, type TraceNode } from './runs.js';
import { CloudStore } from './db.js';
import { limitsForPlan, PENDING_MEDIA_TTL_MS } from './entitlements.js';
import type { CloudEnv } from './env.js';
import { startStubOpenAIServer, type StubOpenAIServer } from './test-support/stub-openai-server.js';
import Database from 'better-sqlite3';

class FakeSocket {
  events: Array<{ event: string; payload: unknown }> = [];
  emit(event: string, payload: unknown): boolean {
    this.events.push({ event, payload });
    return true;
  }
  // The run pipeline listens for the client's extended-context decision on the
  // socket; the stub never sends one, so these are inert no-ops.
  on(): this { return this; }
  off(): this { return this; }
}

describe('buildCloudConfig', () => {
  it('limits Complete Autonomous to a direct message with no browser', () => {
    const input = { prompt: 'explain', providers: [{ type: 'openai' }] };
    const direct = { ...input, completeAutonomous: true };
    expect(parseChatRunPayload(input).completeAutonomous).toBeUndefined();
    expect(parseChatRunPayload(direct).completeAutonomous).toBe(true);
    for (const change of [{ completeAutonomous: 'true' }, { browserMode: true }, { fastAnswer: true }, { waited: 'queued' }, { editOfMessageId: 'edit' }, { regenerateFromUserMessageId: 'retry' }]) {
      expect(() => parseChatRunPayload({ ...direct, ...change })).toThrow();
    }
  });

  it('only enables command summaries on a true boolean from the run settings', () => {
    const run = { prompt: 'explain', providers: [{ type: 'openai' }] };
    const enabled = parseChatRunPayload({ ...run, commandSummaries: true });
    expect(enabled.commandSummaries).toBe(true);
    expect(buildCloudConfig([], 0.5, { commandSummaries: enabled.commandSummaries }).commandSummaries).toBe(true);
    expect(buildCloudConfig([], 0.5).commandSummaries).toBeFalsy();
    expect(buildCloudConfig([], 0.5, { commandSummaries: false }).commandSummaries).toBeFalsy();
    expect(() => parseChatRunPayload({ ...run, commandSummaries: 'true' })).toThrow();
  });

  it('never enables shell/file/git — only web_search and web_fetch', () => {
    const config = buildCloudConfig([], 0.5);
    const registry = new ToolRegistry(config.tools as ConstructorParameters<typeof ToolRegistry>[0], '/tmp');
    expect(registry.hasTool('web_search')).toBe(true);
    expect(registry.hasTool('web_fetch')).toBe(true);
    for (const name of ['shell', 'file_read', 'file_write', 'file_edit', 'file_delete', 'git', 'github', 'run_code']) {
      expect(registry.hasTool(name), name).toBe(false);
    }
  });

  it('a run that reads a project may search the web, and open no address of its own making', () => {
    const { tools } = buildCloudConfig([], 0.5, { openAddresses: false });
    const registry = new ToolRegistry(tools as ConstructorParameters<typeof ToolRegistry>[0], '/tmp');
    expect(registry.hasTool('web_search')).toBe(true);
    expect(registry.hasTool('web_fetch')).toBe(false);
    // These take an address as well, and are registered outside the allowlist.
    for (const name of ['find_image', 'view_image', 'annotate_image']) expect(tools!.disabledTools).toContain(name);
    expect(buildCloudConfig([], 0.5).tools!.disabledTools).not.toContain('find_image');
    expect(buildCloudConfig([], 0.5, { openAddresses: false, webSearch: false }).tools!.enabledTools).toEqual([]);
  });

  it('drops the web tools in browser mode, so the page is the only way out', () => {
    // Reaching the internet is ONE decision with three outcomes, not two
    // toggles that can disagree. Turning the web off already unregisters both
    // tools — so a separate "use the browser" switch that also unregistered
    // them would be a second control with identical mechanism.
    //
    // What browser mode adds is a NAME. "Web off" reads as no internet at all
    // and gives no hint that the agent will drive a real page instead, which is
    // exactly why the capability was undiscoverable: the only ways to reach it
    // were to turn something else off, or to type the tool's name in the prompt.
    const config = buildCloudConfig([], 0.5, { browserMode: true });
    const registry = new ToolRegistry(config.tools as ConstructorParameters<typeof ToolRegistry>[0], '/tmp');
    expect(registry.hasTool('web_search'), 'no cheaper way to answer').toBe(false);
    expect(registry.hasTool('web_fetch'), 'nor a way to read the page as text').toBe(false);
  });

  it('lets browser mode win over an explicit webSearch, rather than combining', () => {
    // The client keeps the two mutually exclusive; this makes it true on the
    // server as well, so a hand-built payload asking for both cannot leave the
    // model a cheaper alternative to the thing the person actually asked for.
    const config = buildCloudConfig([], 0.5, { browserMode: true, webSearch: true });
    const registry = new ToolRegistry(config.tools as ConstructorParameters<typeof ToolRegistry>[0], '/tmp');
    expect(registry.hasTool('web_search')).toBe(false);
  });

  it('withholds the browser entirely when this turn did not ask for it', () => {
    // Every session is billed, so reaching one must be something a person chose
    // rather than something a model reached for. With the chip off the tool is
    // not refused at call time — it is ABSENT, and the model never sees a
    // capability it was not given.
    //
    // One field does both halves: `setRemoteBrowserController` gates
    // registration on it, and `attachRemoteBrowser` returns null without it, so
    // no provider session can be opened either.
    const off = buildCloudConfig([], 0.5, {
      remoteBrowser: { provider: 'cdp', url: 'ws://browser.internal:3000', maxSessions: 1 },
      browserMode: false,
    });
    expect(off.tools?.remoteBrowser, 'configured by the operator, not asked for by this turn')
      .toBeUndefined();
  });

  it('hands the browser over when the turn did ask', () => {
    const on = buildCloudConfig([], 0.5, {
      remoteBrowser: { provider: 'cdp', url: 'ws://browser.internal:3000', maxSessions: 1 },
      browserMode: true,
    });
    expect(on.tools?.remoteBrowser?.provider).toBe('cdp');
    expect(on.tools?.remoteBrowser?.url).toBe('ws://browser.internal:3000');
  });

  it('always disables generate_document, which a hosted run cannot deliver', () => {
    // It registers OUTSIDE the enabledTools allowlist (that list guards tools
    // reaching the machine; this one only writes into the run's own workspace),
    // so a hosted run got it regardless — with an ephemeral per-tenant scratch
    // dir and no route serving a file out of it. Its mere presence also made
    // the worker REQUIRE a file artifact (ARTIFACT_TOOLS), so a subtask naming
    // "report.docx" wrote one nobody could fetch and then failed verification,
    // ending as "Worker stalled waiting for artifact creation. Requesting
    // dynamic tool generation from T2 Manager" — a failed node for work done.
    expect(buildCloudConfig([], 0.5).tools?.disabledTools).toContain('generate_document');
  });

  it("keeps the user's own deselections alongside it, without duplicating", () => {
    const config = buildCloudConfig([], 0.5, { disabledTools: ['web_fetch', 'generate_document'] });
    const denied = config.tools?.disabledTools ?? [];
    expect(denied).toContain('web_fetch');
    expect(denied.filter((t) => t === 'generate_document')).toHaveLength(1);
  });

  it('disables telemetry and fact extraction, and passes the cost cap through', () => {
    const config = buildCloudConfig([], 1.23);
    expect(config.telemetry?.enabled).toBe(false);
    expect(config.knowledge?.factsExtraction).toBe(false);
    expect(config.budget?.maxCostPerRunUsd).toBe(1.23);
  });

  it('accepts a client-supplied cost cap within bounds and rejects out-of-range values', () => {
    // A user-set cap flows through parse → buildCloudConfig.
    const ok = parseChatRunPayload({
      prompt: 'hi', maxCostPerRunUsd: 5,
      providers: [{ type: 'openai', apiKey: 'k' }],
    });
    expect(ok.maxCostPerRunUsd).toBe(5);
    expect(buildCloudConfig([], ok.maxCostPerRunUsd!).budget?.maxCostPerRunUsd).toBe(5);
    // Bounds: below the floor and above the ceiling are rejected.
    expect(() => parseChatRunPayload({ prompt: 'hi', maxCostPerRunUsd: 0.01, providers: [{ type: 'openai', apiKey: 'k' }] })).toThrow();
    expect(() => parseChatRunPayload({ prompt: 'hi', maxCostPerRunUsd: 999, providers: [{ type: 'openai', apiKey: 'k' }] })).toThrow();
  });

  it('registers NO tools when webSearch is off (pure chat)', () => {
    const config = buildCloudConfig([], 0.5, { webSearch: false });
    const registry = new ToolRegistry(config.tools as ConstructorParameters<typeof ToolRegistry>[0], '/tmp');
    expect(registry.hasTool('web_search')).toBe(false);
    expect(registry.hasTool('web_fetch')).toBe(false);
  });

  it('re-enables web tools when webSearch is explicitly on', () => {
    const config = buildCloudConfig([], 0.5, { webSearch: true });
    const registry = new ToolRegistry(config.tools as ConstructorParameters<typeof ToolRegistry>[0], '/tmp');
    expect(registry.hasTool('web_search')).toBe(true);
    expect(registry.hasTool('web_fetch')).toBe(true);
  });

  it('passes a configured web-search backend through only when web search is on', () => {
    const backend = { braveApiKey: 'brave-key' };
    // On + configured → webSearch config is set, under `tools`.
    expect(buildCloudConfig([], 0.5, { webSearch: true, webSearchConfig: backend }).tools?.webSearch).toEqual({
      searxngUrl: '',
      braveApiKey: 'brave-key',
      tavilyApiKey: '',
      guardSearxngUrl: true,
    });
    // On but no backend configured → left unset (tool uses keyless fallback).
    expect(buildCloudConfig([], 0.5, { webSearch: true }).tools?.webSearch).toBeUndefined();
    expect(buildCloudConfig([], 0.5, { webSearch: true, webSearchConfig: {} }).tools?.webSearch).toBeUndefined();
    // Web search off → never pass a backend, even if configured.
    expect(buildCloudConfig([], 0.5, { webSearch: false, webSearchConfig: backend }).tools?.webSearch).toBeUndefined();
  });

  it('puts the backend where the tool reads it — surviving the schema parse', () => {
    // The bug this pins: the block sat at the TOP level of the config, and the
    // assertion above was written against that same wrong key, so it passed
    // while every hosted search silently ran with no backend at all.
    //
    // Asserting on buildCloudConfig's own output is not enough to catch that
    // again — a key can be present there and still be gone by the time a run
    // sees it. `createCascade` calls CascadeConfigSchema.parse(), and zod
    // strips keys the schema does not declare, which is what actually deleted
    // it. So parse first, then look.
    const cfg = buildCloudConfig([], 0.5, {
      webSearch: true,
      webSearchConfig: { searxngUrl: 'https://searx.example.com', tavilyApiKey: 'tav' },
    });
    const parsed = CascadeConfigSchema.parse(cfg);

    expect(parsed.tools.webSearch).toMatchObject({
      searxngUrl: 'https://searx.example.com',
      tavilyApiKey: 'tav',
    });
    // Nothing reads a top-level webSearch; if one ever reappears it is the old
    // bug coming back.
    expect((parsed as Record<string, unknown>)['webSearch']).toBeUndefined();
  });

  it('marks the hosted SearXNG URL as untrusted so it goes through the SSRF guard', () => {
    // The URL arrives in the request body, so it is caller-controlled input
    // aimed at a fetch the SERVER makes — unlike a CLI run, where it is the
    // machine owner's own config and a private address is normal. Losing this
    // flag turns the fix above into an SSRF, so it is asserted after the same
    // schema parse that would drop it if it were missing from the zod schema.
    const parsed = CascadeConfigSchema.parse(
      buildCloudConfig([], 0.5, {
        webSearch: true,
        webSearchConfig: { searxngUrl: 'http://169.254.169.254/' },
      }),
    );
    expect(parsed.tools.webSearch?.guardSearxngUrl).toBe(true);
  });

  it('maps routing mode to Cascade Auto bias and pins the forced tier', () => {
    expect(buildCloudConfig([], 0.5, { routingMode: 'quality' }).autoBias).toBe('quality');
    expect(buildCloudConfig([], 0.5, { routingMode: 'fast' }).autoBias).toBe('cost');
    expect(buildCloudConfig([], 0.5, { routingMode: 'auto' }).autoBias).toBe('balanced');
    // Cascade Auto stays ON for every mode — the bias just tunes quality↔cost.
    expect(buildCloudConfig([], 0.5, { routingMode: 'fast' }).cascadeAuto).toBe(true);
    expect(buildCloudConfig([], 0.5, { forceTier: 'T2' }).routing?.forceTier).toBe('T2');
    expect(buildCloudConfig([], 0.5).routing?.forceTier).toBe('auto');
  });

  it('maps per-tier params to tierLimits, omitting unset knobs', () => {
    const cfg = buildCloudConfig([], 0.5, {
      tierParams: { t1: { maxTokens: 1000 }, t2: { temperature: 0.7 }, t3: { maxTokens: 512, temperature: 0.2 } },
    });
    expect(cfg.tierLimits).toEqual({
      t1MaxTokens: 1000,
      t2Temperature: 0.7,
      t3MaxTokens: 512,
      t3Temperature: 0.2,
    });
    // No tierParams at all → tierLimits stays unset (SDK defaults apply).
    expect(buildCloudConfig([], 0.5).tierLimits).toBeUndefined();
    // An empty tierParams object contributes nothing.
    expect(buildCloudConfig([], 0.5, { tierParams: {} }).tierLimits).toBeUndefined();
  });

  it('maps extended context only when enabled, defaulting the multiplier', () => {
    expect(buildCloudConfig([], 0.5).extendedContext).toBeUndefined();
    expect(buildCloudConfig([], 0.5, { extendedContext: { enabled: false } }).extendedContext).toBeUndefined();
    expect(buildCloudConfig([], 0.5, { extendedContext: { enabled: true } }).extendedContext).toEqual({
      enabled: true, maxMultiplier: 2,
    });
    expect(buildCloudConfig([], 0.5, { extendedContext: { enabled: true, maxMultiplier: 3 } }).extendedContext).toEqual({
      enabled: true, maxMultiplier: 3,
    });
  });

  it('passes the run\'s thinking level to the run, and leaves "auto" to the models', () => {
    expect(buildCloudConfig([], 0.5, { thinking: 'high' }).thinking).toBe('high');
    expect(buildCloudConfig([], 0.5, { thinking: 'off' }).thinking).toBe('off');
    expect(buildCloudConfig([], 0.5, { thinking: 'auto' }).thinking).toBeUndefined();
    expect(buildCloudConfig([], 0.5).thinking).toBeUndefined();
    const base = { prompt: 'hi', providers: [{ type: 'openai', apiKey: 'k' }] };
    expect(parseChatRunPayload({ ...base, thinking: 'medium' }).thinking).toBe('medium');
    expect(() => parseChatRunPayload({ ...base, thinking: 'max' })).toThrow();
  });

  it('wires the shared learning stats path and opt-out into routing', () => {
    const cfg = buildCloudConfig([], 0.5, { perfStatsPath: '/data/model-perf.json' });
    expect(cfg.routing?.perfStatsPath).toBe('/data/model-perf.json');
    // Default (contribute): learnFromOutcomes stays unset so the SDK default (true) applies.
    expect(cfg.routing?.learnFromOutcomes).toBeUndefined();
    // Only an explicit opt-out flows through as false.
    expect(buildCloudConfig([], 0.5, { learnFromOutcomes: false }).routing?.learnFromOutcomes).toBe(false);
    expect(buildCloudConfig([], 0.5, { learnFromOutcomes: true }).routing?.learnFromOutcomes).toBeUndefined();
  });

  it('points the live-benchmark cache at the given path when set', () => {
    expect(buildCloudConfig([], 0.5).benchmarks).toBeUndefined();
    expect(buildCloudConfig([], 0.5, { benchmarksCacheFile: '/data/benchmarks-cache.json' }).benchmarks)
      .toEqual({ cacheFile: '/data/benchmarks-cache.json' });
  });

  it('passes a max-tokens-per-run ceiling into the budget, keeping the cost cap', () => {
    expect(buildCloudConfig([], 0.5).budget?.maxTokensPerRun).toBeUndefined();
    const cfg = buildCloudConfig([], 0.5, { maxTokensPerRun: 500_000 });
    expect(cfg.budget?.maxTokensPerRun).toBe(500_000);
    expect(cfg.budget?.maxCostPerRunUsd).toBe(0.5);
  });
});

describe('sanitiseClarificationAnswers — a questionnaire comes back from a client', () => {
  it('keeps one typed answer and one set of selections', () => {
    expect(sanitiseClarificationAnswers([
      { id: 'q1', value: 'the personal one' },
      { id: 'q2', value: ['Drafts', 'Archived'] },
    ])).toEqual([
      { id: 'q1', value: 'the personal one' },
      { id: 'q2', value: ['Drafts', 'Archived'] },
    ]);
  });

  it('drops a row that cannot name the question it answers', () => {
    // An answer with no id has nowhere to land: `ask_user` matches by id, so
    // this would be carried into the model's context attached to nothing.
    expect(sanitiseClarificationAnswers([
      { value: 'orphan' },
      { id: '', value: 'also orphan' },
      { id: 42, value: 'wrong type' },
      { id: 'q1', value: 'kept' },
    ])).toEqual([{ id: 'q1', value: 'kept' }]);
  });

  it('drops a value that is not an answer rather than passing it on', () => {
    // A number, an object or a null reads as an answer once it is a string in
    // the transcript. Dropping it is what keeps "(no answer given)" honest.
    expect(sanitiseClarificationAnswers([
      { id: 'q1', value: 7 },
      { id: 'q2', value: { nested: true } },
      { id: 'q3', value: null },
    ])).toEqual([]);
  });

  it('keeps only the strings inside a set of selections', () => {
    expect(sanitiseClarificationAnswers([{ id: 'q1', value: ['ok', 3, null, 'fine'] }]))
      .toEqual([{ id: 'q1', value: ['ok', 'fine'] }]);
  });

  it('bounds what one answer can put into the model\'s context', () => {
    // The honest case is a sentence. The cap is not about that case.
    const [only] = sanitiseClarificationAnswers([{ id: 'q1', value: 'x'.repeat(10_000) }]);
    expect((only?.value as string).length).toBe(2_000);
  });

  it('bounds what the WHOLE reply can put into the context, not just each piece', () => {
    // Every individual cap was respected and the total was unbounded, which is
    // the only number the caps existed to control. `AskUserTool` joins a
    // multi-select into ONE string, so sixteen clipped elements made a single
    // 32,000-character answer, and sixteen of those made a reply far larger
    // than the conversation it was answering.
    const huge = Array.from({ length: 16 }, () => 'x'.repeat(2_000));
    const out = sanitiseClarificationAnswers(
      Array.from({ length: 16 }, (_, i) => ({ id: `q${i + 1}`, value: huge })),
    );

    const total = out.reduce((n, a) => n + (Array.isArray(a.value) ? a.value.join('').length : a.value.length), 0);
    expect(total, 'the budget is on the reply, not on the answer').toBeLessThanOrEqual(8_000);
  });

  it('spends the budget on what arrived first rather than rationing it', () => {
    // An honest answer is a sentence, and should not be truncated because a
    // later answer in the same reply happens to be enormous.
    const out = sanitiseClarificationAnswers([
      { id: 'q1', value: 'the personal one' },
      { id: 'q2', value: 'y'.repeat(50_000) },
    ]);
    expect(out[0], 'the short one is untouched').toEqual({ id: 'q1', value: 'the personal one' });
    expect((out[1]?.value as string).length, 'the long one takes what is left, up to its own cap').toBe(2_000);
  });

  it('drops an answer the budget clipped away to nothing', () => {
    // A blank reads as an answer once it reaches the model. Omitting it is what
    // keeps "(no answer given)" honest — the same rule the form follows.
    // Four answers at the 2,000 per-answer cap spend the whole 8,000 budget,
    // so the fifth gets nothing at all.
    const out = sanitiseClarificationAnswers([
      ...Array.from({ length: 4 }, (_, i) => ({ id: `q${i + 1}`, value: 'z'.repeat(2_000) })),
      { id: 'q5', value: 'squeezed out entirely' },
    ]);
    expect(out.map((a) => a.id), 'not present as an empty string').toEqual(['q1', 'q2', 'q3', 'q4']);
  });

  it('bounds how many answers one reply can carry', () => {
    // The tool asks at most five questions, so sixteen is already generous —
    // this is about the payload that is not an honest reply.
    const many = Array.from({ length: 100 }, (_, i) => ({ id: `q${i}`, value: 'x' }));
    expect(sanitiseClarificationAnswers(many)).toHaveLength(16);
  });
});

describe('answersThisRun — an answer must name the run it answers', () => {
  // One socket carries several runs and every run's handler sees every message,
  // so an unkeyed answer settles the OLDEST outstanding questionnaire — in
  // whichever conversation happens to hold it.
  it('refuses a message that names no conversation', () => {
    expect(answersThisRun({ requestId: 'r1' }, 'c1')).toBe(false);
  });

  it('refuses a message that names no request', () => {
    expect(answersThisRun({ conversationId: 'c1' }, 'c1')).toBe(false);
    expect(answersThisRun({ conversationId: 'c1', requestId: '' }, 'c1')).toBe(false);
  });

  it("refuses a message for somebody else's conversation", () => {
    expect(answersThisRun({ conversationId: 'c2', requestId: 'r1' }, 'c1')).toBe(false);
  });

  it('refuses nothing at all', () => {
    expect(answersThisRun(undefined, 'c1')).toBe(false);
  });

  it('accepts one that names both', () => {
    expect(answersThisRun({ conversationId: 'c1', requestId: 'r1' }, 'c1')).toBe(true);
  });
});

describe('tenantScratchDir', () => {
  it('scopes each user to their own subdirectory under DATA_DIR', () => {
    const env = { DATA_DIR: '/data' } as CloudEnv;
    expect(tenantScratchDir(env, 'alice')).toBe(path.resolve('/data', 'tenants', 'alice'));
    expect(tenantScratchDir(env, 'alice')).not.toBe(tenantScratchDir(env, 'bob'));
  });
});

describe('buildMediaSink', () => {
  let dir = '';
  afterEach(async () => {
    if (dir) await fs.rm(dir, { recursive: true, force: true });
    dir = '';
  });

  const setup = async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-cloud-media-'));
    const store = new CloudStore(path.join(dir, 'cloud.db'));
    const env = { DATA_DIR: dir } as CloudEnv;
    const user = store.upsertUser({ provider: 'dev', providerId: 'media', email: null, name: null, avatar: null });
    const convo = store.createConversation(user.id);
    const socket = new FakeSocket();
    const sink = buildMediaSink({ env, store, userId: user.id, conversationId: convo.id, socket });
    return { store, env, user, convo, socket, sink };
  };

  const asset = {
    kind: 'image' as const,
    data: Buffer.from('\x89PNG\r\n\x1a\nfake-image-bytes'),
    mimeType: 'image/png',
    filename: 'cascade-1730000000.png',
    modelId: 'gpt-image-1',
  };

  it('returns a fetchable /api/files/:id path, not a bare filename', async () => {
    const { store, user, sink } = await setup();

    const location = await sink(asset as Parameters<typeof sink>[0]);

    // The model embeds this string as ![alt](location) and the client-side
    // exporter later fetches it. A bare filename resolves to nothing, which is
    // how a generated image vanishes from a .pptx. The URL shape is the SAME
    // for pending and saved media (and the id survives a save), so nothing
    // that renders the transcript has to know which state the asset is in.
    const [media] = store.listPendingMedia(user.id);
    expect(media).toBeDefined();
    expect(location).toBe(`/api/files/${media!.id}`);
    expect(location).not.toBe(asset.filename);
    // …and it matches the route the server actually serves (app.ts).
    expect(location).toMatch(/^\/api\/files\/[A-Za-z0-9._~%-]+$/);
  });

  it('writes the bytes to the tenant temp area and announces them as pending', async () => {
    const { store, env, user, convo, socket, sink } = await setup();

    const before = Date.now();
    const location = await sink(asset as Parameters<typeof sink>[0]);
    const id = location.slice('/api/files/'.length);

    // The locator points at a row that exists and at bytes on disk — a URL
    // shape alone would be a regression if it 404'd.
    expect(store.getPendingMedia(id, user.id)?.name).toBe(asset.filename);
    const onDisk = await fs.readFile(path.join(tenantScratchDir(env, user.id), 'tmp-media', id));
    expect(onDisk.equals(asset.data)).toBe(true);
    // Not in the permanent area at all — nothing to clean up if it expires.
    await expect(fs.readFile(path.join(tenantScratchDir(env, user.id), 'files', id))).rejects.toThrow();

    const events = socket.events.filter((e) => e.event === 'file:created');
    expect(events).toHaveLength(1);
    // Same event as a saved file, flagged so the client can badge it as
    // temporary instead of announcing storage the user never spent.
    expect(events[0]!.payload).toMatchObject({ conversationId: convo.id, pending: true });
    const { expiresAt } = events[0]!.payload as { expiresAt: number };
    expect(expiresAt).toBeGreaterThanOrEqual(before + PENDING_MEDIA_TTL_MS);
    expect(expiresAt).toBeLessThanOrEqual(Date.now() + PENDING_MEDIA_TTL_MS);
  });

  // ── The bug this whole change exists to fix ──
  it('does NOT charge storage quota, or create a files row, at generation time', async () => {
    const { store, user, sink } = await setup();

    expect(store.sumUserFileBytes(user.id)).toBe(0);
    await sink(asset as Parameters<typeof sink>[0]);

    // Generating is not keeping. Until the user presses Save, their metered
    // storage is untouched and their Files list is empty — the old sink
    // charged them the instant the model produced a picture, with no opt-out.
    expect(store.sumUserFileBytes(user.id)).toBe(0);
    expect(store.listFiles(user.id)).toHaveLength(0);
    // The bytes are accounted for, just not against the quota.
    expect(store.sumUserPendingMediaBytes(user.id)).toBe(asset.data.length);
  });

  it('generates media LARGER than the whole free storage cap without failing', async () => {
    // The sharpest form of the regression: 12 MB against a 10 MB free plan.
    // While generation ran checkStorageQuota, this threw and the user got an
    // apology instead of their video — for an asset they had not asked to
    // keep. Quota is now the *save* button's business, so this must succeed
    // and still spend nothing.
    const { store, user, sink } = await setup();
    const huge = { ...asset, data: Buffer.alloc(12 * 1024 * 1024, 7), filename: 'clip.mp4', mimeType: 'video/mp4' };

    const location = await sink(huge as unknown as Parameters<typeof sink>[0]);

    expect(location).toMatch(/^\/api\/files\//);
    expect(store.sumUserFileBytes(user.id)).toBe(0);
    expect(limitsForPlan('free').storageBytes).toBeLessThan(huge.data.length);
  });

  it('still refuses to park unbounded unsaved bytes (the pending allowance)', async () => {
    // Self-expiry bounds how long unmetered bytes live, not how fast they
    // arrive, so there is one ceiling left. It is NOT the storage quota: it is
    // ~6x the free plan's, and nothing here is permanent.
    const { store, user, sink } = await setup();
    const cap = limitsForPlan('free').pendingMediaBytes;
    const big = { ...asset, data: Buffer.alloc(cap + 1, 3) };

    await expect(sink(big as unknown as Parameters<typeof sink>[0])).rejects.toThrow(/unsaved generated media/i);
    expect(store.listPendingMedia(user.id)).toHaveLength(0);
    expect(store.sumUserFileBytes(user.id)).toBe(0);
  });

  it('sweeps expired media before checking the allowance, so yesterday cannot block today', async () => {
    const { store, env, user, sink } = await setup();
    const cap = limitsForPlan('free').pendingMediaBytes;
    // An asset that filled the allowance yesterday and has already expired.
    const stale = store.addPendingMedia({
      userId: user.id, conversationId: null, name: 'old.png', mime: 'image/png',
      size: cap, expiresAt: Date.now() - 1000,
    });
    await fs.mkdir(path.join(tenantScratchDir(env, user.id), 'tmp-media'), { recursive: true });
    await fs.writeFile(path.join(tenantScratchDir(env, user.id), 'tmp-media', stale.id), Buffer.alloc(16));

    await expect(sink(asset as Parameters<typeof sink>[0])).resolves.toMatch(/^\/api\/files\//);

    // The stale asset and its bytes are gone, not merely ignored.
    expect(store.listExpiredPendingMedia(Date.now())).toHaveLength(0);
    await expect(fs.readFile(path.join(tenantScratchDir(env, user.id), 'tmp-media', stale.id))).rejects.toThrow();
  });
});

describe('parseChatRunPayload', () => {
  it('rejects an empty providers array', () => {
    expect(() => parseChatRunPayload({ prompt: 'hi', providers: [] })).toThrow();
  });

  it('rejects an unknown provider type', () => {
    expect(() => parseChatRunPayload({ prompt: 'hi', providers: [{ type: 'not-a-real-provider' }] })).toThrow();
  });

  it('accepts a minimal valid payload', () => {
    const parsed = parseChatRunPayload({ prompt: 'hi', providers: [{ type: 'openai' }] });
    expect(parsed.prompt).toBe('hi');
  });

  it('accepts a maximal real KeyVault config: 4 single-instance types plus 2 Azure deployments', () => {
    // Regression (Codex P2): KeyVault's SELECTABLE_TYPES offers single-instance
    // cloud types (anthropic, openai, gemini, openai-compatible) plus Azure,
    // which alone supports multiple deployments (one array entry each). The
    // plausible maximum is therefore 6 — a config KeyVault will happily save
    // but that used to fail every chat:run at this Zod gate before ever
    // reaching buildCloudConfig. This pins the bound to the real UI.
    const parsed = parseChatRunPayload({
      prompt: 'hi',
      providers: [
        { type: 'anthropic', apiKey: 'k' },
        { type: 'openai', apiKey: 'k' },
        { type: 'gemini', apiKey: 'k' },
        { type: 'openai-compatible', baseUrl: 'http://127.0.0.1:1/v1' },
        { type: 'azure', apiKey: 'k', baseUrl: 'https://a.openai.azure.com', deploymentName: 'dep-a' },
        { type: 'azure', apiKey: 'k', baseUrl: 'https://b.openai.azure.com', deploymentName: 'dep-b' },
      ],
    });
    expect(parsed.providers).toHaveLength(6);
  });

  it('still rejects a providers array beyond the raised bound', () => {
    const providers = Array.from({ length: 8 }, () => ({ type: 'openai' as const, apiKey: 'k' }));
    expect(() => parseChatRunPayload({ prompt: 'hi', providers })).toThrow();
  });

  it('accepts routing controls and rejects out-of-range values', () => {
    const parsed = parseChatRunPayload({
      prompt: 'hi',
      providers: [{ type: 'openai' }],
      routingMode: 'quality',
      forceTier: 'T3',
      webSearch: true,
    });
    expect(parsed.routingMode).toBe('quality');
    expect(parsed.forceTier).toBe('T3');
    expect(parsed.webSearch).toBe(true);
    expect(() =>
      parseChatRunPayload({ prompt: 'hi', providers: [{ type: 'openai' }], forceTier: 'T9' }),
    ).toThrow();
    expect(() =>
      parseChatRunPayload({ prompt: 'hi', providers: [{ type: 'openai' }], routingMode: 'turbo' }),
    ).toThrow();
  });

  it('accepts an on-device complexity hint and rejects an unknown level', () => {
    const parsed = parseChatRunPayload({
      prompt: 'hi',
      providers: [{ type: 'openai' }],
      complexityHint: 'Moderate',
    });
    expect(parsed.complexityHint).toBe('Moderate');
    // Absent by default, and 'Highly Complex' is not a valid client hint.
    expect(parseChatRunPayload({ prompt: 'hi', providers: [{ type: 'openai' }] }).complexityHint).toBeUndefined();
    expect(() =>
      parseChatRunPayload({ prompt: 'hi', providers: [{ type: 'openai' }], complexityHint: 'Highly Complex' }),
    ).toThrow();
  });

  it('accepts a fast-answer flag with an optional pinned model, and normalizes a blank model', () => {
    const parsed = parseChatRunPayload({
      prompt: 'hi',
      providers: [{ type: 'openai' }],
      fastAnswer: true,
      fastAnswerModel: 'gpt-4o-mini',
    });
    expect(parsed.fastAnswer).toBe(true);
    expect(parsed.fastAnswerModel).toBe('gpt-4o-mini');
    // Absent by default; a blank pinned model normalizes to undefined (auto-pick).
    expect(parseChatRunPayload({ prompt: 'hi', providers: [{ type: 'openai' }] }).fastAnswer).toBeUndefined();
    expect(
      parseChatRunPayload({ prompt: 'hi', providers: [{ type: 'openai' }], fastAnswer: true, fastAnswerModel: '' })
        .fastAnswerModel,
    ).toBeUndefined();
    expect(() =>
      parseChatRunPayload({ prompt: 'hi', providers: [{ type: 'openai' }], fastAnswer: 'yes' }),
    ).toThrow();
  });

  it('accepts per-tier params and rejects out-of-range temperature', () => {
    const parsed = parseChatRunPayload({
      prompt: 'hi',
      providers: [{ type: 'openai' }],
      tierParams: { t2: { maxTokens: 2048, temperature: 0.6 } },
    });
    expect(parsed.tierParams?.t2).toEqual({ maxTokens: 2048, temperature: 0.6 });
    // temperature is bounded 0–2; maxTokens must be a positive int.
    expect(() =>
      parseChatRunPayload({ prompt: 'hi', providers: [{ type: 'openai' }], tierParams: { t1: { temperature: 5 } } }),
    ).toThrow();
    expect(() =>
      parseChatRunPayload({ prompt: 'hi', providers: [{ type: 'openai' }], tierParams: { t3: { maxTokens: -1 } } }),
    ).toThrow();
  });

  it('normalizes blank optional provider fields to undefined, not empty strings', () => {
    // A KeyVault form left blank submits '' — some provider SDKs (e.g.
    // `new OpenAI({ apiKey: '' })`) throw on a defined-but-empty key where
    // they'd fall back gracefully on a genuinely absent one, so '' must
    // never reach createCascade as-is.
    const parsed = parseChatRunPayload({
      prompt: 'hi',
      providers: [{ type: 'openai-compatible', baseUrl: 'http://127.0.0.1:1/v1', apiKey: '', model: '' }],
    });
    expect(parsed.providers[0]!.apiKey).toBeUndefined();
    expect(parsed.providers[0]!.model).toBeUndefined();
    expect(parsed.providers[0]!.baseUrl).toBe('http://127.0.0.1:1/v1');
  });
});

describe('runChatTurn (stub-provider integration)', () => {
  let dir: string;
  let store: CloudStore | undefined;
  let stub: StubOpenAIServer | undefined;

  afterEach(async () => {
    store?.close();
    store = undefined;
    // The SDK persists model-perf stats into DATA_DIR with a fire-and-forget
    // save that can still be flushing as we tear down — retry the cleanup a few
    // times so that ENOTEMPTY race doesn't fail the test.
    if (dir) {
      for (let i = 0; i < 4; i++) {
        try { await fs.rm(dir, { recursive: true, force: true }); break; }
        catch { await new Promise((r) => setTimeout(r, 50)); }
      }
    }
    await stub?.close();
    stub = undefined;
  });

  it('runs a full turn against a local OpenAI-compatible stub and persists the transcript', async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-cloud-runs-'));
    store = new CloudStore(path.join(dir, 'cloud.db'));
    stub = await startStubOpenAIServer();

    const env: CloudEnv = {
      PORT: 0,
      SESSION_SECRET: 'x'.repeat(20),
      DATA_DIR: dir,
      WEB_ORIGIN: 'http://localhost:5173',
      OAUTH_REDIRECT_BASE_URL: 'http://localhost:8787',
      GITHUB_CLIENT_ID: undefined,
      GITHUB_CLIENT_SECRET: undefined,
      GOOGLE_CLIENT_ID: undefined,
      GOOGLE_CLIENT_SECRET: undefined,
      CLOUD_DEV_BYPASS: false,
      MAX_COST_PER_RUN_USD: 1,
    };
    const user = store.upsertUser({ provider: 'dev', providerId: 'tester', email: null, name: 'Tester', avatar: null });
    const socket = new FakeSocket();

    // "hello" is pure small talk: the server passes routingPrompt (the bare
    // user text, not the augmented prompt), the small-talk gate fires, and the
    // whole turn is ONE direct model call — no workers, no classifier.
    const payload = parseChatRunPayload({
      prompt: 'hello',
      providers: [{ type: 'openai-compatible', baseUrl: stub.url, apiKey: 'test-key', model: 'stub-model' }],
    });

    const result = await runChatTurn(payload, { env, store, userId: user.id, socket: socket as unknown as import('socket.io').Socket });

    expect(result.conversationId).toBeTruthy();
    expect(result.output).toContain('Hello from the stub model.');

    const messages = store.getMessages(result.conversationId);
    expect(messages.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(messages[0]!.content).toBe('hello');
    expect(messages[1]!.content).toContain('Hello from the stub model.');

    expect(socket.events.some((e) => e.event === 'session:complete')).toBe(true);
    expect(socket.events.some((e) => e.event === 'session:error')).toBe(false);
    expect(socket.events.some((e) => e.event === 'stream:token')).toBe(true);
    // The tab hears of the new chat, and its name, before the run's first word: not
    // only from the closing acknowledgement.
    const named = socket.events.findIndex((e) => e.event === 'run:conversation');
    expect(socket.events[named]?.payload).toEqual({ conversationId: result.conversationId, title: 'Hello' });
    const firstWork = socket.events.findIndex((e) => e.event === 'stream:token' || e.event === 'tier:status');
    expect(named).toBeGreaterThanOrEqual(0);
    expect(named).toBeLessThan(firstWork);

    // The stub server is the only place a key/prompt could have leaked to —
    // confirms the run actually went through the real provider HTTP client.
    expect(stub.requestLog.some((r) => r.includes('models'))).toBe(true);
    expect(stub.requestLog.some((r) => r.includes('chat/completions'))).toBe(true);
    // Small talk must stay a single direct call — a second completion means a
    // worker/classifier snuck back into the greeting path.
    expect(stub.requestLog.filter((r) => r.includes('chat/completions')).length).toBe(1);
  }, 30_000);

  it('edits and regenerations create sibling branches, not overwrites', async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-cloud-runs-'));
    store = new CloudStore(path.join(dir, 'cloud.db'));
    stub = await startStubOpenAIServer();
    const env: CloudEnv = {
      PORT: 0, SESSION_SECRET: 'x'.repeat(20), DATA_DIR: dir, WEB_ORIGIN: 'http://localhost:5173',
      OAUTH_REDIRECT_BASE_URL: 'http://localhost:8787', GITHUB_CLIENT_ID: undefined, GITHUB_CLIENT_SECRET: undefined,
      GOOGLE_CLIENT_ID: undefined, GOOGLE_CLIENT_SECRET: undefined, CLOUD_DEV_BYPASS: false, MAX_COST_PER_RUN_USD: 1,
    };
    const user = store.upsertUser({ provider: 'dev', providerId: 'tester', email: null, name: 'Tester', avatar: null });
    const providers = [{ type: 'openai-compatible' as const, baseUrl: stub.url, apiKey: 'test-key', model: 'stub-model' }];
    const run = (extra: Record<string, unknown>) =>
      runChatTurn(parseChatRunPayload({ providers, ...extra }), {
        env: env!, store: store!, userId: user.id, socket: new FakeSocket() as unknown as import('socket.io').Socket,
      });

    // 1. Initial turn → u1 + a1.
    const first = await run({ prompt: 'first prompt' });
    const cid = first.conversationId;
    const path1 = store.getActivePath(cid);
    expect(path1.map((m) => m.role)).toEqual(['user', 'assistant']);
    const [u1, a1] = path1;

    // 2. Edit u1 → a NEW sibling branch (u1b + a2). The original stays on disk.
    await run({ prompt: 'edited prompt', conversationId: cid, editOfMessageId: u1!.id });
    const path2 = store.getActivePath(cid);
    expect(path2.map((m) => m.content)).toEqual(['edited prompt', expect.stringContaining('Hello from the stub model.')]);
    expect(store.getSiblingIds(u1!.id)).toHaveLength(2); // original + edited, both roots
    expect(store.getMessageById(u1!.id)).not.toBeNull();  // original prompt preserved
    expect(store.getMessageById(a1!.id)).not.toBeNull();  // original answer preserved
    const u1b = path2[0]!;

    // 3. Regenerate the reply under the edited turn → assistant sibling a3.
    await run({ prompt: 'edited prompt', conversationId: cid, regenerateFromUserMessageId: u1b.id });
    const path3 = store.getActivePath(cid);
    // Still exactly one user turn on this branch, with a fresh (regenerated) reply.
    expect(path3.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(path3[0]!.id).toBe(u1b.id);                 // no new user message was created
    expect(store.getSiblingIds(path3[1]!.id)).toHaveLength(2); // two answers under the edited turn
  }, 30_000);

  it('marks the run cancelled and still persists partial output when the signal aborts', async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-cloud-runs-'));
    store = new CloudStore(path.join(dir, 'cloud.db'));
    stub = await startStubOpenAIServer();

    const env: CloudEnv = {
      PORT: 0,
      SESSION_SECRET: 'x'.repeat(20),
      DATA_DIR: dir,
      WEB_ORIGIN: 'http://localhost:5173',
      OAUTH_REDIRECT_BASE_URL: 'http://localhost:8787',
      GITHUB_CLIENT_ID: undefined,
      GITHUB_CLIENT_SECRET: undefined,
      GOOGLE_CLIENT_ID: undefined,
      GOOGLE_CLIENT_SECRET: undefined,
      CLOUD_DEV_BYPASS: false,
      MAX_COST_PER_RUN_USD: 1,
    };
    const user = store.upsertUser({ provider: 'dev', providerId: 'tester', email: null, name: 'Tester', avatar: null });
    const socket = new FakeSocket();
    const payload = parseChatRunPayload({
      prompt: 'hello',
      providers: [{ type: 'openai-compatible', baseUrl: stub.url, apiKey: 'test-key', model: 'stub-model' }],
    });

    // Already-aborted signal: the run resolves (does not throw) with whatever
    // it had, and the result is flagged cancelled so the UI can label it.
    const controller = new AbortController();
    controller.abort();
    const result = await runChatTurn(payload, {
      env, store, userId: user.id, socket: socket as unknown as import('socket.io').Socket, signal: controller.signal,
    });

    expect(result.cancelled).toBe(true);
    // A user turn is always persisted; the run never rejected.
    const messages = store.getMessages(result.conversationId);
    expect(messages[0]!.role).toBe('user');
    expect(socket.events.some((e) => e.event === 'session:error')).toBe(false);
  }, 30_000);

  it('runs successfully when apiKey and model are left blank (KeyVault "optional" fields)', async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-cloud-runs-'));
    store = new CloudStore(path.join(dir, 'cloud.db'));
    stub = await startStubOpenAIServer();

    const env = { DATA_DIR: dir, MAX_COST_PER_RUN_USD: 1 } as CloudEnv;
    const user = store.upsertUser({ provider: 'dev', providerId: 'blank-fields', email: null, name: 'Blank', avatar: null });
    const socket = new FakeSocket();

    // Mirrors exactly what KeyVault used to send before it stopped
    // persisting empty strings: apiKey/model submitted as '' rather than
    // omitted, which made discovery throw and left T3 with no model.
    const payload = parseChatRunPayload({
      prompt: 'hello',
      providers: [{ type: 'openai-compatible', baseUrl: stub.url, apiKey: '', model: '' }],
    });

    const result = await runChatTurn(payload, { env, store, userId: user.id, socket: socket as unknown as import('socket.io').Socket });
    expect(result.output).toContain('Hello from the stub model.');
  }, 30_000);

  it('rejects a conversationId that does not belong to the caller', async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-cloud-runs-'));
    store = new CloudStore(path.join(dir, 'cloud.db'));
    const env = { DATA_DIR: dir, MAX_COST_PER_RUN_USD: 1 } as CloudEnv;

    const alice = store.upsertUser({ provider: 'dev', providerId: 'alice', email: null, name: 'Alice', avatar: null });
    const bob = store.upsertUser({ provider: 'dev', providerId: 'bob', email: null, name: 'Bob', avatar: null });
    const aliceConvo = store.createConversation(alice.id);

    const payload = parseChatRunPayload({
      conversationId: aliceConvo.id,
      prompt: 'hello',
      providers: [{ type: 'openai-compatible', baseUrl: 'http://127.0.0.1:1/v1' }],
    });

    await expect(
      runChatTurn(payload, { env, store, userId: bob.id, socket: new FakeSocket() as unknown as import('socket.io').Socket }),
    ).rejects.toThrow(/Conversation not found/);
  });

  describe('the spend ledger', () => {
    const ledger = (d: string) => {
      const raw = new Database(path.join(d, 'cloud.db'), { readonly: true });
      try {
        return {
          runs: raw.prepare('SELECT id, conversation_id, outcome, tokens FROM spend_ledger').all() as Array<{ id: string; conversation_id: string; outcome: string; tokens: number }>,
          saved: (raw.prepare('SELECT saved_usd FROM spend_ledger').all() as Array<{ saved_usd: number }>).map((r) => r.saved_usd),
          lines: raw.prepare('SELECT tier, model, tokens FROM spend_ledger_models').all() as Array<{ tier: string; model: string; tokens: number }>,
        };
      } finally { raw.close(); }
    };
    const setup = async () => {
      dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-cloud-runs-'));
      store = new CloudStore(path.join(dir, 'cloud.db'));
      stub = await startStubOpenAIServer();
      const env = { DATA_DIR: dir, MAX_COST_PER_RUN_USD: 1 } as CloudEnv;
      const user = store.upsertUser({ provider: 'dev', providerId: 'spender', email: null, name: null, avatar: null });
      const payload = parseChatRunPayload({
        prompt: 'hello',
        providers: [{ type: 'openai-compatible', baseUrl: stub.url, apiKey: 'k', model: 'stub-model' }],
      });
      return { env, user, payload };
    };

    it('records each answered run under its reply, with the model that spent it', async () => {
      const { env, user, payload } = await setup();
      const result = await runChatTurn(payload, { env, store: store!, userId: user.id, socket: new FakeSocket() as unknown as import('socket.io').Socket });

      const reply = store!.getMessages(result.conversationId).find((m) => m.role === 'assistant')!;
      const { runs, lines } = ledger(dir);
      expect(runs).toEqual([{ id: reply.id, conversation_id: result.conversationId, outcome: 'answered', tokens: 9 }]);
      expect(lines).toHaveLength(1);
      expect(lines[0]!.model).toMatch(/stub-model$/);
      expect(lines[0]!.tokens).toBe(9);
      // The reply's /why keeps the same split, so a later back-fill agrees.
      expect(JSON.parse(reply.why!).costByModel[lines[0]!.tier]).toHaveProperty(lines[0]!.model);
    }, 30_000);

    it('records a run the user stopped as stopped', async () => {
      const { env, user, payload } = await setup();
      const controller = new AbortController();
      controller.abort();
      const result = await runChatTurn(payload, {
        env, store: store!, userId: user.id, socket: new FakeSocket() as unknown as import('socket.io').Socket, signal: controller.signal,
      });
      const replies = store!.getMessages(result.conversationId).filter((m) => m.role === 'assistant');
      expect(replies).toHaveLength(1);
      expect(ledger(dir).runs.map((r) => [r.id, r.outcome])).toEqual([[replies[0]!.id, 'stopped']]);
    }, 30_000);

    it('still records what a run spent when it fails after its calls', async () => {
      const { env, user, payload } = await setup();
      // The model answered (and billed); saving the reply is what fails.
      const save = store!.addMessage.bind(store!);
      vi.spyOn(store!, 'addMessage').mockImplementation((input) => {
        if (input.role === 'assistant') throw new Error('disk full');
        return save(input);
      });
      await expect(
        runChatTurn(payload, { env, store: store!, userId: user.id, socket: new FakeSocket() as unknown as import('socket.io').Socket }),
      ).rejects.toThrow(/disk full/);

      const { runs, lines } = ledger(dir);
      expect(runs).toHaveLength(1);
      expect(runs[0]).toMatchObject({ outcome: 'failed', tokens: 9 });
      expect(lines.map((l) => l.tokens)).toEqual([9]);
    }, 30_000);

    it('keeps what a failed run\'s cheaper tiers saved', async () => {
      const { env, user, payload } = await setup();
      // One stub model serves every tier here, so nothing is saved on its own;
      // the router's figure is what the ledger has to keep.
      const { CascadeRouter } = await import('#cascade-ai');
      vi.spyOn(CascadeRouter.prototype, 'getDelegationSavings').mockReturnValue({ savedUsd: 0.04, savedPct: 80, counterfactualUsd: 0.05 });
      const save = store!.addMessage.bind(store!);
      vi.spyOn(store!, 'addMessage').mockImplementation((input) => {
        if (input.role === 'assistant') throw new Error('disk full');
        return save(input);
      });
      await expect(
        runChatTurn(payload, { env, store: store!, userId: user.id, socket: new FakeSocket() as unknown as import('socket.io').Socket }),
      ).rejects.toThrow(/disk full/);
      expect(ledger(dir).saved).toEqual([0.04]);
    }, 30_000);
  });

  it('blocks a run once the daily limit is hit, without creating a conversation or a stray message', async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-cloud-runs-'));
    store = new CloudStore(path.join(dir, 'cloud.db'));
    const env = { DATA_DIR: dir, MAX_COST_PER_RUN_USD: 1 } as CloudEnv;
    const user = store.upsertUser({ provider: 'dev', providerId: 'quota-user', email: null, name: null, avatar: null });

    // free plan's daily cap — see entitlements.ts.
    for (let i = 0; i < 20; i++) store.incrementUsage(user.id, new Date().toISOString().slice(0, 10));

    const payload = parseChatRunPayload({
      prompt: 'hello',
      providers: [{ type: 'openai-compatible', baseUrl: 'http://127.0.0.1:1/v1' }],
    });

    await expect(
      runChatTurn(payload, { env, store, userId: user.id, socket: new FakeSocket() as unknown as import('socket.io').Socket }),
    ).rejects.toThrow(/Daily run limit reached/);

    expect(store.listConversations(user.id)).toEqual([]);
  });
});

describe('ChatRunPayloadSchema — a client that predates a provider removal', () => {
  it('ignores a retired provider instead of rejecting the whole run', () => {
    // A browser tab open across the rollout keeps sending its in-memory list
    // until the page is reloaded, and the localStorage migration only runs in
    // freshly loaded assets. Rejecting the payload breaks every run from that
    // tab even though it also carries a usable provider.
    const parsed = parseChatRunPayload({
      prompt: 'hi',
      providers: [
        { type: 'github-models', apiKey: 'dead' },
        { type: 'anthropic', apiKey: 'sk-real' },
      ],
    });
    expect(parsed.providers.map((p) => p.type)).toEqual(['anthropic']);
  });

  it('still rejects a payload whose only provider was retired', () => {
    // Filtering happens before .min(1), so "nothing usable left" is still an
    // error — the run genuinely has nothing to execute with.
    expect(() => parseChatRunPayload({
      prompt: 'hi',
      providers: [{ type: 'github-models', apiKey: 'dead' }],
    })).toThrow();
  });
});

describe('sanitiseEscalationNote — guidance comes back from a client', () => {
  it('keeps an ordinary note untouched', () => {
    expect(sanitiseEscalationNote('only the public repos')).toBe('only the public repos');
  });

  it('bounds what one decision can append to the next prompt', () => {
    // I argued this needed no bound, because the note is typed by the person at
    // the keyboard rather than arriving from an untrusted client. That is not a
    // distinction the server can make: both arrive as `escalation:decide` on a
    // socket, so "entered through our UI" is a claim about the sender and not a
    // fact about the data. The only ceiling was Socket.IO's ~2MB frame, and T2
    // appends this straight onto the retry prompt.
    expect(sanitiseEscalationNote('x'.repeat(50_000))).toHaveLength(2_000);
  });

  it('is nothing at all when there is nothing to say', () => {
    // Distinct from an empty string, which would reach T2 as a guidance note
    // that says nothing — a retry claiming to be guided by silence.
    expect(sanitiseEscalationNote('   ')).toBeUndefined();
    expect(sanitiseEscalationNote('')).toBeUndefined();
    expect(sanitiseEscalationNote(undefined)).toBeUndefined();
  });

  it('refuses a value that is not text rather than coercing it', () => {
    // A number or an object becomes a plausible-looking instruction the moment
    // it is interpolated into a prompt.
    expect(sanitiseEscalationNote(42)).toBeUndefined();
    expect(sanitiseEscalationNote({ note: 'nested' })).toBeUndefined();
    expect(sanitiseEscalationNote(null)).toBeUndefined();
  });

  it('trims before measuring, so padding cannot spend the budget', () => {
    expect(sanitiseEscalationNote(`${' '.repeat(5_000)}retry with the archive included`))
      .toBe('retry with the archive included');
  });
});

// With no embeddings-capable key, an over-budget corpus used to be injected
// whole. That was survivable only because ingestion had already cut every
// document at 200,000 characters — an accident, not a design. With the cut
// removed, this path is what stands between a 5 MB PDF and a 200k-token window.
describe('documents with no embeddings key', () => {
  const payloadFor = (docs: number) => parseChatRunPayload({
    prompt: 'what does the contract say about termination?',
    // A chat-capable key with no embeddings support: enough to run, not enough
    // to retrieve. This is the state the branch exists for.
    providers: [{ type: 'anthropic', apiKey: 'sk-ant-test' }],
    ...(docs ? {} : {}),
  });

  it('trims to the run budget instead of injecting the whole corpus', async () => {
    const socket = new FakeSocket();
    // Far past any real window: 4 million characters across two documents.
    const big = 'lorem ipsum dolor sit amet. '.repeat(75_000);
    const docSources = [
      { sourceId: 'a', filename: 'contract.pdf', text: big },
      { sourceId: 'b', filename: 'appendix.pdf', text: big },
    ];

    const out = await resolveDocuments(
      docSources,
      payloadFor(2),
      {} as never,
      'user-1',
      'convo-1',
      socket as never,
    );

    expect(out, 'both documents still reach the run').toHaveLength(2);
    const kept = out.reduce((n, d) => n + d.text.length, 0);
    expect(kept, 'and together they are far smaller than the corpus').toBeLessThan(big.length);
    // Each gets an equal share rather than the first swallowing the budget.
    expect(out[0]!.text.length, 'the share is equal').toBe(out[1]!.text.length);
    expect(out[0]!.text.startsWith('lorem ipsum'), 'kept from the head of the file').toBe(true);

    const notice = socket.events.find((e) => e.event === 'knowledge:retrieved');
    expect(notice, 'the user is told what happened').toBeTruthy();
    const p = notice!.payload as { mode?: string; keptChars?: number; totalChars?: number };
    expect(p.mode).toBe('nokey');
    // The notice reports the real numbers, so the UI cannot claim the whole
    // text was included when it was not — which is what it used to say.
    expect(p.keptChars).toBe(kept);
    expect(p.totalChars).toBe(big.length * 2);
    expect(p.keptChars!).toBeLessThan(p.totalChars!);
  });

  it('leaves a small corpus alone', async () => {
    const socket = new FakeSocket();
    const out = await resolveDocuments(
      [{ sourceId: 'a', filename: 'note.txt', text: 'a short note' }],
      payloadFor(1),
      {} as never,
      'user-1',
      'convo-1',
      socket as never,
    );
    expect(out[0]!.text, 'nothing to trim, nothing trimmed').toBe('a short note');
    expect(socket.events.find((e) => e.event === 'knowledge:retrieved'), 'and no notice').toBeFalsy();
  });
});

// The no-embeddings-key path above was the FIRST door to get a budget, not the
// only one that needed it. Three more inject a corpus without retrieval, and
// each is reached only once the corpus is already known not to fit: a fast
// answer (planning returns `cag` for it without consulting size at all), a
// search that returns nothing, and a retrieval error. Every one of them
// answered with the whole corpus, and every one was safe only for as long as
// ingestion truncated at 200,000 characters. These pin the rule at each door
// rather than at the one that was reported.
describe('documents injected without retrieval', () => {
  // Big enough that no real context window holds it.
  const big = 'lorem ipsum dolor sit amet. '.repeat(75_000);
  const twoBigDocs = () => [
    { sourceId: 'a', filename: 'contract.pdf', text: big },
    { sourceId: 'b', filename: 'appendix.pdf', text: big },
  ];
  const noticeOf = (socket: FakeSocket) => socket.events
    .find((e) => e.event === 'knowledge:retrieved')?.payload as
      { mode?: string; keptChars?: number; totalChars?: number } | undefined;

  const boundedAndReported = (out: Array<{ text: string }>, socket: FakeSocket, mode: string) => {
    const kept = out.reduce((n, d) => n + d.text.length, 0);
    expect(kept, 'the corpus is bounded, not injected whole').toBeLessThan(big.length * 2);
    expect(out[0]!.text.length, 'each document gets an equal share').toBe(out[1]!.text.length);
    const notice = noticeOf(socket);
    expect(notice, 'and the user is told').toBeTruthy();
    expect(notice!.mode, 'with the reason, because the remedy differs').toBe(mode);
    expect(notice!.keptChars).toBe(kept);
    expect(notice!.totalChars).toBe(big.length * 2);
  };

  // planRetrieval returns `cag` unconditionally when fastAnswer is set, so
  // resolveDocuments never reaches the retrieval branch at all here.
  it('bounds an over-budget corpus on a fast answer', async () => {
    const socket = new FakeSocket();
    const out = await resolveDocuments(
      twoBigDocs(),
      parseChatRunPayload({
        prompt: 'what does the contract say about termination?',
        providers: [{ type: 'openai', apiKey: 'sk-test' }],
        fastAnswer: true,
      }),
      {} as never, 'user-1', 'convo-1', socket as never,
    );
    expect(out, 'both documents still reach the run').toHaveLength(2);
    boundedAndReported(out, socket, 'fast');
  });

  it('leaves a small corpus alone on a fast answer too', async () => {
    const socket = new FakeSocket();
    const out = await resolveDocuments(
      [{ sourceId: 'a', filename: 'note.txt', text: 'a short note' }],
      parseChatRunPayload({
        prompt: 'summarise this',
        providers: [{ type: 'openai', apiKey: 'sk-test' }],
        fastAnswer: true,
      }),
      {} as never, 'user-1', 'convo-1', socket as never,
    );
    expect(out[0]!.text, 'a fast answer still reads what it was given').toBe('a short note');
    expect(noticeOf(socket), 'and says nothing about it').toBeUndefined();
  });

  // The remaining door: the index answered, and answered with nothing. Reached
  // with a store that reports the sources already indexed — so no embedding
  // round-trip is needed to get there — and returns no hits from either search.
  // The embedder points at a closed port, which `Retriever.search` catches and
  // degrades to lexical-only exactly as it would on a provider hiccup, so this
  // touches no network.
  it('bounds the corpus when the search comes back empty', async () => {
    const socket = new FakeSocket();
    const store = {
      getVectorStore: () => ({
        upsert() {},
        hasSource: () => true,
        lexicalSearch: () => [],
        denseSearch: () => [],
        deleteSource() {},
      }),
    } as never;
    const out = await resolveDocuments(
      twoBigDocs(),
      parseChatRunPayload({
        prompt: 'what does the contract say about termination?',
        providers: [{ type: 'openai', apiKey: 'sk-test', baseUrl: 'http://127.0.0.1:1/v1' }],
      }),
      store, 'user-1', 'convo-1', socket as never,
    );
    expect(out, 'both documents still reach the run').toHaveLength(2);
    boundedAndReported(out, socket, 'degraded');
  });

  it('bounds the corpus when retrieval fails outright', async () => {
    const socket = new FakeSocket();
    // An embeddings-capable provider, so the rag branch is entered, with a
    // store that throws the moment it is touched — an embeddings outage, an
    // indexing failure, a vector store that will not answer.
    const store = {
      getVectorStore() { throw new Error('vector store unavailable'); },
    } as never;
    const out = await resolveDocuments(
      twoBigDocs(),
      parseChatRunPayload({
        prompt: 'what does the contract say about termination?',
        providers: [{ type: 'openai', apiKey: 'sk-test' }],
      }),
      store, 'user-1', 'convo-1', socket as never,
    );
    expect(out, 'both documents still reach the run').toHaveLength(2);
    boundedAndReported(out, socket, 'degraded');
  });
});


// An equal share is fair and mostly empty: it gives a long report the same room
// as a one-line note and discards what the note never wanted.
describe('allowances', () => {
  const total = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

  it('gives a long document the room the short ones did not use', () => {
    // Nine documents of one character and one large. An equal split would hand
    // the large document 100 of a 1000 budget and waste ~891.
    const lengths = [...Array(9).fill(1), 10_000];
    const room = allowances(lengths, 1000);
    expect(room.slice(0, 9), 'the short ones take exactly what they are').toEqual(Array(9).fill(1));
    expect(room[9], 'and the rest goes where it can be used').toBe(991);
    expect(total(room)).toBeLessThanOrEqual(1000);
  });

  it('divides equally when every document wants more than its share', () => {
    // The floor is a guarantee against the others, so this is the old
    // behaviour exactly — nothing to redistribute.
    expect(allowances([5000, 5000, 5000], 900)).toEqual([300, 300, 300]);
  });

  it('never gives a document more than it has', () => {
    const room = allowances([10, 20, 30], 10_000);
    expect(room).toEqual([10, 20, 30]);
  });

  it('starves nobody: every document keeps at least its equal share', () => {
    const lengths = [1, 2, 3, 400_000, 500_000];
    const room = allowances(lengths, 1000);
    const equal = Math.floor(1000 / lengths.length);
    for (let i = 0; i < lengths.length; i++) {
      expect(room[i]!, `document ${i}`).toBeGreaterThanOrEqual(Math.min(lengths[i]!, equal));
    }
  });

  it('spends the budget when it can', () => {
    const room = allowances([1, 1, 100_000], 999);
    expect(total(room), 'not 3 documents x 333 with 664 thrown away').toBe(999);
  });

  it('handles the degenerate inputs without inventing room', () => {
    expect(allowances([], 1000)).toEqual([]);
    expect(allowances([100, 100], 0)).toEqual([0, 0]);
    expect(allowances([100, 100], 1)).toEqual([0, 0]);
  });
});


// The retriever serializes indexing attempts per source, and that lock is worth
// having only if every caller enters it. `resolveDocuments` used to ask
// `isIndexed` itself and skip `index()` whenever rows already existed — which
// is precisely the question the lock exists to make unsafe to ask from outside:
// rows exist from the moment the FIRST slice commits, long before the attempt
// that wrote them knows whether it will finish.
describe('documents another run is still indexing', () => {
  const NS = 'user-1';
  // 127.0.0.1:1 is closed, so the run\'s own embedder fails the instant it is
  // used and the retrieval branch degrades: nothing here touches the network.
  const providers = [
    { type: 'openai', apiKey: 'sk-test', baseUrl: 'http://127.0.0.1:1/v1' },
  ] as ProviderConfig[];

  it('waits for an in-flight attempt instead of answering from rows it is about to roll back', async () => {
    const runEmbedModel = embedderFromProviders(providers)!.model;

    // One store behind both the writer below and the run under test, so the run
    // sees exactly the rows the writer has committed so far — and stops seeing
    // them when the writer takes them back.
    type Row = { ns: string; src: string; id: string; text: string; model: string };
    const rows: Row[] = [];
    // What each search saw. A search that ran while the writer still held rows
    // is a search that read a half-written index.
    const searchedOver: number[] = [];
    const shared = {
      upsert(records: Array<{ chunk: Chunk }>, model: string) {
        for (const r of records) {
          // The namespace rides in `meta`, exactly as the SQLite store reads it.
          const ns = String(r.chunk.meta?.['namespace'] ?? '');
          rows.push({ ns, src: r.chunk.sourceId, id: r.chunk.id, text: r.chunk.text, model });
        }
      },
      hasSource: (ns: string, src: string, model: string) =>
        rows.some((r) => r.ns === ns && r.src === src && r.model === model),
      deleteSource(ns: string, src: string) {
        for (let i = rows.length - 1; i >= 0; i--) {
          if (rows[i]!.ns === ns && rows[i]!.src === src) rows.splice(i, 1);
        }
      },
      lexicalSearch(_q: string, opts: { namespace: string }): ScoredChunk[] {
        searchedOver.push(rows.length);
        return rows.filter((r) => r.ns === opts.namespace).slice(0, 5)
          .map((r, i) => ({ id: r.id, sourceId: r.src, ord: i, text: r.text, score: 1 }));
      },
      denseSearch: (): ScoredChunk[] => [],
    };

    // A writer that gets its first slice down and then stalls, still holding
    // the lock, before the failure that rolls all of it back.
    let stall!: () => void;
    const stalled = new Promise<void>((resolve) => { stall = resolve; });
    let embedCalls = 0;
    const writerEmbedder = {
      model: runEmbedModel, dims: 4,
      async embed(texts: string[]) {
        embedCalls++;
        if (embedCalls === 1) return texts.map(() => [1, 0, 0, 0]);
        await stalled;
        throw new Error('provider went away');
      },
    };
    const writer = new Retriever(writerEmbedder, shared as never)
      .index(NS, 'a', Array.from({ length: 600 }, (_, i) => ({ text: `chunk ${i}`, ord: i })))
      .catch((e: unknown) => e);

    // From here the source looks indexed to anyone who asks the store rather
    // than the lock — which is the state the old pre-check answered out of.
    await vi.waitFor(() => expect(rows.length).toBeGreaterThan(0));
    expect(shared.hasSource(NS, 'a', runEmbedModel), 'the store says the source is there').toBe(true);

    const socket = new FakeSocket();
    let settled = false;
    const run = resolveDocuments(
      [{ sourceId: 'a', filename: 'contract.pdf', text: 'lorem ipsum dolor sit amet. '.repeat(75_000) }],
      parseChatRunPayload({ prompt: 'what does the contract say about termination?', providers }),
      { getVectorStore: () => shared } as never,
      NS, 'convo-1', socket as never,
    ).then((out) => { settled = true; return out; });

    // Every chance to answer early.
    await new Promise((r) => setTimeout(r, 50));
    expect(settled, 'the run waits for the writer instead of reading past it').toBe(false);

    stall();
    await writer;
    expect(rows, 'and the writer took its half-written rows back with it').toHaveLength(0);

    const out = await run;
    expect(searchedOver.filter((n) => n > 0), 'nothing was ever searched out of a partial index').toEqual([]);
    expect(out, 'and the document still reaches the run').toHaveLength(1);
    const notice = socket.events.find((e) => e.event === 'knowledge:retrieved')?.payload as { mode?: string };
    expect(notice?.mode, 'by the degraded door, which says so').toBe('degraded');
  });
});

// Indexing a newly attached document is the longest uninterruptible stretch in
// a run: near the 25M-character ceiling it is ~12,500 chunks and well over a
// hundred paid embedding requests. The run signal reached `cascade.run()` and
// nothing before it, so Stop bought none of that back — the run kept embedding
// to completion while the UI sat unable to finish a turn already cancelled.
describe('documents when the run is stopped', () => {
  const providers = [
    { type: 'openai', apiKey: 'sk-test', baseUrl: 'http://127.0.0.1:1/v1' },
  ] as ProviderConfig[];

  it('indexes nothing and returns nothing once the run is cancelled', async () => {
    const socket = new FakeSocket();
    const controller = new AbortController();
    controller.abort();

    let embedded = false;
    const store = {
      getVectorStore: () => ({
        upsert() { embedded = true; },
        hasSource: () => false,
        deleteSource() {},
        lexicalSearch: (): ScoredChunk[] => [],
        denseSearch: (): ScoredChunk[] => [],
      }),
    } as never;

    const big = 'lorem ipsum dolor sit amet. '.repeat(75_000);
    const out = await resolveDocuments(
      [
        { sourceId: 'a', filename: 'contract.pdf', text: big },
        { sourceId: 'b', filename: 'appendix.pdf', text: big },
      ],
      parseChatRunPayload({ prompt: 'what does the contract say about termination?', providers }),
      store, 'user-1', 'convo-1', socket as never, controller.signal,
    );

    expect(out, 'no documents for a turn the user stopped').toEqual([]);
    expect(embedded, 'and nothing was embedded on the way out').toBe(false);
    expect(
      socket.events.find((e) => e.event === 'knowledge:retrieved'),
      'no retrieval notice either — a cancelled run is not a degraded one',
    ).toBeUndefined();
  });
});

describe('browserAllowanceFor — a run\u2019s claim on its owner\u2019s browser sessions', () => {
  let dir = '';
  let store: CloudStore | undefined;
  afterEach(async () => { store?.close(); store = undefined; if (dir) await fs.rm(dir, { recursive: true, force: true }); });

  it('gives each claim its own give-back, which returns that claim once', async () => {
    // Two opens at once, as runs sharing an allowance can: a single "last
    // claimed" give-back let the second claim overwrite the first, so the
    // second return found nothing and a session that never opened stayed spent.
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-cloud-allowance-'));
    store = new CloudStore(path.join(dir, 'cloud.db'));
    const user = store.upsertUser({ provider: 'dev', providerId: 'allow', email: null, name: null, avatar: null });
    const today = new Date().toISOString().slice(0, 10);
    const allowance = browserAllowanceFor(store, user.id);

    const first = allowance.take();
    const second = allowance.take();
    expect(store.getBrowserSessions(user.id, today)).toBe(2);
    if (!('giveBack' in first) || !('giveBack' in second)) throw new Error('both should be claims');

    first.giveBack();
    first.giveBack();
    expect(store.getBrowserSessions(user.id, today), 'the first, once').toBe(1);
    second.giveBack();
    expect(store.getBrowserSessions(user.id, today), 'and the second, which was not lost').toBe(0);
  });

  it('refuses in the plan\u2019s words once the day\u2019s sessions are gone', async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-cloud-allowance-'));
    store = new CloudStore(path.join(dir, 'cloud.db'));
    const user = store.upsertUser({ provider: 'dev', providerId: 'allow', email: null, name: null, avatar: null });
    const allowance = browserAllowanceFor(store, user.id);
    for (let i = 0; i < 5; i++) expect(allowance.take()).toHaveProperty('giveBack');
    expect(allowance.take()).toEqual({ refusal: expect.stringContaining('browser sessions') });
  });
});

// Each reply keeps the tree its run showed, so a finished answer can fold it open.
describe('traceStatus', () => {
  it('keeps each agent as it last reported, in the order they first appeared', () => {
    const t = new Map<string, TraceNode>();
    traceStatus(t, { tierId: 'T2-1', role: 't2', label: 'Pricing', model: 'openai:gpt-mid', status: 'ACTIVE' });
    traceStatus(t, { tierId: 'T3-1', role: 'T3', label: 'fetch pricing pages', status: 'ACTIVE' });
    traceStatus(t, { tierId: 'T2-1', status: 'COMPLETED' });
    expect([...t.values()]).toEqual([
      { id: 'T2-1', role: 'T2', label: 'Pricing', model: 'openai:gpt-mid', status: 'COMPLETED' },
      { id: 'T3-1', role: 'T3', label: 'fetch pricing pages', status: 'ACTIVE' },
    ]);
  });

  it('stays small: later agents past the cap are dropped and long labels are cut', () => {
    const t = new Map<string, TraceNode>();
    for (let i = 0; i < MAX_TRACE_NODES + 5; i++) traceStatus(t, { tierId: `T3-${i}`, role: 'T3', label: 'x'.repeat(500) });
    expect(t.size).toBe(MAX_TRACE_NODES);
    expect(t.has('T3-0')).toBe(true);
    expect(t.has(`T3-${MAX_TRACE_NODES}`)).toBe(false);
    expect(t.get('T3-0')!.label).toHaveLength(140);
    // An agent already in the trace still updates once the cap is reached.
    traceStatus(t, { tierId: 'T3-0', status: 'COMPLETED' });
    expect(t.get('T3-0')!.status).toBe('COMPLETED');
  });

  it('leaves out the run\'s summary-only root completion, which repeats the real root agent', () => {
    const t = new Map<string, TraceNode>();
    traceStatus(t, { tierId: 'T2-7f3a', role: 'T2', label: 'Direct Task', model: 'openai:gpt-mid', status: 'ACTIVE' });
    traceStatus(t, { tierId: 'T3-1', role: 'T3', label: 'draft the table', status: 'COMPLETED' });
    traceStatus(t, { tierId: 'T2-7f3a', status: 'COMPLETED' });
    // Cascade.run() then closes a Moderate run with this, under a fixed id.
    traceStatus(t, { tierId: 't2-root', status: 'COMPLETED', role: 'T2' });
    traceStatus(t, { tierId: 't3-root', status: 'COMPLETED', role: 'T3' });
    expect([...t.keys()]).toEqual(['T2-7f3a', 'T3-1']);
  });

  it('ignores an event with no agent id', () => {
    const t = new Map<string, TraceNode>();
    traceStatus(t, { role: 'T1', status: 'ACTIVE' });
    traceStatus(t, null);
    expect(t.size).toBe(0);
  });
});

// A provider that reports no usage left both tallies empty, so no tier was
// named — and the receipt fell back to "Cascade" for a one-tier run.
describe('primaryTierOf', () => {
  it('ranks by tokens, then cost, then names the one tier that served the run', () => {
    expect(primaryTierOf({ T1: 10, T3: 90 }, {})).toBe('T3');
    expect(primaryTierOf({}, { T1: 0.02, T2: 0.01 })).toBe('T1');
    expect(primaryTierOf({}, {}, { T3: 'openai-compatible:stub-model' })).toBe('T3');
    // Several tiers and nothing to rank them by: none is named.
    expect(primaryTierOf({}, {}, { T1: 'a', T3: 'b' })).toBeNull();
  });
});

describe('traceThinking', () => {
  it('keeps each finished call\'s thinking on its agent, through later status updates', () => {
    const t = new Map<string, TraceNode>();
    traceStatus(t, { tierId: 'T3-1', role: 't3', label: 'Read', status: 'ACTIVE' });
    traceThinking(t, { tierId: 'T3-1', role: 'T3', call: 1, text: 'partial', done: false });
    traceThinking(t, { tierId: 'T3-1', role: 'T3', call: 1, text: ' first look ', done: true });
    traceThinking(t, { tierId: 'T3-1', role: 'T3', call: 2, text: 'second', done: true });
    traceStatus(t, { tierId: 'T3-1', status: 'COMPLETED' });
    expect(t.get('T3-1')).toEqual({ id: 'T3-1', role: 'T3', label: 'Read', status: 'COMPLETED', thinking: 'first look\n\nsecond' });
  });

  it('starts an agent it has not seen and ignores empty or unnamed thinking', () => {
    const t = new Map<string, TraceNode>();
    traceThinking(t, { tierId: 'T1-a', role: 't1', call: 1, text: 'plan', done: true });
    traceThinking(t, { tierId: 'T1-b', call: 1, text: '   ', done: true });
    traceThinking(t, { call: 1, text: 'x', done: true });
    expect([...t.values()]).toEqual([{ id: 'T1-a', role: 'T1', status: 'ACTIVE', thinking: 'plan' }]);
  });

  it('keeps the latest thinking when an agent thinks past its allowance', () => {
    const t = new Map<string, TraceNode>();
    traceThinking(t, { tierId: 'a', role: 'T3', call: 1, text: 'x'.repeat(MAX_TRACE_THINKING), done: true });
    traceThinking(t, { tierId: 'a', role: 'T3', call: 2, text: 'the end', done: true });
    const kept = t.get('a')!.thinking!;
    expect(kept.length).toBe(MAX_TRACE_THINKING);
    expect(kept.startsWith('…')).toBe(true);
    expect(kept.endsWith('the end')).toBe(true);
  });

  it('cuts thinking across the saved tree once the whole allowance is spent', () => {
    const t = new Map<string, TraceNode>();
    const per = MAX_TRACE_THINKING - 10;
    const agents = Math.ceil(MAX_TRACE_THINKING_TOTAL / per) + 2;
    for (let i = 0; i < agents; i++) traceThinking(t, { tierId: `n${i}`, role: 'T3', call: 1, text: 'y'.repeat(per), done: true });
    const saved = traceForReport(t);
    expect(saved).toHaveLength(agents);
    expect(saved.reduce((n, s) => n + (s.thinking?.length ?? 0), 0)).toBeLessThanOrEqual(MAX_TRACE_THINKING_TOTAL);
    expect(saved[agents - 1]!.thinking).toBeUndefined();
    expect(saved[0]!.thinking).toHaveLength(per);
  });
});
