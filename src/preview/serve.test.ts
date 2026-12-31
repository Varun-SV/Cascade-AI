import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FolderPreview, pageIn, previewSaid } from '../cli/preview.js';
import { startPreview, type Preview } from './serve.js';

let root: string;
let preview: Preview | undefined;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'cascade-preview-'));
  mkdirSync(join(root, 'site'));
  for (const [name, text] of [['site/index.html', '<h1>Hi'], ['site/a.css', 'h1{}'], ['.env', 'KEY=1'], ['notes.txt', 'n']]) writeFileSync(join(root, name!), text!);
});
afterEach(async () => { await preview?.close(); preview = undefined; rmSync(root, { recursive: true, force: true }); });

/** Asks as a program could that is not a browser: with any headers it likes. */
const ask = (url: string, how: { headers?: Record<string, string>; method?: string; body?: string } = {}): Promise<{ status: number; text: string; headers: http.IncomingHttpHeaders }> => new Promise((ok, no) => {
  const req = http.request(url, { method: how.method ?? 'GET', headers: how.headers ?? {} }, (res) => {
    let text = '';
    res.on('data', (d: Buffer) => { text += d.toString(); }).on('end', () => ok({ status: res.statusCode!, text, headers: res.headers }));
  });
  req.on('error', no).end(how.body);
});

describe('the preview\'s server', () => {
  it('gives out the files of the site to its own page', async () => {
    preview = await startPreview({ root, script: async () => 'code' });
    expect(preview.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/[\w-]{32}\/$/);
    const page = await ask(`${preview.url}?page=${encodeURIComponent('site/"index".html')}`);
    expect(page.text).toContain('data-start="site/&#34;index&#34;.html"');
    expect(page.headers).toMatchObject({ 'referrer-policy': 'no-referrer', 'content-security-policy': "frame-ancestors 'none'", 'cache-control': 'no-store' });
    expect((await ask(`${preview.url}page.js`)).text).toBe('code');
    expect((JSON.parse((await ask(`${preview.url}files`)).text) as Array<{ path: string }>).map((f) => f.path).sort()).toEqual(['notes.txt', 'site/a.css', 'site/index.html']);
    expect((await ask(`${preview.url}read?path=site/a.css`)).text).toBe('h1{}');
    for (const path of ['.env', '../x', '/etc/passwd', '']) expect((await ask(`${preview.url}read?path=${encodeURIComponent(path)}`)).status, path).toBe(404);
    expect((await ask(`${preview.url}read?path=site/a.css&look=made-up`)).status).toBe(410);
    expect((await ask(`${preview.url}offline`)).status).toBe(410);
    expect((await ask(`${preview.url}offline?look=made-up`)).status).toBe(410);
  });

  it('answers nobody who does not know its path, comes by another name, or from another page', async () => {
    const asked: string[] = [];
    preview = await startPreview({ root, onAsk: (text) => { asked.push(text); return 'done'; } });
    const { port, pathname } = new URL(preview.url);
    for (const path of ['/', '/files', '/x/files', `${pathname.slice(0, -2)}/files`, `/${'a'.repeat(200)}/files`]) expect((await ask(`http://127.0.0.1:${port}${path}`)).status, path).toBe(404);
    // A name of someone else's that points here (DNS rebinding).
    expect((await ask(`${preview.url}files`, { headers: { host: `evil.test:${port}` } })).status).toBe(404);
    expect((await ask(`${preview.url}files`, { headers: { origin: 'https://evil.test' } })).status).toBe(403);
    expect((await ask(`${preview.url}files`, { headers: { origin: 'null' } })).status).toBe(403);
    const post = (body: string, headers = {}) => ask(`${preview!.url}ask`, { method: 'POST', body, headers });
    expect((await post('{"text":"hi"}', { origin: 'null' })).status).toBe(403);
    expect((await post('{"text":"hi"}')).text).toBe('done');
    expect((await post('not json')).status).toBe(400);
    expect((await post(JSON.stringify({ text: 'x'.repeat(2_000_000) })).catch(() => ({ status: 400 }))).status).toBe(400);
    expect(asked).toEqual(['hi']);
  });

  it('says that there is no browser where a run wants to look and none can be had', async () => {
    preview = await startPreview({ root, openHidden: async () => null });
    await expect(preview.reader('site/index.html', {})).rejects.toThrow(/open the preview with \/preview/);
    expect(await preview.reader('site/a.png', {})).toBeNull();
    expect(await preview.reader('https://a.test/index.html', {})).toBeNull();
  });

  it('shares one browser launch across concurrent looks, and retries after a failed launch', async () => {
    let launches = 0;
    preview = await startPreview({ root, openHidden: async () => { launches++; return null; } });
    await Promise.all([
      expect(preview.reader('site/index.html', {})).rejects.toThrow(/no browser/),
      expect(preview.pages.check('site/index.html')).rejects.toThrow(/no browser/),
    ]);
    expect(launches).toBe(1);
    await expect(preview.reader('site/index.html', {})).rejects.toThrow(/no browser/);
    expect(launches).toBe(2);
  });

  it('ends only the look assigned to a tab that closes while another tab stays open', async () => {
    preview = await startPreview({ root });
    const { url, pages } = preview;
    const tab = async () => {
      const stream = (await fetch(url + 'events')).body!.getReader();
      await stream.read(); // The server's opening comment.
      const result = pages.check('site/index.html', AbortSignal.timeout(3000)).catch((e: Error) => e.message);
      const event = new TextDecoder().decode((await stream.read()).value);
      const { look } = JSON.parse(event.split('data: ')[1]!);
      return { stream, result, look };
    };
    const first = await tab();
    const last = await tab();
    await last.stream.cancel();
    expect(await last.result).toBe('the window closed');
    expect((await ask(url + 'files?look=' + last.look)).status).toBe(410);
    expect((await ask(url + 'offline?look=' + last.look)).status).toBe(410);
    await ask(url + 'looked', { method: 'POST', body: JSON.stringify({ look: first.look, ok: true, output: '{"faults":[]}' }) });
    expect(await first.result).toEqual([]);
    await first.stream.cancel();
  });
});

describe('the preview in the terminal', () => {
  it('forwards the permitted former location of a dependency through the CLI and its server', async () => {
    const p = new FolderPreview(root);
    const { url } = await p.open('', () => false);
    const stream = (await fetch(url + 'events')).body!.getReader();
    try {
      await stream.read();
      const result = p.pages.check('site/index.html', AbortSignal.timeout(3000), (name) => !name.endsWith('private.js'), ['site/old.js', 'site/a.css', 'site/private.js']);
      const event = new TextDecoder().decode((await stream.read()).value);
      const { look, changed } = JSON.parse(event.split('data: ')[1]!);
      await ask(url + 'looked', { method: 'POST', body: JSON.stringify({ look, ok: true, output: '{"faults":[]}' }) });
      expect(await result).toEqual([]);
      expect(changed).toEqual(['site/old.js']);
    } finally {
      await stream.cancel();
      await p.close();
    }
  });

  it('excludes pages the run may not read before opening a browser', async () => {
    const p = new FolderPreview(root);
    const page = 'site/index.html';
    expect(await p.pages.list([page], undefined, () => false)).toEqual([]);
    expect(await p.pages.list(['site/a.css'], undefined, () => false)).toEqual([]);
    expect(await p.pages.list([page], undefined, () => true)).toEqual([page]);
  });

  it('starts only when it is needed, once, at the page that is named', async () => {
    let started = 0;
    const p = new FolderPreview(root, { startWith: async (o) => { started++; return startPreview({ ...o, script: async () => '' }); } });
    expect(await p.reader('a.png', {})).toBeNull();
    expect(started).toBe(0);
    const shown: string[] = [];
    const first = await p.open(pageIn(root, 'site'), (url) => { shown.push(url); return true; });
    expect((await ask(first.url)).text).toContain('data-start="site/index.html"');
    const home = await p.open('', () => false);
    expect(home.url).toBe(new URL('.', first.url).href);
    expect((await ask(home.url)).text).toContain('data-start=""');
    expect((await ask(first.url)).text).toContain('data-start="site/index.html"');
    expect([started, shown]).toEqual([1, [first.url]]);
    expect(previewSaid(first)).toMatch(/^The preview is open in your browser: http/);
    await p.close();
    await expect(ask(first.url)).rejects.toThrow();
  });

  it('keeps each tab on the named page when refreshing it after another /preview', async () => {
    const p = new FolderPreview(root);
    writeFileSync(join(root, 'a & b#.html'), '<h1>Another page');
    try {
      const first = await p.open('site/index.html', () => false);
      const second = await p.open('a & b#.html', () => false);
      expect((await ask(second.url)).text).toContain('data-start="a &#38; b#.html"');
      expect((await ask(first.url)).text).toContain('data-start="site/index.html"');
    } finally { await p.close(); }
  });

  it('refuses an existing page outside the preview listing instead of opening another page', async () => {
    const p = new FolderPreview(root);
    mkdirSync(join(root, '.build'));
    writeFileSync(join(root, '.build/index.html'), '<h1>Hidden');
    const shown: string[] = [];
    try {
      await expect(p.open(pageIn(root, '.build'), (url) => { shown.push(url); return true; })).rejects.toThrow(/\.build\/index\.html/);
      expect(shown).toEqual([]);
    } finally { await p.close(); }
  });

  it('says what is wrong with a page that it cannot show', () => {
    expect([pageIn(root, undefined), pageIn(root, 'site/index.html')]).toEqual(['', 'site/index.html']);
    expect(() => pageIn(root, '../other.html')).toThrow(/not in this folder/);
    expect(() => pageIn(root, 'notes.txt')).toThrow(/not a web page/);
    expect(() => pageIn(root, 'none.html')).toThrow(/no none\.html here/);
  });
});
