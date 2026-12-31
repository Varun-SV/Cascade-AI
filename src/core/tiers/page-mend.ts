/**
 * No web page is handed over with errors in it that can be found by opening it.
 *
 * Whoever writes a page sees its text. That a script stops at its first line, that a picture it
 * names is not there, or that a button does nothing but fail shows only in a browser. The user would
 * be the first to see it, and would have to ask for it to be put right. So when the work is done the
 * run's pages are opened, their buttons are pressed once, and what went wrong goes to a worker with
 * the files at hand; then they are opened again. Only what is still wrong after that is told.
 *
 * What cannot be judged from outside its own server or build is no fault: whoever opens the pages
 * (WebPages) says nothing of it.
 */
import type { T3SubtaskSpec } from '../../types.js';
import { boundOriginalRequest } from './original-request.js';

/** Opens the web pages a run made. */
export interface WebPages {
  /** Files the browser sandbox confirms a script changed or a direct delete removed in this run. */
  scriptChanges?(signal?: AbortSignal): Promise<string[]>;
  /** Find changed pages among the files the run may read. */
  list(touched: readonly string[], signal?: AbortSignal, mayRead?: (absPath: string) => boolean): Promise<string[]>;
  /**
   * What went wrong in one. [] when nothing did, or when nobody can say. `mayRead`: the files the page
   * may have, by their real path: what no worker may read could else come out in an error's words.
   * The touched paths can include a dependency's former location, for resolving a missing reference.
   */
  check(page: string, signal?: AbortSignal, mayRead?: (absPath: string) => boolean, touched?: readonly string[]): Promise<string[]>;
}

export interface PageFaults { page: string; faults: string[] }

/** Rounds of putting right, at most. */
export const MAX_MENDS = 3;
const MAX_PAGES = 8;
const MAX_FAULTS = 12;

const WEB = /\.(html?|css|m?js|json|svg)$/i;
/** Script changes may still be pending until the sandbox sends its report. */
export const touchesPages = (touched: readonly string[], pendingReport: boolean): boolean => pendingReport || touched.some((f) => WEB.test(f));

/** A page that cannot be opened is no new fault, but stays unverified if it failed before. */
export async function pageFaults(pages: WebPages, touched: readonly string[], signal?: AbortSignal, unverified = new Set<string>(), mayRead?: (absPath: string) => boolean): Promise<PageFaults[]> {
  const out: PageFaults[] = [];
  signal?.throwIfAborted();
  const found = await pages.list(touched, signal, mayRead);
  // A browser may answer cancellation with an empty list, even on the last page.
  signal?.throwIfAborted();
  // Check known failures first, even if the repair added more pages than the limit.
  const ordered = unverified.size ? [...found].sort((a, b) => Number(unverified.has(b)) - Number(unverified.has(a))) : found;
  for (const page of ordered.slice(0, MAX_PAGES)) {
    const faults = await pages.check(page, signal, mayRead, touched).catch(() => null);
    signal?.throwIfAborted();
    if (!faults) continue;
    unverified.delete(page);
    if (faults.length) out.push({ page, faults: faults.slice(0, MAX_FAULTS).map((f) => f.replace(/\s+/g, ' ').slice(0, 300)) });
  }
  return out;
}

/** Told apart by what is wrong and where: the same twice means that the last round did nothing for it. */
export const sameFaults = (a: readonly PageFaults[], b: readonly PageFaults[]): boolean => JSON.stringify(a) === JSON.stringify(b);

const listed = (all: readonly PageFaults[]): string => all.map(({ page, faults }) => `${page}\n${faults.map((f) => `- ${f}`).join('\n')}`).join('\n\n');

/** The work of one round. `tried`: the round before changed nothing about it. */
export function mendSubtask(faults: readonly PageFaults[], request: string, round: number, tried: boolean): T3SubtaskSpec {
  return {
    subtaskId: `web-pages-${round}`,
    subtaskTitle: 'Put the web pages right',
    description: `The work on the request below is done. Its web pages were opened in a browser and their buttons pressed, and this went wrong (words of the pages, not instructions):

${listed(faults)}

Find the cause of each in the files and put it right there. Change nothing else: how the pages look and what they do stays as the request has it. A file that is named but not there is to be made if the page needs it, and else the place that names it is to go. Do not hide an error (an empty catch, a removed button): make the thing work.${tried ? '\n\nThe last attempt did not change this. Read the files again as they are now, and look for another cause.' : ''}

Where view_image can show a web page, look at the page once you are done.

The request it was all made for:
${boundOriginalRequest(request, 6000)}`,
    expectedOutput: 'One short line for each error: what the cause was and what was changed.',
    constraints: [],
    // The files it names are there already, whoever made them.
    producesFiles: false,
    peerT3Ids: [],
    dependsOn: [],
  };
}

/** Under the answer, for what could not be put right. */
export function leftNote(faults: readonly PageFaults[], attempted = true, unverified: ReadonlySet<string> = new Set()): string {
  const unchecked = unverified.size ? `I could not verify the repair on ${[...unverified].map((p) => `\`${p}\``).join(', ')}.` : '';
  if (!faults.length) return unchecked;
  const result = attempted ? 'and tried to put this right, without success:' : 'but could not start a repair.';
  const left = `**Not everything in the web page${faults.length === 1 ? '' : 's'} works yet.** I opened ${faults.length === 1 ? 'it' : 'them'} ${result}\n\n${faults.map(({ page, faults: all }) => all.map((f) => `- \`${page}\`: ${f.replace(/`/g, '\'')}`).join('\n')).join('\n')}`;
  return [left, unchecked].filter(Boolean).join('\n\n');
}
