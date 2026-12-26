// Unpacks a package as npm publishes them: a gzipped tar with everything in one folder, `package/`.
// Only files and folders, and only below the folder it is given: a link, a device or a path that
// leads out ends it, as no package that npm publishes has one.

import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createGunzip } from 'node:zlib';

const BLOCK = 512;
const text = (block: Buffer, from: number, to: number): string => block.toString('utf8', from, to).replace(/\0[^]*$/, '');

/** A number in a tar header: octal digits, or, for a large one, the bytes themselves. */
function number(block: Buffer, from: number, to: number): number {
  if (block[from]! & 0x80) return Number(BigInt(`0x${block.toString('hex', from + 1, to)}`));
  const digits = text(block, from, to).trim();
  if (!/^[0-7]*$/.test(digits)) throw new Error('The package is damaged.');
  return parseInt(digits || '0', 8);
}

/** The `path` of a pax header, which carries names that are too long for the plain one. */
function paxPath(body: Buffer): string | undefined {
  let found: string | undefined;
  for (let at = 0; at < body.length;) {
    const space = body.indexOf(0x20, at);
    const length = space < 0 ? NaN : Number(body.toString('utf8', at, space));
    if (!Number.isInteger(length) || length <= 0 || at + length > body.length) throw new Error('The package is damaged.');
    const [key, ...value] = body.toString('utf8', space + 1, at + length - 1).split('=');
    if (key === 'path') found = value.join('=');
    at += length;
  }
  return found;
}

/** Where an entry goes below `into`. The first folder of its name, whatever it is called, is left away. */
function placeOf(name: string, into: string): string | undefined {
  const parts = name.split('/').filter((part) => part !== '' && part !== '.').slice(1);
  if (!parts.length) return undefined;
  if (parts.some((part) => part === '..' || part.includes('\\') || part.includes('\0') || /^[a-z]:/i.test(part))) throw new Error(`The package has a file outside its folder: ${name}`);
  return path.join(into, ...parts);
}

export async function unpackNpm(archive: string, into: string, signal?: AbortSignal): Promise<void> {
  const source = createReadStream(archive);
  const unzipped = createGunzip();
  source.on('error', (e) => unzipped.destroy(e));
  const stream = source.pipe(unzipped)[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
  let held: Buffer = Buffer.alloc(0);

  /** Hands on the next `size` bytes in pieces. */
  async function pass(size: number, to: (piece: Buffer) => Promise<unknown> | unknown): Promise<void> {
    for (let left = size; left > 0;) {
      if (!held.length) {
        const next = await stream.next();
        if (next.done) throw new Error('The package ends too early.');
        held = next.value;
      }
      const piece = held.subarray(0, left);
      held = held.subarray(piece.length);
      left -= piece.length;
      await to(piece);
    }
  }
  const take = async (size: number): Promise<Buffer> => {
    const pieces: Buffer[] = [];
    await pass(size, (piece) => pieces.push(piece));
    return Buffer.concat(pieces);
  };

  try {
    let longName: string | undefined;
    for (;;) {
      signal?.throwIfAborted();
      const header = await take(BLOCK);
      if (header.every((byte) => byte === 0)) return;
      const sum = header.reduce((all, byte, i) => all + (i >= 148 && i < 156 ? 0x20 : byte), 0);
      if (sum !== number(header, 148, 156)) throw new Error('The package is damaged.');
      const size = number(header, 124, 136);
      const rest = (BLOCK - (size % BLOCK)) % BLOCK;
      const kind = text(header, 156, 157) || '0';
      if (kind === 'x' || kind === 'g' || kind === 'L') {
        if (size > 1 << 20) throw new Error('The package is damaged.');
        const body = await take(size);
        await take(rest);
        if (kind === 'x') longName = paxPath(body);
        if (kind === 'L') longName = text(body, 0, body.length);
        continue;
      }
      const prefix = text(header, 257, 262) === 'ustar' ? text(header, 345, 500) : '';
      const name = longName ?? (prefix ? `${prefix}/${text(header, 0, 100)}` : text(header, 0, 100));
      longName = undefined;
      const place = placeOf(name, into);
      if (kind === '5') { if (place) await fs.mkdir(place, { recursive: true }); await take(rest); continue; }
      if (kind !== '0') throw new Error(`The package has something other than files in it: ${name}`);
      if (!place) throw new Error('The package is damaged.');
      await fs.mkdir(path.dirname(place), { recursive: true });
      const file = await fs.open(place, 'wx', number(header, 100, 108) & 0o111 ? 0o755 : 0o644);
      try { await pass(size, (piece) => file.appendFile(piece)); } finally { await file.close(); }
      await take(rest);
    }
  } finally {
    source.destroy();
    unzipped.destroy();
  }
}
