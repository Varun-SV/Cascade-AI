// Where a link leads that is followed in the app's window. Only the app's own page is ever
// shown there: its preload gives that page the way to this computer, and would give it to any
// other page as well. An address on the web opens in the person's own browser.

/** The pages that are the app: from its own scheme, or from the build server while developing. */
export const appPage = (isDev: boolean): string => (isDev ? 'http://localhost:5173/' : 'app://./');

/** What becomes of an address: shown here, opened in the person's browser, or neither. */
export function linkLeads(url: string, page: string): 'here' | 'browser' | 'nowhere' {
  // A relative link in a message also starts with the app's address. Loading
  // it as a renderer resource replaces the entire chat with an error page.
  if (url.startsWith(page)) {
    const document = url.slice(page.length).split('#', 1)[0];
    return document === '' || document === 'index.html' ? 'here' : 'nowhere';
  }
  let to: URL;
  try { to = new URL(url); } catch { return 'nowhere'; }
  return ['https:', 'http:', 'mailto:'].includes(to.protocol) ? 'browser' : 'nowhere';
}

interface Contents {
  setWindowOpenHandler(handler: (details: { url: string }) => { action: 'deny' }): void;
  on(event: 'will-navigate', listener: (event: { preventDefault(): void; url: string }) => void): unknown;
}

/** Keeps a window on the app's page. `openInBrowser` is given what is for the person's browser. */
export function keepOnPage(contents: Contents, page: string, openInBrowser: (url: string) => void): void {
  const follow = (url: string): void => { if (linkLeads(url, page) === 'browser') openInBrowser(url); };
  contents.setWindowOpenHandler(({ url }) => {
    follow(url);
    return { action: 'deny' };
  });
  contents.on('will-navigate', (event) => {
    if (linkLeads(event.url, page) === 'here') return;
    event.preventDefault();
    follow(event.url);
  });
}
