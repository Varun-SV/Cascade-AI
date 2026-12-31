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
export function siteResolver(entry: string, files: { has(path: string): boolean }) {
  return (ref: string, base = entry): string | null => {
    const path = resolveRef(ref, base);
    if (path === null || files.has(path)) return path;
    if (!ref.trim().startsWith('/')) return path;
    const folders = entry.split('/').slice(0, -1);
    for (let n = folders.length; n > 0; n--) {
      const there = [...folders.slice(0, n), path].join('/');
      if (files.has(there)) return there;
    }
    return path;
  };
}

/** A path in a script or stylesheet can be relative to that file, with the site rooted at the page. */
export function pageReferences(page: string, text: string, files: { has(path: string): boolean }, base = page): Set<string> {
  const find = siteResolver(page, files);
  const refs = new Set<string>();
  const add = (ref: string): void => {
    const path = find(ref, base);
    if (path && /\.(?:css|m?js|json|svg)$/i.test(path)) refs.add(path);
  };
  for (const m of text.matchAll(/["'`]([^"'`<>\r\n]+)/g)) add(m[1]!);
  // Unquoted HTML attributes and CSS url().
  for (const m of text.matchAll(/(?:\b(?:src|href|data)\s*=|\burl\()\s*([^"'`<>\s)]+)/gi)) add(m[1]!);
  return refs;
}

/** A sandbox may have a slow serial port. Share the scan limit between pages and their dependencies. */
export const MOST_SITE_READS = 60;

/** Include direct users first. For scripts and styles named by no page, keep checking
 * the nearest index. Data or images may be unrelated work and need a reference. */
export async function includeAssetPages(
  selected: Set<string>, assets: readonly string[], pages: readonly string[],
  refs: ReadonlyMap<string, Set<string>>, sizes: ReadonlyMap<string, number>,
  read: (path: string) => Promise<Uint8Array | null>, remaining = 2 * 1024 * 1024,
): Promise<void> {
  const indirect = new Set(assets);
  for (const [page, paths] of refs) {
    for (const asset of assets) if (paths.has(asset)) { selected.add(page); indirect.delete(asset); }
  }
  const indexes = new Set<string>();
  for (const asset of assets) {
    const dir = asset.split('/');
    while (dir.length) {
      dir.pop();
      const index = ['index.html', 'index.htm'].map((p) => [...dir, p].join('/')).find((p) => pages.includes(p));
      if (!index) continue;
      if (indirect.has(asset) && /\.(?:css|m?js)$/i.test(asset)) selected.add(index);
      else indexes.add(index);
      break;
    }
  }

  const cache = new Map<string, string>();
  const changed = new Set(assets);
  for (const index of indexes) {
    if (selected.has(index)) continue;
    // A Set visits newly discovered dependencies once, including in cyclic imports.
    const pending = new Set(refs.get(index));
    for (const path of pending) {
      if (!/\.(?:css|m?js)$/i.test(path) || /(^|\/)(?:\.|node_modules\/|site-packages\/|__pycache__\/)/.test(path)) continue;
      const size = sizes.get(path);
      if (size === undefined) continue;
      if (!cache.has(path)) {
        if (cache.size + refs.size >= MOST_SITE_READS || size > remaining) continue;
        remaining -= size;
        const bytes = await read(path);
        cache.set(path, bytes ? new TextDecoder().decode(bytes) : '');
      }
      const links = pageReferences(index, cache.get(path)!, sizes, path);
      if ([...links].some((file) => changed.has(file))) { selected.add(index); break; }
      for (const file of links) pending.add(file);
    }
  }
}
