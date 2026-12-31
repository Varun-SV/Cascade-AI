// The look a run takes at a web page (view_image): put together from its files, opened out of
// sight, drawn, and told of with what went wrong in it.

import { bundlePage, missingFiles, type SiteFile } from './bundle.js';
import { checkPage, type PageLook } from './frame.js';
import { forSnapshot } from './hosts.js';
import { pageFaults, pageNotes } from './notes.js';
import { decodeImage, encodeToFit, toBase64, type Drawable, type Snapshot } from './picture.js';
import type { SiteFiles } from './site.js';

export interface LookDeps {
  /** Decodes an image file's bytes. */
  image(bytes: Uint8Array): Promise<Drawable>;
  /** Opens a web page out of sight and takes a picture of one screen of it (frame.ts). */
  webPage(html: string, opts: { width?: number; screen?: number; hosts?: readonly string[]; press?: boolean; signal?: AbortSignal }): Promise<PageLook>;
}

/** For files that can go away meanwhile: `still` waits for something only while they are there, and `signal` closes the page once they are not. */
export interface LookEnds {
  still<T>(work: Promise<T>): Promise<T>;
  check(): void;
  signal: AbortSignal;
}

/** `input`: `page`, the screen of it, and `width`, the window's, as view_image was given them; `press`: also when its buttons are pressed. */
export async function lookAtPage(source: SiteFiles, path: string, input: Record<string, unknown>, deps: LookDeps = { image: decodeImage, webPage: checkPage }, known?: readonly SiteFile[], ends?: LookEnds): Promise<Snapshot> {
  const files = known ?? await source.files();
  if (!files.some((f) => f.path === path)) throw new Error(`No such file here: ${path}`);
  const number = (name: string) => (typeof input[name] === 'number' && Number.isInteger(input[name]) && (input[name] as number) > 0 ? input[name] as number : undefined);
  const former = Array.isArray(input['changed']) ? new Set<string>(input['changed']) : undefined;
  const bundled = bundlePage(path, {
    files, former,
    ...(ends ? { check: ends.check } : {}),
    read: (p) => source.read(p),
    ...(source.given ? { given: () => source.given!() } : {}),
  });
  // As the user has it before them, with what the site keeps.
  const made = await (ends ? ends.still(bundled) : bundled);
  const isolated = input['press'] === true || (!!source.offline && await source.offline() !== false);
  ends?.check();
  const { html, missing: absent, unbuilt, hosts } = forSnapshot(source, path, made, isolated);
  const width = number('width');
  const screen = number('page');
  const look = await deps.webPage(html, { ...(ends ? { signal: ends.signal } : {}), hosts, ...(width ? { width } : {}), ...(screen ? { screen } : {}), ...(input['press'] === true ? { press: true } : {}) });
  const drawn = await deps.image(Uint8Array.from(atob(look.picture.split(',')[1]!), (c) => c.charCodeAt(0)));
  const fit = await encodeToFit(drawn);
  // A folder can hide files from this run. Its host checks which paths can be reported.
  const verify = input['verifyMissing'] === true;
  const missing = missingFiles(path, files, absent, look.failedResources, former);
  const report = verify ? [] : missing;
  const pending = verify && !unbuilt && missing.length > 0 && input['press'] !== true;
  return {
    mime: 'image/jpeg', data: toBase64(fit.bytes), width: fit.width, height: fit.height, pages: look.screens,
    notes: pageNotes(look, report, unbuilt, pending), faults: pageFaults(look, report, unbuilt),
    ...(pending ? { context: pageNotes({ ...look, problems: [] }, [], false, true) } : {}),
    ...(verify ? { missing: unbuilt ? [] : missing, syntaxErrors: look.syntaxErrors ?? [] } : {}),
  };
}
