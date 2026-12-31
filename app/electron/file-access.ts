// ─────────────────────────────────────────────
//  Cascade Desktop — Which files the Code view's previews may touch
// ─────────────────────────────────────────────
//
//  The previews can hand a file to the operating system to open, which the
//  window could not do before. That is limited to the open workspace, and a
//  program or script is never opened: handing an .exe or a .bat to the OS runs
//  it. Those are only shown in their folder.

import { constants } from 'node:fs';
import { open, realpath, stat } from 'node:fs/promises';
import { extname, isAbsolute, posix, relative, resolve, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Extensions the OS would run rather than show. Lowercase, with the dot. */
const RUNNABLE = new Set([
  '.exe', '.com', '.bat', '.cmd', '.msi', '.msp', '.scr', '.pif', '.cpl', '.hta', '.jar',
  '.ps1', '.psm1', '.vbs', '.vbe', '.js', '.jse', '.wsf', '.wsh', '.lnk', '.reg', '.url',
  '.sh', '.bash', '.zsh', '.command', '.app', '.pkg', '.dmg', '.run', '.bin', '.appimage', '.deb', '.rpm',
]);

/** True when handing this file to the OS would run it. */
export function isRunnable(filePath: string): boolean {
  return RUNNABLE.has(extname(filePath).toLowerCase());
}

/** True when `target` is inside `root` (or is it), after following links. */
export async function insideWorkspace(root: string, target: string): Promise<boolean> {
  if (!root || !target) return false;
  const real = async (p: string) => realpath(p).catch(() => resolve(p));
  const [r, t] = await Promise.all([real(root), real(target)]);
  const rel = relative(r, t);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/** Decode a link once, before touching the disk. A chat can name a local
 * file, never another drive, a network share or a Windows device. */
export function chatTarget(root: string, href: string, windows = process.platform === 'win32'): string | null {
  const paths = windows ? win32 : posix;
  if (!paths.isAbsolute(root)) return null;
  let path: string;
  try {
    if (/^file:/i.test(href)) {
      const url = new URL(href);
      if (url.hostname || !/^file:\//i.test(href)) return null;
      path = fileURLToPath(url, { windows });
    } else {
      path = decodeURIComponent(href.split(/[?#]/, 1)[0]!);
    }
  } catch { return null; }
  path = path.replace(/\\/g, '/');
  if (!path || path.startsWith('//') || path.includes('\0')) return null;
  if (windows) {
    path = path.replace(/^\/(?=[a-z]:\/)/i, '');
    if (path.split('/').some((part) => /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i.test(part))) return null;
  }
  if ((windows ? path.replace(/^[a-z]:\//i, '') : path).includes(':')) return null;
  const target = paths.resolve(root, path);
  const rel = paths.relative(root, target);
  return !rel || rel.startsWith('..') || paths.isAbsolute(rel) ? null : target;
}

/** Only after a click. Resolve links before handing an ordinary file to Code.
 * A failed lookup must not fall back to the unchecked spelling of the path. */
export async function chatFile(root: string, href: string): Promise<string | null> {
  const target = chatTarget(root, href);
  if (!target) return null;
  try {
    const [folder, file] = await Promise.all([realpath(root), realpath(target)]);
    const rel = relative(folder, file);
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) return null;
    return (await stat(file)).isFile() ? file : null;
  } catch { return null; }
}

/** Pictures a page can show, by their extension. */
const PICTURES: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.svg': 'image/svg+xml', '.bmp': 'image/bmp', '.ico': 'image/x-icon', '.avif': 'image/avif',
};

/**
 * A picture that a Markdown file names, as a data URL, or null. Nobody asked for this file: the
 * page did, by being looked at. So it is read only from inside the workspace, links followed
 * first, only where it is an ordinary file (a pipe would never end), and never more than `most`
 * bytes, whatever its size was said to be.
 */
export async function readPicture(root: string, target: string, most = 20 * 1024 * 1024): Promise<string | null> {
  const mime = PICTURES[extname(target).toLowerCase()];
  if (!mime || !root) return null;
  try {
    const real = await realpath(target);
    if (!(await insideWorkspace(root, real))) return null;
    // Without waiting for a pipe's other end, and not through a link put in its place since.
    const file = await open(real, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0));
    try {
      const about = await file.stat();
      if (!about.isFile() || about.size > most) return null;
      const bytes = Buffer.alloc(about.size + 1);
      let at = 0;
      while (at < bytes.length) {
        const { bytesRead } = await file.read(bytes, at, bytes.length - at, at);
        if (!bytesRead) break;
        at += bytesRead;
      }
      // It grew while it was read: not a picture that is done.
      return at > about.size ? null : `data:${mime};base64,${bytes.subarray(0, at).toString('base64')}`;
    } finally { await file.close(); }
  } catch { return null; }
}
