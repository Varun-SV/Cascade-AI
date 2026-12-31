// Pictures a run is sent: drawn in the browser, as JPEGs small enough to send.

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

export function toBase64(bytes: Uint8Array): string {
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

export function canvas(width: number, height: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(width));
  c.height = Math.max(1, Math.round(height));
  return c;
}

/** A JPEG of `source` at this scale, on white (a transparent picture would turn black). */
export function encodeFrom(source: CanvasImageSource, width: number, height: number): Drawable['encode'] {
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

/** An image file's bytes, decoded. */
export async function decodeImage(bytes: Uint8Array): Promise<Drawable> {
  const bitmap = await createImageBitmap(new Blob([bytes as BlobPart]));
  return { width: bitmap.width, height: bitmap.height, encode: encodeFrom(bitmap, bitmap.width, bitmap.height) };
}
