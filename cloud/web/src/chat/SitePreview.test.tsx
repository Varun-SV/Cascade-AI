import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import type { BrowserSandbox } from '../sandbox/sandbox.js';
import type { PageMessage } from '../preview/frame.js';
import { digest } from '../preview/digest.js';
import { allowedHosts } from '../preview/hosts.js';
import { SiteView } from '../preview/site.js';
import { createLinuxSandbox } from '../sandbox/sandbox.js';
import SitePreview from './SitePreview.js';

let say: (m: PageMessage) => void = () => {};
const told = vi.fn();
vi.mock('../preview/frame.js', async (real) => ({ ...await real<object>(), tell: (_: unknown, m: unknown) => { told(m); }, listen: (_: unknown, fn: (m: PageMessage) => void) => { say = fn; return () => {}; } }));
afterEach(cleanup);

describe('the preview of a website', () => {
  it('never opens an unrelated index if a selected folder page vanishes before the refresh', async () => {
    const read = vi.fn(async () => new TextEncoder().encode('<h1>Other site</h1>'));
    const view = new SiteView({ files: async () => [{ path: 'index.html', size: 19 }], read }, { requireChoice: true });
    view.choose('removed.html');
    await waitFor(() => expect(view.state().pages).toEqual(['index.html']));
    expect(read).not.toHaveBeenCalled();
    expect(view.state().page).toBeNull();
    view.dispose();
  });

  it('asks again for a host once a picture that the user gave is in the page', async () => {
    const image = '.cascade/inputs/r2/image-1.png';
    const gave = new Map<string, string>();
    const files: Record<string, string> = { 'index.html': '<p>plain</p>' };
    const sandbox = { files: async () => Object.entries(files).map(([path, t]) => ({ path, size: t.length })), read: async (path: string) => new TextEncoder().encode(files[path]), given: async () => gave } as unknown as BrowserSandbox;
    const { rerender } = render(<SitePreview sandbox={sandbox} version={1} />);
    const rules = () => (screen.getByTitle('Preview of index.html') as HTMLIFrameElement).getAttribute('srcdoc')!;
    await waitFor(() => { expect(rules()).toContain('plain'); }, { timeout: 5_000 });
    expect(rules()).not.toContain('https://a.test');
    await act(async () => {}); // it listens to the new page
    act(() => { say({ t: 'blocked', host: 'a.test' }); });
    expect(screen.getByRole('status')).toHaveTextContent('what is in it: index.html.');
    fireEvent.click(screen.getByRole('button', { name: 'Allow' }));
    await waitFor(() => { expect(rules()).toContain('https://a.test'); }, { timeout: 5_000 });

    gave.set(await digest(new TextEncoder().encode('PHOTO')), image);
    files['hero.png'] = 'PHOTO';
    files['index.html'] = '<img src="hero.png">';
    rerender(<SitePreview sandbox={sandbox} version={2} />);
    await waitFor(() => { expect(rules()).toContain('data:image/png'); }, { timeout: 5_000 });
    expect(rules()).not.toContain('https://a.test');
    await act(async () => {}); // it listens to the new page
    act(() => { say({ t: 'blocked', host: 'a.test' }); });
    expect(screen.getByRole('status')).toHaveTextContent(`what is in it: ${image}, index.html, hero.png.`);
    fireEvent.click(screen.getByRole('button', { name: 'Allow' }));
    await waitFor(() => { expect(rules()).toContain('https://a.test'); }, { timeout: 5_000 });

    // Another picture by the same name, as after a new upload.
    gave.set(await digest(new TextEncoder().encode('OTHER')), image);
    files['hero.png'] = 'OTHER';
    rerender(<SitePreview sandbox={sandbox} version={3} />);
    await waitFor(() => { expect(rules()).toContain(btoa('OTHER')); }, { timeout: 5_000 });
    expect(rules()).not.toContain('https://a.test');
  });

  it('shows nothing of another chat when its own page cannot be shown', async () => {
    const one = { files: async () => [{ path: 'index.html', size: 1 }], read: async () => new TextEncoder().encode('<p>of the first chat</p>') } as unknown as BrowserSandbox;
    const two = { files: async () => [{ path: 'index.html', size: 1 }], read: async () => { throw new Error('It cannot be read.'); } } as unknown as BrowserSandbox;
    const { rerender, container } = render(<SitePreview sandbox={one} version={1} />);
    await screen.findByTitle('Preview of index.html', {}, { timeout: 5_000 });
    rerender(<SitePreview sandbox={two} version={1} />);
    expect(container.querySelector('iframe')).toBeNull();
    await waitFor(() => { expect(screen.getByRole('alert')).toHaveTextContent('It cannot be read.'); }, { timeout: 5_000 });
    expect(container.querySelector('iframe')).toBeNull();
  });

  it('reads no more of a page once the sandbox is another', async () => {
    const reads: string[] = [];
    let go!: () => void;
    const files: Record<string, string> = { 'index.html': '<link rel="stylesheet" href="a.css"><script src="a.js"></script>', 'a.css': 'a{}', 'a.js': '1' };
    const sandbox = { life: 0, files: async () => Object.entries(files).map(([path, t]) => ({ path, size: t.length })), read: async (path: string) => { reads.push(path); await new Promise<void>((r) => { go = r; }); return new TextEncoder().encode(files[path]); } };
    render(<SitePreview sandbox={sandbox as unknown as BrowserSandbox} version={1} />);
    await waitFor(() => { expect(reads).toEqual(['index.html']); }, { timeout: 4_000 });
    sandbox.life = 1;
    go();
    await act(async () => { await new Promise((r) => { setTimeout(r, 50); }); });
    expect(reads).toEqual(['index.html']);
    expect(screen.queryByTitle(/^Preview of/)).toBeNull();
  });

  it('does not leave one page standing under the name of another', async () => {
    const sandbox = { files: async () => ['index.html', 'two.html'].map((path) => ({ path, size: 1 })), read: async (path: string) => { if (path === 'two.html') throw new Error('It cannot be read.'); return new TextEncoder().encode('<p>one</p>'); } } as unknown as BrowserSandbox;
    const { container } = render(<SitePreview sandbox={sandbox} version={1} />);
    await screen.findByTitle('Preview of index.html', {}, { timeout: 4_000 });
    fireEvent.change(screen.getByLabelText('Page'), { target: { value: 'two.html' } });
    await waitFor(() => { expect(screen.getByRole('alert')).toHaveTextContent('It cannot be read.'); });
    expect(container.querySelector('iframe')).toBeNull();
    fireEvent.change(screen.getByLabelText('Page'), { target: { value: 'index.html' } });
    await screen.findByTitle('Preview of index.html');
  });

  it('is gone with its page and every yes when a read makes the sandbox start anew', async () => {
    // The real sandbox, with a worker that answers until it is told to hang.
    const made: Array<{ hang: boolean; gone: boolean }> = [];
    const page = new TextEncoder().encode('<p>of the first life</p>');
    const makeWorker = () => {
      const w = {
        hang: false, gone: false, onmessage: null as ((e: MessageEvent) => void) | null, onerror: null,
        terminate() { this.gone = true; },
        postMessage(m: { type: string; id?: string }) {
          const reply = (data: unknown) => queueMicrotask(() => { if (!this.gone) this.onmessage?.({ data } as MessageEvent); });
          if (m.type === 'boot') reply({ type: 'booted' });
          if (m.type === 'files') reply({ type: 'files', id: m.id, json: made.length > 1 ? '[]' : JSON.stringify([{ path: 'index.html', size: page.length }]) });
          if (m.type === 'read' && !this.hang) reply({ type: 'read', id: m.id, bytes: page });
        },
      };
      made.push(w);
      return w;
    };
    const sandbox = createLinuxSandbox({ image: {} as never, makeWorker, callLimitMs: 60 });
    await sandbox.boot();
    const { container, rerender } = render(<SitePreview sandbox={sandbox} version={1} />);
    const rules = () => screen.getByTitle('Preview of index.html').getAttribute('srcdoc')!;
    await screen.findByTitle('Preview of index.html', {}, { timeout: 4_000 });
    await act(async () => {});
    act(() => { say({ t: 'blocked', host: 'a.test' }); });
    const allow = screen.getByRole('button', { name: 'Allow' });
    fireEvent.click(allow);
    await waitFor(() => { expect(rules()).toContain('https://a.test'); }, { timeout: 4_000 });

    made[0]!.hang = true;
    rerender(<SitePreview sandbox={sandbox} version={2} />);
    await waitFor(() => { expect(sandbox.life).toBe(1); }, { timeout: 4_000 });
    await waitFor(() => { expect(container.querySelector('iframe')).toBeNull(); });
    expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull();
    expect(allowedHosts(sandbox, [])).toEqual([]);
    fireEvent.click(allow); // still in someone's hand
    expect(allowedHosts(sandbox, [])).toEqual([]);
  });

  it('keeps what the site stores for its next page, and asks again where a file of the user\'s may be in it', async () => {
    const image = 'attached/me.png';
    const files: Record<string, string> = { 'index.html': '<p>plain</p>', 'photo.html': `<img src="${image}">`, [image]: 'PHOTO' };
    const gave = new Map([[await digest(new TextEncoder().encode('PHOTO')), image]]);
    const sandbox = { files: async () => Object.entries(files).map(([path, t]) => ({ path, size: t.length })), read: async (path: string) => new TextEncoder().encode(files[path]), given: async () => gave } as unknown as BrowserSandbox;
    render(<SitePreview sandbox={sandbox} version={1} />);
    const show = async (path: string) => {
      if (screen.queryByLabelText('Page')) fireEvent.change(screen.getByLabelText('Page'), { target: { value: path } });
      await screen.findByTitle(`Preview of ${path}`, {}, { timeout: 4_000 });
      await act(async () => {});
      return screen.getByTitle(`Preview of ${path}`).getAttribute('srcdoc')!;
    };
    const kept = (text: string) => { act(() => { say({ t: 'kept', kept: { local: { cart: text }, session: {}, cookies: {} } }); }); };
    await show('index.html');
    act(() => { say({ t: 'blocked', host: 'a.test' }); });
    fireEvent.click(screen.getByRole('button', { name: 'Allow' }));
    await waitFor(() => { expect(screen.getByTitle('Preview of index.html').getAttribute('srcdoc')).toContain('https://a.test'); }, { timeout: 4_000 });
    await act(async () => {});
    kept('one');
    const photo = await show('photo.html');
    expect(photo).toContain('&quot;cart&quot;:&quot;one&quot;');
    expect(photo).not.toContain('https://a.test');
    kept('of the photo');
    // The first page may load from a.test, but not with what the other one could have kept of the photo.
    const back = await show('index.html');
    expect(back).toContain('&quot;cart&quot;:&quot;of the photo&quot;');
    expect(back).not.toContain('https://a.test');
    act(() => { say({ t: 'blocked', host: 'a.test' }); });
    expect(screen.getByRole('status')).toHaveTextContent(`what is in it: ${image}, index.html.`);
  }, 15_000);

  it('goes to a part of another page only by a name that is there', async () => {
    const files: Record<string, string> = { 'index.html': '<p>home</p>', 'about.html': '<h2 id="team">Team</h2><a name="old">x</a>' };
    const sandbox = { files: async () => Object.entries(files).map(([path, t]) => ({ path, size: t.length })), read: async (path: string) => new TextEncoder().encode(files[path]) } as unknown as BrowserSandbox;
    render(<SitePreview sandbox={sandbox} version={1} />);
    const go = async (from: string, path: string, part: string, to: string) => {
      await screen.findByTitle(`Preview of ${from}`, {}, { timeout: 5_000 });
      await act(async () => {});
      told.mockClear();
      act(() => { say({ t: 'link', path, part }); });
      await screen.findByTitle(`Preview of ${to}`, {}, { timeout: 5_000 });
      await act(async () => {});
      act(() => { say({ t: 'loaded', title: '' }); say({ t: 'loaded', title: '' }); });
      return told.mock.calls.map(([m]) => m as object);
    };
    expect(await go('index.html', 'about.html', 'team', 'about.html')).toEqual([{ t: 'go', part: 'team' }]);
    expect(await go('about.html', '', '', 'index.html')).toEqual([]);
    expect(await go('index.html', 'about', 'old', 'about.html')).toEqual([{ t: 'go', part: 'old' }]);
    expect(await go('about.html', 'index.html', '', 'index.html')).toEqual([]);
    // What a page knows cannot go along as the name of a part.
    expect(await go('index.html', 'about.html', 'secret-4711', 'about.html')).toEqual([]);
  });
});
