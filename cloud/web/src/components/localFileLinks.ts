// Links in a reply to a file the run made in its workspace (`[the stories](stories.pdf)`).
// Such a path is not a web address: as a plain link it resolved against the site and
// opened its home page. Markdown.tsx renders these as a button that fetches the file
// from this chat's sandbox in the browser (LocalFileContext), and never navigates.

import { createContext } from 'react';

/** Opens a file from this chat's sandbox: true when it was found and saved. */
export type OpenLocalFile = (path: string) => Promise<boolean>;

/** Set by the chat panel; null where no sandbox can answer (the file viewer, a test). */
export const LocalFileContext = createContext<OpenLocalFile | null>(null);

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
