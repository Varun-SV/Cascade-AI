// ─────────────────────────────────────────────
//  Cascade AI — The files of a website in a folder on this computer, for its preview
// ─────────────────────────────────────────────
//
//  The preview (cloud/web/src/preview) puts a page together from the files it names. Nobody
//  opened these files: a page did, by being looked at. So they are only ever ordinary files
//  inside the folder, links followed first, and nothing hidden: no .env, no .git.

import { constants, lstatSync } from 'node:fs';
import { lstat, open, readdir, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { isGiven } from '../core/given-files.js';

export interface SiteFile { path: string; size: number }
/** A scan only asks whether to list the file. A read can move a worker to a private model. */
export type MayRead = (absPath: string, to?: 'scan' | 'model') => boolean;

/** Not a site's own: what packages, builds of other languages and caches bring along. */
const NOT_THESE = new Set(['node_modules', 'bower_components', 'vendor', 'venv', 'env', '__pycache__', 'target', 'site-packages']);
const MOST_FILES = 4000;
const DEEPEST = 8;
export const MOST_BYTES = 24 * 1024 * 1024;

/** A path in the folder as the preview names it, or null: hidden, or not a path in it at all. */
function plain(path: unknown): string | null {
  if (typeof path !== 'string' || !path || path.length > 1000 || /[\\\0]/.test(path)) return null;
  const parts = path.split('/');
  return parts.some((p) => !p || p.startsWith('.') || NOT_THESE.has(p)) ? null : parts.join('/');
}

/** A run's write history includes old names. Check just the candidate's path
 * before publishing it, using the same depth and link rules as a folder listing. */
export function livePage(root: string, path: string): boolean {
  if (!root || !/\.html?$/i.test(path) || !plain(path) || isAbsolute(path) || isGiven(path)) return false;
  const parts = path.split('/');
  if (parts.length > DEEPEST) return false;
  let current = root;
  try {
    for (const dir of parts.slice(0, -1)) {
      current = join(current, dir);
      if (!lstatSync(current).isDirectory()) return false;
    }
    const file = lstatSync(join(root, path));
    return file.isFile() && file.size <= MOST_BYTES;
  } catch { return false; }
}

/** A gap in a filtered or truncated listing does not establish that a file is
 * missing. Check the path one component at a time without following links. */
export async function mayReportMissing(root: string, path: string, mayRead: MayRead): Promise<boolean> {
  const name = plain(path);
  if (!root || !name || isAbsolute(name) || !mayRead(join(root, name), 'scan')) return false;
  const parts = name.split('/');
  if (parts.length > DEEPEST) return false;
  let current = root;
  for (const part of parts) {
    current = join(current, part);
    try {
      if (!(await lstat(current)).isDirectory()) return false;
    } catch (err) {
      return (err as NodeJS.ErrnoException).code === 'ENOENT';
    }
  }
  return false;
}

/** The files a site in `root` could be made of, nearest first, until there are too many. */
export async function siteFiles(root: string, mayRead: MayRead = () => true): Promise<SiteFile[]> {
  if (!root) return [];
  const out: SiteFile[] = [];
  let level = [root];
  for (let depth = 0; depth < DEEPEST && level.length && out.length < MOST_FILES; depth++) {
    const next: string[] = [];
    for (const dir of level) {
      const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
      for (const e of entries) {
        if (out.length >= MOST_FILES) break;
        if (e.name.startsWith('.') || NOT_THESE.has(e.name)) continue;
        const full = join(dir, e.name);
        if (e.isDirectory()) next.push(full);
        else if (e.isFile() && mayRead(full, 'scan')) {
          const size = await stat(full).then((s) => s.size, () => null);
          if (size !== null) out.push({ path: relative(root, full).split(sep).join('/'), size });
        }
      }
    }
    level = next;
  }
  return out;
}

/** One of them. Throws where it is none, says no more than that. */
export async function readSiteFile(root: string, path: unknown, mayRead: MayRead = () => true, reservedBytes = MOST_BYTES): Promise<Uint8Array> {
  const name = plain(path);
  const no = (): Error => new Error(`There is no such file in the folder: ${String(path).slice(0, 200)}`);
  if (!root || !name) throw no();
  const real = await realpath(join(root, name)).catch(() => { throw no(); });
  // What a link leads to is held to the same: out of the folder it is not there, and no page has .env by another name.
  const within = relative(await realpath(root), real);
  if (isAbsolute(within) || !plain(within.split(sep).join('/')) || !mayRead(real) || !mayRead(join(root, name))) throw no();
  // Without waiting for a pipe's other end, and not through a link put in its place since.
  const file = await open(real, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0));
  try {
    const about = await file.stat();
    if (!about.isFile()) throw no();
    if (about.size > Math.min(MOST_BYTES, reservedBytes)) throw new Error(`${name} is too large for the preview.`);
    const bytes = Buffer.alloc(about.size);
    let at = 0;
    while (at < bytes.length) {
      const { bytesRead } = await file.read(bytes, at, bytes.length - at, at);
      if (!bytesRead) break;
      at += bytesRead;
    }
    return new Uint8Array(bytes.subarray(0, at));
  } finally { await file.close(); }
}
