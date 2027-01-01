import { describe, expect, it } from 'vitest';
import { openRemoteWorkspace, type RemoteWorkspaceOptions, type WorkspaceSocket } from './remote.js';
import { remoteWorkspaceMedia } from './remote-media.js';

/** A workspace connection whose other end says ready at once, with one tool. */
function readySocket(answer?: (tool: string) => string): WorkspaceSocket {
  const handlers: Record<string, Array<(raw?: unknown) => void>> = {};
  const socket = {
    readyState: 1,
    send: (raw: string) => {
      if (!answer) return;
      const { id, tool } = JSON.parse(raw);
      const reply = JSON.stringify({ v: 1, t: 'result', id, ok: true, output: answer(tool) });
      for (const fn of handlers['message'] ?? []) fn(reply);
    },
    close: () => undefined,
    on(event: string, fn: (raw?: unknown) => void) { (handlers[event] ??= []).push(fn); return socket; },
  };
  queueMicrotask(() => {
    const ready = { v: 1, t: 'ready', label: 'Sandbox', tools: [{ name: 'run_code', description: 'Run code.', inputSchema: { type: 'object', properties: {} } }] };
    for (const fn of handlers['message'] ?? []) fn(JSON.stringify(ready));
  });
  return socket as unknown as WorkspaceSocket;
}

async function toolWith(opts: RemoteWorkspaceOptions) {
  const ws = await openRemoteWorkspace(readySocket(), opts);
  const tool = ws.tools[0]! as unknown as { description: string; forApproval(input: Record<string, unknown>): { notNeeded?: boolean; alwaysAsk: boolean } };
  ws.close();
  return tool;
}

describe('where a remote workspace runs, and whether its calls need approval', () => {
  it('reviews only the command already sent, once per device prompt, until settled or closed', async () => {
    const socket = readySocket();
    let receive!: (raw: unknown) => void;
    const listen = socket.on.bind(socket);
    socket.on = (event, fn) => { if (event === 'message') receive = fn; return listen(event, fn); };
    const sent: string[] = [];
    socket.send = (raw) => { sent.push(JSON.parse(String(raw)).id); };
    const ws = await openRemoteWorkspace(socket);
    const seen: Array<{ id: string; tool: string; input: Record<string, unknown>; signal: AbortSignal }> = [];
    const notice: unknown[] = [];
    ws.onWaiting((call) => notice.push(call));
    ws.onCommandWaiting!((review) => seen.push(review));
    const input = { command: 'echo original' };
    const a = ws.request('shell', input);
    input.command = 'echo edited';
    const b = ws.request('git', { action: 'push' });
    const c = ws.request('file_write', { content: 'private' });
    expect(seen).toHaveLength(0);
    for (const id of [sent[1], sent[0], sent[0], sent[2]]) {
      receive(JSON.stringify({ v: 1, t: 'approval', open: true, id, input: { command: 'echo fake' } }));
    }
    expect(seen.map(({ id, input }) => [id, input])).toEqual([[sent[1], { action: 'push' }], [sent[0], { command: 'echo original' }]]);
    expect(JSON.stringify(notice)).not.toMatch(/echo|push|private/);
    receive(JSON.stringify({ v: 1, t: 'result', id: sent[0], ok: true, output: 'ok' }));
    await expect(a).resolves.toBe('ok');
    expect(seen.map((s) => s.signal.aborted)).toEqual([false, true]);
    ws.close();
    await Promise.allSettled([b, c]);
    expect(seen[0]!.signal.aborted).toBe(true);
  });

  it('keeps legacy waiting notices but skips reviews when the device cannot signal an answer', async () => {
    const socket = readySocket();
    let receive!: (raw: unknown) => void;
    const listen = socket.on.bind(socket);
    socket.on = (event, fn) => { if (event === 'message') receive = fn; return listen(event, fn); };
    let frame!: { id: string; watchApproval?: boolean };
    socket.send = (raw) => { frame = JSON.parse(String(raw)); };
    const ws = await openRemoteWorkspace(socket);
    const waiting: unknown[] = [];
    const reviews: unknown[] = [];
    ws.onWaiting((call) => waiting.push(call));
    ws.onCommandWaiting!((review) => reviews.push(review));
    const result = ws.request('shell', { command: 'git push' });
    receive(JSON.stringify({ v: 1, t: 'status', id: frame.id, waiting: 'approval' }));
    receive(JSON.stringify({ v: 1, t: 'result', id: frame.id, ok: true, output: 'ok' }));
    await expect(result).resolves.toBe('ok');
    ws.close();
    expect(waiting).toEqual([{ id: frame.id, tool: 'shell' }]);
    expect(reviews).toHaveLength(0);
    expect(frame.watchApproval).toBe(true);
  });

  it.each(['run_code', 'shell'])('asks for script changes only after a %s call, even on a nonzero exit', async (script) => {
    const calls: string[] = [];
    const ws = await openRemoteWorkspace(readySocket((tool) => {
      calls.push(tool);
      return tool === '_pages' ? '{"changed":["index.html"]}' : 'Exit 1: failed after writing';
    }));
    try {
      const { pages } = remoteWorkspaceMedia(ws);
      await ws.request('file_write', { path: 'sales.csv', content: '42' });
      expect(await pages.scriptChanges?.()).toEqual([]);
      expect(calls).toEqual(['file_write']);
      await ws.request(script, {});
      expect(await pages.scriptChanges?.()).toEqual(['index.html']);
      expect(calls).toEqual(['file_write', script, '_pages']);
    } finally { ws.close(); }
  });

  it('asks for removed dependencies after file_delete even when no script ran', async () => {
    const calls: string[] = [];
    const ws = await openRemoteWorkspace(readySocket((tool) => {
      calls.push(tool);
      return tool === '_pages' ? '{"changed":["assets/app.js"]}' : 'Deleted assets/app.js';
    }));
    try {
      const { pages } = remoteWorkspaceMedia(ws);
      await ws.request('file_delete', { path: 'assets/app.js' });
      expect(await pages.scriptChanges?.()).toEqual(['assets/app.js']);
      expect(calls).toEqual(['file_delete', '_pages']);
    } finally { ws.close(); }
  });

  it('a folder on the user\'s computer: described as their machine, and its calls are asked about as before', async () => {
    const tool = await toolWith({});
    expect(tool.description).toContain("Runs in the user's workspace on their own machine.");
    expect(tool.forApproval({ code: 'print(1)' }).notNeeded).toBeUndefined();
  });

  it('a sandbox the server opened as approved: described as the sandbox, and nothing asked before a call', async () => {
    const tool = await toolWith({ where: 'Runs in a sandbox in the user\'s browser tab.', approved: true });
    expect(tool.description).toContain('Runs in a sandbox in the user\'s browser tab.');
    expect(tool.description).not.toContain('own machine');
    expect(tool.forApproval({ code: 'print(1)' })).toEqual({ input: { code: 'print(1)' }, alwaysAsk: false, notNeeded: true });
  });
});
