import { describe, expect, it, vi } from 'vitest';
import { allowHosts } from '../preview/hosts';
import { MAX_SNAPSHOT_BYTES, SNAPSHOT_EDGE, encodeToFit, isPdf, sniffImage, snapshotFile, type Drawable, type SnapshotDeps } from './snapshot';

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const bytes = (head: number[] | string, size = 16) => {
  const out = new Uint8Array(size);
  const h = typeof head === 'string' ? [...head].map((c) => c.charCodeAt(0)) : head;
  out.set(h);
  return out;
};

/** A drawable whose encoding is `size(scale, quality)` bytes, recording each try. */
function drawable(width: number, height: number, size: (scale: number, quality: number) => number) {
  const tries: Array<[number, number]> = [];
  const d: Drawable = { width, height, encode: async (s, q) => { tries.push([s, q]); return new Uint8Array(size(s, q)); } };
  return { d, tries };
}

const sandbox = (files: Record<string, Uint8Array>) => ({
  files: async () => Object.entries(files).map(([path, b]) => ({ path, size: b.length })),
  read: vi.fn(async (p: string) => files[p]!),
});

describe('sniffing', () => {
  it('knows pictures and PDFs by their first bytes, not their names', () => {
    expect(sniffImage(bytes(PNG))).toBe('image/png');
    expect(sniffImage(bytes([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(sniffImage(bytes('RIFF\0\0\0\0WEBPVP8 '))).toBe('image/webp');
    expect(sniffImage(bytes('hello'))).toBeNull();
    expect(isPdf(bytes('%PDF-1.7'))).toBe(true);
  });
});

describe('encodeToFit', () => {
  it('fits the longest edge to SNAPSHOT_EDGE, then lowers quality, then size, until it is small enough', async () => {
    const { d, tries } = drawable(3200, 1600, (s, q) => (q < 0.6 && s < 0.4 ? 1000 : MAX_SNAPSHOT_BYTES + 1));
    const fit = await encodeToFit(d);
    expect(tries[0]).toEqual([SNAPSHOT_EDGE / 3200, 0.85]);
    expect(fit.width).toBeLessThan(3200 * 0.4);
    expect(fit.bytes.length).toBe(1000);
  });

  it('gives up, saying so, when nothing fits', async () => {
    const { d } = drawable(1000, 1000, () => MAX_SNAPSHOT_BYTES + 1);
    await expect(encodeToFit(d)).rejects.toThrow(/could not be made small enough/);
  });
});

describe('snapshotFile', () => {
  const deps = (over: Partial<SnapshotDeps> = {}): SnapshotDeps => ({
    image: vi.fn(async () => drawable(800, 600, () => 500).d),
    pdfPage: vi.fn(async () => ({ page: drawable(1236, 1600, () => 2000).d, pages: 8 })),
    webPage: vi.fn(async () => ({ picture: `data:image/png;base64,${btoa('png')}`, width: 1280, height: 1600, screen: 1, screens: 3, title: 'T', problems: ['ReferenceError: x'], blocked: [] })),
    ...over,
  });

  it('sends a small picture as it is, so the run sees exactly what it made', async () => {
    const png = bytes(PNG, 100);
    const snap = await snapshotFile(sandbox({ 'out/cover.png': png }), { path: 'out/cover.png' }, deps());
    expect(snap).toMatchObject({ mime: 'image/png', width: 800, height: 600 });
    expect(atob(snap.data).length).toBe(100);
  });

  it('renders the page of a PDF it is asked for, and says how many pages there are', async () => {
    const d = deps();
    const snap = await snapshotFile(sandbox({ 'book.pdf': bytes('%PDF-1.7') }), { path: '/home/sandbox/book.pdf', page: 3 }, d);
    expect(d.pdfPage).toHaveBeenCalledWith(expect.any(Uint8Array), 3);
    expect(snap).toMatchObject({ mime: 'image/jpeg', pages: 8 });
  });

  it('opens a web page with the files it uses, and says what went wrong in it', async () => {
    const d = deps();
    const text = (s: string) => new TextEncoder().encode(s);
    const snap = await snapshotFile(sandbox({ 'site/index.html': text('<link rel="stylesheet" href="a.css"><img src="no.png">'), 'site/a.css': text('h1{color:red}') }), { path: 'site/index.html', width: 390, page: 2 }, d);
    const [html, opts] = vi.mocked(d.webPage).mock.calls[0]!;
    expect(html).toContain(`href="data:text/css;base64,${btoa('h1{color:red}')}"`);
    expect(opts).toEqual({ hosts: [], width: 390, screen: 2 });
    expect(snap).toMatchObject({ mime: 'image/jpeg', pages: 3 });
    expect(snap.notes).toContain('site/no.png');
    expect(snap.notes).toContain('ReferenceError: x');
  });

  it('opens each page with the hosts that the user allowed for what is in it', async () => {
    const text = (t: string) => new TextEncoder().encode(t);
    const box = sandbox({
      'one.html': text('<img src="attached/x.png">'), 'two.html': text('<img src="attached/y.png">'), 'three.html': text('<p>none</p>'), 'both.html': text('<img src="attached/x.png"><img src="attached/y.png">'),
      'attached/x.png': bytes(PNG), 'attached/y.png': bytes(PNG),
    });
    const hosts = async (path: string) => { const d = deps(); await snapshotFile(box, { path }, d); return vi.mocked(d.webPage).mock.calls[0]![1].hosts; };
    allowHosts(box, ['a.test'], ['one.html', 'attached/x.png']);
    allowHosts(box, ['b.test'], ['two.html', 'attached/y.png']);
    expect(await Promise.all(['one.html', 'two.html', 'three.html', 'both.html'].map(hosts))).toEqual([['a.test'], ['b.test'], ['a.test', 'b.test'], []]);
    allowHosts(box, ['c.test'], ['three.html']);
    expect(await Promise.all(['one.html', 'three.html'].map(hosts))).toEqual([['a.test'], ['a.test', 'b.test', 'c.test']]);
  });

  it('does not take an earlier yes for a picture that the user gave since', async () => {
    const text = (t: string) => new TextEncoder().encode(t);
    const image = '.cascade/inputs/r2/image-1.png';
    const given = new Uint8Array([...bytes(PNG), 7]);
    const files: Record<string, Uint8Array> = { 'index.html': text('<p>plain</p>') };
    const box = { files: async () => Object.entries(files).map(([path, b]) => ({ path, size: b.length })), read: async (path: string) => files[path]! };
    const hosts = async () => { const d = deps(); await snapshotFile(box, { path: 'index.html' }, d); return vi.mocked(d.webPage).mock.calls[0]![1].hosts; };
    allowHosts(box, ['a.test'], ['index.html']);
    expect(await hosts()).toEqual(['a.test']);
    files[image] = given;
    expect(await hosts()).toEqual(['a.test']); // it is there, and not in the page
    files['index.html'] = text(`<img src="${image}">`);
    expect(await hosts()).toEqual([]);
    // A copy of it by another name is still theirs.
    files['hero.png'] = given;
    files['index.html'] = text('<img src="hero.png">');
    expect(await hosts()).toEqual([]);
    allowHosts(box, ['a.test'], ['index.html', 'hero.png', image]);
    expect(await hosts()).toEqual(['a.test']);
  });

  it('shows exactly the file named, with a file of the same name at the top level too, and nothing for a missing nested one', async () => {
    const top = bytes(PNG, 50);
    const nested = bytes(PNG, 80);
    const box = sandbox({ 'chart.png': top, 'images/chart.png': nested, 'gone.png': top });
    expect(atob((await snapshotFile(box, { path: 'images/chart.png' }, deps())).data).length).toBe(80);
    expect(atob((await snapshotFile(box, { path: './chart.png' }, deps())).data).length).toBe(50);
    await expect(snapshotFile(box, { path: 'images/gone.png' }, deps())).rejects.toThrow('No such file in the sandbox: images/gone.png');
  });

  it('refuses a file that is not there, or not a picture or a PDF', async () => {
    await expect(snapshotFile(sandbox({}), { path: 'nope.png' }, deps())).rejects.toThrow('No such file in the sandbox: nope.png');
    await expect(snapshotFile(sandbox({ 'a.txt': bytes('hello') }), { path: 'a.txt' }, deps())).rejects.toThrow(/not a picture or a PDF/);
    await expect(snapshotFile(sandbox({}), {}, deps())).rejects.toThrow(/path is required/);
  });
});
