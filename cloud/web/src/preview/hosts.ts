// The web addresses a user has let the pages of a sandbox load from. Kept with the sandbox, so
// that the run sees the page as the user does, and gone with it.

import { isGiven } from '../../../../src/core/given-files.js';
import { canonicalHost } from './frame.js';

/** By host, one entry for each yes: the user's own files that the question named. */
const allowed = new WeakMap<object, Map<string, ReadonlySet<string>[]>>();

/**
 * For a page with these files in it. The user allowed a host for a page that they saw, and its pictures and
 * scripts change as it is built. A file of their own is another matter: each host may get only those that one
 * yes to this very host named together.
 */
export function allowedHosts(sandbox: object, files: readonly string[]): string[] {
  const own = files.filter(isGiven);
  return [...allowed.get(sandbox) ?? []].filter(([, yeses]) => yeses.some((named) => own.every((f) => named.has(f)))).map(([host]) => host);
}

/** The user's yes to these hosts, for a page with these files in it. */
export function allowHosts(sandbox: object, hosts: readonly string[], files: readonly string[]): void {
  const all = allowed.get(sandbox) ?? new Map<string, ReadonlySet<string>[]>();
  const named = new Set(files.filter(isGiven));
  for (const given of hosts) { const host = canonicalHost(given); if (host) all.set(host, [...all.get(host) ?? [], named]); }
  allowed.set(sandbox, all);
}

/** What a page has in it, for the question: the user's own files first, and by name. */
export function inIt(files: readonly string[]): string {
  const all = [...files].sort((a, b) => Number(isGiven(b)) - Number(isGiven(a)));
  const own = all.filter(isGiven).length;
  const shown = Math.max(4, own);
  return all.slice(0, shown).join(', ') + (all.length > shown ? ` and ${all.length - shown} more` : '');
}
