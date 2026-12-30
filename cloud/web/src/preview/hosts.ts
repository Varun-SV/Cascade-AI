// The web addresses a user has let the pages of a sandbox load from. Kept with the sandbox, so
// that the run sees the page as the user does, and gone with it.

import { isGiven } from '../../../../src/core/given-files.js';
import { canonicalHost } from './frame.js';

/** Of a sandbox, until it starts anew. By host, one entry for each yes: the fingerprints of the user's own files that the question named. */
interface Allowed { life: number | undefined; hosts: Map<string, ReadonlySet<string>[]> }
const allowed = new WeakMap<object, Allowed>();
type Place = object & { readonly life?: number };
const of = (place: Place): Allowed => {
  let all = allowed.get(place);
  if (!all || all.life !== place.life) { all = { life: place.life, hosts: new Map() }; allowed.set(place, all); }
  return all;
};

/**
 * For a page with these files of the user's in it (bundle.ts `own`). The user allowed a host for a page that they
 * saw, and its pictures and scripts change as it is built. A file of their own is another matter: each host may get
 * only those that one yes to this very host named together, and that are the same still.
 */
export const allowedHosts = (place: Place, own: readonly string[]): string[] =>
  [...of(place).hosts].filter(([, yeses]) => yeses.some((named) => own.every((mark) => named.has(mark)))).map(([host]) => host);

/** The user's yes to these hosts, for a page with these files of theirs in it. */
export function allowHosts(place: Place, hosts: readonly string[], own: readonly string[]): void {
  const all = of(place).hosts;
  const named = new Set(own);
  for (const given of hosts) { const host = canonicalHost(given); if (host) all.set(host, [...all.get(host) ?? [], named]); }
}

/** What a page has in it, for the question: the user's own files first, and by name. */
export function inIt(files: readonly string[]): string {
  const all = [...files].sort((a, b) => Number(isGiven(b)) - Number(isGiven(a)));
  const own = all.filter(isGiven).length;
  const shown = Math.max(4, own);
  return all.slice(0, shown).join(', ') + (all.length > shown ? ` and ${all.length - shown} more` : '');
}
