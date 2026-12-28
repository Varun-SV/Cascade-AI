/** The files open in the editor and which of them is shown, while something else has the editor's place. */
export interface EditedFile { path: string; content: string; saved: string }
let at: { files: readonly EditedFile[]; shown: number } = { files: [], shown: -1 };

export const filesAtHand = {
  keep: (files: readonly EditedFile[], shown: number): void => { at = { files, shown }; },
  take: <T extends EditedFile>(): { files: T[]; shown: number } => at as unknown as { files: T[]; shown: number },
};

/** One that was not edited is as it is on the disk by now, which a run may have written. Edits stay as they are. */
export async function asOnDisk<T extends EditedFile>(files: readonly T[], read: (path: string) => Promise<string>): Promise<Map<string, string>> {
  const now = new Map<string, string>();
  for (const f of files) {
    if (f.content !== f.saved) continue;
    try { now.set(f.path, await read(f.path)); } catch { /* gone: what was there can still be read */ }
  }
  return now;
}
