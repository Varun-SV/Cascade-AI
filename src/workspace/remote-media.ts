// Pictures for a run whose files are in a workspace this machine cannot read: a browser
// sandbox, whose files live in the user's tab. Two things go wrong there without this.
//
// - A picture the run generates or finds is saved on the server, where code in the
//   sandbox cannot reach it, so a picture book drawn there was drawn in code shapes
//   instead. `mirror` copies each one into the sandbox (images/<name>).
// - view_image could not see a file in the sandbox, so a run delivered a PDF nobody had
//   looked at (a star over the main character's face on the cover). `reader` asks the
//   tab for a picture of the file: an image as it is, a PDF's page rendered.

import type { MediaMirror } from '../tools/generate-media.js';
import { loadSharp, type StoredImage, type WorkspaceImageReader } from '../media/report-images.js';
import type { WebPages } from '../core/tiers/page-mend.js';
import type { RemoteWorkspace } from './remote.js';
import { MAX_INPUT_BYTES, readChanged } from './protocol.js';

/** The most base64 a copy sends in one file_write, leaving room for the rest of the call. */
const MAX_COPY_BASE64 = MAX_INPUT_BYTES - 64 * 1024;
/** The longest edge a copy is shrunk to when it is too large to send as it is: plenty for a printed page. */
const COPY_EDGE = 2048;

const SAFE_NAME = /[^A-Za-z0-9._-]+/g;

/** A file name to save under in the sandbox's images folder. */
export function copyName(filename: string, ext?: string): string {
  const base = (filename.split(/[\\/]/).pop() ?? '').replace(SAFE_NAME, '-').replace(/^[-.]+/, '').slice(0, 80) || 'image';
  return ext ? base.replace(/\.[A-Za-z0-9]+$/, '') + ext : base;
}

/**
 * The bytes to copy: as they are when they fit one call, else re-encoded as a JPEG at
 * most COPY_EDGE pixels a side, at falling quality until they fit. Null when they cannot
 * be made to fit (no image library here).
 */
async function fitForCopy(data: Buffer): Promise<{ data: Buffer; ext?: string } | null> {
  if (Math.ceil(data.length / 3) * 4 <= MAX_COPY_BASE64) return { data };
  const sharp = await loadSharp();
  if (!sharp) return null;
  for (const quality of [90, 80, 70]) {
    const out = await sharp(data).rotate().resize({ width: COPY_EDGE, height: COPY_EDGE, fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#ffffff' }).jpeg({ quality }).toBuffer();
    if (Math.ceil(out.length / 3) * 4 <= MAX_COPY_BASE64) return { data: out, ext: '.jpg' };
  }
  return null;
}

/** What a `_snapshot` call answers (protocol.ts INTERNAL_CALLS). */
interface Snapshot { mime: string; data: string; width: number; height: number; pages?: number; notes?: string }
/** The most of a page's notes a run is given. */
const MAX_NOTES = 4000;

function readSnapshot(text: string): Snapshot {
  let j: Partial<Snapshot>;
  try { j = JSON.parse(text) as Partial<Snapshot>; } catch { throw new Error('the workspace sent back something that is not a picture'); }
  if (typeof j.data !== 'string' || typeof j.mime !== 'string' || !/^image\/(png|jpeg|webp|gif)$/.test(j.mime)
    || typeof j.width !== 'number' || typeof j.height !== 'number' || j.width <= 0 || j.height <= 0) {
    throw new Error('the workspace sent back something that is not a picture');
  }
  return j as Snapshot;
}

/** A workspace's answer that means the file is not there: view_image then looks elsewhere. */
const NOT_THERE = /no such file|not found|does not exist|ENOENT|FileNotFoundError/i;

export function remoteWorkspaceMedia(remote: Pick<RemoteWorkspace, 'request' | 'scriptCalled'>): { mirror: MediaMirror; reader: WorkspaceImageReader; pages: WebPages } {
  const mirror: MediaMirror = async (asset) => {
    if (!asset.mimeType.startsWith('image/')) return null;
    const fit = await fitForCopy(asset.data);
    if (!fit) return null;
    const path = `images/${copyName(asset.filename, fit.ext)}`;
    await remote.request('file_write', { path, content: fit.data.toString('base64'), encoding: 'base64' });
    return path;
  };

  const reader: WorkspaceImageReader = async (path, { page, width, signal }) => {
    let text: string;
    try {
      text = await remote.request('_snapshot', { path, ...(page ? { page } : {}), ...(width ? { width } : {}) }, signal);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (NOT_THERE.test(message)) return null;
      throw err;
    }
    const s = readSnapshot(text);
    const image: StoredImage = { bytes: Buffer.from(s.data, 'base64'), mime: s.mime, width: Math.round(s.width), height: Math.round(s.height),
      ...(typeof s.notes === 'string' && s.notes ? { notes: s.notes.slice(0, MAX_NOTES) } : {}) };
    return image;
  };

  const strings = (value: unknown): string[] => {
    if (!Array.isArray(value) || !value.every((v) => typeof v === 'string')) throw new Error('The browser returned an incomplete page check.');
    return value;
  };
  const pages: WebPages = {
    // Older tabs return an array of all existing pages. Only a change report is evidence.
    scriptChanges: async (signal) => {
      if (remote.scriptCalled === false) return [];
      const report = JSON.parse(await remote.request('_pages', { scriptChanges: true }, signal)) as { changed?: unknown } | null;
      return readChanged(report?.changed);
    },
    // The tab knows which pages use a changed file, and which pages a script may have created.
    list: async (touched, signal) => strings(JSON.parse(await remote.request('_pages', { touched }, signal))),
    check: async (path, signal) => strings((JSON.parse(await remote.request('_snapshot', { path, press: true }, signal)) as { faults?: unknown }).faults),
  };
  return { mirror, reader, pages };
}
