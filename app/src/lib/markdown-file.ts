// A Markdown file on this computer, shown as a page.

/** The file a link or picture in `path` names, or null where it is an address on the web or a place in the page. */
export function besideFile(path: string, link: string): string | null {
  if (!link || link.startsWith('#') || link.startsWith('//') || /^[a-z][a-z0-9+.-]*:/i.test(link)) return null;
  let to: string;
  try { to = decodeURIComponent(link.replace(/[?#].*$/, '')); } catch { return null; }
  // One that begins with a slash is meant from the top of the project, which a file does not know.
  if (!to || to.startsWith('/')) return null;
  const slash = path.includes('\\') ? '\\' : '/';
  const parts = path.split(/[\\/]/).slice(0, -1);
  for (const part of to.split(/[\\/]/)) {
    if (part === '..') { if (parts.length > 1) parts.pop(); } else if (part && part !== '.') parts.push(part);
  }
  return parts.join(slash);
}

/** The name a heading has in a link to it, as GitHub makes it. */
export const sectionName = (heading: string): string => heading.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-');

/** Without the lines at its head that are for programs. */
export const withoutHead = (text: string): string => text.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---[ \t]*(\r?\n|$)/, '');

/** GitHub's marks for a note, a tip or a warning, as a word over it. */
const withNotes = (text: string): string =>
  text.replace(/^([ \t]{0,3}>[ \t]*)\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*$/gim, (_, quote: string, kind: string) => `${quote}**${kind[0]!.toUpperCase()}${kind.slice(1).toLowerCase()}**\n${quote}`);

/** What of a file is shown as a page. */
export const pageOf = (text: string): string => withNotes(withoutHead(text));
