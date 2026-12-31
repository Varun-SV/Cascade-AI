import { describe, expect, it, vi } from 'vitest';
import { appPage, keepOnPage, linkLeads } from './window-links.js';

const page = appPage(false);

describe('a link followed in the app\'s window', () => {
  it('leads to the person\'s browser, or nowhere, but never to another page in the window', () => {
    expect(linkLeads('app://./index.html#top', page)).toBe('here');
    for (const url of ['https://example.com/a', 'http://localhost:3000/', 'mailto:ada@example.com']) expect([url, linkLeads(url, page)]).toEqual([url, 'browser']);
    // Files, programs' own schemes, and what only looks like the app.
    for (const url of ['file:///etc/passwd', 'app://other/index.html', 'app://.evil/', 'javascript:alert(1)', 'data:text/html,x', 'ms-settings:x', 'not an address']) expect([url, linkLeads(url, page)]).toEqual([url, 'nowhere']);
    // While developing, the page comes from the build server.
    expect([linkLeads('http://localhost:5173/', appPage(true)), linkLeads('http://localhost:51730/', appPage(true))]).toEqual(['here', 'browser']);
  });

  it('does not mistake a relative file link for the desktop page', () => {
    for (const root of [page, appPage(true)]) {
      for (const file of ['reports/output.csv', 'assets/app.js', 'index.html.bak', 'index.html?file=report']) {
        expect(linkLeads(root + file, root), file).toBe('nowhere');
      }
    }
  });

  it('is held back both where it would replace the page and where it would open a window', () => {
    const opened: string[] = [];
    const heard = new Map<string, (event: { preventDefault(): void; url: string }) => void>();
    let open = (_: { url: string }): { action: string } => ({ action: 'allow' });
    keepOnPage({ setWindowOpenHandler: (handler) => { open = handler; }, on: (event, listener) => heard.set(event, listener) }, page, (url) => opened.push(url));
    const go = (url: string) => { const preventDefault = vi.fn(); heard.get('will-navigate')!({ url, preventDefault }); return preventDefault.mock.calls.length; };
    expect([go('https://example.com/a'), go('file:///x'), go('app://./index.html')]).toEqual([1, 1, 0]);
    expect([open({ url: 'https://example.com/b' }), open({ url: 'file:///x' })]).toEqual([{ action: 'deny' }, { action: 'deny' }]);
    expect(opened).toEqual(['https://example.com/a', 'https://example.com/b']);
  });
});
