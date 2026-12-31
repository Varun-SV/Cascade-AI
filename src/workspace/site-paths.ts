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

/** Literal resource paths in markup, inline scripts and styles. The repair pass only
 * inspects the page itself. A resource named only by another file gets the index fallback. */
export function pageReferences(page: string, text: string, files: { has(path: string): boolean }): Set<string> {
  const find = siteResolver(page, files);
  const refs = new Set<string>();
  const add = (ref: string): void => {
    const path = find(ref);
    if (path && /\.(?:css|m?js|json|svg)$/i.test(path)) refs.add(path);
  };
  for (const m of text.matchAll(/["'`]([^"'`<>\r\n]+)/g)) add(m[1]!);
  // Unquoted HTML attributes and CSS url().
  for (const m of text.matchAll(/(?:\b(?:src|href|data)\s*=|\burl\()\s*([^"'`<>\s)]+)/gi)) add(m[1]!);
  return refs;
}
