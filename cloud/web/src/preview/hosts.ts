// The web addresses a user has let the pages of a sandbox load from. Kept with the sandbox, so
// that the run sees the page as the user does, and gone with it.

import { isGiven } from '../../../../src/core/given-files.js';
import { KEPT_HERE } from './bundle.js';
import { canonicalHost } from './frame.js';
import type { Kept } from './harness.js';

/** Of a sandbox, until it starts anew. By host, one entry for each yes: the fingerprints of the user's own files that the question named. */
interface Allowed { life: number | undefined; hosts: Map<string, ReadonlySet<string>[]>; kept: { all: Kept | null; own: Set<string>; theirs: Set<string>; raw?: string } }
const allowed = new WeakMap<object, Allowed>();
type Place = object & { readonly life?: number };
const of = (place: Place): Allowed => {
  let all = allowed.get(place);
  if (!all || all.life !== place.life) { all = { life: place.life, hosts: new Map(), kept: { all: null, own: new Set(), theirs: new Set() } }; allowed.set(place, all); }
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

/** The page's part of what is asked: its text, its files, and which are the user's. */
interface Page { html: string; files: readonly string[]; theirs: readonly string[]; own: readonly string[] }

/**
 * What a page of the site keeps, for the next one. What it had of the user's goes with it: it may have kept that, and
 * the next page may load from a host that was allowed for a page without it.
 */
export function keep(place: Place, all: Kept, by: Pick<Page, 'own' | 'theirs'> & { raw?: string }): void {
  const { kept } = of(place);
  // Storage can carry values forward from a different page, draft or withheld script.
  // Remember a single contributing bundle only until the first mismatch.
  kept.raw = !kept.all || kept.raw === by.raw ? by.raw : undefined;
  kept.all = all;
  if (!Object.keys(all.local).length && !Object.keys(all.session).length && !Object.keys(all.cookies).length) {
    kept.all = null;
    kept.raw = undefined;
    kept.own.clear();
    kept.theirs.clear();
    return;
  }
  for (const mark of by.own) kept.own.add(mark);
  for (const name of by.theirs) kept.theirs.add(name);
}

/** A folder look has its own read policy. Reuse storage only when its freshly
 * built page matches every contributor. Host consent still checks the file fingerprints. */
export function forSnapshot<T extends Page>(source: Place & { preview?(entry: string): object | undefined }, entry: string, page: T, isolated: boolean) {
  const live = !isolated && source.preview?.(entry);
  const copy = withKept(live && of(live).kept.raw === page.html ? live : source, page);
  return { ...copy, hosts: isolated ? [] : allowedHosts(live || source, copy.own) };
}

/** The page with what the site's pages kept so far, and with what of the user's that may hold. */
export function withKept<T extends Page>(place: Place, page: T): T {
  const { all, own, theirs } = of(place).kept;
  const both = (a: Iterable<string>, b: Iterable<string>): string[] => [...new Set([...a, ...b])];
  // It stands in a script, which nothing in it may end.
  const text = JSON.stringify(all).replace(/</g, '\\u003c');
  return { ...page, html: page.html.replace(`"${KEPT_HERE}"`, () => text), files: both(theirs, page.files), theirs: both(theirs, page.theirs), own: both(own, page.own) };
}

/** What a page has in it, for the question: the user's own files first, and by name. */
export function inIt(files: readonly string[]): string {
  const all = [...files].sort((a, b) => Number(isGiven(b)) - Number(isGiven(a)));
  const own = all.filter(isGiven).length;
  const shown = Math.max(4, own);
  return all.slice(0, shown).join(', ') + (all.length > shown ? ` and ${all.length - shown} more` : '');
}
