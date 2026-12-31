// What runs in a previewed page before the page's own scripts. It tells the app of errors, draws a
// picture of the page, follows links between the site's pages, and lets the user point at a part of it.
//
// The page shares this realm and could say anything in its name. So nothing it says is more than the
// words of a page: the app checks each message's shape (frame.ts), and none of them does anything
// but show text, a picture, or another page of the same site.

import type { Telling } from './circle.js';

/** What a page keeps in localStorage, sessionStorage and its cookies, by name. */
export interface Kept { local: Record<string, string>; session: Record<string, string>; cookies: Record<string, string> }

export interface HarnessInput {
  /** Collections of drawings that are in the page, by their file, with what their names begin with there. */
  drawings: Record<string, string>;
  /** Whether a script loads modules by names that it makes. */
  loose: boolean;
  /** URL literals inserted into a module, for a query or fragment chosen at run time. */
  meta: Record<string, number[]>;
  /** For those: where the page's import map leads. Each part with the address that it counts for, '' for all. */
  names: Array<[where: string, map: Record<string, string>]>;
  /** Original URLs for import.meta.resolve(), before replacing local files with data. */
  resolutions: HarnessInput['names'];
  /** Of modules that import each other in a circle, by name: the text for a worker, and what stands in for it. */
  circles: Record<string, Telling & { standIn: string }>;
  /** What the pages of the site kept so far, put in when the page is shown (hosts.ts withKept). A text: nothing. */
  kept: Kept | string | null;
  /** The attribute that names the file an element's address was made of (bundle.ts). */
  mark: string;
  /** Temporary child of each declarative closed shadow root, or empty if none. */
  probe: string;
  /** The address the page believes to be at (bundle.ts SITE). */
  site: string;
  entry: string;
  /** Pictures that scripts name, by path, as data addresses. */
  assets: Record<string, string>;
  /** Text files for the page's own fetch(), by path. */
  data: Record<string, string>;
  /** The pages there are, for links. */
  pages: string[];
}

/** Written as a function for the type checker; it is sent as text and may use nothing from outside. */
function run(input: HarnessInput): void {
  const app = window.parent.parent;
  const post = app.postMessage.bind(app);
  const say = (msg: Record<string, unknown>): void => post({ cascadePreview: 1, ...msg }, '*');
  const text = (v: unknown): string => {
    try { return v instanceof Error ? `${v.name}: ${v.message}` : typeof v === 'string' ? v : JSON.stringify(v) ?? String(v); } catch { return String(v); }
  };
  let told = 0;
  /** What is being pressed, while the page is tried. */
  let pressing = '';
  const problem = (kind: string, what: string, detail?: { ref?: string; notice?: boolean }): void => {
    if (told++ < 50) say({ t: 'problem', kind, text: `${pressing && `After a click on “${pressing}”: `}${what}`.slice(0, 500), ...detail });
  };
  addEventListener('error', (e) => {
    const el = e.target as Element | null;
    if (el && el !== (window as unknown) && el.tagName) {
      const src = (el.getAttribute(el instanceof HTMLLinkElement ? 'href' : 'src') ?? '').trim();
      const ref = src.startsWith(input.site) ? '/' + src.slice(input.site.length) : src;
      if (ref && !/^([a-z][a-z0-9+.-]*:|\/\/)/i.test(ref)) problem('missing', `${el.tagName.toLowerCase()} could not load ${ref.slice(0, 200)}`, ref.length <= 500 ? { ref } : undefined);
    } else {
      // Promise rejections (including response.json()) arrive separately below.
      // A JSON.parse in an XHR handler also reports a line, but in the parser.
      const syntax = e.lineno && e.error instanceof SyntaxError && !/\n\s*at JSON\.parse\b/.test(e.error.stack ?? '');
      problem(syntax ? 'syntax' : 'error', `${text(e.error ?? e.message)}${e.lineno ? ` (line ${e.lineno})` : ''}`);
    }
  }, true);
  addEventListener('unhandledrejection', (e) => problem('error', text(e.reason)));
  const { error } = console;
  console.error = (...args: unknown[]) => { problem('console', args.map(text).join(' ')); error.apply(console, args); };
  /** Hosts that the page was kept from. */
  const kept = new Set<string>();
  document.addEventListener('securitypolicyviolation', (e) => {
    try {
      const url = new URL(e.blockedURI);
      if (url.protocol === 'https:' || url.protocol === 'http:' || url.protocol === 'wss:') { kept.add(url.host); say({ t: 'blocked', host: url.host }); }
    } catch { /* 'inline', 'eval': not an address */ }
  });

  // What a page without an address of its own may not have. Asking for it would stop the script that does, though
  // most ask whether it is there, or go on without it.
  try { delete (Navigator.prototype as unknown as { serviceWorker?: unknown }).serviceWorker; } catch { /* it stays as it is */ }
  for (const [name, what] of [['indexedDB', 'database (IndexedDB)'], ['caches', 'cache storage']] as const) {
    let told = false;
    const get = (): undefined => { if (!told) { told = true; problem('server', `The preview has no ${what} for the page. In a browser this works.`); } };
    try { Object.defineProperty(window, name, { get, configurable: true }); } catch { /* it stays as it is */ }
  }
  // No window comes up from within the preview. Nobody has said yes then, so the answer is no, and that is told once for each.
  for (const [name, answer] of [['confirm', false], ['prompt', null], ['alert', undefined]] as const) {
    let told = false;
    const ask = (what: unknown): unknown => {
      if (!told) {
        told = true;
        // alert returns undefined in a browser too. Its absence cannot explain a later script fault.
        problem('server', `The preview cannot show ${name}(${text(what ?? '').slice(0, 100)})${answer === undefined ? '' : ', so it was answered with no'}. In a browser this works.`, { notice: name === 'alert' });
      }
      return answer;
    };
    try { Object.defineProperty(window, name, { value: ask, configurable: true, writable: true }); } catch { /* it stays as it is, and shows nothing either */ }
  }

  // No rule of a page keeps WebRTC in, so the page does not get it. A frame of its own would bring it a new
  // one, so it gets none: all text that becomes a part of the page goes through this one gate (frame.ts has the
  // rule that makes it so), which takes the frames out. Nobody can put another gate in its place.
  for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'XSLTProcessor']) { try { Object.defineProperty(window, name, { value: undefined }); } catch { /* not in this browser */ } }
  const gates = (window as unknown as { trustedTypes?: { createPolicy(name: string, rules: object): void } }).trustedTypes;
  // The page's scripts can exchange every method there is, also those of texts and patterns. So the gate calls
  // none: it looks at one character after the other, and only at those that are there.
  const small = Object.create(null) as Record<string, string>;
  for (let c = 65; c <= 90; c++) small[String.fromCharCode(c)] = String.fromCharCode(c + 32);
  const FRAME_TAGS = ['iframe', 'frame', 'frameset', 'object', 'embed', 'portal', 'fencedframe'];
  const NONE = null;
  /** Whether `word` stands in `all` at `at`, in small letters or large ones. */
  const stands = (all: string, at: number, word: string): boolean => {
    if (at + word.length > all.length) return false;
    for (let k = 0; k < word.length; k++) if ((small[all[at + k]!] ?? all[at + k]) !== word[k]) return false;
    return true;
  };
  const holds = (all: string, word: string): boolean => {
    for (let k = 0; k < all.length; k++) if (stands(all, k, word)) return true;
    return false;
  };
  /** The text with each frame made an element that does nothing, and without entities, which could spell one. */
  const frameless = (html: string): string => {
    let out = '';
    for (let k = 0; k < html.length; k++) {
      if (html[k] !== '<') { out += html[k]; continue; }
      if (stands(html, k, '<!entity')) { out += '<!--'; k += 7; continue; }
      const slash = k + 1 < html.length && html[k + 1] === '/' ? '/' : '';
      let name = k + 1 + slash.length; // Without the prefix that a name in XML may have.
      let end = name;
      for (; end < html.length; end++) {
        const c = html[end]!;
        if (c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f' || c === '/' || c === '>' || c === '<') break;
        if (c === ':') name = end + 1;
      }
      let frame = false;
      for (let n = 0; n < FRAME_TAGS.length; n++) if (FRAME_TAGS[n]!.length === end - name && stands(html, name, FRAME_TAGS[n]!)) frame = true;
      if (frame) { out += `<${slash}x-frame`; k = end - 1; } else out += '<';
    }
    return out;
  };
  gates?.createPolicy('default', {
    // Of `srcdoc` nothing is left.
    createHTML: (html: string, _type: string, sink: string) => (holds(sink, 'srcdoc') ? '' : frameless(html)),
    createScriptURL: (url: string) => url,
    // An address that is a script would run in whatever frame it is given to. In a link it is run below.
    createScript: (code: string, _type: string, sink: string) => (holds(sink, 'location') ? NONE : code),
  });
  // Libraries that have gates of their own take plain text where they find none, and it comes through this one.
  try { Object.defineProperty(window, 'trustedTypes', { value: undefined }); } catch { /* as it is */ }

  // The page has no address that could change but for the part behind the #. A script that sets another one, as many
  // apps do for each of their views, goes on with its state, and the address stays.
  const here = location.href.split('#')[0]!;
  for (const name of ['pushState', 'replaceState'] as const) {
    const own = History.prototype[name];
    History.prototype[name] = function (this: History, state: unknown, unused: string, url?: string | URL | null): void {
      const at = url === undefined || url === null ? -1 : String(url).indexOf('#');
      if (at < 0) own.call(this, state, unused); else own.call(this, state, unused, here + String(url).slice(at));
    };
  }

  // A frame of its own has no storage, and a page that asks for it would stop there.
  // What it keeps is told to the app, which gives it to the site's next page.
  const before = input.kept && typeof input.kept === 'object' ? input.kept : null;
  const keeps = { local: new Map(Object.entries(before?.local ?? {})), session: new Map(Object.entries(before?.session ?? {})), cookies: new Map(Object.entries(before?.cookies ?? {})) };
  let telling = false;
  const changed = (): void => {
    if (telling) return;
    telling = true;
    queueMicrotask(() => { telling = false; say({ t: 'kept', local: Object.fromEntries(keeps.local), session: Object.fromEntries(keeps.session), cookies: Object.fromEntries(keeps.cookies) }); });
  };
  const storage = (all: Map<string, string>): Storage => {
    const put = (k: string, v: string): void => { all.set(String(k), String(v)); changed(); };
    const drop = (k: string): void => { if (all.delete(String(k))) changed(); };
    const api = {
      getItem: (k: string) => all.get(String(k)) ?? null, setItem: put, removeItem: drop,
      clear: () => { all.clear(); changed(); }, key: (i: number) => [...all.keys()][i] ?? null,
    };
    return new Proxy(api, {
      get: (t, k) => (k === 'length' ? all.size : k in t ? t[k as keyof typeof api] : all.get(String(k))),
      has: (t, k) => k === 'length' || k in t || (typeof k === 'string' && all.has(k)),
      set: (_, k, v) => { put(String(k), v as string); return true; },
      deleteProperty: (_, k) => { drop(String(k)); return true; },
      ownKeys: () => [...all.keys()],
      getOwnPropertyDescriptor: (_, k) => (all.has(String(k)) ? { configurable: true, enumerable: true, value: all.get(String(k)) } : undefined),
    }) as unknown as Storage;
  };
  for (const [name, all] of [['localStorage', keeps.local], ['sessionStorage', keeps.session]] as const) Object.defineProperty(window, name, { value: storage(all), configurable: true });
  const { cookies } = keeps;
  Object.defineProperty(document, 'cookie', {
    get: () => [...cookies].map(([name, value]) => (name ? `${name}=${value}` : value)).join('; '),
    set: (all: unknown) => {
      const [first = '', ...how] = String(all).split(';');
      const at = first.indexOf('=');
      const name = at < 0 ? '' : first.slice(0, at).trim();
      const said = new Map(how.map((h) => { const eq = h.indexOf('='); return [h.slice(0, eq < 0 ? undefined : eq).trim().toLowerCase(), eq < 0 ? '' : h.slice(eq + 1).trim()] as const; }));
      const age = said.get('max-age');
      const until = said.get('expires');
      const over = age !== undefined && /^-?\d+$/.test(age) ? Number(age) <= 0 : until !== undefined && Date.parse(until) <= Date.now();
      if (over) cookies.delete(name); else cookies.set(name, first.slice(at + 1).trim());
      changed();
    },
    configurable: true,
  });

  // The site's own files, by the path a script gives.
  const root = input.entry.split('/').slice(0, -1);
  const has = (all: object, path: string): boolean => Object.prototype.hasOwnProperty.call(all, path);
  /** The page of a folder. */
  const pagesOf = (path: string): string[] => ['index.html', 'index.htm'].map((name) => (path ? `${path}/${name}` : name));
  const known = (path: string): boolean => has(input.assets, path) || has(input.data, path) || input.pages.includes(path) || pagesOf(path).some((one) => input.pages.includes(one));
  const pathOf = (ref: string, directory = root): string | null => {
    // An address made from the page's own, as `new URL('data.json', document.baseURI)`: its path is the file's.
    if (ref.startsWith(input.site)) { try { return decodeURIComponent(new URL(ref).pathname).split('/').filter(Boolean).join('/'); } catch { return null; } }
    const bare = ref.split(/[?#]/)[0]!;
    if (!bare || /^([a-z][a-z0-9+.-]*:|\/\/)/i.test(bare)) return null;
    let name = bare;
    try { name = decodeURIComponent(bare); } catch { /* as it is */ }
    const from = (folder: readonly string[]): string => {
      const out = [...folder];
      for (const part of name.split('/')) { if (part === '..') out.pop(); else if (part && part !== '.') out.push(part); }
      return out.join('/');
    };
    if (!name.startsWith('/')) return from(directory);
    // From the site's root: where all files begin, or a folder above the page that has it (as bundle.ts finds it).
    for (let n = 0; n <= root.length; n++) if (known(from(n ? root.slice(0, root.length - n + 1) : []))) return from(n ? root.slice(0, root.length - n + 1) : []);
    return from([]);
  };
  /** The modules of the page, by the names they have in its map. */
  let listed: Record<string, string> | undefined;
  const names = (): Record<string, string> => {
    const map = listed ? null : document.querySelector('script[type="importmap"]');
    if (map) listed = (JSON.parse(map.textContent ?? '{}') as { imports?: Record<string, string> }).imports ?? {};
    return listed ?? {};
  };
  const kinds: Record<string, string> = { json: 'application/json', geojson: 'application/geo+json', csv: 'text/csv', tsv: 'text/tab-separated-values', xml: 'application/xml', svg: 'image/svg+xml', html: 'text/html', htm: 'text/html', md: 'text/markdown' };
  /** What the page came with is only there, on its element. A script can ask for it by the address that this says, also once the element shows another. */
  const came = new Map<string, string>();
  const carry = (el: Element): void => {
    const path = getAttribute.call(el, input.mark);
    const url = getAttribute.call(el, el.localName === 'link' ? 'href' : 'src');
    if (path !== null && url?.startsWith('data:')) came.set(path, url);
  };
  document.addEventListener('DOMContentLoaded', () => { document.querySelectorAll(`[${input.mark}]`).forEach(carry); });
  /** Nor is a module anywhere else than in the map: it may start itself again as a worker. */
  const carried = (path: string): string | undefined => {
    if (!came.has(path)) document.querySelectorAll(`[${input.mark}]`).forEach(carry);
    return came.get(path) ?? names()[`cascade-site/${path.replace(/[%?#]/g, encodeURIComponent)}`];
  };
  /** A file of the site with what it is: pictures and sounds as their bytes, for `fetch(…).then((r) => r.blob())`. */
  const fileOf = (path: string): { type: string; bytes: Uint8Array<ArrayBuffer> } | undefined => {
    const data = has(input.assets, path) || has(input.data, path) ? input.assets[path] : carried(path);
    const whole = data === undefined ? null : /^data:([^;,]+);base64,([^#]*)/.exec(data);
    if (whole) return { type: whole[1]!, bytes: Uint8Array.from(atob(whole[2]!), (c) => c.charCodeAt(0)) };
    return has(input.data, path) ? { type: kinds[/\.([a-z]+)$/i.exec(path)?.[1]?.toLowerCase() ?? ''] ?? 'text/plain', bytes: new TextEncoder().encode(input.data[path]!) } : undefined;
  };
  /** Where a file of the site says that it comes from: loaders look for others beside that. */
  const addressOf = (path: string, asked: string): string => {
    let search = '';
    try { search = new URL(asked, document.baseURI).search; } catch { /* it has none then */ }
    return input.site + path.split('/').map(encodeURIComponent).join('/') + search;
  };
  /** An answer as a server would have given it, from that address. It also runs in a worker, by itself. */
  const from = (answer: Response, url: string): Response => {
    const { clone } = answer;
    const named = (one: Response): Response => Object.defineProperties(one, { url: { value: url }, type: { value: 'basic' }, clone: { value: () => named(clone.call(one)) } });
    return named(answer);
  };
  const fetched = window.fetch?.bind(window);
  window.fetch = async (what: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const made = typeof what === 'object' && 'url' in what ? what : undefined;
    const asked = made ? made.url : String(what);
    const path = pathOf(asked);
    if (path === null && fetched) return fetched(what, init);
    // It may be given up in the same breath.
    await undefined;
    (init?.signal ?? made?.signal)?.throwIfAborted();
    const file = path === null ? undefined : fileOf(path);
    if (!file) problem('server', `fetch(${text(what)}): there is no such file, and no server in a preview`);
    const only = /^head$/i.test(init?.method ?? made?.method ?? '');
    return from(new Response(only ? null : file?.bytes ?? '', file ? { status: 200, statusText: 'OK', headers: { 'content-type': file.type, 'content-length': String(file.bytes.length) } } : { status: 404, statusText: 'Not Found' }), addressOf(path ?? '', asked));
  };
  // The older way to ask, which many games and libraries take.
  const ask = window.XMLHttpRequest?.prototype;
  if (ask) {
    const { open, send, abort, setRequestHeader, getResponseHeader, getAllResponseHeaders } = ask;
    const own = new WeakMap<XMLHttpRequest, { path: string; url: string; only: boolean; now: boolean; type: string; size: number }>();
    const shown = ['readyState', 'status', 'statusText', 'response', 'responseText', 'responseURL'];
    const show = (x: XMLHttpRequest, all: Record<string, unknown>): void => { for (const [name, value] of Object.entries(all)) Object.defineProperty(x, name, { value, configurable: true }); };
    const tellOf = (x: XMLHttpRequest, ...names: string[]): void => { const size = (own.get(x)?.type && own.get(x)?.size) || 0; for (const name of names) x.dispatchEvent(name === 'readystatechange' ? new Event(name) : new ProgressEvent(name, { lengthComputable: size > 0, loaded: size, total: size })); };
    ask.open = function (this: XMLHttpRequest, method: string, url: string | URL, later: unknown = true, user?: string | null, password?: string | null): void {
      const path = pathOf(String(url));
      own.delete(this);
      for (const name of shown) Reflect.deleteProperty(this, name);
      if (path === null) { open.call(this, method, url, Boolean(later), user, password); return; }
      own.set(this, { path, url: addressOf(path, String(url)), only: /^head$/i.test(method), now: !later, type: '', size: 0 });
      show(this, { readyState: 1, status: 0, statusText: '', response: '', responseText: '', responseURL: '' });
      tellOf(this, 'readystatechange');
    };
    ask.send = function (this: XMLHttpRequest, body?: XMLHttpRequestBodyInit | null): void {
      const mine = own.get(this);
      if (!mine) { send.call(this, body); return; }
      const answer = (): void => {
        if (own.get(this) !== mine) return; // given up, or used for another
        const file = fileOf(mine.path);
        if (!file) problem('server', `XMLHttpRequest(${mine.path}): there is no such file, and no server in a preview`);
        const bytes = (!mine.only && file?.bytes) || new Uint8Array();
        const words = new TextDecoder().decode(bytes);
        const kind = this.responseType;
        let response: unknown = words;
        if (kind === 'arraybuffer') response = bytes.buffer;
        if (kind === 'blob') response = new Blob([bytes], { type: file?.type ?? '' });
        if (kind === 'json') { try { response = JSON.parse(words); } catch { response = null; } }
        mine.type = file?.type ?? '';
        mine.size = file?.bytes.length ?? 0;
        show(this, { readyState: 4, status: file ? 200 : 404, statusText: file ? 'OK' : 'Not Found', response, responseText: words, responseURL: mine.url });
        tellOf(this, 'readystatechange', ...(mine.now ? [] : ['progress']), 'load', 'loadend');
      };
      if (mine.now) answer(); else { tellOf(this, 'loadstart'); setTimeout(answer, 0); }
    };
    ask.abort = function (this: XMLHttpRequest): void { if (own.delete(this)) { show(this, { readyState: 0 }); tellOf(this, 'abort', 'loadend'); } else abort.call(this); };
    ask.setRequestHeader = function (this: XMLHttpRequest, name: string, value: string): void { if (!own.has(this)) setRequestHeader.call(this, name, value); };
    ask.getResponseHeader = function (this: XMLHttpRequest, name: string): string | null { const mine = own.get(this); return mine ? (mine.type ? ({ 'content-type': mine.type, 'content-length': String(mine.size) } as Record<string, string>)[name.toLowerCase()] ?? null : null) : getResponseHeader.call(this, name); };
    ask.getAllResponseHeaders = function (this: XMLHttpRequest): string { const mine = own.get(this); return mine ? (mine.type ? `content-length: ${mine.size}\r\ncontent-type: ${mine.type}\r\n` : '') : getAllResponseHeaders.call(this); };
    // It would make a document of a text without the gate above.
    const taken = Object.getOwnPropertyDescriptor(ask, 'responseType');
    if (taken?.set && taken.get) Object.defineProperty(ask, 'responseType', { get: taken.get, set(this: XMLHttpRequest, kind: unknown) { const name = `${kind}`; if (name !== 'document') taken.set!.call(this, name); }, configurable: false });
    Object.defineProperty(ask, 'responseXML', { value: null, configurable: false });
  }
  /** An address of a file of the site as what the file is. Any other stays. */
  const asset = (ref: string, directory = root): string => {
    const path = pathOf(ref, directory);
    const part = ref.indexOf('#'); // `icons.svg#check`
    const url = path === null ? undefined : has(input.assets, path) ? input.assets[path]! : carried(path);
    return url === undefined ? ref : url + (part < 0 ? '' : ref.slice(part));
  };
  /** All addresses of a `srcset`: each runs to the next space, commas in it included, but not those at its end. */
  const assetsIn = (srcset: string): string => {
    const out: string[] = [];
    let rest = srcset;
    for (;;) {
      rest = rest.replace(/^[\s,]+/, '');
      const word = /^\S+/.exec(rest)?.[0];
      if (!word) return out.join(', ');
      rest = rest.slice(word.length);
      const ref = word.replace(/,+$/, '');
      const size = ref === word ? /^[^,]*/.exec(rest)![0] : '';
      rest = rest.slice(size.length);
      out.push(`${asset(ref)} ${size.trim()}`.trim());
    }
  };
  // At once where a script sets it: a picture for a canvas, or a sound, is never put into the page.
  const { getAttribute, setAttribute, setAttributeNS } = Element.prototype;
  const takers: Array<[new () => Element, string]> = [
    [window.HTMLImageElement, 'src'], [window.HTMLImageElement, 'srcset'], [window.HTMLSourceElement, 'src'], [window.HTMLSourceElement, 'srcset'],
    [window.HTMLScriptElement, 'src'], [window.HTMLMediaElement, 'src'], [window.HTMLVideoElement, 'poster'], [window.HTMLTrackElement, 'src'], [window.HTMLInputElement, 'src'], [window.HTMLLinkElement, 'href'],
    [window.SVGImageElement, 'href'], [window.SVGImageElement, 'xlink:href'], [window.SVGUseElement, 'href'], [window.SVGUseElement, 'xlink:href'],
  ];
  const takes = (el: Element, name: string): boolean => takers.some(([kind, one]) => one === name && el instanceof kind);
  /** A drawing out of a file, `icons.svg#cart`, as it is in the page: no browser takes one from data. */
  const drawingOf = (value: string): string => {
    const at = value.indexOf('#');
    const path = at > 0 ? pathOf(value) : null;
    const front = path === null ? undefined : input.drawings[path];
    return front && at + 1 < value.length ? `#${front}${value.slice(at + 1)}` : value;
  };
  /** What an element was given last, by name: two files may be the same, and one address would not tell which it is. */
  const lastOf = new WeakMap<Element, Map<string, { url: string; path: string; ref: string }>>();
  const given = (el: Element, name: string, value: string): string => {
    if (el instanceof SVGUseElement) return drawingOf(value);
    if (name === 'srcset') return assetsIn(value);
    let url = asset(value);
    // The same data once more would not be loaded again, as a file is, and nobody would hear that it was.
    if (url !== value && el instanceof HTMLLinkElement && getAttribute.call(el, name) === url) url += '#';
    if (url !== value) lastOf.set(el, (lastOf.get(el) ?? new Map<string, { url: string; path: string; ref: string }>()).set(name, { url, path: pathOf(value)!, ref: value }));
    return url;
  };
  /** The file that an address was made of: a script that asks which picture is there is told by name (`img.src.includes('off.png')`). */
  const files = new Map(Object.entries(input.assets).map(([path, url]) => [url, path]));
  const fileIn = (value: string): string | undefined => (value.startsWith('data:') ? files.get(value.split('#')[0]!) : undefined);
  /** The file an element has there. What the page came with is named on the element itself. */
  const fileOn = (el: Element, name: string, value: string): string | undefined => {
    if (!value.startsWith('data:')) return undefined;
    const last = lastOf.get(el)?.get(name);
    return last?.url === value ? last.path : (name === 'src' || name === 'href' ? getAttribute.call(el, input.mark) : null) ?? fileIn(value);
  };
  /** How that was written: `widget.js?theme=dark`. Null: as its path. */
  const writtenOn = (el: Element, name: string, value: string): string | null => {
    const last = lastOf.get(el)?.get(name);
    return last?.url === value ? last.ref : name === 'src' || name === 'href' ? getAttribute.call(el, `${input.mark}-as`) : null;
  };
  const forget = (el: Element, name: string): void => { if ((name === 'src' || name === 'href') && el.hasAttribute(input.mark)) { carry(el); el.removeAttribute(input.mark); el.removeAttribute(`${input.mark}-as`); } };
  for (const [{ prototype }, name] of takers) {
    const own = Object.getOwnPropertyDescriptor(prototype, name);
    if (!own?.set || !own.get) continue;
    Object.defineProperty(prototype, name, {
      ...own,
      get(this: Element) {
        const value = String(own.get!.call(this));
        const path = fileOn(this, name, value);
        if (path === undefined) return value;
        const suffix = /[?#].*$/s.exec(writtenOn(this, name, value) ?? '')?.[0] ?? '';
        return new URL(input.site + path.split('/').map(encodeURIComponent).join('/') + suffix).href;
      },
      set(this: Element, value: unknown) { forget(this, name); own.set!.call(this, given(this, name, String(value))); },
    });
  }
  Element.prototype.setAttribute = function (this: Element, name: string, value: string): void {
    const small = String(name).toLowerCase();
    if (takes(this, small)) forget(this, small);
    setAttribute.call(this, name, takes(this, small) ? given(this, small, String(value)) : value);
  };
  Element.prototype.setAttributeNS = function (this: Element, space: string | null, name: string, value: string): void {
    const small = String(name).toLowerCase();
    if (takes(this, small)) forget(this, small);
    setAttributeNS.call(this, space, name, takes(this, small) ? given(this, small, String(value)) : value);
  };
  Element.prototype.getAttribute = function (this: Element, name: string): string | null {
    const value = getAttribute.call(this, name);
    const small = String(name).toLowerCase();
    const path = value === null || !takes(this, small) ? undefined : fileOn(this, small, value);
    const from = root.length ? `${root.join('/')}/` : '';
    const called = (file: string): string => (file.startsWith(from) ? file.slice(from.length) : `/${file}`);
    const drawn = value !== null && this instanceof SVGUseElement ? /^#(cascade-\d+-)(.*)$/s.exec(value) : null;
    const file = drawn && Object.keys(input.drawings).find((one) => input.drawings[one] === drawn[1]);
    if (file) return `${called(file)}#${drawn[2]!}`;
    return path === undefined ? value : writtenOn(this, small, value!) ?? called(path);
  };
  // The parser starts a written script before the observer can change its address.
  // Ask an inert template which opening tags are real (not comments or text), and
  // replace only those. The surrounding markup can be part of a longer write.
  const written = (html: string): string => {
    if (!/<script[\s/]/i.test(html)) return html;
    const mark = `${input.mark}-write`;
    const start = /<script(?=[\s/])(?:[^<>"']|"[^"]*"|'[^']*')*>/gi;
    const template = document.createElement('template');
    template.innerHTML = html.replace(start, (tag, at: number) => `<script ${mark}="${at}"${tag.slice(7)}`);
    const changed = new Map<number, string>();
    for (const el of template.content.querySelectorAll(`script[${mark}][src]`)) {
      const ref = getAttribute.call(el, 'src')!;
      const url = asset(ref);
      if (url === ref) continue;
      const at = Number(getAttribute.call(el, mark));
      el.removeAttribute(mark);
      setAttribute.call(el, 'src', url);
      setAttribute.call(el, input.mark, pathOf(ref)!);
      setAttribute.call(el, `${input.mark}-as`, ref);
      el.textContent = '';
      changed.set(at, el.outerHTML.slice(0, -'</script>'.length));
    }
    return html.replace(start, (tag, at: number) => changed.get(at) ?? tag);
  };
  for (const name of ['write', 'writeln'] as const) {
    const write = Document.prototype[name];
    Document.prototype[name] = function (this: Document, ...parts: string[]): void {
      if (this !== document) return write.apply(this, parts);
      // The native write still passes the full result through the Trusted Types gate.
      write.call(this, written(parts.map(String).join('')));
    };
  }
  // Only change the URL literals inserted by the bundler. The same string
  // written by the page can mean something else entirely.
  function insertURL(source: string, base: string, positions: readonly number[] | undefined, replacement: string): string {
    if (!positions?.length) return source;
    const was = JSON.stringify(base);
    let text = '';
    let at = 0;
    for (const pos of positions) {
      if (!source.startsWith(was, pos)) return source;
      text += source.slice(at, pos) + replacement;
      at = pos + was.length;
    }
    return text + source.slice(at);
  }

  // import(name) can choose a new query at run time. Prefer the import map so a
  // static and a dynamic import of the same address share one module instance.
  const moduleAt = (url: string): string => {
    if (!url.startsWith(input.site) || !/[?#]/.test(url) || has(names(), url)) return url;
    const base = url.split(/[?#]/)[0]!;
    // Replace the base module's identity with this complete URL.
    let data = names()[base]?.split('#')[0];
    if (!data?.startsWith('data:')) return url;
    const positions = input.meta[base];
    if (positions?.length && data.startsWith('data:text/javascript;base64,')) {
      const source = new TextDecoder().decode(Uint8Array.from(atob(data.split(',')[1]!), (c) => c.charCodeAt(0)));
      data = dataOf(new TextEncoder().encode(insertURL(source, base, positions, JSON.stringify(url))), 'text/javascript');
    }
    return data + '#' + encodeURIComponent(url);
  };
  const resolveName = (ref: unknown, base: string, maps: HarnessInput['names'], strict: boolean): string => {
    const name = String(ref);
    const address = /^(\.{0,2}\/|[a-z][a-z0-9+.-]*:)/i.test(name);
    const url = address ? new URL(name, base).href : name;
    // The page's own map first, the narrowest of its parts before the others.
    for (const [where, map] of maps) {
      if (where && where !== base && !(where.endsWith('/') && base.startsWith(where))) continue;
      const begin = has(map, url) ? url : Object.keys(map).filter((one) => one.endsWith('/') && url.startsWith(one)).sort((a, b) => b.length - a.length)[0];
      if (begin !== undefined) return map[begin]! + url.slice(begin.length);
    }
    if (strict && !address) throw new TypeError(`Cannot resolve module specifier '${name}'`);
    return url;
  };
  Object.defineProperty(window, 'cascadeImport', { value: (ref: unknown, base: string) => moduleAt(resolveName(ref, base, input.names, false)) });
  Object.defineProperty(window, 'cascadeResolve', { value: (base: string) => (ref: unknown) => resolveName(ref, base, input.resolutions, true) });
  // A worker is a script of its own, without the page's import map and without all that is done here. So its
  // modules get addresses of their own, and it is told where the site's files are, for importScripts and fetch.
  const Worker_ = window.Worker;
  if (Worker_) {
    const address = (bytes: BlobPart, type: string): string => URL.createObjectURL(new Blob([bytes], { type }));
    const siteUrl = (path: string): string => new URL(path.split('/').map((p) => p.replace(/[%?#]/g, encodeURIComponent)).join('/'), input.site).href;
    // Link a worker's static imports, computed imports and runtime URL variants
    // against one registry. In a circle the order depends on the entry module.
    type Registry = { urls: Map<string, string>; entries: Record<string, string>; files?: Record<string, string>; nested?: boolean; owned: string[]; users: number };
    const registry = (): Registry => ({ urls: new Map(), entries: {}, owned: [], users: 0 });
    const cyclic = Object.keys(input.circles).length > 0;
    let shared: Registry | undefined;
    // Only scripts need linking. Keep one copy of each immutable file for the page.
    const resources = new Map<string, string>();
    const resource = (name: string, bytes: BlobPart, type: string): string => {
      const url = resources.get(name) ?? address(bytes, type);
      resources.set(name, url);
      return url;
    };
    const script = (owned: string[], bytes: BlobPart): string => {
      const url = address(bytes, 'text/javascript');
      owned.push(url);
      return url;
    };
    /** Whether a worker may start others. Those may be modules of the page. */
    let nests = false;
    const variants = (graph: Registry, bases: string[]): void => {
      const { entries } = graph;
      const map = names();
      // New queries and fragments chosen inside a worker need distinct module
      // identities. The fragment of this blob carries the requested site URL.
      for (const base of bases) {
        if (/[?#]/.test(base) || entries[base]) continue;
        const path = pathOf(base);
        if (!path) continue;
        const name = `cascade-site/${path.replace(/[%?#]/g, encodeURIComponent)}`;
        if (!input.meta[base] && !input.circles[name]) continue;
        const file = fileOf(path);
        if (!file || file.type !== 'text/javascript') continue;
        const source = insertURL(new TextDecoder().decode(file.bytes), base, input.meta[base], 'globalThis.decodeURIComponent(import.meta.url.split("#")[1])');
        entries[base] = script(graph.owned, linked(source, map, graph, []));
      }
    };
    const allFiles = (graph: Registry): Record<string, string> => {
      if (graph.files && graph.nested === nests) return graph.files;
      graph.nested = nests;
      const { urls } = graph;
      const map = names();
      const files = Object.fromEntries([...Object.keys(input.assets), ...Object.keys(input.data)].map((path) => {
        const name = `cascade-site/${path.replace(/[%?#]/g, encodeURIComponent)}`;
        // Consult the cache before decoding a potentially large asset.
        let url = urls.get(name) ?? resources.get(name);
        if (!url) {
          const file = fileOf(path)!;
          if (file.type !== 'text/javascript') url = resource(name, file.bytes, file.type);
          else {
            const text = new TextDecoder().decode(file.bytes);
            const bytes = text.includes('"cascade-site/') ? linked(inRound(name, [name]) ?? text, map, graph, [name]) : file.bytes;
            urls.set(name, url = script(graph.owned, bytes));
          }
        }
        return [siteUrl(path), url];
      }));
      // Its modules can be read as files, and where a name is made while it runs, imported from there as well.
      for (const name of Object.keys(map)) {
        if (!name.startsWith('cascade-site/')) continue;
        const path = name.slice('cascade-site/'.length);
        const key = new URL(input.site + path).href;
        if (key in files) continue;
        if (input.loose || nests) files[key] = JSON.parse(linked(JSON.stringify(name), map, graph, [])) as string;
        else {
          const file = fileOf(path);
          if (file) files[key] = file.type === 'text/javascript' ? script(graph.owned, file.bytes) : resource(name, file.bytes, file.type);
        }
      }
      if (input.loose || nests) variants(graph, Object.keys(files));
      graph.files = files;
      return files;
    };
    // Preparing a worker and its nested entry points can visit the same cycle
    // several times. Report each limitation once without hiding script errors.
    const warned = new Set<string>();
    const workerLimit = (message: string): void => {
      if (warned.has(message)) return;
      warned.add(message);
      problem('server', message);
    };
    let unable = false;
    /** One of a circle, with what it imports as that has to be from here (circle.ts Load). */
    const inRound = (name: string, within: readonly string[]): string | undefined => {
      const it = input.circles[name];
      const own = (one: string): string => one.replace(/^cascade-site\//, '');
      if (it?.early.length) workerLimit(`Modules of a worker import each other in a circle (${own(name)}). In the preview ${it.early.map(own).join(', ')} may start earlier than in a browser, and miss what others do first.`);
      return it && it.before + it.loads.map((one) => (within.includes(one.name) ? one.still : one.load)).join('') + it.code;
    };
    /** The code with an address for each module it names. `within` are those it is in the middle of. */
    const linked = (code: string, map: Record<string, string>, graph: Registry, within: readonly string[]): string => {
      if (/\bWorker\b/.test(code)) nests = true;
      return code.replace(/"cascade-site\/(?:[^"\\\n]|\\.)*"/g, (quoted) => {
      const name = JSON.parse(quoted) as string;
      const from = /^data:([^;,]+);base64,([^#]*)/.exec(map[name] ?? '');
      if (!from) return quoted;
      const circle = input.circles[name];
      // An address is only there once its text is. Where a circle closes, something stands in for the module (circle.ts).
      const key = within.includes(name) ? `stand-in ${name}` : name;
      let url = graph.urls.get(key) ?? resources.get(key);
      if (!url) {
        if (key !== name) {
          if (!circle) {
            // It could not be read, or there is too much of it.
            unable = true;
            workerLimit(`The preview cannot run a worker whose modules import each other in a circle (${name.replace(/^cascade-site\//, '')}). In a browser this works.`);
            return quoted;
          }
          url = script(graph.owned, circle.standIn);
          // That is the preview's shortcoming and no fault of the page.
          if (circle.changing.length) workerLimit(`${name.replace(/^cascade-site\//, '')} and other modules of a worker import each other in a circle, and it changes ${circle.changing.join(', ')} later. In the preview the others may see an old value. In a browser this works.`);
        } else {
          const text = inRound(name, [...within, name]) ?? new TextDecoder().decode(Uint8Array.from(atob(from[2]!), (c) => c.charCodeAt(0)));
          url = from[1] === 'text/javascript' ? script(graph.owned, linked(text, map, graph, [...within, name])) : resource(name, text, from[1]!);
        }
        graph.urls.set(key, url);
      }
      return JSON.stringify(url);
      });
    };
    type Addresses = { files: Record<string, string>; entries: Record<string, string> };
    // For a nested worker starting with a new query or fragment, link the
    // variant before its unsuffixed source. A cycle may run both of them.
    let nestedVariants: Registry | undefined;
    const about = (self: { close(): void; postMessage(data: unknown): void; importScripts?: (...urls: string[]) => void; fetch?: typeof fetch; Request?: typeof Request; XMLHttpRequest?: typeof XMLHttpRequest; Worker?: typeof Worker }, own: string, site: string, named: typeof from, parts: { about: string; start: string; from: string; main: Addresses; variants?: Addresses }, entry?: string, variant = false, closing?: string): void => {
      // A dedicated worker has no close event on its parent. Only the root
      // signals it is done. Its children may stop independently.
      if (closing) {
        const close = self.close.bind(self);
        const post = self.postMessage.bind(self);
        post(closing + '.ready');
        self.close = () => { if (closing) { post(closing); closing = undefined; } close(); };
      }
      const graph = variant && parts.variants ? parts.variants : parts.main;
      const all = graph.files;
      const whole = (url: string): string => { try { return new URL(url, own).href; } catch { return url; } };
      const to = (url: string): string => all[whole(url)] ?? all[whole(url).split(/[?#]/)[0]!] ?? whole(url);
      const moduleAt = (url: string, { files, entries } = graph): string => {
        if (files[url]) return files[url]!;
        const base = url.split(/[?#]/)[0]!;
        const blob = entries[base] ?? files[base];
        return blob ? blob + '#' + encodeURIComponent(url) : url;
      };
      // A worker has its own module URLs, without the document's import maps.
      Object.defineProperty(self, 'cascadeResolve', { value: (base: string) => (ref: unknown) => {
        const name = String(ref);
        if (!/^(\.{0,2}\/|[a-z][a-z0-9+.-]*:)/i.test(name)) throw new TypeError(`Cannot resolve module specifier '${name}'`);
        return new URL(name, base).href;
      } });
      // It takes over the page's rules, and has no document that a frame could come into.
      const as = (x: string): string => x;
      (self as unknown as { trustedTypes?: { createPolicy(name: string, rules: object): void } }).trustedTypes?.createPolicy('default', { createScriptURL: as, createScript: as, createHTML: as });
      (self as unknown as { cascadeImport: (ref: unknown, base: string) => string }).cascadeImport = (ref, base) => {
        const name = String(ref);
        if (!/^(\.{0,2}\/|[a-z][a-z0-9+.-]*:)/i.test(name)) return name;
        const url = new URL(name, base).href;
        // Only this worker imports its own entry blob. Its children have their own module maps.
        return entry && url === own ? entry : moduleAt(url);
      };
      // Where it is, by which many look for what lies beside them.
      try { Object.defineProperty(self, 'location', { value: new URL(own), configurable: true }); } catch { /* this browser does not let that be changed */ }
      const { importScripts, fetch: ask, Request: Asked, XMLHttpRequest: Older, Worker: Inner } = self;
      // One that it starts is told the same, and so on.
      if (Inner) self.Worker = new Proxy(Inner, { construct: (it, [url, how]: [unknown, WorkerOptions?], by) => {
        const real = whole(String(url));
        const module = how?.type === 'module';
        const variant = module && !parts.main.files[real] && !!parts.variants;
        const there = module ? moduleAt(real, variant ? parts.variants : parts.main) : to(real);
        if (there === real) return Reflect.construct(it, [url, how], by) as object;
        const begin = module ? `(${parts.start})(self, import(${JSON.stringify(there)}));` : `importScripts(${JSON.stringify(there)});`;
        const code = `(${parts.about})(self, ${JSON.stringify(real)}, ${JSON.stringify(site)}, ${parts.from}, ${JSON.stringify(parts)}, ${module ? JSON.stringify(there) : 'undefined'}, ${variant});\n${begin}`;
        const bootstrap = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
        try { return Reflect.construct(it, [bootstrap, module ? { ...how, type: 'classic' } : how], by) as object; }
        finally { URL.revokeObjectURL(bootstrap); }
      } });
      if (importScripts) self.importScripts = (...urls) => { importScripts.apply(self, urls.map((url) => to(String(url)))); };
      if (Asked) self.Request = new Proxy(Asked, { construct: (it, [what, ...how]: unknown[], by) => Reflect.construct(it, [Asked.prototype.isPrototypeOf(what as object) ? what : whole(String(what)), ...how], by) as object });
      if (ask) self.fetch = async (what, init) => {
        const made = Asked?.prototype.isPrototypeOf(what as object) ? what as Request : undefined;
        const url = whole(made ? made.url : String(what)).split('#')[0]!;
        const there = to(url);
        const only = /^head$/i.test(init?.method ?? made?.method ?? '');
        if (there === url && !url.startsWith(site)) return ask.call(self as never, made ?? url, init);
        // It may be given up already, or in the same breath.
        const signal = init?.signal ?? made?.signal;
        await undefined;
        signal?.throwIfAborted();
        if (there === url) return named(new Response(only ? null : '', { status: 404, statusText: 'Not Found' }), url);
        const answer = await ask.call(self as never, made && Asked && !only ? new Asked(there, made) : there, only ? (signal ? { signal } : undefined) : init);
        return named(only ? new Response(null, answer) : answer, url);
      };
      if (Older) {
        const { prototype } = Older;
        const { open } = prototype;
        prototype.open = function (this: XMLHttpRequest, method: string, url: string | URL, ...how: unknown[]) {
          const real = whole(String(url)).split('#')[0]!;
          const there = to(real);
          const gone = there === real && real.startsWith(site);
          const only = /^head$/i.test(method) && there !== real;
          for (const name of ['responseURL', 'status', 'statusText', 'response', 'responseText']) Reflect.deleteProperty(this, name);
          // What stands for a file can only be read as a whole, and nothing stands for one that is not there.
          (open as (...all: unknown[]) => void).call(this, only || gone ? 'GET' : method, gone ? 'data:text/plain,' : there, ...how);
          const say = (name: string, as: (was: unknown) => unknown): void => { const own = Object.getOwnPropertyDescriptor(prototype, name)?.get; if (own) Object.defineProperty(this, name, { get: () => as(own.call(this)), configurable: true }); };
          if (there !== real || gone) say('responseURL', (was) => was && real);
          if (gone) { say('status', (was) => was && 404); say('statusText', (was) => was && 'Not Found'); }
          if (only) { say('responseText', () => ''); say('response', (was) => (typeof was === 'string' ? '' : was instanceof ArrayBuffer ? new ArrayBuffer(0) : was instanceof Blob ? new Blob([], { type: was.type }) : null)); }
        } as typeof open;
      }
    };
    /** What the page says to a module that is not there yet, is said to it once it is. */
    const start = (self: EventTarget, there: Promise<unknown>): void => {
      const early: MessageEvent[] = [];
      const keep = (e: Event): void => { early.push(e as MessageEvent); e.stopImmediatePropagation(); };
      self.addEventListener('message', keep);
      there.then(() => {
        self.removeEventListener('message', keep);
        for (const e of early) self.dispatchEvent(new MessageEvent('message', { data: e.data as unknown, ports: [...e.ports] }));
      }, (e: unknown) => { setTimeout(() => { throw e; }, 0); });
    };
    // The constructor takes the bootstrap immediately. Imported modules can
    // still be needed much later, by this worker or one of its descendants.
    const boot = (code: string, options?: WorkerOptions): Worker => {
      const url = address(code, 'text/javascript');
      try { return new Worker_(url, options); }
      finally { URL.revokeObjectURL(url); }
    };
    const running = new WeakMap<Worker, () => void>();
    const finish = (worker: Worker): void => {
      const release = running.get(worker);
      running.delete(worker);
      release?.();
    };
    const terminate = Worker_.prototype.terminate;
    Worker_.prototype.terminate = function (this: Worker): void { terminate.call(this); finish(this); };
    const made = function (url: string | URL, how?: WorkerOptions): Worker {
      const path = pathOf(String(url));
      if (path === null) return new Worker_(url, how);
      const map = names();
      const base = siteUrl(path);
      const own = new URL(base + (/[?#].*$/s.exec(String(url))?.[0] ?? '')).href;
      const suffix = how?.type === 'module' ? own.slice(base.length) : '';
      const name = `cascade-site/${path.replace(/[%?#]/g, encodeURIComponent)}${suffix}`;
      const exact = suffix && /^data:text\/javascript;base64,([^#]*)/.exec(map[name] ?? '');
      const bytes = exact ? Uint8Array.from(atob(exact[1]!), (c) => c.charCodeAt(0)) : fileOf(path)?.bytes;
      if (!bytes) return new Worker_(url, how);
      unable = false;
      const text = new TextDecoder().decode(bytes);
      const entry = suffix && !exact ? insertURL(text, base, input.meta[base], JSON.stringify(own)) : text;
      const source = how?.type === 'module' ? inRound(name, [name]) ?? entry : text;
      const held: Registry[] = [];
      const keep = (graph: Registry): Registry => { held.push(graph); graph.users++; return graph; };
      const owned: string[] = [];
      const release = (): void => {
        for (const graph of held) if (--graph.users === 0) {
          if (graph === shared) shared = undefined;
          if (graph === nestedVariants) nestedVariants = undefined;
          for (const url of graph.owned) URL.revokeObjectURL(url);
        }
        for (const url of owned) URL.revokeObjectURL(url);
      };
      let started = false;
      try {
        const graph = keep(cyclic ? registry() : shared ??= registry());
        const code = linked(source, map, graph, [name]);
        if (unable) return boot('');
        // Browsers start no module worker for a page without an origin. A plain one may load the module.
        const module = how?.type === 'module';
        const blob = module ? graph.urls.get(name) ?? script(suffix && !exact ? owned : graph.owned, code) : undefined;
        if (blob && (!suffix || exact)) graph.urls.set(name, blob);
        const urlOfEntry = JSON.stringify(blob);
        const begin = module ? `(${start})(self, import(${urlOfEntry}));` : code;
        const main = { files: allFiles(graph), entries: graph.entries };
        let nested: Addresses | undefined;
        if (cyclic && nests) {
          const child = keep(nestedVariants ??= registry());
          if (!child.files) variants(child, Object.keys(main.files));
          nested = { files: allFiles(child), entries: child.entries };
        }
        const parts = { about: String(about), start: String(start), from: String(from), main, variants: nested };
        const closing = crypto.getRandomValues(new Uint32Array(4)).join('.');
        const worker = boot(`(${about})(self, ${JSON.stringify(own)}, ${JSON.stringify(input.site)}, ${from}, ${JSON.stringify(parts)}, ${urlOfEntry}, false, ${JSON.stringify(closing)});\n${begin}`, module ? { ...how, type: 'classic' } : how);
        // A script that did not even parse cannot announce its own close.
        // After the bootstrap ran, an error need not stop the worker.
        const failed = (e: ErrorEvent): void => { if (e.isTrusted) finish(worker); };
        worker.addEventListener('error', failed, true);
        worker.addEventListener('message', (e) => {
          if (!e.isTrusted) return;
          if (e.data === closing + '.ready') { e.stopImmediatePropagation(); worker.removeEventListener('error', failed, true); }
          if (e.data === closing) { e.stopImmediatePropagation(); finish(worker); }
        }, true);
        running.set(worker, release);
        started = true;
        return worker;
      } finally {
        if (!started) release();
      }
    };
    made.prototype = Worker_.prototype;
    window.Worker = made as unknown as typeof Worker;
  }
  window.Audio = function (src?: string): HTMLAudioElement {
    const sound = document.createElement('audio');
    if (src !== undefined) sound.src = src;
    return sound;
  } as unknown as typeof Audio;
  // As in bundle.ts, a quoted caption or comment is not a resource. This
  // function runs inside the page and cannot import the bundler's expressions.
  const cssString = /"[^"\\\r\n\f]*(?:\\(?:\r\n|[\s\S])[^"\\\r\n\f]*)*"|'[^'\\\r\n\f]*(?:\\(?:\r\n|[\s\S])[^'\\\r\n\f]*)*'/;
  const cssBare = /(?=[^"'()\s])[^"'()\\\s]*(?:\\(?:[a-f\d]{1,6}(?:\r\n|[ \t\r\n\f])|[^\r\n\f])[^"'()\\\s]*)*/;
  const outside = (pattern: string) => new RegExp(String.raw`${cssString.source}|\/\*[\s\S]*?(?:\*\/|$)|${pattern}`, 'gi');
  const cssSet = outside(String.raw`(image-set\((?:[^()"']|${cssString.source}|\((?:[^()"']|${cssString.source}|\([^()]*\))*\))*\))`);
  const cssChoice = outside(String.raw`([(,]\s*)(${cssString.source})`);
  const cssFile = outside(String.raw`(@import\s+)(${cssString.source})|url\(\s*(${cssString.source}|${cssBare.source})\s*\)`);
  const inStyle = (css: string, sheet?: CSSStyleSheet | null): string => {
    if (!/@import|url\(|image-set\(/i.test(css)) return css;
    // A linked rule keeps the base of its stylesheet. The link, unlike the
    // sheet's data URL, distinguishes identical files in different folders.
    let directory = root;
    const link = sheet?.ownerNode;
    if (link instanceof HTMLLinkElement) {
      const path = fileOn(link, 'href', getAttribute.call(link, 'href') ?? '');
      if (!path) return css; // A remote sheet resolves its own URLs.
      directory = path.split('/').slice(0, -1);
    }
    if (/image-set\(/i.test(css)) css = css.replace(cssSet, (all, set?: string) => !set ? all : set.replace(cssChoice, (whole, before: string, name: string, at: number) =>
      (!name || /(?:type|url)$/i.test(set.slice(0, at)) ? whole : `${before}url(${name})`)));
    return css.replace(cssFile, (whole: string, begin?: string, name?: string, value?: string) => {
      const token = name ?? value;
      if (!token) return whole;
      const raw = /^["']/.test(token) ? token.slice(1, -1) : token;
      const ref = raw.replace(/\\(?:([a-f\d]{1,6})(?:\r\n|[ \t\r\n\f])?|\r\n|[\r\n\f]|([\s\S]))/gi, (_, hex?: string, literal?: string) => {
        if (!hex) return literal ?? '';
        const point = parseInt(hex, 16);
        return !point || point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff) ? '\ufffd' : String.fromCodePoint(point);
      });
      const url = asset(ref, directory);
      // Decoding a fragment must not let it terminate the CSS string or the style element.
      return url === ref ? whole : `${begin ?? ''}url("${url.replace(/["\\<\r\n\f]/g, (c) => '\\' + c.charCodeAt(0).toString(16) + ' ')}")`;
    });
  };
  // Styles and fonts that a script makes without an element.
  for (const name of ['insertRule', 'replace', 'replaceSync'] as const) {
    const own = CSSStyleSheet.prototype[name] as (this: CSSStyleSheet, css: string, ...more: unknown[]) => unknown;
    Object.defineProperty(CSSStyleSheet.prototype, name, { value(this: CSSStyleSheet, css: string, ...more: unknown[]) { return own.call(this, inStyle(String(css), this), ...more); }, configurable: true, writable: true });
  }
  if (typeof CSSGroupingRule !== 'undefined') {
    const insert = CSSGroupingRule.prototype.insertRule;
    CSSGroupingRule.prototype.insertRule = function (this: CSSGroupingRule, rule: string, ...more: [index?: number]): number {
      return insert.call(this, inStyle(String(rule), this.parentStyleSheet), ...more);
    };
  }
  // A declaration edited on a rule has no element mutation for the observer below.
  // Keep the browser's declaration object so parentRule, priorities and method calls still work.
  const declaration = CSSStyleDeclaration.prototype;
  const { setProperty, getPropertyValue } = declaration;
  const forRule = (style: CSSStyleDeclaration, value: string | null): string | null =>
    style.parentRule && value != null ? inStyle(String(value), style.parentRule.parentStyleSheet) : value;
  declaration.setProperty = function (this: CSSStyleDeclaration, ...args: Parameters<typeof setProperty>): void {
    if (args.length >= 2) args[1] = forRule(this, args[1]);
    setProperty.apply(this, args);
  };
  const cssText = Object.getOwnPropertyDescriptor(declaration, 'cssText');
  if (cssText?.set) Object.defineProperty(declaration, 'cssText', {
    ...cssText,
    set(this: CSSStyleDeclaration, value: string) { cssText.set!.call(this, forRule(this, value)); },
  });
  // Named CSS properties can be supplied by the browser without prototype accessors.
  for (const property of [
    'background', 'background-image', 'border-image', 'border-image-source', 'mask', 'mask-image', 'mask-border', 'mask-border-source',
    'list-style', 'list-style-image', 'cursor', 'content', 'clip-path', 'filter', 'backdrop-filter', 'shape-outside', 'offset-path',
    'fill', 'stroke', 'marker', 'marker-start', 'marker-mid', 'marker-end',
  ]) {
    const camel = property.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
    for (const name of new Set([property, camel])) {
      if (!(name in document.documentElement.style)) continue;
      const native = Object.getOwnPropertyDescriptor(declaration, name);
      if (native && (!native.set || !native.configurable)) continue;
      Object.defineProperty(declaration, name, {
        configurable: true, enumerable: true,
        get: native?.get ?? function (this: CSSStyleDeclaration) { return getPropertyValue.call(this, property); },
        set(this: CSSStyleDeclaration, value: string) {
          if (native?.set) native.set.call(this, forRule(this, value));
          else setProperty.call(this, property, forRule(this, value));
        },
      });
    }
  }
  const Face = window.FontFace;
  /** What a font was made of: a browser does not tell that again, and the picture needs it. */
  const madeOf = new Map<FontFace, string | BufferSource>();
  if (Face) {
    const face = function (family: string, source: string | BufferSource, how?: FontFaceDescriptors): FontFace {
      const from = typeof source === 'string' ? inStyle(source) : source;
      const made = new Face(family, from, how);
      madeOf.set(made, from);
      return made;
    };
    face.prototype = Face.prototype;
    window.FontFace = face as unknown as typeof FontFace;
  }
  const XLINK = 'http://www.w3.org/1999/xlink';
  /** The collections of drawings, also after a script has emptied the page. */
  const homes = new Map<string, Element>();
  /** A name leads to what is in the same tree: the page, or the inside of a component. So the collection has to be there. */
  const near = (el: SVGUseElement): void => {
    const front = /^#(cascade-\d+-)/.exec(el.href.baseVal)?.[1];
    const home = front && homes.get(front);
    if (!home) return;
    const tree = el.getRootNode();
    if (tree instanceof ShadowRoot) { if (!tree.querySelector(`[data-cascade-drawings="${front}"]`)) tree.append(home.cloneNode(true)); } else if (tree === document && !home.isConnected) document.body.append(home);
  };
  const fill = (el: Element): void => {
    for (const name of ['src', 'srcset', 'poster', 'href']) {
      const value = takes(el, name) ? getAttribute.call(el, name) : null;
      if (value && given(el, name, value) !== value) setAttribute.call(el, name, given(el, name, value));
    }
    // The older way to name a picture in a drawing. A browser goes by `href` where both are there.
    const older = el instanceof SVGImageElement && !el.hasAttribute('href') ? el.getAttributeNS(XLINK, 'href') : null;
    if (older && asset(older) !== older) setAttribute.call(el, 'href', asset(older));
    if (el instanceof SVGSVGElement && el.hasAttribute('data-cascade-drawings') && !homes.has(getAttribute.call(el, 'data-cascade-drawings')!)) homes.set(getAttribute.call(el, 'data-cascade-drawings')!, el);
    if (el instanceof SVGUseElement) {
      const old = el.getAttributeNS(XLINK, 'href');
      if (old && drawingOf(old) !== old) setAttributeNS.call(el, XLINK, 'xlink:href', drawingOf(old));
      near(el);
    }
    const style = getAttribute.call(el, 'style');
    if (style && inStyle(style) !== style) setAttribute.call(el, 'style', inStyle(style));
    if (el instanceof HTMLStyleElement && el.textContent && inStyle(el.textContent) !== el.textContent) el.textContent = inStyle(el.textContent);
  };
  const watcher = new MutationObserver((all) => {
    for (const m of all) {
      if (m.type === 'attributes' || m.target instanceof HTMLStyleElement) fill(m.target as Element);
      for (const n of m.addedNodes) if (n instanceof Element) { fill(n); for (const one of n.querySelectorAll('img, image, use, [data-cascade-drawings], audio, video, track, source, link, style, input, [style*=url], [style*=image-set]')) fill(one); }
    }
  });
  const everything = { subtree: true, childList: true, attributes: true, attributeFilter: ['src', 'srcset', 'poster', 'href', 'style'] };
  watcher.observe(document, everything);
  /** An open dialog, or what pops up: it is in front of all else, wherever it stands in the page. */
  const inFront = (from: Element): boolean => [':modal', ':popover-open'].some((what) => { try { return from.matches(what); } catch { return false; /* not in this browser */ } });
  // Dialogs and what pops up lie over each other as they were opened, which nobody can ask for later.
  const opened = new WeakMap<Element, number>();
  let openings = 0;
  const isOpened = (el: Element): void => { opened.set(el, ++openings); };
  for (const [proto, name] of [[window.HTMLDialogElement?.prototype, 'showModal'], [HTMLElement.prototype, 'showPopover']] as const) {
    const own = (proto as unknown as Record<string, unknown> | undefined)?.[name];
    if (typeof own === 'function') Object.defineProperty(proto, name, { value(this: HTMLElement, ...how: unknown[]) {
      // One that is open already stays where it is. The event below has told of most others, just before they came in front.
      const [open, before] = [inFront(this), opened.get(this)];
      const got: unknown = own.apply(this, how);
      if (!open && opened.get(this) === before) isOpened(this);
      return got;
    }, configurable: true, writable: true });
  }
  // Also those that a button opens by itself.
  const onToggle = (e: Event): void => { if ((e as ToggleEvent).newState === 'open' && e.target instanceof Element) isOpened(e.target); };
  document.addEventListener('beforetoggle', onToggle, true);
  // The inside of a component is a tree of its own, and one that is closed can only be had here.
  const insides = new WeakMap<Element, ShadowRoot>();
  /** The link that was clicked, as its component knows it. */
  const clicked = new WeakMap<Event, Element | undefined>();
  const linkOf = (e: Event): Element | undefined => e.composedPath().find((n): n is Element => n instanceof Element && n.matches('a[href], area[href]'));
  const remember = (inside: ShadowRoot): void => {
    if (insides.get(inside.host) === inside) return;
    insides.set(inside.host, inside);
    inside.addEventListener('beforetoggle', onToggle, true);
    // From outside, a click in here is one on the component.
    inside.addEventListener('click', (e) => { if (!clicked.has(e)) clicked.set(e, linkOf(e)); });
    watcher.observe(inside, everything);
  };
  if (input.probe) customElements.define(input.probe, class extends HTMLElement {
    connectedCallback(): void {
      const root = this.getRootNode();
      this.remove();
      if (root instanceof ShadowRoot) remember(root);
    }
  });
  const { attachShadow } = Element.prototype;
  Element.prototype.attachShadow = function (this: Element, how: ShadowRootInit): ShadowRoot {
    const inside = attachShadow.call(this, how);
    remember(inside);
    return inside;
  };

  // ── Pointing at a part, and links ──
  let picking = false;
  let mark: HTMLElement | null = null;
  const unmark = (): void => { mark?.remove(); mark = null; };
  const name = (el: Element): string => {
    const parts: string[] = [];
    for (let e: Element | null = el; e && e !== document.body && parts.length < 4; e = e.parentElement) {
      if (e.id) { parts.unshift(`#${e.id}`); break; }
      const cls = [...e.classList].slice(0, 2).map((c) => `.${c}`).join('');
      const same = e.parentElement ? [...e.parentElement.children].filter((c) => c.tagName === e!.tagName) : [];
      parts.unshift(e.tagName.toLowerCase() + cls + (same.length > 1 ? `:nth-of-type(${same.indexOf(e) + 1})` : ''));
    }
    return parts.join(' > ') || 'body';
  };
  addEventListener('mousemove', (e) => {
    if (!picking || !(e.target instanceof Element) || e.target === mark) return;
    const r = e.target.getBoundingClientRect();
    if (!mark) {
      mark = document.createElement('div');
      mark.style.cssText = 'all:initial;position:fixed;pointer-events:none;z-index:2147483647;outline:2px solid #2f7dd1;background:#2f7dd122;border-radius:3px';
      document.documentElement.append(mark);
    }
    Object.assign(mark.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
  }, true);
  addEventListener('click', (e) => {
    const el = e.target instanceof Element ? e.target : null;
    if (picking && el) {
      e.preventDefault();
      e.stopImmediatePropagation();
      picking = false;
      unmark();
      say({ t: 'picked', selector: name(el).slice(0, 300), text: (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 80) });
    }
  }, true);
  const goTo = (name: string, how: ScrollBehavior = 'smooth'): void => {
    const to = !name || name === 'top' ? document.documentElement : document.getElementById(name) ?? document.getElementsByName(name)[0];
    to?.scrollIntoView({ behavior: how });
  };
  /** As a browser does it: the address gets the part, `hashchange` is told, and the part comes into view. No step for the app's own Back. */
  const follow = (part: string, how?: ScrollBehavior): void => {
    location.replace(`${here}#${part}`);
    let name = part;
    try { name = decodeURIComponent(part); } catch { /* a lone % is part of the name */ }
    goTo(name, how);
  };
  const followed = new WeakSet<Event>();
  const lead = (e: MouseEvent): void => {
    const link = clicked.get(e) ?? linkOf(e);
    if (!link || e.defaultPrevented || followed.has(e)) return;
    followed.add(e);
    const href = link.getAttribute('href')!;
    if (/^\s*javascript:/i.test(href)) {
      e.preventDefault();
      let code = href.replace(/^\s*javascript:/i, '');
      try { code = decodeURIComponent(code); } catch { /* as it is */ }
      (0, eval)(code);
      return;
    }
    e.preventDefault(); // it could lead nowhere from here
    const at = href.indexOf('#');
    const part = at < 0 ? '' : href.slice(at + 1);
    const path = at === 0 ? input.entry : pathOf(href);
    // A part of this very page, however it is called: `#team`, `index.html#team`, `./#team`.
    if (at >= 0 && path !== null && (path === input.entry || pagesOf(path).includes(input.entry))) follow(part);
    else if (path !== null) {
      let name = part;
      try { name = decodeURIComponent(part); } catch { /* as above */ }
      say({ t: 'link', path: path.slice(0, 500), part: name.slice(0, 200) });
    }
    // `//docs.test/x` begins as the page does, which has https.
    else say({ t: 'outside', href: href.trim().replace(/^\/\//, 'https://').slice(0, 500) });
  };
  // Last of all listeners, also of those that the page has here: a link that it follows itself is the page's.
  addEventListener('click', () => { removeEventListener('click', lead); addEventListener('click', lead); }, true);
  // One that the page lets go no further would not get here. It is a link all the same, once that listener is through.
  for (const name of ['stopPropagation', 'stopImmediatePropagation'] as const) {
    const own = Event.prototype[name];
    Event.prototype[name] = function (this: Event): void {
      if (this.type === 'click' && this.eventPhase && !picking && this instanceof MouseEvent) { if (!clicked.has(this)) clicked.set(this, linkOf(this)); queueMicrotask(() => lead(this)); }
      own.call(this);
    };
  }

  // ── The picture ──
  const dataOf = (bytes: Uint8Array, type: string): string => {
    let raw = '';
    for (let i = 0; i < bytes.length; i += 0x8000) raw += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return `data:${type || 'application/octet-stream'};base64,${btoa(raw)}`;
  };
  const wait = (ms: number): Promise<void> => new Promise((r) => { setTimeout(r, ms); });
  /**
   * What one picture may take from outside itself: so many bytes, and so much time, for all of it together. What does
   * not fit is left out and listed, and the picture still comes.
   */
  const allowance = () => {
    const until = performance.now() + 5_000;
    let bytes = 24_000_000;
    // As text in the picture, once for each place that has it.
    let room = 64_000_000;
    const without: string[] = [];
    /** Null: it is not there, so the page has not got it either. `last`: when it has to be there. */
    const take = async (url: string, last = until): Promise<{ bytes: Uint8Array; type: string } | null> => {
      const left = last - performance.now();
      // With next to nothing left, it would only be asked for and dropped.
      if (left < 100) throw new Error('too late');
      const stop = new AbortController();
      const late = setTimeout(() => stop.abort(), left);
      let mine = 0;
      try {
        const answer = await fetch(url, { signal: stop.signal });
        if (!answer.ok || !answer.body) return null;
        if (Number(answer.headers.get('content-length')) > bytes) throw new Error('too large');
        const parts: Uint8Array[] = [];
        for (const reader = answer.body.getReader(); ;) {
          const { done, value } = await reader.read();
          if (done) break;
          mine += value.length;
          bytes -= value.length;
          if (bytes < 0) throw new Error('too large');
          parts.push(value);
        }
        const all = new Uint8Array(mine);
        let at = 0;
        for (const part of parts) { all.set(part, at); at += part.length; }
        return { bytes: all, type: (answer.headers.get('content-type') ?? '').split(';')[0]!.trim() };
      } catch (e) {
        // Others that are smaller may have it.
        bytes += mine;
        stop.abort();
        throw e;
      } finally { clearTimeout(late); }
    };
    /** `fn` for each, six at a time. It may add to them. */
    const each = <T>(all: readonly T[], fn: (one: T) => Promise<void>): Promise<void> => new Promise((ok) => {
      let next = 0;
      let open = 0;
      const go = (): void => {
        while (open < 6 && next < all.length) { open++; void fn(all[next++]!).finally(() => { open--; go(); }); }
        if (!open && next >= all.length) ok();
      };
      go();
    });
    /** Puts data in place of an address, as long as there is room. */
    const put = (data: string, address: string, said: string): string => {
      if (room < data.length) { if (!without.includes(said)) without.push(said); return address; }
      room -= data.length;
      return data;
    };
    return { take, each, put, without };
  };
  const draw = async (top: number, height: number): Promise<{ picture: string; width: number; height: number; full: number; without: string[] }> => {
    // A page counts as loaded while its fonts are still on their way.
    await Promise.race([document.fonts.ready, wait(3_000)]);
    // Further down, the page is scrolled there, as somebody would who looks at it: what sticks or listens to that is where it is then.
    const was = scrollY;
    if (top !== was) { scrollTo({ top, behavior: 'instant' }); await wait(150); }
    // The last screen is often less than one. A window cannot go further than the end of the page, so it shows some of the one before.
    if (top && scrollY && scrollY !== top) { top = scrollY; height = innerHeight; }
    for (const animation of document.getAnimations?.() ?? []) {
      // A loop has no final frame. Even when playing backwards, keep the
      // visible iteration instead of jumping to the start or removing it.
      try {
        if (animation.playbackRate !== 0 && animation.effect?.getComputedTiming().endTime !== Infinity) {
          animation.finish();
          continue;
        }
      } catch { /* A timeline can also reject finish(). */ }
      try { animation.pause(); } catch { /* Leave its current styles intact. */ }
    }
    const width = innerWidth;
    const full = Math.max(document.documentElement.scrollHeight, document.body.scrollHeight);
    const plain = document.createElement('div');
    // A page's !important rules must not become the baseline omitted from every copy.
    plain.style.cssText = 'all:initial!important';
    // In a place of its own: html may be a grid, which moves what is right in it and makes blocks of it.
    const aside = document.createElement('div');
    aside.style.cssText = 'all:initial!important;display:block!important;position:absolute!important;width:0!important;height:0!important;overflow:hidden!important';
    aside.append(plain);
    document.documentElement.append(aside);
    // What the browser puts under a page that has no ground of its own: dark, if the page says that it is.
    const scheme = getComputedStyle(document.documentElement).colorScheme;
    aside.style.setProperty('color-scheme', scheme, 'important');
    aside.style.setProperty('background-color', 'Canvas', 'important');
    const paper = getComputedStyle(aside).backgroundColor;
    const dark = paper !== 'rgb(255, 255, 255)';
    const usual = getComputedStyle(plain);
    // The old name for a border made of a picture says a little more than the page did: it fills the middle.
    const props = [...usual].filter((p) => !p.startsWith('--') && p !== '-webkit-border-image');
    const base = new Map(props.map((p) => [p, usual.getPropertyValue(p)]));
    // `all` leaves these two as they are, and here that is what the page's root says, which the picture has not.
    base.delete('direction');
    base.delete('unicode-bidi');
    const styleOf = (cs: CSSStyleDeclaration): string => {
      let css = `all:initial;${dark && scheme === 'normal' ? 'color-scheme:dark;' : ''}`; // as a page says of itself in a <meta>
      for (const p of props) { const v = cs.getPropertyValue(p); if (v !== base.get(p)) css += `${p}:${v};`; }
      return css;
    };
    let count = 0;
    let pseudo = '';
    /**
     * Where an element is scrolled, what is in it has moved by as much. A copy cannot be scrolled. So it gets one box
     * within, as it is itself but without its edges, that has all of it and lies that much higher.
     */
    const scrolled = (from: Element, to: Element, cs: CSSStyleDeclaration): Element => {
      const { scrollLeft: x, scrollTop: y } = from;
      if ((!x && !y) || from === document.body || !(from instanceof HTMLElement) || from instanceof HTMLSelectElement || from instanceof HTMLInputElement) return to;
      const box = document.createElement('div');
      // What is placed by this element has moved, and what is placed by one around it has not.
      const places = cs.position !== 'static' || holds(cs);
      const shift = places ? `position:relative;inset:auto;left:${-x}px;top:${-y}px;margin:0;` : `position:static;margin:${-y}px ${cs.direction === 'rtl' ? x : 0}px 0 ${cs.direction === 'rtl' ? 0 : -x}px;`;
      box.setAttribute('style', `${styleOf(cs)}${/^(inline-)?(flex|grid)$/.test(cs.display) ? `display:${cs.display.replace('inline-', '')}` : 'display:flow-root'};${shift}box-sizing:border-box;width:${from.clientWidth}px;height:${from.clientHeight}px;min-width:0;max-width:none;min-height:0;max-height:none;border:0;overflow:visible;background:none;box-shadow:none;outline:none;float:none;z-index:auto;opacity:1;transform:none;translate:none;rotate:none;scale:none;perspective:none;filter:none;backdrop-filter:none;clip-path:none;mask:none;contain:none;will-change:auto;mix-blend-mode:normal;animation:none;transition:none;`);
      // The default size of a monospace font may differ from the reference element's.
      if (from instanceof HTMLTextAreaElement) add(box, `font-size:${cs.fontSize};`);
      // As text: a browser that reads and writes a style that begins with `all` leaves some of it out.
      setAttribute.call(to, 'style', `${getAttribute.call(to, 'style')!}display:${cs.display.startsWith('inline') ? 'inline-block' : 'block'};box-sizing:border-box;width:${from.offsetWidth}px;height:${from.offsetHeight}px;padding:0;`);
      const cp = getAttribute.call(to, 'data-cp');
      if (cp !== null) { to.removeAttribute('data-cp'); setAttribute.call(box, 'data-cp', cp); }
      to.append(box);
      return box;
    };
    /** Whether what is scrolled has bars that take no room, or none. In a picture they would be there, and take some. */
    const bare = (from: Element, cs: CSSStyleDeclaration): boolean => from instanceof HTMLElement && /auto|scroll/.test(`${cs.overflowX} ${cs.overflowY}`)
      && from.offsetWidth - from.clientWidth - parseFloat(cs.borderLeftWidth) - parseFloat(cs.borderRightWidth) < 1 && from.offsetHeight - from.clientHeight - parseFloat(cs.borderTopWidth) - parseFloat(cs.borderBottomWidth) < 1;
    /** Whether an element is what others within it are placed by, also those that are otherwise by the window. */
    const holds = (cs: CSSStyleDeclaration): boolean => [cs.transform, cs.translate, cs.rotate, cs.scale, cs.perspective, cs.filter, cs.backdropFilter].some((v) => Boolean(v) && v !== 'none')
      || /paint|layout|strict|content/.test(cs.contain) || /transform|translate|rotate|scale|perspective|filter/.test(cs.willChange);
    /** What is placed by the window stands where that is now. In the copy there is only the whole page. */
    const pinned = (from: Element, cs: CSSStyleDeclaration): string => {
      if (cs.position !== 'fixed') return '';
      const at = `inset:auto;left:${parseFloat(cs.left) || 0}px;top:${(parseFloat(cs.top) || 0) + scrollY}px;`;
      if (inFront(from)) return at;
      for (let up = from.parentElement ?? (from.getRootNode() as ShadowRoot).host; up; up = up.parentElement ?? (up.getRootNode() as ShadowRoot).host) {
        const its = getComputedStyle(up);
        // A filter of html is one of the whole window, and does not count.
        if (up === document.documentElement && its.filter !== 'none' ? /[^none ]/.test([its.transform, its.translate, its.rotate, its.scale, its.perspective].join(' ')) : holds(its)) return '';
      }
      return at;
    };
    const front: Array<{ at: number; all: Element[] }> = [];
    /** How far an element that sticks has moved for that, down here also from within others. Its copy has no edge to stick to, so it is put there. */
    const stuck = (from: Element, cs: CSSStyleDeclaration): string => {
      if (cs.position !== 'sticky' || !(from instanceof HTMLElement || from instanceof SVGElement)) return '';
      const at = from.getBoundingClientRect();
      const was = getAttribute.call(from, 'style');
      from.style.setProperty('position', 'relative', 'important');
      from.style.setProperty('inset', 'auto', 'important');
      const own = from.getBoundingClientRect();
      if (was === null) from.removeAttribute('style'); else setAttribute.call(from, 'style', was);
      return `position:relative;inset:auto;left:${at.left - own.left}px;top:${at.top - own.top}px;`;
    };
    /** Buttons, fields and lines that a page has left as the browser makes them are drawn by it only where nobody says how. */
    const looks = new Map<string, string>();
    const look = (cs: CSSStyleDeclaration): string => props.filter((p) => /^(appearance|background-(color|image)|border-(top|right|bottom|left)-(width|style|color)|border-(top|bottom)-(left|right)-radius)$/.test(p)).map((p) => cs.getPropertyValue(p)).join('|');
    const native = (from: Element, cs: CSSStyleDeclaration): string => {
      if (!/^(button|input|select|textarea|progress|meter|hr)$/.test(from.localName)) return '';
      const key = [from.localName, getAttribute.call(from, 'type'), from.matches(':disabled'), from.hasAttribute('multiple'), cs.colorScheme].join();
      let own = looks.get(key);
      if (own === undefined) {
        const same = document.createElement(from.localName);
        for (const name of ['type', 'multiple']) { const value = getAttribute.call(from, name); if (value !== null) setAttribute.call(same, name, value); }
        if (from.matches(':disabled')) setAttribute.call(same, 'disabled', '');
        setAttribute.call(same, 'style', `all:revert !important;color-scheme:${cs.colorScheme} !important`);
        aside.append(same);
        looks.set(key, own = look(getComputedStyle(same)));
        same.remove();
      }
      return own === look(cs) ? 'background:revert;border:revert;border-radius:revert;appearance:revert;' : '';
    };
    /** Whether a stylesheet of the page speaks of first letters or lines. Else they are not looked for at each element. */
    const firsts = [...document.styleSheets, ...document.adoptedStyleSheets].some((sheet) => {
      try { return [...sheet.cssRules].some((r) => /:first-(?:letter|line)|^@import/.test(r.cssText)); } catch {
        const data = /^data:text\/css;base64,([^#]*)/.exec(sheet.href ?? '')?.[1];
        return data === undefined || /:first-(?:letter|line)|@import/.test(atob(data));
      }
    });
    /** Grounds that stand still while the page moves over them: in a picture they are gone, unless they are told where they are. */
    const still: Array<{ urls: string[]; place: (size: (url: string) => { width: number; height: number } | undefined) => void }> = [];
    /** As text: a browser writes a changed style anew, and loses borders that are only there in parts. */
    const add = (to: Element, css: string): void => { to.setAttribute('style', `${to.getAttribute('style') ?? ''}${css}`); };
    const layers = (list: string): string[] => {
      const all = [''];
      let deep = 0;
      for (const c of list) { if (c === '(') deep++; if (c === ')') deep--; if (c === ',' && !deep) all.push(''); else all[all.length - 1] += c; }
      return all.map((one) => one.trim());
    };
    const standing = (from: Element, to: Element, cs: CSSStyleDeclaration): void => {
      const [images, sizes, xs, ys, origins, moves] = ['image', 'size', 'position-x', 'position-y', 'origin', 'attachment'].map((p) => layers(cs.getPropertyValue(`background-${p}`))) as [string[], string[], string[], string[], string[], string[]];
      const box = from.getBoundingClientRect();
      const [left, top] = [box.left + parseFloat(cs.borderLeftWidth), box.top + parseFloat(cs.borderTopWidth)];
      const at = (list: string[], n: number): string => list[n % list.length]!;
      const urls = images.map((image, n) => (at(moves, n) === 'fixed' ? /^url\("?(.*?)"?\)$/s.exec(image)?.[1] : undefined));
      still.push({ urls: urls.filter((url) => url !== undefined), place: (size) => {
        const out = images.map((image, n) => {
          if (at(moves, n) !== 'fixed' || image === 'none') return [at(sizes, n), at(xs, n), at(ys, n), at(origins, n)];
          // As large as the window, or in the shape of the picture.
          const own = urls[n] === undefined ? undefined : size(urls[n]);
          const shape = own ? own.width / own.height : 0;
          const how = at(sizes, n);
          const long = (value: string | undefined, of: number): number | undefined => (!value || value === 'auto' ? undefined : [...value.matchAll(/(?:([+-])\s+)?(-?[\d.]+)(px|%)/g)].reduce((sum, [, sign, much, unit]) => sum + (sign === '-' ? -1 : 1) * Number(much) * (unit === '%' ? of / 100 : 1), 0));
          let [w, h] = how.split(/\s+(?![^(]*\))/).map((one, k) => long(one, k ? innerHeight : innerWidth)) as [number | undefined, number | undefined];
          if (/^(cover|contain)$/.test(how)) { w = shape ? Math[how === 'cover' ? 'max' : 'min'](innerWidth, innerHeight * shape) : innerWidth; h = shape ? w / shape : innerHeight; }
          if (w === undefined && h === undefined) [w, h] = own ? [own.width, own.height] : [innerWidth, innerHeight];
          w ??= shape ? h! * shape : innerWidth;
          h ??= shape ? w / shape : innerHeight;
          return [`${w}px ${h}px`, `${long(at(xs, n), innerWidth - w)! - left}px`, `${long(at(ys, n), innerHeight - h)! - top}px`, 'padding-box'];
        });
        add(to, `background-attachment:scroll;${['size', 'position-x', 'position-y', 'origin'].map((p, k) => `background-${p}:${out.map((one) => one[k]!).join(', ')};`).join('')}`);
      } });
    };
    const unread = new Set<string>();
    const hidden: Element[] = [];
    const inherited = /^(clip-rule|color|cursor|direction|fill|font|image-rendering|letter|line-height|marker|paint-order|pointer-events|shape-rendering|stroke|text-(align|anchor|indent|rendering|shadow|transform)|visibility|white-space|word|writing-mode)/;
    /**
     * Each component has names of its own, `#icon`, and in the picture they are all in one place. So those of a
     * component get its number, with what refers to them there.
     */
    const trees = new Map<Node, string>();
    const apart = (from: Element, copies: Element[]): void => {
      const tree = from.getRootNode();
      if (!(tree instanceof ShadowRoot)) return;
      const front = trees.get(tree) ?? `c${trees.size + 1}-`;
      trees.set(tree, front);
      const named = (id: string): string => (tree.getElementById(id) ? front : '') + id;
      for (const one of copies) for (const { name, value } of [...one.attributes]) {
        const now = name === 'id' ? front + value
          : /^(xlink:)?href$/.test(name) && value.startsWith('#') ? `#${named(value.slice(1))}`
            : value.includes('#') ? value.replace(/(url\(["']?#)([^"')]+)/g, (_, begin: string, id: string) => begin + named(id)) : value;
        if (now !== value) setAttribute.call(one, name, now);
      }
    };
    /**
     * What an icon is drawn from, `<use href="#cart">`. It gets its colours from there and not from here, so its copy
     * says only what is said of it itself. To tell that, colours that are nobody's come from above meanwhile.
     */
    const drawing = (from: Element, own?: string): Element | null => {
      const all = [from, ...from.querySelectorAll('*')];
      if ((count += all.length) > 6000) return null;
      const above = own === undefined ? from.parentElement : from;
      if (!(above instanceof SVGElement)) return null;
      const to = from.cloneNode(true) as Element;
      const copies = [to, ...to.querySelectorAll('*')];
      const was = getAttribute.call(above, 'style');
      const HERE = 'rgb(1, 2, 3)';
      for (const [name, color] of [['color', HERE], ['fill', 'rgb(1, 2, 4)'], ['stroke', 'rgb(1, 2, 5)']] as const) above.style.setProperty(name, color, 'important');
      for (let i = own === undefined ? 0 : 1; i < all.length; i++) {
        const cs = getComputedStyle(all[i]!);
        const up = getComputedStyle(all[i]!.parentElement!);
        let css = '';
        for (const p of props) {
          const v = cs.getPropertyValue(p);
          if (inherited.test(p) ? v !== up.getPropertyValue(p) : v !== base.get(p)) css += `${p}:${v.split(HERE).join('currentcolor')};`;
        }
        setAttribute.call(copies[i]!, 'style', css);
      }
      if (was === null) above.removeAttribute('style'); else setAttribute.call(above, 'style', was);
      if (own !== undefined) setAttribute.call(to, 'style', own);
      for (const one of copies) if (/^(script|style)$/.test(one.localName)) one.remove();
      apart(from, copies);
      return to;
    };
    const rulesFor = (to: Element, at: number) => (which: string, css: string): void => {
      to.setAttribute('data-cp', String(at));
      pseudo += `[data-cp="${at}"]${which}{${css}}`;
    };
    const generated = (from: Element, rule: ReturnType<typeof rulesFor>, viewport = false): void => {
      for (const which of ['::before', '::after']) {
        const ps = getComputedStyle(from, which);
        if (!ps.content || ps.content === 'none' || ps.content === 'normal') continue;
        let css = styleOf(ps);
        // In the picture the viewport spans the full page. Keep either edge
        // of a fixed label relative to the screen that is being captured.
        if (viewport && ps.position === 'fixed') {
          if (ps.top !== 'auto') css += `top:calc(${ps.top} + ${scrollY}px);`;
          if (ps.bottom !== 'auto') css += `bottom:calc(${ps.bottom} + ${Math.max(0, full - innerHeight) - scrollY}px);`;
        }
        rule(which, css);
      }
    };
    const copy = (from: Node): Node | null => {
      if (from.nodeType === 3) return from.cloneNode();
      if (!(from instanceof Element) || from === aside || from === mark || ++count > 6000 || /^(script|noscript|style|link|meta|title|iframe|template|object|embed|source|track)$/i.test(from.tagName)) return null;
      const cs = getComputedStyle(from);
      if (cs.display === 'none') {
        // Hidden itself, and yet what a page draws its icons from.
        for (const svg of from.matches('svg') ? [from] : from.querySelectorAll('svg')) if (svg.querySelector('[id]') && !svg.parentElement?.closest('svg')) { const k = drawing(svg, `${styleOf(getComputedStyle(svg))}display:none;`); if (k) hidden.push(k); }
        return null;
      }
      if (from instanceof SVGElement && /^(defs|symbol)$/.test(from.localName)) return drawing(from);
      let to: Element;
      // A serialized textarea starts at the beginning of its value. Give its
      // scrolled text a real box that can be moved inside the field instead.
      const shiftedText = from instanceof HTMLTextAreaElement && (from.scrollTop !== 0 || from.scrollLeft !== 0);
      if (shiftedText) to = document.createElement('div');
      else if (from instanceof HTMLCanvasElement || from instanceof HTMLVideoElement) {
        to = document.createElement('img');
        // Until it plays, a video shows its cover; it may not even have a picture of its own yet.
        const cover = from instanceof HTMLVideoElement && from.paused && !from.played.length && !from.currentTime ? getAttribute.call(from, 'poster')?.trim().replace(/^\/\//, 'https://') : null;
        if (cover && /^(data|blob|https):/.test(cover)) to.setAttribute('src', cover); else try {
          let c = from as HTMLCanvasElement;
          if (from instanceof HTMLVideoElement) { c = document.createElement('canvas'); c.width = from.videoWidth; c.height = from.videoHeight; c.getContext('2d')!.drawImage(from, 0, 0); }
          to.setAttribute('src', c.toDataURL());
        } catch {
          // It has something of another host in it that the page itself may not read. Left empty, and told.
          unread.add(from instanceof HTMLVideoElement && from.currentSrc.startsWith('https:') ? from.currentSrc.slice(0, 300) : `what a ${from.localName} shows from another host`);
        }
      } else if (/^[a-z][\w.-]*$/i.test(from.localName)) to = from.cloneNode(false) as Element;
      else to = document.createElement('span');
      // The one it shows, and no choice any more: sources beside it would come before that, and are left out above.
      if (from instanceof HTMLImageElement) { to.removeAttribute('srcset'); to.removeAttribute('loading'); if (/^(data|https):/.test(from.currentSrc)) to.setAttribute('src', from.currentSrc);
        // One that a script made is only known in this document, and often not even there any more once it is shown.
        if (from.currentSrc.startsWith('blob:') && from.naturalWidth) {
          try {
            const c = document.createElement('canvas');
            c.width = from.naturalWidth;
            c.height = from.naturalHeight;
            c.getContext('2d')!.drawImage(from, 0, 0);
            to.setAttribute('src', c.toDataURL());
          } catch { /* it stays as it is, and is looked for below */ }
        }
      }
      if (from instanceof HTMLInputElement && from.type === 'image' && from.src) to.setAttribute('src', from.src.startsWith('https:') && !from.src.startsWith(input.site) ? from.src : getAttribute.call(from, 'src')!);
      if (from instanceof HTMLOptionElement) to.toggleAttribute('selected', from.selected);
      if (from instanceof HTMLInputElement) { to.setAttribute('value', from.value); if (from.checked) to.setAttribute('checked', ''); else to.removeAttribute('checked'); }
      // In XML a name may not have in it what one in HTML may, as in @click="…". Of attributes only a few are seen anyway.
      for (const { name: one } of [...to.attributes]) if (!/^(?:[a-z_][\w.-]*|xlink:href|xml:space)$/i.test(one) || /^on/i.test(one)) to.removeAttribute(one);
      // Text that is cut after some lines needs to be laid out as it was. A table's own height counts its caption, which it then has twice.
      const more = `${cs.webkitLineClamp && cs.webkitLineClamp !== 'none' ? 'display:-webkit-box;-webkit-box-orient:vertical;' : ''}${from instanceof HTMLTableElement && from.caption ? 'height:auto;' : ''}${bare(from, cs) ? 'scrollbar-width:none;' : ''}`;
      to.setAttribute('style', styleOf(cs) + (shiftedText ? '' : native(from, cs)) + more + stuck(from, cs) + pinned(from, cs));
      if (cs.backgroundAttachment.includes('fixed') && cs.backgroundImage !== 'none' && from !== document.body) standing(from, to, cs);
      apart(from, [to]);
      const rule = rulesFor(to, count);
      // The mixed state has no HTML attribute. Keep the input's box and draw the
      // native square and dash inside it. A page with appearance:none draws its own.
      if (from instanceof HTMLInputElement && from.type === 'checkbox' && from.indeterminate && cs.appearance !== 'none') {
        const side = Math.min(parseFloat(cs.width), parseFloat(cs.height));
        const disabled = from.matches(':disabled');
        // Chromium's defaults in light and dark. The SVG image has no system AccentColor.
        const fill = disabled ? 'light-dark(#d1d1d1,#757575)' : cs.accentColor === 'auto' ? 'light-dark(#0075ff,#99c8ff)' : cs.accentColor;
        // Scale from the browser's 13px square without snapping the dash to whole pixels.
        const dash = encodeURIComponent('<svg viewBox="0 0 13 13" xmlns="http://www.w3.org/2000/svg"><rect x="2.5" y="5.5" width="8" height="2" rx="1"/></svg>');
        // An inline square gives the copy the same baseline beside its label.
        add(to, 'appearance:none;background:none;line-height:0;text-align:center;' + (cs.position === 'static' ? 'position:relative;' : ''));
        rule('::before', `content:"";display:inline-block;width:${side}px;height:${side}px;margin-block:${(parseFloat(cs.height) - side) / 2}px;background:${fill};border-radius:2px;`);
        rule('::after', `content:"";position:absolute;inset:0;mask:url("data:image/svg+xml,${dash}") center/contain no-repeat;background:${disabled ? 'light-dark(#ededed,Field)' : 'Field'};`);
      } else generated(from, rule);
      if (firsts && !/^(inline|flex|grid|none|contents)$/.test(cs.display)) for (const which of ['::first-letter', '::first-line']) {
        const ps = getComputedStyle(from, which);
        const css = props.filter((p) => /^(color|font-(size|family|weight|style|variant.*)|float|line-height|letter-spacing|text-(transform|decoration-line|shadow)|background-(color|image)|(margin|padding)-(top|right|bottom|left)|border-(top|right|bottom|left)-(width|style|color))$/.test(p) && ps.getPropertyValue(p) !== (/^(color|font|line-height|letter|text-(transform|shadow))/.test(p) ? cs.getPropertyValue(p) : base.get(p))).map((p) => `${p}:${ps.getPropertyValue(p)};`).join('');
        if (css) rule(which, css);
      }
      if (cs.display === 'list-item') { const ps = getComputedStyle(from, '::marker'); rule('::marker', `color:${ps.color};font:${ps.font};${ps.content && ps.content !== 'normal' ? `content:${ps.content};` : ''}`); }
      if ((from instanceof HTMLInputElement || from instanceof HTMLTextAreaElement) && from.placeholder && !from.value) rule('::placeholder', styleOf(getComputedStyle(from, '::placeholder')));
      // As it is seen: a component's inside, with what the page puts into its slots.
      const inside = insides.get(from) ?? from.shadowRoot;
      const slotted = from instanceof HTMLSlotElement ? from.assignedNodes({ flatten: true }) : [];
      const into = scrolled(from, to, cs);
      if (from instanceof HTMLTextAreaElement) into.textContent = from.value; else for (const c of inside?.childNodes ?? (slotted.length ? slotted : from.childNodes)) { const k = copy(c); if (k) into.appendChild(k); }
      if (inFront(from)) {
        // The top layer is serialized outside the element's original ancestors.
        const language = from.closest('[lang]')?.getAttribute('lang');
        if (language != null) to.setAttribute('lang', language);
        const behind = document.createElement('div');
        behind.setAttribute('style', `${styleOf(getComputedStyle(from, '::backdrop'))}display:block;position:fixed;inset:auto;left:0;top:${scrollY}px;width:${innerWidth}px;height:${innerHeight}px;`);
        front.push({ at: opened.get(from) ?? 0, all: [behind, to] });
        return null;
      }
      return to;
    };
    const root = document.documentElement;
    const rootStyle = getComputedStyle(root);
    const transformed = [rootStyle.transform, rootStyle.translate, rootStyle.rotate, rootStyle.scale, rootStyle.perspective].some((v) => v && v !== 'none');
    // Give html its own box when its generated content sits on either side of body.
    const page = document.createElement('div');
    generated(root, rulesFor(page, 0), !transformed);
    const wrapped = transformed || page.hasAttribute('data-cp');
    const bodyStyle = getComputedStyle(document.body);
    const body = copy(document.body) as Element;
    aside.remove();
    // Where the picture is taken, also once the page is back where it was.
    const taken = { left: scrollX, top: scrollY };
    if (scrollY !== was) scrollTo({ top: was, behavior: 'instant' });
    let fonts = '';
    let counters = '';
    /** A font from elsewhere comes in many parts, of which a page loads those that it has letters for. */
    const inUse = (r: CSSFontFaceRule): boolean => [...document.fonts].some((f) => {
      const same = (name: string, value: string): boolean => (r.style.getPropertyValue(name) || value).replace(/["'\s]/g, '').toLowerCase() === value.replace(/["'\s]/g, '').toLowerCase();
      return f.status === 'loaded' && same('font-family', f.family) && same('font-style', f.style) && same('unicode-range', f.unicodeRange) && same('font-weight', f.weight);
    });
    // Computed values name fonts and counter styles but do not carry their definitions.
    // Include those within a layer, or a condition where that is met.
    const definitions = (rules: CSSRuleList, base: string | null): void => {
      for (const r of rules) {
        if (typeof CSSCounterStyleRule !== 'undefined' && r instanceof CSSCounterStyleRule) counters += r.cssText;
        else if (r instanceof CSSFontFaceRule) {
          const css = base === null ? r.cssText : r.cssText.replace(/url\(\s*["']?(?!data:|blob:)([^"')\s]+)["']?\s*\)/gi, (whole, ref: string) => { try { return `url("${new URL(ref, base).href}")`; } catch { return whole; } });
          if (!css.includes('https://') || inUse(r)) fonts += css;
        }
        else if (r instanceof CSSMediaRule ? matchMedia(r.conditionText).matches : r instanceof CSSSupportsRule ? CSS.supports(r.conditionText) : r instanceof CSSGroupingRule && !(r instanceof CSSStyleRule)) definitions((r as CSSGroupingRule).cssRules, base);
      }
    };
    const { take, each, put, without } = allowance();
    without.push(...unread);
    const off = (sheet: CSSStyleSheet): boolean => sheet.disabled || Boolean(sheet.media.mediaText && !matchMedia(sheet.media.mediaText).matches);
    const rulesOf = (sheet: CSSStyleSheet): CSSRuleList | null => { try { return sheet.cssRules; } catch { return null; } };
    /** Whether an import with these conditions counts here. */
    const holdsNow = (when: string): boolean => {
      let left = when.trim();
      /** Takes a word with what is in its brackets away from the beginning. Null: it is not there. */
      const cut = (word: string): string | null => {
        if (!left.toLowerCase().startsWith(`${word}(`)) return null;
        let deep = 0;
        let at = word.length;
        for (; at < left.length; at++) { if (left[at] === '(') deep++; if (left[at] === ')' && --deep === 0) break; }
        const inside = left.slice(word.length + 1, at);
        left = left.slice(at + 1).trim();
        return inside;
      };
      if (cut('layer') === null) left = left.replace(/^layer(?=\s|$)/i, '').trim();
      const needs = cut('supports');
      if (needs !== null && !CSS.supports(needs) && !CSS.supports(`(${needs})`)) return false;
      return !left || matchMedia(left).matches;
    };
    /** A browser loads some that it does not use, and has a stylesheet for them. */
    const counted = (r: CSSRule): r is CSSImportRule & { styleSheet: CSSStyleSheet } =>
      r instanceof CSSImportRule && r.styleSheet !== null &&
      (!r.media.mediaText || matchMedia(r.media.mediaText).matches) &&
      holdsNow(r.supportsText ? `supports(${r.supportsText})` : '');
    // One of the site's own files came as data, and a browser takes that for another site's.
    const textIn = (href: string | null): string | null => {
      const data = /^data:text\/css;base64,([^#]*)/.exec(href ?? '')?.[1];
      if (data === undefined) return null;
      const css = new TextDecoder().decode(Uint8Array.from(atob(data), (c) => c.charCodeAt(0)));
      // With those of its own that it imports, where their conditions are met.
      return css.replace(/@import url\("(data:text\/css;base64,[^"]*)"\)([^;]*);/g, (_, one: string, when: string) => (holdsNow(when) ? textIn(one) ?? '' : ''));
    };
    /** The stylesheets elsewhere that one imports, where its conditions are met. */
    const importedBy = (css: string, base: string): string[] => [...css.matchAll(/@import\s+(?:url\(\s*)?["']?([^"')\s;]{1,2000})["']?\s*\)?([^;]{0,300});/gi)].flatMap(([, ref, when]) => {
      try { const { href } = new URL(ref!, base); return href.startsWith('https:') && holdsNow(when!) ? [href] : []; } catch { return []; }
    });
    const linked = (sheet: CSSStyleSheet): string[] => {
      if (off(sheet)) return [];
      const rules = rulesOf(sheet);
      if (rules) return [...rules].flatMap((r) => (counted(r) ? linked(r.styleSheet) : []));
      const own = textIn(sheet.href);
      return own === null ? sheet.href?.startsWith('https:') ? [sheet.href] : [] : importedBy(own, input.site);
    };
    // From hosts that the user allowed, and that let a page read them. Not all of the time is for these.
    const texts = new Map<string, string | null>();
    const sheets = document.fonts.size ? [...document.styleSheets].flatMap(linked) : [];
    // One time for all of them, also for what they import.
    const last = performance.now() + 2_000;
    await each(sheets, async (href) => {
      if (texts.has(href) || kept.has(new URL(href).host)) return;
      texts.set(href, null);
      try {
        if (texts.size > 60) throw new Error('too many');
        const file = await take(href, last);
        if (!file) return;
        const css = new TextDecoder().decode(file.bytes);
        texts.set(href, css);
        sheets.push(...importedBy(css, href));
      } catch { if ([...document.fonts].some((f) => f.status === 'loaded')) without.push(`${href.slice(0, 280)} (its fonts)`); }
    });
    const seen = new Set<string>();
    const read = (css: string, base: string): void => {
      for (const href of importedBy(css, base)) { const other = seen.has(href) ? null : texts.get(href); seen.add(href); if (other) read(other, href); }
      try {
        const own = new CSSStyleSheet();
        own.replaceSync(css);
        definitions(own.cssRules, base);
      } catch { /* no stylesheet: it is drawn with the fonts there are */ }
    };
    const open = (sheet: CSSStyleSheet): void => {
      if (off(sheet)) return;
      const rules = rulesOf(sheet);
      if (!rules) { const own = textIn(sheet.href) ?? texts.get(sheet.href ?? ''); if (own) read(own, sheet.href!.startsWith('https:') ? sheet.href! : input.site); return; }
      for (const r of rules) if (counted(r)) open(r.styleSheet);
      // What it names is meant from where it lies.
      definitions(rules, sheet.href?.startsWith('https:') ? sheet.href : null);
    };
    for (const sheet of [...document.styleSheets, ...document.adoptedStyleSheets]) open(sheet);
    for (const [face, from] of madeOf) {
      if (!document.fonts.has(face)) continue;
      let src = from;
      if (typeof src !== 'string') {
        const bytes = src instanceof ArrayBuffer ? new Uint8Array(src) : new Uint8Array(src.buffer, src.byteOffset, src.byteLength);
        src = `url("${dataOf(bytes, 'font/woff2')}")`;
      }
      fonts += `@font-face{font-family:${JSON.stringify(face.family.replace(/^["']|["']$/g, ''))};src:${src};font-weight:${face.weight};font-style:${face.style};font-stretch:${face.stretch};unicode-range:${face.unicodeRange}}`;
    }
    const style = document.createElement('style');
    style.textContent = fonts + counters + pseudo;
    body.prepend(style, ...hidden);
    // The ground is html's, or body's where html has none, and goes behind all of the page.
    const clear = 'rgba(0, 0, 0, 0)';
    const has = (cs: CSSStyleDeclaration): boolean => cs.backgroundImage !== 'none' || cs.backgroundColor !== clear;
    const from = has(rootStyle) ? rootStyle : bodyStyle;
    const ground = document.createElement('div');
    ground.style.cssText = `all:initial;display:flow-root;width:${width}px;min-height:${Math.max(full, innerHeight)}px;isolation:isolate;direction:${rootStyle.direction};color-scheme:${dark ? 'dark' : 'light'};`;
    if (from === bodyStyle) add(body, 'background:none;');
    // Said of body, it is the window that cuts off what is too large.
    if (rootStyle.overflowX === 'visible' && rootStyle.overflowY === 'visible') add(body, 'overflow:visible;');
    // Where html has its body: with room or a line around it, narrower than the window, or as the only part of a grid.
    // A transformed root needs its original box for the origin, percentage shifts
    // and the placement of its children. Its bounding rectangle already includes
    // the transform. Keep the canvas background outside that box.
    const box = transformed ? { left: root.offsetLeft, top: root.offsetTop, width: root.offsetWidth, height: root.offsetHeight } : root.getBoundingClientRect();
    const px = (name: string): number => parseFloat(rootStyle.getPropertyValue(name)) || 0;
    const [x0, y0] = transformed ? [box.left, box.top] : [box.left + scrollX, box.top + scrollY];
    if (wrapped) {
      // On the empty reference element even the default origin computes to 0 0.
      page.setAttribute('style', styleOf(rootStyle) + `transform-origin:${rootStyle.transformOrigin};perspective-origin:${rootStyle.perspectiveOrigin};background:none;filter:none;opacity:1;overflow:visible;` + (rootStyle.display === 'block' ? 'display:flow-root;' : ''));
      page.append(body);
    } else if (/^(absolute|fixed)$/.test(bodyStyle.position)) { /* that goes by the window */ } else if (/^(block|flow-root)$/.test(rootStyle.display)) {
      const [left, top, right] = [x0 + px('border-left-width') + px('padding-left'), y0 + px('border-top-width') + px('padding-top'), width - x0 - box.width + px('border-right-width') + px('padding-right')];
      ground.style.cssText += `box-sizing:border-box;padding:${Math.max(0, top)}px ${Math.max(0, right)}px 0 ${Math.max(0, left)}px;`;
    } else {
      // Without what moves it from there, which its copy does as well.
      const was = getAttribute.call(document.body, 'style');
      const moved = bodyStyle.position === 'relative' || ['transform', 'translate', 'rotate', 'scale'].some((p) => !/^(none|)$/.test(bodyStyle.getPropertyValue(p)));
      if (moved) for (const [name, value] of [['transition', 'none'], ['inset', 'auto'], ['transform', 'none'], ['translate', 'none'], ['rotate', 'none'], ['scale', 'none']] as const) document.body.style.setProperty(name, value, 'important');
      const at = document.body.getBoundingClientRect();
      if (moved) { if (was === null) document.body.removeAttribute('style'); else setAttribute.call(document.body, 'style', was); }
      ground.style.direction = 'ltr';
      // What is in a grid keeps the margins of its own parts within it.
      add(body, `margin:${at.top + scrollY}px auto 0 ${at.left + scrollX}px;${bodyStyle.display === 'block' ? 'display:flow-root;' : ''}`);
    }
    // The ground is all over the page, and yet begins and is as large as html, or as the window where it stands still.
    const sheet = document.createElement('div');
    sheet.style.cssText = 'all:initial;position:absolute;z-index:-2;box-sizing:border-box;border:0 solid transparent;';
    const high = Math.max(full, innerHeight);
    const area = from.backgroundAttachment.startsWith('fixed') ? { ...taken, width: innerWidth, height: innerHeight } : { left: x0, top: y0, width: box.width, height: box.height };
    const within = from.backgroundAttachment.startsWith('fixed') || from.backgroundOrigin.startsWith('border-box') ? 0 : 1;
    const edge = (side: string): number => within * (px(`border-${side}-width`) + (from.backgroundOrigin.startsWith('content-box') ? px(`padding-${side}`) : 0));
    const [l, t] = [area.left + edge('left'), area.top + edge('top')];
    const [r, b] = [width - area.left - area.width + edge('right'), high - area.top - area.height + edge('bottom')];
    sheet.style.cssText += `left:${Math.min(0, l)}px;top:${Math.min(0, t)}px;width:${width - Math.min(0, l) - Math.min(0, r)}px;height:${high - Math.min(0, t) - Math.min(0, b)}px;border-width:${[t, r, b, l].map((one) => `${Math.max(0, one)}px`).join(' ')};`;
    for (const p of ['background-color', 'background-image', 'background-size', 'background-position', 'background-repeat', 'background-blend-mode']) sheet.style.setProperty(p, from.getPropertyValue(p));
    ground.append(sheet);
    if (!wrapped && ['top', 'right', 'bottom', 'left'].some((side) => px(`border-${side}-width`))) {
      const line = document.createElement('div');
      line.style.cssText = `all:initial;position:absolute;z-index:-1;box-sizing:border-box;left:${x0}px;top:${y0}px;width:${box.width}px;height:${box.height}px;`;
      for (const p of props) if (/^border-/.test(p)) line.style.setProperty(p, rootStyle.getPropertyValue(p));
      ground.append(line);
    }
    // Some pages become dark by this.
    for (const p of ['filter', 'opacity']) ground.style.setProperty(p, rootStyle.getPropertyValue(p));
    ground.append(wrapped ? page : body);
    const whole = document.createElement('div');
    // Language affects case conversion and hyphenation. The serialized tree
    // has no html element to inherit it from, even when the root has no box.
    if (root.hasAttribute('lang')) whole.lang = root.lang;
    whole.style.cssText = 'all:initial;display:block;position:relative;';
    whole.append(ground);
    if (front.length) {
      const over = document.createElement('div');
      over.style.cssText = 'all:initial;position:absolute;left:0;top:0;width:0;height:0;z-index:2147483647';
      over.append(...front.sort((a, b) => a.at - b.at).flatMap((one) => one.all));
      // Beside the page: what is done to all of it is not done to them.
      whole.append(over);
    }
    // How large the pictures are that stand still. What is from elsewhere is read once, for this and to be put in, in the time there is for all.
    const there = new Map<string, string | null>();
    const sized = new Map<string, { width: number; height: number }>();
    await each([...new Set(still.flatMap((one) => one.urls))], async (url) => {
      let data: string | null = url;
      if (url.startsWith('https:')) {
        data = null;
        there.set(url, null);
        if (kept.has(new URL(url).host)) return; // that has been said
        try { const file = await take(url); if (file) data = dataOf(file.bytes, file.type); } catch { without.push(url.slice(0, 300)); }
        there.set(url, data);
      }
      if (data === null) return;
      const own = new Image();
      await new Promise((ok) => { own.onload = own.onerror = ok; own.src = data; });
      if (own.naturalWidth && own.naturalHeight) sized.set(url, { width: own.naturalWidth, height: own.naturalHeight });
    });
    for (const one of still) one.place((url) => sized.get(url));
    let xml = new XMLSerializer().serializeToString(whole);
    // The picture is a document of its own: what only this one has an address for goes into it.
    const got = new Map<string, string>();
    const made = 'a picture or font that a script made';
    const own = /blob:[^"'()\s&<>]+/g;
    await each([...new Set(xml.match(own))], async (url) => {
      try { const file = await take(url); if (file) got.set(url, dataOf(file.bytes, file.type)); } catch (e) { if (e instanceof Error && e.message === 'too large' && !without.includes(made)) without.push(made); /* else its page has let it go */ }
    });
    xml = xml.replace(own, (url) => (got.has(url) ? put(got.get(url)!, url, made) : url));
    // Nor does a picture load anything from elsewhere. What the page has from there goes into it, where the host lets a page read it.
    const remote = /((?:\s(?:src|poster)="|<image\b[^>]*\s(?:xlink:)?href="|url\((?:&quot;|["'])?))(https:\/\/[^"'()\s<>]*?)(?=&quot;|["')])/g;
    const plainly = (as: string): string => as.replace(/&amp;/g, '&');
    await each([...new Set([...xml.matchAll(remote)].map((m) => m[2]!))], async (as) => {
      const url = plainly(as);
      const had = there.get(url);
      if (had) got.set(as, had);
      if (had !== undefined) return;
      try {
        if (kept.has(new URL(url).host)) return; // that has been said
        const file = await take(url);
        if (file) got.set(as, dataOf(file.bytes, file.type));
      } catch { without.push(url.slice(0, 300)); }
    });
    xml = xml.replace(remote, (whole, before: string, as: string) => (got.has(as) ? before + put(got.get(as)!, as, plainly(as).slice(0, 300)) : whole));
    // Characters that XML has no place for, not even written out.
    // eslint-disable-next-line no-control-regex
    xml = xml.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 ${top} ${width} ${height}"><foreignObject x="0" y="0" width="${width}" height="${Math.max(full, innerHeight)}">${xml}</foreignObject></svg>`;
    const img = new Image();
    await new Promise<void>((ok, no) => {
      img.onload = () => ok();
      img.onerror = () => no(new Error('the page could not be drawn'));
      img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    });
    await wait(60); // pictures inside it are ready a moment later
    const c = document.createElement('canvas');
    c.width = width;
    c.height = height;
    const x = c.getContext('2d')!;
    x.fillStyle = paper;
    x.fillRect(0, 0, width, height);
    x.drawImage(img, 0, 0);
    return { picture: c.toDataURL('image/png'), width, height, full, without: without.slice(0, 20) };
  };

  /** A click from code bypasses hit testing. First find a point a user could reach in this frame. */
  const reachable = (el: Element): boolean => {
    // From one tree out, a hit on a component's contents is a hit on its host.
    const path: [Document | ShadowRoot, Element][] = [];
    for (let target = el;;) {
      if (target.matches(':disabled, [disabled]') || target.closest('[hidden], [inert], [aria-disabled="true" i], [aria-hidden="true" i]')) return false;
      const tree = target.getRootNode();
      if (tree === document) { path.push([document, target]); break; }
      if (!(tree instanceof ShadowRoot)) return false;
      path.push([tree, target]);
      target = tree.host;
    }
    if (getComputedStyle(el).pointerEvents === 'none' || el.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) === false) return false;
    let box = el.getBoundingClientRect();
    if (!box.width || !box.height) return false;
    // A control can be in the window but outside its panel. Work outwards from it,
    // moving only user-scrollable axes (scrollIntoView would move overflow:hidden too).
    const above = (child: Element): Element | null => {
      const parent = child.parentElement;
      if (!parent) return (child.getRootNode() as ShadowRoot).host;
      // assignedSlot hides slots in a closed component, even when they scroll with its contents.
      const inside = insides.get(parent);
      if (inside?.mode === 'closed') {
        for (const slot of inside.querySelectorAll('slot')) if (slot.assignedElements().includes(child)) return slot;
      }
      return child.assignedSlot ?? parent;
    };
    for (let panel = above(el); panel && panel !== document.documentElement; panel = above(panel)) {
      if (panel === document.scrollingElement) break;
      const css = getComputedStyle(panel);
      const y = /auto|scroll/.test(css.overflowY) && panel.scrollHeight > panel.clientHeight;
      const x = /auto|scroll/.test(css.overflowX) && panel.scrollWidth > panel.clientWidth;
      if (!y && !x) continue;
      const rect = panel.getBoundingClientRect();
      const top = rect.top + panel.clientTop, left = rect.left + panel.clientLeft;
      const dy = y && (box.top < top || box.bottom > top + panel.clientHeight) ? box.top - top + (box.height - panel.clientHeight) / 2 : 0;
      const dx = x && (box.left < left || box.right > left + panel.clientWidth) ? box.left - left + (box.width - panel.clientWidth) / 2 : 0;
      if (!dy && !dx) continue;
      panel.scrollBy({ behavior: 'instant', top: dy, left: dx });
      box = el.getBoundingClientRect();
    }
    const down = box.bottom <= 0 || box.top >= innerHeight;
    const across = box.right <= 0 || box.left >= innerWidth;
    if (down || across) {
      // The page itself can have scrolling disabled too.
      const root = getComputedStyle(document.documentElement);
      const viewport = root.overflow === 'visible' ? getComputedStyle(document.body) : root;
      if ((down && /hidden|clip/.test(viewport.overflowY)) || (across && /hidden|clip/.test(viewport.overflowX))) return false;
      scrollBy({ behavior: 'instant', top: down ? box.top + (box.height - innerHeight) / 2 : 0, left: across ? box.left + (box.width - innerWidth) / 2 : 0 });
    }
    for (const rect of el.getClientRects()) {
      const left = Math.max(0, rect.left), right = Math.min(innerWidth, rect.right);
      const top = Math.max(0, rect.top), bottom = Math.min(innerHeight, rect.bottom);
      if (left >= right || top >= bottom) continue;
      // A label or icon inside the control can receive the click. Try the sides
      // too, since an overlay may cover only the middle.
      for (const [x, y] of [[.5, .5], [.15, .15], [.85, .15], [.15, .85], [.85, .85]] as const) {
        const px = left + x * (right - left), py = top + y * (bottom - top);
        if (path.every(([tree, target]) => {
          const hit = tree.elementFromPoint(px, py);
          return target === el ? el.contains(hit) : hit === target;
        })) return true;
      }
    }
    return false;
  };
  /** Presses each button once, so that what fails only then shows. Nothing it does can leave the frame. */
  const press = async (): Promise<number> => {
    const seen = new Set<Element>();
    const end = performance.now() + 4000;
    const find = (tree: Document | ShadowRoot): Element | undefined => {
      const walk = document.createTreeWalker(tree, NodeFilter.SHOW_ELEMENT);
      for (let el = walk.nextNode(); el instanceof Element; el = walk.nextNode()) {
        if (!seen.has(el) && el.matches('button, [role=button], [onclick], input[type=button], input[type=submit], summary') && reachable(el)) return el;
        const inside = insides.get(el) ?? el.shadowRoot;
        if (inside) {
          const next = find(inside);
          if (next) return next;
        }
      }
    };
    // Asked for anew each time: one can bring up others.
    for (let next: Element | undefined; seen.size < 40 && performance.now() < end; seen.add(next)) {
      next = find(document);
      if (!next) break;
      pressing = (next.getAttribute('aria-label') || next.textContent || (next as HTMLInputElement).value || next.id || next.tagName).replace(/\s+/g, ' ').trim().slice(0, 40);
      // SVG controls can handle a click but have no HTMLElement.click() method.
      if (next instanceof HTMLElement) HTMLElement.prototype.click.call(next);
      else next.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, composed: true, view: window }));
      await wait(40);
    }
    await wait(300);
    pressing = '';
    return seen.size;
  };

  addEventListener('message', (e) => {
    if (e.source !== app) return;
    const ask = e.data as { cascadePreview?: number; t?: string; id?: number; screen?: number; part?: string };
    if (ask?.cascadePreview !== 1) return;
    if (ask.t === 'go') follow(encodeURIComponent(String(ask.part)), 'instant');
    if (ask.t === 'pick') { picking = true; }
    if (ask.t === 'unpick') { picking = false; unmark(); }
    if (ask.t === 'try') void press().then((count) => say({ t: 'tried', id: ask.id, count }));
    if (ask.t === 'draw') {
      const full = Math.max(document.documentElement.scrollHeight, document.body.scrollHeight);
      const screens = Math.max(1, Math.ceil((full - 8) / innerHeight));
      const screen = Math.min(screens, Math.max(1, ask.screen ?? 1));
      const top = (screen - 1) * innerHeight;
      draw(top, Math.max(64, Math.min(innerHeight, screens === 1 ? innerHeight : full - top))).then(
        (d) => say({ t: 'drawn', id: ask.id, ...d, screens, screen }),
        (err: unknown) => say({ t: 'drawn', id: ask.id, error: text(err) }),
      );
    }
  });
  // A picture from a host that never answers would keep it from ever being loaded. By then it is taken as it stands.
  let there = false;
  const ready = (): void => { if (there || !document.body) return; there = true; clearInterval(late); say({ t: 'loaded', title: document.title.slice(0, 200) }); };
  const begun = performance.now();
  const late = setInterval(() => { if (performance.now() - begun > 8_000) ready(); }, 500);
  addEventListener('load', ready);
}

/** In a check nobody scrolls: what would only appear on the way down is there at once. */
function atOnce(): void {
  // A 3D scene is gone from its canvas once it has been shown, unless it is kept from the beginning. The picture is taken later.
  const { getContext } = HTMLCanvasElement.prototype;
  HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, kind: string, how?: object) {
    return getContext.call(this, kind, /webgl/.test(kind) ? { ...how, preserveDrawingBuffer: true } : how);
  } as typeof getContext;
  // No class: a compiler could put a helper into it that the page does not have.
  window.IntersectionObserver = function (this: object, fn: IntersectionObserverCallback) {
    const self = Object.assign(this, {
      observe(el: Element): void {
        const box = el.getBoundingClientRect();
        setTimeout(() => fn([{ target: el, isIntersecting: true, intersectionRatio: 1, boundingClientRect: box, intersectionRect: box, rootBounds: null, time: performance.now() } as IntersectionObserverEntry], self as unknown as IntersectionObserver), 0);
      },
      unobserve() { /* it is told once */ }, disconnect() { /* nothing goes on */ }, takeRecords: () => [],
    });
    return self;
  } as unknown as typeof IntersectionObserver;
}

export const harness = (input: HarnessInput): string => `(${run.toString()})(${JSON.stringify(input).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')});`;
/** For a page that is only looked at once (frame.ts checkPage). */
export const showAll = (): string => `<script>(${atOnce.toString()})();</script>`;
