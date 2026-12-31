// A picture of a file in this tab's sandbox, for the run to look at (view_image): the
// server asks with the workspace protocol's internal `_snapshot` call (src/workspace/
// protocol.ts INTERNAL_CALLS). An image comes back as it is when it is small enough, else
// scaled down; a PDF comes back as one page, rendered here with pdf.js. Without this a
// run could not see what it made in the sandbox, and delivered a picture book whose cover
// had a star over the main character's face.

import type { SiteFiles } from '../preview/site.js';
import type { BrowserSandbox } from './sandbox.js';
import { resolveSandboxFile } from './paths.js';
import { bundlePage, missingFiles } from '../preview/bundle.js';
import { checkPage, type PageLook } from '../preview/frame.js';
import { forSnapshot } from '../preview/hosts.js';
import { pageFaults, pageNotes } from '../preview/notes.js';

/** The most bytes a picture sent back may be: as base64 it stays under the protocol's 256K-character result. */
export const MAX_SNAPSHOT_BYTES = 170 * 1024;
/** The longest edge a picture is sent at: enough to read a page's text and see its details. */
export const SNAPSHOT_EDGE = 1600;

export interface Snapshot { mime: string; data: string; width: number; height: number; pages?: number; notes?: string; context?: string; faults?: string[]; missing?: string[]; syntaxErrors?: string[] }

/** Something drawable at a size: a decoded image or a rendered page. */
export interface Drawable {
  width: number;
  height: number;
  /** Encodes it at this scale (0-1] and JPEG quality (0-1]. */
  encode(scale: number, quality: number): Promise<Uint8Array>;
}

export interface SnapshotDeps {
  /** Decodes an image file's bytes. */
  image(bytes: Uint8Array): Promise<Drawable>;
  /** Renders one page (1 = first) of a PDF, its longest edge about SNAPSHOT_EDGE; with the page count. */
  pdfPage(bytes: Uint8Array, page: number): Promise<{ page: Drawable; pages: number }>;
  /** Opens a web page out of sight and takes a picture of one screen of it (preview/frame.ts). */
  webPage(html: string, opts: { width?: number; screen?: number; hosts?: readonly string[]; press?: boolean; signal?: AbortSignal }): Promise<PageLook>;
}

const IMAGE_TYPES: Array<[RegExp, string]> = [
  [/^\x89PNG/, 'image/png'],
  [/^\xff\xd8\xff/, 'image/jpeg'],
  [/^GIF8/, 'image/gif'],
  [/^RIFF....WEBP/s, 'image/webp'],
];

function head(bytes: Uint8Array): string {
  return String.fromCharCode(...bytes.subarray(0, 16));
}

/** The image type of these bytes, if they are one sent as they are. */
export function sniffImage(bytes: Uint8Array): string | null {
  const h = head(bytes);
  return IMAGE_TYPES.find(([re]) => re.test(h))?.[1] ?? null;
}

export const isPdf = (bytes: Uint8Array): boolean => head(bytes).startsWith('%PDF');

function toBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(out);
}

/** Encodes `d` as a JPEG no larger than MAX_SNAPSHOT_BYTES: lower quality first, then smaller. */
export async function encodeToFit(d: Drawable): Promise<{ bytes: Uint8Array; width: number; height: number }> {
  let scale = Math.min(1, SNAPSHOT_EDGE / Math.max(d.width, d.height));
  for (let tries = 0; tries < 8; tries++) {
    for (const quality of [0.85, 0.7, 0.55]) {
      const bytes = await d.encode(scale, quality);
      if (bytes.length <= MAX_SNAPSHOT_BYTES) {
        return { bytes, width: Math.max(1, Math.round(d.width * scale)), height: Math.max(1, Math.round(d.height * scale)) };
      }
    }
    scale *= 0.75;
  }
  throw new Error('The picture could not be made small enough to send.');
}

/**
 * The picture of `path` in the sandbox. Rejects saying "No such file" when the sandbox
 * has none there, which the server reads as "not in this workspace".
 */
export async function snapshotFile(
  sandbox: SiteFiles & Partial<Pick<BrowserSandbox, 'onStatus'>>,
  input: Record<string, unknown>,
  deps: SnapshotDeps = browserDeps,
): Promise<Snapshot> {
  // It ends with the sandbox it is of: a page that is open then had leave from a user whose files are gone.
  const { life } = sandbox;
  const end = new AbortController();
  const stopped = (): void => { if (sandbox.life !== life) end.abort(new Error('The sandbox stopped meanwhile, so there is no picture of it.')); };
  const quiet = sandbox.onStatus?.(stopped);
  const ended = new Promise<never>((_, no) => { end.signal.addEventListener('abort', () => { no(end.signal.reason as Error); }, { once: true }); });
  ended.catch(() => {}); // nobody may be waiting just then
  const check = (): void => { stopped(); end.signal.throwIfAborted(); };
  const still = async <T>(work: Promise<T>): Promise<T> => { const got = await Promise.race([work, ended]); check(); return got; };
  try {
    return await still(look(sandbox, input, deps, still, check, end.signal));
  } finally { quiet?.(); }
}

async function look(
  sandbox: SiteFiles, input: Record<string, unknown>, deps: SnapshotDeps,
  still: <T>(work: Promise<T>) => Promise<T>, check: () => void, signal: AbortSignal,
): Promise<Snapshot> {
  const asked = typeof input['path'] === 'string' ? input['path'].trim() : '';
  if (!asked) throw new Error('path is required.');
  // Exactly the listed file the path names: never another one whose path it ends with.
  const files = await still(sandbox.files());
  const hit = resolveSandboxFile(files, asked);
  if (!hit) throw new Error(`No such file in the sandbox: ${asked}`);
  const number = (name: string) => (typeof input[name] === 'number' && Number.isInteger(input[name]) && (input[name] as number) > 0 ? input[name] as number : undefined);
  if (/\.html?$/i.test(hit.path)) {
    // As the user has it before them, with what the site keeps.
    const former = Array.isArray(input['changed']) ? new Set<string>(input['changed']) : undefined;
    const made = await still(bundlePage(hit.path, { files, former, check, read: (path) => sandbox.read(path), ...(sandbox.given ? { given: () => sandbox.given!() } : {}) }));
    // Only a live, online look may reuse a visible preview's host grants.
    const isolated = input['press'] === true || (!!sandbox.offline && await still(sandbox.offline()) !== false);
    const { html, missing: bundled, unbuilt, hosts } = forSnapshot(sandbox, hit.path, made, isolated);
    const width = number('width');
    const screen = number('page');
    const seen = await deps.webPage(html, { signal, hosts, ...(width ? { width } : {}), ...(screen ? { screen } : {}), ...(input['press'] === true ? { press: true } : {}) });
    const drawn = await deps.image(Uint8Array.from(atob(seen.picture.split(',')[1]!), (c) => c.charCodeAt(0)));
    const fit = await encodeToFit(drawn);
    const missing = missingFiles(hit.path, files, bundled, seen.failedResources, former);
    // A folder can hide files from this run. Its host checks which paths can be reported.
    const verify = input['verifyMissing'] === true;
    const report = verify ? [] : missing;
    const pending = verify && !unbuilt && missing.length > 0 && input['press'] !== true;
    return {
      mime: 'image/jpeg', data: toBase64(fit.bytes), width: fit.width, height: fit.height, pages: seen.screens,
      notes: pageNotes(seen, report, unbuilt, pending), faults: pageFaults(seen, report, unbuilt),
      // The host may need to drop script errors caused by files this look could not read.
      ...(pending ? { context: pageNotes({ ...seen, problems: [] }, [], false, true) } : {}),
      ...(verify ? { missing: unbuilt ? [] : missing, syntaxErrors: seen.syntaxErrors ?? [] } : {}),
    };
  }
  const bytes = await sandbox.read(hit.path);

  if (isPdf(bytes)) {
    const want = typeof input['page'] === 'number' && Number.isInteger(input['page']) ? input['page'] : 1;
    const { page, pages } = await deps.pdfPage(bytes, want);
    const fit = await encodeToFit(page);
    return { mime: 'image/jpeg', data: toBase64(fit.bytes), width: fit.width, height: fit.height, pages };
  }

  const type = sniffImage(bytes);
  if (!type) throw new Error(`${hit.path} is not a picture or a PDF, so it cannot be shown. Read it with file_read instead.`);
  const image = await deps.image(bytes);
  // Small enough as it is: sent untouched, so the run sees exactly what it made.
  if (bytes.length <= MAX_SNAPSHOT_BYTES && Math.max(image.width, image.height) <= SNAPSHOT_EDGE && type !== 'image/gif') {
    return { mime: type, data: toBase64(bytes), width: image.width, height: image.height };
  }
  const fit = await encodeToFit(image);
  return { mime: 'image/jpeg', data: toBase64(fit.bytes), width: fit.width, height: fit.height };
}

// ── In the browser ─────────────────────────────

function canvas(width: number, height: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(width));
  c.height = Math.max(1, Math.round(height));
  return c;
}

/** A JPEG of `source` at this scale, on white (a transparent picture would turn black). */
function encodeFrom(source: CanvasImageSource, width: number, height: number): Drawable['encode'] {
  return async (scale, quality) => {
    const c = canvas(width * scale, height * scale);
    const ctx = c.getContext('2d');
    if (!ctx) throw new Error('This browser cannot draw the picture.');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(source, 0, 0, c.width, c.height);
    const blob = await new Promise<Blob | null>((resolve) => c.toBlob(resolve, 'image/jpeg', quality));
    if (!blob) throw new Error('This browser could not encode the picture.');
    return new Uint8Array(await blob.arrayBuffer());
  };
}

type PdfJs = typeof import('pdfjs-dist');
let pdfjs: Promise<PdfJs> | undefined;

/** pdf.js, loaded the first time a PDF is shown: most runs never need it. */
function loadPdfJs(): Promise<PdfJs> {
  pdfjs ??= Promise.all([import('pdfjs-dist'), import('pdfjs-dist/build/pdf.worker.min.mjs?url')]).then(([lib, worker]) => {
    lib.GlobalWorkerOptions.workerSrc = (worker as { default: string }).default;
    return lib;
  });
  return pdfjs;
}

export const browserDeps: SnapshotDeps = {
  webPage: checkPage,
  async image(bytes) {
    const bitmap = await createImageBitmap(new Blob([bytes as BlobPart]));
    return { width: bitmap.width, height: bitmap.height, encode: encodeFrom(bitmap, bitmap.width, bitmap.height) };
  },
  async pdfPage(bytes, n) {
    const lib = await loadPdfJs();
    // A copy: pdf.js takes the buffer over.
    const task = lib.getDocument({ data: bytes.slice() });
    const doc = await task.promise;
    try {
      if (n < 1 || n > doc.numPages) throw new Error(`This PDF has ${doc.numPages} page${doc.numPages === 1 ? '' : 's'}; there is no page ${n}.`);
      const page = await doc.getPage(n);
      const base = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: SNAPSHOT_EDGE / Math.max(base.width, base.height) });
      const c = canvas(viewport.width, viewport.height);
      const ctx = c.getContext('2d');
      if (!ctx) throw new Error('This browser cannot draw the page.');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, c.width, c.height);
      await page.render({ canvas: c, canvasContext: ctx, viewport }).promise;
      return { page: { width: c.width, height: c.height, encode: encodeFrom(c, c.width, c.height) }, pages: doc.numPages };
    } finally {
      void task.destroy();
    }
  },
};
