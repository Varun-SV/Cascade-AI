/**
 * Images the person gives a run: pasted or uploaded with the message, or the
 * address of one in it.
 *
 * Asked to find a camouflaged animal in a pasted photo, a hosted run answered
 * that it could not find an image: only a Complex run's planner was handed it,
 * and then only to describe in words once. A Simple run's worker and a
 * Moderate run's manager and workers never got it at all, and no worker could
 * look again. Now:
 *
 * - each image is kept for the run under a path in the workspace
 *   (`.cascade/inputs/<run>/image-<n>.<ext>`): in memory for the image
 *   tools always, and on disk where the guarded writer allows, so code can
 *   read it;
 * - the request says so, with each path and size, so every tier knows there
 *   is a picture and where;
 * - a Simple run's worker gets the images in its first message, as the model
 *   on its own would;
 * - any worker can look at one, or at a part of it enlarged, with view_image,
 *   as often as it takes, on a model that can see images (a subtask that names
 *   an attached image is routed to one).
 */
import type { ConversationMessage, ImageAttachment } from '../types.js';
import { GIVEN_DIRS } from './given-files.js';
import type { ImageAssets } from '../media/report-images.js';
import { type ImageFetch, fetchImage, loadSharp } from '../media/report-images.js';

/** Where a run's attached images are kept, relative to the workspace. */
export const ATTACHED_DIR = GIVEN_DIRS.images;
/** Images taken from one message, at most: pasted ones and addresses together. */
export const MAX_ATTACHED_IMAGES = 6;
/** Pictures view_image may hand a worker for one request, at most. */
export const MAX_VIEWS_PER_STEP = 3;
/** Largest edge kept of an image fetched from an address the person gave. */
const FETCHED_EDGE = 4096;

export interface AttachedImage {
  /** Its path in the workspace, which is also its name for view_image and annotate_image. */
  path: string;
  width: number;
  height: number;
  mime: string;
  /** For an image fetched from the message: its address. */
  url?: string;
  /** Whether it was also written into the workspace, where code can read it. */
  onDisk: boolean;
}

const MIME_EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };

/** Whether text names one of a run's attached images by its path. */
export function mentionsAttachedImage(text: string): boolean {
  return text.includes(`${ATTACHED_DIR}/`);
}

/**
 * Image addresses in the person's message: http(s) links whose path ends in an
 * image extension. Taken from the latest message only, never from earlier
 * conversation, and at most `max`.
 */
export function imageUrlsIn(message: string, max = MAX_ATTACHED_IMAGES): string[] {
  const found = message.match(/https?:\/\/[^\s<>"'`)\]]+/gi) ?? [];
  const out: string[] = [];
  for (const raw of found) {
    const url = trimTrailingPunctuation(raw);
    let parsed: URL;
    try { parsed = new URL(url); } catch { continue; }
    if (!/\.(png|jpe?g|gif|webp|avif)$/i.test(parsed.pathname)) continue;
    if (!out.includes(url)) out.push(url);
    if (out.length >= max) break;
  }
  return out;
}

/**
 * A link with the sentence's closing punctuation taken off. A loop, not
 * /[.,;:!?]+$/: that pattern backtracks over every run of those characters
 * not at the end, slow on a long message of "!!!!…".
 */
function trimTrailingPunctuation(text: string): string {
  let end = text.length;
  while (end > 0 && '.,;:!?'.includes(text[end - 1]!)) end -= 1;
  return text.slice(0, end);
}

/** This run's folder for its images: its id, kept to safe characters. */
export function attachedDirFor(taskId: string): string {
  const id = taskId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40) || 'run';
  return `${ATTACHED_DIR}/${id}`;
}

/**
 * Keep the run's images where its tools can reach them: in `assets` under
 * their workspace path, and on disk at that path where the workspace takes a
 * write (a failed write leaves view_image and annotate_image working from
 * `assets`). Images that cannot be read are left out, never fatal.
 */
export async function keepAttachedImages(
  images: readonly ImageAttachment[],
  opts: {
    assets: ImageAssets;
    /**
     * Writes a kept image into the workspace, through the guarded writer
     * (tools/utils/guarded-write.ts); false when it was refused or failed.
     * Without it, or when it refuses, the image stays in `assets` only.
     */
    write?: (relPath: string, bytes: Buffer) => Promise<boolean>;
    taskId: string;
    urls?: readonly string[];
    signal?: AbortSignal;
    fetcher?: ImageFetch;
  },
): Promise<{ kept: AttachedImage[]; fetched: ImageAttachment[]; failed: string[] }> {
  const sharp = await loadSharp();
  const kept: AttachedImage[] = [];
  const fetched: ImageAttachment[] = [];
  const failed: string[] = [];
  const dir = attachedDirFor(opts.taskId);
  let n = 0;

  const keep = async (bytes: Buffer, mime: string, url?: string): Promise<void> => {
    let width = 0;
    let height = 0;
    if (sharp) {
      try {
        const meta = await sharp(bytes).metadata();
        width = meta.width ?? 0;
        height = meta.height ?? 0;
      } catch { /* measured below as unknown */ }
    }
    n += 1;
    const rel = `${dir}/image-${n}.${MIME_EXT[mime] ?? 'img'}`;
    opts.assets.set(rel, { bytes, mime, width, height, source: url ? { kind: 'web', url } : { kind: 'attached' } });
    // Every check before any disk side effect; a refusal leaves it in memory.
    const onDisk = opts.write ? await opts.write(rel, bytes).catch(() => false) : false;
    kept.push({ path: rel, width, height, mime, onDisk, ...(url ? { url } : {}) });
  };

  for (const image of images.slice(0, MAX_ATTACHED_IMAGES)) {
    if (image.type !== 'base64' || !image.data) continue;
    try {
      await keep(Buffer.from(image.data, 'base64'), image.mimeType);
    } catch { /* left out */ }
  }
  for (const url of (opts.urls ?? []).slice(0, Math.max(0, MAX_ATTACHED_IMAGES - kept.length))) {
    try {
      const got = await fetchImage(url, { ...(opts.signal ? { signal: opts.signal } : {}), ...(opts.fetcher ? { fetcher: opts.fetcher } : {}), maxEdge: FETCHED_EDGE });
      const mime = got.mime === 'image/png' ? 'image/png' : 'image/jpeg';
      await keep(got.bytes, mime, url);
      fetched.push({ type: 'base64', data: got.bytes.toString('base64'), mimeType: mime });
    } catch (err) {
      failed.push(`${url} (${err instanceof Error ? err.message : String(err)})`);
    }
  }
  return { kept, fetched, failed };
}

/** The lines the request gets: what was attached, where, and how to look. */
export function attachedImagesNote(kept: readonly AttachedImage[], failed: readonly string[] = []): string {
  if (!kept.length && !failed.length) return '';
  const lines: string[] = [];
  if (kept.length) {
    lines.push(`Images the user gave with this message (${kept.length}), kept for this run:`);
    for (const k of kept) {
      const size = k.width && k.height ? `${k.width}×${k.height}` : 'size unknown';
      lines.push(`- ${k.path} (${size}${k.url ? `, from ${k.url}` : ', attached'})`);
    }
    lines.push(`Look at one with view_image (pass its path), and look closer at any part of it with region, as many times as it takes; annotate_image can mark what you find on a copy for the user.${kept.every((k) => k.onDisk) ? ' Code can read the file at that path in the workspace.' : kept.some((k) => k.onDisk) ? ' Code can read the ones saved in the workspace at their paths.' : ''}`);
  }
  if (failed.length) lines.push(`Image addresses in the message that could not be fetched: ${failed.join('; ')}.`);
  return lines.join('\n');
}

/**
 * The request with pictures view_image handed over appended, each after its
 * caption, in one user message: sent with this request only.
 */
export function withViews(
  messages: ConversationMessage[],
  views: ReadonlyArray<{ image: ImageAttachment; caption: string }>,
): ConversationMessage[] {
  if (!views.length) return messages;
  return [
    ...messages,
    { role: 'user', content: views.flatMap((v) => [{ type: 'text' as const, text: v.caption }, { type: 'image' as const, image: v.image }]) },
  ];
}
