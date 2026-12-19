// Links in a reply to a file the run made in its workspace (`[the stories](stories.pdf)`).
// Such a path is not a web address: as a plain link it resolved against the site and
// opened its home page. Markdown.tsx renders these as a button that fetches the file
// from this chat's sandbox in the browser (LocalFileContext), and never navigates.

import { createContext } from 'react';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { gfmFromMarkdown } from 'mdast-util-gfm';
import { gfm } from 'micromark-extension-gfm';
import { normalizeSandboxPath } from '../sandbox/paths.js';

/** Opens a file from this chat's sandbox: true when it was found and saved. */
export type OpenLocalFile = (path: string) => Promise<boolean>;

/** Set by the chat panel; null where no sandbox can answer (the file viewer, a test). */
export const LocalFileContext = createContext<OpenLocalFile | null>(null);

/** The paths of every file in this chat's sandboxes now, relative to the home folder. */
export type ListLocalFiles = () => Promise<string[]>;

/** Set by the chat panel beside LocalFileContext; null where no sandbox can answer. */
export const LocalFilesListContext = createContext<ListLocalFiles | null>(null);

const SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const SANDBOX_HOME = '/home/sandbox/';

/**
 * The workspace path a link names, or null for a real link: one with a scheme (https:,
 * mailto:), a site path (/api/files/…), a protocol-relative URL, or an anchor. A
 * `sandbox:` link and an absolute path in the sandbox's home folder are workspace paths too.
 */
export function localFilePath(href: string | undefined): string | null {
  if (!href) return null;
  let path = href.trim();
  const named = /^sandbox:/i.test(path);
  if (named) path = path.slice('sandbox:'.length);
  else if (SCHEME.test(path)) return null;
  path = path.replace(/[?#].*$/, '');
  if (path.startsWith(SANDBOX_HOME)) path = path.slice(SANDBOX_HOME.length);
  // A site path stays a link; after sandbox: it is a path in the sandbox, as written.
  else if (path.startsWith('/')) return named && !path.startsWith('//') ? path : null;
  while (path.startsWith('./')) path = path.slice(2);
  try { path = decodeURIComponent(path); } catch { /* keep it as written */ }
  return path || null;
}

/** A Markdown tree node, as far as the walk below reads one. */
interface MdNode { type: string; url?: string; identifier?: string; value?: string; children?: MdNode[] }

/**
 * A file path as a reply writes one in backticks: one line, no scheme, ending in a name with an
 * extension. Spaces and any letters are allowed (`out/Annual Report.pdf`, `résumé.pdf`): whether
 * it is a file at all is the sandbox's to say, so a command like `python3 make.py` is only a
 * candidate that the sandbox has no file for.
 */
function pathLike(v: string): boolean {
  return v.length > 0 && v.length <= 300 && !/[\r\n`]/.test(v) && !SCHEME.test(v) && /[^/.\s]\.[\p{L}\p{N}]{1,10}$/u.test(v);
}

/**
 * The workspace paths a reply names in backticks (`` `photos.zip` ``, `` `out/report.pdf` ``),
 * each once, in order. Only candidates: the card is offered for one that is really a file in
 * the sandbox (see Message.tsx), so `` `npm.cmd` `` in an explanation shows nothing. Code
 * blocks are not inline code, and links are linkedLocalFiles' business.
 */
export function namedLocalFiles(markdown: string): string[] {
  const tree = fromMarkdown(markdown, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] }) as MdNode;
  const out: string[] = [];
  const walk = (node: MdNode) => {
    if (node.type === 'inlineCode' && typeof node.value === 'string') {
      const v = node.value.trim();
      // A literal path, not a URL: `#`, `?` and `%20` are part of the name, so no link handling.
      const path = pathLike(v) ? normalizeSandboxPath(v) : null;
      if (path && !out.includes(path)) out.push(path);
    }
    for (const child of node.children ?? []) walk(child);
  };
  walk(tree);
  return out;
}

/**
 * The workspace files a reply links to, each once, in order: the deliverables a card
 * under the reply offers to download. The reply is parsed as the renderer parses it
 * (CommonMark and GFM), so only real links count: a `[x](report.txt)` inside code is
 * text, not a link. Pictures (`![…](…)`) are left out: they show inline.
 */
export function linkedLocalFiles(markdown: string): string[] {
  const tree = fromMarkdown(markdown, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] }) as MdNode;
  // A reference link (`[the stories][1]` … `[1]: stories.pdf`) points at a definition.
  const defined = new Map<string, string>();
  const walk = (node: MdNode, seen: (n: MdNode) => void) => {
    seen(node);
    for (const child of node.children ?? []) walk(child, seen);
  };
  walk(tree, (n) => { if (n.type === 'definition' && n.identifier && n.url) defined.set(n.identifier, n.url); });
  const out: string[] = [];
  walk(tree, (n) => {
    const href = n.type === 'link' ? n.url : n.type === 'linkReference' && n.identifier ? defined.get(n.identifier) : undefined;
    const path = localFilePath(href);
    if (path && !out.includes(path)) out.push(path);
  });
  return out;
}
