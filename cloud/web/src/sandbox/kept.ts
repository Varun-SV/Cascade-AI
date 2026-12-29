// The files of a sandbox that had to be closed, for a host that promises to keep them.
//
// Only a few sandboxes can be there at once (tab.ts): each is tens of megabytes, a Linux VM
// half a gigabyte. The desktop app says that files stay until it is closed. So what is in
// one is taken out before it goes, can be saved from here, and is put back when its chat
// has a sandbox again.

import type { BrowserSandbox, SandboxFile } from './sandbox.js';

interface Held { path: string; bytes: Uint8Array }
/** What was in it, and the names of what could not be taken out: nobody is to think that those are still there. */
interface Kept { files: Held[]; lost: string[] }

/** The files of a chat, to be looked at and saved. */
export type FilesFrom = Pick<BrowserSandbox, 'files' | 'read'> & { lost?: () => Promise<string[]> };

function base64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(out);
}

export class KeptFiles {
  private readonly held = new Map<string, Promise<Kept>>();

  /** Takes the files out of a sandbox, then closes it. */
  take(key: string, sandbox: BrowserSandbox): void {
    const before = this.held.get(key);
    const files = (async (): Promise<Kept> => {
      const out: Held[] = [];
      let lost: string[] = [];
      // One that is not running has nothing in it, and asking it for a file would start it again.
      if (sandbox.status === 'ready') {
        // The small ones first: should a large one take the sandbox down, the least is gone with it.
        const there = await sandbox.files().then((all) => [...all].sort((a, b) => a.size - b.size), () => null);
        if (!there) lost = ['all of its files'];
        for (const { path } of there ?? []) {
          const bytes = sandbox.status === 'ready' ? await sandbox.read(path).catch(() => null) : null;
          if (bytes) out.push({ path, bytes }); else lost.push(path);
        }
      }
      sandbox.dispose();
      const had = await before;
      const now = new Set([...out.map((f) => f.path), ...lost]);
      return { files: [...(had?.files ?? []).filter((f) => !now.has(f.path)), ...out], lost: [...new Set([...(had?.lost ?? []).filter((p) => !now.has(p)), ...lost])] };
    })();
    this.held.set(key, files);
  }

  /** What is kept for a chat, to be looked at and saved as from a sandbox. Null where there is nothing. */
  of(key: string): FilesFrom | null {
    const held = this.held.get(key);
    if (!held) return null;
    return {
      files: async (): Promise<SandboxFile[]> => (await held).files.map((f) => ({ path: f.path, size: f.bytes.length })),
      read: async (path) => {
        const file = (await held).files.find((f) => f.path === path);
        if (!file) throw new Error(`No such file: ${path}`);
        return file.bytes;
      },
      lost: async () => (await held).lost,
    };
  }

  /** The same sandbox, which has the kept files in it once it has started. */
  into(key: string, sandbox: BrowserSandbox): BrowserSandbox {
    const held = this.held.get(key);
    if (!held) return sandbox;
    let started: Promise<void> | undefined;
    const boot = (): Promise<void> => (started ??= (async () => {
      await sandbox.boot();
      const left: Held[] = [];
      const { files, lost } = await held;
      for (const file of files) {
        const put = await sandbox.call('file_write', { path: file.path, content: base64(file.bytes), encoding: 'base64' });
        if (!put.ok) left.push(file); // too large to go in again, say: it can still be saved from here
      }
      if (this.held.get(key) !== held) return;
      if (left.length || lost.length) this.held.set(key, Promise.resolve({ files: left, lost })); else this.held.delete(key);
    })().catch((e: unknown) => { started = undefined; throw e; }));
    return Object.create(sandbox, {
      boot: { value: boot },
      status: { get: () => sandbox.status },
      call: { value: async (tool: string, input: Record<string, unknown>) => {
        try { await boot(); } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
        return sandbox.call(tool, input);
      } },
    }) as BrowserSandbox;
  }

  clear(): void { this.held.clear(); }
}
