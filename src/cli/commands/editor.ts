// ─────────────────────────────────────────────
//  Cascade AI — `cascade editor`: answers for an editor's extension on this computer
// ─────────────────────────────────────────────
//
//  The VS Code extension can run Cascade here instead of on cascadeai.in, with what is set up
//  on this computer: provider keys, a ChatGPT plan, GitHub Copilot, Ollama. It starts this
//  command and talks to it over its input and output, one JSON object a line. There is no port
//  and no key: only the program that started it can reach it, and it ends with that program.
//
//    in   { v: 1, t: 'status' }                 what is set up here; no model is called
//         { v: 1, t: 'models' }                 the models that can be chosen; none is called
//         { v: 1, t: 'run', body }              the body the extension would send to /v1
//         { v: 1, t: 'workspace', key, frame }  what the run asked of the open project
//         the end of the input                  stop
//    out  { v: 1, t: 'status', … } or { v: 1, t: 'models', … }
//         { v: 1, t: 'frame', frame }           a frame as /v1 streams it
//         { v: 1, t: 'end' }
//
//  A run here may do what one on the website may: read the open project where its user let it
//  (the extension decides what of it can be read), and search the web. It has no shell, writes
//  no file, and starts none of the user's MCP servers or hooks. Sign-ins and keys stay in this
//  program and are never written to its output.

import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { z } from 'zod';
import type { CascadeConfig, CascadeRunOptions, CascadeRunResult, ConversationMessage, ProviderConfig } from '../../types.js';
import { CASCADE_VERSION, OLLAMA_BASE_URL } from '../../constants.js';
import { readConnection } from '../../mcp/directory.js';
import { ConfigManager, hasUsableProvider } from '../../config/index.js';
import { globalDir } from '../../config/project-state.js';
import { Cascade } from '../../core/cascade.js';
import { azureModelForDeployment } from '../../providers/azure.js';
import { CascadeRouter } from '../../core/router/index.js';
import { SpendLog } from '../../core/router/spending.js';
import { skillOffers } from '../../skills/catalog.js';
import { AnswerStream, reconcileStream } from '../../editor/answer-stream.js';
import { AppWorkspaceError, AppWorkspaces, projectGuidance } from '../../editor/app-workspace.js';
import { answeringModel, chosenSearch, EditorSettingsSchema, isModelRefusal, tierModels } from '../../editor/run-settings.js';
import { RunActivity } from '../../editor/run-activity.js';
import type { BaseTool } from '../../tools/base.js';
import { withoutReasoning } from '../../utils/reasoning.js';
import { cliProviderText, explainStartupError } from '../net-error.js';

const Body = z.object({
  model: z.enum(['cascade', 'cascade-fast', 'cascade-quality']),
  messages: z.array(z.object({ role: z.enum(['system', 'user', 'assistant']), content: z.string() })).min(1),
  cascade: EditorSettingsSchema.optional(),
  // Only VS Code on this computer can request these. Never forwarded to /v1.
  readApps: z.array(z.string().max(40)).max(10).optional(),
  /** Keys that the extension keeps. For a computer where nothing is set up. */
  providers: z.array(z.object({
    type: z.enum(['anthropic', 'openai', 'gemini', 'openrouter', 'openai-compatible']), apiKey: z.string().min(1), baseUrl: z.string().url().optional(),
  })).max(7).optional(),
}).refine((b) => b.messages.at(-1)!.role === 'user' && b.messages.at(-1)!.content.trim(), 'The last message has to be the user\'s.');

export type EditorBody = z.infer<typeof Body>;

/** The part of Cascade a run here uses: a fake stands in for it in tests. */
export interface EditorCascade {
  init(): Promise<void>;
  run(options: CascadeRunOptions): Promise<CascadeRunResult>;
  on(event: string, fn: (...args: never[]) => void): unknown;
  addRemoteTools(tools: readonly BaseTool[]): string[];
  close(): Promise<void>;
}

export interface EditorDeps {
  loadConfig(): Promise<CascadeConfig>;
  createCascade(config: CascadeConfig): EditorCascade;
  ollamaAnswers(baseUrl: string | undefined): Promise<boolean>;
  /** Those the providers list. Asks each for its list, which costs nothing. */
  models(config: CascadeConfig): Promise<Array<{ provider: string; id: string; name: string }>>;
  input: NodeJS.ReadableStream;
  /** One line of output. */
  out(line: string): void;
  /** Once all of the output has gone out: only on Linux does writing to a pipe wait for that. */
  flushed(): Promise<void>;
  /** How long a stopped run may take to wind down. */
  windDownMs?: number;
}

/** A folder of its own, and an empty one: a run here belongs to no project, so no project's settings apply to it. */
function ownFolder(): string {
  const dir = path.join(globalDir(), 'editor');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

export function defaultEditorDeps(): EditorDeps {
  // Whatever else writes to the output would stand between the lines.
  const write = process.stdout.write.bind(process.stdout);
  process.stdout.write = process.stderr.write.bind(process.stderr) as typeof process.stdout.write;
  // Whoever asked may be gone. What is left to say is then for nobody.
  process.stdout.on('error', () => undefined);
  const folder = ownFolder();
  return {
    loadConfig: async () => {
      const cm = new ConfigManager(folder);
      await cm.load({ refuseHeld: true });
      return cm.getConfig();
    },
    createCascade: (config) => {
      // No record of what was asked: the extension keeps its chats, and says where.
      const cascade = new Cascade(config, folder, undefined, { keepRecord: false });
      cascade.getRouter().setSpending(SpendLog.ofThisComputer().for());
      return cascade as unknown as EditorCascade;
    },
    ollamaAnswers: async (baseUrl = OLLAMA_BASE_URL) => {
      try { return (await fetch(new URL('/api/tags', baseUrl), { signal: AbortSignal.timeout(1_000) })).ok; } catch { return false; }
    },
    models: async (config) => {
      // Azure has no list to ask, and whether it is there is tried with a paid call. Its models are the ones set up.
      const azure = config.providers.flatMap((p) => azureModelForDeployment(p) ?? []);
      const others = config.providers.filter((p) => p.type !== 'azure');
      if (!others.length) return azure;
      const router = new CascadeRouter();
      await router.init({ ...config, providers: others, models: {} });
      return [...azure, ...router.getAvailableModels().filter((m) => m.provider !== 'azure')];
    },
    input: process.stdin,
    out: (line) => { write(line + '\n'); },
    flushed: () => new Promise((resolve) => { write('', () => { resolve(); }); }),
  };
}

/** Tools that register whatever `enabledTools` says, and that write files or open addresses. */
const NEVER = ['generate_document', 'generate_image', 'generate_speech', 'generate_video', 'transcribe_audio'];
const OPENS_ADDRESSES = ['find_image', 'view_image', 'annotate_image'];

/** What a run on the website may cost where nobody set a limit. The extension's page says it, and it holds here, too. */
const USUAL_COST_USD = 0.5;

/** The user's own configuration, down to what a run for the editor may do. */
export function editorConfig(config: CascadeConfig, body: EditorBody): CascadeConfig {
  const asked = body.cascade ?? {};
  // A search takes words to a search service, and with a project open they can be the user's code. So only where the extension says so.
  const web = asked.web_search ?? !asked.workspace;
  const { mcpServers: _servers, mcpTrusted: _trusted, remoteBrowser: _browser, ...tools } = config.tools;
  const apps = (_servers ?? []).filter(s => {
    const preset = readConnection(s.readOnlyPreset);
    return preset && body.readApps?.includes(preset.id) && s.url === preset.url && s.oauthStore &&
      !s.headers && !s.command && _trusted?.includes(s.name);
  });
  const least = (a: number | undefined, b: number | undefined) => (a === undefined ? b : b === undefined ? a : Math.min(a, b));
  const day = least(config.budget?.dailyBudgetUsd, asked.max_cost_per_day_usd);
  const cost = least(config.budget?.maxCostPerRunUsd, asked.max_cost_usd) ?? USUAL_COST_USD;
  return {
    ...config,
    hooks: {},
    keysPlace: 'VS Code, with "Cascade AI: Where Cascade Runs"',
    cascadeAuto: true,
    autoBias: body.model === 'cascade-quality' ? 'quality' : asked.prefer ?? config.autoBias,
    ...(asked.models ? { models: { ...config.models, ...tierModels(asked.models) } } : {}),
    ...(asked.thinking ? { thinking: asked.thinking } : {}),
    ...(asked.extended_context ? { extendedContext: { enabled: true, maxMultiplier: 5 } } : {}),
    tools: {
      ...tools,
      ...(apps.length ? { mcpServers: apps, mcpTrusted: apps.map(app => app.name) } : {}),
      ...(asked.web_search_service ? { webSearch: chosenSearch(asked.web_search_service) } : {}),
      shellAllowlist: [],
      browserEnabled: false,
      enabledTools: web ? ['web_search', ...(asked.workspace ? [] : ['web_fetch'])] : [],
      disabledTools: [...new Set([...(tools.disabledTools ?? []), ...NEVER, ...(web && !asked.workspace ? [] : OPENS_ADDRESSES)])],
    },
    enableToolCreation: false,
    persistDynamicTools: false,
    knowledge: { ...config.knowledge, factsExtraction: false },
    budget: {
      ...config.budget,
      maxCostPerRunUsd: cost,
      ...(day !== undefined ? { dailyBudgetUsd: day } : {}),
      ...(asked.max_tokens_per_run !== undefined ? { maxTokensPerRun: asked.max_tokens_per_run } : {}),
    },
  };
}

/**
 * The providers that can serve a run here. Every configuration without keys lists Ollama, whether
 * it is there or not: it counts only where it answers.
 */
async function usable(config: CascadeConfig, deps: EditorDeps): Promise<ProviderConfig[]> {
  const known = config.providers.filter((p) => hasUsableProvider([p]));
  const there = known.some((p) => p.type === 'ollama') && await deps.ollamaAnswers(known.find((p) => p.type === 'ollama')?.baseUrl);
  return known.filter((p) => p.type !== 'ollama' || there);
}

/** What is set up here, by kind. Never a key, an account or an address. */
export function editorStatus(providers: ProviderConfig[]) {
  return { v: 1, t: 'status', version: CASCADE_VERSION, ready: providers.length > 0, providers: [...new Set(providers.map((p) => p.type))] };
}

const failed = (message: string, code: string) => ({ error: { message, type: 'server_error', param: null, code } });

async function runForEditor(raw: unknown, deps: EditorDeps, projects: AppWorkspaces, signal: AbortSignal, frame: (f: unknown) => void): Promise<void> {
  const parsed = Body.safeParse(raw);
  if (!parsed.success) {
    frame(failed('This version of Cascade does not understand the request. Update it: npm install -g cascade-ai', 'local_failure'));
    return;
  }
  const body = parsed.data;
  const chunk = (delta: object, finish: string | null = null, extra: object = {}) =>
    frame({ object: 'chat.completion.chunk', model: body.model, choices: [{ index: 0, delta, finish_reason: finish }], ...extra });

  const here = await deps.loadConfig();
  const own = await usable(here, deps);
  // What the user has ruled out is never used, not even where nothing else is left.
  const use = body.cascade?.use;
  const allowed = (own.length ? own : body.providers ?? []).filter((p) => !use || use.includes(p.type));
  const saved: CascadeConfig = { ...here, providers: allowed };
  if (!allowed.length && use) {
    frame(failed('Nothing that your settings allow is set up on this computer. Sign in to it, or allow more in the settings.', 'local_failure'));
    return;
  }
  if (!allowed.length) {
    frame(failed('No AI provider is set up on this computer.', 'no_provider_keys'));
    return;
  }
  const config = editorConfig(saved, body);
  const cascade = deps.createCascade(config);
  let project: Awaited<ReturnType<AppWorkspaces['open']>> | undefined;
  try {
    if (body.cascade?.workspace && body.model !== 'cascade-fast') {
      project = await projects.open('here', (f) => chunk({}, null, { cascade: { workspace: f } }), { signal });
      cascade.addRemoteTools(project.remote.tools);
    }
    try {
      await cascade.init();
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      frame(isModelRefusal(message) ? failed(message, 'model_unavailable') : failed(await explainStartupError(message, config.providers), 'local_failure'));
      return;
    }

    const activity = new RunActivity((f) => chunk({}, null, { cascade: { activity: f } }));
    const answer = new AnswerStream((text) => chunk({ content: text }));
    const models: Record<string, string> = {};
    let input: 'shortened' | 'partial' | undefined;
    const listen = (event: string, fn: (e: Record<string, unknown>) => void): void => { cascade.on(event, fn as never); };
    listen('stream:token', (e) => {
      activity.take('stream:token', e);
      if (e['primary'] === true && typeof e['text'] === 'string') answer.push(e['text'], e['begins'] as 'marked' | 'unmarked' | undefined);
    });
    listen('tier:status', (e) => {
      if (typeof e['role'] === 'string' && typeof e['model'] === 'string') models[e['role']] = e['model'];
      activity.take('tier:status', e);
    });
    listen('tier:thinking', (e) => { activity.take('tier:thinking', e); });
    listen('context:compacted', (e) => {
      if (e['kind'] === 'input' && input !== 'partial') input = e['truncated'] === true ? 'partial' : 'shortened';
    });

    const asked = body.messages.at(-1)!.content;
    const guidance = [
      ...(project ? [projectGuidance(project.remote)] : []),
      ...body.messages.filter((m) => m.role === 'system').map((m) => m.content),
    ].join('\n\n');
    const result = await cascade.run({
      prompt: guidance ? `${guidance}\n\n---\n\n${asked}` : asked,
      // The complexity is that of the question, not of what was put before it.
      routingPrompt: asked,
      conversationHistory: body.messages.slice(0, -1).filter((m) => m.role !== 'system') as ConversationMessage[],
      ...(project ? { projectOpen: true } : {}),
      ...(body.model === 'cascade-fast' ? { fastAnswer: true } : {}),
      // Balanced answers something short by one model, too.
      ...answeringModel(body.cascade?.models),
      ...(body.cascade?.skills === 'auto' ? { skills: skillOffers([]) } : {}),
      signal,
      // Nothing here needs a yes: what could change something is not there to be called.
      interactiveApprovals: false,
      approvalCallback: async () => false,
    });
    if (signal.aborted) return;

    const output = withoutReasoning(result.output);
    const rest = reconcileStream(answer.sent, output);
    if (rest.kind === 'append') chunk({ content: rest.text });
    if (rest.kind === 'diverged') chunk({}, null, { cascade: { replace: output } });
    const most = Object.entries(result.tokensByTier ?? {}).sort((a, b) => b[1] - a[1]).find(([, n]) => n > 0)?.[0]
      ?? (Object.keys(models).length === 1 ? Object.keys(models)[0] : undefined);
    const facts = {
      cascade: {
        tier: most, model: most ? models[most] : undefined,
        // Unknown is not free: then nothing is said of the cost.
        ...(result.usage.costUnknown && !result.usage.estimatedCostUsd ? {} : { cost_usd: result.usage.estimatedCostUsd }),
        ...(input ? { input } : {}),
      },
    };
    chunk({}, 'stop', facts);
    frame({ choices: [], usage: { total_tokens: result.usage.totalTokens }, ...facts });
  } catch (e) {
    if (signal.aborted) return;
    frame(e instanceof AppWorkspaceError ? failed(e.message, 'workspace_unavailable')
      : failed(cliProviderText(e instanceof Error ? e.message : String(e)), 'local_failure'));
  } finally {
    project?.release('the run is over');
    await Promise.race([cascade.close().catch(() => undefined), new Promise((r) => { setTimeout(r, deps.windDownMs ?? 5_000).unref?.(); })]);
  }
}

/** Reads what the extension sends, answers one request, and ends. */
export async function editorCommand(deps: EditorDeps = defaultEditorDeps()): Promise<void> {
  const say = (message: object): void => { deps.out(JSON.stringify(message)); };
  const projects = new AppWorkspaces();
  const stop = new AbortController();
  const lines = readline.createInterface({ input: deps.input, crlfDelay: Infinity });
  let begun = false;
  await new Promise<void>((done) => {
    const answer = (work: Promise<void>): void => {
      begun = true;
      void work
        .catch((e: unknown) => { say({ v: 1, t: 'frame', frame: failed(e instanceof Error ? e.message : String(e), 'local_failure') }); })
        .then(() => { say({ v: 1, t: 'end' }); done(); });
    };
    lines.on('line', (line) => {
      let m: { v?: unknown; t?: unknown; body?: unknown; key?: unknown; frame?: unknown };
      try { m = JSON.parse(line) as typeof m; } catch { return; }
      if (m?.v !== 1) return;
      if (m.t === 'workspace') { projects.take('here', m.key, m.frame); return; }
      if (begun) return;
      if (m.t === 'status') answer(deps.loadConfig().then(async (config) => { say(editorStatus(await usable(config, deps))); }));
      if (m.t === 'models') answer((async () => {
        const config = await deps.loadConfig();
        const providers = await usable(config, deps);
        const models = providers.length ? await deps.models({ ...config, providers }) : [];
        const kinds = new Set<string>(providers.map((p) => p.type));
        say({ v: 1, t: 'models', models: models.filter((one) => kinds.has(one.provider)).map((one) => ({ id: one.provider === 'huggingface' && one.id.startsWith('huggingface:') ? one.id : `${one.provider}:${one.id}`, name: one.name })) });
      })());
      if (m.t === 'run') answer(runForEditor(m.body, deps, projects, stop.signal, (f) => { say({ v: 1, t: 'frame', frame: f }); }));
    });
    // Whoever asked is gone, or has had enough. Nothing more is spent.
    lines.on('close', () => {
      stop.abort();
      if (!begun) { done(); return; }
      setTimeout(done, deps.windDownMs ?? 5_000).unref?.();
    });
  });
  lines.close();
  await deps.flushed();
}
