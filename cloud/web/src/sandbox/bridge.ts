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
import { sitePages } from '../preview/bundle.js';
import { pageReferences } from '../../../../src/workspace/site-paths.js';

export interface SandboxSocket {
  on(event: string, fn: (msg: unknown) => void): unknown;
  off(event: string, fn: (msg: unknown) => void): unknown;
  emit(event: string, msg: unknown): unknown;
}

interface OpenMsg { key: string; runtime: SandboxRuntime; chat?: unknown; runId?: unknown }
interface FrameMsg { key: string; frame: string }

const KEY = /^[A-Za-z0-9_:-]{1,80}$/;

/** Pick affected pages before either the reply or the number of repairs is capped. */
async function changedPages(sandbox: BrowserSandbox, touched: unknown, closed: () => boolean): Promise<string[]> {
  const { life } = sandbox;
  const files = await sandbox.files();
  const pages = sitePages(files);
  const names = Array.isArray(touched) ? touched.filter((p): p is string => typeof p === 'string' && /\.(html?|css|m?js|json|svg)$/i.test(p)) : [];
  // A shell or Python script need not have told us which files it wrote.
  if (!names.length) return pages;
  const changed = new Set(names.flatMap((p) => normalizeSandboxPath(p) ?? []));
  const selected = new Set([...changed].filter((p) => pages.includes(p)));
  const assets = [...changed].filter((p) => !/\.html?$/i.test(p));
  if (!assets.length) return [...selected];

  // A sandbox may be a VM with a slow serial port. Bound the search and read one page at a time.
  const sizes = new Map(files.map((f) => [f.path, f.size]));
  const indirect = new Set(assets);
  let remaining = 2 * 1024 * 1024;
  for (const page of pages.slice(0, 60)) {
    if (closed() || sandbox.life !== life) return [];
    const size = sizes.get(page)!;
    if (size > remaining) continue;
    remaining -= size;
    const bytes = await sandbox.read(page).catch(() => null);
    if (!bytes) continue;
    const refs = pageReferences(page, new TextDecoder().decode(bytes), sizes);
    for (const asset of assets) if (refs.has(asset)) { selected.add(page); indirect.delete(asset); }
  }
  // For a dependency named only in a script or stylesheet, try its nearest index page.
  for (const asset of indirect) {
    const dir = asset.split('/');
    while (dir.length) {
      dir.pop();
      const index = ['index.html', 'index.htm'].map((p) => [...dir, p].join('/')).find((p) => pages.includes(p));
      if (index) { selected.add(index); break; }
    }
  }
  return selected.size ? [...selected] : pages;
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
  const open = new Map<string, BrowserSandbox>();
  const releases = new Map<string, () => void>();
  const release = (key: string) => { releases.get(key)?.(); releases.delete(key); };
  const send = (key: string, frame: Record<string, unknown>) => socket.emit('sandbox:frame', { key, frame: JSON.stringify({ v: 1, ...frame }) });

  const onOpen = (raw: unknown) => {
    const msg = raw as OpenMsg;
    if (!msg || typeof msg.key !== 'string' || !KEY.test(msg.key)) return;
    const name = (v: unknown) => (typeof v === 'string' && v.length > 0 && v.length <= 200 ? v : undefined);
    const chat = name(msg.chat);
    const run = name(msg.runId);
    const sandbox = sandboxFor(msg.runtime, { ...(chat ? { chat } : {}), ...(run ? { run } : {}) });
    // A sandbox that cannot start says so to the server, which ends the run's start with it.
    const failed = (error: string) => { socket.emit('sandbox:failed', { key: msg.key, error }); hooks.onError?.(msg.key, error); };
    if (!sandbox) { failed(`This browser cannot run a ${msg.runtime} sandbox here.`); return; }
    open.set(msg.key, sandbox);
    if (hooks.hold) { release(msg.key); releases.set(msg.key, hooks.hold(sandbox)); }
    void sandbox.boot().then(
      () => { if (open.has(msg.key)) send(msg.key, { t: 'ready', tools: sandbox.tools, label: sandbox.label }); },
      // No ready frame: the tab says why, and the server ends the run's start with it.
      (err: unknown) => failed(err instanceof Error ? err.message : String(err)),
    );
  };

  const onFrame = (raw: unknown) => {
    const msg = raw as FrameMsg;
    if (!msg || typeof msg.key !== 'string' || typeof msg.frame !== 'string') return;
    const sandbox = open.get(msg.key);
    if (!sandbox) return;
    let frame: { t?: string; id?: string; tool?: string; input?: Record<string, unknown> };
    try { frame = JSON.parse(msg.frame) as typeof frame; } catch { return; }
    if (frame.t !== 'call' || typeof frame.id !== 'string' || typeof frame.tool !== 'string') return;
    const id = frame.id;
    // The server's own call, not a tool of the run's: a picture of a file, for view_image.
    if (frame.tool === '_snapshot') {
      void snapshotFile(sandbox, frame.input ?? {}, ...(hooks.snapshot ? [hooks.snapshot] : [])).then(
        (snap) => { if (open.has(msg.key)) send(msg.key, { t: 'result', id, ok: true, output: JSON.stringify(snap) }); },
        (err: unknown) => { if (open.has(msg.key)) send(msg.key, { t: 'result', id, ok: false, error: err instanceof Error ? err.message : String(err) }); },
      );
      return;
    }
    if (frame.tool === '_pages') {
      void changedPages(sandbox, frame.input?.touched, () => open.get(msg.key) !== sandbox).then(
        (pages) => { if (open.get(msg.key) === sandbox) send(msg.key, { t: 'result', id, ok: true, output: JSON.stringify(pages.slice(0, 50)) }); },
        (err: unknown) => { if (open.has(msg.key)) send(msg.key, { t: 'result', id, ok: false, error: err instanceof Error ? err.message : String(err) }); },
      );
      return;
    }
    if (!sandbox.tools.some((t) => t.name === frame.tool)) {
      send(msg.key, { t: 'result', id, ok: false, error: `This sandbox has no ${frame.tool} tool.` });
      return;
    }
    void sandbox.call(frame.tool, frame.input ?? {}).then((r) => {
      if (!open.has(msg.key)) return;
      send(msg.key, r.ok ? { t: 'result', id, ok: true, output: r.output } : { t: 'result', id, ok: false, error: r.error });
    });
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
