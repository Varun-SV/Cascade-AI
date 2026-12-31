// ─────────────────────────────────────────────
//  Cascade AI — Real images for reports
// ─────────────────────────────────────────────
//
//  A report about real things (a product, a place, a page the run looked at)
//  is better with the real picture than with an invented one, and the real one
//  costs nothing: generating an image is the most expensive call a run makes.
//  This module finds, fetches, keeps and marks up real images:
//
//    • ImageAssets — the images a run has made or found, by the locator the
//      sink returned, so a later step can mark one up or credit it;
//    • fetchImage — one image from the web, through the SSRF guard, checked to
//      be a real raster picture, normalised (orientation, size, no metadata);
//    • pageImages / commonsImages — where to look: a page's own pictures (its
//      og:image, its product data, its large images) and Wikimedia Commons;
//    • annotateImage — circles, boxes, arrows, highlights, labels, numbers and
//      blurs drawn on a copy.
//
//  sharp is loaded lazily: a host without it still runs, and only marking up or
//  normalising says why it can't.

import type { GeneratedAsset } from '../core/multimodal/generate.js';
import { parseHtml, type Node } from '../tools/open-web/html.js';
import { safeFetch } from '../tools/utils/safe-fetch.js';
import type { MayRead } from '../workspace/site-files.js';

/** A rectangle in an image's own pixels. */
export interface Box { x: number; y: number; w: number; h: number }

/** Where an image came from, for the caption under it in a report. */
export interface ImageSource {
  kind: 'web' | 'screenshot' | 'annotated' | 'generated' | 'attached';
  /** The image's own address, for a web image. */
  url?: string;
  /** The page it is on, or the page a screenshot is of. */
  page?: string;
  /** Who made it, when the source says (Wikimedia Commons does). */
  credit?: string;
  license?: string;
  /** ISO date, for a screenshot. */
  capturedAt?: string;
}

export interface StoredImage {
  bytes: Buffer;
  mime: string;
  width: number;
  height: number;
  source?: ImageSource;
  /** For a screenshot: where each control the page view listed was, by ref. */
  boxes?: Record<string, Box>;
  /** For a web page: how much of it this is, and what went wrong in it. The page's own words, among them. */
  notes?: string;
}

/** Images kept per run, at most. The oldest goes first. */
export const MAX_STORED_IMAGES = 40;
/** Bytes kept per run, at most. */
export const MAX_STORED_BYTES = 80 * 1024 * 1024;

/**
 * The images a run has made or found, by locator (a workspace path on the
 * desktop, a file address in the cloud). Bounded: a long run drops its oldest.
 */
/**
 * Reads a picture of a file in a workspace this machine cannot read itself: a browser
 * sandbox, whose files live in the user's tab. A PDF comes back as the picture of one
 * page, a web page as one screen of it, `width` pixels wide. `mayRead`: what the run may
 * read, for files of this machine. Check `isOffline` before allowing network access: reading a
 * dependency can make the worker local-only. Null when there is no such file there.
 */
export type WorkspaceImageReader = (path: string, opts: { page?: number; width?: number; signal?: AbortSignal; mayRead?: MayRead; isOffline?: () => boolean }) => Promise<StoredImage | null>;

export class ImageAssets {
  private readonly images = new Map<string, StoredImage>();
  private bytes = 0;
  private workspaceReader?: WorkspaceImageReader;

  /** Where view_image looks for a workspace file this machine does not hold (WorkspaceImageReader). */
  setReader(reader: WorkspaceImageReader | undefined): void {
    this.workspaceReader = reader;
  }

  get reader(): WorkspaceImageReader | undefined {
    return this.workspaceReader;
  }

  set(locator: string, image: StoredImage): void {
    const old = this.images.get(locator);
    if (old) { this.bytes -= old.bytes.length; this.images.delete(locator); }
    this.images.set(locator, image);
    this.bytes += image.bytes.length;
    while (this.images.size > MAX_STORED_IMAGES || this.bytes > MAX_STORED_BYTES) {
      const [first, img] = this.images.entries().next().value as [string, StoredImage];
      if (first === locator) break;
      this.images.delete(first);
      this.bytes -= img.bytes.length;
    }
  }

  get(locator: string): StoredImage | undefined {
    return this.images.get(locator.trim());
  }

  /**
   * The sink, keeping what passes through it. An image generated, found,
   * captured or marked up can then be marked up again by its locator.
   */
  recording<A extends Pick<GeneratedAsset, 'data' | 'mimeType' | 'filename'>>(
    sink: (asset: A) => Promise<string>,
    source?: ImageSource,
  ): (asset: A) => Promise<string> {
    return async (asset) => {
      const locator = await sink(asset);
      if (asset.mimeType.startsWith('image/')) {
        const size = await measure(asset.data).catch(() => undefined);
        if (size) this.set(locator, { bytes: asset.data, mime: asset.mimeType, ...size, ...(source ? { source } : {}) });
      }
      return locator;
    };
  }
}

// ── sharp, lazily ──────────────────────────────

type Sharp = typeof import('sharp').default;
let sharpModule: Promise<Sharp | null> | undefined;

/** sharp, or null where it isn't installed or won't load on this platform. */
export function loadSharp(): Promise<Sharp | null> {
  sharpModule ??= import('sharp').then((m) => ((m as { default?: Sharp }).default ?? m) as Sharp).catch(() => null);
  return sharpModule;
}

export class ImageToolsUnavailableError extends Error {
  constructor() {
    super('Image processing is not available on this machine (the sharp library could not be loaded).');
    this.name = 'ImageToolsUnavailableError';
  }
}

async function measure(bytes: Buffer): Promise<{ width: number; height: number } | undefined> {
  const sharp = await loadSharp();
  if (!sharp) return undefined;
  const m = await sharp(bytes).metadata();
  return m.width && m.height ? { width: m.width, height: m.height } : undefined;
}

// ── Fetching one image ─────────────────────────

/** Largest image downloaded. A product photo is rarely over 2 MB. */
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
/** Longest edge kept: plenty for a page of a report, and a tenth of the bytes of a camera original. */
export const MAX_IMAGE_EDGE = 1600;
/** Smaller than this is an icon, a logo or a tracking pixel, not a picture of the thing. */
export const MIN_IMAGE_EDGE = 120;
const FETCH_TIMEOUT_MS = 15_000;

export type ImageFetch = (url: string, init: RequestInit) => Promise<Response>;

export class ImageFetchError extends Error {}

/**
 * One image from the web: fetched through the SSRF guard, refused unless it is
 * a raster picture (PNG, JPEG, WebP, GIF, AVIF; never SVG, which can carry
 * script and links), turned upright, shrunk to MAX_IMAGE_EDGE and stripped of
 * its metadata (a phone photo's GPS position among it).
 */
export async function fetchImage(
  url: string,
  opts: { signal?: AbortSignal; fetcher?: ImageFetch; referer?: string; maxEdge?: number } = {},
): Promise<{ bytes: Buffer; mime: string; width: number; height: number }> {
  const sharp = await loadSharp();
  if (!sharp) throw new ImageToolsUnavailableError();
  const timeout = AbortSignal.timeout(FETCH_TIMEOUT_MS);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
  const res = await (opts.fetcher ?? safeFetch)(url, {
    signal,
    headers: {
      accept: 'image/avif,image/webp,image/png,image/jpeg,image/gif;q=0.9',
      ...(opts.referer ? { referer: opts.referer } : {}),
    },
  });
  if (!res.ok) throw new ImageFetchError(`the image answered ${res.status}`);
  const type = (res.headers.get('content-type') ?? '').toLowerCase();
  if (type && !type.startsWith('image/') && !type.startsWith('application/octet-stream')) {
    throw new ImageFetchError(`not an image (${type.split(';')[0]})`);
  }
  if (type.includes('svg')) throw new ImageFetchError('an SVG drawing, not a picture');
  const declared = Number(res.headers.get('content-length') ?? 0);
  if (declared > MAX_IMAGE_BYTES) throw new ImageFetchError('the image is too large');
  const raw = await readCapped(res, MAX_IMAGE_BYTES);
  let meta: import('sharp').Metadata;
  try {
    meta = await sharp(raw, { limitInputPixels: 40_000_000 }).metadata();
  } catch {
    throw new ImageFetchError('the file is not an image this can read');
  }
  if (!meta.format || meta.format === 'svg' || !meta.width || !meta.height) throw new ImageFetchError('the file is not a picture');
  if (Math.min(meta.width, meta.height) < MIN_IMAGE_EDGE) throw new ImageFetchError(`too small to be a picture of the thing (${meta.width}×${meta.height})`);
  const keepAlpha = meta.hasAlpha === true && (meta.format === 'png' || meta.format === 'webp' || meta.format === 'gif');
  const pipeline = sharp(raw, { limitInputPixels: 40_000_000, animated: false })
    .rotate()
    .resize({ width: opts.maxEdge ?? MAX_IMAGE_EDGE, height: opts.maxEdge ?? MAX_IMAGE_EDGE, fit: 'inside', withoutEnlargement: true });
  const out = keepAlpha
    ? await pipeline.png({ compressionLevel: 9 }).toBuffer({ resolveWithObject: true })
    : await pipeline.jpeg({ quality: 85, mozjpeg: true }).toBuffer({ resolveWithObject: true });
  return { bytes: out.data, mime: keepAlpha ? 'image/png' : 'image/jpeg', width: out.info.width, height: out.info.height };
}

async function readCapped(res: Response, max: number): Promise<Buffer> {
  if (!res.body) return Buffer.from(await res.arrayBuffer()).subarray(0, max + 1);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) { await reader.cancel().catch(() => {}); throw new ImageFetchError('the image is too large'); }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

// ── Where to look ──────────────────────────────

export interface ImageCandidate {
  url: string;
  /** The page it was found on. */
  page: string;
  /** What the page says it shows: its alt text, or the page's title. */
  alt?: string;
  /** How sure: the page's chosen picture (og:image, product data) before an image in its body. */
  rank: number;
  credit?: string;
  license?: string;
}

/** What image finding reads off a tag, besides the reader's own attributes. */
const IMAGE_ATTRS = ['src', 'srcset', 'data-src', 'data-srcset', 'alt', 'width', 'height', 'rel', 'type'];

/** Candidates kept per page, at most. */
const PAGE_CANDIDATES = 6;

/**
 * The pictures a page offers for what it is about, best first: the image it
 * names for sharing (og:image, twitter:image, image_src), the images in its
 * product or article data (JSON-LD), then large images in its body. Addresses
 * are made absolute against the page (and its <base href>).
 */
export function pageImages(html: string, pageUrl: string): ImageCandidate[] {
  const root = parseHtml(html, { extraAttrs: IMAGE_ATTRS, keepJsonLd: true });
  // The document's base is its first <base href>, wherever it sits: a picture
  // named before it in the source is still relative to it.
  const firstBase = (node: Node): string | undefined => {
    if (node.tag === 'base' && node.attrs['href']) return node.attrs['href'];
    for (const c of node.children) if (typeof c !== 'string') { const b = firstBase(c); if (b) return b; }
    return undefined;
  };
  let base = pageUrl;
  const declared = firstBase(root);
  if (declared) { try { base = new URL(declared, pageUrl).toString(); } catch { /* the page's own address */ } }
  let title = '';
  const found = new Map<string, ImageCandidate>();
  const add = (raw: string | undefined, rank: number, alt?: string): void => {
    if (!raw) return;
    let url: string;
    try { url = new URL(raw.trim(), base).toString(); } catch { return; }
    if (!/^https?:/i.test(url) || /\.svg(?:$|[?#])/i.test(url) || url.length > 2000) return;
    const seen = found.get(url);
    if (!seen || seen.rank > rank) found.set(url, { url, page: pageUrl, rank, ...(alt ? { alt } : seen?.alt ? { alt: seen.alt } : {}) });
  };
  const scripts: string[] = [];
  const walk = (node: Node): void => {
    const a = node.attrs;
    switch (node.tag) {
      case 'title': title = textOf(node).trim(); break;
      case 'meta': {
        const key = (a['property'] ?? a['name'] ?? '').toLowerCase();
        if (key === 'og:image' || key === 'og:image:secure_url' || key === 'og:image:url') add(a['content'], 0);
        else if (key === 'twitter:image' || key === 'twitter:image:src') add(a['content'], 1);
        break;
      }
      case 'link':
        if ((a['rel'] ?? '').toLowerCase().split(/\s+/).includes('image_src')) add(a['href'], 1);
        break;
      case 'script':
        if ((a['type'] ?? '').toLowerCase().includes('ld+json')) scripts.push(textOf(node));
        break;
      case 'img': {
        const w = Number(a['width'] ?? 0);
        const h = Number(a['height'] ?? 0);
        // Declared small: an icon. Undeclared: maybe, ranked last.
        if ((w && w < MIN_IMAGE_EDGE) || (h && h < MIN_IMAGE_EDGE)) break;
        const src = largestFromSrcset(a['srcset'] ?? a['data-srcset']) ?? a['data-src'] ?? a['src'];
        if (src && /logo|icon|sprite|avatar|badge|pixel|spacer|1x1/i.test(src)) break;
        add(src, w >= 300 || h >= 300 ? 3 : 4, a['alt']?.trim() || undefined);
        break;
      }
    }
    for (const c of node.children) if (typeof c !== 'string') walk(c);
  };
  walk(root);
  for (const json of scripts) for (const url of jsonLdImages(json)) add(url, 2);
  const out = [...found.values()].sort((x, y) => x.rank - y.rank).slice(0, PAGE_CANDIDATES);
  for (const c of out) if (!c.alt && title) c.alt = title;
  return out;
}

function textOf(node: Node): string {
  return node.children.map((c) => (typeof c === 'string' ? c : textOf(c))).join('');
}

function largestFromSrcset(srcset: string | undefined): string | undefined {
  if (!srcset) return undefined;
  let best: { url: string; w: number } | undefined;
  for (const part of srcset.split(',')) {
    const [url, size] = part.trim().split(/\s+/);
    if (!url) continue;
    const w = size ? parseFloat(size) * (size.endsWith('x') ? 1000 : 1) : 0;
    if (!best || w > best.w) best = { url, w };
  }
  return best?.url;
}

/** Image addresses in JSON-LD: `image` as a string, a list, or an ImageObject, anywhere in the graph. */
export function jsonLdImages(json: string): string[] {
  let data: unknown;
  try { data = JSON.parse(json); } catch { return []; }
  const out: string[] = [];
  const visit = (v: unknown, depth: number): void => {
    if (depth > 8 || out.length >= PAGE_CANDIDATES || !v || typeof v !== 'object') return;
    if (Array.isArray(v)) { for (const x of v) visit(x, depth + 1); return; }
    const o = v as Record<string, unknown>;
    const img = o['image'];
    const take = (x: unknown): void => {
      if (typeof x === 'string') out.push(x);
      else if (x && typeof x === 'object' && !Array.isArray(x)) {
        const u = (x as Record<string, unknown>)['url'] ?? (x as Record<string, unknown>)['contentUrl'];
        if (typeof u === 'string') out.push(u);
      }
    };
    if (Array.isArray(img)) img.forEach(take); else take(img);
    for (const [k, x] of Object.entries(o)) if (k !== 'image') visit(x, depth + 1);
  };
  visit(data, 0);
  return out;
}

const COMMONS_API = 'https://commons.wikimedia.org/w/api.php';

/**
 * Freely licensed pictures from Wikimedia Commons, with their author and
 * licence: the right source for places, landmarks, animals, plants, people in
 * public life and historical subjects. Rarely has a current product.
 */
export async function commonsImages(query: string, opts: { signal?: AbortSignal; fetcher?: ImageFetch; limit?: number } = {}): Promise<ImageCandidate[]> {
  const params = new URLSearchParams({
    action: 'query', format: 'json', origin: '*', generator: 'search', gsrnamespace: '6',
    gsrsearch: `${query} filetype:bitmap`, gsrlimit: String(Math.min(opts.limit ?? 5, 10)),
    prop: 'imageinfo', iiprop: 'url|extmetadata|size', iiurlwidth: String(MAX_IMAGE_EDGE),
  });
  const timeout = AbortSignal.timeout(FETCH_TIMEOUT_MS);
  const res = await (opts.fetcher ?? safeFetch)(`${COMMONS_API}?${params}`, {
    signal: opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout,
    headers: { accept: 'application/json' },
  });
  if (!res.ok) return [];
  const body = await res.json().catch(() => null) as {
    query?: { pages?: Record<string, {
      title?: string; index?: number;
      imageinfo?: Array<{ thumburl?: string; url?: string; descriptionurl?: string; width?: number; height?: number;
        extmetadata?: Record<string, { value?: string } | undefined> }>;
    }> };
  } | null;
  const pages = Object.values(body?.query?.pages ?? {}).sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  const out: ImageCandidate[] = [];
  for (const p of pages) {
    const info = p.imageinfo?.[0];
    const url = info?.thumburl ?? info?.url;
    if (!url || /\.svg(?:$|[?#])/i.test(info?.url ?? '')) continue;
    const meta = info?.extmetadata ?? {};
    const plain = (k: string): string | undefined => {
      const v = meta[k]?.value;
      return v ? htmlText(v).replace(/\s+/g, ' ').trim().slice(0, 120) || undefined : undefined;
    };
    out.push({
      url,
      page: info?.descriptionurl ?? `https://commons.wikimedia.org/wiki/${encodeURIComponent(p.title ?? '')}`,
      rank: 0,
      alt: (plain('ImageDescription') ?? p.title?.replace(/^File:/, '').replace(/\.[a-z]+$/i, ''))?.slice(0, 120),
      ...(plain('Artist') ? { credit: plain('Artist') } : {}),
      ...(plain('LicenseShortName') ? { license: plain('LicenseShortName') } : {}),
    });
  }
  return out;
}

/**
 * The text of a snippet of HTML, as Commons gives an author or a description.
 * Read character by character, not with a replace: whatever sits between a
 * `<` and the next `>` is dropped, and no `<` or `>` is ever kept, so no way
 * of nesting or breaking a tag leaves markup in the report's Markdown.
 */
export function htmlText(html: string): string {
  let out = '';
  let inTag = false;
  for (const ch of html) {
    if (ch === '<') { inTag = true; continue; }
    if (ch === '>') { inTag = false; continue; }
    if (!inTag) out += ch;
  }
  return out;
}

// ── Looking closer ─────────────────────────────

/** Longest edge of a picture shown to a model: what vision models read at full detail. */
export const VIEW_EDGE = 1536;
/** A region shown smaller than this is enlarged to it, so its detail can be seen. */
const VIEW_MIN_EDGE = 768;
/** Gridlines per side when a grid is asked for. */
const GRID_LINES = 4;
/**
 * Smallest region cut, in the original's pixels: a smaller one is widened
 * around its centre. A worker that zoomed to 20 pixels of faint text got
 * enlarged noise and read it wrong; at this size the detail is there to read.
 */
export const VIEW_MIN_REGION = 128;
/** Shown up to this many pixels, a picture goes lossless: JPEG blurs the small detail a close look is for. */
const VIEW_LOSSLESS_PIXELS = 1_200_000;

/** The part of an image to show: [x, y, width, height] in its pixels, or all four as fractions 0-1. */
export type ViewRegion = [number, number, number, number];

export interface ImageView {
  bytes: Buffer;
  mime: 'image/jpeg' | 'image/png';
  /** Size of what is shown. */
  width: number;
  height: number;
  /** The region shown, in the original's pixels. */
  region: Box;
  /** The original's size, upright. */
  original: { width: number; height: number };
}

/**
 * A region of the image, enlarged or shrunk to be read at full detail, as a
 * model would see it: a camouflaged animal or a line of small print that is a
 * few dozen pixels in a large photo can be looked at closely, one part at a
 * time. With `grid`, lines at each quarter of the region are drawn on it,
 * labelled with their place as fractions of the WHOLE image, so the next region
 * can be given in those numbers.
 */
export async function viewImage(
  image: Pick<StoredImage, 'bytes'>,
  opts: { region?: ViewRegion; grid?: boolean; enhance?: boolean } = {},
): Promise<ImageView> {
  const sharp = await loadSharp();
  if (!sharp) throw new ImageToolsUnavailableError();
  const upright = await sharp(image.bytes, { limitInputPixels: 100_000_000 }).rotate().png().toBuffer({ resolveWithObject: true });
  const W = upright.info.width;
  const H = upright.info.height;
  let r: Box = { x: 0, y: 0, w: W, h: H };
  if (opts.region) {
    const v = opts.region;
    if (v.length !== 4 || v.some((n) => typeof n !== 'number' || !Number.isFinite(n))) throw new Error('region is [x, y, width, height].');
    const fractional = v.every((n) => n >= 0 && n <= 1);
    const [x, y, w, h] = fractional ? [v[0] * W, v[1] * H, v[2] * W, v[3] * H] : v;
    if (w <= 0 || h <= 0 || x >= W || y >= H || x + w <= 0 || y + h <= 0) {
      throw new Error(`region is outside the image (${W}×${H}). Give [x, y, width, height] in pixels, or all four as fractions 0-1.`);
    }
    r = clampBox(widened({ x, y, w, h }, W, H), W, H);
  }
  const longest = Math.max(r.w, r.h);
  const scale = longest > VIEW_EDGE ? VIEW_EDGE / longest : longest < VIEW_MIN_EDGE ? Math.min(4, VIEW_MIN_EDGE / longest) : 1;
  const outW = Math.max(1, Math.round(r.w * scale));
  const outH = Math.max(1, Math.round(r.h * scale));
  let pipeline = sharp(upright.data).extract({ left: r.x, top: r.y, width: r.w, height: r.h });
  if (opts.enhance) {
    // Faint detail in a busy picture: noise smoothed, the region's own range
    // of tones stretched to black and white, then a little more contrast.
    // Text at 85% opacity in film grain that a model misread three times
    // reads plainly this way. In grey: colour is what hides it.
    pipeline = sharp(await pipeline.greyscale().median(3).normalise({ lower: 2, upper: 99 }).linear(1.3, -38).png().toBuffer());
  }
  pipeline = pipeline.resize({ width: outW, height: outH, fit: 'fill', kernel: 'lanczos3' });
  if (opts.grid) {
    const enlarged = await pipeline.png().toBuffer();
    pipeline = sharp(enlarged).composite([{ input: Buffer.from(gridSvg(outW, outH, r, W, H)), left: 0, top: 0 }]);
  }
  const lossless = outW * outH <= VIEW_LOSSLESS_PIXELS;
  const flat = pipeline.flatten({ background: '#ffffff' });
  const out = lossless
    ? await flat.png({ compressionLevel: 6 }).toBuffer({ resolveWithObject: true })
    : await flat.jpeg({ quality: 92 }).toBuffer({ resolveWithObject: true });
  return { bytes: out.data, mime: lossless ? 'image/png' : 'image/jpeg', width: out.info.width, height: out.info.height, region: r, original: { width: W, height: H } };
}

/** A region at least VIEW_MIN_REGION on each side (or the whole side), around the same centre, inside W×H. */
function widened(b: Box, W: number, H: number): Box {
  const grow = (start: number, size: number, total: number): [number, number] => {
    const want = Math.min(total, Math.max(size, VIEW_MIN_REGION));
    const centre = start + size / 2;
    const from = Math.max(0, Math.min(total - want, centre - want / 2));
    return [from, want];
  };
  const [x, w] = grow(b.x, b.w, W);
  const [y, h] = grow(b.y, b.h, H);
  return { x, y, w, h };
}

/** Gridlines over a region shown at outW×outH, labelled as fractions of the whole W×H image. */
function gridSvg(outW: number, outH: number, r: Box, W: number, H: number): string {
  const parts: string[] = [];
  const font = Math.max(11, Math.round(Math.min(outW, outH) / 40));
  const label = (text: string, x: number, y: number, anchor: string) =>
    `<text x="${x}" y="${y}" font-family="sans-serif" font-size="${font}" text-anchor="${anchor}" fill="#ffffff" stroke="#000000" stroke-width="${Math.max(2, font / 5)}" paint-order="stroke">${text}</text>`;
  const frac = (n: number) => (Math.round(n * 1000) / 1000).toString();
  for (let i = 0; i <= GRID_LINES; i++) {
    const t = i / GRID_LINES;
    const x = Math.round(t * outW);
    const y = Math.round(t * outH);
    if (i > 0 && i < GRID_LINES) {
      parts.push(`<line x1="${x}" y1="0" x2="${x}" y2="${outH}" stroke="#ffff00" stroke-opacity="0.8" stroke-width="2" stroke-dasharray="8 6"/>`);
      parts.push(`<line x1="0" y1="${y}" x2="${outW}" y2="${y}" stroke="#ffff00" stroke-opacity="0.8" stroke-width="2" stroke-dasharray="8 6"/>`);
    }
    const fx = frac((r.x + t * r.w) / W);
    const fy = frac((r.y + t * r.h) / H);
    parts.push(label(`x ${fx}`, Math.min(Math.max(x, 4), outW - 4), font + 2, i === 0 ? 'start' : i === GRID_LINES ? 'end' : 'middle'));
    parts.push(label(`y ${fy}`, 4, Math.min(Math.max(y + font / 2, font * 2.4), outH - 4), 'start'));
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${outW}" height="${outH}" viewBox="0 0 ${outW} ${outH}">${parts.join('')}</svg>`;
}

// ── Marking up ─────────────────────────────────

export type MarkShape = 'circle' | 'box' | 'arrow' | 'highlight' | 'label' | 'number' | 'blur';

export interface Mark {
  shape: MarkShape;
  /** Where: a box in pixels, or as fractions of the image (all four between 0 and 1). */
  box?: [number, number, number, number];
  /** Or a control from the screenshot's page view, by its ref (e14). */
  ref?: string;
  /** Text for a label, an arrow or a circle; a number's digits. */
  text?: string;
  /** A CSS colour name or #hex. Default red (highlight: yellow). */
  color?: string;
  /** For an arrow: where it starts, in the same units as box. Default: up and to the left of it. */
  from?: [number, number];
}

/** Marks per call, at most. */
export const MAX_MARKS = 24;
const COLOR = /^(?:#[0-9a-f]{3,8}|[a-z]{3,20})$/i;

/**
 * A copy of the image with the marks drawn on it, as PNG. A blur is applied to
 * the pixels themselves (to hide a name or a number), everything else is drawn
 * over them. Throws on a mark that names a ref the screenshot doesn't have, or
 * a box outside the image, so the model can correct it.
 */
export async function annotateImage(
  image: Pick<StoredImage, 'bytes' | 'width' | 'height' | 'boxes'>,
  marks: Mark[],
): Promise<{ bytes: Buffer; width: number; height: number }> {
  const sharp = await loadSharp();
  if (!sharp) throw new ImageToolsUnavailableError();
  if (!marks.length) throw new Error('Give at least one mark.');
  if (marks.length > MAX_MARKS) throw new Error(`At most ${MAX_MARKS} marks at once.`);
  // Upright first, and measured as it now is: a photo whose EXIF says "turn
  // 90°" is taller than its stored width says, and the overlay must match.
  const upright = await sharp(image.bytes).rotate().png().toBuffer({ resolveWithObject: true });
  const W = upright.info.width;
  const H = upright.info.height;
  const resolved = marks.map((m, i) => ({ ...m, at: boxOf(m, i, W, H, image.boxes) }));

  let base = sharp(upright.data);
  const blurs = resolved.filter((m) => m.shape === 'blur');
  if (blurs.length) {
    const composites = [];
    for (const m of blurs) {
      const r = clampBox(pad(m.at, 4), W, H);
      // Made opaque (on white) before it goes on: a patch with any transparency
      // left, laid over the original, would let the sharp original show through.
      const region = await sharp(upright.data).extract({ left: r.x, top: r.y, width: r.w, height: r.h })
        .flatten({ background: '#ffffff' })
        .blur(Math.max(8, Math.min(r.w, r.h) / 6)).png().toBuffer();
      composites.push({ input: region, left: r.x, top: r.y });
    }
    base = sharp(await base.composite(composites).png().toBuffer());
  }
  const svg = overlaySvg(resolved.filter((m) => m.shape !== 'blur'), W, H);
  const out = await base.composite([{ input: Buffer.from(svg), left: 0, top: 0 }]).png({ compressionLevel: 9 }).toBuffer({ resolveWithObject: true });
  return { bytes: out.data, width: out.info.width, height: out.info.height };
}

function boxOf(m: Mark, i: number, W: number, H: number, boxes?: Record<string, Box>): Box {
  const which = `Mark ${i + 1} (${m.shape})`;
  if (m.ref) {
    const b = boxes && Object.hasOwn(boxes, m.ref) ? boxes[m.ref] : undefined;
    if (!b) throw new Error(`${which}: ${m.ref} is not on this screenshot.${boxes ? ` Refs on it: ${Object.keys(boxes).slice(0, 30).join(', ')}.` : ' Only a screenshot from browser_control capture has refs.'}`);
    return b;
  }
  if (!m.box || m.box.length !== 4 || m.box.some((v) => typeof v !== 'number' || !Number.isFinite(v))) {
    throw new Error(`${which}: give a box [x, y, width, height] or a ref.`);
  }
  const fractional = m.box.every((v) => v >= 0 && v <= 1);
  const [x, y, w, h] = fractional ? [m.box[0] * W, m.box[1] * H, m.box[2] * W, m.box[3] * H] : m.box;
  if (w <= 0 || h <= 0 || x >= W || y >= H || x + w <= 0 || y + h <= 0) {
    throw new Error(`${which}: the box is outside the ${W}×${H} image.`);
  }
  return { x, y, w, h };
}

function pad(b: Box, p: number): Box { return { x: b.x - p, y: b.y - p, w: b.w + 2 * p, h: b.h + 2 * p }; }

function clampBox(b: Box, W: number, H: number): { x: number; y: number; w: number; h: number } {
  const x = Math.max(0, Math.floor(b.x));
  const y = Math.max(0, Math.floor(b.y));
  const w = Math.max(1, Math.min(W - x, Math.ceil(b.w + Math.min(0, b.x))));
  const h = Math.max(1, Math.min(H - y, Math.ceil(b.h + Math.min(0, b.y))));
  return { x, y, w, h };
}

const xml = (s: string): string => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!);

function overlaySvg(marks: Array<Mark & { at: Box }>, W: number, H: number): string {
  const stroke = Math.max(3, Math.round(Math.min(W, H) / 220));
  const font = Math.max(14, Math.round(Math.min(W, H) / 40));
  const parts: string[] = [];
  const label = (text: string, x: number, y: number, color: string): void => {
    const t = xml(text.slice(0, 80));
    const w = Math.ceil(t.length * font * 0.58) + font;
    const h = Math.round(font * 1.6);
    const lx = Math.max(2, Math.min(W - w - 2, x));
    const ly = Math.max(2, Math.min(H - h - 2, y));
    parts.push(`<rect x="${lx}" y="${ly}" width="${w}" height="${h}" rx="${Math.round(h / 3)}" fill="${color}" fill-opacity="0.92"/>`);
    parts.push(`<text x="${lx + font / 2}" y="${ly + h * 0.7}" font-family="DejaVu Sans, Arial, Helvetica, sans-serif" font-size="${font}" font-weight="bold" fill="#ffffff">${t}</text>`);
  };
  for (const m of marks) {
    const c = m.color && COLOR.test(m.color) ? m.color : m.shape === 'highlight' ? '#ffd400' : '#e11d48';
    const b = m.at;
    const above = (h: number) => (b.y - h - 6 >= 0 ? b.y - h - 6 : b.y + b.h + 6);
    switch (m.shape) {
      case 'circle': {
        const p = stroke * 3;
        parts.push(`<ellipse cx="${b.x + b.w / 2}" cy="${b.y + b.h / 2}" rx="${b.w / 2 + p}" ry="${b.h / 2 + p}" fill="none" stroke="${c}" stroke-width="${stroke}"/>`);
        if (m.text) label(m.text, b.x, above(font * 1.6) - p, c);
        break;
      }
      case 'box':
        parts.push(`<rect x="${b.x - stroke}" y="${b.y - stroke}" width="${b.w + 2 * stroke}" height="${b.h + 2 * stroke}" rx="${stroke * 2}" fill="none" stroke="${c}" stroke-width="${stroke}"/>`);
        if (m.text) label(m.text, b.x, above(font * 1.6), c);
        break;
      case 'highlight':
        parts.push(`<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" fill="${c}" fill-opacity="0.35"/>`);
        if (m.text) label(m.text, b.x, above(font * 1.6), '#1f2937');
        break;
      case 'label':
        label(m.text ?? '', b.x, b.y, c);
        break;
      case 'number': {
        const r = font;
        const cx = Math.max(r, Math.min(W - r, b.x));
        const cy = Math.max(r, Math.min(H - r, b.y));
        parts.push(`<circle cx="${cx}" cy="${cy}" r="${r}" fill="${c}" stroke="#ffffff" stroke-width="2"/>`);
        parts.push(`<text x="${cx}" y="${cy + font * 0.35}" text-anchor="middle" font-family="DejaVu Sans, Arial, Helvetica, sans-serif" font-size="${font}" font-weight="bold" fill="#ffffff">${xml((m.text ?? '').slice(0, 3))}</text>`);
        break;
      }
      case 'arrow': {
        const tx = b.x + b.w / 2;
        const ty = b.y + b.h / 2;
        const fractional = m.box?.every((v) => v >= 0 && v <= 1) ?? false;
        const [fx, fy] = m.from
          ? (fractional ? [m.from[0] * W, m.from[1] * H] : m.from)
          : [Math.max(10, tx - Math.max(80, b.w)), Math.max(10, ty - Math.max(80, b.h))];
        // Stop at the box's edge, not its middle.
        const len = Math.hypot(tx - fx, ty - fy) || 1;
        const reach = Math.max(0, len - Math.min(b.w, b.h) / 2 - stroke);
        const ex = fx + ((tx - fx) * reach) / len;
        const ey = fy + ((ty - fy) * reach) / len;
        const ang = Math.atan2(ey - fy, ex - fx);
        const head = stroke * 5;
        const p1 = [ex - head * Math.cos(ang - 0.45), ey - head * Math.sin(ang - 0.45)];
        const p2 = [ex - head * Math.cos(ang + 0.45), ey - head * Math.sin(ang + 0.45)];
        parts.push(`<line x1="${fx}" y1="${fy}" x2="${ex - (head / 2) * Math.cos(ang)}" y2="${ey - (head / 2) * Math.sin(ang)}" stroke="${c}" stroke-width="${stroke}" stroke-linecap="round"/>`);
        parts.push(`<polygon points="${ex},${ey} ${p1[0]},${p1[1]} ${p2[0]},${p2[1]}" fill="${c}"/>`);
        if (m.text) label(m.text, fx - font, fy - font * 2, c);
        break;
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${parts.join('')}</svg>`;
}

/** A short "where this came from" line for under the image in a report. */
export function captionFor(source: ImageSource | undefined): string {
  if (!source) return '';
  const site = (u?: string) => { try { return u ? new URL(u).hostname.replace(/^www\./, '') : ''; } catch { return ''; } };
  switch (source.kind) {
    case 'screenshot': return `Screenshot of ${site(source.page) || 'the page'}${source.capturedAt ? `, ${source.capturedAt.slice(0, 10)}` : ''}`;
    case 'web': {
      const who = [source.credit, source.license].filter(Boolean).join(', ');
      return `Image: ${site(source.page) || site(source.url)}${who ? ` (${who})` : ''}`;
    }
    case 'generated': return 'AI-generated image';
    case 'annotated': return '';
    case 'attached': return '';
  }
}
