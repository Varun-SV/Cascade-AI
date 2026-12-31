// The frame a website from the sandbox is shown in. Its code is a model's, or came from a file
// somebody sent, so it gets nothing: no origin (no cookies, no storage, no way to the app), and no
// network, unless the user allows a host.
//
// Two frames, one in the other. A page in one frame can still leave by going to another address and
// take along what it knows, which no rule of its own page forbids. The outer frame's `frame-src`
// does: it decides where the inner one may go, and that is nowhere.

import { SITE } from './bundle.js';
import { showAll, type Kept } from './harness.js';

/** A host as the user can allow it: a name, perhaps with a port. Nothing that could end the rule and begin another. */
const HOST = /^[a-z0-9](?:[a-z0-9.-]{0,250}[a-z0-9])?\.?(?::\d{1,5})?$/i;
const plainName = (name: string): string => name.toLowerCase().replace(/\.+$/, '');

/**
 * The one spelling of a host, as the browser takes it for an https address: small letters, no dot at its
 * end, no port that goes without saying. Null for what may not be allowed: the app's own, by whatever
 * spelling and port, and the made-up one a previewed page has (bundle.ts SITE).
 */
export function canonicalHost(host: string): string | null {
  if (!HOST.test(host)) return null;
  let url: URL;
  try { url = new URL(`https://${host}/`); } catch { return null; }
  const name = plainName(url.hostname);
  if (!name.includes('.') || name.endsWith('.invalid') || name === plainName(globalThis.location?.hostname ?? '')) return null;
  return name + (url.port ? `:${url.port}` : '');
}
export const isHost = (host: string): boolean => canonicalHost(host) !== null;

export function framePolicy(hosts: readonly string[] = []): string {
  const out = [...new Set(hosts.flatMap((h) => canonicalHost(h) ?? []))].map((h) => ` https://${h}`).join('');
  return [
    "default-src 'none'", `script-src 'unsafe-inline' 'unsafe-eval' data: blob:${out}`, `style-src 'unsafe-inline' data: blob:${out}`,
    `img-src data: blob:${out}`, `media-src data: blob:${out}`, `font-src data: blob:${out}`, `connect-src data: blob:${out}${out.replace(/ https:/g, ' wss:')}`, 'worker-src blob:',
    "frame-src 'none'", "form-action 'none'", "webrtc 'block'",
    // Only the gate in harness.ts turns text into a part of the page, and no other one can be made.
    "require-trusted-types-for 'script'", 'trusted-types default', `base-uri ${SITE}`,
  ].join('; ');
}

const attribute = (text: string): string => text.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
// Forms may be sent so that the page hears of it; form-action keeps them from going anywhere.
const RIGHTS = 'allow-scripts allow-forms';

/** Whether this browser can keep a page's scripts in: Trusted Types, in all of them since 2026. */
export const canContain = (): boolean => 'trustedTypes' in globalThis;
export const TOO_OLD = 'This browser is too old to run the page\u2019s scripts safely, so they are off. Update it to see the page as it is.';

/**
 * Runs in the outer frame. It hears its size from another process, sometimes only after a page in it has begun. To that
 * page the window would have no width: nothing in it could be scrolled, and a canvas made as large as the window would
 * be empty. So the page is put in once there is a size, or after a while where the frame is not to be seen.
 */
function onceSized(): void {
  const frame = document.querySelector('iframe')!;
  const go = (): void => {
    const page = frame.getAttribute('data-page');
    if (page === null) return;
    frame.removeAttribute('data-page');
    (window as unknown as { trustedTypes?: { createPolicy(name: string, rules: object): void } }).trustedTypes?.createPolicy('default', { createHTML: (text: string) => text });
    frame.srcdoc = page;
  };
  if (innerWidth && innerHeight) { go(); return; }
  addEventListener('resize', () => { if (innerWidth && innerHeight) go(); });
  setTimeout(go, 3_000);
}

/** The outer frame's page, with `html` in the inner frame. Its scripts run only where they can be kept in. */
export const outerPage = (html: string, hosts?: readonly string[], scripts = canContain()): string =>
  `<!doctype html><meta http-equiv="Content-Security-Policy" content="${attribute(framePolicy(hosts))}"><style>html,body,iframe{margin:0;border:0;width:100%;height:100%;display:block;overflow:hidden;background:#fff}</style>`
  + `<iframe title="Website" sandbox="${scripts ? RIGHTS : ''}" ${scripts ? 'data-page' : 'srcdoc'}="${attribute(html)}"></iframe>${scripts ? `<script>(${onceSized.toString()})()</script>` : ''}`;

/** `without`: addresses that the page has something from which the picture cannot have. */
export interface Drawn { picture: string; width: number; height: number; screen: number; screens: number; without?: string[] }
export type PageMessage =
  | { t: 'loaded'; title: string }
  | { t: 'problem'; kind: 'error' | 'syntax' | 'console' | 'missing' | 'server'; text: string; ref?: string; notice?: boolean }
  | { t: 'blocked'; host: string }
  | { t: 'link'; path: string; part: string }
  | { t: 'outside'; href: string }
  | { t: 'kept'; kept: Kept }
  | { t: 'picked'; selector: string; text: string }
  | { t: 'tried'; id: number }
  | ({ t: 'drawn'; id: number } & (Drawn | { error: string }));

const words = (v: unknown, most: number): v is string => typeof v === 'string' && v.length <= most;
const whole = (v: unknown, most: number): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0 && v <= most;

/** The most a site may keep: as much as browsers allow one, with its names. */
const MAX_KEPT = 5_000_000;
function readKept(m: Record<string, unknown>): Kept | null {
  let left = MAX_KEPT;
  const read = (all: unknown): Record<string, string> | null => {
    if (!all || typeof all !== 'object') return null;
    // Without a prototype: a name such as __proto__ is one like any other.
    const out = Object.create(null) as Record<string, string>;
    for (const [name, value] of Object.entries(all)) {
      if (typeof value !== 'string' || (left -= name.length + value.length) < 0) return null;
      out[name] = value;
    }
    return out;
  };
  const [local, session, cookies] = [read(m['local']), read(m['session']), read(m['cookies'])];
  return local && session && cookies ? { local, session, cookies } : null;
}

/** What a page said, if it has the shape of something it may say. */
export function readMessage(data: unknown): PageMessage | null {
  const m = data as Record<string, unknown> | null;
  if (!m || typeof m !== 'object' || m['cascadePreview'] !== 1) return null;
  switch (m['t']) {
    case 'loaded': return words(m['title'], 200) ? { t: 'loaded', title: m['title'] } : null;
    case 'problem': {
      const kind = m['kind'];
      if ((kind !== 'error' && kind !== 'syntax' && kind !== 'console' && kind !== 'missing' && kind !== 'server') || !words(m['text'], 500)) return null;
      return {
        t: 'problem', kind, text: m['text'],
        ...(kind === 'missing' && words(m['ref'], 500) ? { ref: m['ref'] } : {}),
        ...(kind === 'server' && m['notice'] === true ? { notice: true } : {}),
      };
    }
    case 'blocked': {
      const host = words(m['host'], 260) ? canonicalHost(m['host']) : null;
      return host ? { t: 'blocked', host } : null;
    }
    case 'link': return words(m['path'], 500) ? { t: 'link', path: m['path'], part: words(m['part'], 200) ? m['part'] : '' } : null;
    case 'kept': { const kept = readKept(m); return kept && { t: 'kept', kept }; }
    case 'outside': return words(m['href'], 500) ? { t: 'outside', href: m['href'] } : null;
    case 'picked': return words(m['selector'], 300) && words(m['text'], 80) ? { t: 'picked', selector: m['selector'], text: m['text'] } : null;
    case 'tried': return whole(m['id'], 1e9) ? { t: 'tried', id: m['id'] } : null;
    case 'drawn':
      if (!whole(m['id'], 1e9)) return null;
      if (words(m['error'], 1000)) return { t: 'drawn', id: m['id'], error: m['error'] };
      return words(m['picture'], 60_000_000) && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(m['picture'])
        && whole(m['width'], 4096) && whole(m['height'], 4096) && whole(m['screen'], 10_000) && whole(m['screens'], 10_000)
        ? { t: 'drawn', id: m['id'], picture: m['picture'], width: m['width'], height: m['height'], screen: m['screen'], screens: m['screens'], ...(Array.isArray(m['without']) && m['without'].length ? { without: m['without'].slice(0, 20).filter((one) => words(one, 300)) } : {}) } : null;
    default: return null;
  }
}

/** The page itself: the frame in the frame. */
const inner = (outer: HTMLIFrameElement): Window | null => {
  try { return outer.contentWindow?.[0] ?? null; } catch { return null; }
};

/** Hears what the page in `outer` says, and nobody else. */
export function listen(outer: HTMLIFrameElement, fn: (msg: PageMessage) => void): () => void {
  const on = (e: MessageEvent): void => {
    if (!e.source || e.source !== inner(outer)) return;
    const msg = readMessage(e.data);
    if (msg) fn(msg);
  };
  window.addEventListener('message', on);
  return () => window.removeEventListener('message', on);
}

export const tell = (outer: HTMLIFrameElement, msg: { t: 'pick' | 'unpick' } | { t: 'go'; part: string } | { t: 'try'; id: number } | { t: 'draw'; id: number; screen?: number }): void => {
  // It has no origin that could be named. What is said is no secret.
  inner(outer)?.postMessage({ cascadePreview: 1, ...msg }, '*');
};

export interface PageLook extends Drawn {
  title: string;
  problems: string[];
  blocked: string[];
  /** Of the problems, the errors of its scripts. */
  errors: string[];
  /** Resource URLs to check against the site's file list, including after a click. */
  failedResources?: string[];
  /** Syntax errors reported for a script, separate from promise rejections. */
  syntaxErrors?: string[];
  /** It needs a server or another feature the preview cannot provide. */
  needsServer: boolean;
}

/** How long a page has to load, and then to be drawn. */
const LOAD_MS = 12_000;
const DRAW_MS = 12_000;
/** After it has loaded: for what its scripts then build. */
const SETTLE_MS = 700;

/** Opens a page out of sight, waits until it stands, and takes a picture of one screen of it, and what went wrong. `press`: also when its buttons are pressed. At `signal` it is gone at once. */
export async function checkPage(html: string, opts: { width?: number; height?: number; screen?: number; hosts?: readonly string[]; press?: boolean; signal?: AbortSignal } = {}): Promise<PageLook> {
  opts.signal?.throwIfAborted();
  if (!canContain()) throw new Error('the browser is too old to run the page safely. Ask the user to update it, and go on without a look');
  const outer = document.createElement('iframe');
  outer.setAttribute('sandbox', RIGHTS);
  outer.setAttribute('aria-hidden', 'true');
  outer.tabIndex = -1;
  // In view, so that the browser does not put its scripts to sleep, but not to be seen or clicked.
  outer.style.cssText = `position:fixed;left:0;top:0;width:${opts.width ?? 1280}px;height:${opts.height ?? 1600}px;max-width:none;border:0;opacity:0;pointer-events:none;z-index:-1`;
  // Permission to view a host does not authorize an automated click to send it a request.
  outer.srcdoc = outerPage(html.replace(/<head([^>]*)>/i, (head) => head + showAll()), opts.press ? [] : opts.hosts);
  const problems = new Set<string>();
  const blocked = new Set<string>();
  const errors = new Set<string>();
  const failed = new Set<string>();
  const syntaxErrors = new Set<string>();
  let needsServer = false;
  let title = '';
  let loaded!: () => void;
  let drawn!: (d: Drawn | { error: string }) => void;
  let tried!: () => void;
  const isTried = new Promise<void>((r) => { tried = r; });
  const isLoaded = new Promise<void>((r) => { loaded = r; });
  const isDrawn = new Promise<Drawn | { error: string }>((r) => { drawn = r; });
  const quiet = listen(outer, (m) => {
    if (m.t === 'loaded') { title = m.title; loaded(); }
    if (m.t === 'problem' && problems.size < 20) problems.add(m.text);
    if (m.t === 'problem' && (m.kind === 'error' || m.kind === 'syntax') && errors.size < 20) {
      errors.add(m.text);
      if (m.kind === 'syntax') syntaxErrors.add(m.text);
    }
    if (m.t === 'problem' && m.kind === 'missing' && m.ref && failed.size < 20) failed.add(m.ref);
    if (m.t === 'problem' && m.kind === 'server' && !m.notice) needsServer = true;
    if (m.t === 'tried') tried();
    if (m.t === 'blocked' && blocked.size < 20) blocked.add(m.host);
    if (m.t === 'drawn') drawn(m);
  });
  const timers: ReturnType<typeof setTimeout>[] = [];
  let stop: (() => void) | undefined;
  const stopped = new Promise<never>((_, no) => { stop = () => { outer.remove(); no(opts.signal!.reason as Error); }; });
  stopped.catch(() => {}); // nobody may be waiting just then
  opts.signal?.addEventListener('abort', stop!, { once: true });
  const within = <T>(work: Promise<T>, ms: number, why: string): Promise<T> => Promise.race([work, stopped, new Promise<T>((_, no) => { timers.push(setTimeout(() => no(new Error(why)), ms)); })]);
  try {
    document.body.append(outer);
    await within(isLoaded, LOAD_MS, 'The page did not finish loading. One of its scripts may never come to an end.');
    await Promise.race([stopped, new Promise((r) => { timers.push(setTimeout(r, SETTLE_MS)); })]);
    tell(outer, { t: 'draw', id: 1, ...(opts.screen ? { screen: opts.screen } : {}) });
    const got = await within(isDrawn, DRAW_MS, 'The page did not answer. One of its scripts may never come to an end.');
    if ('error' in got) throw new Error(got.error);
    if (opts.press) { tell(outer, { t: 'try', id: 2 }); await within(isTried, DRAW_MS, 'The page did not answer once its buttons were pressed.').catch((e: Error) => { errors.add(e.message); }); }
    return { ...got, title, problems: [...problems], blocked: [...blocked], errors: [...errors], syntaxErrors: [...syntaxErrors], failedResources: [...failed], needsServer };
  } finally {
    opts.signal?.removeEventListener('abort', stop!);
    timers.forEach(clearTimeout);
    quiet();
    outer.remove();
  }
}
