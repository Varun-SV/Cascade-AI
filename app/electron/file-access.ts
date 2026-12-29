// ─────────────────────────────────────────────
//  Cascade Desktop — Which files the Code view's previews may touch
// ─────────────────────────────────────────────
//
//  The previews can hand a file to the operating system to open, which the
//  window could not do before. That is limited to the open workspace, and a
//  program or script is never opened: handing an .exe or a .bat to the OS runs
//  it. Those are only shown in their folder.

import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { extname, isAbsolute, relative, resolve } from 'node:path';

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
