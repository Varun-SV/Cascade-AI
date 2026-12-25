/**
 * Files of the project as they are now, to put them back: what a second look had begun and did not
 * finish must not stay half done (core/tiers/second-look.ts). Read and written with the checks of
 * the file tools, and only in memory. On another machine there is nothing to keep from here.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { readGuardedWorkspaceFile } from './guarded-read.js';
import type { GuardedWriteHost } from './guarded-write.js';
import { resolveInWorkspace } from './workspace-path.js';

const ONE = 10 * 1024 * 1024;
const ALL = 40 * 1024 * 1024;

export interface PutBack {
  /** As they were before. */
  back: string[];
  /** Changed, and not to be put back: too big to be kept, or protected. */
  left: string[];
}

export class KeptFiles {
  private readonly kept = new Map<string, Buffer>();
  private constructor(private readonly host: GuardedWriteHost) {}

  static async of(host: GuardedWriteHost, names: readonly string[]): Promise<KeptFiles> {
    const all = new KeptFiles(host);
    let room = ALL;
    for (const name of names) {
      const file = await readGuardedWorkspaceFile(host, name, Math.min(ONE, room));
      if (!file?.data) continue;
      room -= file.data.length;
      all.kept.set(all.at(name)!, file.data);
    }
    return all;
  }

  /** Put back what was changed since. `touched`: by absolute path, and whether the file was made then, which removes it. */
  async putBack(touched: ReadonlyMap<string, boolean>): Promise<PutBack> {
    const done: PutBack = { back: [], left: [] };
    const root = this.host.getWorkspaceRoot?.() ?? '';
    for (const [abs, made] of touched) {
      const name = path.relative(root, abs).split(path.sep).join('/');
      const before = this.kept.get(abs);
      try {
        // Where a link was put in its place, or it is protected by now, it is left as it is.
        const now = await fs.lstat(abs).catch(() => null);
        if ((now && !now.isFile()) || this.at(name) !== abs || this.host.isProtected?.(abs) !== false) throw new Error('not to be touched');
        if (before) {
          if (!now || !(await fs.readFile(abs)).equals(before)) await fs.writeFile(abs, before);
        } else if (made) await fs.rm(abs, { force: true });
        else if (now) throw new Error('not kept');
        done.back.push(name);
      } catch { done.left.push(name); }
    }
    return done;
  }

  private at(name: string): string | null {
    try { return resolveInWorkspace(this.host.getWorkspaceRoot?.() ?? '', name); } catch { return null; }
  }
}
