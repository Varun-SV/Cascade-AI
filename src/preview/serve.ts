// ─────────────────────────────────────────────
//  Cascade AI — The preview of a website in a folder, for the terminal
// ─────────────────────────────────────────────
//
//  A small server on this computer, for one page in the user's browser (browser/served.ts): it
//  gives out the site's files, says when they change, and carries a run's looks at a page.
//
//  It listens on 127.0.0.1 only, behind a path nobody can guess, and answers to no other name
//  than that address: a web page elsewhere can neither read from it nor point a name of its own at it.
//  The previewed page itself runs in a frame without origin or network (browser/frame.ts).

import { randomBytes, timingSafeEqual } from 'node:crypto';
import { watch, type FSWatcher } from 'node:fs';
import { readFile } from 'node:fs/promises';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { relative, resolve, sep } from 'node:path';
import type { WorkspaceImageReader } from '../media/report-images.js';
import type { WebPages } from '../core/tiers/page-mend.js';
import { readSiteFile, siteFiles } from '../workspace/site-files.js';
import { folderPages, lookOf, pagesAround } from '../workspace/site-look.js';

export interface PreviewOptions {
  root: string;
  /** Takes the words about a part of the page, and says what became of them. */
  onAsk?: (text: string) => string;
  /** The browser's part. Left out: the bundle beside this one. */
  script?: () => Promise<string>;
  /** Opens a browser out of sight at an address, for a look while no page is open. Null: there is none. */
  openHidden?: (url: string) => Promise<{ close(): Promise<void> } | null>;
}

export interface Preview {
  url: string;
  /** view_image's reader for web pages in the folder. */
  reader: WorkspaceImageReader;
  /** Opens the pages a run made, to find what fails in them. */
  pages: WebPages;
  close(): Promise<void>;
}

const MOST_BODY = 1024 * 1024;
/** Many files are written at once: one word for all of them. */
const CHANGE_MS = 150;
const HIDDEN_MS = 15_000;

const escape = (text: string): string => text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const pageOf = (start: string, hidden: boolean): string => `<!doctype html>
<html lang="en"><meta charset="utf-8"><title>Cascade preview</title><meta name="viewport" content="width=device-width">
<style>html,body{height:100%;margin:0}body{display:flex;flex-direction:column}#site{flex:1;min-height:0}#said{margin:0;padding:9px 12px;color:#fff;background:#2b4a7a;font:13px/1.5 system-ui,sans-serif}[hidden]{display:none!important}
@media(prefers-color-scheme:dark){body{--cp-text:#e8e6e1;--cp-ground:#1c1c1f;--cp-line:#fff3;--cp-button:#29292d;--cp-accent:#7fb0ff}}</style>
<body data-start="${escape(start)}"${hidden ? ' data-hidden="1"' : ''}><p id="said" role="status" hidden></p><div id="site"></div><script src="page.js"></script>`;

async function bodyOf(req: IncomingMessage): Promise<Record<string, unknown>> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of req) {
    size += (part as Buffer).length;
    if (size > MOST_BODY) throw new Error('too large');
    parts.push(part as Buffer);
  }
  const value = JSON.parse(Buffer.concat(parts).toString('utf8')) as unknown;
  if (!value || typeof value !== 'object') throw new Error('not an object');
  return value as Record<string, unknown>;
}

export async function startPreview(opts: PreviewOptions): Promise<Preview> {
  const { root } = opts;
  const secret = randomBytes(24).toString('base64url');
  const pages = new Map<string, { page: ServerResponse; closed: Set<() => void>; showing: string; revision: number }>();
  const replies = new Set<(msg: unknown) => void>();
  const send = (event: string, data: unknown): void => { for (const { page } of pages.values()) page.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); };
  let connected: (() => void) | undefined;

  const script = opts.script ?? (() => readFile(new URL('./preview-page.global.js', import.meta.url), 'utf8'));
  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const [, given = '', what = ''] = url.pathname.split('/');
    const refuse = (code: number, why: string): void => { res.writeHead(code, { 'content-type': 'text/plain; charset=utf-8' }).end(why); };
    const known = Buffer.from(given.padEnd(64).slice(0, 64));
    if (req.headers.host !== `127.0.0.1:${port}` || !timingSafeEqual(known, Buffer.from(secret.padEnd(64)))) { refuse(404, 'Not found'); return; }
    // A page elsewhere does not know the path. Should it ever, it is told by its origin.
    const { origin } = req.headers;
    if (origin !== undefined && origin !== `http://127.0.0.1:${port}`) { refuse(403, 'Not from here'); return; }
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('referrer-policy', 'no-referrer');
    res.setHeader('cache-control', 'no-store');
    // Nothing on what the page loads: the frames in it take over its rules, and have stricter ones of their own.
    res.setHeader('content-security-policy', "frame-ancestors 'none'");
    if (req.method === 'POST') {
      const body = await bodyOf(req);
      if (what === 'showing') {
        const { tab, path, revision } = body;
        if (typeof tab !== 'string' || typeof path !== 'string' || typeof revision !== 'number') { refuse(400, 'Bad page'); return; }
        const open = pages.get(tab);
        // A quick switch can deliver two updates in reverse order. A reconnect gets a new id.
        if (open && revision > open.revision) {
          open.showing = path;
          open.revision = revision;
          if (path) { pages.delete(tab); pages.set(tab, open); }
        }
        res.end();
        return;
      }
      if (what === 'looked') { for (const reply of replies) reply(body); res.end(); return; }
      if (what === 'ask' && typeof body['text'] === 'string') { res.end(opts.onAsk ? opts.onAsk(body['text'].slice(0, 4000)) : ''); return; }
      refuse(404, 'Not found');
      return;
    }
    if (what === '') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(pageOf(url.searchParams.get('page') ?? '', url.searchParams.has('hidden'))); return; }
    if (what === 'page.js') { const code = await script(); res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' }).end(code); return; }
    if (what === 'events') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const tab = randomBytes(16).toString('base64url');
      res.write(`event: tab\ndata: ${tab}\n\n`);
      const closed = new Set<() => void>();
      pages.set(tab, { page: res, closed, showing: '', revision: 0 });
      connected?.();
      res.on('close', () => { pages.delete(tab); for (const gone of closed) gone(); });
      return;
    }
    if (what === 'offline') {
      // Reading a dependency can move a run offline after its look has started.
      const look = lookOf(url.searchParams.get('look'));
      if (!look) { refuse(410, 'This look at the page is over.'); return; }
      const offline = look.isOffline() !== false;
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(offline));
      return;
    }
    if (what === 'files' || what === 'read') {
      // For a look, by the rules of the run that takes it; else for the person at the browser.
      const id = url.searchParams.get('look');
      const look = id === null ? { root, mayRead: undefined } : lookOf(id);
      if (!look) { refuse(410, 'This look at the page is over.'); return; }
      try {
        if (what === 'files') { res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(await siteFiles(look.root, look.mayRead))); return; }
        const bytes = await readSiteFile(look.root, url.searchParams.get('path'), look.mayRead);
        res.writeHead(200, { 'content-type': 'application/octet-stream' }).end(bytes);
      } catch (err) { refuse(404, err instanceof Error ? err.message : String(err)); }
      return;
    }
    refuse(404, 'Not found');
  };
  const server = http.createServer((req, res) => {
    handle(req, res).catch(() => { if (!res.headersSent) res.writeHead(400); res.end(); });
  });
  await new Promise<void>((ok, no) => { server.once('error', no); server.listen(0, '127.0.0.1', ok); });
  // The terminal ends when it is done, preview or not.
  server.unref();
  const { port } = server.address() as AddressInfo;
  const url = `http://127.0.0.1:${port}/${secret}/`;

  let timer: NodeJS.Timeout | undefined;
  let watcher: FSWatcher | undefined;
  try {
    watcher = watch(root, { recursive: true }, (_event, file) => {
      if (file && /(^|[\\/])(\.[^\\/]*|node_modules)([\\/]|$)/.test(String(file))) return;
      clearTimeout(timer);
      timer = setTimeout(() => send('changed', {}), CHANGE_MS);
    });
    watcher.on('error', () => undefined);
    watcher.unref();
  } catch { /* too many files to watch: Reload is there */ }

  let hidden: Promise<{ close(): Promise<void> } | null> | undefined;
  let opening: Promise<void> | undefined;
  // The connection and the launch belong together. Concurrent looks wait for the same pair.
  const launch = async (openHidden: NonNullable<PreviewOptions['openHidden']>): Promise<void> => {
    const previous = hidden;
    hidden = (async () => {
      await (await previous)?.close().catch(() => undefined);
      return openHidden(`${url}?hidden`).catch(() => null);
    })();
    if (!await hidden || pages.size) return;
    return new Promise<void>((ok) => {
      const finish = () => { clearTimeout(late); connected = undefined; ok(); };
      const late = setTimeout(finish, HIDDEN_MS);
      late.unref?.();
      connected = finish;
    });
  };
  /** A page to look with: the one that is open, else a browser out of sight. */
  const ready = async (path: string) => {
    if (!pages.size && opts.openHidden) await (opening ??= launch(opts.openHidden).finally(() => { opening = undefined; }));
    // Prefer the most recently active tab showing the requested page. Its own viewer
    // checks visibility and the scoped bundle again before sharing any choices.
    const entry = relative(root, resolve(root, path)).split(sep).join('/');
    const tabs = [...pages.values()].reverse();
    const latest = tabs.find((tab) => tab.showing === entry) ?? tabs.find((tab) => tab.showing) ?? tabs[0];
    if (!latest) throw new Error('there is no browser to open it in. Ask the user to open the preview with /preview, or go on without a look and say so.');
    // Replies carry a look id, but only the tab asked to look can end it by closing.
    const { page, closed } = latest;
    const listeners = (event: string) => event === 'disconnect' ? closed : replies;
    return folderPages(root, {
      emit: (event, msg) => { if (event === 'site:look') page.write(`event: look\ndata: ${JSON.stringify(msg)}\n\n`); },
      on: (event, fn) => listeners(event).add(fn),
      off: (event, fn) => listeners(event).delete(fn),
    });
  };
  return {
    url,
    reader: async (path, how) => {
      if (!/\.html?$/i.test(path) || /^[a-z]+:\/\//i.test(path)) return null;
      return (await ready(path)).reader(path, how);
    },
    pages: {
      list: (touched, _signal, mayRead) => pagesAround(root, touched, mayRead),
      check: async (...args) => (await ready(args[0])).pages.check(...args),
    },
    close: async () => {
      clearTimeout(timer);
      watcher?.close();
      for (const { page } of pages.values()) page.end();
      await (await hidden)?.close().catch(() => undefined);
      connected?.();
      server.closeAllConnections();
      await new Promise<void>((r) => { server.close(() => r()); });
    },
  };
}

/** A browser out of sight, if Playwright and one are here (as for the browser tools). */
export async function hiddenBrowser(url: string): Promise<{ close(): Promise<void> } | null> {
  const playwright = await import('playwright').catch(() => null);
  if (!playwright) return null;
  for (const how of [{}, { channel: 'chrome' }, { channel: 'msedge' }]) {
    const browser = await playwright.chromium.launch({ headless: true, ...how }).catch(() => null);
    if (!browser) continue;
    try {
      const page = await browser.newPage({ viewport: { width: 1920, height: 1600 } });
      await page.goto(url);
      return browser;
    } catch { await browser.close().catch(() => undefined); }
  }
  return null;
}
