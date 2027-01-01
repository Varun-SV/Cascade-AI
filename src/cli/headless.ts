// ─────────────────────────────────────────────
//  Cascade AI — Headless single-prompt run (cascade run / -p)
// ─────────────────────────────────────────────
//
// Bypasses the Ink REPL so the command works in non-TTY contexts (CI, pipes,
// scripts). Progress and the cost go to stderr; the answer goes to stdout so
// `cascade run "..." | jq ...` works cleanly. Returns the exit status:
//   0  the run answered
//   1  it failed (setup, a provider, or a run that could not complete)
//   2  it was used wrongly (no prompt)
//   130  it was cancelled (SIGINT)

import chalk from 'chalk';
import type { CascadeConfig, CascadeRunResult, CascadeRunOptions } from '../types.js';
import { ProvidersWaitingError } from '../config/held-providers.js';
import { ConfigManager, hasUsableProvider } from '../config/index.js';
import { SpendLog } from '../core/router/spending.js';
import { FolderPreview } from './preview.js';
import { Cascade } from '../core/cascade.js';
import { RUN_DEPTHS, parseDepth, tierForDepth } from '../core/depth.js';
import { claimStopSignals, signalExitCode } from './exit-guard.js';
import { explainStartupError, cliProviderText } from './net-error.js';
import { READ_ONLY_GUIDANCE, isWritableFolder, readOnlyWorkspaceNotice } from './workspace-arg.js';

export const EXIT = { ok: 0, failed: 1, usage: 2, cancelled: 130 } as const;

/** The part of Cascade a headless run uses: a fake stands in for it in tests. */
export interface HeadlessCascade {
  init(): Promise<void>;
  run(options: CascadeRunOptions): Promise<CascadeRunResult>;
  on(event: string, fn: (...args: never[]) => void): unknown;
  close(): Promise<void>;
  injectGuidance?(text: string): void;
  getRouter?(): { getStats(): { callsByTier: Record<string, number> } };
}

export interface HeadlessDeps {
  loadConfig(workspacePath: string): Promise<CascadeConfig>;
  createCascade(config: CascadeConfig, workspacePath: string): HeadlessCascade;
  /** The answer. */
  out(text: string): void;
  /** Progress, notices, errors, the cost. */
  err(text: string): void;
  isWritable(dir: string): boolean;
  /** Take the process's stop signals while the run lasts; returns the release. */
  onStop(fn: (signal: NodeJS.Signals) => void): () => void;
  /** Ends the process at once: a second Ctrl+C, or a run that won't wind down. */
  exitNow(code: number): void;
  explainStartupError(message: string, config: CascadeConfig): Promise<string>;
  /** How long a cancelled run (and close) may take to wind down before the process ends anyway. */
  windDownMs?: number;
}

export function defaultHeadlessDeps(): HeadlessDeps {
  return {
    loadConfig: async (workspacePath) => {
      const cm = new ConfigManager(workspacePath);
      await cm.load({ refuseHeld: true });
      return cm.getConfig();
    },
    createCascade: (config, workspacePath) => {
      const cascade = new Cascade(config, workspacePath);
      cascade.getRouter().setSpending(SpendLog.ofThisComputer().for());
      // A browser out of sight, where there is one. It goes with the process.
      cascade.setRemoteWorkspaceMedia(new FolderPreview(workspacePath));
      return cascade as unknown as HeadlessCascade;
    },
    out: (text) => { process.stdout.write(text); },
    err: (text) => { process.stderr.write(text); },
    isWritable: isWritableFolder,
    onStop: claimStopSignals,
    exitNow: (code) => process.exit(code),
    explainStartupError: (message, config) => explainStartupError(message, config.providers),
  };
}

/**
 * Ends the process once stdout and stderr have written what they hold.
 * process.exit doesn't wait for a pipe, so a long answer piped from
 * `cascade run` could end mid-sentence with exit status 0. The empty writes
 * call back after everything queued before them has gone out.
 */
export function exitWhenFlushed(code: number, exit: (code: number) => void = (c) => process.exit(c)): void {
  process.exitCode = code;
  process.stdout.write('', () => process.stderr.write('', () => exit(code)));
}

/** Whether a prompt has anything in it. */
export function isEmptyPrompt(prompt: string | undefined): boolean {
  return !prompt || !prompt.trim();
}

/**
 * Whether a run that returned (rather than threw) failed. The core reports a
 * failed run as text, not as a status, so this reads what it has: no answer at
 * all, the core's own "could not be completed" and "stopped early" openings, or
 * every section of a planned run failing.
 */
export function runFailed(result: Pick<CascadeRunResult, 'output' | 't2Results'>): boolean {
  const out = (result.output ?? '').trim();
  if (!out) return true;
  if (/^The task could not be completed\b/.test(out)) return true;
  if (/^⚠ \*\*Run stopped early\b/.test(out)) return true;
  const sections = result.t2Results ?? [];
  return sections.length > 0 && sections.every((s) => s.status === 'FAILED' || s.status === 'ESCALATED' || s.status === 'BLOCKED');
}

/** "cost $0.0012 · 3 calls", from what the run reported. */
export function costLine(result: Pick<CascadeRunResult, 'usage'>, calls: number | undefined): string {
  const usd = result.usage?.estimatedCostUsd ?? 0;
  const cost = result.usage?.costUnknown
    ? (usd > 0 ? `cost $${usd.toFixed(4)}+ (some calls not priced)` : 'cost not tracked')
    : `cost $${usd.toFixed(4)}`;
  return calls === undefined ? cost : `${cost} · ${calls} call${calls === 1 ? '' : 's'}`;
}

function callCount(cascade: HeadlessCascade): number | undefined {
  try {
    const byTier = cascade.getRouter?.().getStats().callsByTier;
    return byTier ? Object.values(byTier).reduce((a, n) => a + (n ?? 0), 0) : undefined;
  } catch { return undefined; }
}

/** Resolves after `ms`, without holding the process open. */
function after(ms: number): Promise<void> {
  return new Promise((resolve) => { const t = setTimeout(resolve, ms); t.unref?.(); });
}

/**
 * Close the session and wait (briefly) for what it writes after a run:
 * MCP servers, telemetry, and the Auto-routing stats the run recorded.
 */
async function shutDown(cascade: HeadlessCascade, limitMs: number): Promise<void> {
  const flush = async () => {
    // Stopgap: Cascade.close() does not wait for the routing stats' save (core:
    // TaskAnalyzer fires it with `void tracker.save()`). A save queued behind it
    // resolves only after it, so waiting for one here keeps `cascade stats`
    // from staying empty after headless runs.
    const tracker = (cascade as unknown as { perfTracker?: { save?: () => Promise<void> } }).perfTracker;
    if (typeof tracker?.save === 'function') await tracker.save().catch(() => undefined);
    await cascade.close().catch(() => undefined);
  };
  await Promise.race([flush(), after(limitMs)]);
}

export async function runHeadless(
  prompt: string | undefined,
  options: { workspace: string; identity?: string; depth?: string },
  deps: HeadlessDeps = defaultHeadlessDeps(),
): Promise<number> {
  const { err } = deps;
  if (isEmptyPrompt(prompt)) {
    err(chalk.red('Give a prompt.') + chalk.gray(' e.g. cascade run "summarize README.md"\n'));
    return EXIT.usage;
  }
  // --depth is checked before anything loads: a typo is said, not run at the saved depth.
  const depth = options.depth === undefined ? undefined : parseDepth(options.depth);
  if (options.depth !== undefined && !depth) {
    err(chalk.red(`Unknown depth "${options.depth}".`) + chalk.gray(` Use one of: ${RUN_DEPTHS.map((d) => d.depth).join(', ')}.\n`));
    return EXIT.usage;
  }
  const workspacePath = options.workspace;
  const windDownMs = deps.windDownMs ?? 5_000;

  let config: CascadeConfig;
  try {
    config = await deps.loadConfig(workspacePath);
  } catch (e) {
    if (e instanceof ProvidersWaitingError) {
      err(chalk.red(`${e.message}\n`));
      return EXIT.failed;
    }
    err(chalk.red(`Config error: ${e instanceof Error ? e.message : String(e)}\n`));
    err(chalk.gray('Run `cascade init` to set up this directory.\n'));
    return EXIT.failed;
  }

  // For this run only: the saved setting is left as it is.
  if (depth) config = { ...config, routing: { ...(config.routing ?? {}), forceTier: tierForDepth(depth) } };

  if (!hasUsableProvider(config.providers)) {
    err(chalk.red('No providers configured. Run `cascade init` first, or set ANTHROPIC_API_KEY, OPENAI_API_KEY or GOOGLE_API_KEY.\n'));
    return EXIT.failed;
  }

  const cascade = deps.createCascade(config, workspacePath);
  try {
    await cascade.init();
  } catch (e) {
    const message = await deps.explainStartupError(e instanceof Error ? e.message : String(e), config);
    err(chalk.red(`Initialization failed: ${message}\n`));
    await shutDown(cascade, windDownMs);
    return EXIT.failed;
  }

  // A run in a folder it can't write to used to try for minutes, then answer
  // nothing. Said once; the workers are told, so a question is still answered
  // and a request to write a file is turned down in words.
  if (!deps.isWritable(workspacePath)) {
    err(chalk.yellow(`  ${readOnlyWorkspaceNotice(workspacePath)}\n`));
    cascade.injectGuidance?.(READ_ONLY_GUIDANCE);
  }

  err(chalk.gray('  ◈ Running headlessly — tool approvals are auto-granted.\n'));

  // Dedup consecutive identical status lines to keep stderr tidy.
  let lastProgress = '';
  cascade.on('tier:status', ((ev: { role?: string; currentAction?: string }) => {
    const action = ev?.currentAction?.trim();
    if (!action) return;
    const line = `  · ${ev.role ?? ''} ${action}`.trimEnd();
    if (line === lastProgress) return;
    lastProgress = line;
    err(chalk.gray(line) + '\n');
  }) as never);

  // Ctrl+C stops the run: its in-flight calls are aborted and nothing more is
  // spent. A second one ends the process at once.
  const abort = new AbortController();
  let stoppedBy: NodeJS.Signals | null = null;
  const release = deps.onStop((signal) => {
    if (stoppedBy) { deps.exitNow(signalExitCode(signal)); return; }
    stoppedBy = signal;
    err('\nCancelled.\n');
    abort.abort();
    // A run that doesn't wind down in time is left behind.
    void after(windDownMs).then(() => deps.exitNow(signalExitCode(signal)));
  });

  try {
    let result: CascadeRunResult;
    try {
      result = await cascade.run({
        prompt: prompt!,
        workspacePath,
        signal: abort.signal,
        ...(options.identity ? { identityId: options.identity } : {}),
        interactiveApprovals: false,
        approvalCallback: async () => ({ approved: true, always: true }),
      });
    } catch (e) {
      if (stoppedBy) return signalExitCode(stoppedBy);
      err(chalk.red(`Error: ${cliProviderText(e instanceof Error ? e.message : String(e))}\n`));
      return EXIT.failed;
    }
    if (stoppedBy) return signalExitCode(stoppedBy);

    const output = (result.output ?? '').trimEnd();
    if (output) deps.out(output + '\n');
    err(chalk.gray(`  ${costLine(result, callCount(cascade))}\n`));
    if (runFailed(result)) {
      if (!output) err(chalk.red('The run ended without an answer.\n'));
      return EXIT.failed;
    }
    return EXIT.ok;
  } finally {
    release();
    await shutDown(cascade, windDownMs);
  }
}
