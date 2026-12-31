// The sandbox's side of a run, over the run's own socket. The server opens a sandbox
// for a run with `sandbox:open`; this boots it, answers with the workspace protocol's
// `ready` frame (the tools it has), runs each `call` and sends its `result`. Frames are
// the workspace protocol's (src/workspace/protocol.ts), carried as JSON strings under
// the run's key, so the server's side is the same as for a folder on a computer.
//
// Only this tab answers: the socket is the signed-in user's own, and the sandbox is in it.

import type { BrowserSandbox, SandboxRuntime } from './sandbox.js';
import { snapshotFile, type SnapshotDeps } from './snapshot.js';
import { normalizeSandboxPath } from './paths.js';
import { scriptChanges } from './scriptChanges.js';
import { sitePages } from '../preview/bundle.js';
import { includeAssetPages, MOST_SITE_READS, pageReferences } from '../../../../src/workspace/site-paths.js';

export interface SandboxSocket {
  on(event: string, fn: (msg: unknown) => void): unknown;
  off(event: string, fn: (msg: unknown) => void): unknown;
  emit(event: string, msg: unknown): unknown;
}

interface OpenMsg { key: string; runtime: SandboxRuntime; chat?: unknown; runId?: unknown }
interface FrameMsg { key: string; frame: string }

const KEY = /^[A-Za-z0-9_:-]{1,80}$/;

/** Pick affected pages before either the reply or the number of repairs is capped. */
export async function changedPages(sandbox: Pick<BrowserSandbox, 'files' | 'read' | 'life'>, touched: unknown, closed: () => boolean, requireReference = false): Promise<string[]> {
  const { life } = sandbox;
  const files = await sandbox.files();
  const pages = sitePages(files);
  const names = Array.isArray(touched) ? touched.filter((p): p is string => typeof p === 'string' && /\.(html?|css|m?js|json|svg)$/i.test(p)) : [];
  // A general listing is still available. The repair check always supplies web paths.
  if (!names.length) return requireReference ? [] : pages;
  const changed = new Set(names.flatMap((p) => normalizeSandboxPath(p) ?? []));
  const selected = new Set([...changed].filter((p) => pages.includes(p)));
  const assets = [...changed].filter((p) => !/\.html?$/i.test(p));
  if (!assets.length) return [...selected];

  // A sandbox may be a VM with a slow serial port. Bound the search and read one page at a time.
  const sizes = new Map(files.map((f) => [f.path, f.size]));
  // Include deleted locations when finding consumers. Only files still in
  // the sandbox have a size and can actually be read.
  const locations = { has: (path: string) => sizes.has(path) || changed.has(path) };
  const refs = new Map<string, Set<string>>();
  const active = () => !closed() && sandbox.life === life;
  const read = async (path: string) => active() ? sandbox.read(path).catch(() => null) : null;
  let remaining = 2 * 1024 * 1024;
  for (const page of pages.slice(0, MOST_SITE_READS)) {
    if (!active()) return [];
    const size = sizes.get(page)!;
    if (size > remaining) continue;
    remaining -= size;
    const bytes = await read(page);
    refs.set(page, bytes ? pageReferences(page, new TextDecoder().decode(bytes), locations) : new Set());
  }
  await includeAssetPages(selected, assets, pages, refs, sizes, read, remaining, requireReference);
  if (!active()) return [];
  return [...selected];
}

export function attachSandboxBridge(
  socket: SandboxSocket,
  /**
   * The sandbox for a run: of the chat the server names, else of the run itself (a new chat
   * has no id yet; the server stamps the client's run id on every event). Never the chat on screen.
   */
  sandboxFor: (runtime: SandboxRuntime, owner: { chat?: string; run?: string }) => BrowserSandbox | null,
  hooks: {
    onError?: (key: string, message: string) => void;
    /** Keep a sandbox from being closed while a run uses it (tab.ts holdSandbox); returns its release. */
    hold?: (sandbox: BrowserSandbox) => () => void;
    /** How pictures are drawn for `_snapshot` (snapshot.ts); a test passes its own. */
    snapshot?: SnapshotDeps;
  } = {},
): () => void {
  const open = new Map<string, { sandbox: BrowserSandbox; scripts: ReturnType<typeof scriptChanges>; pending: Set<string> }>();
  // Keep each command and its two listings together. A file_write or another
  // run sharing this worker must not slip in between them.
  const queues = new WeakMap<BrowserSandbox, Promise<void>>();
  const releases = new Map<string, () => void>();
  const release = (key: string) => { releases.get(key)?.(); releases.delete(key); };
  const send = (key: string, frame: Record<string, unknown>) => socket.emit('sandbox:frame', { key, frame: JSON.stringify({ v: 1, ...frame }) });

  const onOpen = (raw: unknown) => {
    const msg = raw as OpenMsg;
    if (!msg || typeof msg.key !== 'string' || !KEY.test(msg.key)) return;
    const name = (v: unknown) => (typeof v === 'string' && v.length > 0 && v.length <= 200 ? v : undefined);
    const chat = name(msg.chat);
    const runId = name(msg.runId);
    const sandbox = sandboxFor(msg.runtime, { ...(chat ? { chat } : {}), ...(runId ? { run: runId } : {}) });
    // A sandbox that cannot start says so to the server, which ends the run's start with it.
    const failed = (error: string) => { socket.emit('sandbox:failed', { key: msg.key, error }); hooks.onError?.(msg.key, error); };
    if (!sandbox) { failed(`This browser cannot run a ${msg.runtime} sandbox here.`); return; }
    const run = { sandbox, scripts: scriptChanges(sandbox), pending: new Set<string>() };
    open.set(msg.key, run);
    if (hooks.hold) { release(msg.key); releases.set(msg.key, hooks.hold(sandbox)); }
    void sandbox.boot().then(
      () => { if (open.get(msg.key) === run) send(msg.key, { t: 'ready', tools: sandbox.tools, label: sandbox.label }); },
      // No ready frame: the tab says why, and the server ends the run's start with it.
      (err: unknown) => failed(err instanceof Error ? err.message : String(err)),
    );
  };

  const onFrame = (raw: unknown) => {
    const msg = raw as FrameMsg;
    if (!msg || typeof msg.key !== 'string' || typeof msg.frame !== 'string') return;
    const run = open.get(msg.key);
    if (!run) return;
    const { sandbox } = run;
    let frame: { t?: string; id?: string; tool?: string; input?: Record<string, unknown> };
    try { frame = JSON.parse(msg.frame) as typeof frame; } catch { return; }
    if (frame.t === 'cancel' && typeof frame.id === 'string') { run.pending.delete(frame.id); return; }
    if (frame.t !== 'call' || typeof frame.id !== 'string' || typeof frame.tool !== 'string') return;
    const id = frame.id;
    // The server's own call, not a tool of the run's: a picture of a file, for view_image.
    if (frame.tool === '_snapshot') {
      const input = frame.input?.press === true ? { ...frame.input, changed: run.scripts.paths() } : frame.input ?? {};
      void snapshotFile(sandbox, input, ...(hooks.snapshot ? [hooks.snapshot] : [])).then(
        (snap) => { if (open.get(msg.key) === run) send(msg.key, { t: 'result', id, ok: true, output: JSON.stringify(snap) }); },
        (err: unknown) => { if (open.get(msg.key) === run) send(msg.key, { t: 'result', id, ok: false, error: err instanceof Error ? err.message : String(err) }); },
      );
      return;
    }
    if (frame.tool === '_pages' && frame.input?.scriptChanges !== true) {
      void changedPages(sandbox, frame.input?.touched, () => open.get(msg.key) !== run).then(
        (pages) => { if (open.get(msg.key) === run) send(msg.key, { t: 'result', id, ok: true, output: JSON.stringify(pages.slice(0, 50)) }); },
        (err: unknown) => { if (open.get(msg.key) === run) send(msg.key, { t: 'result', id, ok: false, error: err instanceof Error ? err.message : String(err) }); },
      );
      return;
    }
    if (frame.tool !== '_pages' && !sandbox.tools.some((t) => t.name === frame.tool)) {
      send(msg.key, { t: 'result', id, ok: false, error: `This sandbox has no ${frame.tool} tool.` });
      return;
    }
    const tool = frame.tool;
    const pending = () => open.get(msg.key) === run && run.pending.has(id);
    run.pending.add(id);
    const next = (queues.get(sandbox) ?? Promise.resolve()).then(async () => {
      if (!pending()) return;
      const r = tool === '_pages'
        ? { ok: true as const, output: JSON.stringify({ changed: run.scripts.paths() }) }
        : await run.scripts.call(tool, frame.input ?? {}, pending);
      if (!r || !pending()) return;
      send(msg.key, r.ok ? { t: 'result', id, ok: true, output: r.output } : { t: 'result', id, ok: false, error: r.error });
    }).catch((err: unknown) => {
      if (pending()) send(msg.key, { t: 'result', id, ok: false, error: err instanceof Error ? err.message : String(err) });
    }).finally(() => { run.pending.delete(id); });
    queues.set(sandbox, next);
  };

  const onClose = (raw: unknown) => {
    const key = (raw as { key?: string })?.key;
    if (typeof key === 'string') { open.delete(key); release(key); }
  };

  // The server ends every run's sandbox when this connection drops (browser-sandbox.ts),
  // so no run is using them any more.
  const onDisconnect = () => { open.clear(); for (const key of [...releases.keys()]) release(key); };

  socket.on('sandbox:open', onOpen);
  socket.on('sandbox:frame', onFrame);
  socket.on('sandbox:close', onClose);
  socket.on('disconnect', onDisconnect);
  return () => {
    socket.off('sandbox:open', onOpen);
    socket.off('sandbox:frame', onFrame);
    socket.off('sandbox:close', onClose);
    socket.off('disconnect', onDisconnect);
    onDisconnect();
  };
}
