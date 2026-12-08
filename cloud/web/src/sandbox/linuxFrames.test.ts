import { describe, expect, it } from 'vitest';
import { MAX_FRAME, frameOf, planWrite } from './linuxFrames';

const ID = 'w9999999999';
const decode = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
const joined = (pieces: Array<{ data: string }>) => {
  const parts = pieces.map((p) => decode(p.data));
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};
/** Every piece's frame, as linuxWorker.ts would send it, fits. */
const allFit = (path: string, pieces: Array<{ data: string; append: boolean }>) =>
  pieces.every((p) => frameOf(ID, '_write_chunk', { path, data: p.data, append: p.append }).length <= MAX_FRAME);

describe('a file_write to the Linux VM', () => {
  it('goes as one line when its encoded frame fits', () => {
    expect(planWrite({ path: 'a.txt', content: 'hello' })).toBeNull();
  });

  it('is split by its encoded size, not its string length: 30,000 CJK characters are about 90 KB of UTF-8', () => {
    const text = '漢'.repeat(30_000);
    expect(text.length).toBeLessThan(MAX_FRAME); // the old check let this through as one line
    const plan = planWrite({ path: 'README.md', content: text })!;
    expect(plan).not.toBeNull();
    expect(plan.pieces.length).toBeGreaterThan(1);
    expect(allFit('README.md', plan.pieces)).toBe(true);
    expect(new TextDecoder().decode(joined(plan.pieces))).toBe(text);
    expect(plan.pieces.map((p) => p.append)).toEqual(plan.pieces.map((_, i) => i > 0));
  });

  it('round-trips Unicode text right at the limit, one character either side', () => {
    // The longest mixed-script text whose own file_write frame still fits.
    const unit = 'aé漢😀';
    const fitsAt = (k: number) => frameOf(ID, 'file_write', { path: 'n.txt', content: unit.repeat(k) }).length <= MAX_FRAME;
    let lo = 1;
    let hi = MAX_FRAME;
    while (lo < hi) { const mid = Math.ceil((lo + hi) / 2); if (fitsAt(mid)) lo = mid; else hi = mid - 1; }
    const n = lo;
    expect(fitsAt(n + 1)).toBe(false);
    const fits = unit.repeat(n);
    expect(planWrite({ path: 'n.txt', content: fits })).toBeNull();
    expect(frameOf(ID, 'file_write', { path: 'n.txt', content: fits }).length).toBeLessThanOrEqual(MAX_FRAME);
    const over = fits + unit;
    const plan = planWrite({ path: 'n.txt', content: over })!;
    expect(plan).not.toBeNull();
    expect(allFit('n.txt', plan.pieces)).toBe(true);
    expect(new TextDecoder().decode(joined(plan.pieces))).toBe(over);
  });

  it('budgets a long non-ASCII path in every piece', () => {
    const path = `${'目录/'.repeat(200)}файл.txt`;
    const plan = planWrite({ path, content: 'x'.repeat(200_000) })!;
    expect(allFit(path, plan.pieces)).toBe(true);
    expect(joined(plan.pieces).length).toBe(200_000);
  });

  it('splits base64 binary by its bytes, and keeps them exact', () => {
    const bytes = Uint8Array.from({ length: 300_000 }, (_, i) => (i * 31) % 256);
    let b64 = '';
    for (let i = 0; i < bytes.length; i += 0x8000) b64 += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    const plan = planWrite({ path: 'b.bin', content: btoa(b64), encoding: 'base64' })!;
    expect(allFit('b.bin', plan.pieces)).toBe(true);
    expect(joined(plan.pieces)).toEqual(bytes);
  });
});
