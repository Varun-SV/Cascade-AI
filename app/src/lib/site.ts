// The website in the open folder, for its preview: the files come from the app's backend, which
// reads only ordinary ones in the folder (src/workspace/site-files.ts).

import type { Socket } from 'socket.io-client';
import type { SandboxFile } from '@cascade/sandbox/sandbox.js';
import type { SiteFiles } from '@cascade/preview/site.js';
import { snapshotFile } from '@cascade/sandbox/snapshot.js';

const WAIT_MS = 20_000;

/** `look`: the run's look at a page that these are read for (src/workspace/site-look.ts). */
export function folderSite(socket: Socket, source: { folder: string } | { look: string }): SiteFiles {
  const ask = async <T,>(event: string, msg: object): Promise<T> => {
    const said = await socket.timeout(WAIT_MS).emitWithAck(event, { ...msg, ...source }) as { ok: true; value: T } | { ok: false; error: string };
    if (!said.ok) throw new Error(said.error);
    return said.value;
  };
  return {
    files: () => ask<SandboxFile[]>('site:files', {}),
    read: async (path) => new Uint8Array(await ask<ArrayBuffer>('site:read', { path })),
  };
}

/** Whether a file is one a website is made of. */
export const isSiteFile = (path: string): boolean => /\.(html?|css|m?js|json|svg)$/i.test(path);

/** Lets the runs of this window look at a web page they made. Returns the way to stop that. */
export function serveLooks(socket: Socket): () => void {
  const onLook = (raw: unknown): void => {
    const { look, ...input } = (raw ?? {}) as { look?: unknown } & Record<string, unknown>;
    if (typeof look !== 'string') return;
    snapshotFile(folderSite(socket, { look }), input).then(
      (snap) => socket.emit('site:looked', { look, ok: true, output: JSON.stringify(snap) }),
      (e: unknown) => socket.emit('site:looked', { look, ok: false, error: e instanceof Error ? e.message : String(e) }),
    );
  };
  socket.on('site:look', onLook);
  return () => { socket.off('site:look', onLook); };
}
