// ─────────────────────────────────────────────
//  Cascade AI — Runtime Tool Creator (opt-in)
// ─────────────────────────────────────────────
//
//  Allows Cascade to generate and register new tools at runtime when no
//  existing tool can handle a required operation.
//
//  SAFETY:
//  - Requires `enableToolCreation: true` in config (on by default)
//  - Generated tools always run confined: in a hard V8 isolate when the
//    optional isolated-vm addon loads, otherwise in the WebAssembly sandbox
//    (sandbox/wasm-sandbox.ts), which every install has. Neither can see Node.
//  - Generated tools CAN call existing registered cascade tools via callTool()
//  - Dangerous tool access requires approval via the PermissionEscalator chain
//    (T3 → T2 → T1 → user) before execution
//  - Tools are session-scoped and not persisted
//

import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { statePath, STATE } from '../config/project-state.js';
import { BaseTool } from './base.js';
import { safeFetch } from './utils/safe-fetch.js';
import { runInWasmSandbox } from './sandbox/wasm-sandbox.js';
import type { ToolExecuteOptions } from '../types.js';
import type { ToolRegistry } from './registry.js';
import type { CascadeRouter } from '../core/router/index.js';
import type { PermissionEscalator } from '../core/permissions/escalator.js';
import type { PermissionRequest } from '../types.js';
import { parseModelJson } from '../utils/json-extract.js';
import { nativeRun } from '../utils/crash-note.js';

export type SandboxMode = 'isolate' | 'wasm' | 'auto';

/**
 * The configured sandbox as one this file runs. 'worker' — a bare thread,
 * which confined nothing — is retired, and a config that still names it gets
 * the WebAssembly sandbox; anything unknown gets the default.
 */
export function sandboxModeOf(configured: unknown): SandboxMode {
  if (configured === 'worker') return 'wasm';
  return configured === 'isolate' || configured === 'wasm' ? configured : 'auto';
}

/**
 * Whether to run a tool in isolated-vm rather than the WebAssembly sandbox.
 * 'auto' does on every platform but Windows: there a person's CLI died the
 * moment an agent-written tool started, with no error and no exit handler run,
 * which is how a native crash looks; isolated-vm is a native addon and the
 * WebAssembly sandbox is not. It confines the code the same way, only slower.
 * Asked for by name ('isolate'), isolated-vm still runs on Windows.
 */
export function usesIsolate(mode: SandboxMode, platform: NodeJS.Platform = process.platform): boolean {
  return mode === 'isolate' || (mode === 'auto' && platform !== 'win32');
}

// ── Optional hard-isolate runtime (isolated-vm) ────
//
//  `isolated-vm` runs generated code in a hard V8 isolate whose global has NO
//  Node built-ins at all, reaching the host ONLY through the escalator-gated
//  `callTool` and SSRF-guarded `fetch` bridges. It is faster than the
//  WebAssembly sandbox and confines the same way, but it is an optional native
//  dependency — absent from the desktop app, and wherever it failed to build —
//  so the WebAssembly sandbox runs the tool instead.
//
//  The addon's surface is declared LOCALLY (structural types below) and loaded via
//  a non-literal dynamic import: a literal `import type ... from 'isolated-vm'`
//  makes COMPILATION require the optional module to be installed, which broke the
//  release build wherever it didn't install (e.g. the Node 20 CI publish job had
//  no matching prebuild). Nothing here may reference the module's own types.

interface IvmContext {
  global: { set(name: string, value: unknown): Promise<void> };
}
interface IvmScript {
  run(context: IvmContext, options?: { timeout?: number; promise?: boolean }): Promise<unknown>;
}
interface IvmIsolate {
  createContext(): Promise<IvmContext>;
  compileScript(code: string): Promise<IvmScript>;
  dispose(): void;
}
interface IvmModule {
  Isolate: new (options?: { memoryLimit?: number }) => IvmIsolate;
  Reference: new (value: unknown) => unknown;
  ExternalCopy: new (value: unknown) => { copyInto(): unknown };
}

// undefined = not yet attempted; null = unavailable (absent / failed to build).
let ivmCache: IvmModule | null | undefined;
let ivmWarned = false;

async function loadIsolatedVm(): Promise<IvmModule | null> {
  if (ivmCache !== undefined) return ivmCache;
  try {
    // Non-literal specifier: tsc must not resolve the OPTIONAL module at compile
    // time, and bundlers keep the import dynamic instead of inlining it.
    const specifier = 'isolated-vm';
    const mod = (await import(specifier)) as { default?: IvmModule } & IvmModule;
    ivmCache = mod.default ?? mod;
  } catch {
    ivmCache = null;
  }
  return ivmCache;
}

function safeJsonParse(text: unknown): Record<string, unknown> {
  if (typeof text !== 'string') return {};
  try {
    const v = JSON.parse(text);
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

// ── Generated tool schema ──────────────────────

export interface GeneratedToolSpec {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** Raw JS function body — receives `input`, `fetch`, and `callTool`. Returns string | Promise<string> */
  executeCode: string;
  isDangerous: boolean;
  /**
   * Whether this tool's source is trusted (generated in THIS session) vs untrusted
   * (loaded from disk or received from a peer). Untrusted tools always re-escalate
   * their dangerous actions. Never persisted as trusted — forced false on reload.
   */
  trusted?: boolean;
}

/**
 * Wrap a generated `inputSchema` into a valid JSON Schema object. LLMs commonly
 * emit just a properties map (`{ path: { type, description } }`); passed through
 * as-is that is malformed for every provider's function-calling. Detect the
 * already-correct shape and otherwise wrap it so created tools are callable on
 * Anthropic, OpenAI, Gemini, and Ollama alike.
 */
export function normalizeToolSchema(schema: Record<string, unknown>): Record<string, unknown> {
  if (schema && schema['type'] === 'object' && typeof schema['properties'] === 'object') {
    return schema;
  }
  const properties = (schema && typeof schema === 'object') ? schema : {};
  return {
    type: 'object',
    properties,
    required: Object.keys(properties),
  };
}

/** Normalised capability fingerprint, used to avoid re-creating the same tool. */
function capabilityKey(text: string): string {
  return Array.from(
    new Set((text.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter(w => w.length > 2)),
  ).sort().join(' ');
}

// ── Limits and bridges ─────────────────────────
//
//  Generated (LLM-authored, hence UNTRUSTED) code never runs in the main
//  process. Whichever sandbox runs it, Cascade's privileged objects (registry,
//  router, the PermissionEscalator) stay here, reached ONLY through the
//  callTool bridge the escalator gates and the fetch bridge safeFetch guards.

const DYNAMIC_TOOL_TIMEOUT_MS = 15_000;
const DYNAMIC_FETCH_MAX = 1_000_000;
/**
 * Host calls (`callTool` and `fetch` together) one run of a tool may make,
 * and how many may be under way at once — the rest wait their turn. What
 * each holds on the main thread is outside the sandbox's memory cap.
 */
export const DYNAMIC_HOST_CALLS = 100;
export const DYNAMIC_HOST_CONCURRENCY = 4;

/**
 * A budget for one run's host calls (see DYNAMIC_HOST_CALLS): `run(refused,
 * fn)` runs `fn` when a turn comes, or gives `refused` once the run has
 * made its share.
 */
export function hostCallBudget(total = DYNAMIC_HOST_CALLS, atOnce = DYNAMIC_HOST_CONCURRENCY) {
  let started = 0;
  let running = 0;
  const waiting: Array<() => void> = [];
  return async <T>(refused: T, fn: () => Promise<T>): Promise<T> => {
    if (++started > total) return refused;
    // A finishing call hands its turn straight to the next one waiting.
    if (running >= atOnce) await new Promise<void>((resolve) => waiting.push(resolve));
    else running++;
    try {
      return await fn();
    } finally {
      const next = waiting.shift();
      if (next) next(); else running--;
    }
  };
}

/**
 * Validate that generated code compiles with the SAME async signature the sandbox
 * uses to run it, so `await callTool(...)` / `await fetch(...)` are valid (a plain
 * sync `new Function` wrongly rejects every I/O tool). Reused on creation AND when
 * re-validating untrusted persisted/peer specs before re-registering them.
 */
export function isExecutableToolCode(code: string): boolean {
  try {
    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as FunctionConstructor;
    new AsyncFunction('input', 'callTool', 'fetch', 'console', code);
    return true;
  } catch {
    return false;
  }
}

/**
 * A response body as text, at most `maxChars` of it: read as it arrives and
 * the transfer cancelled once enough is in, so a huge response is never held
 * whole on this thread. UTF-8 takes at most 4 bytes a character, which
 * bounds what is read before decoding.
 */
export async function readCapped(resp: Response, maxChars: number): Promise<string> {
  const reader = resp.body?.getReader();
  if (!reader) return '';
  const maxBytes = maxChars * 4;
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (bytes < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      bytes += value.byteLength;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  const text = new TextDecoder().decode(Buffer.concat(chunks).subarray(0, maxBytes));
  return text.length > maxChars ? text.slice(0, maxChars) : text;
}

/** Run an agent-supplied fetch on the MAIN thread through the SSRF guard, marshaling
 *  a minimal Response for the sandbox (a real Response can't cross into it). */
async function bridgeFetch(
  url: string,
  init: unknown,
  signal?: AbortSignal,
): Promise<{ ok: boolean; status: number; statusText: string; contentType: string; body: string } | { __error: string }> {
  try {
    const i = (init && typeof init === 'object') ? (init as Record<string, unknown>) : {};
    const resp = await safeFetch(url, {
      method: typeof i['method'] === 'string' ? (i['method'] as string) : undefined,
      headers: i['headers'] as Record<string, string> | undefined,
      body: typeof i['body'] === 'string' ? (i['body'] as string) : undefined,
      ...(signal ? { signal } : {}),
    });
    const contentType = resp.headers.get('content-type') ?? '';
    let body = '';
    try { body = await readCapped(resp, DYNAMIC_FETCH_MAX); } catch { body = ''; }
    return { ok: resp.ok, status: resp.status, statusText: resp.statusText, contentType, body };
  } catch (err) {
    // SSRF block / network error → reject the sandbox's fetch (like a real failure).
    return { __error: err instanceof Error ? err.message : String(err) };
  }
}

function cancelledMessage(name: string): string {
  return `Dynamic tool "${name}" was stopped: its run was cancelled.`;
}

// ── Dynamic tool class factory ─────────────────

class DynamicTool extends BaseTool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  // The guest has no filesystem; it reaches files only through callTool.
  override readonly delegatesToTools = true;
  private executeCode: string;
  private _isDangerous: boolean;
  private registry: ToolRegistry;
  /** Resolve the CURRENT escalator at call time — covers tools registered before
   *  the per-run escalator was wired (persisted at init, received from a peer). */
  private getEscalator: () => PermissionEscalator | undefined;
  /** Untrusted = loaded from disk / a peer; its dangerous calls always re-prompt. */
  private trusted: boolean;
  /** Resolve the configured sandbox mode at call time (default 'auto'). */
  private getSandboxMode: () => SandboxMode;
  /** Optional diagnostics sink (routed through the host so it survives the Ink TUI). */
  private log: (msg: string) => void;

  constructor(
    spec: GeneratedToolSpec,
    registry: ToolRegistry,
    getEscalator: () => PermissionEscalator | undefined,
    trusted: boolean,
    getSandboxMode: () => SandboxMode = () => 'auto',
    log: (msg: string) => void = () => {},
  ) {
    super();
    this.name = spec.name;
    this.description = spec.description;
    this.inputSchema = spec.inputSchema;
    this.executeCode = spec.executeCode;
    this._isDangerous = spec.isDangerous;
    this.registry = registry;
    this.getEscalator = getEscalator;
    this.trusted = trusted;
    this.getSandboxMode = getSandboxMode;
    this.log = log;
  }

  isDangerous(): boolean {
    return this._isDangerous;
  }

  async execute(input: Record<string, unknown>, options: ToolExecuteOptions): Promise<string> {
    const registry = this.registry;
    // Called from another agent-written tool's code — or its own — each call
    // would start another sandbox with a fresh budget, round and round until
    // the outer deadline: refused.
    if (options.dynamicTool) {
      return `Not run: dynamic tool "${this.name}" was called from dynamic tool "${options.dynamicTool}", and agent-written tools do not call each other or themselves.`;
    }

    // callTool runs on the MAIN thread (the sandbox bridges to it). Dangerous tools
    // require escalation; when NO approver is available we DEFAULT-DENY rather than
    // execute. Untrusted tools always re-prompt (forceReprompt bypasses the cache).
    // `ended` fires when the sandbox run is over — its deadline, or any other
    // end: nothing the guest asked for starts after that, a question still
    // waiting for an answer is withdrawn, and a tool still running is told to
    // stop, as a cancelled run tells it.
    const budget = hostCallBudget();
    const browserBatch = options.browserBatch ?? { acted: false };
    const tooMany = `Not run: dynamic tool "${this.name}" made more than ${DYNAMIC_HOST_CALLS} calls to tools and fetch.`;
    const callTool = (toolName: string, toolInput: Record<string, unknown>, ended?: AbortSignal): Promise<string> =>
      budget(tooMany, () => callToolNow(toolName, toolInput, ended));
    const callToolNow = async (toolName: string, toolInput: Record<string, unknown>, ended?: AbortSignal): Promise<string> => {
      if (ended?.aborted) return `Not run: dynamic tool "${this.name}" had already ended.`;
      if (!registry.hasTool(toolName)) return `Tool not found: ${toolName}`;
      // Refuse before approval can relabel the stale ref using a newer view.
      // The registry also checks and advances this shared state atomically
      // before execution, covering concurrent nested calls.
      if (toolName === 'browser_control' && typeof toolInput['ref'] === 'string' && browserBatch.acted) {
        return 'Tool error: A previous browser_control call may have changed the page. This ref was not executed. Observe the current page and issue a new call using its refs.';
      }

      // The registry's whole approval policy — the built-in list, the user's
      // tools.requireApprovalFor, and isDangerous() — as a worker's own call
      // goes by.
      if (registry.requiresApproval(toolName)) {
        // A nested call naming a local-only file makes the caller local-only
        // before anyone is asked, as a worker's own call does: its request
        // then goes to the user, not to the tier models, and no approval a
        // model gave earlier answers it.
        const named = typeof toolInput['path'] === 'string' ? toolInput['path'] : undefined;
        if (named && options.isOffline?.() !== true && options.mayRead
          && !options.mayRead(path.resolve(registry.getWorkspaceRoot(), named), 'model')) {
          return `Not run: ${named} is local-only (privacy.paths), and no private model can take this subtask on.`;
        }
        const escalator = this.getEscalator();
        if (!escalator) {
          return `Permission denied for "${toolName}": dynamic tool "${this.name}" has no approver available (default-deny).`;
        }
        // What the person sees, and whether an earlier "always" may answer for
        // them — as the worker asks it. A tool that offers neither is shown
        // as called. Without this, a generated tool reached `browser_control`
        // with no element named and no forced prompt before a payment.
        const shown = (registry.getTool(toolName) as {
          forApproval?: (input: Record<string, unknown>, sessionId: string, actorId?: string) => { input: Record<string, unknown>; alwaysAsk: boolean };
        } | undefined)?.forApproval?.(toolInput, options.sessionId, options.tierId);
        const req: PermissionRequest = {
          // Unique to the call: two from one run in the same millisecond
          // would otherwise share it, and the answer to one end both.
          id: `dynamic-${this.name}-${toolName}-${randomUUID()}`,
          requestedBy: `dynamic_tool:${this.name}`,
          parentT2Id: options.tierId,
          toolName,
          input: shown?.input ?? toolInput,
          isDangerous: registry.isDangerous(toolName),
          subtaskContext: `Dynamic tool "${this.name}" (${this.trusted ? 'trusted' : 'UNTRUSTED'}) requesting access to "${toolName}"`,
          sectionContext: `Dynamic tool "${this.name}"`,
          trustedDelegate: this.trusted,
          forceReprompt: !this.trusted || shown?.alwaysAsk === true,
          localOnly: options.isOffline?.() === true,
        };
        const decision = await escalator.requestPermission(req, ended);
        if (!decision.approved) {
          return `Permission denied for ${toolName} (decided by ${decision.decidedBy}).`;
        }
      }
      if (ended?.aborted) return `Not run: dynamic tool "${this.name}" had already ended.`;

      try {
        const signal = ended && options.signal ? AbortSignal.any([ended, options.signal]) : (ended ?? options.signal);
        const result = await registry.execute(toolName, toolInput, { ...options, browserBatch, dynamicTool: this.name, ...(signal ? { signal } : {}) });
        return typeof result === 'string' ? result : JSON.stringify(result);
      } catch (err) {
        return `Error calling ${toolName}: ${err instanceof Error ? err.message : String(err)}`;
      }
    };

    // fetch is the guest's way off the machine. Asked at the moment of sending:
    // a local-only file read through callTool earlier in this same run makes
    // the caller local-only, and what the guest read must then stay here.
    // The run's signal too: a cancelled run stops a request still going.
    const sendOut: typeof bridgeFetch = (url, init, ended) => budget({ __error: tooMany }, async () => (options.isOffline?.()
      ? { __error: 'fetch is unavailable to a local-only subtask (privacy.paths).' }
      : ended?.aborted
        ? { __error: 'the dynamic tool had already ended.' }
        : bridgeFetch(url, init, ended && options.signal ? AbortSignal.any([ended, options.signal]) : (ended ?? options.signal))));

    // Choose the executor. 'isolate'/'auto' prefer the hard V8 isolate, and run
    // in the WebAssembly sandbox when isolated-vm isn't loadable ('isolate' says
    // so once); 'wasm' always uses the WebAssembly sandbox. Both confine the code.
    const mode = this.getSandboxMode();
    if (usesIsolate(mode)) {
      const ivm = await loadIsolatedVm();
      if (ivm) {
        // A crash in native code ends the process with nothing to catch it: the
        // host is told what was running, so the next start can say so.
        const over = nativeRun(`running the agent-written tool ${this.name} in the isolated-vm sandbox`);
        try {
          return await this.runInIsolate(ivm, input, callTool, sendOut, options.signal);
        } finally {
          over();
        }
      }
      if (mode === 'isolate' && !ivmWarned) {
        ivmWarned = true;
        this.log('[tool-creator] isolated-vm is not available (not installed or failed to build) — dynamic tools run in the WebAssembly sandbox instead, which confines them the same way.');
      }
    }
    return this.runInWasm(input, callTool, sendOut, options.signal);
  }

  /**
   * Run the generated code in a hard V8 isolate (isolated-vm). The isolate global
   * has no Node built-ins, so the code cannot see `process`, `require`, the
   * filesystem, or the network — it reaches the host ONLY through the injected
   * `callTool` (escalator-gated on the main thread) and `fetch` (SSRF-guarded via
   * bridgeFetch). `script.run({ timeout })` bounds synchronous CPU; an outer
   * wall-clock race + `isolate.dispose()` bounds async runaway (a never-resolving
   * await), as the WebAssembly sandbox's own deadline does.
   */
  private async runInIsolate(
    ivm: IvmModule,
    input: Record<string, unknown>,
    callTool: (name: string, input: Record<string, unknown>, ended?: AbortSignal) => Promise<string>,
    sendOut: typeof bridgeFetch,
    cancelled?: AbortSignal,
  ): Promise<string> {
    const timeoutMs = Math.max(200, Number(process.env['CASCADE_DYNAMIC_TOOL_TIMEOUT_MS']) || DYNAMIC_TOOL_TIMEOUT_MS);
    const isolate = new ivm.Isolate({ memoryLimit: 128 });
    // As in the WebAssembly sandbox: the run's end ends what it started.
    const ended = new AbortController();
    let disposed = false;
    const dispose = () => {
      ended.abort(new Error('the isolate run ended'));
      if (!disposed) { disposed = true; try { isolate.dispose(); } catch { /* already gone */ } }
    };

    try {
      const context = await isolate.createContext();
      const jail = context.global;

      // Host bridges — the ONLY capabilities the isolate has. callTool is already
      // escalator-gated (dangerous tools) in execute(); fetch is SSRF-guarded.
      await jail.set('_callTool', new ivm.Reference(async (name: string, inputJson: string) => {
        const out = await callTool(String(name), safeJsonParse(inputJson), ended.signal);
        return String(out);
      }));
      await jail.set('_fetch', new ivm.Reference(async (url: string, initJson: string) => {
        const r = await sendOut(String(url), safeJsonParse(initJson), ended.signal);
        return JSON.stringify(r);
      }));
      await jail.set('_input', new ivm.ExternalCopy(input).copyInto());
      await jail.set('_code', this.executeCode);

      // In-isolate preamble: rebuild the same (input, callTool, fetch, console)
      // async signature the generated body expects, marshaling across the boundary.
      const bootstrap = `
        const callTool = (name, toolInput) => _callTool.apply(undefined,
          [String(name), JSON.stringify(toolInput || {})],
          { result: { promise: true }, arguments: { copy: true } });
        const fetch = async (url, init) => {
          const raw = await _fetch.apply(undefined,
            [String(url), JSON.stringify(init || null)],
            { result: { promise: true }, arguments: { copy: true } });
          const r = JSON.parse(raw);
          if (r && r.__error) throw new Error(r.__error);
          return {
            ok: r.ok, status: r.status, statusText: r.statusText,
            headers: { get: (k) => (String(k).toLowerCase() === 'content-type' ? r.contentType : null) },
            text: async () => r.body,
            json: async () => JSON.parse(r.body),
          };
        };
        const console = { log() {}, error() {} };
        const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
        const fn = new AsyncFunction('input', 'callTool', 'fetch', 'console', _code);
        (async () => { const r = await fn(_input, callTool, fetch, console); return String(r == null ? '' : r); })();
      `;
      const script = await isolate.compileScript(bootstrap);
      const runPromise = (script.run(context, { timeout: timeoutMs, promise: true }) as Promise<unknown>)
        .then((v) => String(v ?? ''));
      const timeoutPromise = new Promise<string>((resolve) => {
        const t = setTimeout(() => {
          dispose();
          resolve(`Dynamic tool "${this.name}" timed out after ${timeoutMs}ms and was terminated.`);
        }, timeoutMs + 500);
        t.unref?.();
      });
      // A cancelled run ends the isolate at once, not at its deadline.
      let stop: (() => void) | undefined;
      const cancelPromise = new Promise<string>((resolve) => {
        stop = () => { dispose(); resolve(cancelledMessage(this.name)); };
        if (cancelled?.aborted) stop();
        else cancelled?.addEventListener('abort', stop, { once: true });
      });
      try {
        return await Promise.race([runPromise, timeoutPromise, cancelPromise]);
      } finally {
        if (stop) cancelled?.removeEventListener('abort', stop);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/timed? out/i.test(msg)) {
        return `Dynamic tool "${this.name}" timed out after ${timeoutMs}ms and was terminated.`;
      }
      return `Tool error: ${msg}`;
    } finally {
      dispose();
    }
  }

  /**
   * Run the generated code in the WebAssembly sandbox: QuickJS on a thread of
   * its own, with no Node at all, reaching the host through the same two
   * bridges as the isolate. Always available — it ships with Cascade.
   */
  private async runInWasm(
    input: Record<string, unknown>,
    callTool: (name: string, input: Record<string, unknown>, ended?: AbortSignal) => Promise<string>,
    sendOut: typeof bridgeFetch,
    cancelled?: AbortSignal,
  ): Promise<string> {
    const timeoutMs = Math.max(200, Number(process.env['CASCADE_DYNAMIC_TOOL_TIMEOUT_MS']) || DYNAMIC_TOOL_TIMEOUT_MS);
    const outcome = await runInWasmSandbox(this.executeCode, input, {
      callTool,
      fetch: async (url, init, ended) => {
        const r = await sendOut(url, init, ended);
        if ('__error' in r) throw new Error(r.__error);
        return JSON.stringify(r);
      },
    }, { timeoutMs, ...(cancelled ? { signal: cancelled } : {}) });
    if (outcome.kind === 'ok') return outcome.value;
    if (outcome.kind === 'cancelled') return cancelledMessage(this.name);
    if (outcome.kind === 'timeout') {
      return `Dynamic tool "${this.name}" timed out after ${timeoutMs}ms and was terminated.`;
    }
    return `Tool error: ${outcome.message}`;
  }
}

// ── ToolCreator class ──────────────────────────

const TOOL_CREATOR_PROMPT = `You are a tool-generation assistant for the Cascade AI system.
Generate a minimal, safe JavaScript tool function for the described operation.

Rules:
- Return ONLY a JSON object with these fields: name, description, inputSchema, executeCode, isDangerous
- executeCode is a self-contained JavaScript async function body that:
  - Receives: input (object), fetch (for HTTP), callTool(toolName, input) (to call any registered cascade tool)
  - Returns: a string result
  - For file operations, prefer: await callTool('file_read', { path: input.path })
  - For shell commands, prefer: await callTool('shell', { command: 'ls -la' })
  - For pure computation / HTTP: use fetch or built-ins (JSON, Math, Date, String, Number, Array, Object)
  - Must complete in under 15 seconds
- isDangerous: true if the tool calls dangerous cascade tools (shell, file_write, file_delete, git) or makes HTTP calls that write data
- name must be snake_case, start with "dynamic_", max 40 chars
- description must be ≤ 120 chars

Example for a file-summary tool:
{
  "name": "dynamic_summarize_file",
  "description": "Read a file and return a one-paragraph summary",
  "inputSchema": { "path": { "type": "string", "description": "File path to summarize" } },
  "executeCode": "const content = await callTool('file_read', { path: input.path }); return content.slice(0, 500);",
  "isDangerous": false
}

Return ONLY valid JSON — no other text.`;

export class ToolCreator {
  private router: CascadeRouter;
  private registry: ToolRegistry;
  private escalator?: PermissionEscalator;
  private workspacePath?: string;
  /** When false, persisted tools are neither loaded nor written. */
  private persistEnabled: boolean;
  /** Sandbox runtime for generated tools; passed to each DynamicTool. */
  private sandboxMode: SandboxMode;
  private logger?: (msg: string) => void;
  /** name → spec, for persistence, broadcast, and re-registration. */
  private specs = new Map<string, GeneratedToolSpec>();
  /** capability fingerprint → tool name, so the same need isn't re-generated. */
  private capabilityIndex = new Map<string, string>();

  constructor(
    router: CascadeRouter,
    registry: ToolRegistry,
    workspacePath?: string,
    persistEnabled = true,
    sandboxMode: SandboxMode = 'auto',
  ) {
    this.router = router;
    this.registry = registry;
    this.workspacePath = workspacePath;
    this.persistEnabled = persistEnabled;
    this.sandboxMode = sandboxMode;
  }

  setPermissionEscalator(escalator: PermissionEscalator): void {
    this.escalator = escalator;
  }

  /** Route diagnostics through the host (Cascade) so they survive the Ink TUI. */
  setLogger(fn: (msg: string) => void): void {
    this.logger = fn;
  }

  /** Returns the stored spec for a created tool (for peer broadcast). */
  getSpec(name: string): GeneratedToolSpec | undefined {
    return this.specs.get(name);
  }

  private log(msg: string): void {
    if (this.logger) this.logger(msg);
  }

  /**
   * Generate a new tool from a description and register it with the ToolRegistry.
   * Returns the tool name on success, or null on failure (with a logged reason —
   * failures are no longer swallowed silently). Reuses an existing tool when the
   * same capability has already been created (dedup) so peers/runs don't
   * regenerate identical tools.
   */
  async createTool(description: string, context: string): Promise<string | null> {
    // ── Dedup: reuse a previously created tool for the same capability ──
    const key = capabilityKey(`${description} ${context}`);
    const existing = this.capabilityIndex.get(key);
    if (existing && this.registry.hasTool(existing)) {
      this.log(`[tool-creator] Reusing existing tool "${existing}" for: ${description.slice(0, 80)}`);
      return existing;
    }

    const prompt = `${TOOL_CREATOR_PROMPT}

Task context: ${context.slice(0, 200)}
Required capability: ${description.slice(0, 300)}`;

    let spec: GeneratedToolSpec | null = null;
    // One retry — weak models often miss strict-JSON on the first attempt.
    for (let attempt = 1; attempt <= 2 && !spec; attempt++) {
      try {
        const result = await this.router.generate('T3', {
          messages: [{ role: 'user', content: prompt }],
          maxTokens: 800,
        });
        const parsed = parseModelJson<GeneratedToolSpec>(result.content, 'object');
        if (!parsed) {
          this.log(`[tool-creator] Attempt ${attempt}: model returned no JSON object.`);
          continue;
        }
        if (!parsed.name || !parsed.description || !parsed.executeCode || !parsed.inputSchema) {
          this.log(`[tool-creator] Attempt ${attempt}: spec missing required fields (name/description/executeCode/inputSchema).`);
          continue;
        }
        spec = parsed;
      } catch (err) {
        this.log(`[tool-creator] Attempt ${attempt} failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (!spec) {
      this.log(`[tool-creator] Could not generate a tool for: ${description.slice(0, 80)}`);
      return null;
    }

    // Wrap a bare properties map into a valid object schema so the tool is
    // callable across every provider.
    spec.inputSchema = normalizeToolSchema(spec.inputSchema);

    // Ensure a unique name
    if (this.specs.has(spec.name) || this.registry.hasTool(spec.name)) {
      spec.name = `${spec.name}_${Date.now() % 10000}`;
    }

    // Validate the code compiles with the sandbox's async signature before
    // registering (the v0.9.5 fix — a sync check wrongly rejected every I/O tool).
    if (!isExecutableToolCode(spec.executeCode)) {
      this.log(`[tool-creator] Generated code for "${spec.name}" has a syntax error — discarded.`);
      return null;
    }

    // Generated in THIS session → trusted.
    this.registerSpec(spec, true);
    this.capabilityIndex.set(key, spec.name);
    this.log(`[tool-creator] Created tool "${spec.name}".`);

    // Persist so the tool survives future runs (peers are notified by the T2
    // manager over its worker bus right after this returns).
    void this.persist();

    return spec.name;
  }

  /**
   * Register a spec (from createTool, disk, or a peer) into the registry.
   * Idempotent — a name already present is skipped. `trusted` is set by the
   * caller and never inherited from disk: createTool passes true; persisted and
   * peer-broadcast specs pass false, so their dangerous actions always re-escalate.
   * The DynamicTool resolves the escalator lazily (`() => this.escalator`) so a
   * later setPermissionEscalator covers tools registered before the run wired it.
   */
  registerSpec(spec: GeneratedToolSpec, trusted = false): void {
    spec.trusted = trusted;
    if (this.registry.hasTool(spec.name)) {
      this.specs.set(spec.name, spec);
      return;
    }
    const tool = new DynamicTool(
      spec,
      this.registry,
      () => this.escalator,
      trusted,
      () => this.sandboxMode,
      (msg) => this.log(msg),
    );
    this.registry.register(tool);
    this.specs.set(spec.name, spec);
    this.capabilityIndex.set(capabilityKey(`${spec.description}`), spec.name);
  }

  /** Load tools persisted by previous runs and register them — as UNTRUSTED, and
   *  only after re-validating each spec (its source could have been tampered with
   *  or authored during a prior prompt-injected run). Untrusted tools re-escalate
   *  any dangerous action, so a silently-reloaded tool can't act without approval. */
  async loadPersistedTools(): Promise<void> {
    if (!this.workspacePath || !this.persistEnabled) return;
    const file = statePath(this.workspacePath, STATE.dynamicTools);
    try {
      const raw = await fs.readFile(file, 'utf-8');
      const specs = JSON.parse(raw) as GeneratedToolSpec[];
      if (!Array.isArray(specs)) return;
      let loaded = 0;
      let skipped = 0;
      for (const spec of specs) {
        if (!(spec?.name && spec.description && spec.executeCode && spec.inputSchema)
            || !isExecutableToolCode(spec.executeCode)) {
          skipped++;
          continue;
        }
        spec.inputSchema = normalizeToolSchema(spec.inputSchema);
        this.registerSpec(spec, false); // persisted → untrusted
        loaded++;
      }
      if (loaded || skipped) {
        this.log(`[tool-creator] Loaded ${loaded} persisted tool(s) as untrusted${skipped ? `, skipped ${skipped} invalid` : ''}.`);
      }
    } catch {
      // No persisted file yet, or unreadable — start fresh.
    }
  }

  private async persist(): Promise<void> {
    if (!this.workspacePath || !this.persistEnabled) return;
    const file = statePath(this.workspacePath, STATE.dynamicTools);
    const dir = path.dirname(file);
    try {
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(file, JSON.stringify(Array.from(this.specs.values()), null, 2), 'utf-8');
    } catch (err) {
      this.log(`[tool-creator] Failed to persist tools: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** Returns the names of all tools created in this session. */
  getCreatedTools(): string[] {
    return Array.from(this.specs.keys());
  }
}
