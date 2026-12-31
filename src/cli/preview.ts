// ─────────────────────────────────────────────
//  Cascade AI — The website preview of the folder the terminal works in
// ─────────────────────────────────────────────

import { existsSync, statSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { openSystemBrowser } from '../auth/chatgpt/browser.js';
import { hiddenBrowser, startPreview, type Preview } from '../preview/serve.js';
import type { WebPages } from '../core/tiers/page-mend.js';
import type { WorkspaceImageReader } from '../media/report-images.js';
import { siteFiles } from '../workspace/site-files.js';
import { pagesAround } from '../workspace/site-look.js';

/** The page a name given on the command line means, as a path in `root`. Throws in words for the user. */
export function pageIn(root: string, given: string | undefined): string {
  if (!given?.trim()) return '';
  let at = resolve(root, given.trim());
  if (existsSync(at) && statSync(at).isDirectory()) at = resolve(at, 'index.html');
  const within = relative(root, at);
  if (!within || isAbsolute(within) || within.split(sep)[0] === '..') throw new Error(`${given} is not in this folder. Start Cascade in the folder of the website.`);
  if (!/\.html?$/i.test(within)) throw new Error(`${given} is not a web page. Give an .html file, or a folder with an index.html.`);
  if (!existsSync(at)) throw new Error(`There is no ${within.split(sep).join('/')} here.`);
  return within.split(sep).join('/');
}

/**
 * One preview per chat. It starts with the first /preview, or with the first
 * look a run takes at a web page: until then nothing listens.
 */
export class FolderPreview {
  private running: Promise<Preview> | undefined;
  private generation = 0;

  constructor(
    private readonly root: string,
    private readonly opts: { onAsk?: (text: string) => string; startWith?: typeof startPreview } = {},
  ) {}

  private async preview(generation = this.generation): Promise<Preview> {
    const ended = 'This preview has ended. Use /preview in the current chat.';
    if (generation !== this.generation) throw new Error(ended);
    const { onAsk } = this.opts;
    this.running ??= (this.opts.startWith ?? startPreview)({
      root: this.root, openHidden: hiddenBrowser,
      ...(onAsk ? { onAsk: (text: string) => generation === this.generation ? onAsk(text) : ended } : {}),
    }).catch((err: unknown) => { if (generation === this.generation) this.running = undefined; throw err; });
    const preview = await this.running;
    if (generation !== this.generation) throw new Error(ended);
    return preview;
  }

  /** Gives a run its eyes for the web pages in the folder. */
  readonly reader: WorkspaceImageReader = async (path, how) => {
    if (!/\.html?$/i.test(path) || /^[a-z]+:\/\//i.test(path)) return null;
    return (await this.preview()).reader(path, how);
  };

  /** Nothing is started for a run that touched no page. */
  readonly pages: WebPages = {
    list: (touched, _signal, mayRead) => pagesAround(this.root, touched, mayRead),
    check: async (...args) => (await this.preview()).pages.check(...args),
  };

  /** Opens it in the user's browser, at this page or the site's first. Returns its address. */
  async open(page = '', show: (url: string) => boolean = openSystemBrowser): Promise<{ url: string; opened: boolean }> {
    const generation = this.generation;
    // The viewer would silently choose its first page if the requested page were missing from its list.
    if (page && !(await siteFiles(this.root)).some((file) => file.path === page)) {
      throw new Error(`${page} is not in this folder's preview. Choose a visible page in the folder.`);
    }
    // Each tab keeps its own starting page when the user refreshes it.
    const url = new URL((await this.preview(generation)).url);
    if (page) url.searchParams.set('page', page);
    return { url: url.href, opened: show(url.href) };
  }

  async close(): Promise<void> {
    // Revoke old tabs immediately, even if their server or hidden browser is still starting.
    this.generation++;
    const running = this.running;
    this.running = undefined;
    await (await running?.catch(() => undefined))?.close();
  }
}

/** What /preview and `cascade preview` say. */
export const previewSaid = ({ url, opened }: { url: string; opened: boolean }): string =>
  `${opened ? 'The preview is open in your browser' : 'Open this in your browser'}: ${url}\nIt follows every change to the files. The page runs apart from everything else, without a network.`;
