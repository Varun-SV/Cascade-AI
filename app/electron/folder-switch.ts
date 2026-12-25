// Opening another folder in the Code view: tasks work there from then on, by that folder's settings.
// Kept from the one before, its budget, models and tool rules went on there, and the next save in
// Settings wrote them over the new folder's own.

import { folderProblem } from './workspace-folder.js';

export interface FolderSwitchDeps<Settings> {
  inUse(): string | null;
  /** A folder's settings. Nothing has changed yet: when they don't load, all stays as it is. */
  load(folder: string): Promise<Settings>;
  /** Why it can't be opened just now, by its settings; null when it can. */
  notNow(settings: Settings): string | null;
  use(folder: string, settings: Settings): Promise<void> | void;
}

export type FolderSwitch = (folder: unknown) => Promise<{ ok: true } | { ok: false; error: string }>;

export function createFolderSwitch<Settings>(deps: FolderSwitchDeps<Settings>, problemWith = folderProblem): FolderSwitch {
  // One after the other: of two opened quickly, the last one stays, also when its settings load faster.
  let last: Promise<unknown> = Promise.resolve();
  const open = async (folder: unknown): ReturnType<FolderSwitch> => {
    if (typeof folder !== 'string' || !folder.trim()) return { ok: false, error: 'No folder was chosen.' };
    if (folder === deps.inUse()) return { ok: true };
    const problem = problemWith(folder);
    if (problem) return { ok: false, error: problem };
    try {
      const settings = await deps.load(folder);
      const wait = deps.notNow(settings);
      if (wait) return { ok: false, error: wait };
      await deps.use(folder, settings);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: `The settings of ${folder} could not be loaded, so Cascade stays in the folder it was in: ${e instanceof Error ? e.message : String(e)}` };
    }
  };
  return (folder) => {
    const turn = last.then(() => open(folder));
    last = turn;
    return turn;
  };
}

interface Shared { proxy?: object; tools?: { agentBrowserControl?: boolean }; approvalTimeoutMs?: number }

/**
 * Why a folder can't be opened while a task is at work: some settings are one for the whole app, not
 * for each task. Another proxy would take the task's next request, and the browser's switch, turned
 * off, ends what a task is doing there. In Settings that is what the user means; here it is not.
 */
export function whyNotUnderATask<T extends Shared>(now: T, next: T, sameProxy: (a: T, b: T) => boolean): string | null {
  const differs = !sameProxy(now, next) ? 'proxy settings'
    : (now.tools?.agentBrowserControl === true) !== (next.tools?.agentBrowserControl === true) || now.approvalTimeoutMs !== next.approvalTimeoutMs ? 'settings for the built-in browser' : null;
  return differs && `A task is still at work, and this folder has other ${differs}, which would reach into that task. Open the folder once the task is done.`;
}
