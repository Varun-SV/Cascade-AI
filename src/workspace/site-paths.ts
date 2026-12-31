/** The file that `ref` names from `base`'s folder. Null: an address elsewhere, or nothing to load. */
export function resolveRef(ref: string, base: string): string | null {
  const bare = ref.trim().split(/[?#]/)[0]!;
  if (!bare || /^([a-z][a-z0-9+.-]*:|\/\/)/i.test(bare)) return null;
  let name = bare;
  try { name = decodeURIComponent(bare); } catch { /* a lone % is part of the name */ }
  const out = name.startsWith('/') ? [] : base.split('/').slice(0, -1);
  for (const part of name.split('/')) {
    if (part === '..') { if (!out.length) return null; out.pop(); } else if (part && part !== '.') out.push(part);
  }
  return out.join('/') || null;
}

/** Local paths the preview can load. Absolute paths try the workspace first, then the
 * page's enclosing folders, nearest first, for a site in a subfolder. */
export function siteResolver(entry: string, files: { has(path: string): boolean }, former?: ReadonlySet<string>) {
  return (ref: string, base = entry): string | null => {
    const path = resolveRef(ref, base);
    if (path === null || files.has(path)) return path;
    if (!ref.trim().startsWith('/')) return path;
    const folders = entry.split('/').slice(0, -1);
    // A former location is useful for reporting a missing file only after
    // exhausting the live alternatives. It must never hide a surviving copy.
    let missing = former?.has(path) ? path : undefined;
    for (let n = folders.length; n > 0; n--) {
      const there = [...folders.slice(0, n), path].join('/');
      if (files.has(there)) return there;
      if (!missing && former?.has(there)) missing = there;
    }
    return missing ?? path;
  };
}

/** A path in a script or stylesheet can be relative to that file, with the site rooted at the page. */
export function pageReferences(page: string, text: string, files: { has(path: string): boolean }, base = page): Set<string> {
  const find = siteResolver(page, files);
  const refs = new Set<string>();
  const add = (ref: string, from = base): void => {
    const path = find(ref, from);
    if (path && /\.(?:css|m?js|json|svg)$/i.test(path)) refs.add(path);
  };
  const script = /\.m?js$/i.test(base);
  for (const m of text.matchAll(/["'`]([^"'`<>\r\n]+)/g)) {
    // Browser requests use the document, including the second argument to XHR.open().
    // Imports, import.meta.url and stylesheet references use their own files.
    const before = script ? text.slice(Math.max(0, m.index - 64), m.index) : '';
    const after = m.index + m[0].length + 1; // Past the closing quote.
    const request = /\b(?:fetch|Request)\s*\(\s*$/.test(before)
      || /\.\s*open\s*\(\s*(?:["'`](?:GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)["'`]|[\w$.]+)\s*,\s*$/i.test(before)
      || (/\bURL\s*\(\s*$/.test(before) && /^\s*,\s*document\.baseURI\b/.test(text.slice(after, after + 64)));
    add(m[1]!, request ? page : base);
  }
  // Unquoted HTML attributes and CSS url().
  for (const m of text.matchAll(/(?:\b(?:src|href|data)\s*=|\burl\()\s*([^"'`<>\s)]+)/gi)) add(m[1]!);
  return refs;
}

/** A sandbox may have a slow serial port. Share the scan limit between pages and their dependencies. */
export const MOST_SITE_READS = 60;

/** Include direct users first. For scripts and styles named by no page, keep checking
 * the nearest index. A preview card needs a reference even for these, so it doesn't
 * show an unrelated site. Data and images always need a reference. */
export async function includeAssetPages(
  selected: Set<string>, assets: readonly string[], pages: readonly string[],
  refs: ReadonlyMap<string, Set<string>>, sizes: ReadonlyMap<string, number>,
  read: (path: string) => Promise<Uint8Array | null>, remaining = 2 * 1024 * 1024, requireReference = false,
): Promise<void> {
  const changed = new Set(assets);
  const locations = { has: (path: string) => sizes.has(path) || changed.has(path) };
  const unmatched = new Set(assets);
  const include = (page: string, paths: Set<string>) => {
    for (const path of paths) if (changed.has(path)) { selected.add(page); unmatched.delete(path); }
  };
  for (const [page, paths] of refs) include(page, paths);

  // The same script can be loaded from different page roots. Share its bytes,
  // but resolve its links in the context of each page.
  const cache = new Map<string, string>();
  for (const [page, paths] of refs) {
    // A Set visits newly discovered dependencies once, including in cyclic imports.
    const pending = new Set(paths);
    for (const path of pending) {
      if (selected.has(page) && !unmatched.size) break;
      if (!/\.(?:css|m?js)$/i.test(path) || /(^|\/)(?:\.|node_modules\/|site-packages\/|__pycache__\/)/.test(path)) continue;
      const size = sizes.get(path);
      if (!size) continue;
      if (!cache.has(path)) {
        if (cache.size + refs.size >= MOST_SITE_READS || size > remaining) continue;
        remaining -= size;
        const bytes = await read(path);
        cache.set(path, bytes ? new TextDecoder().decode(bytes) : '');
      }
      const links = pageReferences(page, cache.get(path)!, locations, path);
      include(page, links);
      for (const file of links) pending.add(file);
    }
  }
  if (requireReference) return;
  for (const asset of unmatched) {
    if (!sizes.has(asset) || !/\.(?:css|m?js)$/i.test(asset)) continue;
    const dir = asset.split('/');
    while (dir.length) {
      dir.pop();
      const index = ['index.html', 'index.htm'].map((p) => [...dir, p].join('/')).find((p) => pages.includes(p));
      if (index) { selected.add(index); break; }
    }
  }
}
