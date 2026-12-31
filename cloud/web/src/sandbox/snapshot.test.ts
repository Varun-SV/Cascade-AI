import { describe, expect, it, vi } from 'vitest';
import { digest } from '../../../../src/preview/browser/digest';
import { allowHosts, keep } from '@cascade/preview';
import { MAX_SNAPSHOT_BYTES, SNAPSHOT_EDGE, encodeToFit, isPdf, sniffImage, snapshotFile, type Drawable, type SnapshotDeps } from './snapshot';
import type { SandboxStatus } from './sandbox';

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
    webPage: vi.fn(async () => ({ picture: `data:image/png;base64,${btoa('png')}`, width: 1280, height: 1600, screen: 1, screens: 3, title: 'T', problems: ['ReferenceError: x'], blocked: [], errors: ['ReferenceError: x'], needsServer: false })),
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
    expect(opts).toEqual({ hosts: [], width: 390, screen: 2, signal: expect.any(AbortSignal) as AbortSignal });
    expect(snap).toMatchObject({ mime: 'image/jpeg', pages: 3 });
    expect(snap.notes).toContain('site/no.png');
    expect(snap.notes).toContain('ReferenceError: x');
    expect(snap.faults).toEqual(['It uses site/no.png, which is not there.', 'ReferenceError: x']);
    // Its buttons are pressed only where that is asked for.
    await snapshotFile(sandbox({ 'a.html': text('<p>') }), { path: 'a.html', press: true }, d);
    expect(vi.mocked(d.webPage).mock.calls[1]![1]).toEqual({ hosts: [], press: true, signal: expect.any(AbortSignal) as AbortSignal });
  });

  it('identifies independent parse errors for folder checks with unavailable scripts', async () => {
    const d = deps();
    const syntaxErrors = ['SyntaxError: missing )'];
    const box = sandbox({ 'index.html': new TextEncoder().encode('<script src="private.js"></script>') });
    const view = deps({ webPage: async (html, opts) => ({ ...await d.webPage(html, opts), syntaxErrors, errors: ['ReferenceError: menu', ...syntaxErrors] }) });
    const snap = await snapshotFile(box, { path: 'index.html', press: true, verifyMissing: true }, view);
    expect(snap).toMatchObject({ missing: ['private.js'], syntaxErrors, faults: ['ReferenceError: menu', ...syntaxErrors] });
  });

  it('separates the snapshot context from possible downstream effects of a withheld script', async () => {
    const box = sandbox({ 'index.html': new TextEncoder().encode('<script src="private.js"></script>') });
    const snap = await snapshotFile(box, { path: 'index.html', verifyMissing: true }, deps());
    expect(snap.missing).toEqual(['private.js']);
    expect(snap.context).toContain('screen 1 of 3');
    expect(snap.context).not.toMatch(/private\.js|ReferenceError|no errors/);
    expect(snap.notes).toContain('ReferenceError: x');
  });

  it('sends missing paths separately for a folder to check against its read policy', async () => {
    const input = { path: 'index.html', press: true, verifyMissing: true };
    const box = sandbox({ 'index.html': new TextEncoder().encode('<link rel="stylesheet" href="private.css"><img src="gone.png">') });
    const snap = await snapshotFile(box, input, deps());
    expect(box.read.mock.calls).toEqual([['index.html']]);
    expect(snap).toMatchObject({ missing: ['private.css', 'gone.png'], faults: ['ReferenceError: x'] });
    const unbuilt = sandbox({ 'index.html': new TextEncoder().encode('<p>{{ data }}</p><img src="gone.png">') });
    expect(await snapshotFile(unbuilt, input, deps())).toMatchObject({ missing: [], faults: [] });
  });

  it('reports local resources that first fail on a click, once and only when absent', async () => {
    const d = deps();
    const check = d.webPage;
    d.webPage = async (...args) => ({
      ...await check(...args), errors: [],
      failedResources: ['no.png?v=3', 'late%20file.js?v=2', 'bad.png', '/bad.png', 'blob:temporary', 'https://cdn.test/external.png'],
    });
    const snap = await snapshotFile(sandbox({
      'site/index.html': new TextEncoder().encode('<img src="no.png">'), 'site/bad.png': bytes(PNG),
    }), { path: 'site/index.html', press: true }, d);
    expect(snap.faults).toEqual(['It uses site/no.png, which is not there.', 'It uses site/late file.js, which is not there.']);
    const verify = await snapshotFile(sandbox({
      'site/index.html': new TextEncoder().encode('<p>Home</p>'), 'site/bad.png': bytes(PNG),
    }), { path: 'site/index.html', press: true, verifyMissing: true }, d);
    expect(verify).toMatchObject({ missing: ['site/no.png', 'site/late file.js'], faults: [] });
  });

  it('reports a removed dependency under the nested site without reading it or shadowing a surviving copy', async () => {
    const text = (value: string) => new TextEncoder().encode(value);
    const page = { 'site/about.html': text('<script src="/app.js"></script>') };
    const input = { path: 'site/about.html', press: true, changed: ['site/app.js'] };
    const box = sandbox(page);
    const result = await snapshotFile(box, input, deps());
    expect(result.faults).toContain('It uses site/app.js, which is not there.');
    expect(box.read.mock.calls).toEqual([['site/about.html']]);
    const root = sandbox({ ...page, 'app.js': text('window.loaded = true') });
    expect((await snapshotFile(root, input, deps())).faults).toEqual(['ReferenceError: x']);
    expect(root.read.mock.calls).toEqual([['site/about.html'], ['app.js']]);
    const nested = sandbox({ ...page, 'site/app.js': text('window.loaded = true') });
    expect((await snapshotFile(nested, { ...input, changed: ['app.js'] }, deps())).faults).toEqual(['ReferenceError: x']);
    expect(nested.read.mock.calls).toEqual([['site/about.html'], ['site/app.js']]);
  });

  it.each([true, false])('checks for local-only processing after the last bundle read (already offline: %s)', async (initial) => {
    const text = (v: string) => new TextEncoder().encode(v);
    const files = sandbox({ 'index.html': text('<script src="local.js"></script>'), 'local.js': text('window.menu = 1') });
    let local = initial;
    const box = {
      ...files,
      read: async (path: string) => {
        if (path === 'local.js') local = true;
        return files.read(path);
      },
      offline: vi.fn(async () => local),
    };
    allowHosts(box, ['approved.test'], []);
    const d = deps();
    await snapshotFile(box, { path: 'index.html' }, d);
    expect(files.read).toHaveBeenCalledWith('local.js');
    const opts = vi.mocked(d.webPage).mock.calls[0]![1];
    expect(opts.hosts).toEqual([]);
    expect(opts.press).toBeUndefined();
    expect(box.offline).toHaveBeenCalledOnce();
  });

  it('opens each page with the hosts that the user allowed for what is in it, and is the same still', async () => {
    const text = (t: string) => new TextEncoder().encode(t);
    const image = '.cascade/inputs/r2/image-1.png';
    const [x, y, photo] = [text('X'), text('Y'), text('PHOTO')];
    const files: Record<string, Uint8Array> = {
      'one.html': text('<img src="attached/x.png">'), 'two.html': text('<img src="attached/y.png">'), 'plain.html': text('<p>none</p>'), 'both.html': text('<img src="attached/x.png"><img src="attached/y.png">'), 'hero.html': text('<img src="hero.png">'),
      'attached/x.png': x!, 'attached/y.png': y!, 'hero.png': text('drawn'),
    };
    const gave = new Map([[await digest(x!), 'attached/x.png'], [await digest(y!), 'attached/y.png'], [await digest(photo!), image]]);
    const box = { life: 0, files: async () => Object.entries(files).map(([path, b]) => ({ path, size: b.length })), read: async (path: string) => files[path]!, given: async () => gave };
    const hosts = async (path: string) => { const d = deps(); await snapshotFile(box, { path }, d); return vi.mocked(d.webPage).mock.calls[0]![1].hosts; };
    const all = (...paths: string[]) => Promise.all(paths.map(hosts));
    allowHosts(box, ['a.test'], [await digest(x!)]);
    allowHosts(box, ['b.test'], [await digest(y!)]);
    expect(await all('one.html', 'two.html', 'plain.html', 'both.html', 'hero.html')).toEqual([['a.test'], ['b.test'], ['a.test', 'b.test'], [], ['a.test', 'b.test']]);
    allowHosts(box, ['c.test'], []);
    expect(await all('one.html', 'plain.html')).toEqual([['a.test'], ['a.test', 'b.test', 'c.test']]);
    // Another file by the name that was allowed, of the same size.
    files['attached/x.png'] = text('Z');
    expect(await all('one.html')).toEqual([[]]);
    files['attached/x.png'] = x!;
    expect(await all('one.html')).toEqual([['a.test']]);
    // A picture that the user pasted, moved to where the site has its own.
    files['hero.png'] = photo!;
    expect(await all('hero.html')).toEqual([[]]);
    // What the site keeps is there for the look as well, with what it may hold of the user's.
    keep(box, { local: { cart: 'two loaves' }, session: {}, cookies: {} }, { own: [await digest(y!)], theirs: ['attached/y.png'] });
    const d = deps();
    await snapshotFile(box, { path: 'plain.html' }, d);
    const [html, opts] = vi.mocked(d.webPage).mock.calls[0]!;
    expect(html).toContain('"cart":"two loaves"');
    expect(opts.hosts).toEqual(['b.test']);
    // It started anew: nothing of before holds.
    box.life = 1;
    expect(await all('one.html', 'plain.html')).toEqual([[], []]);
  });

  it('ends with the sandbox it is of, wherever it is just then', async () => {
    const all = sandbox({ 'index.html': new TextEncoder().encode('<link rel="stylesheet" href="a.css"><img src="a.png">'), 'a.css': new Uint8Array(1), 'a.png': new Uint8Array(1) });
    const told = new Set<(s: SandboxStatus) => void>();
    const box = { ...all, life: 0, onStatus: (fn: (s: SandboxStatus) => void) => { told.add(fn); return () => { told.delete(fn); }; } };
    const restart = () => { box.life++; for (const fn of told) fn('idle'); };
    // While the page is open: its frame is told to go, and nobody waits for it.
    const d = deps();
    vi.mocked(d.webPage).mockReturnValue(new Promise(() => {}));
    const open = snapshotFile(box, { path: 'index.html' }, d);
    await vi.waitFor(() => { expect(d.webPage).toHaveBeenCalled(); });
    const { signal } = vi.mocked(d.webPage).mock.calls[0]![1];
    expect(signal!.aborted).toBe(false);
    restart();
    expect(signal!.aborted).toBe(true);
    await expect(open).rejects.toThrow('The sandbox stopped meanwhile');
    expect(told.size).toBe(0);
    // While its files are read: it is not opened at all. Also where the sandbox says nothing.
    for (const quiet of [false, true]) {
      const before = deps();
      let read!: () => void;
      const reads: string[] = [];
      const held = { ...box, get life() { return box.life; }, ...(quiet ? { onStatus: undefined } : {}), read: async (path: string) => { reads.push(path); await new Promise<void>((r) => { read = r; }); return all.read(path); } };
      const early = snapshotFile(held, { path: 'index.html' }, before);
      await vi.waitFor(() => { expect(read).toBeDefined(); });
      restart();
      read();
      await expect(early).rejects.toThrow('The sandbox stopped meanwhile');
      expect(before.webPage).not.toHaveBeenCalled();
      // Nor is any other file of the page read: that could start the sandbox anew.
      await new Promise((r) => { setTimeout(r, 50); });
      expect(reads).toEqual(['index.html']);
    }
    // Only another state of the same one changes nothing.
    const fine = deps();
    vi.mocked(fine.webPage).mockImplementation(async () => { for (const fn of told) fn('idle'); return deps().webPage('', {}); });
    await expect(snapshotFile(box, { path: 'index.html' }, fine)).resolves.toMatchObject({ pages: 3 });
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
