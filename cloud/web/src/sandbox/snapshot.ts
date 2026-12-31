// A picture of a file in this tab's sandbox, for the run to look at (view_image): the
// server asks with the workspace protocol's internal `_snapshot` call (src/workspace/
// protocol.ts INTERNAL_CALLS). An image comes back as it is when it is small enough, else
// scaled down; a PDF comes back as one page, rendered here with pdf.js. Without this a
// run could not see what it made in the sandbox, and delivered a picture book whose cover
// had a star over the main character's face.

import type { BrowserSandbox } from './sandbox.js';
import { resolveSandboxFile } from './paths.js';
import { canvas, checkPage, decodeImage, encodeFrom, encodeToFit, lookAtPage, MAX_SNAPSHOT_BYTES, SNAPSHOT_EDGE, toBase64, type Drawable, type LookDeps, type SiteFiles, type Snapshot } from '@cascade/preview';

export { encodeToFit, MAX_SNAPSHOT_BYTES, SNAPSHOT_EDGE, type Drawable, type Snapshot };

export interface SnapshotDeps extends LookDeps {
  /** Renders one page (1 = first) of a PDF, its longest edge about SNAPSHOT_EDGE; with the page count. */
  pdfPage(bytes: Uint8Array, page: number): Promise<{ page: Drawable; pages: number }>;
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
  if (/\.html?$/i.test(hit.path)) return lookAtPage(sandbox, hit.path, input, deps, files, { still, check, signal });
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
  image: decodeImage,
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
