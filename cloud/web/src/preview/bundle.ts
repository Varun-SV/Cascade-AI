// A website that lies in the sandbox, as one page that needs nothing else: its stylesheets,
// scripts and pictures are put into the HTML. The preview runs it in a frame that can reach
// neither the app nor the network (frame.ts), so there is no server it could ask for them.

// The build without eval and without WebAssembly: it only reads, and the app's own rules allow it.
import { parse } from 'es-module-lexer/js';
import type { SandboxFile } from '../sandbox/sandbox.js';
import { isGiven } from '../../../../src/core/given-files.js';
import { inCircle, Modules, standIn, telling } from './circle.js';
import { resolveRef, siteResolver } from '../../../../src/workspace/site-paths.js';
import { digest } from './digest.js';
import { harness, type HarnessInput } from './harness.js';
import { parsePage } from './parse.js';

/** The address a previewed page believes to be at. There is none: without it, its links would be the app's. */
export const SITE = 'https://site.invalid/';
/**
 * What makes a frame, as it stands in HTML or XML. A page in the preview has none: one brings a page of its
 * own, with all that harness.ts took from this one. Their addresses could not be loaded in any case.
 */
const FRAMES = '<(\\/?)(?:[\\w.-]+:)?(?:iframe|frameset|frame|object|embed|portal|fencedframe)(?![\\w-])';
/** The most a page may weigh with all it uses. */
export const MAX_SITE_BYTES = 24 * 1024 * 1024;
/** The most it may grow to: a file counts as often as it is used, and each use is copied into the page. */
/** The most names of files looked for in one script. */
const MAX_NAMES = 5_000;
const MAX_MADE_BYTES = 64 * 1024 * 1024;
const MAX_USES = 5000;
/** Up to here a page's scripts get all pictures of a folder that the page names: many put the rest together from parts. */
const ALL_PICTURES_BYTES = 4 * 1024 * 1024;
/** The most text files handed to the page for its own fetch(). */
const MAX_DATA_BYTES = 2 * 1024 * 1024;

export interface SitePage {
  html: string;
  /** What the page names and the sandbox does not have. */
  missing: string[];
  /** It has to be built first (TypeScript, JSX, packages), or a server fills it in: opened like this it says nothing of itself. */
  unbuilt: boolean;
  /**
   * All files that are in it: what it could send to a host that it may load from. A file of the user's is
   * named here as they gave it, also where the page has a copy of it by another name.
   */
  files: string[];
  /** Those of them that are the user's, by name. */
  theirs: string[];
  /** The fingerprints of those that are the user's: a yes to a host stands for these, not for whatever has their name later. */
  own: string[];
  /** The names that a link can lead to within it: `about.html#team`. */
  parts: string[];
}

export interface SiteSource {
  files: readonly SandboxFile[];
  /** Former locations for missing-file reports. Never used to read files. */
  former?: ReadonlySet<string>;
  read(path: string): Promise<Uint8Array>;
  /**
   * What the user gave (sandbox.ts). Without it nobody can say, as in a folder of theirs: then every picture and all
   * data in the page count as their own, and only its HTML, styles and scripts do not.
   */
  given?(): Promise<ReadonlyMap<string, string>>;
  /** Throws once the files are no longer those that were listed. Then nothing more is read: that could start a sandbox anew that is over. */
  check?(): void;
}

const MIME: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', svg: 'image/svg+xml', ico: 'image/x-icon',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf', mp4: 'video/mp4', webm: 'video/webm', mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg',
  wasm: 'application/wasm', glb: 'model/gltf-binary', gltf: 'model/gltf+json', pdf: 'application/pdf', vtt: 'text/vtt',
  css: 'text/css', js: 'text/javascript', mjs: 'text/javascript', json: 'application/json',
};
const extension = (path: string): string => /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase() ?? '';
/** Pictures, sounds and fonts. */
const isPicture = (path: string): boolean => /^(image|video|audio|font)\//.test(MIME[extension(path)] ?? '');
const isData = (path: string): boolean => /\.(json|csv|tsv|txt|md|xml|svg|html?|geojson)$/i.test(path);
/** The JavaScript MIME types in the HTML standard, including legacy aliases. */
const JAVASCRIPT_TYPE = /^(?:(?:application|text)\/(?:x-)?(?:javascript|ecmascript)|text\/(?:javascript1\.[0-5]|jscript|livescript))$/;

/** Other files that name some: a 3D model its parts and pictures, a playlist its pieces, a drawn font its letters. */
const isList = (path: string): boolean => /\.(gltf|obj|mtl|dae|fnt|atlas|tmx|m3u8?|mpd|ya?ml|toml|webmanifest)$/i.test(path);
/** The words of one that may name others. A model is mostly numbers. */
function namesIn(path: string, text: string): string {
  if (/\.gltf$/i.test(path)) {
    try {
      const all = JSON.parse(text) as { buffers?: Array<{ uri?: unknown }>; images?: Array<{ uri?: unknown }> };
      return JSON.stringify([...all.buffers ?? [], ...all.images ?? []].map((one) => one.uri).filter((uri) => typeof uri === 'string' && !uri.startsWith('data:')));
    } catch { return ''; }
  }
  if (/\.obj$/i.test(path)) return (text.match(/^mtllib .*$/gm) ?? []).join('\n');
  if (/\.dae$/i.test(path)) return (text.match(/<init_from>[^<]*/g) ?? []).join('\n');
  return text;
}

const isOwn = (p: string): boolean => !/(^|\/)(node_modules|\.[^/]+|site-packages|__pycache__)\//.test(p);

/**
 * What a page asks for by the words of it and its scripts. The sandbox holds more than the site: files of the
 * user, and of other work. `exactly`: its path is there. `file`: or its name without the ending. `folder`: one it lies in is, with a / or as a word of its own.
 */
export function namedBy(words: string, entry: string): { exactly(path: string): boolean; file(path: string): boolean; folder(path: string): boolean } {
  const from = entry.split('/').slice(0, -1);
  const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Where a path begins: not in the middle of another one, or of an address.
  const said = new Map<string, boolean>();
  const says = (what: string, then = '', before = `(?:^|[^\\w./%-]|\\./|["'\`(=\\s]/)`): boolean => {
    const key = `${before}\n${what}\n${then}`;
    let yes = said.get(key);
    if (yes === undefined) {
      const coded = encodeURI(what);
      // The plain search first: there may be thousands of files, and few are named.
      yes = (words.includes(what) || words.includes(coded)) && new RegExp(`${before}(?:${literal(what)}|${literal(coded)})${then}`).test(words);
      said.set(key, yes);
    }
    return yes;
  };
  /** As it stands in the sandbox, and as it is from the page, without the steps up. */
  const ways = (path: string): string[] => {
    const to = path.split('/');
    let same = 0;
    while (same < from.length && same < to.length - 1 && from[same] === to[same]) same++;
    return [...new Set([path, to.slice(same).join('/')])];
  };
  return {
    exactly: (path) => ways(path).some((way) => says(way)),
    // Beside the page also without its ending, as a word of its own: `name + '.png'`.
    file: (path) => ways(path).some((way) => says(way) || (!way.includes('/') && !isGiven(path) && says(way.replace(/\.[^.]+$/, ''), '["\'`]', '["\'`]'))),
    folder: (path) => ways(path).some((way) => {
      const parts = way.split('/').slice(0, -1);
      return parts.some((_, n) => says(parts.slice(0, n + 1).join('/'), '["\'`/]'));
    }),
  };
}

/** Pages of the sandbox to show: what is a page, not what a package brought along. */
export function sitePages(files: readonly SandboxFile[]): string[] {
  const depth = (p: string) => p.split('/').length;
  return files.map((f) => f.path)
    .filter((p) => /\.html?$/i.test(p) && isOwn(p))
    .sort((a, b) => Number(!/(^|\/)index\.html?$/i.test(a)) - Number(!/(^|\/)index\.html?$/i.test(b)) || depth(a) - depth(b) || a.localeCompare(b));
}

/** The page a link leads to, by its path without the site's address: a page, a folder with one, or the site's root (''). */
export const pageFor = (pages: readonly string[], path: string): string | undefined =>
  (path ? [path, `${path}/index.html`, `${path}/index.htm`, `${path}.html`, `${path}.htm`] : ['index.html', 'index.htm']).find((p) => pages.includes(p));

export { resolveRef };

/** A failed load can also be a corrupt file or a blocked URL. Only a local
 * path absent from the file list counts as missing. Never read it to find out. */
export function missingFiles(entry: string, files: SiteSource['files'], bundled: string[], failed: readonly string[] = [], former?: ReadonlySet<string>): string[] {
  if (!failed.length) return bundled;
  const listed = new Set(files.map((file) => file.path));
  const find = siteResolver(entry, listed, former);
  const missing = new Set(bundled);
  for (const ref of failed) {
    const path = find(ref);
    if (path && !listed.has(path)) missing.add(path);
  }
  return [...missing].slice(0, 20);
}

/** Quoted CSS strings can contain escaped quotes and line continuations. An
 * unquoted URL can also contain an escaped bracket or space, including the
 * optional whitespace terminating up to six hexadecimal digits. */
// Match ordinary text in runs so long data URLs do not use a stack frame per character.
const CSS_STRING = /"[^"\\\r\n\f]*(?:\\(?:\r\n|[\s\S])[^"\\\r\n\f]*)*"|'[^'\\\r\n\f]*(?:\\(?:\r\n|[\s\S])[^'\\\r\n\f]*)*'/;
const CSS_BARE = /(?=[^"'()\s])[^"'()\\\s]*(?:\\(?:[a-f\d]{1,6}(?:\r\n|[ \t\r\n\f])|[^\r\n\f])[^"'()\\\s]*)*/;
// Consume a comment or string as a whole before matching the next resource.
// Only an actual resource supplies captures, including its own quoted name.
const outside = (pattern: string) => new RegExp(String.raw`${CSS_STRING.source}|\/\*[\s\S]*?(?:\*\/|$)|${pattern}`, 'gi');
const urlToken = String.raw`url\(\s*(${CSS_STRING.source}|${CSS_BARE.source})\s*\)`;
const CSS_URL = outside(urlToken);
const CSS_IMPORT = outside(String.raw`@import\s+(?:${urlToken}|(${CSS_STRING.source}))([^;{}]{0,1000})(?:;|$)`);
function* cssTokens(text: string, pattern: RegExp): Generator<RegExpMatchArray> {
  for (const m of text.matchAll(pattern)) if (m[1] !== undefined || m[2] !== undefined) yield m;
}
/** A choice of pictures by the screen. In it, an address may stand in quotes alone, which is the same as within url(). What stands in type() is none. */
const CSS_SET = outside(String.raw`(image-set\((?:[^()"']|${CSS_STRING.source}|\((?:[^()"']|${CSS_STRING.source}|\([^()]*\))*\))*\))`);
const CSS_CHOICE = outside(String.raw`([(,]\s*)(${CSS_STRING.source})`);
const inSets = (css: string): string => !/image-set\(/i.test(css) ? css : css.replace(CSS_SET, (all, set?: string) => !set ? all : set.replace(CSS_CHOICE, (whole, before: string, name: string, at: number) =>
  (!name || /(?:type|url)$/i.test(set.slice(0, at)) ? whole : `${before}url(${name})`)));

const unquote = (token: string): string => /^["']/.test(token) ? token.slice(1, -1) : token;
/** Resolve the decoded name but keep the original spelling for external URLs. */
const cssRef = (token: string): string => unquote(token).replace(/\\(?:([a-f\d]{1,6})(?:\r\n|[ \t\r\n\f])?|\r\n|[\r\n\f]|([\s\S]))/gi, (_, hex?: string, literal?: string) => {
  if (!hex) return literal ?? '';
  const point = parseInt(hex, 16);
  return !point || point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff) ? '\ufffd' : String.fromCodePoint(point);
});

/** What stands behind an `@import`'s address, as rules around the sheet: its layer, what must be supported, and for which media. */
export function aroundImport(rest: string, sheet: string): string {
  let left = rest.trim();
  let layer: string | null = null;
  let supports = '';
  /** What is in the brackets that `left` has at `from`. */
  const inside = (from: number): string => {
    let depth = 0;
    for (let i = from; i < left.length; i++) {
      if (left[i] === '(') depth++;
      if (left[i] === ')' && --depth === 0) return left.slice(from + 1, i);
    }
    return left.slice(from + 1);
  };
  if (/^layer\(/i.test(left)) { layer = inside(5).trim(); left = left.slice(5 + inside(5).length + 2).trim(); }
  else if (/^layer(?=\s|$)/i.test(left)) { layer = ''; left = left.slice(5).trim(); }
  if (/^supports\(/i.test(left)) { supports = inside(8).trim(); left = left.slice(8 + inside(8).length + 2).trim(); }
  let out = sheet;
  if (layer !== null) out = `@layer ${layer}{${out}}`;
  // One declaration alone stands in brackets, a condition has its own.
  if (supports) out = `@supports ${/^[\w-]+\s*:/.test(supports) ? `(${supports})` : supports}{${out}}`;
  return left ? `@media ${left}{${out}}` : out;
}

/** The pictures of a `srcset`. An address runs to the next space, commas in it included, but not those at its end. */
export function candidates(srcset: string): Array<{ ref: string; size: string }> {
  const out: Array<{ ref: string; size: string }> = [];
  let rest = srcset;
  for (;;) {
    rest = rest.replace(/^[\s,]+/, '');
    const word = /^\S+/.exec(rest)?.[0];
    if (!word) return out;
    rest = rest.slice(word.length);
    const ref = word.replace(/,+$/, '');
    if (ref !== word) { out.push({ ref, size: '' }); continue; }
    const size = /^[^,]*/.exec(rest)![0];
    rest = rest.slice(size.length);
    out.push({ ref, size: size.trim() });
  }
}

/** The address that a file of the site believes to be at. */
const siteUrl = (path: string): string => new URL(SITE + path.replace(/[%?#]/g, encodeURIComponent)).href;

/** Stands in the page where what the site kept goes (hosts.ts withKept). In quotes, it can be nowhere else before that. */
export const KEPT_HERE = 'cascade-kept-here';
/** Which file an element's address was, for a script that asks (harness.ts). */
const FILE_MARK = 'data-cascade-file';
/** Says on an element of the page which file it has, and how that was written there if not by its path alone: `widget.js?theme=dark`. */
function markFile(el: Element, path: string, ref: string, entry: string): void {
  el.setAttribute(FILE_MARK, path);
  const folder = entry.replace(/[^/]*$/, '');
  if (ref !== (path.startsWith(folder) ? path.slice(folder.length) : `/${path}`)) el.setAttribute(`${FILE_MARK}-as`, ref);
}

/** What importsOf says for `import.meta.url`. */
const OWN = '';

/** Without the spaces and comments that `code` begins with. Step by step: a pattern for this can take for ever on a page made for it. */
function afterNotes(code: string): string {
  let at = 0;
  for (;;) {
    while (at < code.length && /\s/.test(code[at]!)) at++;
    const end = code.startsWith('/*', at) ? code.indexOf('*/', at + 2) + 2 : code.startsWith('//', at) ? code.indexOf('\n', at) + 1 : 0;
    if (end <= at) return code.slice(at);
    at = end;
  }
}

/** What importsOf says for a name that the script makes itself: import(name). */
const MADE = '(';

/** Where a script names another module by plain text, and what it says there: `from` to `to`, quotes included. Or its own address (OWN), or a name that is only there when it runs (MADE). Null: it is no JavaScript. */
function importsOf(code: string): Array<{ from: number; to: number; ref: string; attributes?: boolean; resolve?: boolean }> | null {
  if (!/\b(import|from)\b/.test(code)) return [];
  const out: Array<{ from: number; to: number; ref: string; attributes?: boolean; resolve?: boolean }> = [];
  try {
    for (const { s, e, d, a, n } of parse(code)[0]) {
      if (d === -2) {
        const own = /^\s*\.\s*(url|resolve)(?![\w$])/.exec(code.slice(e, e + 100));
        if (own) out.push({ from: s, to: e + own[0].length, ref: OWN, resolve: own[1] === 'resolve' });
        continue;
      }
      const from = d === -1 ? s - 1 : s;
      const to = d === -1 ? e + 1 : e;
      // The lexer decodes JavaScript escapes. Keep the source offsets so the
      // replacement covers the original quoted literal, including its escapes.
      if (n !== undefined) { out.push({ from, to, ref: n, attributes: a >= 0 }); continue; }
      // Notes for a bundler may stand before it: import(/* name */ './a.js').
      const text = afterNotes(code.slice(from, to));
      const said = /^(["'`])([^"'`\\\n$]+)\1/.exec(text);
      if (said && !afterNotes(text.slice(said[0].length))) out.push({ from, to, ref: said[2]!, attributes: a >= 0 });
      else if (d >= 0 && text) out.push({ from, to, ref: MADE });
    }
  } catch { return null; /* It is broken, and will say so where it runs. */ }
  return out;
}

function dataUrl(bytes: Uint8Array, mime: string): string {
  let raw = '';
  for (let i = 0; i < bytes.length; i += 0x8000) raw += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${mime};base64,${btoa(raw)}`;
}
/**
 * Text for the inside of an inline <script>: nothing in it may end the element, or keep it from ending, as `<!--`
 * with a later `<script` does. That mark itself stays: old pages begin their scripts with it, as a comment.
 * Written as a number, a letter means the same in a text, a pattern, a name and in JSON.
 */
const inScript = (text: string): string => {
  const safe = text.replace(/<\/(script)/gi, '<\\/$1');
  return safe.includes('<!--') ? safe.replace(/<(s)(?=cript)/gi, (_, s: string) => `<\\u00${s.charCodeAt(0).toString(16)}`) : safe;
};

export async function bundlePage(entry: string, source: SiteSource, most = MAX_MADE_BYTES): Promise<SitePage> {
  const sizes = new Map(source.files.map((f) => [f.path, f.size]));
  const find = siteResolver(entry, sizes, source.former);
  const missing = new Set<string>();
  const cache = new Map<string, Promise<Uint8Array>>();
  let weight = 0;
  let made = 0;
  let written = 0;
  const tooLarge = () => new Error('This page uses its files so often that it grows too large for a preview.');
  /** Each text that goes into the page, as long as it is there: also the same one again. */
  const put = (text: string): string => {
    written += text.length;
    if (written > most) throw tooLarge();
    return text;
  };
  let uses = 0;
  const bytesOf = (path: string): Promise<Uint8Array> => {
    made += sizes.get(path) ?? 0;
    if (++uses > MAX_USES || made > most) throw tooLarge();
    let got = cache.get(path);
    if (!got) {
      weight += sizes.get(path) ?? 0;
      if (weight > MAX_SITE_BYTES) throw new Error(`This page uses more than ${MAX_SITE_BYTES / 1024 / 1024} MB of files, too much for a preview.`);
      source.check?.();
      got = source.read(path).then((bytes) => { source.check?.(); return bytes; });
      cache.set(path, got);
    }
    return got;
  };
  const textOf = async (path: string): Promise<string> => new TextDecoder().decode(await bytesOf(path));
  /** A file as an address of its own. Null: it is elsewhere, or not there. */
  const asData = async (ref: string, base: string): Promise<string | null> => {
    const path = find(ref, base);
    if (path === null) return null;
    if (!sizes.has(path)) { missing.add(path); return null; }
    // With the part of it that is meant: `icons.svg#check`.
    return put(dataUrl(await bytesOf(path), MIME[extension(path)] ?? 'application/octet-stream')) + (/#.*$/s.exec(ref.trim())?.[0] ?? '');
  };

  const replaceAll = async (text: string, re: RegExp, swap: (m: RegExpMatchArray) => Promise<string>): Promise<string> => {
    let out = '';
    let at = 0;
    for (const m of cssTokens(text, re)) { out += text.slice(at, m.index) + await swap(m); at = m.index! + m[0].length; }
    return out + text.slice(at);
  };
  /** `//host/a.png` takes its scheme from where it stands. What is given as data has none, so it is written out. */
  const inFull = (ref: string, raw = ref): string => (/^\s*\/\//.test(ref) ? `https:${raw.trim()}` : raw);
  const css = async (text: string, base: string, seen: readonly string[] = []): Promise<string> => {
    const own = inSets(text);
    const imports: Array<{ from: number; to: number; keep?: string; inner?: string; rest?: string }> = [];
    for (const m of cssTokens(own, CSS_IMPORT)) {
      const at = { from: m.index!, to: m.index! + m[0].length };
      const token = m[1] ?? m[2]!;
      const ref = cssRef(token);
      const path = find(ref, base);
      if (path === null) { imports.push({ ...at, keep: m[0].replace(unquote(token), (raw) => inFull(ref, raw)) }); continue; }
      if (!sizes.has(path)) missing.add(path);
      // One in a circle is there already.
      if (seen.includes(path) || !sizes.has(path)) imports.push({ ...at, keep: '' }); else imports.push({ ...at, inner: await css(await textOf(path), path, [...seen, path]), rest: m[3]! });
    }
    // An import counts only before all rules. So where one leads elsewhere, here or further within, none is put in as rules.
    const elsewhere = imports.some(({ keep, inner }) => Boolean(keep) || (inner && /@import\b/i.test(inner) && !cssTokens(inner, CSS_IMPORT).next().done));
    let whole = '';
    let done = 0;
    for (const { from, to, keep, inner, rest } of imports) {
      whole += own.slice(done, from) + (keep ?? put(elsewhere ? `@import url("${dataUrl(new TextEncoder().encode(inner), 'text/css')}")${rest};` : aroundImport(rest!, inner!)));
      done = to;
    }
    whole += own.slice(done);
    return replaceAll(whole, CSS_URL, async (m) => {
      const ref = cssRef(m[1]!);
      const url = await asData(ref, base);
      // A decoded fragment must stay inside both the CSS string and the style element.
      return url ? `url("${url.replace(/["\\<\r\n\f]/g, (c) => '\\' + c.charCodeAt(0).toString(16) + ' ')}")` : m[0].replace(unquote(m[1]!), (raw) => inFull(ref, raw));
    });
  };

  /** A stylesheet with all that it uses, as an address. */
  const sheets = new Map<string, string>();
  const sheet = async (path: string): Promise<string> => {
    const done = sheets.get(path) ?? dataUrl(new TextEncoder().encode(await css(await textOf(path), path, [path])), 'text/css');
    sheets.set(path, done);
    return put(done);
  };

  const doc = await parsePage(await textOf(entry));
  let unbuilt = false;
  // Marks that a server or a framework fills in. Within a script they can be anything.
  const markup = doc.documentElement.cloneNode(true) as Element;
  for (const el of markup.querySelectorAll('script')) el.remove();
  if (/\{\{|\{%|<%|<!--\?php/.test(`${markup.textContent}\n${markup.outerHTML}`)) unbuilt = true;
  type Names = Record<string, string>;
  /** As the standard compares them: a path by where it leads, any other name as it is. */
  const full = (ref: string, base: string): string => {
    if (!/^(\.{0,2}\/|[a-z][a-z0-9+.-]*:)/i.test(ref)) return ref;
    try { return new URL(ref, siteUrl(base)).href; } catch { return ref; }
  };
  // Later maps add names to the earlier ones, globally and within each scope.
  // Compare resolved URLs, retaining the first spelling for the browser's map.
  const maps = new Map<string, Map<string, [string, string]>>();
  const merge = (where: string, entries: unknown): void => {
    if (!entries || typeof entries !== 'object' || Array.isArray(entries)) return;
    const names = maps.get(where) ?? new Map<string, [string, string]>();
    for (const [name, to] of Object.entries(entries)) {
      const key = full(name, entry);
      if (typeof to === 'string' && !names.has(key)) names.set(key, [name, to]);
    }
    maps.set(where, names);
  };
  for (const el of doc.querySelectorAll('script[type="importmap" i]')) {
    el.remove();
    try {
      const all = JSON.parse(el.textContent ?? '{}') as { imports?: unknown; scopes?: Record<string, unknown> };
      merge('', all.imports);
      for (const [where, some] of Object.entries(all.scopes ?? {})) {
        try { merge(new URL(where, siteUrl(entry)).href, some); } catch { /* skip an invalid scope */ }
      }
    } catch { /* one broken map does not disable the others */ }
  }
  const imports: Names = Object.fromEntries(maps.get('')?.values() ?? []);
  maps.delete('');
  // The narrowest first.
  const scopes = Array.from(maps, ([where, names]): [string, Names] => [where, Object.fromEntries(names.values())]).sort(([a], [b]) => (a < b ? 1 : -1));
  /** Where a map leads a name, or null: by the name itself, else by the longest beginning with a / at its end. */
  const inMap = (map: Names, ref: string): string | null => {
    const all = Object.entries(map).map(([name, to]) => [full(name, entry), to] as const);
    const same = all.find(([name]) => name === ref);
    if (same) return same[1];
    const begins = all.filter(([name]) => name.endsWith('/') && ref.startsWith(name)).sort(([a], [b]) => b.length - a.length)[0];
    return begins ? begins[1] + ref.slice(begins[0].length) : null;
  };
  // The browser still applies the page's map to the rewritten name. When the
  // target also matches a key, let it do the one lookup by the original alias.
  // A computed prefix can acquire a suffix that matches an exact entry later.
  const keys = Object.keys(imports).map((key) => full(key, entry));
  const remote = (alias: string, to: string, scoped: boolean): string => {
    const url = inFull(to);
    const again = keys.some((key) => key === url || (key.endsWith('/') && url.startsWith(key)) || (alias.endsWith('/') && key.startsWith(url)));
    if (!again) return url;
    if (!scoped) return alias;
    // The original scope no longer applies to a data URL. Give its target a separate name.
    let name = `cascade-remote/${url}`;
    while (Object.hasOwn(imports, name)) name = '_' + name;
    modules[name] = url;
    return name;
  };
  /** Where the page's own map leads what a module names. `scoped`: only for modules like this one. */
  const fromMap = (ref: string, base: string, from: string): { to: string; scoped: boolean } | null => {
    const name = full(ref, base);
    for (const [where, map] of scopes) {
      const to = where === from || (where.endsWith('/') && from.startsWith(where)) ? inMap(map, name) : null;
      if (to !== null) return { to, scoped: true };
    }
    const to = inMap(imports, name);
    return to === null ? null : { to, scoped: false };
  };

  // Modules find each other by name through an import map.
  const modules: Record<string, string> = {};
  // A file can have several module instances. Keep a literal ? or # in a filename
  // separate from the suffix, and normalize spaces and non-ASCII text as a URL would.
  const moduleName = (path: string): string => `cascade-site/${path.replace(/[%?#]/g, encodeURIComponent)}`;
  const moduleAddresses = new Map<string, string>();
  const scriptPaths = new Map<string, string>();
  const meta: Record<string, number[]> = {};
  const js: string[] = [];
  /** The text of each module, for those that import each other in a circle. */
  const wired = new Map<string, string>();
  /** Files that a module names from its own address. */
  const asked = new Set<string>();
  /** Whether a script loads modules by names that it makes. */
  let loose = false;
  let resolves = false;
  // Names put together, as for the languages of a page: fetch('lang/' + language + '.json'). Then all that lies right in that folder may be meant.
  const byParts = (code: string, base = entry): ((path: string) => boolean) => {
    const parts = [...new Set([...code.matchAll(/(["'`])([^"'`\\\n$]{1,300}\/)(?:\1|\$\{)/g)].slice(0, MAX_NAMES).map((m) => find(`${m[2]!}x`, base)?.slice(0, -1)))].filter(Boolean) as string[];
    return (path) => isOwn(path) && !isGiven(path) && parts.some((part) => path.startsWith(part) && !path.includes('/', part.length));
  };
  /** What neither the page nor a script can read as it is, such as a 3D model. */
  const isOther = (path: string): boolean => !isPicture(path) && !isData(path) && !/\.(css|m?js)$/i.test(path);
  /** Of these only as many as may well be meant all together. */
  const inFolders = (within: (path: string) => boolean): string[] => {
    const all = source.files.map((f) => f.path).filter(within);
    const light = (some: (path: string) => boolean): boolean => all.filter(some).reduce((n, path) => n + (sizes.get(path) ?? 0), 0) <= ALL_PICTURES_BYTES;
    const [others, pictures] = [light(isOther), light(isPicture)];
    return all.filter((path) => (isOther(path) ? others : isPicture(path) ? pictures : true));
  };
  const wire = async (code: string, base: string, suffix = ''): Promise<string> => {
    const address = siteUrl(base) + suffix;
    if (base !== entry) scriptPaths.set(siteUrl(base), base);
    js.push(code);
    // What a worker loads, from its own folder.
    for (const [, all] of code.matchAll(/\bimportScripts\s*\(([^()]{1,2000})\)/g)) {
      for (const [, , ref] of all!.matchAll(/(["'`])([^"'`\\\n$]+)\1/g)) {
        const path = find(ref!, base);
        if (path !== null) { if (sizes.has(path)) asked.add(path); else missing.add(path); }
      }
    }
    const named = importsOf(code);
    // It cannot be read as JavaScript, and names a package: what a build makes something of.
    if (!named && /\bfrom\s*["'](?![./]|[a-z]+:)/i.test(code)) unbuilt = true;
    const imported = named ?? [];
    const looksUp = imported.some(({ resolve }) => resolve);
    const makes = looksUp || imported.some(({ ref }) => ref === MADE);
    let most = MAX_NAMES;
    // A script that is not beside the page may be a worker's, and that asks for files from its own folder.
    // Another script only where one can be loaded by a name: what an import says, a map may lead elsewhere.
    if (makes || base.replace(/[^/]*$/, '') !== entry.replace(/[^/]*$/, '')) {
      for (const path of inFolders(byParts(code, base))) asked.add(path);
      // resolve() can name a worker or any other resource. Keep the original
      // media type and leave unrelated import-map targets out of this lookup.
      const literals = looksUp ? /(["'`])([^"'`\\\n$]{1,300})\1/g : /(["'`])([^"'`\\\n$]{1,300}\.[a-z0-9]{1,8})\1/gi;
      for (const [, , ref] of code.matchAll(literals)) {
        if (!most--) break;
        const mapped = looksUp ? fromMap(ref!, base, address) : null;
        if (!mapped && !/\.[a-z0-9]{1,8}(?:[?#]|$)/i.test(ref!)) continue;
        const path = mapped ? find(mapped.to, entry) : !makes && /\.m?js$/i.test(ref!) ? null : find(ref!, base);
        if (path !== null && sizes.has(path)) asked.add(path);
      }
    }
    // Names put together: './views/' + name + '.js', `./lang/${language}.js`, './views/cart' + end.
    if (makes) {
      for (const [, , ref] of code.matchAll(/(["'`])(\.{0,2}\/[^"'`\\\n$]{0,300})(?:\1|\$\{)/g)) {
        if (!most--) break;
        const part = find(`${ref!}x`, base)?.slice(0, -1);
        if (part === undefined) continue;
        // What the user gave has to be named in full.
        for (const { path } of source.files) if (path.startsWith(part) && /^[^/]*\.(m?js|json|css)$/i.test(path.slice(part.length)) && isOwn(path) && !isGiven(path)) asked.add(path);
      }
    }
    // One may stand within another: import(new URL('./a.js', import.meta.url)). So what goes around that is put in at two places, and nothing is copied.
    const edits: Array<{ from: number; to: number; put: string; own?: boolean }> = [];
    for (const { from, to, ref, attributes, resolve } of imported) {
      if (resolve) {
        // The browser would resolve from the generated data URL. Bind the
        // resolver to the original module, even if a script saves it for later.
        resolves = true;
        edits.push({ from, to, put: `globalThis.cascadeResolve(${JSON.stringify(address)})`, own: true });
        continue;
      }
      if (ref === OWN) {
        // It would be the address of the data that the module is given as. Files are named relative to it: new URL('./a.png', import.meta.url).
        edits.push({ from, to, put: JSON.stringify(address), own: true });
        const beside = /\bnew\s+URL\(\s*(["'`])([^"'`\\\n$]+)\1\s*,\s*$/.exec(code.slice(Math.max(0, from - 500), from))?.[2];
        const path = beside === undefined ? null : find(beside, base);
        if (path !== null) { if (sizes.has(path)) asked.add(path); else missing.add(path); }
        continue;
      }
      if (ref === MADE) {
        loose = true;
        edits.push({ from, to: from, put: 'globalThis.cascadeImport(' }, { from: to, to, put: `, ${JSON.stringify(address)})`, own: true });
        continue;
      }
      const mapped = fromMap(ref, base, address);
      const byUrl = /^(\.{0,2}\/|[a-z][a-z0-9+.-]*:)/i.test(ref);
      // A bare package name needs a build unless the page maps it itself.
      if (mapped === null && !byUrl) { unbuilt = true; continue; }
      // What the map says is meant from the page, not from the module.
      const path = mapped === null ? find(ref, base) : find(mapped.to, entry);
      if (path === null) {
        // A data URL has no folder for resolving aliases. Only unscoped bare names
        // can be left to the page's import map. The frame still decides which hosts may load.
        if (mapped && (mapped.scoped || byUrl)) edits.push({ from, to, put: JSON.stringify(remote(full(ref, base), mapped.to, mapped.scoped)) });
        else if (!mapped && inFull(ref) !== ref) edits.push({ from, to, put: JSON.stringify(inFull(ref)) });
        continue;
      }
      if (!sizes.has(path)) { missing.add(path); continue; }
      // Plain imports of styles require a build. CSS modules with import attributes work in the browser.
      if (extension(path) === 'css' && !attributes) unbuilt = true;
      edits.push({ from, to, put: JSON.stringify(await addModule(path, mapped?.to ?? ref)) });
    }
    let out = '';
    let at = 0;
    // If a suffix is supplied only at run time, the harness needs the positions of
    // these URL literals. No other string in the source may be rewritten.
    const positions: number[] = [];
    for (const edit of edits.sort((a, b) => a.from - b.from || a.to - b.to)) {
      out += code.slice(at, edit.from);
      if (edit.own) positions.push(out.length + edit.put.indexOf('"'));
      out += edit.put;
      at = edit.to;
    }
    if (!suffix && positions.length && base !== entry) meta[address] = positions;
    return out + code.slice(at);
  };
  const addModule = async (path: string, ref: string): Promise<string> => {
    // TypeScript, JSX and pictures need a build.
    if (!/\.(m?js|json|css)$/i.test(path)) unbuilt = true;
    const tail = /[?#].*$/s.exec(ref.trim())?.[0] ?? '';
    const suffix = tail ? new URL(tail, SITE).href.slice(SITE.length) : '';
    const name = moduleName(path) + suffix;
    if (name in modules) return name;
    modules[name] = ''; // A circular import can already refer to this instance.
    moduleAddresses.set(name, siteUrl(path) + suffix);
    let url: string;
    if (extension(path) === 'json') url = put(dataUrl(await bytesOf(path), 'application/json'));
    else if (extension(path) === 'css') url = await sheet(path);
    else {
      const text = await wire(await textOf(path), path, suffix);
      wired.set(name, text);
      url = put(dataUrl(new TextEncoder().encode(text), 'text/javascript'));
    }
    // Browsers cache modules by the resulting URL, even when two import-map keys
    // differ. Disambiguate identical bodies that never read import.meta.url.
    modules[name] = url + put('#' + encodeURIComponent(siteUrl(path) + suffix));
    return name;
  };

  /** Also what is in templates, and in those within them: a script puts it into the page as it is. */
  const everywhere = (selector: string): Element[] => {
    const found: Element[] = [];
    const roots: ParentNode[] = [doc];
    for (const root of roots) {
      found.push(...root.querySelectorAll(selector));
      for (const t of root.querySelectorAll('template')) roots.push((t as HTMLTemplateElement).content);
    }
    return found;
  };

  // The frame's own rules apply. One of the page's could only break the preview, and a <base> its links.
  for (const el of everywhere('meta[http-equiv], base')) if (el.tagName === 'BASE' || /^(content-security-policy|refresh)$/i.test(el.getAttribute('http-equiv') ?? '')) el.remove();

  // The page's own styles first: those that come from files below are done by then.
  for (const el of everywhere('style')) if (/url\(|image-set\(|@import/i.test(el.textContent ?? '')) el.textContent = await css(el.textContent ?? '', entry);
  for (const el of everywhere('link[href]')) {
    const rel = (el.getAttribute('rel') ?? '').toLowerCase();
    const href = el.getAttribute('href')!;
    const path = find(href, entry);
    // Hints to connect early would tell a host of the page before the user allowed it.
    if (/\b(dns-prefetch|preconnect|prefetch|prerender|preload|modulepreload)\b/.test(rel)) { el.remove(); continue; }
    if (path === null) continue;
    if (!rel.split(/\s+/).includes('stylesheet')) { el.remove(); continue; }
    if (!sizes.has(path)) { missing.add(path); el.remove(); continue; }
    // It stays a link, with its id, its media and whether it is on: scripts find it, and switch it.
    markFile(el, path, el.getAttribute('href')!, entry);
    el.setAttribute('href', await sheet(path));
    el.removeAttribute('integrity');
  }
  for (const el of everywhere('[style]')) {
    const style = el.getAttribute('style')!;
    if (/url\(|image-set\(/i.test(style)) el.setAttribute('style', await css(style, entry));
  }

  for (const el of everywhere('script')) {
    // Normalize for discovery only. Keep the original type for the browser,
    // which may leave a whitespace-padded module inactive.
    const type = (el.getAttribute('type') ?? '').replace(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/g, '').toLowerCase();
    const module = type === 'module';
    const classic = !type || JAVASCRIPT_TYPE.test(type);
    const src = el.getAttribute('src');
    if (src === null) {
      // A plain script can load modules as well, with import().
      if (module || classic) el.textContent = inScript(await wire(el.textContent ?? '', entry)); else js.push(el.textContent ?? '');
      continue;
    }
    const path = find(src, entry);
    if (path === null) continue;
    if (!sizes.has(path)) { missing.add(path); el.remove(); continue; }
    if (module) {
      const name = await addModule(path, src);
      el.removeAttribute('src');
      el.textContent = `import ${JSON.stringify(name)};`;
    } else if (!classic) {
      // For a script that reads it, such as Babel for JSX: it takes the text as well as an address.
      const text = await textOf(path);
      js.push(text);
      el.removeAttribute('src');
      el.textContent = inScript(text);
    } else {
      // From an address, not inline: so `defer` still waits for the page.
      // Its own import() begins at the script, as in a module.
      el.setAttribute('src', put(dataUrl(new TextEncoder().encode(await wire(await textOf(path), path)), 'text/javascript')));
      markFile(el, path, src, entry);
      el.removeAttribute('integrity');
    }
  }
  // A drawing out of a collection, `<use href="icons.svg#cart">`: no browser takes that from data. The collection goes into the page.
  // Two of them may use the same names, so each gets its own in front.
  const collections = new Map<string, string>();
  const drawings = everywhere('svg use').map((el) => ({ el, from: entry }));
  /** Puts the collection into the page, unless it is there, and says what its names begin with. */
  const collect = async (path: string): Promise<string> => {
    const there = collections.get(path);
    if (there !== undefined) return there;
    const front = `cascade-${collections.size + 1}-`;
    collections.set(path, front);
    const all = (await parsePage(await textOf(path))).querySelector('svg');
    if (!all) return front;
    const here = doc.importNode(all, true);
    // What it names is meant from where it lies, not from the page.
    for (const one of here.querySelectorAll('image')) for (const name of ['href', 'xlink:href']) { const its = one.getAttribute(name); if (its && find(its, path) !== null) one.setAttribute(name, await asData(its, path) ?? 'data:,'); }
    for (const one of [here, ...here.querySelectorAll('*')]) {
      const isStyle = /^style$/i.test(one.tagName);
      if (isStyle && /url\(|image-set\(|@import/i.test(one.textContent ?? '')) one.textContent = await css(one.textContent ?? '', path);
      for (const a of isStyle ? [] : [...one.attributes]) if (/url\(|image-set\(/i.test(a.value)) one.setAttribute(a.name, await css(a.value, path));
    }
    drawings.push(...[...here.querySelectorAll('use')].map((one) => ({ el: one, from: path })));
    const names = new Set([here, ...here.querySelectorAll('[id]')].map((one) => one.id).filter(Boolean));
    const named = (text: string): string => text.replace(/#([^\s"'(),;{}[\]>+~:.#]+)/g, (whole, id: string) => (names.has(id) ? `#${front}${id}` : whole));
    for (const one of [here, ...here.querySelectorAll('*')]) {
      for (const a of [...one.attributes]) {
        if (a.name === 'id') one.setAttribute('id', front + a.value);
        else if (a.value.includes('#') && (/href$/.test(a.name) || /url\(/i.test(a.value))) one.setAttribute(a.name, named(a.value));
      }
      // Its styles are for this collection alone: two of them, and the page, may use the same classes.
      if (/^style$/i.test(one.tagName)) one.textContent = typeof (globalThis as { CSSScopeRule?: unknown }).CSSScopeRule !== 'undefined' ? `@scope ([data-cascade-drawings="${front}"]) {${named(one.textContent ?? '')}}` : named(one.textContent ?? '');
    }
    here.setAttribute('style', 'position:absolute;width:0;height:0;overflow:hidden');
    here.setAttribute('aria-hidden', 'true');
    here.setAttribute('data-cascade-drawings', front);
    // As a file it is only looked at.
    for (const one of here.querySelectorAll('script')) one.remove();
    put(here.outerHTML);
    doc.body.prepend(here);
    return front;
  };
  const settle = async (): Promise<void> => {
    // It grows: a collection may take from another.
    for (let one = drawings.shift(); one; one = drawings.shift()) {
      for (const name of ['href', 'xlink:href']) {
        const ref = one.el.getAttribute(name);
        const path = ref ? find(ref, one.from) : null;
        const part = ref?.split('#')[1];
        if (path === null || !part) continue;
        if (!sizes.has(path)) { missing.add(path); continue; }
        one.el.setAttribute(name, `#${await collect(path)}${part}`);
      }
    }
  };
  await settle();
  // What a page does on a click or a load is code as well.
  for (const el of everywhere('*')) {
    for (const { name, value } of [...el.attributes]) if (/^on[a-z]/i.test(name) && value) el.setAttribute(name, await wire(value, entry));
  }
  for (const el of everywhere('img[src], source[src], video[src], audio[src], track[src], input[src], video[poster]')) {
    for (const name of ['src', 'poster']) {
      const ref = el.getAttribute(name);
      if (!ref) continue;
      const url = await asData(ref, entry);
      // One that is not there shows as broken, and is told of once (`missing`).
      const path = find(ref, entry);
      if (url || path !== null) el.setAttribute(name, url ?? 'data:,');
      if (name === 'src' && url && path !== null) markFile(el, path, ref, entry);
    }
  }
  for (const el of everywhere('svg image')) {
    for (const name of ['href', 'xlink:href']) {
      const ref = el.getAttribute(name);
      if (ref && find(ref, entry) !== null) el.setAttribute(name, await asData(ref, entry) ?? 'data:,');
    }
  }
  for (const el of everywhere('[srcset]')) {
    const parts = await Promise.all(candidates(el.getAttribute('srcset')!).map(async ({ ref, size }) => `${await asData(ref, entry) ?? ref} ${size}`.trim()));
    el.setAttribute('srcset', parts.join(', '));
  }

  // What a script may ask for while the page runs: other scripts that it puts in, with what those ask for,
  // pictures it names, and data for its fetch().
  const assets: Record<string, string> = {};
  const data: Record<string, string> = {};
  let dataLeft = MAX_DATA_BYTES;
  const known = new Set<string>();
  const loadText = async (path: string): Promise<string> => {
    if (path in data) return data[path]!;
    const size = sizes.get(path) ?? 0;
    if (size > dataLeft) return '';
    dataLeft -= size;
    return data[path] = await textOf(path);
  };
  // Beside the page's own folder as well: what several pages share is often there.
  const near = source.files.map((f) => f.path).filter((p) => p !== entry && (isOwn(p) || isGiven(p)));
  const itself = await textOf(entry);
  const called = (path: string, text: string) => text.includes(path.split('/').pop()!);
  // What the data say, and what that names, by a path from the page or from where they lie: a list often leads to more, and that on.
  const told: string[] = [];
  const inData: Array<ReturnType<typeof namedBy>> = [];
  const byData = (path: string): boolean => inData.some((one) => one.exactly(path));
  const rest = new Set(near.filter((p) => isData(p) || isList(p)));
  const follow = async (code: string): Promise<boolean> => {
    if (!code.trim()) return false;
    const before = rest.size;
    const take = async (path: string): Promise<void> => {
      rest.delete(path);
      const text = isData(path) ? await loadText(path) : namesIn(path, await textOf(path));
      if (!text) return;
      told.push(text);
      inData.push(namedBy(text, entry));
      if (path.replace(/[^/]*$/, '') !== entry.replace(/[^/]*$/, '')) inData.push(namedBy(text, path));
    };
    const [site, inCode] = [namedBy(`${itself}\n${code}`, entry), namedBy(code, entry)];
    const within = byParts(code);
    for (const path of rest) if (asked.has(path) || (isData(path) ? site.file(path) || within(path) || (!isGiven(path) && site.folder(path) && called(path, code)) : inCode.exactly(path))) await take(path);
    for (let n = 0; n < inData.length; n++) for (const path of rest) if (inData[n]!.exactly(path)) await take(path);
    return rest.size < before;
  };
  let mapped: HarnessInput['names'] | undefined;
  for (let more = true; more;) {
    more = false;
    // Where a script makes the name, it may be one of the map. What that leads to is there as well then.
    if (loose && !mapped) {
      mapped = [];
      for (const [where, map] of [...scopes, ['', imports] as [string, Names]]) {
        const leads: Names = {};
        for (const [name, to] of Object.entries(map)) {
          const path = find(to.endsWith('/') ? `${to}x` : to, entry);
          if (path === null) leads[full(name, entry)] = remote(full(name, entry), to, !!where);
          else if (to.endsWith('/')) {
            for (const { path: one } of source.files) if (one.startsWith(path.slice(0, -1)) && /\.m?js$/i.test(one) && isOwn(one) && !isGiven(one)) asked.add(one);
            leads[full(name, entry)] = siteUrl(path.slice(0, -1));
          } else if (sizes.has(path)) leads[full(name, entry)] = await addModule(path, to);
        }
        mapped.push([where, leads]);
      }
    }
    if (await follow(js.join('\n'))) more = true;
    const words = js.join('\n');
    const by = namedBy(words, entry);
    const within = byParts(words);
    for (const path of source.files.map((f) => f.path)) {
      if (!/\.m?js$/i.test(path) || path in assets || moduleName(path) in modules || !(isOwn(path) || isGiven(path))) continue;
      if (!asked.has(path) && !by.exactly(path) && !byData(path) && !within(path) && (isGiven(path) || !by.folder(path) || !words.includes(path.split('/').pop()!))) continue;
      assets[path] = ''; // one of a circle finds it done
      assets[path] = put(dataUrl(new TextEncoder().encode(await wire(await textOf(path), path)), 'text/javascript'));
      more = true;
    }
    // A computed import can select an exact scope without the full URL ever
    // appearing in a script. Resolve its static dependencies from that URL.
    // Only prepare variants of scripts already included by the normal file rules.
    if (loose) for (const [where] of scopes) {
      const start = where.search(/[?#]/);
      if (start < 0) continue;
      const path = scriptPaths.get(where.slice(0, start));
      if (!path || moduleName(path) + where.slice(start) in modules) continue;
      await addModule(path, where);
      more = true;
    }
  }
  const code = js.join('\n');
  // Only a worker needs these: on the page itself a browser sorts a circle out.
  const circles: HarnessInput['circles'] = {};
  const workers = /\bWorker\b/.test(code);
  if (workers) {
    const round = new Set(inCircle(wired));
    const all = new Modules(wired);
    for (const name of round) {
      const it = telling(name, all, round);
      if (it) circles[name] = { before: put(it.before), loads: it.loads, code: put(it.code), standIn: put(standIn(name, it.names)), changing: it.changing, early: it.early };
    }
  }
  if (code.trim()) {
    const texts = `${itself}\n${code}\n${told.join('\n')}`;
    const inCode = namedBy(code, entry);
    const within = byParts(code);
    // The entry is outside the search above. Serve its cached source, before
    // bundling, only when a script or a file it reads names the document.
    if (asked.has(entry) || inCode.exactly(entry) || byData(entry)) await loadText(entry);
    // Styles that a script puts in or changes for others, or takes out of a list.
    for (const path of near.filter((p) => extension(p) === 'css')) if (asked.has(path) || within(path) || inCode.exactly(path) || byData(path) || (!isGiven(path) && inCode.folder(path) && called(path, code))) assets[path] = await sheet(path);
    // A script can set a URL on a linked rule. Resolve literal URLs from
    // the sheets already bundled, even if their folders weren't named in JS.
    if (sheets.size && /\b(?:cssRules|styleSheets|sheet|insertRule)\b/.test(code)) {
      let left = MAX_NAMES;
      const bases = new Set([...sheets.keys()].map((path) => path.replace(/[^/]+$/, '')));
      for (const match of code.matchAll(new RegExp(String.raw`(?<![\w$.-])${urlToken}`, 'gi'))) {
        if (left <= 0) break;
        const ref = cssRef(match[1]!);
        if (/^\s*(?:[a-z][a-z0-9+.-]*:|[\/#?])/i.test(ref)) continue;
        for (const base of bases) {
          if (left-- <= 0) break;
          const path = resolveRef(ref, base);
          if (path && sizes.has(path) && isPicture(path) && isOwn(path) && !isGiven(path)) asked.add(path);
        }
      }
    }
    // With what the data name: often that is a list of the pictures.
    const all = namedBy(texts, entry);
    const pictures = near.filter(isPicture);
    const around = pictures.filter((p) => !isGiven(p) && all.folder(p));
    const few = around.reduce((n, path) => n + (sizes.get(path) ?? 0), 0) <= ALL_PICTURES_BYTES;
    for (const path of pictures) if (asked.has(path) || all.file(path) || byData(path) || (around.includes(path) && (few || called(path, texts)))) { known.add(path); assets[path] = put(dataUrl(await bytesOf(path), MIME[extension(path)]!)); }
    // A script may put in drawings out of a collection: `<use href="icons.svg#cart">`.
    if (collections.size || /<use\b|["'`]use["'`]|\.svg#/.test(texts.slice(itself.length))) for (const path of Object.keys(assets)) if (extension(path) === 'svg' && /\sid\s*=/.test(await textOf(path))) await collect(path);
    await settle();
    // Any other file by its own path: a 3D model, WebAssembly, whatever a script reads itself.
    const inOnes = new Set(inFolders(within));
    for (const path of near) if (isOther(path) && !(path in assets) && !(moduleName(path) in modules) && (asked.has(path) || inCode.exactly(path) || byData(path) || inOnes.has(path))) assets[path] = put(dataUrl(await bytesOf(path), MIME[extension(path)] ?? 'application/octet-stream'));
  }

  // A run may have copied or moved a file of the user's to where the site has its own. It stays theirs, so it goes
  // by what is in it. Only what the page has is looked at, and that has been read.
  const inIt = [...cache.keys()];
  source.check?.();
  const gave = await source.given?.() ?? new Map<string, string>();
  source.check?.();
  const own = new Set<string>();
  const theirs = new Set<string>();
  for (const path of inIt) {
    const unknown = !source.given && !/\.(html?|css|m?js)$/i.test(path);
    if (!gave.size && !isGiven(path) && !unknown) continue;
    const mark = await digest(await cache.get(path)!);
    const from = gave.get(mark);
    if (from === undefined && !isGiven(path) && !unknown) continue;
    own.add(mark);
    theirs.add(from ?? path);
  }

  const first = (tag: string, text: string, type?: string): void => {
    const el = doc.createElement(tag);
    if (type) el.setAttribute('type', type);
    el.textContent = text;
    doc.head.prepend(el);
  };
  // Where names are made while it runs, each module is there by its address as well (harness.ts cascadeImport).
  const byAddress: Record<string, string> = {};
  if (loose) {
    // import(name, { with: { type: 'json' } })
    const typed = /\bwith["'`]?\s*:/.test(code);
    const all = [...Object.entries(assets).filter(([path]) => /\.m?js$/i.test(path) || (typed && extension(path) === 'css')),
      ...(typed ? Object.entries(data).filter(([path]) => extension(path) === 'json').map(([path, text]) => [path, dataUrl(new TextEncoder().encode(text), 'application/json')] as const) : [])];
    for (const [path, url] of all) {
      const address = siteUrl(path);
      byAddress[address] = put(url + '#' + encodeURIComponent(address));
    }
    for (const [name, address] of moduleAddresses) byAddress[address] = put(modules[name]!);
  }
  if (Object.keys(modules).length || Object.keys(imports).length || loose) {
    first('script', inScript(JSON.stringify({ imports: { ...byAddress, ...imports, ...modules } })), 'importmap');
  }
  // The HTML parser creates these roots without calling attachShadow. A temporary
  // child can register each one from inside, without opening it to the page.
  const closed = everywhere('template[shadowrootmode="closed" i]');
  const probe = closed.length ? `cascade-root-${(await digest(await cache.get(entry)!)).slice(0, 12)}` : '';
  for (const template of closed) (template as HTMLTemplateElement).content.prepend(doc.createElement(probe));
  // resolve() returns the public URL, including for names that have no file yet.
  // import() instead needs the internal address of an already bundled module.
  const resolutions: HarnessInput['names'] = resolves ? [...scopes, ['', imports] as [string, Names]].map(([where, map]) =>
    [where, Object.fromEntries(Object.entries(map).map(([name, to]) => [full(name, entry), full(to, entry)]))]) : [];
  first('script', inScript(harness({ kept: KEPT_HERE, site: SITE, mark: FILE_MARK, probe, entry, assets, data, circles, loose, meta: loose || workers ? meta : {}, resolutions, names: mapped ?? [], drawings: Object.fromEntries(collections), pages: sitePages(source.files).filter((p) => !isGiven(p)).slice(0, 500) })));
  const base = doc.createElement('base');
  // With the page's folder in it, so that an address made from it leads to the file as well (harness.ts pathOf).
  base.href = siteUrl(entry.replace(/[^/]*$/, ''));
  doc.head.prepend(base);
  // On the text and not on its elements: a template holds some that no selector finds.
  const whole = doc.documentElement.outerHTML.replace(new RegExp(FRAMES, 'gi'), '<$1x-frame');
  if (whole.length > 2 * most) throw tooLarge();
  return { html: `<!doctype html>\n${whole}`, missing: [...missing].slice(0, 20), unbuilt, files: [...new Set([...theirs, ...inIt])], theirs: [...theirs], own: [...own], parts: [...doc.querySelectorAll('[id], a[name]')].slice(0, 5000).map((el) => el.id || el.getAttribute('name')!) };
}
