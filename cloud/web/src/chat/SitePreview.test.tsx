import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import type { BrowserSandbox } from '../sandbox/sandbox.js';
import type { PageMessage } from '../preview/frame.js';
import { digest } from '../preview/digest.js';
import SitePreview from './SitePreview.js';

let say: (m: PageMessage) => void = () => {};
const told = vi.fn();
vi.mock('../preview/frame.js', async (real) => ({ ...await real<object>(), tell: (_: unknown, m: unknown) => { told(m); }, listen: (_: unknown, fn: (m: PageMessage) => void) => { say = fn; return () => {}; } }));
afterEach(cleanup);

describe('the preview of a website', () => {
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
