// A website that lies in the sandbox, as one page that needs nothing else: its stylesheets,
// scripts and pictures are put into the HTML. The preview runs it in a frame that can reach
// neither the app nor the network (frame.ts), so there is no server it could ask for them.

import type { SandboxFile } from '../sandbox/sandbox.js';
import { harness } from './harness.js';

/** The address a previewed page believes to be at. There is none: without it, its links would be the app's. */
export const SITE = 'https://site.invalid/';
/** The most a page may weigh with all it uses. */
export const MAX_SITE_BYTES = 24 * 1024 * 1024;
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

/** Pages of the sandbox to show: what is a page, not what a package brought along. */
export function sitePages(files: readonly SandboxFile[]): string[] {
  const depth = (p: string) => p.split('/').length;
  return files.map((f) => f.path)
    .filter((p) => /\.html?$/i.test(p) && !/(^|\/)(node_modules|\.[^/]+|site-packages|__pycache__)\//.test(p))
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
      return m[3]!.trim() ? `@media ${m[3]}{${inner}}` : inner;
    });
    return replaceAll(whole, /url\(\s*(["']?)([^"')]+)\1\s*\)/gi, async (m) => {
      const url = await asData(m[2]!, base);
      return url ? `url("${url}")` : m[0];
    });
  };

  // Modules find each other by name through an import map.
  const modules: Record<string, string> = {};
  const moduleName = (path: string): string => `cascade-site/${path}`;
  const js: string[] = [];
  const wire = async (code: string, base: string): Promise<string> => {
    js.push(code);
    return replaceAll(code, IMPORT, async (m) => {
      const ref = m[3]!;
      if (!/^\.{0,2}\//.test(ref)) return m[0];
      const path = find(ref, base);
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

  const doc = new DOMParser().parseFromString(await textOf(entry), 'text/html');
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
  for (const el of [...doc.querySelectorAll('[style*="url("]')]) el.setAttribute('style', await css(el.getAttribute('style')!, entry));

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
  for (const el of [...doc.querySelectorAll('[srcset]')]) {
    const parts = await Promise.all(el.getAttribute('srcset')!.split(/,\s+/).map(async (one) => {
      const [ref = '', ...size] = one.trim().split(/\s+/);
      return [await asData(ref, entry) ?? ref, ...size].join(' ');
    }));
    el.setAttribute('srcset', parts.join(', '));
  }

  // What a script may ask for while the page runs: pictures it names, and data for its fetch().
  const code = js.join('\n');
  const assets: Record<string, string> = {};
  const data: Record<string, string> = {};
  let dataLeft = MAX_DATA_BYTES;
  const siteRoot = entry.split('/').slice(0, -1).join('/');
  const known = new Set<string>();
  const loadText = async (path: string): Promise<string> => {
    if (path in data) return data[path]!;
    const size = sizes.get(path) ?? 0;
    if (size > dataLeft) return '';
    dataLeft -= size;
    return data[path] = await textOf(path);
  };
  if (code.trim()) {
    const near = source.files.map((f) => f.path).filter((p) => p !== entry && (!siteRoot || p.startsWith(`${siteRoot}/`)));
    const named = (path: string, text: string) => text.includes(path.split('/').pop()!);
    let texts = code;
    for (const path of near.filter(isData)) if (named(path, code)) texts += await loadText(path);
    for (const path of near.filter(isPicture)) if (named(path, texts)) { known.add(path); assets[path] = dataUrl(await bytesOf(path), MIME[extension(path)]!); }
  }

  const first = (tag: string, text: string, type?: string): void => {
    const el = doc.createElement(tag);
    if (type) el.setAttribute('type', type);
    el.textContent = text;
    doc.head.prepend(el);
  };
  if (Object.keys(modules).length) {
    const own = doc.querySelector('script[type="importmap"]');
    let imports: Record<string, string> = {};
    try { imports = (JSON.parse(own?.textContent ?? '{}') as { imports?: Record<string, string> }).imports ?? {}; } catch { /* the page's own is broken: it is no use to it either way */ }
    own?.remove();
    first('script', inScript(JSON.stringify({ imports: { ...imports, ...modules } })), 'importmap');
  }
  first('script', inScript(harness({ entry, assets, data })));
  const base = doc.createElement('base');
  base.href = SITE;
  doc.head.prepend(base);
  return { html: `<!doctype html>\n${doc.documentElement.outerHTML}`, missing: [...missing].slice(0, 20) };
}
