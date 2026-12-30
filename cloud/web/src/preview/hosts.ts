// The web addresses a user has let the pages of a sandbox load from. Kept with the sandbox, so
// that the run sees the page as the user does, and gone with it.

import { isAttached } from './bundle.js';
import { canonicalHost } from './frame.js';

const allowed = new WeakMap<object, { hosts: Set<string>; attached: Set<string> }>();

/**
 * For a page with these files in it. The user allowed a host for a page that they saw, and its pictures and
 * scripts change as it is built. A file of their own that was not in it then is another matter: they are asked again.
 */
export const allowedHosts = (sandbox: object, files: readonly string[]): string[] => {
  const all = allowed.get(sandbox);
  return all && files.every((f) => !isAttached(f) || all.attached.has(f)) ? [...all.hosts] : [];
};

export function allowHosts(sandbox: object, hosts: readonly string[], files: readonly string[]): void {
  const all = allowed.get(sandbox) ?? { hosts: new Set<string>(), attached: new Set<string>() };
  // Hosts of before that were held back for a new file are not meant by this click.
  if (files.some((f) => isAttached(f) && !all.attached.has(f))) all.hosts.clear();
  for (const given of hosts) { const host = canonicalHost(given); if (host) all.hosts.add(host); }
  for (const f of files) if (isAttached(f)) all.attached.add(f);
  allowed.set(sandbox, all);
}

/** What a page has in it, for the question: the user's own files first, and by name. */
export function inIt(files: readonly string[]): string {
  const all = [...files].sort((a, b) => Number(isAttached(b)) - Number(isAttached(a)));
  const own = all.filter(isAttached).length;
  const shown = Math.max(4, own);
  return all.slice(0, shown).join(', ') + (all.length > shown ? ` and ${all.length - shown} more` : '');
}
