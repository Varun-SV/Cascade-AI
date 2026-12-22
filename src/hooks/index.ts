// ─────────────────────────────────────────────
//  Cascade AI — Hooks: the user's own commands, run around tools and tasks
// ─────────────────────────────────────────────
//
//  A hook is a command the user put in this project's settings (`cascade hooks add`). It runs
//  as the user, outside the sandbox agents' commands run in. What it is about reaches it as
//  environment variables, cut short, and whole as JSON on its standard input; never as part of
//  the command line, where a value could become a command.

import { spawn } from 'node:child_process';
import type { HookDefinition, HooksConfig } from '../types.js';

export const HOOK_EVENTS = ['preToolUse', 'postToolUse', 'preTask', 'postTask'] as const;
export type HookEvent = (typeof HOOK_EVENTS)[number];

const DEFAULT_TIMEOUT_MS = 10_000;
/** A hook that prints without end must not fill the memory, or the model's context. */
const MAX_OUTPUT_CHARS = 8_000;

export interface HookResult {
  success: boolean;
  /** What the hooks printed, up to and including the one that failed. */
  output: string;
  /** Which one failed, and what it said. */
  error?: string;
}

export interface HookContext {
  /** The run was cancelled: a hook going on is stopped with it. */
  signal?: AbortSignal | undefined;
  /** The subtask works under a local-only privacy rule: the hook is told, so it can keep that too. */
  localOnly?: boolean;
}

function envValue(v: unknown): string {
  const raw = typeof v === 'string' ? v : JSON.stringify(v) ?? '';
  // Control characters could change how a script reads its environment, or the terminal.
  // eslint-disable-next-line no-control-regex
  return raw.replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 8192);
}

const covers = (pattern: string, tool: string): boolean =>
  (pattern.endsWith('*') ? tool.startsWith(pattern.slice(0, -1)) : pattern === tool);

export class HooksRunner {
  constructor(private readonly config: HooksConfig, private readonly cwd: string = process.cwd()) {}

  /** Whether there is a hook for any of these. */
  has(...events: HookEvent[]): boolean {
    return events.some((e) => (this.config[e]?.length ?? 0) > 0);
  }

  runPreToolUse(tool: string, input: Record<string, unknown>, context: HookContext = {}): Promise<HookResult> {
    return this.run('preToolUse', { tool, input, ...pathOf(input) }, context, tool);
  }

  /** `error`: the tool failed, and with what; `output` is empty then. */
  runPostToolUse(tool: string, output: string, input: Record<string, unknown> = {}, error?: string, context: HookContext = {}): Promise<HookResult> {
    return this.run('postToolUse', { tool, input, ...pathOf(input), output, ...(error !== undefined ? { error } : {}) }, context, tool);
  }

  runPreTask(prompt: string, context: HookContext = {}): Promise<HookResult> {
    return this.run('preTask', { prompt }, context);
  }

  runPostTask(output: string, durationMs: number, status: 'completed' | 'cancelled' | 'failed' = 'completed'): Promise<HookResult> {
    return this.run('postTask', { output, duration_ms: durationMs, status }, {});
  }

  /** One after the other, in the order they were written, until one fails. */
  private async run(event: HookEvent, about: Record<string, unknown>, context: HookContext, tool?: string): Promise<HookResult> {
    const printed: string[] = [];
    const facts = { event, ...about, local_only: context.localOnly === true };
    const env = Object.fromEntries(Object.entries(facts).map(([k, v]) => [`CASCADE_${k.toUpperCase()}`, typeof v === 'boolean' ? (v ? '1' : '') : envValue(v)]));
    for (const hook of this.config[event] ?? []) {
      if (tool && hook.tools?.length && !hook.tools.some((p) => covers(p, tool))) continue;
      const { ok, output, why } = await runHook(hook, env, JSON.stringify(facts), this.cwd, context.signal);
      if (output) printed.push(output);
      if (!ok) {
        const said = output ? `: ${output}` : '';
        return { success: false, output: printed.join('\n'), error: `${hook.name ? `"${hook.name}"` : `"${hook.command}"`} ${why}${said}` };
      }
    }
    return { success: true, output: printed.join('\n') };
  }
}

/** The file a call is about, when it names one: what most hooks want. */
function pathOf(input: Record<string, unknown>): { path?: string } {
  return typeof input['path'] === 'string' ? { path: input['path'] } : {};
}

function runHook(hook: HookDefinition, env: Record<string, string>, stdin: string, cwd: string, signal?: AbortSignal): Promise<{ ok: boolean; output: string; why: string }> {
  const windows = process.platform === 'win32';
  const limit = hook.timeout ?? DEFAULT_TIMEOUT_MS;
  return new Promise((resolve) => {
    if (signal?.aborted) { resolve({ ok: false, output: '', why: 'was not run: the run was cancelled' }); return; }
    const child = spawn(windows ? 'cmd.exe' : '/bin/sh', windows ? ['/d', '/s', '/c', `"${hook.command}"`] : ['-c', hook.command], {
      cwd, env: { ...process.env, ...env }, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
      windowsVerbatimArguments: windows,
      // A group of its own, so that what the command started can be stopped with it.
      detached: !windows,
    });
    let output = '';
    let over = false;
    const keep = (chunk: Buffer) => { if (output.length < MAX_OUTPUT_CHARS) output = (output + chunk.toString('utf8')).slice(0, MAX_OUTPUT_CHARS); };
    const settle = (ok: boolean, why: string) => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancelled);
      resolve({ ok, output: output.trim(), why });
    };
    const kill = () => {
      if (child.pid === undefined) return;
      if (windows) spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true }).on('error', () => {});
      else { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone already */ } }
    };
    const cancelled = () => { kill(); settle(false, 'was stopped: the run was cancelled'); };
    const timer = setTimeout(() => { kill(); settle(false, `took longer than ${limit / 1000} s and was stopped`); }, limit);
    signal?.addEventListener('abort', cancelled, { once: true });
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    child.on('error', (e) => settle(false, `could not be started (${e.message})`));
    child.on('close', (code, by) => settle(code === 0, code === null ? `was ended by ${by}` : `exited with ${code}`));
    child.stdin.on('error', () => { /* a hook need not read it */ });
    child.stdin.end(stdin);
  });
}
