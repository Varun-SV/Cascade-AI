// ─────────────────────────────────────────────
//  Cascade Cloud — a run's tools in a sandbox in the user's own browser tab
// ─────────────────────────────────────────────
//
//  The server hosts no shell and no files. A run started with `sandbox: 'python'`
//  gets its shell, file and code tools from the tab that started it: Python and a
//  small shell in WebAssembly, on files that live in that tab (cloud/web/src/sandbox).
//
//  The tab speaks the workspace protocol (src/workspace/protocol.ts), the one a desktop
//  serving a folder speaks, carried on the run's own Socket.IO connection instead of a
//  relay: `sandbox:open` asks the tab for its sandbox, and `sandbox:frame` carries the
//  protocol's frames both ways under the run's key. So the run's side is
//  openRemoteWorkspace, the same as for a folder on a computer, and the tools, the
//  file-change events and the panel that shows them work unchanged.
//
//  No device keys or signed approvals: those protect a separate machine from a server
//  that tells it to act. Here the commands run in the signed-in user's own tab, on its
//  own files, which can reach nothing of the user's computer. Nothing about the calls
//  or their results is logged.

import { randomUUID } from 'node:crypto';
import { openRemoteWorkspace, type WorkspaceSocket } from '#cascade-ai';
import type { RunWorkspace } from './workspace-relay.js';

export type SandboxRuntime = 'python' | 'linux';

/** The first start downloads Pyodide (~10 MB, then cached by the browser). */
const READY_TIMEOUT_MS = 180_000;
/** A Linux VM downloads ~24 MB and boots a kernel first (LINUX_BOOT_LIMIT_MS in the web app is 300 s). */
const LINUX_READY_TIMEOUT_MS = 330_000;
/** As long as the tab lets one call run (CALL_LIMIT_MS in the web app), and a little more. */
const CALL_TIMEOUT_MS = 330_000;
const OPEN = 1;
const CLOSED = 3;

export class SandboxRunError extends Error {
  /** `reason`: what happened, without what became of the run, for one that goes on without a sandbox. */
  constructor(readonly reason: string, thenWhat: string) {
    super(`${reason} ${thenWhat}`.trim());
  }
}

/** What the sandbox needs of the run's transport: emit, and on/off to hear the tab. */
export interface SandboxTransport {
  emit(event: string, payload: unknown): unknown;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  on(event: string, listener: (...args: any[]) => void): unknown;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  off(event: string, listener: (...args: any[]) => void): unknown;
}

/**
 * The run's Socket.IO connection as a workspace connection for one run: frames under
 * `key` only, so two runs in one tab never read each other's.
 */
export function sandboxSocket(transport: SandboxTransport, key: string): WorkspaceSocket & { readonly readyState: number } {
  let state = OPEN;
  const messageFns: Array<(raw: unknown) => void> = [];
  const closeFns: Array<() => void> = [];
  const onFrame = (msg: unknown) => {
    const m = msg as { key?: unknown; frame?: unknown };
    if (state !== OPEN || !m || m.key !== key || typeof m.frame !== 'string') return;
    for (const fn of messageFns) fn(m.frame);
  };
  const end = () => {
    if (state === CLOSED) return;
    state = CLOSED;
    transport.off('sandbox:frame', onFrame);
    transport.off('disconnect', end);
    for (const fn of closeFns) fn();
  };
  transport.on('sandbox:frame', onFrame);
  // The tab went away: every call in flight fails with that, and later ones too.
  transport.on('disconnect', end);
  return {
    get readyState() { return state; },
    send: (data: unknown) => { if (state === OPEN) transport.emit('sandbox:frame', { key, frame: String(data) }); },
    close: () => {
      if (state !== OPEN) return;
      transport.emit('sandbox:close', { key });
      end();
    },
    on(event: string, fn: (raw?: unknown) => void) {
      if (event === 'message') messageFns.push(fn as (raw: unknown) => void);
      else closeFns.push(fn as () => void);
      return this;
    },
  } as WorkspaceSocket & { readonly readyState: number };
}

/**
 * The sandbox in the tab that started the run: asks it to start (first use downloads
 * Python into the tab), waits for its tools, and gives the run a workspace over it.
 * Throws a SandboxRunError saying what happened when the tab cannot: never a run with
 * no tools in its place.
 */
export async function openSandboxForRun(
  transport: SandboxTransport,
  runtime: SandboxRuntime,
  opts: { readyTimeoutMs?: number; callTimeoutMs?: number; signal?: AbortSignal; chat?: string } = {},
): Promise<RunWorkspace> {
  const key = `sb:${randomUUID()}`;
  const socket = sandboxSocket(transport, key);
  const opening = openRemoteWorkspace(socket, {
    readyTimeoutMs: opts.readyTimeoutMs ?? (runtime === 'linux' ? LINUX_READY_TIMEOUT_MS : READY_TIMEOUT_MS),
    callTimeoutMs: opts.callTimeoutMs ?? CALL_TIMEOUT_MS,
    where: runtime === 'linux'
      ? "Runs in a Linux virtual machine in the user's browser tab, on files kept there."
      : "Runs in a sandbox in the user's browser tab: Python and a small shell, on files kept there.",
    // The user's own tab, which can reach nothing of theirs: no question before each command.
    approved: true,
  });
  const onAbort = () => socket.close();
  opts.signal?.addEventListener('abort', onAbort, { once: true });
  // The tab says its sandbox could not start (for Python: its runner site did not answer):
  // the run's start ends now, with that reason, rather than at the ready timeout.
  let tabFailure: string | null = null;
  const onFailed = (msg: unknown) => {
    const m = msg as { key?: unknown; error?: unknown };
    if (!m || m.key !== key || tabFailure !== null) return;
    tabFailure = (typeof m.error === 'string' ? m.error : '').replace(/\s+/g, ' ').trim().slice(0, 300) || 'it could not start';
    socket.close();
  };
  transport.on('sandbox:failed', onFailed);
  // The chat the run belongs to, when it has one yet: the tab keeps a sandbox per chat.
  transport.emit('sandbox:open', { key, runtime, ...(opts.chat ? { chat: opts.chat } : {}) });
  try {
    const remote = await opening;
    return {
      remote,
      device: { id: 'sandbox', name: 'this browser' },
      release: (reason?: string) => { remote.close(reason); socket.close(); },
    };
  } catch (e) {
    socket.close();
    if (opts.signal?.aborted) throw new SandboxRunError('The run was stopped before the sandbox in this browser was ready.', '');
    if (tabFailure !== null) throw new SandboxRunError(/[.!?]$/.test(tabFailure) ? tabFailure : `${tabFailure}.`, 'This run was not started. Choose another environment, or try again later.');
    throw new SandboxRunError(`The sandbox in this browser did not start (${e instanceof Error ? e.message : String(e)}).`, 'This run was not started. Reload the page and try again, or choose Cloud.');
  } finally {
    opts.signal?.removeEventListener('abort', onAbort);
    transport.off('sandbox:failed', onFailed);
  }
}
