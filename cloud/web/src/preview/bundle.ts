// A website that lies in the sandbox, as one page that needs nothing else: its stylesheets,
// scripts and pictures are put into the HTML. The preview runs it in a frame that can reach
// neither the app nor the network (frame.ts), so there is no server it could ask for them.

import type { SandboxFile } from '../sandbox/sandbox.js';
import { harness } from './harness.js';
import { parsePage } from './parse.js';

/** The address a previewed page believes to be at. There is none: without it, its links would be the app's. */
export const SITE = 'https://site.invalid/';
/**
 * What makes a frame, as it stands in HTML or XML. A page in the preview has none: one brings a page of its
 * own, with all that harness.ts took from this one. Their addresses could not be loaded in any case.
 */
export const FRAMES = '<(\\/?)(?:[\\w.-]+:)?(?:iframe|frameset|frame|object|embed|portal|fencedframe)(?![\\w-])';
/** The most a page may weigh with all it uses. */
export const MAX_SITE_BYTES = 24 * 1024 * 1024;
/** Up to here a page's scripts get all pictures there are: many put their names together from parts. */
const ALL_PICTURES_BYTES = 4 * 1024 * 1024;
/** The most text files handed to the page for its own fetch(). */
const MAX_DATA_BYTES = 2 * 1024 * 1024;

export interface SitePage {
  html: string;
  /** What the page names and the sandbox does not have. */
  missing: string[];
}

export interface SiteSource { files: readonly SandboxFile[]; read(path: string): Promise<Uint8Array> }

const MIME: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', svg: 'image/svg+xml', ico: 'image/x-icon',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf', mp4: 'video/mp4', webm: 'video/webm', mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg',
  css: 'text/css', js: 'text/javascript', mjs: 'text/javascript', json: 'application/json',
};
const extension = (path: string): string => /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase() ?? '';
const isPicture = (path: string): boolean => /^(image|video|audio)\//.test(MIME[extension(path)] ?? '');
const isData = (path: string): boolean => /\.(json|csv|tsv|txt|md|xml|svg|html?|geojson)$/i.test(path);

const isOwn = (p: string): boolean => !/(^|\/)(node_modules|\.[^/]+|site-packages|__pycache__)\//.test(p);

/** Pages of the sandbox to show: what is a page, not what a package brought along. */
export function sitePages(files: readonly SandboxFile[]): string[] {
  const depth = (p: string) => p.split('/').length;
  return files.map((f) => f.path)
    .filter((p) => /\.html?$/i.test(p) && isOwn(p))
    .sort((a, b) => Number(!/(^|\/)index\.html?$/i.test(a)) - Number(!/(^|\/)index\.html?$/i.test(b)) || depth(a) - depth(b) || a.localeCompare(b));
}

/** The file that `ref` names from `base`'s folder. Null: an address elsewhere, or nothing to load. */
export function resolveRef(ref: string, base: string): string | null {
  const bare = ref.trim().split(/[?#]/)[0]!;
  if (!bare || /^([a-z][a-z0-9+.-]*:|\/\/)/i.test(bare)) return null;
  let name = bare;
  try { name = decodeURIComponent(bare); } catch { /* a lone % is part of the name */ }
  // A site's root is the folder its page is in.
  const out = name.startsWith('/') ? [] : base.split('/').slice(0, -1);
  for (const part of name.split('/')) {
    if (part === '..') { if (!out.length) return null; out.pop(); } else if (part && part !== '.') out.push(part);
  }
  return out.join('/') || null;
}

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

const IMPORT = /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s*)(["'])([^"'\n]+)\2/g;

function dataUrl(bytes: Uint8Array, mime: string): string {
  let raw = '';
  for (let i = 0; i < bytes.length; i += 0x8000) raw += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${mime};base64,${btoa(raw)}`;
}
/** Text for the inside of an inline <script>: nothing in it may end the element. */
const inScript = (text: string): string => text.replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '<\\!--');

export async function bundlePage(entry: string, source: SiteSource): Promise<SitePage> {
  const sizes = new Map(source.files.map((f) => [f.path, f.size]));
  // The site's own root for /absolute paths: where the page is, or a folder above that has the file.
  const find = (ref: string, base: string): string | null => {
    const path = resolveRef(ref, base);
    if (path === null || sizes.has(path)) return path;
    if (!ref.trim().startsWith('/')) return path;
    const folders = entry.split('/').slice(0, -1);
    for (let n = folders.length; n > 0; n--) {
      const there = [...folders.slice(0, n), path].join('/');
      if (sizes.has(there)) return there;
    }
    return path;
  };
  const missing = new Set<string>();
  const cache = new Map<string, Promise<Uint8Array>>();
  let weight = 0;
  const bytesOf = (path: string): Promise<Uint8Array> => {
    let got = cache.get(path);
    if (!got) {
      weight += sizes.get(path) ?? 0;
      if (weight > MAX_SITE_BYTES) throw new Error(`This page uses more than ${MAX_SITE_BYTES / 1024 / 1024} MB of files, too much for a preview.`);
      got = source.read(path);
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
    return dataUrl(await bytesOf(path), MIME[extension(path)] ?? 'application/octet-stream');
  };

  const replaceAll = async (text: string, re: RegExp, swap: (m: RegExpMatchArray) => Promise<string>): Promise<string> => {
    let out = '';
    let at = 0;
    for (const m of text.matchAll(re)) { out += text.slice(at, m.index) + await swap(m); at = m.index! + m[0].length; }
    return out + text.slice(at);
  };
  const css = async (text: string, base: string, seen: readonly string[] = []): Promise<string> => {
    const whole = await replaceAll(text, /@import\s+(?:url\(\s*)?(["']?)([^"')\s;]+)\1\s*\)?\s*([^;]*);/gi, async (m) => {
      const path = find(m[2]!, base);
      if (path === null) return m[0];
      if (seen.includes(path)) return ''; // in a circle: it is there already
      if (!sizes.has(path)) { missing.add(path); return ''; }
      const inner = await css(await textOf(path), path, [...seen, path]);
      return aroundImport(m[3]!, inner);
    });
    return replaceAll(whole, /url\(\s*(["']?)([^"')]+)\1\s*\)/gi, async (m) => {
      const url = await asData(m[2]!, base);
      return url ? `url("${url}")` : m[0];
    });
  };

  const doc = await parsePage(await textOf(entry));
  const ownMap = doc.querySelector('script[type="importmap"]');
  let imports: Record<string, string> = {};
  try {
    const all = (JSON.parse(ownMap?.textContent ?? '{}') as { imports?: Record<string, unknown> }).imports ?? {};
    imports = Object.fromEntries(Object.entries(all).filter((e): e is [string, string] => typeof e[1] === 'string'));
  } catch { /* the page's own is broken: it is no use to it either way */ }
  ownMap?.remove();
  /** Where the page's own map leads a name, or null: by the name itself, else by the longest beginning with a / at its end. */
  const fromMap = (ref: string): string | null => {
    if (Object.hasOwn(imports, ref)) return imports[ref]!;
    const prefix = Object.keys(imports).filter((k) => k.endsWith('/') && ref.startsWith(k)).sort((a, b) => b.length - a.length)[0];
    return prefix === undefined ? null : imports[prefix]! + ref.slice(prefix.length);
  };

  // Modules find each other by name through an import map.
  const modules: Record<string, string> = {};
  const moduleName = (path: string): string => `cascade-site/${path}`;
  const js: string[] = [];
  const wire = async (code: string, base: string): Promise<string> => {
    js.push(code);
    return replaceAll(code, IMPORT, async (m) => {
      const given = m[3]!;
      const mapped = fromMap(given);
      if (mapped === null && !/^\.{0,2}\//.test(given)) return m[0];
      // What the map says is meant from the page, not from the module.
      const path = mapped === null ? find(given, base) : find(mapped, entry);
      if (path === null) return m[0];
      if (!sizes.has(path)) { missing.add(path); return m[0]; }
      await addModule(path);
      return `${m[1]}${m[2]}${moduleName(path)}${m[2]}`;
    });
  };
  const addModule = async (path: string): Promise<void> => {
    if (moduleName(path) in modules) return;
    modules[moduleName(path)] = '';
    modules[moduleName(path)] = dataUrl(new TextEncoder().encode(await wire(await textOf(path), path)), 'text/javascript');
  };

  // The frame's own rules apply. One of the page's could only break the preview, and a <base> its links.
  for (const el of doc.querySelectorAll('meta[http-equiv], base')) if (el.tagName === 'BASE' || /^(content-security-policy|refresh)$/i.test(el.getAttribute('http-equiv') ?? '')) el.remove();

  // The page's own styles first: those that come from files below are done by then.
  for (const el of [...doc.querySelectorAll('style')]) if (/url\(|@import/i.test(el.textContent ?? '')) el.textContent = await css(el.textContent ?? '', entry);
  for (const el of [...doc.querySelectorAll('link[href]')]) {
    const rel = (el.getAttribute('rel') ?? '').toLowerCase();
    const href = el.getAttribute('href')!;
    const path = find(href, entry);
    // Hints to connect early would tell a host of the page before the user allowed it.
    if (/\b(dns-prefetch|preconnect|prefetch|prerender|preload|modulepreload)\b/.test(rel)) { el.remove(); continue; }
    if (path === null) continue;
    if (!rel.split(/\s+/).includes('stylesheet')) { el.remove(); continue; }
    if (!sizes.has(path)) { missing.add(path); el.remove(); continue; }
    const style = doc.createElement('style');
    if (el.getAttribute('media')) style.setAttribute('media', el.getAttribute('media')!);
    style.textContent = (await css(await textOf(path), path, [path])).replace(/<\/style/gi, '<\\/style');
    el.replaceWith(style);
  }
  for (const el of [...doc.querySelectorAll('[style]')]) {
    const style = el.getAttribute('style')!;
    if (/url\(/i.test(style)) el.setAttribute('style', await css(style, entry));
  }

  for (const el of [...doc.querySelectorAll('script')]) {
    const module = el.getAttribute('type') === 'module';
    const src = el.getAttribute('src');
    if (src === null) {
      if (module) el.textContent = inScript(await wire(el.textContent ?? '', entry)); else js.push(el.textContent ?? '');
      continue;
    }
    const path = find(src, entry);
    if (path === null) continue;
    if (!sizes.has(path)) { missing.add(path); el.remove(); continue; }
    if (module) {
      await addModule(path);
      el.removeAttribute('src');
      el.textContent = `import ${JSON.stringify(moduleName(path))};`;
    } else {
      // From an address, not inline: so `defer` still waits for the page.
      js.push(await textOf(path));
      el.setAttribute('src', dataUrl(await bytesOf(path), 'text/javascript'));
      el.removeAttribute('integrity');
    }
  }
  for (const el of [...doc.querySelectorAll('img[src], source[src], video[src], audio[src], input[src], video[poster]')]) {
    for (const name of ['src', 'poster']) {
      const ref = el.getAttribute(name);
      if (!ref) continue;
      const url = await asData(ref, entry);
      // One that is not there shows as broken, and is told of once (`missing`).
      if (url || find(ref, entry) !== null) el.setAttribute(name, url ?? 'data:,');
    }
  }
  for (const el of [...doc.querySelectorAll('svg image')]) {
    for (const name of ['href', 'xlink:href']) {
      const ref = el.getAttribute(name);
      if (ref && find(ref, entry) !== null) el.setAttribute(name, await asData(ref, entry) ?? 'data:,');
    }
  }
  for (const el of [...doc.querySelectorAll('[srcset]')]) {
    const parts = await Promise.all(candidates(el.getAttribute('srcset')!).map(async ({ ref, size }) => `${await asData(ref, entry) ?? ref} ${size}`.trim()));
    el.setAttribute('srcset', parts.join(', '));
  }

  // What a script may ask for while the page runs: pictures it names, and data for its fetch().
  const code = js.join('\n');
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
  if (code.trim()) {
    // Anywhere: what several pages share is often beside the page's own folder, not in it.
    const near = source.files.map((f) => f.path).filter((p) => p !== entry && isOwn(p));
    const named = (path: string, text: string) => text.includes(path.split('/').pop()!);
    let texts = code;
    for (const path of near.filter(isData)) if (named(path, code)) texts += await loadText(path);
    const pictures = near.filter(isPicture);
    const all = pictures.reduce((n, path) => n + (sizes.get(path) ?? 0), 0) <= ALL_PICTURES_BYTES;
    for (const path of pictures) if (all || named(path, texts)) { known.add(path); assets[path] = dataUrl(await bytesOf(path), MIME[extension(path)]!); }
  }

  const first = (tag: string, text: string, type?: string): void => {
    const el = doc.createElement(tag);
    if (type) el.setAttribute('type', type);
    el.textContent = text;
    doc.head.prepend(el);
  };
  if (Object.keys(modules).length || Object.keys(imports).length) {
    first('script', inScript(JSON.stringify({ imports: { ...imports, ...modules } })), 'importmap');
  }
  first('script', inScript(harness({ site: SITE, frames: FRAMES, entry, assets, data, pages: sitePages(source.files).slice(0, 500) })));
  const base = doc.createElement('base');
  // With the page's folder in it, so that an address made from it leads to the file as well (harness.ts pathOf).
  base.href = SITE + entry.split('/').slice(0, -1).map((part) => `${encodeURIComponent(part)}/`).join('');
  doc.head.prepend(base);
  // On the text and not on its elements: a template holds some that no selector finds.
  const whole = doc.documentElement.outerHTML.replace(new RegExp(FRAMES, 'gi'), '<$1x-frame');
  return { html: `<!doctype html>\n${whole}`, missing: [...missing].slice(0, 20) };
}
