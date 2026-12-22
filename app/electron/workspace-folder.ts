// The folder new tasks work in, as chosen, may be gone by the next launch: moved, renamed, on a
// drive that is not plugged in. Cascade keeps its settings by folder, so nothing loads without one.

import { statSync } from 'node:fs';

/** Why this folder can't be worked in, for the person to read; null when it can. */
export function folderProblem(folder: string): string | null {
  try {
    return statSync(folder).isDirectory() ? null : `${folder} is a file, not a folder. Choose a folder.`;
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return code === 'ENOENT' || code === 'ENOTDIR'
      ? `The folder ${folder} is not there. It may have been moved, renamed or deleted. Choose one that exists.`
      : `The folder ${folder} can't be opened (${code ?? (e as Error).message}). Choose another.`;
  }
}

/** The folder to start in: the saved one, or the home folder with a notice when that can't be used. */
export function startingFolder(saved: unknown, home: string): { folder: string; notice: string | null } {
  if (typeof saved !== 'string' || !saved.trim()) return { folder: home, notice: null };
  return folderProblem(saved) === null
    ? { folder: saved, notice: null }
    : { folder: home, notice: `Your workspace folder ${saved} is not there any more, so Cascade opened your home folder instead. Choose another one in the Code view.` };
}
