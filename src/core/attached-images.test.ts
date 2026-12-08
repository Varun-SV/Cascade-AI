import { describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { ImageAssets } from '../media/report-images.js';
import { attachedImagesNote, imageUrlsIn, keepAttachedImages, mentionsAttachedImage, withViews } from './attached-images.js';
import { writeGuardedWorkspaceFile } from '../tools/utils/guarded-write.js';

const png = (w: number, h: number) => sharp({ create: { width: w, height: h, channels: 3, background: '#4a7' } }).png().toBuffer();

describe('imageUrlsIn', () => {
  it('takes image addresses from the message, tidied and once each', () => {
    expect(imageUrlsIn('Find the animal in https://x.example/a/photo.webp, and https://x.example/a/photo.webp. Also https://x.example/page.html'))
      .toEqual(['https://x.example/a/photo.webp']);
    expect(imageUrlsIn('see (https://cdn.example/i.JPG?w=2)')).toEqual(['https://cdn.example/i.JPG?w=2']);
    expect(imageUrlsIn('no images here: https://example.com/')).toEqual([]);
    expect(imageUrlsIn('look: https://x.example/a.png?!?!.')).toEqual(['https://x.example/a.png']);
    // A long run of punctuation inside a link takes no time.
    const t0 = Date.now();
    imageUrlsIn(`https://x.example/${'!'.repeat(50_000)}a.png`);
    expect(Date.now() - t0).toBeLessThan(500);
  });
});

describe('keepAttachedImages', () => {
  it('keeps each image under a workspace path, on disk and for the image tools, and names them in the note', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-attached-'));
    const assets = new ImageAssets();
    const data = (await png(640, 480)).toString('base64');
    const host = { getWorkspaceRoot: () => root, isProtected: () => false };
    const { kept, failed } = await keepAttachedImages([{ type: 'base64', data, mimeType: 'image/png' }], {
      assets, taskId: 'run:1/../x', write: (rel, bytes) => writeGuardedWorkspaceFile(host, rel, bytes),
    });
    expect(failed).toEqual([]);
    expect(kept).toEqual([{ path: '.cascade/inputs/run1x/image-1.png', width: 640, height: 480, mime: 'image/png', onDisk: true }]);
    expect(assets.get(kept[0]!.path)).toMatchObject({ width: 640, height: 480, source: { kind: 'attached' } });
    expect((await fs.readFile(path.join(root, kept[0]!.path))).toString('base64')).toBe(data);

    const note = attachedImagesNote(kept);
    expect(note).toContain('- .cascade/inputs/run1x/image-1.png (640×480, attached)');
    expect(note).toMatch(/view_image/);
    expect(note).toMatch(/Code can read the file at that path/);
    expect(mentionsAttachedImage(note)).toBe(true);
    expect(mentionsAttachedImage('Write a poem')).toBe(false);
  });

  it('keeps the image in memory when the guarded writer refuses, says nothing of a file, and reports an address it could not fetch', async () => {
    const assets = new ImageAssets();
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-attached-'));
    const data = (await png(200, 200)).toString('base64');
    // The workspace protects the folder: nothing reaches the disk.
    const host = { getWorkspaceRoot: () => root, isProtected: (abs: string) => abs.includes('.cascade') };
    const { kept, failed } = await keepAttachedImages([{ type: 'base64', data, mimeType: 'image/png' }], {
      assets, taskId: 't', urls: ['https://img.example/x.png'],
      write: (rel, bytes) => writeGuardedWorkspaceFile(host, rel, bytes),
      fetcher: async () => new Response('gone', { status: 404, headers: { 'content-type': 'text/plain' } }),
    });
    expect(kept).toHaveLength(1);
    expect(kept[0]!.onDisk).toBe(false);
    expect(assets.get(kept[0]!.path)).toBeDefined();
    expect(await fs.readdir(root)).toEqual([]);
    const note = attachedImagesNote(kept, failed);
    expect(note).not.toMatch(/Code can read/);
    expect(failed).toHaveLength(1);
    expect(note).toMatch(/could not be fetched: https:\/\/img\.example\/x\.png \(the image answered 404\)/);
  });
});

describe('withViews', () => {
  it('adds the pictures after their captions in one user message, and nothing when there are none', () => {
    const messages = [{ role: 'user' as const, content: 'hi' }];
    expect(withViews(messages, [])).toBe(messages);
    const image = { type: 'base64' as const, data: 'AQID', mimeType: 'image/jpeg' as const };
    expect(withViews(messages, [{ image, caption: 'closer' }]).at(-1)).toEqual({ role: 'user', content: [{ type: 'text', text: 'closer' }, { type: 'image', image }] });
  });
});
