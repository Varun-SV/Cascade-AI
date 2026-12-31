// A website's preview without its looks: which pages there are, the one on show, and what it says.
// The website, the desktop app and the others that show one draw it their own way.

import { bundlePage, pageFor, sitePages, type SiteFile, type SiteSource } from './bundle.js';
import { canContain, listen, outerPage, tell, TOO_OLD } from './frame.js';
import { allowHosts, allowedHosts, inIt, keep, withKept } from './hosts.js';

/** Where the files of a site are: a sandbox in the tab, or a folder on the computer. */
export interface SiteFiles {
  files(): Promise<SiteFile[]>;
  read(path: string): Promise<Uint8Array>;
  /** What the user gave a sandbox, by fingerprint. In a folder of theirs nobody can say (bundle.ts). */
  given?(): Promise<ReadonlyMap<string, string>>;
  /** Counts up when it starts anew: every yes to a host is gone then. */
  readonly life?: number;
  /** A preview opened from an editor tab must start on that file, with any unsaved text. */
  readonly editor?: { path: string; draft?: string };
  /** Query after bundling. A dependency read may have made the worker local-only. */
  offline?(): Promise<boolean>;
  /** A look may share the displayed page's consent, never its file reader. */
  preview?(entry: string): object | undefined;
}

export interface SiteState {
  pages: readonly string[];
  /** The page on show, or null when there is none. */
  page: string | null;
  /** What the frame is given. `turn` changes when it has to begin anew. */
  made: { same: string; raw?: string; srcdoc: string; page: string; turn: number; files: readonly string[]; own: readonly string[]; theirs: readonly string[]; parts: readonly string[]; life: number | undefined } | null;
  failed: string | null;
  /** What went wrong in the page: files that are not there, and what it reported. */
  wrong: readonly string[];
  /** Hosts it wants to load from, and may not. */
  blocked: readonly string[];
  /** A link that leads out of the site, once it was clicked. */
  outside: string | null;
  picking: boolean;
}

/** Files come one after the other while a run writes them: the page is made once they rest. */
export const REST_MS = 500;
const MOST = 20;

export class SiteView {
  private now: SiteState = { pages: [], page: null, made: null, failed: null, wrong: [], blocked: [], outside: null, picking: false };
  private readonly watching = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private chosen: string | null = null;
  private turn = 0;
  private work = 0;
  private frame: HTMLIFrameElement | null = null;
  /** The part of the next page that a link named. */
  private part = '';

  /** `onAsk` gets words for the message box: a part of the page that the user pointed at. */
  constructor(private readonly source: SiteFiles, private readonly opts: { onAsk?: (text: string) => void; restMs?: number; requireChoice?: boolean } = {}) {}

  readonly state = (): SiteState => this.now;
  readonly subscribe = (fn: () => void): (() => void) => {
    this.watching.add(fn);
    return () => { this.watching.delete(fn); };
  };
  private set(next: Partial<SiteState>): void {
    this.now = { ...this.now, ...next };
    for (const fn of this.watching) fn();
  }

  /** The files may have changed. */
  refresh(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { void this.make(); }, this.opts.restMs ?? REST_MS);
  }
  choose(page: string): void { this.chosen = page; void this.make(); }
  reload(): void { this.turn++; void this.make(); }
  /** Lets the page load from the hosts it was kept from. The user's click, and nothing else, may call this. */
  allow(): void {
    const { made, blocked } = this.now;
    // Not for a page of before the source began anew.
    if (!made || made.life !== this.source.life) return;
    allowHosts(this.source, blocked, made.own);
    this.reload();
  }
  /** What the page has in it, for that question: in a few words, and all of it. */
  inIt(): { short: string; all: string } { const files = this.now.made?.files ?? []; return { short: inIt(files), all: files.join('\n') }; }
  leave(): void { this.set({ outside: null }); }
  dispose(): void { clearTimeout(this.timer); this.work++; this.watching.clear(); }

  /** Lets the user point at a part of the page, or stops that. */
  point(): void {
    if (!this.frame) return;
    tell(this.frame, { t: this.now.picking ? 'unpick' : 'pick' });
    this.set({ picking: !this.now.picking });
  }

  /** Words for the message box about what went wrong. */
  complaint(): string {
    return `${this.now.page ?? 'The page'} has these errors, please fix them:\n${this.now.wrong.slice(0, 10).map((w) => `- ${w}`).join('\n')}`;
  }

  private async make(): Promise<void> {
    clearTimeout(this.timer);
    const mine = ++this.work;
    /** Which page it was to be, once that is known. */
    let meant: Pick<SiteState, 'pages' | 'page'> | undefined;
    const { life } = this.source;
    const over = (): boolean => mine !== this.work || this.source.life !== life;
    try {
      const files = await this.source.files();
      const pages = sitePages(files);
      if (over()) return;
      const { editor } = this.source;
      // A named file stays selected through a delete and recreate. Links and the
      // page selector replace that choice. With no choice yet, show the first page.
      const required = editor?.path ?? (this.opts.requireChoice ? this.chosen : null);
      if (required && !pages.includes(required)) {
        this.set({ pages, page: null, made: null, picking: false, wrong: [], blocked: [], outside: null,
          failed: `Cannot preview ${required}. It is not in this folder's list of web pages.` });
        return;
      }
      const fallback = editor?.path ?? pages[0] ?? null;
      const page = this.chosen && pages.includes(this.chosen) ? this.chosen : fallback;
      meant = { pages, page };
      if (!page) { this.set({ pages, page: null, made: null, failed: null, picking: false, wrong: [], blocked: [], outside: null }); return; }
      const draft = editor?.path === page && editor.draft !== undefined ? new TextEncoder().encode(editor.draft) : undefined;
      const source: SiteSource = {
        files: draft ? files.map((f) => f.path === page ? { ...f, size: draft.byteLength } : f) : files,
        check: () => { if (over()) throw new Error('The preview files changed.'); },
        read: async (path) => {
          // The backend must still allow the read. Other pages never receive this tab's draft.
          const saved = await this.source.read(path);
          return draft && path === page ? draft : saved;
        },
        ...(this.source.given ? { given: () => this.source.given!() } : {}),
      };
      const made = await bundlePage(page, source);
      if (over()) return;
      const { html, files: used, own, theirs } = withKept(this.source, made);
      const hosts = allowedHosts(this.source, own);
      // By what the page is, and not by what it kept meanwhile.
      const same = [made.html, ...hosts].join('\n');
      const failed = canContain() ? null : TOO_OLD;
      const old = this.now.made;
      // The same page again would only lose what the user did in it.
      if (old && old.same === same && old.turn === this.turn) { this.set({ pages, page, failed }); return; }
      // Only the unmodified folder bundle can establish what files a later scoped look also read.
      const raw = this.source.given || draft ? undefined : made.html;
      this.set({ pages, page, failed, made: { same, raw, srcdoc: outerPage(html, hosts), page, turn: this.turn, files: used, own, theirs, parts: made.parts, life }, wrong: made.missing.map((f) => `${f} is not there`), blocked: [], outside: null, picking: false });
    } catch (e) {
      if (over()) return;
      const failed = e instanceof Error ? e.message : String(e);
      // Another page than the one that is meant must not stand under its name.
      this.set(meant ? { ...meant, failed, ...(this.now.made && this.now.made.page !== meant.page ? { made: null } : {}) } : { failed });
    }
  }

  /** Hears the page in this frame, for as long as it is on show. */
  hear(frame: HTMLIFrameElement): () => void {
    this.frame = frame;
    const more = (all: readonly string[], one: string) => (all.includes(one) || all.length >= MOST ? all : [...all, one]);
    const quiet = listen(frame, (m) => {
      if (m.t === 'problem') this.set({ wrong: more(this.now.wrong, m.text) });
      if (m.t === 'blocked') this.set({ blocked: more(this.now.blocked, m.host) });
      if (m.t === 'kept' && this.now.made && this.now.made.life === this.source.life) keep(this.source, m.kept, this.now.made);
      if (m.t === 'link') {
        const to = pageFor(this.now.pages, m.path);
        if (to) { this.part = m.part; this.choose(to); }
      }
      if (m.t === 'loaded') {
        // Only a name that is in the page. With any other, one page could tell another what it knows, and that one may load from elsewhere.
        if (this.part && this.now.made?.parts.includes(this.part)) tell(frame, { t: 'go', part: this.part });
        this.part = '';
      }
      if (m.t === 'outside' && /^https?:\/\//i.test(m.href)) this.set({ outside: m.href });
      if (m.t === 'picked' && this.now.picking) {
        this.set({ picking: false });
        this.opts.onAsk?.(`In ${this.now.made?.page}, change this part (${m.selector}${m.text ? `, “${m.text}”` : ''}): `);
      }
    });
    return () => { quiet(); if (this.frame === frame) this.frame = null; };
  }
}
