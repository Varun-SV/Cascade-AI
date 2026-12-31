import { describe, expect, it, vi } from 'vitest';
import { randomBytes } from 'node:crypto';
import sharp from 'sharp';
import { copyName, remoteWorkspaceMedia } from './remote-media.js';
import { pageFaults } from '../core/tiers/page-mend.js';
import { MAX_INPUT_BYTES } from './protocol.js';

/** A workspace that records the calls made of it and answers from `answer`. */
function workspace(answer: (tool: string, input: Record<string, unknown>) => string | Error = () => 'ok') {
  const calls: Array<{ tool: string; input: Record<string, unknown> }> = [];
  const request = vi.fn(async (tool: string, input: Record<string, unknown>) => {
    calls.push({ tool, input });
    const a = answer(tool, input);
    if (a instanceof Error) throw a;
    return a;
  });
  return { calls, remote: { request } };
}

describe('remoteWorkspaceMedia: the mirror', () => {
  it('copies a picture into the workspace\'s images folder, as it is when it fits one call', async () => {
    const { calls, remote } = workspace();
    const png = await sharp({ create: { width: 64, height: 48, channels: 3, background: '#c63' } }).png().toBuffer();
    const at = await remoteWorkspaceMedia(remote).mirror({ data: png, mimeType: 'image/png', filename: 'pip cover/../x?.png' });
    expect(at).toBe('images/x-.png');
    expect(calls).toHaveLength(1);
    expect(calls[0]!.tool).toBe('file_write');
    expect(calls[0]!.input).toMatchObject({ path: 'images/x-.png', encoding: 'base64' });
    expect(Buffer.from(String(calls[0]!.input['content']), 'base64').equals(png)).toBe(true);
  });

  it('shrinks a picture too large to send in one call to a JPEG that fits', async () => {
    const { calls, remote } = workspace();
    // Noise does not compress: a PNG far over the protocol's input limit.
    const big = await sharp(randomBytes(1100 * 1100 * 3), { raw: { width: 1100, height: 1100, channels: 3 } }).png().toBuffer();
    expect(big.length).toBeGreaterThan(MAX_INPUT_BYTES);
    const at = await remoteWorkspaceMedia(remote).mirror({ data: big, mimeType: 'image/png', filename: 'page-1.png' });
    expect(at).toBe('images/page-1.jpg');
    const sent = String(calls[0]!.input['content']);
    expect(sent.length).toBeLessThan(MAX_INPUT_BYTES);
    expect((await sharp(Buffer.from(sent, 'base64')).metadata()).format).toBe('jpeg');
  });

  it('copies nothing that is not a picture', async () => {
    const { calls, remote } = workspace();
    expect(await remoteWorkspaceMedia(remote).mirror({ data: Buffer.from('x'), mimeType: 'audio/mpeg', filename: 'a.mp3' })).toBeNull();
    expect(calls).toHaveLength(0);
  });
});

describe('remoteWorkspaceMedia: the reader', () => {
  it('asks the workspace for a snapshot of the file (a PDF page by number) and reads the picture it sends', async () => {
    const jpeg = await sharp({ create: { width: 30, height: 40, channels: 3, background: '#fff' } }).jpeg().toBuffer();
    const { calls, remote } = workspace(() => JSON.stringify({ mime: 'image/jpeg', data: jpeg.toString('base64'), width: 30, height: 40, pages: 8 }));
    const image = await remoteWorkspaceMedia(remote).reader('book.pdf', { page: 2 });
    expect(calls).toEqual([{ tool: '_snapshot', input: { path: 'book.pdf', page: 2 } }]);
    expect(image).toMatchObject({ mime: 'image/jpeg', width: 30, height: 40 });
    expect(image!.bytes.equals(jpeg)).toBe(true);
  });

  it('asks for a web page at a width, and passes on what went wrong in it, not without end', async () => {
    const { calls, remote } = workspace(() => JSON.stringify({ mime: 'image/png', data: 'eA==', width: 390, height: 40, notes: 'e'.repeat(9000) }));
    const image = await remoteWorkspaceMedia(remote).reader('index.html', { width: 390 });
    expect(calls).toEqual([{ tool: '_snapshot', input: { path: 'index.html', width: 390 } }]);
    expect(image!.notes).toHaveLength(4000);
  });

  it('is null when the workspace has no such file, so view_image looks elsewhere', async () => {
    const { remote } = workspace(() => new Error('No such file in the sandbox: nope.png'));
    expect(await remoteWorkspaceMedia(remote).reader('nope.png', {})).toBeNull();
  });

  it('passes on any other failure, and refuses an answer that is not a picture', async () => {
    const failing = workspace(() => new Error('This PDF has 2 pages; there is no page 9.'));
    await expect(remoteWorkspaceMedia(failing.remote).reader('b.pdf', { page: 9 })).rejects.toThrow(/no page 9/);
    const odd = workspace(() => JSON.stringify({ mime: 'text/html', data: 'eA==', width: 1, height: 1 }));
    await expect(remoteWorkspaceMedia(odd.remote).reader('a.png', {})).rejects.toThrow(/not a picture/);
  });
});

describe('remoteWorkspaceMedia: the pages a run changed', () => {
  it('accepts only confirmed relative paths from a script change report', async () => {
    const { remote, calls } = workspace(() => JSON.stringify({ changed: ['index.html', '../site.html', '/private.html', 3, 'contact.html'] }));
    expect(await remoteWorkspaceMedia(remote).pages.scriptChanges?.()).toEqual(['index.html', 'contact.html']);
    expect(calls).toEqual([{ tool: '_pages', input: { scriptChanges: true } }]);
  });

  it('never treats an older browser’s page listing as script changes', async () => {
    const { remote } = workspace(() => JSON.stringify(['old.html']));
    expect(await remoteWorkspaceMedia(remote).pages.scriptChanges?.()).toEqual([]);
  });

  it('asks the browser for the affected pages before applying the limit on checks', async () => {
    const old = Array.from({ length: 8 }, (_, n) => `${n}.html`);
    const { remote, calls } = workspace((tool, input) => tool === '_pages'
      ? JSON.stringify(input['touched'] ?? [...old, 'z.html'])
      : JSON.stringify({ faults: ['broken'] }));
    const { pages } = remoteWorkspaceMedia(remote);
    expect(await pageFaults(pages, ['z.html'])).toEqual([{ page: 'z.html', faults: ['broken'] }]);
    expect(calls).toEqual([
      { tool: '_pages', input: { touched: ['z.html'] } },
      { tool: '_snapshot', input: { path: 'z.html', press: true } },
    ]);
  });
});

describe('copyName', () => {
  it('keeps a plain name, and makes any other one safe to save under', () => {
    expect(copyName('image-1.png')).toBe('image-1.png');
    expect(copyName('../../etc/passwd')).toBe('passwd');
    expect(copyName('a b.png', '.jpg')).toBe('a-b.jpg');
    expect(copyName('...')).toBe('image');
  });
});
