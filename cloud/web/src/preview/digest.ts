// The fingerprint of a file (SHA-256), to know it again by what is in it.

const K = new Uint32Array(64);
const START = new Uint32Array(8);
{
  // The first bits of the roots of the first primes, as the standard has them.
  const part = (x: number): number => Math.floor((x - Math.floor(x)) * 2 ** 32);
  for (let n = 2, i = 0; i < 64; n++) {
    let prime = true;
    for (let d = 2; d * d <= n; d++) if (n % d === 0) { prime = false; break; }
    if (!prime) continue;
    if (i < 8) START[i] = part(Math.sqrt(n));
    K[i++] = part(Math.cbrt(n));
  }
}

/** For a page that came over plain http, as from a server of one's own: a browser has no crypto.subtle there. */
export function plainDigest(bytes: Uint8Array): string {
  const h = START.slice();
  const w = new Uint32Array(64);
  const blocks = Math.ceil((bytes.length + 9) / 64);
  const end = new Uint8Array(64 * (bytes.length % 64 > 55 ? 2 : 1));
  const whole = blocks * 64 - end.length;
  end.set(bytes.subarray(whole));
  end[bytes.length - whole] = 0x80;
  const length = new DataView(end.buffer);
  length.setUint32(end.length - 8, Math.floor(bytes.length / 2 ** 29));
  length.setUint32(end.length - 4, (bytes.length << 3) >>> 0);
  const turn = (x: number, n: number): number => (x >>> n) | (x << (32 - n));
  const take = (from: Uint8Array, at: number): void => {
    for (let i = 0; i < 16; i++) w[i] = (from[at + 4 * i]! << 24) | (from[at + 4 * i + 1]! << 16) | (from[at + 4 * i + 2]! << 8) | from[at + 4 * i + 3]!;
    for (let i = 16; i < 64; i++) {
      const a = w[i - 15]!;
      const b = w[i - 2]!;
      w[i] = w[i - 16]! + (turn(a, 7) ^ turn(a, 18) ^ (a >>> 3)) + w[i - 7]! + (turn(b, 17) ^ turn(b, 19) ^ (b >>> 10));
    }
    let [a, b, c, d, e, f, g, i] = h as unknown as [number, number, number, number, number, number, number, number];
    for (let n = 0; n < 64; n++) {
      const x = (i + (turn(e, 6) ^ turn(e, 11) ^ turn(e, 25)) + ((e & f) ^ (~e & g)) + K[n]! + w[n]!) | 0;
      const y = ((turn(a, 2) ^ turn(a, 13) ^ turn(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      i = g; g = f; f = e; e = (d + x) | 0; d = c; c = b; b = a; a = (x + y) | 0;
    }
    [a, b, c, d, e, f, g, i].forEach((v, n) => { h[n] = h[n]! + v; });
  };
  for (let at = 0; at < whole; at += 64) take(bytes, at);
  for (let at = 0; at < end.length; at += 64) take(end, at);
  return [...h].map((v) => v.toString(16).padStart(8, '0')).join('');
}

export async function digest(bytes: Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle as SubtleCrypto | undefined;
  if (!subtle) return plainDigest(bytes);
  return [...new Uint8Array(await subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>))].map((b) => b.toString(16).padStart(2, '0')).join('');
}
