import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { ImageAssets } from '../media/report-images.js';
import { readSiteFile, siteFiles } from '../workspace/site-files.js';
import { AnnotateImageTool, FindImageTool, buildReportImageTools } from './report-images.js';
import { BrowserControlTool, type BrowserAction, type BrowserController } from './browser-control.js';

async function picture(w: number, h: number): Promise<Buffer> {
  return sharp({ create: { width: w, height: h, channels: 3, background: { r: 200, g: 210, b: 220 } } }).jpeg().toBuffer();
}

/** A sink that keeps what it is given, saying where like the workspace sink does. */
function sinkInto() {
  const saved: Array<{ name: string; data: Buffer; mimeType: string }> = [];
  const sink = vi.fn(async (a: { data: Buffer; mimeType: string; filename: string }) => {
    saved.push({ name: a.filename, data: a.data, mimeType: a.mimeType });
    return `generated/${a.filename}`;
  });
  return { saved, sink };
}

/** A web of pages and pictures, by address. */
function web(routes: Record<string, { body: string | Buffer; type: string; status?: number }>) {
  const asked: string[] = [];
  const fetcher = async (url: string) => {
    asked.push(url);
    const r = routes[url];
    if (!r) return new Response('nope', { status: 404, headers: { 'content-type': 'text/plain' } });
    return new Response(typeof r.body === 'string' ? r.body : new Uint8Array(r.body), { status: r.status ?? 200, headers: { 'content-type': r.type } });
  };
  return { asked, fetcher };
}

describe('find_image', () => {
  it('takes the product pictures the search\'s pages name, one per page first, and credits each', async () => {
    const img = await picture(900, 700);
    const { asked, fetcher } = web({
      'https://shop.example/aria2': { body: '<title>Aria 2</title><meta property="og:image" content="https://shop.example/hero.jpg">', type: 'text/html' },
      'https://review.example/aria2': { body: '<meta property="og:image" content="/r.jpg">', type: 'text/html; charset=utf-8' },
      'https://shop.example/hero.jpg': { body: img, type: 'image/jpeg' },
      'https://review.example/r.jpg': { body: img, type: 'image/jpeg' },
    });
    const assets = new ImageAssets();
    const { saved, sink } = sinkInto();
    const tool = new FindImageTool({ assets, sink, fetcher, search: async () => ['https://shop.example/aria2', 'https://review.example/aria2'] });

    const out = await tool.execute({ query: 'Moondrop Aria 2', count: 2 }, {} as never);

    // Each save gets a name of its own: a second search for the same thing must
    // not write over the first's picture (Codex on 53a9cae).
    expect(saved.map((s) => s.name)).toEqual([expect.stringMatching(/^moondrop-aria-2-[0-9a-f]{8}\.jpg$/), expect.stringMatching(/^moondrop-aria-2-[0-9a-f]{8}\.jpg$/)]);
    expect(saved[0]!.name).not.toBe(saved[1]!.name);
    const first = `generated/${saved[0]!.name}`;
    expect(out).toContain(`![Aria 2](${first})`);
    expect(out).toContain('*Image: shop.example*');
    expect(out).toContain('*Image: review.example*');
    expect(assets.get(first)?.source).toEqual(expect.objectContaining({ kind: 'web', page: 'https://shop.example/aria2' }));
    expect(asked).not.toContain('https://commons.wikimedia.org');
  });

  it('reads a redirected page\'s relative pictures against where it ended up (Codex on 3a31301)', async () => {
    const asked: string[] = [];
    const fetcher = async (url: string) => {
      asked.push(url);
      if (url === 'https://shop.example/product') {
        // As safeFetch hands back the last hop: its address is the final one.
        const res = new Response('<img src="hero.jpg" width="800" height="600">', { headers: { 'content-type': 'text/html' } });
        Object.defineProperty(res, 'url', { value: 'https://shop.example/product/' });
        return res;
      }
      if (url === 'https://shop.example/product/hero.jpg') return new Response(new Uint8Array(await picture(800, 600)), { headers: { 'content-type': 'image/jpeg' } });
      return new Response('', { status: 404 });
    };
    const { saved, sink } = sinkInto();
    await new FindImageTool({ assets: new ImageAssets(), sink, fetcher }).execute({ page_url: 'https://shop.example/product' }, {} as never);
    expect(asked).toContain('https://shop.example/product/hero.jpg');
    expect(saved).toHaveLength(1);
  });

  it('skips a dead or tiny picture and takes the next', async () => {
    const { fetcher } = web({
      'https://p.example/': { body: '<meta property="og:image" content="https://p.example/gone.jpg"><img src="https://p.example/tiny.png" ><img src="https://p.example/ok.jpg" width="600" height="400">', type: 'text/html' },
      'https://p.example/tiny.png': { body: await sharp({ create: { width: 30, height: 30, channels: 3, background: 'red' } }).png().toBuffer(), type: 'image/png' },
      'https://p.example/ok.jpg': { body: await picture(600, 400), type: 'image/jpeg' },
    });
    const { saved, sink } = sinkInto();
    const out = await new FindImageTool({ assets: new ImageAssets(), sink, fetcher }).execute({ page_url: 'https://p.example/' }, {} as never);
    expect(saved).toHaveLength(1);
    expect(out).toContain('(600×400)');
  });

  it('falls back to Wikimedia Commons, with author and licence', async () => {
    const commons = { query: { pages: { '1': { index: 1, title: 'File:Charminar.jpg', imageinfo: [{ thumburl: 'https://upload.example/c.jpg', descriptionurl: 'https://commons.wikimedia.org/wiki/File:Charminar.jpg',
      extmetadata: { Artist: { value: 'A. Photographer' }, LicenseShortName: { value: 'CC BY 4.0' } } }] } } } };
    const fetcher = async (url: string) => url.startsWith('https://commons.wikimedia.org/w/api.php')
      ? new Response(JSON.stringify(commons), { headers: { 'content-type': 'application/json' } })
      : url === 'https://upload.example/c.jpg' ? new Response(new Uint8Array(await picture(800, 600)), { headers: { 'content-type': 'image/jpeg' } })
        : new Response('', { status: 404 });
    const { sink } = sinkInto();
    const out = await new FindImageTool({ assets: new ImageAssets(), sink, fetcher, search: async () => [] }).execute({ query: 'Charminar' }, {} as never);
    expect(out).toContain('*Image: commons.wikimedia.org (A. Photographer, CC BY 4.0)*');
  });

  it('still tries Commons when every picture the web pages name turns out unusable (Codex on 53a9cae)', async () => {
    // Four pages, two dead pictures each: eight candidates, as many as a call may try.
    const pages = Array.from({ length: 4 }, (_, i) => `https://p${i}.example/`);
    const commons = { query: { pages: { '1': { index: 1, title: 'File:C.jpg', imageinfo: [{ thumburl: 'https://upload.example/c.jpg', extmetadata: {} }] } } } };
    const fetcher = async (url: string) => {
      if (pages.includes(url)) return new Response(`<meta property="og:image" content="${url}a.jpg"><meta name="twitter:image" content="${url}b.jpg">`, { headers: { 'content-type': 'text/html' } });
      if (url.startsWith('https://commons.wikimedia.org/w/api.php')) return new Response(JSON.stringify(commons), { headers: { 'content-type': 'application/json' } });
      if (url === 'https://upload.example/c.jpg') return new Response(new Uint8Array(await picture(800, 600)), { headers: { 'content-type': 'image/jpeg' } });
      return new Response('', { status: 404 });
    };
    const { saved, sink } = sinkInto();
    const out = await new FindImageTool({ assets: new ImageAssets(), sink, fetcher, search: async () => pages }).execute({ query: 'thing' }, {} as never);
    expect(saved).toHaveLength(1);
    expect(out).toContain('commons.wikimedia.org');
  });

  it('reads no more of a page than the cap, however large it is (Codex on 53a9cae)', async () => {
    let sent = 0;
    let cancelled = false;
    const chunk = new TextEncoder().encode(`<p>${'x'.repeat(64 * 1024)}</p>`);
    const huge = () => new ReadableStream<Uint8Array>({
      pull(c) { if (sent > 50 * 1024 * 1024) { c.close(); return; } sent += chunk.byteLength; c.enqueue(chunk); },
      cancel() { cancelled = true; },
    });
    const fetcher = async () => new Response(huge(), { headers: { 'content-type': 'text/html' } });
    await new FindImageTool({ assets: new ImageAssets(), sink: sinkInto().sink, fetcher }).execute({ page_url: 'https://big.example/' }, {} as never);
    expect(cancelled).toBe(true);
    expect(sent).toBeLessThan(5 * 1024 * 1024);
  });

  it('says what it tried when nothing is usable, and points away from generating', async () => {
    const { fetcher } = web({});
    const out = await new FindImageTool({ assets: new ImageAssets(), sink: sinkInto().sink, fetcher, search: async () => [] })
      .execute({ query: 'nonexistent gadget', source: 'web' }, {} as never);
    expect(out).toMatch(/^Error: found no usable picture/);
    expect(out).toContain('Generate an image only if the user wants an illustration');
  });

  it('needs something to look for', async () => {
    expect(await new FindImageTool({ assets: new ImageAssets(), sink: sinkInto().sink }).execute({}, {} as never)).toMatch(/give a query/);
  });
});

describe('annotate_image', () => {
  it('marks up a picture the run found and keeps its source for the caption', async () => {
    const assets = new ImageAssets();
    assets.set('generated/aria.jpg', { bytes: await picture(800, 600), mime: 'image/jpeg', width: 800, height: 600, source: { kind: 'web', page: 'https://www.rtings.com/x' } });
    const { saved, sink } = sinkInto();
    const out = await new AnnotateImageTool({ assets, sink }).execute({
      image: 'generated/aria.jpg',
      marks: [{ shape: 'circle', box: [0.4, 0.4, 0.2, 0.2], text: 'Nozzle' }, { shape: 'arrow', box: [100, 100, 50, 50] }],
      caption: 'The nozzle',
    }, {} as never);
    expect(saved[0]!.mimeType).toBe('image/png');
    expect(saved[0]!.name).toMatch(/^aria-marked-[0-9a-f]{8}\.png$/);
    expect(out).toContain(`![The nozzle](generated/${saved[0]!.name})`);
    expect(out).toContain('*Image: rtings.com*');
    expect(assets.get(`generated/${saved[0]!.name}`)?.source?.page).toBe('https://www.rtings.com/x');
  });

  it('puts the marked copy into a workspace elsewhere as well, and says where', async () => {
    const assets = new ImageAssets();
    assets.set('generated/a.jpg', { bytes: await picture(80, 60), mime: 'image/jpeg', width: 80, height: 60 });
    const copied: string[] = [];
    const tool = new AnnotateImageTool({ assets, sink: sinkInto().sink, mirror: async (a) => { copied.push(a.mimeType); return `images/${a.filename}`; } });
    const out = await tool.execute({ image: 'generated/a.jpg', marks: [{ shape: 'box', box: [1, 1, 20, 20] }] }, {} as never);
    expect([copied, /A copy is in the workspace at images\/a-marked-\w+\.png/.test(out)]).toEqual([['image/png'], true]);
  });

  it('marks up a photo whose EXIF turns it on its side, as it is seen (Codex on 53a9cae)', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'annot-'));
    // Stored 400×200, shown 200×400: orientation 6 is "turn 90° clockwise".
    await fs.writeFile(path.join(dir, 'side.jpg'), await sharp({ create: { width: 400, height: 200, channels: 3, background: 'white' } }).withMetadata({ orientation: 6 }).jpeg().toBuffer());
    const tool = new AnnotateImageTool({ assets: new ImageAssets(), sink: sinkInto().sink });
    tool.setWorkspaceRoot(dir);
    const out = await tool.execute({ image: 'side.jpg', marks: [{ shape: 'box', box: [0.1, 0.8, 0.5, 0.1] }, { shape: 'blur', box: [0.1, 0.1, 0.5, 0.5] }] }, {} as never);
    expect(out).toMatch(/\(200×400, 2 marks\)/);
  });

  it('makes no copy of a local-only picture where other workers can read it (Codex on 53a9cae)', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'annot-'));
    await fs.mkdir(path.join(dir, 'private'));
    await fs.writeFile(path.join(dir, 'private', 'id.png'), await sharp({ create: { width: 300, height: 200, channels: 3, background: 'white' } }).png().toBuffer());
    const { saved, sink } = sinkInto();
    const tool = new AnnotateImageTool({ assets: new ImageAssets(), sink });
    tool.setWorkspaceRoot(dir);
    // As the registry answers for privacy.paths: readable by a private model, not copyable out.
    const asked: unknown[] = [];
    const mayRead = (_p: string, to: unknown) => { asked.push(to); return to === 'model'; };
    const out = await tool.execute({ image: 'private/id.png', marks: [{ shape: 'blur', box: [0, 0, 100, 50] }] }, { mayRead } as never);
    expect(out).toMatch(/^Error: private\/id\.png is local-only/);
    expect(saved).toHaveLength(0);
    expect(asked).toContainEqual({ file: expect.stringMatching(/generated[\\/]id-marked-[0-9a-f]{8}\.png$/) });
  });

  it('a local-only subtask makes no marked copy, even of a picture the run found (Codex on 47a547c)', async () => {
    const assets = new ImageAssets();
    assets.set('generated/aria.jpg', { bytes: await picture(400, 300), mime: 'image/jpeg', width: 400, height: 300, source: { kind: 'web', page: 'https://x.example/' } });
    const { saved, sink } = sinkInto();
    const out = await new AnnotateImageTool({ assets, sink }).execute(
      { image: 'generated/aria.jpg', marks: [{ shape: 'label', box: [10, 10, 5, 5], text: 'salary: 12,34,567' }] },
      { isOffline: () => true } as never,
    );
    expect(out).toMatch(/^Error: this subtask is local-only/);
    expect(saved).toHaveLength(0);
  });

  it('reads an image from the workspace', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'annot-'));
    await fs.writeFile(path.join(dir, 'chart.png'), await sharp({ create: { width: 300, height: 200, channels: 3, background: 'white' } }).png().toBuffer());
    const tool = new AnnotateImageTool({ assets: new ImageAssets(), sink: sinkInto().sink });
    tool.setWorkspaceRoot(dir);
    const out = await tool.execute({ image: 'chart.png', marks: [{ shape: 'highlight', box: [10, 10, 100, 20] }] }, {} as never);
    expect(out).toMatch(/Saved the marked-up copy: generated\/chart-marked-[0-9a-f]{8}\.png \(300×200, 1 mark\)/);
  });

  it('refuses a file outside the workspace, a remote address and a bad mark', async () => {
    const assets = new ImageAssets();
    assets.set('a.jpg', { bytes: await picture(100, 100), mime: 'image/jpeg', width: 100, height: 100 });
    const tool = new AnnotateImageTool({ assets, sink: sinkInto().sink });
    tool.setWorkspaceRoot(os.tmpdir());
    expect(await tool.execute({ image: '../../etc/passwd', marks: [{ shape: 'box', box: [1, 1, 1, 1] }] }, {} as never)).toMatch(/outside the workspace|no image/);
    expect(await tool.execute({ image: 'https://x.example/a.jpg', marks: [{ shape: 'box', box: [1, 1, 1, 1] }] }, {} as never)).toMatch(/Save it with find_image/);
    expect(await tool.execute({ image: 'a.jpg', marks: [{ shape: 'sparkle' }] }, {} as never)).toMatch(/needs a shape/);
    expect(await tool.execute({ image: 'a.jpg', marks: [{ shape: 'box' }] }, {} as never)).toMatch(/give a box/);
  });
});

describe('buildReportImageTools', () => {
  it('offers find_image only where the run may reach the web, and annotate_image only where there is an image to mark up', () => {
    const deps = { assets: new ImageAssets(), sink: sinkInto().sink };
    expect(buildReportImageTools(deps, { web: true, imageSource: false }).map((t) => t.name)).toEqual(['find_image', 'view_image', 'annotate_image']);
    expect(buildReportImageTools(deps, { web: false, imageSource: true }).map((t) => t.name)).toEqual(['view_image', 'annotate_image']);
    // An image the person attached is something to look at and mark up.
    expect(buildReportImageTools(deps, { web: false, imageSource: false, attached: true }).map((t) => t.name)).toEqual(['view_image', 'annotate_image']);
    // A pure chat: nothing to find, nothing to mark up.
    expect(buildReportImageTools(deps, { web: false, imageSource: false })).toEqual([]);
  });
});

describe('browser_control capture', () => {
  async function capturing(boxes = [{ ref: 'e3', x: 100, y: 100, w: 80, h: 30 }, { ref: 'e9', x: 600, y: 500, w: 40, h: 20 }]) {
    const shot = await picture(800, 600);
    const calls: BrowserAction[] = [];
    const controller: BrowserController = async (action) => {
      calls.push(action);
      return {
        ok: true, detail: 'Observed the page.', url: 'https://www.amazon.in/dp/B0X', title: 'Moondrop Aria 2',
        view: { text: 'PAGE VIEW', labels: { e3: 'button "Add to cart"', e9: 'link "Reviews"' } },
        image: { data: shot.toString('base64'), mimeType: 'image/jpeg', width: 800, height: 600 },
        boxes,
      };
    };
    const assets = new ImageAssets();
    const { saved, sink } = sinkInto();
    const tool = new BrowserControlTool(controller, undefined, { pageView: true, reportImages: { assets, sink } });
    return { tool, calls, assets, saved };
  }

  it('saves a clean screenshot with where each control is, and does not show it to the model', async () => {
    const { tool, calls, assets, saved } = await capturing();
    const attachImage = vi.fn();
    const out = await tool.execute({ action: 'capture' }, { sessionId: 's', attachImage } as never);
    expect(calls).toEqual([{ kind: 'observe', pageView: true, screenshot: true, capture: true }]);
    expect(attachImage).not.toHaveBeenCalled();
    expect(saved[0]!.name).toMatch(/^screenshot-amazon\.in-1-[0-9a-f]{8}\.jpg$/);
    const shot = `generated/${saved[0]!.name}`;
    expect(out).toContain(`![Moondrop Aria 2](${shot})`);
    expect(out).toMatch(/\*Screenshot of amazon\.in, \d{4}-\d\d-\d\d\*/);
    expect(out).toContain('e3 button "Add to cart" at [100, 100, 80, 30]');
    expect(assets.get(shot)?.boxes?.['e3']).toEqual({ x: 100, y: 100, w: 80, h: 30 });
  });

  it('with a ref, crops to that control and keeps the boxes inside it', async () => {
    const { tool, assets, saved } = await capturing();
    await tool.execute({ action: 'observe' }, { sessionId: 's' } as never);
    const out = await tool.execute({ action: 'capture', ref: 'e3' }, { sessionId: 's' } as never);
    const img = assets.get(`generated/${saved[0]!.name}`)!;
    expect([img.width, img.height]).toEqual([176, 126]);
    expect(img.boxes).toEqual({ e3: { x: 48, y: 48, w: 80, h: 30 } });
    // As a ref on a control line: the file name's random hex can hold "e9" too
    // ("…-e93c7bd8.jpg" failed CI once), and that is not a control.
    expect(out).not.toMatch(/^\s*e9\b/m);
  });

  it('says why when no picture could be taken', async () => {
    const controller: BrowserController = async () => ({
      ok: true, detail: 'Observed.', view: { text: 'PAGE VIEW\n\nNo screenshot: a password, card or one-time-code field is on screen.', labels: {} }, imageWithheld: true,
    });
    const tool = new BrowserControlTool(controller, undefined, { pageView: true, reportImages: { assets: new ImageAssets(), sink: sinkInto().sink } });
    expect(await tool.execute({ action: 'capture' }, { sessionId: 's' } as never)).toBe('No screenshot: a password, card or one-time-code field is on screen.');
  });

  it('is not offered without somewhere to save pictures', async () => {
    const tool = new BrowserControlTool(async () => ({ ok: true, detail: '' }), undefined, { pageView: true });
    expect(JSON.stringify(tool.getDefinition())).not.toContain('capture');
    expect(await tool.execute({ action: 'capture' }, { sessionId: 's' } as never)).toMatch(/not something this browser can do/);
  });
});

describe('view_image', () => {
  /** A grey photo with a small green square hidden in its lower right. */
  async function hidden(): Promise<Buffer> {
    const square = await sharp({ create: { width: 40, height: 40, channels: 3, background: '#2a6' } }).png().toBuffer();
    return sharp({ create: { width: 2000, height: 1500, channels: 3, background: '#888' } }).composite([{ input: square, left: 1500, top: 1100 }]).jpeg().toBuffer();
  }
  const shown = () => {
    const views: Array<{ caption: string; bytes: Buffer }> = [];
    return { views, showImage: (image: { data: string }, caption: string) => views.push({ caption, bytes: Buffer.from(image.data, 'base64') }) };
  };

  it('shows a region enlarged, so something small can be seen, and says where it is in the whole image', async () => {
    const assets = new ImageAssets();
    assets.set('.cascade/inputs/t/image-1.jpg', { bytes: await hidden(), mime: 'image/jpeg', width: 2000, height: 1500 });
    const { views, showImage } = shown();
    const tool = buildReportImageTools({ assets, sink: sinkInto().sink }, { web: false, imageSource: false, attached: true }).find((t) => t.name === 'view_image')!;

    const out = await tool.execute({ image: '.cascade/inputs/t/image-1.jpg', region: [0.72, 0.7, 0.1, 0.1], grid: true }, { showImage } as never);
    expect(out).toMatch(/^Showing region x 0\.72-0\.82, y 0\.7-0\.8 of the whole image \(200×150 of its 2000×1500 pixels\), enlarged/);
    expect(views).toHaveLength(1);
    expect(views[0]!.caption).toMatch(/gridlines labelled in fractions of the whole image/);
    const meta = await sharp(views[0]!.bytes).metadata();
    // A close-up goes lossless.
    expect(meta.format).toBe('png');
    expect(meta.width).toBeGreaterThanOrEqual(400);
    // The green square fills much of the enlarged region.
    const { channels } = await sharp(views[0]!.bytes).stats();
    expect(channels[1]!.mean - channels[0]!.mean).toBeGreaterThan(3);
  });

  it('shows a file from a workspace this machine cannot read (a browser sandbox), a PDF page by its number', async () => {
    // A picture book's cover had a star over the hero's face: nobody could look at the
    // PDF in the sandbox before it was delivered.
    const assets = new ImageAssets();
    const asked: Array<{ path: string; page?: number }> = [];
    assets.setReader(async (p, { page }) => {
      asked.push({ path: p, ...(page ? { page } : {}) });
      return p === 'book.pdf' ? { bytes: await picture(600, 800), mime: 'image/jpeg', width: 600, height: 800 } : null;
    });
    const { views, showImage } = shown();
    const tool = buildReportImageTools({ assets, sink: sinkInto().sink }, { web: false, imageSource: true }).find((t) => t.name === 'view_image')!;

    const out = await tool.execute({ image: 'book.pdf', page: 3 }, { showImage } as never);
    expect(out).toMatch(/^Showing the whole image \(600×800 pixels\)/);
    expect(asked).toEqual([{ path: 'book.pdf', page: 3 }]);
    expect(views[0]!.caption).toMatch(/^view_image: book\.pdf page 3,/);
    // Another page is a picture of its own, with looks of its own.
    expect(await tool.execute({ image: 'book.pdf', page: 4 }, { showImage } as never)).toMatch(/Looked so far \(1\)/);
  });

  it.each([true, false])('skips unrelated files and keeps the page reader’s offline check live (already local-only: %s)', async (alreadyOffline) => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-view-')));
    try {
      for (const name of ['index.html', 'main.css', 'other.html', 'private.txt']) await fs.writeFile(path.join(root, name), '');
      const assets = new ImageAssets();
      const reads: string[] = [];
      let listed: string[] = [];
      let offline = alreadyOffline;
      const observed: Array<boolean | undefined> = [];
      assets.setReader(async (page, { mayRead, isOffline }) => {
        listed = (await siteFiles(root, mayRead)).map((f) => f.path).sort();
        await readSiteFile(root, page, mayRead);
        observed.push(isOffline?.());
        await readSiteFile(root, 'main.css', mayRead);
        observed.push(isOffline?.());
        return { bytes: await picture(30, 30), mime: 'image/jpeg', width: 30, height: 30 };
      });
      const tool = buildReportImageTools({ assets, sink: sinkInto().sink }, { web: false, imageSource: true }).find((t) => t.name === 'view_image')!;
      const mayRead = (file: string, to: string) => {
        // A scan skips local-only files. A model read of one would move the subtask to a private model.
        if (to === 'scan') return !file.endsWith('private.txt');
        reads.push(path.basename(file));
        if (file.endsWith('main.css')) offline = true;
        return true;
      };
      expect(await tool.execute({ image: 'index.html' }, { mayRead, isOffline: () => offline } as never)).toMatch(/^The page was opened/);
      expect(observed).toEqual([alreadyOffline, true]);
      expect(reads).toEqual(['index.html', 'main.css']);
      expect(listed).toEqual(['index.html', 'main.css', 'other.html']);
    } finally { await fs.rm(root, { recursive: true, force: true }); }
  });

  it('shows a web page at a width of its own, with what went wrong in it, which a model without eyes can read too', async () => {
    const assets = new ImageAssets();
    const asked: unknown[] = [];
    assets.setReader(async (path, { page, width }) => {
      asked.push([path, page, width]);
      return { bytes: await picture(390, 800), mime: 'image/jpeg', width: 390, height: 800, notes: 'Errors the page reported:\n- x is not defined' };
    });
    const tool = buildReportImageTools({ assets, sink: sinkInto().sink }, { web: false, imageSource: true }).find((t) => t.name === 'view_image')!;
    const { views, showImage } = shown();
    expect(await tool.execute({ image: 'site/index.html', width: 390.4, page: 2 }, { showImage } as never)).toMatch(/^Showing the whole image[^]*- x is not defined$/);
    expect(views).toHaveLength(1);
    const blind = await tool.execute({ image: 'site/index.html', width: 99999 }, {} as never);
    expect(blind).toMatch(/^The page was opened[^]*do not guess how it looks[^]*- x is not defined$/);
    // A width is of a web page only.
    await tool.execute({ image: 'a.png', width: 390 }, { showImage } as never);
    expect(asked).toEqual([['site/index.html', 2, 390], ['site/index.html', undefined, 1920], ['a.png', undefined, undefined]]);
    // Any other picture stays out of reach without them.
    expect(await tool.execute({ image: 'a.png' }, {} as never)).toMatch(/^Error: the model working on this subtask cannot see/);
  });

  it('says what went wrong when the workspace cannot show the file, and asks for a rendered page for a PDF it has no reader for', async () => {
    const assets = new ImageAssets();
    const tool = buildReportImageTools({ assets, sink: sinkInto().sink }, { web: false, imageSource: true }).find((t) => t.name === 'view_image')!;
    const { showImage } = shown();
    expect(await tool.execute({ image: 'out/book.pdf' }, { showImage } as never)).toMatch(/a PDF cannot be shown here\. Render the page/);
    assets.setReader(async () => { throw new Error('This PDF has 2 pages; there is no page 9.'); });
    expect(await tool.execute({ image: 'out/book.pdf', page: 9 }, { showImage } as never)).toBe('Error: could not show out/book.pdf: This PDF has 2 pages; there is no page 9.');
  });

  it('lists the looks so far, and after the last one asks for the answer instead of another picture', async () => {
    const assets = new ImageAssets();
    assets.set('a.jpg', { bytes: await picture(800, 600), mime: 'image/jpeg', width: 800, height: 600 });
    const tool = buildReportImageTools({ assets, sink: sinkInto().sink }, { web: false, imageSource: true }).find((t) => t.name === 'view_image')!;
    const { views, showImage } = shown();
    const opts = { showImage, sessionId: 's', tierId: 't3-a' } as never;
    expect(await tool.execute({ image: 'a.jpg' }, opts)).toMatch(/Looked so far \(1\): whole\. 11 more looks left/);
    expect(await tool.execute({ image: 'a.jpg', region: [0, 0, 0.5, 0.5], enhance: true }, opts)).toMatch(/Looked so far \(2\): whole; x 0-0\.5 y 0-0\.5 enhanced\./);
    for (let i = 2; i < 11; i++) await tool.execute({ image: 'a.jpg' }, opts);
    expect(await tool.execute({ image: 'a.jpg' }, opts)).toMatch(/That was the last look: answer now/);
    expect(views).toHaveLength(12);
    expect(await tool.execute({ image: 'a.jpg' }, opts)).toMatch(/^You have looked at a\.jpg 12 times in this subtask .*Look no more: answer now/);
    expect(views).toHaveLength(12);
    // Another worker has looks of its own.
    expect(await tool.execute({ image: 'a.jpg' }, { showImage, sessionId: 's', tierId: 't3-b' } as never)).toMatch(/Looked so far \(1\)/);
  });

  it('enhances faint detail on request: grey, with the region\'s tones stretched', async () => {
    // A faint pale square on a mid-grey, low contrast as shown, high once enhanced.
    const faint = await sharp({ create: { width: 60, height: 60, channels: 3, background: '#8c8c8c' } }).png().toBuffer();
    const bytes = await sharp({ create: { width: 600, height: 400, channels: 3, background: '#808080' } }).composite([{ input: faint, left: 270, top: 170 }]).png().toBuffer();
    const assets = new ImageAssets();
    assets.set('f.png', { bytes, mime: 'image/png', width: 600, height: 400 });
    const tool = buildReportImageTools({ assets, sink: sinkInto().sink }, { web: false, imageSource: true }).find((t) => t.name === 'view_image')!;
    const spread = async (enhance: boolean) => {
      const { views, showImage } = shown();
      const out = await tool.execute({ image: 'f.png', region: [200, 100, 200, 200], enhance }, { showImage } as never);
      if (enhance) expect(out).toBeTruthy();
      if (enhance) expect(views[0]!.caption).toMatch(/enhanced \(grey, contrast stretched\)/);
      const { channels } = await sharp(views[0]!.bytes).stats();
      return channels[0]!.max - channels[0]!.min;
    };
    expect(await spread(false)).toBeLessThan(20);
    expect(await spread(true)).toBeGreaterThan(150);
  });

  it('widens a region smaller than 128 pixels around its centre: enlarging less shows noise, not detail', async () => {
    const assets = new ImageAssets();
    assets.set('a.jpg', { bytes: await hidden(), mime: 'image/jpeg', width: 2000, height: 1500 });
    const { showImage } = shown();
    const tool = buildReportImageTools({ assets, sink: sinkInto().sink }, { web: false, imageSource: true }).find((t) => t.name === 'view_image')!;
    // 20×10 pixels asked for, centred at (1510, 1105); and one at the corner stays inside the image.
    expect(await tool.execute({ image: 'a.jpg', region: [1500, 1100, 20, 10] }, { showImage } as never)).toMatch(/\(128×128 of its 2000×1500 pixels\)/);
    expect(await tool.execute({ image: 'a.jpg', region: [1990, 1495, 10, 5] }, { showImage } as never)).toMatch(/x 0\.936-1, y 0\.915-1/);
  });

  it('shrinks a large whole image to what a model reads, and reads a workspace file', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cascade-view-'));
    await fs.writeFile(path.join(dir, 'big.jpg'), await hidden());
    const { views, showImage } = shown();
    const tool = buildReportImageTools({ assets: new ImageAssets(), sink: sinkInto().sink }, { web: false, imageSource: true }).find((t) => t.name === 'view_image')!;
    tool.setWorkspaceRoot(dir);
    const out = await tool.execute({ image: 'big.jpg' }, { showImage } as never);
    expect(out).toMatch(/^Showing the whole image \(2000×1500 pixels\)/);
    expect((await sharp(views[0]!.bytes).metadata()).width).toBe(1536);
  });

  it('refuses where the model cannot see, a region outside the image, and an image it cannot find', async () => {
    const assets = new ImageAssets();
    assets.set('a.jpg', { bytes: await picture(300, 200), mime: 'image/jpeg', width: 300, height: 200 });
    const tool = buildReportImageTools({ assets, sink: sinkInto().sink }, { web: false, imageSource: true }).find((t) => t.name === 'view_image')!;
    expect(await tool.execute({ image: 'a.jpg' }, {} as never)).toMatch(/cannot see images/);
    const { showImage } = shown();
    expect(await tool.execute({ image: 'a.jpg', region: [400, 10, 50, 50] }, { showImage } as never)).toMatch(/region is outside the image \(300×200\)/);
    tool.setWorkspaceRoot(os.tmpdir());
    expect(await tool.execute({ image: 'nope-not-here.png' }, { showImage } as never)).toMatch(/^Error: no image at nope-not-here\.png/);
  });

  it('fetches an image address, keeps it large for a closer look, and reuses it', async () => {
    const big = await sharp({ create: { width: 3000, height: 2000, channels: 3, background: '#357' } }).jpeg().toBuffer();
    const { asked, fetcher } = web({ 'https://img.example/p.webp': { body: big, type: 'image/jpeg' } });
    const assets = new ImageAssets();
    const tool = buildReportImageTools({ assets, sink: sinkInto().sink, fetcher }, { web: true, imageSource: false }).find((t) => t.name === 'view_image')!;
    const { showImage } = shown();
    expect(await tool.execute({ image: 'https://img.example/p.webp', region: [0, 0, 0.5, 0.5] }, { showImage } as never)).toMatch(/of its 3000×2000 pixels/);
    await tool.execute({ image: 'https://img.example/p.webp' }, { showImage } as never);
    expect(asked).toEqual(['https://img.example/p.webp']);
    expect(assets.get('https://img.example/p.webp')?.width).toBe(3000);
  });
});
