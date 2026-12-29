// ─────────────────────────────────────────────
//  Cascade Cloud Server — OpenAI-compatible API
// ─────────────────────────────────────────────
//
// `POST /v1/chat/completions` and `GET /v1/models`, so an existing OpenAI SDK
// client can point `base_url` at a Cascade instance and get an orchestrated
// run instead of a single model call.
//
// Two things make this a thin adapter rather than a second run pipeline:
//
//  1. It reuses `runChatTurn` verbatim. The only reason it could not before is
//     that `ChatRunDeps.socket` was typed `Socket`; it is now the structural
//     `RunSocket`, and `HttpRunSink` below is the HTTP-side implementation.
//
//  2. It runs NON-INTERACTIVELY (`interactive: false`). That is not a new
//     "autonomous mode" — the SDK already treats "no listener attached" as
//     "proceed unattended" (cascade.ts returns each gate's default the moment
//     `listenerCount(...)` is 0). The socket path attaches those listeners
//     because a human is there to answer them; an HTTP caller has no way to
//     send `escalation:decide`, and attaching a listener nobody answers parks
//     the run for the full 5-minute escalation timeout before resolving to a
//     WORSE outcome than the unattended default. See ChatRunDeps.interactive.
//
// The web/socket path's behaviour is deliberately untouched: the gates stay
// interactive there, because the UI depends on them.

import express, { type Express, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import { randomUUID } from 'node:crypto';
import { z, ZodError } from 'zod';
import { putBackInto, ReasoningStream, withoutReasoning } from '#cascade-ai';
import { RunActivity } from './run-activity.js';
import { AppWorkspaceError, AppWorkspaces } from './app-workspace.js';
import type { ProviderConfig, TokenUsage } from '#cascade-ai';
import type { CloudEnv } from './env.js';
import type { CloudStore } from './db.js';
import { bearerToken } from './auth/session.js';
import { authenticateV1, isOutsideApp, providerKeysEnabled, savedProvidersFor, type V1Caller } from './app-access.js';
import {
  formatZodError, parseChatRunPayload, runChatTurn, type ChatRunPayload, type ChatRunResult, type RunSocket,
} from './runs.js';

// ── Models ────────────────────────────────────

/**
 * `model` names a ROUTING MODE, not a model.
 *
 * Cascade picks a model per subtask — that is the product. Letting a caller
 * name `gpt-4o` would either be a lie (we route anyway) or would turn the
 * orchestrator off. So the three names below are the whole catalog, and they
 * map onto controls the run payload already carries.
 */
export const CASCADE_MODELS = {
  /** Full orchestration, balanced quality↔cost. The default. */
  'cascade': { routingMode: 'auto' as const },
  /** One mid-tier model, no orchestration — the "fast answer" path. */
  'cascade-fast': { fastAnswer: true as const },
  /** Full orchestration, biased to quality. */
  'cascade-quality': { routingMode: 'quality' as const },
} satisfies Record<string, Pick<ChatRunPayload, 'routingMode' | 'fastAnswer'>>;

export type CascadeModelId = keyof typeof CASCADE_MODELS;

export function isCascadeModel(model: string): model is CascadeModelId {
  return Object.prototype.hasOwnProperty.call(CASCADE_MODELS, model);
}

/**
 * The run controls a `model` name selects, or null when it names nothing we
 * serve.
 *
 * Null rather than a silent fallback to `auto` on purpose: a request that asked
 * for `gpt-4o` and got a full Cascade orchestration has been billed for
 * something it did not ask for, and the caller has no way to notice. An OpenAI
 * SDK client already knows how to handle a 404 `model_not_found`.
 */
export function runControlsForModel(model: string): Pick<ChatRunPayload, 'routingMode' | 'fastAnswer'> | null {
  return isCascadeModel(model) ? CASCADE_MODELS[model] : null;
}

// ── Errors (OpenAI's envelope) ────────────────

export interface OpenAiError {
  error: { message: string; type: string; param: string | null; code: string | null };
}

export function openAiError(
  message: string,
  type = 'invalid_request_error',
  param: string | null = null,
  code: string | null = null,
): OpenAiError {
  return { error: { message, type, param, code } };
}

// ── Request validation ────────────────────────

/**
 * Parameters this endpoint does not implement, mapped to the value that means
 * "the caller did not actually ask for anything".
 *
 * Rejecting rather than ignoring is the point: silently dropping `n: 3` or
 * `response_format: json_object` returns a response that looks successful and
 * is wrong. But rejecting the NO-OP default would break the many wrappers that
 * fill every field in — `top_p: 1` and `presence_penalty: 0` are what a client
 * sends when it has no opinion, so those pass through untouched.
 *
 * `undefined` as the no-op value means the parameter is unsupported at any
 * value (there is no neutral `tools: []`-shaped request we can honour).
 */
const UNSUPPORTED_PARAMS: Array<{ name: string; noop?: unknown; why: string }> = [
  { name: 'n', noop: 1, why: 'Cascade produces one answer per run.' },
  { name: 'logprobs', noop: false, why: 'Cascade routes across models, so there is no single token distribution to report.' },
  { name: 'top_logprobs', why: 'Cascade routes across models, so there is no single token distribution to report.' },
  { name: 'presence_penalty', noop: 0, why: 'Sampling penalties are not forwarded to the per-subtask models.' },
  { name: 'frequency_penalty', noop: 0, why: 'Sampling penalties are not forwarded to the per-subtask models.' },
  { name: 'logit_bias', why: 'Sampling bias is not forwarded to the per-subtask models.' },
  { name: 'top_p', noop: 1, why: 'Nucleus sampling is not forwarded to the per-subtask models.' },
  { name: 'stop', why: 'Stop sequences are not forwarded to the per-subtask models.' },
  { name: 'seed', why: 'A multi-model run has no single seed to pin.' },
  { name: 'tools', why: "Cascade's tools run server-side; client tool/function calling is not supported." },
  { name: 'functions', why: "Cascade's tools run server-side; client tool/function calling is not supported." },
  { name: 'tool_choice', why: "Cascade's tools run server-side; client tool/function calling is not supported." },
  { name: 'function_call', why: "Cascade's tools run server-side; client tool/function calling is not supported." },
  { name: 'response_format', why: 'Structured-output modes are not supported yet.' },
];

/** The first unsupported parameter present at a non-no-op value, if any. */
export function findUnsupportedParam(body: Record<string, unknown>): { name: string; message: string } | null {
  for (const p of UNSUPPORTED_PARAMS) {
    if (!(p.name in body)) continue;
    const value = body[p.name];
    if (value === undefined || value === null) continue;
    if ('noop' in p && value === p.noop) continue;
    return { name: p.name, message: `'${p.name}' is not supported by this endpoint. ${p.why}` };
  }
  return null;
}

export interface ChatMessageInput {
  role: string;
  content: string;
}

export interface ParsedCompletionRequest {
  model: CascadeModelId;
  /** Concatenated `system`/`developer` turns, in order. */
  systemPrompt?: string;
  /** The user/assistant turns BEFORE the final user turn. */
  history: ChatMessageInput[];
  /** The final user turn — what this run answers. */
  prompt: string;
  stream: boolean;
  /** `stream_options.include_usage` — opt-in, per the Chat Completions shape. */
  includeUsage: boolean;
  temperature?: number;
  maxTokens?: number;
  /** Caller-supplied provider credentials (`extra_body`), when present. */
  providers?: unknown;
  /** Cascade's own settings for this run. */
  settings?: RunSettings;
}

/**
 * Cascade's own settings for one run: `cascade` in the body (the OpenAI SDK's
 * `extra_body`). They are the website's, within the same bounds. A name that is
 * not known here is refused: nobody should believe in a limit that is not there.
 */
const RunSettingsSchema = z.object({
  thinking: z.enum(['auto', 'off', 'low', 'medium', 'high']),
  max_cost_usd: z.number().min(0.05).max(25),
  max_tokens_per_run: z.number().int().min(1_000).max(2_000_000),
  web_search: z.boolean(),
  /** An input over the model's window is shortened to fit, where it would fail. */
  extended_context: z.boolean(),
  /** The app has a project open that the agents may read (app-workspace.ts). Only for a stream that carries the activity. */
  workspace: z.boolean(),
}).partial().strict();

type RunSettings = z.infer<typeof RunSettingsSchema>;

/** In a run's own terms. `ownKeys`: whoever asks pays with keys of their own, sent along. */
export function runSettings(settings: RunSettings, ownKeys: boolean, defaultCostUsd: number): Partial<ChatRunPayload> {
  const { thinking, max_cost_usd: cost, max_tokens_per_run: tokens, web_search: asked, extended_context: extended, workspace } = settings;
  // A search takes words to a search service, and with a project open they can be the user's code. So only where the app says so.
  const web = asked ?? (workspace ? false : undefined);
  return {
    ...(thinking ? { thinking } : {}),
    // Keys that somebody keeps here for apps: an app can spend less with them than the limit, not more.
    ...(cost !== undefined ? { maxCostPerRunUsd: ownKeys ? cost : Math.min(cost, defaultCostUsd) } : {}),
    ...(tokens !== undefined ? { maxTokensPerRun: tokens } : {}),
    ...(web !== undefined ? { webSearch: web } : {}),
    ...(extended ? { extendedContext: { enabled: true, maxMultiplier: 5 } } : {}),
  };
}

/** Flattens OpenAI's string-or-parts `content` into plain text. */
function messageText(content: unknown, index: number): string | { error: string } {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const out: string[] = [];
    for (const part of content) {
      const p = part as { type?: unknown; text?: unknown };
      if (p?.type === 'text' && typeof p.text === 'string') { out.push(p.text); continue; }
      return {
        error: `messages[${index}].content contains a '${String(p?.type)}' part. `
          + 'This endpoint accepts text only — upload images and documents via POST /api/uploads.',
      };
    }
    return out.join('');
  }
  return { error: `messages[${index}].content must be a string or an array of text parts.` };
}

/**
 * Validates an OpenAI `chat.completions` request into the pieces a Cascade run
 * needs. Returns the OpenAI error envelope (and its HTTP status) rather than
 * throwing, so every rejection leaves this one function.
 */
export function parseCompletionRequest(
  input: unknown,
): { ok: true; value: ParsedCompletionRequest } | { ok: false; status: number; body: OpenAiError } {
  const body = (input ?? {}) as Record<string, unknown>;

  const model = typeof body['model'] === 'string' ? body['model'] : '';
  if (!model) {
    return { ok: false, status: 400, body: openAiError("'model' is required.", 'invalid_request_error', 'model') };
  }
  if (!isCascadeModel(model)) {
    return {
      ok: false,
      status: 404,
      body: openAiError(
        `The model '${model}' does not exist. This server serves Cascade routing modes, not individual models — `
          + `use one of: ${Object.keys(CASCADE_MODELS).join(', ')}. See GET /v1/models.`,
        'invalid_request_error',
        'model',
        'model_not_found',
      ),
    };
  }

  const unsupported = findUnsupportedParam(body);
  if (unsupported) {
    return { ok: false, status: 400, body: openAiError(unsupported.message, 'invalid_request_error', unsupported.name) };
  }

  const rawMessages = body['messages'];
  if (!Array.isArray(rawMessages) || rawMessages.length === 0) {
    return { ok: false, status: 400, body: openAiError("'messages' must be a non-empty array.", 'invalid_request_error', 'messages') };
  }

  const systemParts: string[] = [];
  const turns: ChatMessageInput[] = [];
  for (const [i, raw] of rawMessages.entries()) {
    const m = (raw ?? {}) as { role?: unknown; content?: unknown };
    const role = typeof m.role === 'string' ? m.role : '';
    if (role === 'tool' || role === 'function') {
      return {
        ok: false,
        status: 400,
        body: openAiError(
          `messages[${i}] has role '${role}'. Client tool/function calling is not supported — Cascade's tools run server-side.`,
          'invalid_request_error',
          'messages',
        ),
      };
    }
    if (role !== 'system' && role !== 'developer' && role !== 'user' && role !== 'assistant') {
      return { ok: false, status: 400, body: openAiError(`messages[${i}].role must be one of: system, developer, user, assistant.`, 'invalid_request_error', 'messages') };
    }
    const text = messageText(m.content, i);
    if (typeof text !== 'string') {
      return { ok: false, status: 400, body: openAiError(text.error, 'invalid_request_error', 'messages') };
    }
    if (role === 'system' || role === 'developer') { if (text) systemParts.push(text); continue; }
    turns.push({ role, content: text });
  }

  // The run answers the LAST user turn, so it has to be last. An assistant
  // message in that position is a prefill request, which this endpoint has no
  // way to honour — saying so beats answering a different question.
  const last = turns[turns.length - 1];
  if (!last || last.role !== 'user') {
    return {
      ok: false,
      status: 400,
      body: openAiError(
        "The last message must have role 'user' — this endpoint answers that turn and cannot continue an assistant prefill.",
        'invalid_request_error',
        'messages',
      ),
    };
  }
  if (!last.content.trim()) {
    return { ok: false, status: 400, body: openAiError('The last user message is empty.', 'invalid_request_error', 'messages') };
  }

  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
  // max_completion_tokens is the current spelling; max_tokens is the legacy one
  // every older client still sends.
  const maxTokens = num(body['max_completion_tokens']) ?? num(body['max_tokens']);
  const temperature = num(body['temperature']);
  if (temperature !== undefined && (temperature < 0 || temperature > 2)) {
    return { ok: false, status: 400, body: openAiError("'temperature' must be between 0 and 2.", 'invalid_request_error', 'temperature') };
  }
  if (maxTokens !== undefined && (!Number.isInteger(maxTokens) || maxTokens <= 0)) {
    return { ok: false, status: 400, body: openAiError("'max_tokens' must be a positive integer.", 'invalid_request_error', 'max_tokens') };
  }

  // `stream_options` is only meaningful on a stream, and its one field is
  // strictly opt-in — see the usage frame in registerOpenAiCompatRoutes.
  const stream = body['stream'] === true;
  const rawOptions = body['stream_options'];
  let includeUsage = false;
  if (rawOptions !== undefined && rawOptions !== null) {
    if (typeof rawOptions !== 'object' || Array.isArray(rawOptions)) {
      return { ok: false, status: 400, body: openAiError("'stream_options' must be an object.", 'invalid_request_error', 'stream_options') };
    }
    if (!stream) {
      return { ok: false, status: 400, body: openAiError("'stream_options' can only be used when 'stream' is true.", 'invalid_request_error', 'stream_options') };
    }
    const flag = (rawOptions as { include_usage?: unknown }).include_usage;
    if (flag !== undefined && typeof flag !== 'boolean') {
      return { ok: false, status: 400, body: openAiError("'stream_options.include_usage' must be a boolean.", 'invalid_request_error', 'stream_options') };
    }
    includeUsage = flag === true;
  }

  const settings = RunSettingsSchema.optional().safeParse(body['cascade'] ?? undefined);
  if (!settings.success) {
    return { ok: false, status: 400, body: openAiError(`cascade: ${formatZodError(settings.error)}`, 'invalid_request_error', 'cascade') };
  }

  return {
    ok: true,
    value: {
      model,
      ...(systemParts.length ? { systemPrompt: systemParts.join('\n\n') } : {}),
      history: turns.slice(0, -1),
      prompt: last.content,
      stream,
      includeUsage,
      ...(temperature !== undefined ? { temperature } : {}),
      ...(maxTokens !== undefined ? { maxTokens } : {}),
      // `null`, as some clients fill in what they have no value for, is none.
      ...(body['providers'] !== undefined && body['providers'] !== null ? { providers: body['providers'] } : {}),
      ...(settings.data ? { settings: settings.data } : {}),
    },
  };
}

// ── Provider keys ─────────────────────────────

/**
 * The operator's own provider credentials, read from the environment.
 *
 * Names match the CLI's env-key discovery (src/config/index.ts) so one `.env`
 * serves both. At most one entry per type, which caps the list at 7 — exactly
 * the bound `ChatRunPayloadSchema.providers` enforces.
 */
export function providersFromEnv(env: CloudEnv): ProviderConfig[] {
  const providers: ProviderConfig[] = [];
  if (env.ANTHROPIC_API_KEY) providers.push({ type: 'anthropic', apiKey: env.ANTHROPIC_API_KEY });
  if (env.OPENAI_API_KEY) providers.push({ type: 'openai', apiKey: env.OPENAI_API_KEY });
  const gemini = env.GEMINI_API_KEY || env.GOOGLE_API_KEY;
  if (gemini) providers.push({ type: 'gemini', apiKey: gemini });
  // Azure is only usable with all three halves — a key with no endpoint or no
  // deployment names no model, and would fail discovery at run time instead of
  // being visibly absent here.
  if (env.AZURE_OPENAI_KEY && env.AZURE_OPENAI_ENDPOINT && env.AZURE_OPENAI_DEPLOYMENT) {
    providers.push({
      type: 'azure',
      apiKey: env.AZURE_OPENAI_KEY,
      baseUrl: env.AZURE_OPENAI_ENDPOINT,
      deploymentName: env.AZURE_OPENAI_DEPLOYMENT,
      ...(env.AZURE_OPENAI_API_VERSION ? { apiVersion: env.AZURE_OPENAI_API_VERSION } : {}),
    });
  }
  if (env.OPENAI_COMPATIBLE_BASE_URL) {
    providers.push({
      type: 'openai-compatible',
      baseUrl: env.OPENAI_COMPATIBLE_BASE_URL,
      ...(env.OPENAI_COMPATIBLE_API_KEY ? { apiKey: env.OPENAI_COMPATIBLE_API_KEY } : {}),
      ...(env.OPENAI_COMPATIBLE_MODEL ? { model: env.OPENAI_COMPATIBLE_MODEL } : {}),
    });
  }
  if (env.OLLAMA_BASE_URL) providers.push({ type: 'ollama', baseUrl: env.OLLAMA_BASE_URL });
  return providers;
}

export type ProviderPolicy =
  | { mode: 'env'; providers: ProviderConfig[] }
  | { mode: 'request-only'; reason: string };

/**
 * Whether this instance's env provider keys may serve an API run.
 *
 * They may only when the instance has at most one account — i.e. it is a
 * self-host where the operator and the caller are the same person. The moment
 * a second account exists, "the operator's key" pays for someone else's run,
 * with no per-user accounting and no way for the operator to see it happening.
 * A multi-tenant instance keeps its existing bring-your-own-key model: keys are
 * held in the caller's browser (or passed on the request) and never on the
 * server.
 *
 * Evaluated per request rather than cached, because the account count is what
 * changes — an instance that grows a second user must stop spending the
 * operator's keys immediately, not at the next restart.
 */
export function providerPolicy(env: CloudEnv, store: CloudStore): ProviderPolicy {
  const envProviders = providersFromEnv(env);
  if (envProviders.length === 0) {
    return { mode: 'request-only', reason: 'no provider keys are set in the environment' };
  }
  const users = store.countUsers();
  if (users > 1) {
    return {
      mode: 'request-only',
      reason: `this instance has ${users} accounts, so the operator's environment keys are not used`,
    };
  }
  return { mode: 'env', providers: envProviders };
}

/** One-line boot diagnostic, so the gate above is visible rather than inferred. */
export function describeProviderPolicy(env: CloudEnv, store: CloudStore): string {
  const policy = providerPolicy(env, store);
  if (policy.mode === 'env') {
    const types = policy.providers.map((p) => p.type).join(', ');
    return `[openai-compat] POST /v1/chat/completions will use the environment's provider keys (${types}) — `
      + 'single-account instance. This stops automatically if a second account is created.';
  }
  return `[openai-compat] POST /v1/chat/completions requires callers to supply their own provider keys — ${policy.reason}.`;
}

// ── Streaming ─────────────────────────────────

/**
 * OpenAI's `chat.completion.chunk` envelope. `extra` rides at the top level
 * (never inside `choices`), which is where the `cascade` block goes on the
 * terminal frame — a frame that still has `choices[0]`, so a client looping
 * over `chunk.choices[0].delta` is unaffected by its presence.
 */
export function streamChunk(
  id: string,
  created: number,
  model: string,
  delta: Record<string, unknown>,
  finishReason: string | null = null,
  extra: Record<string, unknown> = {},
): string {
  return `data: ${JSON.stringify({
    id, object: 'chat.completion.chunk', created, model,
    choices: [{ index: 0, delta, finish_reason: finishReason }],
    ...extra,
  })}\n\n`;
}

/**
 * The usage-only terminal chunk (`choices: []`).
 *
 * OPT-IN ONLY — emitted when `stream_options.include_usage` is true, never by
 * default. It is the one frame in the streaming shape without a `choices[0]`,
 * so a client that did not ask for it and indexes `chunk.choices[0]` in its
 * loop would throw on a stream it had every reason to consider ordinary.
 */
export function usageChunk(id: string, created: number, model: string, usage: unknown, extra: unknown): string {
  return `data: ${JSON.stringify({
    id, object: 'chat.completion.chunk', created, model, choices: [], usage, cascade: extra,
  })}\n\n`;
}

/** An error delivered inside an already-open stream, the way OpenAI does it. */
export function errorFrame(body: OpenAiError): string {
  return `data: ${JSON.stringify(body)}\n\n`;
}

/**
 * How the streamed deltas relate to the run's authoritative `output`, and
 * therefore how the stream is allowed to end.
 *
 * Live tokens come from the presenter tier (`primary: true`) — the user-facing
 * answer — while `output` is what the run returned and what was persisted. In
 * practice they are identical: every presenter path streams exactly the chunks
 * it then returns. But "in practice" is not a contract, so the stream is
 * checked rather than trusted.
 *
 * The three outcomes are deliberately NOT collapsed into "send a correcting
 * delta". SSE has no operation that retracts bytes already emitted: for
 * `streamed = "Hello there"` and `output = "Hello world."`, appending from the
 * common prefix makes a normal SDK client assemble `"Hello thereworld."` and
 * then read `finish_reason: "stop"` — corrupted output reported as success,
 * which is worse than a visible failure. So divergence terminates the stream
 * with an error and the caller finds out.
 */
export type StreamReconciliation =
  /** The stream already carries the whole answer. */
  | { kind: 'complete' }
  /** The answer extends what streamed; appending is genuinely correct here. */
  | { kind: 'append'; text: string }
  /** Bytes were emitted that are not a prefix of the answer. Unrepairable. */
  | { kind: 'diverged' };

export function reconcileStream(streamed: string, output: string): StreamReconciliation {
  if (output === streamed) return { kind: 'complete' };
  if (output.startsWith(streamed)) return { kind: 'append', text: output.slice(streamed.length) };
  // Pictures and charts the last pass had left out stand between its paragraphs: here they come under them.
  const putBack = putBackInto(streamed, output);
  if (putBack) return { kind: 'append', text: `\n\n${putBack}` };
  return { kind: 'diverged' };
}

/**
 * The run-pipeline transport for an HTTP caller: forwards the presenter tier's
 * tokens to a callback and captures the run's real token usage off
 * `session:complete`.
 *
 * `on`/`off` are inert. That is not an oversight — they exist on `RunSocket`
 * for the client-answer channels (`context:decision`, `escalation:decide`),
 * and an HTTP request has no such channel. The run is driven with
 * `interactive: false`, so nothing subscribes to them in the first place.
 */
export class HttpRunSink implements RunSocket {
  /** The run's real token counts, captured from `session:complete`. */
  usage: TokenUsage | null = null;
  /** What became of a request too long for its model: told in short, or in part not read at all. */
  input: 'shortened' | 'partial' | undefined;

  constructor(
    private readonly onToken: (text: string, begins?: 'marked' | 'unmarked') => void,
    private readonly activity?: RunActivity,
  ) {}

  emit(event: string, payload: unknown): unknown {
    this.activity?.take(event, payload);
    if (event === 'stream:token') {
      const e = payload as { text?: unknown; primary?: unknown; begins?: 'marked' | 'unmarked' };
      // Only the presenter tier's stream is the answer; background workers
      // interleave and would corrupt the delta sequence.
      if (e.primary === true && typeof e.text === 'string') this.onToken(e.text, e.begins);
      return true;
    }
    if (event === 'context:compacted') {
      const e = payload as { kind?: unknown; truncated?: unknown };
      if (e.kind === 'input' && this.input !== 'partial') this.input = e.truncated === true ? 'partial' : 'shortened';
      return true;
    }
    if (event === 'session:complete') {
      const p = payload as { result?: { usage?: TokenUsage } };
      if (p?.result?.usage) this.usage = p.result.usage;
      return true;
    }
    return true;
  }

  on(): unknown { return this; }
  off(): unknown { return this; }
}

/** OpenAI's `usage` block, from the run's real counts. */
export function usageBlock(usage: TokenUsage | null, result: ChatRunResult) {
  if (usage) {
    return {
      prompt_tokens: usage.inputTokens,
      completion_tokens: usage.outputTokens,
      total_tokens: usage.totalTokens,
    };
  }
  // Defensive: `session:complete` always carries usage on a successful run.
  // Attributing an unsplit total to completion keeps the arithmetic consistent
  // rather than reporting a total that its own parts contradict.
  return { prompt_tokens: 0, completion_tokens: result.totalTokens, total_tokens: result.totalTokens };
}

/**
 * Cascade-specific run facts, returned alongside the OpenAI fields. Unknown
 * keys are ignored by every OpenAI SDK, and this is the only way a caller can
 * see WHICH model actually served their request — the `model` field has to
 * echo the routing mode they asked for.
 */
export function cascadeExtra(result: ChatRunResult, input?: HttpRunSink['input']) {
  return {
    conversation_id: result.conversationId,
    tier: result.tier,
    model: result.model,
    cost_usd: result.costUsd,
    saved_usd: result.savedUsd,
    saved_pct: result.savedPct,
    cancelled: result.cancelled,
    // Only where it was too long: a caller that shows a review has to say that not all of the file was read.
    ...(input ? { input } : {}),
  };
}

// ── Routes ────────────────────────────────────

/**
 * Paths that parse their own (larger) JSON body. A long conversation is
 * routinely bigger than express.json()'s 100kb default, and the failure mode
 * there is an opaque 413 from a middleware the caller never asked for.
 */
export const OPENAI_COMPAT_JSON_ROUTES = ['/v1/chat/completions', '/v1/workspace'];

/** How often a stream that has nothing to say shows that it is alive: agents can be at work for minutes. */
const SIGN_OF_LIFE_MS = 15_000;

export function registerOpenAiCompatRoutes(app: Express, env: CloudEnv, store: CloudStore): void {
  console.log(describeProviderPolicy(env, store));

  // Same budget as the /api limiter. A run is far more expensive than a normal
  // API call, but the per-user daily cap and per-run cost ceiling in
  // entitlements.ts are the real guards — this is the cheap outer rail.
  const tooFast = openAiError('Rate limit reached. Slow down.', 'rate_limit_error', null, 'rate_limit_exceeded');
  const answersOnly = (req: Request): boolean => /^\/workspace\/*$/.test(req.path);
  // An answer to something a run asked, many in one run. It starts nothing.
  app.use('/v1/workspace', rateLimit({ windowMs: 60 * 1000, limit: 1_200, standardHeaders: 'draft-7', legacyHeaders: false, message: tooFast }));
  app.use('/v1', rateLimit({
    windowMs: 60 * 1000,
    limit: 60,
    skip: answersOnly,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: tooFast,
  }));

  /**
   * The API key is either a key the user made in Settings → Connected apps
   * (`csk_…`, /v1 only), or the native access token the desktop/CLI sign-in
   * mints (auth/session.ts). This answers in OpenAI's error envelope, which is
   * what an OpenAI SDK client parses.
   */
  const requireApiKey = (req: Request, res: Response, next: () => void): void => {
    const token = bearerToken(req.headers.authorization);
    const caller = token ? authenticateV1(token, env, store) : null;
    if (!caller) {
      res.status(401).json(openAiError(
        'Incorrect API key provided. Use a key from Settings → Connected apps, or a Cascade access token.',
        'invalid_request_error', null, 'invalid_api_key',
      ));
      return;
    }
    (req as Request & { session?: { userId: string }; v1Caller?: V1Caller }).session = { userId: caller.userId };
    (req as Request & { v1Caller?: V1Caller }).v1Caller = caller;
    next();
  };

  app.get('/v1/models', requireApiKey, (_req, res) => {
    const created = Math.floor(Date.now() / 1000);
    res.json({
      object: 'list',
      data: Object.keys(CASCADE_MODELS).map((id) => ({ id, object: 'model', created, owned_by: 'cascade' })),
    });
  });

  // A long conversation is routinely larger than express.json()'s 100kb
  // default — the app-level parser skips this path (OPENAI_COMPAT_JSON_ROUTES)
  // so the bound is set here, next to the route that has to justify it.
  //
  // Wrapped because body-parser's own failures otherwise reach express's
  // default handler, which answers an SDK client with an HTML error page it
  // cannot parse. Every response from /v1 has to be the OpenAI envelope,
  // including the ones this endpoint's own middleware produces.
  const jsonUpTo = (megabytes: number, parseJson = express.json({ limit: `${megabytes}mb` })) => (req: Request, res: Response, next: () => void): void => {
    parseJson(req, res, (err?: unknown) => {
      if (!err) { next(); return; }
      if ((err as { type?: string }).type === 'entity.too.large') {
        res.status(413).json(openAiError(`The request body is too large (limit ${megabytes} MB).`));
        return;
      }
      res.status(400).json(openAiError('Could not parse the request body as JSON.'));
    });
  };

  /** Projects that apps have open for the runs going on (app-workspace.ts). */
  const projects = new AppWorkspaces();
  const ownerOf = (caller: V1Caller): string => [caller.userId, caller.via, 'grantId' in caller ? caller.grantId : ''].join(' ');

  // What a run asked of the project an app has open: the app's answer.
  app.post('/v1/workspace', requireApiKey, jsonUpTo(2), (req, res) => {
    const caller = (req as Request & { v1Caller?: V1Caller }).v1Caller!;
    const { key, frame } = (req.body ?? {}) as { key?: unknown; frame?: unknown };
    if (projects.take(ownerOf(caller), key, frame)) { res.status(204).end(); return; }
    res.status(404).json(openAiError('No run of yours is waiting for this. It may be over.', 'invalid_request_error', 'key', 'workspace_not_found'));
  });

  app.post('/v1/chat/completions', requireApiKey, jsonUpTo(4), async (req, res) => {
    const userId = (req as Request & { session?: { userId: string } }).session!.userId;
    const caller = (req as Request & { v1Caller?: V1Caller }).v1Caller!;

    const parsed = parseCompletionRequest(req.body);
    if (!parsed.ok) { res.status(parsed.status).json(parsed.body); return; }
    const request = parsed.value;

    // No length check here any more. This used to restate ChatRunPayloadSchema's
    // 20,000-character `prompt` bound so the error could be an OpenAI-shaped
    // one; that bound is gone (a pasted document is the normal case, not an
    // abuse), and a copy left behind would have made this endpoint the one
    // place still answering `context_length_exceeded` for a prompt the socket
    // path now accepts. This route's own 4 MB body parser is
    // the real bound, and it already answers an OpenAI-shaped 413;
    // the run's token/cost ceilings bound what a long prompt spends.

    const activityAsked = req.get('X-Cascade-Activity') === '1';
    if (request.settings?.workspace && !(request.stream && activityAsked)) {
      res.status(400).json(openAiError('cascade.workspace needs `stream: true` and the header `X-Cascade-Activity: 1`: what the agents look up is asked for in the stream.', 'invalid_request_error', 'cascade'));
      return;
    }

    // Provider credentials, first found: the request's own (extra_body); the
    // keys the user saved for apps, when an app key is calling; the operator's
    // env keys when this is a single-account instance.
    const policy = providerPolicy(env, store);
    const providers = request.providers
      ?? savedProvidersFor(caller, env, store)
      ?? (policy.mode === 'env' ? policy.providers : undefined);
    if (!providers) {
      const save = isOutsideApp(caller) && providerKeysEnabled(env)
        ? 'Save your provider keys for apps in Settings → Connected apps, or pass'
        : 'Pass';
      res.status(400).json(openAiError(
        `No provider credentials are available for this run — ${(policy as { reason: string }).reason}. `
          + `${save} your own keys as a \`providers\` array in the request body (the OpenAI SDK's \`extra_body\`).`,
        'invalid_request_error', 'providers', 'no_provider_keys',
      ));
      return;
    }

    // The whole request is validated by the SAME Zod schema the socket path
    // uses, so an API run can never construct a payload a socket run could not.
    let payload: ChatRunPayload;
    try {
      payload = parseChatRunPayload({
        prompt: request.prompt,
        providers,
        // Prior turns ride the payload rather than being written here, so they
        // are persisted INSIDE runChatTurn's admission boundary — a request
        // refused by the daily cap or the concurrency limit leaves no
        // conversation and no messages behind. The run then reads them through
        // the same tree walk the web path uses, and the transcript shows up in
        // the user's own chat list. A stateless client that resends its whole
        // array each turn gets one conversation per request; that is the honest
        // reading of a stateless protocol.
        ...(request.history.length ? { seedHistory: request.history } : {}),
        ...runControlsForModel(request.model),
        ...(request.settings ? runSettings(request.settings, request.providers !== undefined, env.MAX_COST_PER_RUN_USD) : {}),
        ...(request.systemPrompt ? { systemPrompt: request.systemPrompt } : {}),
        // temperature/max_tokens have an honest home: the per-tier generation
        // knobs. Applied uniformly across tiers, since one OpenAI-shaped value
        // carries no per-tier intent.
        ...(request.temperature !== undefined || request.maxTokens !== undefined
          ? {
              tierParams: {
                t1: tierParam(request), t2: tierParam(request), t3: tierParam(request),
              },
            }
          : {}),
      });
    } catch (err) {
      const message = err instanceof ZodError ? formatZodError(err) : String(err);
      res.status(400).json(openAiError(message));
      return;
    }

    const id = `chatcmpl-${randomUUID().replace(/-/g, '')}`;
    const created = Math.floor(Date.now() / 1000);
    // A client that hangs up mid-run should stop the run, exactly as a socket
    // disconnect does — otherwise it keeps spending on an answer nobody reads.
    const controller = new AbortController();
    res.on('close', () => { if (!res.writableEnded) controller.abort(); });

    if (!request.stream) {
      const sink = new HttpRunSink(() => {});
      try {
        const result = await runChatTurn(payload, {
          env, store, userId, socket: sink, signal: controller.signal, interactive: false,
          // An outside app reaches /v1 only: no memories, connectors or own skills.
          accountContext: !isOutsideApp(caller),
        });
        res.json({
          id, object: 'chat.completion', created, model: request.model,
          choices: [{ index: 0, message: { role: 'assistant', content: result.output }, finish_reason: 'stop' }],
          usage: usageBlock(sink.usage, result),
          cascade: cascadeExtra(result, sink.input),
        });
      } catch (err) {
        const { status, body } = runFailure(err);
        res.status(status).json(body);
      }
      return;
    }

    // ── SSE ──
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      // Stops nginx-style reverse proxies buffering the stream into one blob.
      'X-Accel-Buffering': 'no',
    });
    res.write(streamChunk(id, created, request.model, { role: 'assistant', content: '' }));
    // A comment, which every reader of an event stream leaves out. Without it, proxies and clients
    // take a run whose agents are thinking for a dead connection, and the work done is lost.
    const alive = setInterval(() => {
      if (!res.destroyed && !res.writableEnded) res.write(': working\n\n');
    }, SIGN_OF_LIFE_MS);

    // Opt-in only. Keep a normal empty delta on progress frames so a client
    // can still concatenate content without mixing in agent metadata.
    const activity = activityAsked
      ? new RunActivity(frame => {
          if (!res.destroyed && !res.writableEnded) {
            res.write(streamChunk(id, created, request.model, {}, null, { cascade: { activity: frame } }));
          }
        })
      : undefined;
    let visible = activity ? new ReasoningStream() : undefined;
    let streamed = '';
    let skippingThought = false;
    const sink = new HttpRunSink((text, begins) => {
      // The presenter may wrap reasoning in split <think> blocks. Keep
      // those separate even if the tier also emits a public summary.
      if (visible) {
        // Another reply may think first as well, after words on the way ("I'll look that up").
        // Where that can be without a tag, nothing goes out until it is clear which it is: what
        // is sent cannot be taken back. All of it comes at the end if that never shows.
        if (begins) visible = new ReasoningStream(begins === 'unmarked');
        const part = visible.push(text);
        if (part.reasoning) skippingThought = true;
        text = skippingThought && !streamed ? part.answer.trimStart() : part.answer;
        if (!text) return;
      }
      streamed += text;
      res.write(streamChunk(id, created, request.model, { content: text }));
    }, activity);

    try {
      const result = await runChatTurn(payload, {
        env, store, userId, socket: sink, signal: controller.signal, interactive: false,
        ...(request.settings?.workspace ? {
          // Nothing that could carry the user's code elsewhere (openAddresses in runs.ts, too).
          connectors: false,
          openProject: (signal?: AbortSignal) => projects.open(ownerOf(caller), (frame) => {
            if (!res.destroyed && !res.writableEnded) res.write(streamChunk(id, created, request.model, {}, null, { cascade: { workspace: frame } }));
          }, signal ? { signal } : {}),
        } : {}),
          // An outside app reaches /v1 only: no memories, connectors or own skills.
          accountContext: !isOutsideApp(caller),
      });
      const output = visible ? withoutReasoning(result.output) : result.output;
      const reconciled = reconcileStream(streamed, output);
      if (reconciled.kind === 'diverged' && !activity) {
        // Bytes are already on the wire and SSE cannot retract them, so the
        // only honest ending is a failure. Appending from the common prefix
        // and then sending `stop` would hand the client a corrupted answer
        // labelled successful — strictly worse than an error it can see.
        console.error(
          `[openai-compat] stream diverged from the run output (streamed ${streamed.length} chars, `
          + `output ${result.output.length}) — terminating the stream as an error`,
        );
        res.write(errorFrame(openAiError(
          'The streamed response diverged from the completed answer, so this stream is incomplete. '
            + 'Retry without `stream` to get the authoritative answer in one response.',
          'server_error', null, 'stream_reconciliation_failed',
        )));
      } else {
        if (reconciled.kind === 'append') {
          res.write(streamChunk(id, created, request.model, { content: reconciled.text }));
        } else if (reconciled.kind === 'diverged') {
          // Corrected after its check. This client has said that it reads such frames: the whole
          // answer, to be put in the place of what streamed.
          res.write(streamChunk(id, created, request.model, {}, null, { cascade: { replace: output } }));
        }
        // The `cascade` block rides the terminal frame, which still has a
        // choices[0] — so what the run cost is available on EVERY stream…
        res.write(streamChunk(id, created, request.model, {}, 'stop', { cascade: cascadeExtra(result, sink.input) }));
        // …while the choices-less usage frame stays opt-in, as the streaming
        // shape defines it.
        if (request.includeUsage) {
          res.write(usageChunk(id, created, request.model, usageBlock(sink.usage, result), cascadeExtra(result, sink.input)));
        }
      }
    } catch (err) {
      // Headers are long gone, so the failure has to travel IN the stream.
      // OpenAI does the same: an error event, then the terminator.
      res.write(errorFrame(runFailure(err).body));
    } finally {
      clearInterval(alive);
    }
    res.write('data: [DONE]\n\n');
    res.end();
  });
}

/** Per-tier knobs from the request's OpenAI-shaped sampling parameters. */
function tierParam(request: ParsedCompletionRequest) {
  return {
    ...(request.maxTokens !== undefined ? { maxTokens: request.maxTokens } : {}),
    ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
  };
}

/**
 * Maps a run failure onto an OpenAI-shaped error. Entitlement refusals (daily
 * cap, concurrency) are the caller's problem to retry, so they get 429 rather
 * than a flat 500 that reads as "the server is broken".
 */
function runFailure(err: unknown): { status: number; body: OpenAiError } {
  const message = err instanceof Error ? err.message : String(err);
  if (/daily run limit|concurrent runs/i.test(message)) {
    return { status: 429, body: openAiError(message, 'rate_limit_error', null, 'rate_limit_exceeded') };
  }
  if (err instanceof AppWorkspaceError) {
    return { status: 409, body: openAiError(message, 'invalid_request_error', 'cascade', 'workspace_unavailable') };
  }
  if (/conversation not found/i.test(message)) {
    return { status: 404, body: openAiError(message, 'invalid_request_error') };
  }
  return { status: 500, body: openAiError(message, 'server_error') };
}
