import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { digest, plainDigest } from '../../../../src/preview/browser/digest';

afterEach(() => { vi.unstubAllGlobals(); });

describe('the fingerprint of a file', () => {
  it('is SHA-256, with and without the browser\'s own', async () => {
    for (const size of [0, 1, 54, 55, 56, 63, 64, 65, 119, 120, 128, 1_000, 70_001]) {
      const bytes = Uint8Array.from({ length: size }, (_, n) => (n * 31 + size) & 255);
      const right = createHash('sha256').update(bytes).digest('hex');
      expect(plainDigest(bytes), `${size}`).toBe(right);
      expect(await digest(bytes), `${size}`).toBe(right);
    }
    vi.stubGlobal('crypto', {});
    expect(await digest(new Uint8Array([1]))).toBe(plainDigest(new Uint8Array([1])));
  });
});
